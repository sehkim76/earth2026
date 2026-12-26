// 전장 둘레의 실제 지형을 게임 그림체로 그린다 (화면 표시만, 전투 계산과 무관).
// - 산 높낮이와 바다: 공개 고도 타일(Mapzen Terrain Tiles, SRTM 등). 0m 이하를 바다로 본다
// - 길: 게임의 도로 자료(public/walkable/roads, © OpenStreetMap contributors)
// - 숲·고을·들판: 서버가 보낸 둘레 칸(BattlePlace)
// 카메라가 바라보는 쪽(-z)에 바다나 높은 산이 오게 지도를 통째로 돌린다. 전장 한가운데는 싸울 수 있게 평평하게 두고 둘레로 갈수록 실제 높이를 살린다.
// 자료를 받지 못하면 그 부분만 평평하거나 비어 보인다.

import * as T from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { BALL, BOX, CONE, CYLINDER, merge, paint } from "@/components/battle/mass/mass-models";
import { HARBOR_SEA, HARBOR_WATER_Y, QUAY_X } from "@/components/city/harbor-dock";
import type { BattlePlace } from "@/lib/mass-battle/terrain";
import { toonMaterial } from "@/lib/toon-lighting";

type Kind = "." | "w" | "t" | "c";

const SKY: Readonly<Record<Kind, number>> = { ".": 0xbfd8e6, w: 0xb9d0cf, t: 0xcfd8da, c: 0xb5dcec };
const GROUND: Readonly<Record<Kind, number>> = { ".": 0x86a95c, w: 0x6a8d4d, t: 0xb09c70, c: 0xd9c58f };
const MOUNTAIN = 0x4f7a48;
const SAND = 0xe3d09b;

/** 이 높이(m) 이하를 바다로 본다 (바닷가 둘레에서만: 내륙 저지대는 땅) */
const SEA_M = 0.3;
const hasCoast = (place: BattlePlace): boolean => place.cells.some((row) => row.includes("c"));

/** 화면 1칸(m)에 담는 실제 거리(m) */
const SHRINK = 4;
/** 산이 납작해 보이지 않게 높이를 키우는 배율과 가장 높은 산 */
const LIFT = 1.6;
const PEAK = 50;
/** 땅 한 변(m)과 나눈 칸 수 */
const SIZE = 720;
const CELLS = 144;
/** 평평한 전장에서 실제 높이로 넘어가는 폭(m) */
const BLEND = 70;
/** 공성전에서 성곽이 차지하는 깊이 (앞 성벽에서 뒤로) */
const CASTLE_DEPTH = 92;
/** 전장에서 가까운 순서로 자세한 모델을 쓰는 수 (종류마다). 나머지 집은 가벼운 Tripo 모델, 나무는 단순한 모델. */
const NEAR_HOUSES = 90;
const NEAR_TREES = 160;

/** 해상전의 물 높이 (갑판이 0) */
export const SEA_Y = -4.2;
/** 해상전에서 배가 다니도록 늘 바다로 비워 두는 절반 너비·깊이 (ships.ts의 이동 한계보다 넓다) */
const CLEAR_X = 205;
const CLEAR_Z = 152;

const M_LAT = 110540;
const mLon = (lat: number): number => 111320 * Math.cos((lat * Math.PI) / 180);

export interface MassTerrain {
  group: T.Group;
  /** 땅 높이 */
  heightAt: (x: number, z: number) => number;
}

/** 지도를 돌린 각도까지 담은 위치 (turn 0이면 북쪽이 -z) */
interface View extends BattlePlace {
  turn: number;
}

const toLatLon = (view: View, x: number, z: number): [number, number] => {
  const c = Math.cos(view.turn), s = Math.sin(view.turn);
  return [view.lat - ((x * s + z * c) * SHRINK) / M_LAT, view.lon + ((x * c - z * s) * SHRINK) / mLon(view.lat)];
};

const kindAt = (place: View | null, x: number, z: number): Kind => {
  if (!place) return ".";
  const [lat, lon] = toLatLon(place, x, z);
  return (place.cells[Math.floor((lat - place.south) / place.cellLat)]?.[Math.floor((lon - place.west) / place.cellLon)] ?? ".") as Kind;
};

/** 하늘·땅 바탕색 (지형을 받기 전에 먼저 칠한다) */
export function terrainColors(place: BattlePlace | null): { sky: number; ground: number } {
  if (place?.sea) return { sky: SKY.c, ground: HARBOR_SEA };
  const kind = kindAt(place && { ...place, turn: 0 }, 0, 0);
  return { sky: SKY[kind], ground: GROUND[kind] };
}

// ── 자료 받기 ─────────────────────────────────────────────────────────────

const TILE_ZOOM = 12;
const TILE = 256;
const TIMEOUT_MS = 6000;

