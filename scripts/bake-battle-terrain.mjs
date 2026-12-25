// 전투 배경에 쓸 지형 격자를 굽는다: 바닷가(c)·숲(w)·고을(t), 그 밖은 들판(.).
// 저장소에 이미 있는 자료만 쓴다: 도로(public/walkable/roads), 길가 숲(wooded-roadsides), 읍면동 경계(바깥선 = 해안선).
// 실행: node scripts/bake-battle-terrain.mjs
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const ROOT = new URL("../", import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(new URL(path, ROOT), "utf8"));

const CELL_LAT = 0.005; // 약 550m
const CELL_LON = 0.00625;
const LAT0 = 33, LON0 = 124.5;
const ROWS = 1130, COLS = 1184;
const COAST_M = 700;
/** 3×3칸 안의 1km²당 도로 길이(km)가 이보다 길면 고을 */
const TOWN_ROAD_KM = 14;
/** 3×3칸 안의 길가 자리 가운데 숲인 비율이 이보다 크면 숲 */
const WOOD_SHARE = 0.2;

const M_LAT = 110540;
const mLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);
const grid = () => new Float32Array(ROWS * COLS);
const add = (g, lon, lat, v) => {
  const x = Math.floor((lon - LON0) / CELL_LON), y = Math.floor((lat - LAT0) / CELL_LAT);
  if (x >= 0 && x < COLS && y >= 0 && y < ROWS) g[y * COLS + x] += v;
};
/** 선을 step(m) 간격의 점으로 나눠 방문한다 */
const along = (line, step, visit) => {
  for (let i = 1; i < line.length; i += 1) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i];
    const len = Math.hypot((bx - ax) * mLon(ay), (by - ay) * M_LAT);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k += 1) visit(ax + ((bx - ax) * (k + 0.5)) / n, ay + ((by - ay) * (k + 0.5)) / n, len / n);
  }
};

// 도로 길이
const road = grid();
for (const name of readdirSync(new URL("public/walkable/roads/", ROOT))) {
  for (const line of readJson(`public/walkable/roads/${name}`).roads) along(line, 100, (lon, lat, len) => add(road, lon, lat, len));
}

// 길가 자리와 그 가운데 숲 (자료 형식은 src/lib/resource-nodes.ts와 같다)
const BLOCK = 32, NODE_LON = 0.0125, NODE_LAT = 0.01;
const sites = grid(), wooded = grid();
const addSite = (g, col, row, cell, x, y) =>
  add(g, (col * BLOCK + (cell % BLOCK) + (x + 0.5) / 256) * NODE_LON, (row * BLOCK + Math.floor(cell / BLOCK) + (y + 0.5) / 256) * NODE_LAT, 1);
for (const row of readJson("src/lib/resource-roadsides/bands.json")) {
  for (const [col, packed] of Object.entries(readJson(`src/lib/resource-roadsides/${row}.json`))) {
    const data = Buffer.from(packed, "base64");
    for (let o = 0; o < data.length; ) {
      const cell = data.readUInt16LE(o), count = data[o + 2];
      o += 3;
      for (let i = 0; i < count; i += 1, o += 2) addSite(sites, Number(col), row, cell, data[o], data[o + 1]);
    }
  }
}
for (const [key, packed] of Object.entries(readJson("public/map-assets/wooded-roadsides.json").blocks)) {
  const [col, row] = key.split(":").map(Number);
  const data = Buffer.from(packed, "base64");
  for (let o = 0; o < data.length; o += 4) {
    const v = data.readUInt32LE(o);
    addSite(wooded, col, row, v >>> 16, v & 255, (v >>> 8) & 255);
  }
}

// 해안선: 한 읍면동만 쓰는 경계선. 휴전선은 바다가 아니라서 뺀다.
const coast = new Uint8Array(ROWS * COLS);
const topo = readJson("public/boundaries/kor_dong_hd.topojson");
const uses = new Map();
const count = (a) => (Array.isArray(a) ? a.forEach(count) : uses.set(a < 0 ? ~a : a, (uses.get(a < 0 ? ~a : a) ?? 0) + 1));
Object.values(topo.objects)[0].geometries.forEach((g) => g.arcs && count(g.arcs));
const { scale, translate } = topo.transform;
for (const [arc, n] of uses) {
  if (n !== 1) continue;
  let x = 0, y = 0;
  const line = topo.arcs[arc].map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]]);
  along(line, 200, (lon, lat) => {
    if (lat > 37.7 && lon > 126.6 && lon < 128.36) return;
    const cx = Math.floor((lon - LON0) / CELL_LON), cy = Math.floor((lat - LAT0) / CELL_LAT);
    for (let j = cy - 2; j <= cy + 2; j += 1) {
      for (let i = cx - 2; i <= cx + 2; i += 1) {
        if (i < 0 || i >= COLS || j < 0 || j >= ROWS) continue;
        const d = Math.hypot((LON0 + (i + 0.5) * CELL_LON - lon) * mLon(lat), (LAT0 + (j + 0.5) * CELL_LAT - lat) * M_LAT);
        if (d <= COAST_M) coast[j * COLS + i] = 1;
      }
    }
  });
}

const around = (g, x, y) => {
  let sum = 0;
  for (let j = Math.max(0, y - 1); j <= Math.min(ROWS - 1, y + 1); j += 1)
    for (let i = Math.max(0, x - 1); i <= Math.min(COLS - 1, x + 1); i += 1) sum += g[j * COLS + i];
  return sum;
};
const totals = {};
const rows = [];
for (let y = 0; y < ROWS; y += 1) {
  const km2 = (9 * CELL_LAT * M_LAT * CELL_LON * mLon(LAT0 + y * CELL_LAT)) / 1e6;
  let row = "";
  for (let x = 0; x < COLS; x += 1) {
    const kind = coast[y * COLS + x] ? "c"
      : around(road, x, y) / 1000 / km2 > TOWN_ROAD_KM ? "t"
      : around(wooded, x, y) > around(sites, x, y) * WOOD_SHARE ? "w"
      : ".";
    if (road[y * COLS + x]) totals[kind] = (totals[kind] ?? 0) + 1;
    row += kind;
  }
  // 이어지는 같은 글자는 "글자+개수"로 줄인다. 줄 끝 들판은 버린다.
  rows.push(row.replace(/\.+$/, "").replace(/(.)\1+/g, (run, ch) => ch + run.length));
}
writeFileSync(
  new URL("src/lib/mass-battle/terrain-grid.json", ROOT),
  `${JSON.stringify({ source: "© OpenStreetMap contributors (ODbL-1.0)", lat0: LAT0, lon0: LON0, cellLat: CELL_LAT, cellLon: CELL_LON, rows })}\n`,
);
console.log("도로가 있는 칸:", totals);
