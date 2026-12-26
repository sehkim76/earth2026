// 바다의 날씨와 조류: 지도 항해와 해상전이 같은 규칙으로 쓴다. 자료를 받는 일은 sea-weather-server.ts.
// sailFactor는 해상전 계산(mass-battle)에서도 부르므로 어느 기기에서나 같도록 사칙연산과 제곱근만 쓴다.

/** 한 자리의 바다 상태. 바람과 조류는 흘러가는 쪽의 [동, 북] m/s. */
export interface SeaWeather {
  wind: [number, number];
  current: [number, number];
  /** 파도 높이 (m) */
  wave: number;
  /** 비 (mm/h) */
  rain: number;
  /** 구름 (%) */
  cloud: number;
}

/** 전국 바다의 지금 상태. 칸마다 [바람 동, 바람 북, 조류 동, 조류 북, 파도, 비, 구름], 육지는 null. */
export interface SeaWeatherGrid {
  at: number;
  south: number;
  west: number;
  step: number;
  cols: number;
  cells: Array<number[] | null>;
}

/** 배의 최고 속력을 이만큼까지만 바꾼다 */
const SLOWEST = 0.5;
export const FASTEST_SAIL = 1.5;
/** 이만큼(m/s)의 조류를 바로 타면 빠르기가 두 배가 되는 기준 */
const CURRENT_FULL = 4;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
/** 0(잔잔함) ~ 1(비바람) */
export const waveLevel = (w: SeaWeather): number => clamp(w.wave / 3, 0, 1);
export const rainLevel = (w: SeaWeather): number => clamp(w.rain / 8, 0, 1);

/** 뱃머리가 (east, north) 쪽일 때의 속력 배수: 바람을 등지고 조류를 타면 빠르고, 거스르거나 파도가 높으면 느리다 */
export function sailFactor(w: SeaWeather, east: number, north: number): number {
  const speed = Math.sqrt(w.wind[0] * w.wind[0] + w.wind[1] * w.wind[1]);
  const along = speed > 0 ? (w.wind[0] * east + w.wind[1] * north) / speed : 0;
  const wind = 1 + along * (along > 0 ? 0.15 : 0.35) * Math.min(1, speed / 8);
  const current = (w.current[0] * east + w.current[1] * north) / CURRENT_FULL;
  return clamp((wind + current) * (1 - 0.25 * waveLevel(w)), SLOWEST, FASTEST_SAIL);
}

/** 그 자리의 바다 상태 (둘레 네 칸 가운데 바다인 칸만 섞는다). 자료 밖이면 null. */
export function weatherAt(grid: SeaWeatherGrid, lat: number, lon: number): SeaWeather | null {
  const r = (lat - grid.south) / grid.step, c = (lon - grid.west) / grid.step;
  const r0 = Math.floor(r), c0 = Math.floor(c);
  const sum = [0, 0, 0, 0, 0, 0, 0];
  let total = 0;
  for (const [dr, dc] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
    const col = c0 + dc, cell = col >= 0 && col < grid.cols ? grid.cells[(r0 + dr) * grid.cols + col] : null;
    if (!cell) continue;
    const weight = (dr ? r - r0 : 1 - r + r0) * (dc ? c - c0 : 1 - c + c0) + 1e-6;
    total += weight;
    cell.forEach((v, i) => { sum[i]! += v * weight; });
  }
  if (!total) return null;
  const [we, wn, ce, cn, wave, rain, cloud] = sum.map((v) => Math.round((v / total) * 100) / 100) as [number, number, number, number, number, number, number];
  return { wind: [we, wn], current: [ce, cn], wave, rain, cloud };
}

/**
 * 뱃길을 가는 데 걸리는 시간을 날씨 없을 때와 견준 배수 (1보다 크면 더 걸린다).
 * shortcut: 떠날 때의 바다로 끝까지 잰다. 항해가 물때(약 6시간)만큼 길어지면 시각마다 다시 재야 한다.
 */
export function voyageTimeFactor(grid: SeaWeatherGrid | null, path: ReadonlyArray<{ lat: number; lon: number }>): number {
  if (!grid) return 1;
  let plain = 0, real = 0;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]!, b = path[i]!;
    const north = (b.lat - a.lat) * 110540, east = (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
    const length = Math.hypot(east, north);
    if (!length) continue;
    // 긴 직선도 칸마다 다른 바다를 지나게 나눠서 잰다
    const parts = Math.ceil(length / 10_000);
    for (let k = 0; k < parts; k += 1) {
      const t = (k + 0.5) / parts, w = weatherAt(grid, a.lat + (b.lat - a.lat) * t, a.lon + (b.lon - a.lon) * t);
      plain += length / parts;
      real += length / parts / (w ? sailFactor(w, east / length, north / length) : 1);
    }
  }
  return plain ? real / plain : 1;
}

const COMPASS = ["북", "북동", "동", "남동", "남", "남서", "서", "북서"] as const;
/** 흘러가는 쪽 이름 */
export const compassOf = ([east, north]: [number, number]): string => COMPASS[(Math.round((Math.atan2(east, north) * 4) / Math.PI) + 8) % 8]!;
export const strengthOf = ([east, north]: [number, number]): number => Math.hypot(east, north);
export const skyOf = (w: SeaWeather): string => (w.rain >= 4 ? "거센 비" : w.rain >= 0.1 ? "비" : w.cloud >= 70 ? "흐림" : w.cloud >= 30 ? "구름 조금" : "맑음");

const REFRESH_MS = 10 * 60_000;
let held: { at: number; grid: Promise<SeaWeatherGrid | null> } | null = null;
/** 화면에서 전국 바다 상태를 받는다 (10분 동안 다시 쓴다). 못 받으면 null. */
export function fetchSeaWeather(): Promise<SeaWeatherGrid | null> {
  if (!held || Date.now() - held.at > REFRESH_MS) {
    const grid = fetch("/api/sea-weather").then((res) => {
      if (!res.ok) throw new Error(`sea-weather ${res.status}`);
      return res.json() as Promise<SeaWeatherGrid>;
    }).catch((error: unknown) => {
      console.error("[sea] 바다 날씨를 받지 못했습니다", error);
      held = null;
      return null;
    });
    held = { at: Date.now(), grid };
  }
  return held.grid;
}