async function tileHeights(tx: number, ty: number): Promise<Float32Array> {
  const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${TILE_ZOOM}/${tx}/${ty}.png`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    referrerPolicy: "no-referrer",
  });
  if (!res.ok) throw new Error(`elevation ${res.status}`);
  const image = await createImageBitmap(await res.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = TILE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(image, 0, 0);
  image.close();
  const px = ctx.getImageData(0, 0, TILE, TILE).data;
  return Float32Array.from({ length: TILE * TILE }, (_, i) => px[i * 4]! * 256 + px[i * 4 + 1]! + px[i * 4 + 2]! / 256 - 32768);
}

/** 위도·경도 → 실제 해발고도(m) */
async function loadElevation(place: BattlePlace): Promise<(lat: number, lon: number) => number> {
  const world = TILE * 2 ** TILE_ZOOM;
  const toPixel = (lat: number, lon: number): [number, number] =>
    [((lon + 180) / 360) * world, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world];
  // 어느 쪽으로 돌려도 모자라지 않게 대각선 길이만큼 받는다
  const reach = (SIZE / 2) * Math.SQRT2 * SHRINK, dLat = reach / M_LAT, dLon = reach / mLon(place.lat);
  const [x0, y0] = toPixel(place.lat + dLat, place.lon - dLon), [x1, y1] = toPixel(place.lat - dLat, place.lon + dLon);
  const tiles = new Map<string, Float32Array>();
  const jobs: Promise<void>[] = [];
  for (let ty = Math.floor(y0 / TILE); ty <= Math.floor((y1 + 1) / TILE); ty += 1)
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x1 + 1) / TILE); tx += 1)
      jobs.push(tileHeights(tx, ty).then((h) => void tiles.set(`${tx}:${ty}`, h)));
  await Promise.all(jobs);
  const pixel = (x: number, y: number): number => {
    const tx = Math.floor(x / TILE), ty = Math.floor(y / TILE);
    return tiles.get(`${tx}:${ty}`)?.[(y - ty * TILE) * TILE + x - tx * TILE] ?? 0;
  };
  return (lat, lon) => {
    const [fx, fy] = toPixel(lat, lon);
    const ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
    return (pixel(ix, iy) * (1 - u) + pixel(ix + 1, iy) * u) * (1 - v) + (pixel(ix, iy + 1) * (1 - u) + pixel(ix + 1, iy + 1) * u) * v;
  };
}

type Line = Array<[number, number]>;

/** 바다가 가장 넓거나 땅이 가장 높은 쪽이 화면 뒤편에 오게 하는 각도 */
function scenicTurn(place: BattlePlace, elevation: (lat: number, lon: number) => number): number {
  const base = elevation(place.lat, place.lon);
  const coast = hasCoast(place);
  let best = 0, bestScore = -Infinity;
  for (let k = 0; k < 16; k += 1) {
    const turn = (k / 16) * Math.PI * 2;
    let score = 0;
    for (let spread = -0.5; spread <= 0.5; spread += 0.25) {
      for (let r = 100; r <= 260; r += 20) {
        // 카메라는 비스듬히 본다 (mass-stage의 camYaw)
        const a = spread + 0.45;
        const metres = elevation(...toLatLon({ ...place, turn }, -Math.sin(a) * r, -Math.cos(a) * r));
        score += coast && metres <= SEA_M ? 60 : Math.min(60, Math.max(-20, metres - base));
      }
    }
    if (score > bestScore) [best, bestScore] = [turn, score];
  }
  return best;
}

/** 항구: 실제 바다가 선착장 쪽(+x)에, 땅이 그 뒤에 오게 하는 각도 */
function harborTurn(place: BattlePlace, elevation: (lat: number, lon: number) => number): number {
  let best = 0, bestScore = -Infinity;
  for (let k = 0; k < 32; k += 1) {
    const turn = (k / 32) * Math.PI * 2;
    const isSea = (x: number, z: number): boolean => elevation(...toLatLon({ ...place, turn }, x, z)) <= SEA_M;
    let score = 0;
    for (let a = -0.9; a < 1; a += 0.3) {
      for (let r = 40; r <= 260; r += 20) {
        score += (isSea(Math.cos(a) * r, Math.sin(a) * r) ? 1 : 0) + (isSea(-Math.cos(a) * r, Math.sin(a) * r) ? 0 : 0.5);
        // 정문 길이 바다로 들어가지 않게 문 앞도 땅인 쪽을 고른다
        if (r <= 160 && !isSea(Math.sin(a) * r * 0.6, Math.cos(a) * r)) score += 0.5;
      }
    }
    if (score > bestScore) [best, bestScore] = [turn, score];
  }
  return best;
}

/** 해상전: 가까운 뭍이 화면 뒤편에 오고 카메라 쪽은 트이게 하는 각도 */
function shoreTurn(place: BattlePlace, elevation: (lat: number, lon: number) => number): number {
  let best = 0, bestScore = -Infinity;
  for (let k = 0; k < 32; k += 1) {
    const turn = (k / 32) * Math.PI * 2;
    let score = 0;
    for (let spread = -0.6; spread <= 0.6; spread += 0.2) {
      for (let r = 170; r <= 350; r += 20) {
        // 카메라는 비스듬히 본다 (mass-stage의 camYaw)
        const x = Math.sin(spread + 0.45) * r, z = Math.cos(spread + 0.45) * r;
        const back = elevation(...toLatLon({ ...place, turn }, -x, -z)), front = elevation(...toLatLon({ ...place, turn }, x, z));
        score += (back > SEA_M ? 30 + Math.min(60, back) : 0) - (front > SEA_M ? 20 + Math.min(40, front) : 0);
      }
    }
    if (score > bestScore) [best, bestScore] = [turn, score];
  }
  return best;
}

/** 배가 다니는 바다 바깥의 둘레에 섬이나 뭍이 있나 */
function landInSight(place: BattlePlace, turn: number, elevation: (lat: number, lon: number) => number): boolean {
  let land = 0;
  for (let x = -340; x <= 340; x += 20)
    for (let z = -340; z <= 340; z += 20)
      if (Math.hypot(x, z) <= 340 && (Math.abs(x) > CLEAR_X || Math.abs(z) > CLEAR_Z) && elevation(...toLatLon({ ...place, turn }, x, z)) > 2) land += 1;
  return land >= 4;
}

/** 둘레의 길 [동쪽 m, 남쪽 m] */
async function loadRoads(place: BattlePlace): Promise<Line[]> {
  const get = async (path: string): Promise<unknown> => {
    const res = await fetch(path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${path} ${res.status}`);
    return res.json();
  };
  const kx = mLon(place.lat) / SHRINK, kz = M_LAT / SHRINK, half = (SIZE / 2) * Math.SQRT2;
  const boxes = (await get("/walkable/index.json")) as Record<string, [number, number, number, number]>;
  const near = Object.entries(boxes).filter(([, [w, s, e, n]]) =>
    (w - place.lon) * kx < half && (e - place.lon) * kx > -half && (s - place.lat) * kz < half && (n - place.lat) * kz > -half);
  const loaded = await Promise.allSettled(near.map(([id]) => get(`/walkable/roads/${encodeURIComponent(id)}.json`)));
  return loaded
    .flatMap((r) => (r.status === "fulfilled" ? (r.value as { roads: Line[] }).roads : []))
    .map((line) => line.map(([lon, lat]): [number, number] => [(lon - place.lon) * kx, (place.lat - lat) * kz]))
    .filter((line) => line.some(([x, z]) => Math.abs(x) < half && Math.abs(z) < half));
}

