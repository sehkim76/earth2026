// 지도의 바다 위에 실제 구름·비·조류를 그린다 (배와 성 표시보다 아래). 바람과 조류가 흐르는 쪽으로 천천히 움직인다.

import type { Map as LeafletMap } from "leaflet";
import { fetchSeaWeather, strengthOf, weatherAt, type SeaWeather, type SeaWeatherGrid } from "@/lib/sea-weather";
import { loadSea, seaAt, type Sea } from "@/lib/sea-route";

const PANE = "seaWeatherPane";
/** 구름 한 덩이가 놓이는 간격(px) */
const CLOUD_GAP = 150;
const STREAM_GAP = 90;
const FRAME_MS = 50;
const RELOAD_MS = 10 * 60_000;
/** 지도에서는 실제보다 훨씬 빨라야 움직임이 보인다: 1m/s당 px/초 */
const CLOUD_PX = 1.6;

const noise = (x: number, y: number, k: number): number => {
  const v = Math.sin(x * 127.1 + y * 311.7 + k * 74.7) * 43758.5453;
  return v - Math.floor(v);
};

/** 뭉게구름 한 장. shape마다 모양이 다르다. */
function cloudSprite(shape: number, color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 170;
  const ctx = canvas.getContext("2d")!;
  for (let i = 0; i < 34; i += 1) {
    // 가운데로 갈수록 크고 짙게 뭉친다
    const angle = noise(i, shape, 1) * Math.PI * 2, far = noise(i, shape, 2), r = 40 - far * 18;
    const x = 128 + Math.cos(angle) * far * 84, y = 85 + Math.sin(angle) * far * 40;
    const soft = ctx.createRadialGradient(x, y, 0, x, y, r);
    soft.addColorStop(0, `rgba(${color},0.34)`);
    soft.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = soft;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return canvas;
}

/** 날씨 그림을 지도에 얹는다. 돌려준 함수를 부르면 걷어 낸다. */
export function addSeaWeather(map: LeafletMap): () => void {
  const pane = map.getPane(PANE) ?? map.createPane(PANE, map.getPane("norotatePane"));
  pane.style.zIndex = "1";
  pane.style.pointerEvents = "none";
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  pane.appendChild(canvas);
  const ctx = canvas.getContext("2d")!;
  const [fair, dark] = ["255,255,255", "112,126,140"].map((color) => [0, 1, 2, 3].map((shape) => cloudSprite(shape, color))) as [HTMLCanvasElement[], HTMLCanvasElement[]];
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let grid: SeaWeatherGrid | null = null, sea: Sea | null = null, frame = 0, drawnAt = 0, zooming = false, gone = false;
  let drift: [number, number] = [0, 0];

  /** 화면에 걸리는 바다 위의 자리들을 gap 간격으로 훑는다. 지도를 끌어도 자리는 땅에 붙어 있다. */
  const eachSpot = (gap: number, shift: readonly [number, number], draw: (x: number, y: number, w: SeaWeather, col: number, row: number) => void): void => {
    const size = map.getSize();
    const corners = [[0, 0], [size.x, 0], [0, size.y], [size.x, size.y]].map(([x, y]) => map.project(map.containerPointToLatLng([x!, y!]), map.getZoom()));
    const xs = corners.map((p) => p.x - shift[0]), ys = corners.map((p) => p.y - shift[1]);
    for (let row = Math.floor(Math.min(...ys) / gap) - 1; row <= Math.max(...ys) / gap + 1; row += 1) {
      for (let col = Math.floor(Math.min(...xs) / gap) - 1; col <= Math.max(...xs) / gap + 1; col += 1) {
        const at = map.unproject([(col + noise(col, row, 1)) * gap + shift[0], (row + noise(col, row, 2)) * gap + shift[1]], map.getZoom());
        if (!seaAt(sea!, { lat: at.lat, lon: at.lng })) continue;
        const w = weatherAt(grid!, at.lat, at.lng);
        if (!w) continue;
        const { x, y } = map.latLngToContainerPoint(at);
        draw(x, y, w, col, row);
      }
    }
  };

  const draw = (now: number, dt: number): void => {
    const size = map.getSize();
    if (canvas.width !== size.x || canvas.height !== size.y) Object.assign(canvas, { width: size.x, height: size.y });
    const { x: paneX, y: paneY } = map.containerPointToLayerPoint([0, 0]);
    canvas.style.transform = `translate(${paneX}px, ${paneY}px)`;
    ctx.clearRect(0, 0, size.x, size.y);
    if (!grid || !sea) return;
    const middle = map.getCenter(), here = weatherAt(grid, middle.lat, middle.lng);
    if (here) drift = [drift[0] + here.wind[0] * CLOUD_PX * dt, drift[1] - here.wind[1] * CLOUD_PX * dt];
    const turn = ((map as LeafletMap & { getBearing?: () => number }).getBearing?.() ?? 0) * (Math.PI / 180);
    const toScreen = ([east, north]: [number, number]): [number, number] => [east * Math.cos(turn) + north * Math.sin(turn), east * Math.sin(turn) - north * Math.cos(turn)];
    const t = now / 1000;

    // 조류: 흐르는 쪽으로 짧은 물결이 지나간다
    ctx.lineCap = "round";
    ctx.lineWidth = 2;
    eachSpot(STREAM_GAP, [0, 0], (x, y, w, col, row) => {
      const strong = strengthOf(w.current);
      if (strong < 0.08) return;
      const [dx, dy] = toScreen([w.current[0] / strong, w.current[1] / strong]);
      const phase = (t * (0.15 + strong * 0.25) + noise(col, row, 5)) % 1, go = (phase - 0.5) * 46, long = 7 + Math.min(1.5, strong) * 12;
      ctx.strokeStyle = `rgba(190,240,255,${(Math.sin(phase * Math.PI) * Math.min(0.6, 0.22 + strong * 0.3)).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(x + dx * go, y + dy * go);
      ctx.lineTo(x + dx * (go - long), y + dy * (go - long));
      ctx.stroke();
    });

    // 구름과 비: 구름양만큼의 자리에만 구름이 뜨고, 비가 오는 자리의 구름은 어둡다
    eachSpot(CLOUD_GAP, drift, (x, y, w, col, row) => {
      const wet = w.rain >= 0.1, seat = noise(col, row, 3) * 100;
      if (!wet && seat >= w.cloud) return;
      const wide = CLOUD_GAP * (1.25 + noise(col, row, 4) * 0.7);
      ctx.globalAlpha = Math.min(0.7, 0.35 + Math.max(0, w.cloud - seat) / 180);
      ctx.drawImage((wet ? dark : fair)[Math.floor(noise(col, row, 6) * 4)]!, x - wide / 2, y - wide / 3, wide, wide * 0.66);
      ctx.globalAlpha = 1;
      if (!wet) return;
      const [wx, wy] = toScreen(w.wind), drops = 8 + Math.round(Math.min(1, w.rain / 6) * 16);
      ctx.strokeStyle = "rgba(214,234,248,0.6)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < drops; i += 1) {
        const fall = (t * 1.6 + noise(col, row, 20 + i)) % 1;
        const rx = x + (noise(col, row, 50 + i) - 0.5) * wide * 0.9 + wx * fall * 2, ry = y + (noise(col, row, 80 + i) - 0.5) * wide * 0.5 + fall * 34 + wy * fall;
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx + wx * 0.5, ry + 9);
      }
      ctx.stroke();
      ctx.lineWidth = 2;
    });
  };

  const redraw = (): void => { if (!zooming) draw(performance.now(), 0); };
  const tick = (now: number): void => {
    frame = requestAnimationFrame(tick);
    if (zooming || still.matches || now - drawnAt < FRAME_MS) return;
    draw(now, Math.min(0.2, (now - drawnAt) / 1000));
    drawnAt = now;
  };
  // 확대·축소하는 동안에는 자리가 맞지 않으므로 숨긴다
  const zoomStart = (): void => { zooming = true; canvas.style.display = "none"; };
  const zoomEnd = (): void => { zooming = false; canvas.style.display = ""; redraw(); };
  map.on("move rotate resize", redraw).on("zoomstart", zoomStart).on("zoomend", zoomEnd);
  const load = (): void => {
    void Promise.all([fetchSeaWeather(), loadSea()]).then(([weather, chart]) => {
      if (gone || !weather) return;
      const first = !grid;
      [grid, sea] = [weather, chart];
      if (first) frame = requestAnimationFrame(tick);
      redraw();
    }).catch((error: unknown) => console.error("[sea] 바다 날씨를 그리지 못했습니다", error));
  };
  load();
  const timer = window.setInterval(load, RELOAD_MS);
  return () => {
    gone = true;
    cancelAnimationFrame(frame);
    window.clearInterval(timer);
    map.off("move rotate resize", redraw).off("zoomstart", zoomStart).off("zoomend", zoomEnd);
    canvas.remove();
  };
}
