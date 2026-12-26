// 전국 바다의 실시간 조류·파도·바람·비·구름 (서버 전용).
// 자료: Open-Meteo (https://open-meteo.com, CC BY 4.0). 조류와 파도는 Météo-France 바다 모델이라 밀물·썰물이 들어 있다(약 8km 간격).
// 이용자 정보는 보내지 않는다. 늘 같은 전국 격자만 묻고, 받은 예보는 3시간 동안 모든 서버가 함께 쓴다.

import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { isOpenSea } from "@/lib/sea-route";
import type { SeaWeatherGrid } from "@/lib/sea-weather";

// Node는 주소 하나에 0.25초만 기다리고 포기하는데, 유럽에 있는 자료 서버는 그보다 멀다
setDefaultAutoSelectFamilyAttemptTimeout(3000);

const SOUTH = 32.75, WEST = 124.5, STEP = 0.25, ROWS = 26, COLS = 28;
const CHUNK = 120;
const CACHE_SECONDS = 3 * 3600;
const TIMEOUT_MS = 8000;
/** 만든 격자를 이 서버가 다시 쓰는 시간 */
const REUSE_MS = 10 * 60_000;
/** 자료를 못 받았을 때 다시 물어보기까지 */
const RETRY_MS = 60_000;

type Hourly = { time: number[] } & Record<string, Array<number | null>>;

async function ask(url: string, spots: Array<[number, number]>, hourly: string): Promise<Hourly[]> {
  const chunks = Array.from({ length: Math.ceil(spots.length / CHUNK) }, (_, i) => spots.slice(i * CHUNK, (i + 1) * CHUNK));
  const parts = await Promise.all(chunks.map(async (part) => {
    const query = `latitude=${part.map(([lat]) => lat).join(",")}&longitude=${part.map(([, lon]) => lon).join(",")}&hourly=${hourly}&wind_speed_unit=ms&forecast_days=2&timeformat=unixtime`;
    const res = await fetch(`${url}?${query}`, { next: { revalidate: CACHE_SECONDS }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`open-meteo ${res.status}`);
    return ((await res.json()) as Array<{ hourly: Hourly }>).map((row) => row.hourly);
  }));
  return parts.flat();
}

/** 두 정시 사이를 이은 지금 값 */
function nowValue(row: Hourly, key: string, now: number): number | null {
  const t = (now / 1000 - row.time[0]!) / 3600, i = Math.min(row.time.length - 2, Math.max(0, Math.floor(t)));
  const a = row[key]?.[i], b = row[key]?.[i + 1];
  return a == null || b == null ? null : a + (b - a) * Math.min(1, Math.max(0, t - i));
}

/** 방향은 그대로 섞으면 359도와 1도 사이가 뒤집히므로 [동, 북]으로 바꿔 잇는다 */
function nowFlow(row: Hourly, speed: string, direction: string, now: number): [number, number] | null {
  const part = (trig: (v: number) => number): number | null =>
    nowValue({ time: row.time, v: row[speed]!.map((v, i) => (v === null || row[direction]![i] == null ? null : v * trig((row[direction]![i]! * Math.PI) / 180))) } as unknown as Hourly, "v", now);
  const east = part(Math.sin), north = part(Math.cos);
  return east === null || north === null ? null : [east, north];
}

async function build(now: number): Promise<SeaWeatherGrid> {
  const spots: Array<[number, number]> = [], index: number[] = [];
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      const lat = SOUTH + r * STEP, lon = WEST + c * STEP;
      // 바다 지도 밖(먼바다)도 자료가 있으면 쓰고, 뭍 한가운데는 묻지 않는다
      if (!(await isOpenSea({ lat, lon })) && lat > 34.9 && lat < 38 && lon > 126.8 && lon < 129.2) continue;
      spots.push([lat, lon]);
      index.push(r * COLS + c);
    }
  }
  // 하늘은 천천히 바뀌므로 한 칸 걸러 묻고 가까운 칸이 함께 쓴다
  const skySpots = spots.filter(([lat, lon]) => ((lat - SOUTH) / STEP) % 2 === 0 && ((lon - WEST) / STEP) % 2 === 0);
  const [marine, sky] = await Promise.all([
    ask("https://marine-api.open-meteo.com/v1/marine", spots, "ocean_current_velocity,ocean_current_direction,wave_height"),
    ask("https://api.open-meteo.com/v1/forecast", skySpots, "cloud_cover,precipitation,wind_speed_10m,wind_direction_10m"),
  ]);
  const airs = sky.map((row, i) => {
    const from = nowFlow(row, "wind_speed_10m", "wind_direction_10m", now) ?? [0, 0];
    return { at: skySpots[i]!, values: [-from[0], -from[1], nowValue(row, "precipitation", now) ?? 0, nowValue(row, "cloud_cover", now) ?? 0] };
  });
  const cells: SeaWeatherGrid["cells"] = Array.from({ length: ROWS * COLS }, () => null);
  marine.forEach((row, i) => {
    const current = nowFlow(row, "ocean_current_velocity", "ocean_current_direction", now), wave = nowValue(row, "wave_height", now);
    if (!current || wave === null) return;
    const [lat, lon] = spots[i]!;
    const near = airs.filter(({ at }) => Math.abs(at[0] - lat) <= STEP && Math.abs(at[1] - lon) <= STEP);
    if (!near.length) return;
    const [we, wn, rain, cloud] = [0, 1, 2, 3].map((k) => near.reduce((sum, { values }) => sum + values[k]!, 0) / near.length) as [number, number, number, number];
    cells[index[i]!] = [we, wn, current[0], current[1], wave, rain, cloud].map((v) => Math.round(v * 100) / 100);
  });
  return { at: now, south: SOUTH, west: WEST, step: STEP, cols: COLS, cells };
}

let held: { until: number; grid: Promise<SeaWeatherGrid | null> } | null = null;
/** 지금 전국 바다의 상태. 자료를 못 받으면 null이고, 그때 배는 날씨 없이 다닌다. */
export function loadSeaWeather(): Promise<SeaWeatherGrid | null> {
  const now = Date.now();
  if (!held || held.until < now) {
    held = {
      until: now + REUSE_MS,
      grid: build(now).catch((error: unknown) => {
        console.error("[sea] 바다 날씨를 받지 못했습니다", error);
        held = { until: Date.now() + RETRY_MS, grid: Promise.resolve(null) };
        return null;
      }),
    };
  }
  return held.grid;
}