// ── 모델 ──────────────────────────────────────────────────────────────────
// 전장 가까이는 Tripo 모델(scripts/bake-battle-props.mjs로 줄인 것), 먼 집은 더 줄인 -far 모델, 먼 나무와 못 받은 모델은 아래의 단순한 모델로 그린다.

type HouseName = "giwa-a" | "giwa-b" | "choga-a" | "choga-b";
type PropName = HouseName | `${HouseName}-far` | "conifer" | "roundtree" | "pine" | "rock-a" | "rock-b" | "bush" | "rice-stack" | "sailboat" | "warship-hull" | "warship-mast";

/** 못 받으면 null. 전투마다 새로 읽어 화면을 닫을 때 같이 정리된다. */
export async function loadProp(name: PropName, gradient: T.Texture, painted: T.Material): Promise<{ geometry: T.BufferGeometry; material: T.Material } | null> {
  try {
    const res = await fetch(`/models/battle/${name}.glb`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${name} ${res.status}`);
    const { scene } = await new GLTFLoader().parseAsync(await res.arrayBuffer(), "");
    const mesh = scene.getObjectByProperty("isMesh", true) as T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>;
    // -far 모델은 그림 없이 꼭짓점에 색이 있다
    const material = mesh.material.map ? toonMaterial({ map: mesh.material.map, gradientMap: gradient }) : painted;
    mesh.material.dispose();
    return { geometry: mesh.geometry, material };
  } catch (error: unknown) {
    console.error("[battle] 배경 모델을 받지 못했습니다:", name, error);
    return null;
  }
}

const conifer = (): T.BufferGeometry => merge([
  paint(CYLINDER, 0x6b4a30, 0, 0.8, 0, 0.35, 1.8, 0.35),
  paint(CONE, 0x3f7a4a, 0, 3.4, 0, 2.4, 4, 2.4),
  paint(CONE, 0x4b8a52, 0, 5.6, 0, 1.7, 3.2, 1.7),
]);

const roundTree = (): T.BufferGeometry => merge([
  paint(CYLINDER, 0x6f4e33, 0, 1.2, 0, 0.35, 2.6, 0.35),
  paint(BALL, 0x6b9a45, 0, 4, 0, 2.3, 2.1, 2.3),
  paint(BALL, 0x7daa50, 0.9, 5, 0.5, 1.5, 1.4, 1.5),
]);

/** 바닷가 소나무: 굽은 줄기에 납작한 잎 */
const pine = (): T.BufferGeometry => merge([
  paint(CYLINDER, 0x7a4b34, 0.3, 2.4, 0, 0.3, 5, 0.3, 0, -0.14),
  paint(BALL, 0x3c6e48, 0.8, 5.4, 0, 2.6, 0.9, 2.2),
  paint(BALL, 0x47804f, -0.6, 4.3, 0.4, 1.7, 0.7, 1.5),
]);

/** 맞배지붕 집 (기와집·초가집). 바닥돌을 깊게 묻어 비탈에서도 뜨지 않는다. */
const house = (roof: number, wall: number): T.BufferGeometry => {
  const slope = Math.atan2(2, 3.4);
  return merge([
    paint(BOX, 0x8b8577, 0, -1.3, 0, 8.4, 3.4, 5.6),
    paint(BOX, wall, 0, 1.7, 0, 7.6, 2.8, 4.8),
    paint(BOX, 0x5a3b27, 0, 1.4, 2.42, 1.5, 2.2, 0.1),
    paint(BOX, roof, 0, 3.9, 1.65, 9.4, 0.4, 4.1, slope),
    paint(BOX, roof, 0, 3.9, -1.65, 9.4, 0.4, 4.1, -slope),
    paint(BOX, 0x4a443c, 0, 5, 0, 9.5, 0.4, 0.5),
  ]);
};

interface Spot {
  x: number;
  z: number;
  yaw: number;
  scale: number;
  /** 적지 않으면 그 자리의 땅 높이 */
  y?: number;
}

/** 0~1 사이 고정 난수 (같은 자리는 늘 같은 모습) */
const noise = (a: number, b: number): number => {
  const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

// ── 짓기 ──────────────────────────────────────────────────────────────────

/** 해상전의 바다: 배가 움직이는 것이 보이게 잔물결을 흩뿌린다 (배는 mass-ships.ts) */
function openSea(): MassTerrain {
  const group = new T.Group();
  const water = new T.Mesh(new T.PlaneGeometry(SIZE * 2, SIZE * 2), new T.MeshBasicMaterial({ color: HARBOR_SEA }));
  water.rotation.x = -Math.PI / 2;
  water.position.y = SEA_Y;
  const waves = Array.from({ length: 900 }, (_, i) => paint(BOX, i % 3 ? 0x8fd0dc : 0xd6f1f2, (noise(i, 1) - 0.5) * 760, 0, (noise(i, 2) - 0.5) * 760, 2 + noise(i, 3) * 5, 0.04, 0.22));
  const foam = new T.Mesh(merge(waves), new T.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55 }));
  foam.position.y = SEA_Y + 0.05;
  group.add(water, foam);
  return { group, heightAt: () => SEA_Y };
}

/** harbor면 성의 +x 쪽을 실제 바다로 연다. at.sea면 해상전이라 한가운데를 바다로 비우고 둘레의 실제 해안을 세운다 (뭍이 안 보이면 바다만). soldiers가 0이면 싸울 마당 없이 성곽 둘레만 평평하다 (성 화면). */
export async function buildMassTerrain(
  at: BattlePlace | null,
  material: T.Material,
  gradient: T.Texture,
  soldiers: number,
  wall: { z: number; half: number } | null,
  harbor = false,
): Promise<MassTerrain> {
  const afloat = !!at?.sea;
  const [metresAt, mapRoads] = await Promise.all([
    at ? loadElevation(at).catch(() => null) : null,
    at ? loadRoads(at).catch((): Line[] => []) : [],
  ]);
  if (at && afloat && (!metresAt || !landInSight(at, shoreTurn(at, metresAt), metresAt))) return openSea();
  const place: View | null = at && { ...at, turn: metresAt ? (afloat ? shoreTurn : harbor ? harborTurn : scenicTurn)(at, metresAt) : 0 };
  const elevation = place && metresAt ? (x: number, z: number): number => metresAt(...toLatLon(place, x, z)) : null;
  const cosT = Math.cos(place?.turn ?? 0), sinT = Math.sin(place?.turn ?? 0);
  const roads = mapRoads.map((line) => line.map(([e, s]): [number, number] => [e * cosT + s * sinT, s * cosT - e * sinT]));
  // 병사가 많을수록 넓게 서므로 평평한 곳도 넓힌다
  const edge = afloat ? CLEAR_Z : soldiers ? Math.min(128, 74 + soldiers * 0.018) : 44;
  /** 평평한 전장(공성전은 성곽도)에서 떨어진 거리. 0 이하는 전장 안. */
  const outside = (x: number, z: number): number => {
    if (afloat) {
      const ox = Math.abs(x) - CLEAR_X, oz = Math.abs(z) - CLEAR_Z;
      return Math.max(ox, oz) > 0 ? Math.hypot(Math.max(ox, 0), Math.max(oz, 0)) : Math.max(ox, oz);
    }
    const field = Math.hypot(x / 1.2, z) - edge;
    if (!wall) return field;
    const middle = wall.z + 12 - CASTLE_DEPTH / 2;
    const dx = Math.abs(x) - wall.half - 16, dz = Math.abs(z - middle) - CASTLE_DEPTH / 2 - 8;
    const castle = Math.max(dx, dz) > 0 ? Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) : Math.max(dx, dz);
    return soldiers ? Math.min(field, castle) : castle;
  };
  /** 선착장 앞은 높낮이 자료가 거칠어도 늘 물이다. 멀어지면 실제 해안선을 따른다. */
  const basin = (x: number, z: number): boolean =>
    harbor && !!wall && x > QUAY_X && x < QUAY_X + 130 && (!soldiers || z < wall.z - 2) && Math.abs(z - wall.z + 36) < 42 + (x - QUAY_X) * 0.7;
  // 항구는 안벽 위(0)와 바다의 높이 차가 선착장 모델과 맞아야 한다: scaleUp(0) = HARBOR_WATER_Y
  const base = harbor || afloat ? (-(afloat ? SEA_Y : HARBOR_WATER_Y) * SHRINK) / LIFT : Math.max(1, elevation?.(0, 0) ?? 1);
  const scaleUp = (metres: number): number => PEAK * Math.tanh(((metres - base) * LIFT) / SHRINK / PEAK);
  const seaY = scaleUp(0);

  // 꼭짓점마다 높이·바다 여부를 한 번만 구해 두고 나머지는 이 표에서 읽는다
  const N = CELLS + 1, step = SIZE / CELLS, half = SIZE / 2;
  const heights = new Float32Array(N * N);
  const sea = new Uint8Array(N * N);
  const coast = harbor || afloat || (!!place && hasCoast(place));
  for (let j = 0; j < N; j += 1) {
    for (let i = 0; i < N; i += 1) {
      const x = i * step - half, z = j * step - half, d = outside(x, z);
      // 성곽이나 배 가까이의 해안선이 반듯하게 잘리지 않게 물결 모양으로 만든다
      const wave = 12 + 6 * Math.sin(x / 13) + 5 * Math.cos(z / 11);
      if (basin(x, z) || (afloat && d <= wave)) {
        sea[j * N + i] = 1;
        heights[j * N + i] = seaY - 1.5;
        continue;
      }
      if (!elevation || d <= 0) continue;
      const metres = elevation(x, z);
      const t = Math.min(1, (afloat ? d - wave : d) / (harbor || afloat ? BLEND / 2 : BLEND)), ease = t * t * (3 - 2 * t);
      if (coast && metres <= SEA_M && d > (harbor ? wave : 0)) {
        sea[j * N + i] = 1;
        heights[j * N + i] = Math.min(seaY - 1.5, 0);
      } else heights[j * N + i] = afloat ? seaY + 0.7 + (Math.max(seaY + 0.7, scaleUp(metres)) - seaY - 0.7) * ease : scaleUp(metres) * ease;
    }
  }
  // 가까이서 보는 항구의 해안선은 톱니가 보이지 않게 이웃 높이와 섞는다
  for (let pass = 0; (harbor || afloat) && pass < 3; pass += 1) {
    const before = heights.slice();
    for (let j = 1; j < N - 1; j += 1) {
      for (let i = 1; i < N - 1; i += 1) {
        const k = j * N + i;
        if (outside(i * step - half, j * step - half) <= 0) continue;
        heights[k] = (before[k]! * 4 + before[k - 1]! + before[k + 1]! + before[k - N]! + before[k + N]!) / 8;
      }
    }
  }
  const cell = (v: number): number => Math.min(CELLS - 1, Math.max(0, Math.floor((v + half) / step)));
  const near = (x: number, z: number): number => Math.min(N - 1, Math.max(0, Math.round((z + half) / step))) * N + Math.min(N - 1, Math.max(0, Math.round((x + half) / step)));
  // 땅 메시와 같은 삼각형 위의 높이 (PlaneGeometry는 칸을 왼쪽 아래-오른쪽 위 대각선으로 나눈다)
  const heightAt = (x: number, z: number): number => {
    const i = cell(x), j = cell(z);
    const u = Math.min(1, Math.max(0, (x + half) / step - i)), v = Math.min(1, Math.max(0, (z + half) / step - j));
    const a = heights[j * N + i]!, b = heights[(j + 1) * N + i]!, c = heights[(j + 1) * N + i + 1]!, d = heights[j * N + i + 1]!;
    return u + v <= 1 ? a + (d - a) * u + (b - a) * v : c + (b - c) * (1 - u) + (d - c) * (1 - v);
  };
  const steepAt = (x: number, z: number): number => Math.hypot(heightAt(x + 4, z) - heightAt(x - 4, z), heightAt(x, z + 4) - heightAt(x, z - 4)) / 8;

  const group = new T.Group();
  const geo = new T.PlaneGeometry(SIZE, SIZE, CELLS, CELLS);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute("position");
  for (let k = 0; k < N * N; k += 1) {
    // 항구의 돌마당과 겹쳐 깜빡이지 않게 마당 밑의 땅은 조금 내린다
    const yard = harbor && wall && Math.abs(pos.getX(k)) < 43 && pos.getZ(k) < wall.z - 1 && pos.getZ(k) > wall.z - 71;
    pos.setY(k, heights[k]! - (yard && !sea[k] ? 0.4 : 0));
  }
  geo.computeVertexNormals();
  const stacks: Spot[] = [];
  const map = new T.CanvasTexture(paintGround(place, roads, heights, sea, N, outside, stacks));
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  group.add(new T.Mesh(geo, toonMaterial({ map, gradientMap: gradient })));

  const isSea = (x: number, z: number): boolean => sea[near(x, z)] === 1;
  if (afloat) group.add(openSea().group);
  else if (sea.some(Boolean)) {
    const water = new T.Mesh(new T.PlaneGeometry(1400, 1400), new T.MeshBasicMaterial({ color: harbor ? HARBOR_SEA : 0x4a9fb8 }));
    water.rotation.x = -Math.PI / 2;
    // 전장이 바다보다 낮아 보이는 일이 없게 땅보다 조금 아래에 둔다
    water.position.y = Math.min(-0.5, seaY);
    group.add(water);
  }

  const jobs: Promise<void>[] = [];
  // 화면 밖은 그리지 않게 전장 둘레를 방향별로 8조각 내어 세운다
  const stand = (geometry: T.BufferGeometry, look: T.Material, spots: Spot[], sink: number): void => {
    const o = new T.Object3D();
    for (let sector = 0; sector < 8; sector += 1) {
      const mine = spots.filter((s) => Math.floor((Math.atan2(s.z, s.x) / Math.PI + 1) * 4) % 8 === sector);
      if (!mine.length) continue;
      const mesh = new T.InstancedMesh(geometry, look, mine.length);
      mine.forEach((s, i) => {
        o.position.set(s.x, (s.y ?? heightAt(s.x, s.z)) - sink, s.z);
        o.rotation.y = s.yaw;
        o.scale.setScalar(s.scale);
        o.updateMatrix();
        mesh.setMatrixAt(i, o.matrix);
      });
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
  };
  /** names를 번갈아 세운다. 못 받은 모델은 단순한 모델 spare로 대신한다. */
  const put = (names: PropName[], spots: Spot[], sink = 0, spare?: T.BufferGeometry): void => {
    names.forEach((name, k) => {
      const mine = spots.filter((_, i) => i % names.length === k);
      if (!mine.length) return;
      jobs.push(loadProp(name, gradient, material).then((prop) => {
        if (prop) stand(prop.geometry, prop.material, mine, sink);
        else if (spare) stand(spare, material, mine, sink);
      }));
    });
  };
  // 자리는 전장에서 가까운 순서로 온다: 앞쪽은 자세한 모델, 나머지는 가벼운 모델
  const putHouses = (names: HouseName[], spots: Spot[], spare: T.BufferGeometry): void => {
    put(names, spots.slice(0, NEAR_HOUSES), 0.1, spare);
    put(names.map((name) => `${name}-far` as const), spots.slice(NEAR_HOUSES), 0.1, spare);
  };
  const putTrees = (name: PropName, spots: Spot[], simple: T.BufferGeometry): void => {
    put([name], spots.slice(0, NEAR_TREES), 0.4, simple);
    stand(simple, material, spots.slice(NEAR_TREES), 0.4);
  };

  // 길가의 집: 실제 길을 따라 고을은 촘촘히, 들판·바닷가는 드문드문
  const taken = new Set<string>();
  const slot = (x: number, z: number, size: number): string => `${size}:${Math.round(x / size)}:${Math.round(z / size)}`;
  const tiled: Spot[] = [], thatched: Spot[] = [];
  const share: Readonly<Record<Kind, number>> = { t: 0.75, c: 0.35, ".": 0.14, w: 0.04 };
  for (const line of roads) {
    for (let i = 1; i < line.length; i += 1) {
      const [ax, az] = line[i - 1]!, [bx, bz] = line[i]!;
      const len = Math.hypot(bx - ax, bz - az);
      for (let at = 0; at < len; at += 3) {
        const x = ax + ((bx - ax) * at) / len, z = az + ((bz - az) * at) / len;
        taken.add(slot(x, z, 4));
      }
    }
  }
  const lots: Array<{ x: number; z: number; yaw: number; d: number }> = [];
  for (const line of roads) {
    for (let i = 1; i < line.length; i += 1) {
      const [ax, az] = line[i - 1]!, [bx, bz] = line[i]!;
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 5) continue;
      const nx = -(bz - az) / len, nz = (bx - ax) / len;
      for (let at = 5; at <= len; at += 11) {
        for (const side of [-1, 1]) {
          const x = ax + ((bx - ax) * at) / len + nx * side * 6.5, z = az + ((bz - az) * at) / len + nz * side * 6.5;
          const d = outside(x, z);
          if (d < 6 || Math.abs(x) > half - 20 || Math.abs(z) > half - 20 || noise(x, z) > share[kindAt(place, x, z)]) continue;
          // 문이 길을 바라본다
          lots.push({ x, z, yaw: Math.atan2(-nx * side, -nz * side), d });
        }
      }
    }
  }
  // 전장에서 가까운 자리부터 채운다
  for (const { x, z, yaw } of lots.sort((p, q) => p.d - q.d)) {
    if (tiled.length + thatched.length >= 420) break;
    if (taken.has(slot(x, z, 4)) || taken.has(slot(x, z, 11)) || isSea(x, z) || steepAt(x, z) > 0.35) continue;
    taken.add(slot(x, z, 11));
    (kindAt(place, x, z) === "t" && noise(x, z) < 0.45 ? tiled : thatched).push({
      x, z, yaw, scale: 0.95 + noise(z, x) * 0.25,
      // 비탈에서 아래쪽이 뜨지 않게 가장 낮은 모서리에 맞춘다
      y: Math.min(heightAt(x - 4, z - 4), heightAt(x + 4, z - 4), heightAt(x - 4, z + 4), heightAt(x + 4, z + 4)),
    });
  }
  putHouses(["giwa-a", "giwa-b"], tiled, house(0x4b5158, 0xe4d8bd));
  putHouses(["choga-a", "choga-b"], thatched, house(0xc09a55, 0xcdb58a));
  put(["rice-stack"], stacks
    .filter(({ x, z }) => !isSea(x, z) && !taken.has(slot(x, z, 4)) && !taken.has(slot(x, z, 11)))
    .sort((p, q) => outside(p.x, p.z) - outside(q.x, q.z))
    .slice(0, 80));

  // 나무: 숲과 가파른 산은 빽빽하게, 그 밖은 드문드문. 전장 가까이는 촘촘하고 멀수록 성기다.
  const conifers: Spot[] = [], rounds: Spot[] = [], pines: Spot[] = [], rocks: Spot[] = [], bushes: Spot[] = [];
  const TRIES = 2600;
  for (let i = 0; i < TRIES; i += 1) {
    const r = edge + 5 + Math.pow(i / TRIES, 1.5) * (half - edge);
    const a = i * 2.39996;
    const x = Math.cos(a) * r * 1.2, z = Math.sin(a) * r;
    if (Math.abs(x) > half - 6 || Math.abs(z) > half - 6 || outside(x, z) < 4 || isSea(x, z) || taken.has(slot(x, z, 4)) || taken.has(slot(x, z, 11))) continue;
    const kind = kindAt(place, x, z), steep = steepAt(x, z), roll = noise(i, 3);
    const wooded = kind === "w" || steep > 0.3;
    const spot = { x, z, yaw: i, scale: 0.9 + noise(i, 7) * 0.6 };
    if (roll > (wooded ? 0.75 : 0.09)) {
      if (roll > 0.88 && bushes.length < 90) bushes.push(spot);
      continue;
    }
    // 바위는 바닷가와 가파른 산에만, 전장에서 떨어진 곳에 둔다
    if (roll < 0.03 && (kind === "c" || steep > 0.4) && outside(x, z) > 20) rocks.push(spot);
    else if (kind === "c" && !wooded) pines.push(spot);
    else (wooded && noise(i, 11) < 0.7 ? conifers : rounds).push(spot);
  }
  putTrees("conifer", conifers, conifer());
  putTrees("roundtree", rounds, roundTree());
  putTrees("pine", pines, pine());
  put(["rock-a", "rock-b"], rocks, 0.7);
  put(["bush"], bushes, 0.1);

  // 바다 위 돛단배
  const boats: Spot[] = [];
  for (let i = 0; i < 400 && boats.length < 5; i += 1) {
    const a = i * 2.39996, r = Math.max(edge + 25, harbor ? 120 : 0) + i * 0.5;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const open = (!afloat || outside(x, z) > 20) && [[0, 0], [18, 0], [-18, 0], [0, 18], [0, -18]].every(([dx, dz]) => isSea(x + dx!, z + dz!));
    if (open && boats.every((b) => Math.hypot(b.x - x, b.z - z) > 60)) boats.push({ x, z, y: Math.min(-0.5, seaY), yaw: i, scale: 1 });
  }
  put(["sailboat"], boats, 0.5);
  await Promise.all(jobs);
  return { group, heightAt };
}

/** 거둔 논의 볏단 자리는 stacks에 담는다. 땅 그림 한 장: 바탕색(들판·숲·고을·모래·산) → 풀 얼룩 → 논 → 실제 길 */
function paintGround(place: View | null, roads: Line[], heights: Float32Array, sea: Uint8Array, n: number, outside: (x: number, z: number) => number, stacks: Spot[]): HTMLCanvasElement {
  const half = SIZE / 2, step = SIZE / (n - 1);
  const small = document.createElement("canvas");
  small.width = small.height = n;
  const sctx = small.getContext("2d")!;
  const img = sctx.createImageData(n, n);
  const kindColor = Object.fromEntries(Object.entries(GROUND).map(([k, hex]) => [k, new T.Color().setHex(hex, T.LinearSRGBColorSpace)])) as Record<Kind, T.Color>;
  const mountain = new T.Color().setHex(MOUNTAIN, T.LinearSRGBColorSpace), sand = new T.Color().setHex(SAND, T.LinearSRGBColorSpace);
  const c = new T.Color();
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      const x = i * step - half, z = j * step - half, k = j * n + i;
      // 칸 경계가 네모나 보이지 않게 조금씩 흔들어 읽는다
      c.copy(kindColor[kindAt(place, x + (noise(i, j) - 0.5) * 50, z + (noise(j, i) - 0.5) * 50)]);
      const rise = Math.max(
        Math.abs((heights[Math.min(k + 1, n * n - 1)] ?? 0) - heights[k]!),
        Math.abs((heights[Math.min(k + n, n * n - 1)] ?? 0) - heights[k]!),
      ) / step;
      c.lerp(mountain, Math.min(0.9, Math.max(0, rise - 0.12) * 3));
      let shore = false;
      for (let dj = -2; dj <= 2 && !shore; dj += 1)
        for (let di = -2; di <= 2; di += 1)
          if (sea[Math.min(n - 1, Math.max(0, j + dj)) * n + Math.min(n - 1, Math.max(0, i + di))]) shore = true;
      if (shore) c.copy(sand);
      img.data.set([c.r * 255, c.g * 255, c.b * 255, 255], k * 4);
    }
  }
  sctx.putImageData(img, 0, 0);

  const size = 2048, k = size / SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  // 꼭짓점이 그림의 칸 가운데에 오도록 반 칸 밖까지 늘려 그린다
  ctx.drawImage(small, (-step / 2) * k, (-step / 2) * k, (SIZE + step) * k, (SIZE + step) * k);
  ctx.setTransform(k, 0, 0, k, size / 2, size / 2);

  for (let i = 0; i < 900; i += 1) {
    const r = Math.sqrt(i / 900) * half * 1.35, a = i * 2.39996;
    ctx.fillStyle = i % 2 ? "rgba(255,250,200,0.13)" : "rgba(40,60,20,0.10)";
    ctx.beginPath();
    ctx.ellipse(Math.cos(a) * r, Math.sin(a) * r, 3 + noise(i, 1) * 8, 2 + noise(i, 2) * 4, i, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let x = -half; x < half; x += 27) {
    for (let z = -half; z < half; z += 19) {
      const mx = x + 13, mz = z + 9;
      if (kindAt(place, mx, mz) !== "." || outside(mx, mz) < 14 || noise(x, z) > 0.8) continue;
      const at = Math.round((mz + half) / step) * n + Math.round((mx + half) / step);
      const lift = Math.abs((heights[at + 2] ?? 0) - (heights[at - 2] ?? 0)) + Math.abs((heights[at + 2 * n] ?? 0) - (heights[at - 2 * n] ?? 0));
      if (lift > 3) continue;
      ctx.fillStyle = "#94804f";
      ctx.fillRect(x, z, 26, 18);
      const green = noise(z, x) < 0.35;
      if (!green && noise(mx, mz) < 0.5) stacks.push({ x: mx - 6, z: mz, yaw: x, scale: 1 }, { x: mx - 2, z: mz + 2, yaw: z, scale: 0.9 });
      ctx.fillStyle = green ? "#9db64e" : "#cbb350";
      ctx.fillRect(x + 1, z + 1, 24, 16);
    }
  }
  ctx.lineCap = ctx.lineJoin = "round";
  for (const [color, width] of [["rgba(110,90,58,0.45)", 2.6], ["#d8c193", 1.9]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const line of roads) line.forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
    ctx.stroke();
  }
  return canvas;
}
