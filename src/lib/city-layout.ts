// 성 안 배치: 건물 자리·길·장식의 기본 위치와 사용자가 옮긴 위치 (순수 모듈: 서버·화면 공용, three 금지).
//
// 저장하는 값(CityLayout)은 기본 배치와 다른 것만 담는다. 기본 배치를 고쳐도 손대지 않은 것은 새 기본을 따른다.

import type { BuildingKey } from "@/lib/city";

export interface LotDef {
  x: number;
  z: number;
  w: number;
  d: number;
}

export const WALL = { x0: -36, x1: 36, z0: -34, z1: 38, t: 2.6, h: 3.8, gate: 6 } as const;

/** 성 안 건물 자리 (정문은 +z 쪽) */
export type CityLotKey = BuildingKey | "gyeongdang";

export const LOTS: Record<CityLotKey, LotDef> = {
  keep: { x: 0, z: -21, w: 20, d: 14 },
  academy: { x: -21, z: -20, w: 12, d: 12 },
  storehouse: { x: 21, z: -20, w: 12, d: 12 },
  camp: { x: -24, z: -3, w: 11, d: 10 },
  mint: { x: -10, z: -3, w: 11, d: 10 },
  forge: { x: 10, z: -3, w: 11, d: 10 },
  tower: { x: 24, z: -3, w: 10, d: 10 },
  sawmill: { x: -24, z: 13.5, w: 11, d: 10 },
  quarry: { x: -10, z: 13.5, w: 11, d: 10 },
  barracks: { x: 10, z: 13.5, w: 11, d: 10 },
  range: { x: 24, z: 13.5, w: 11, d: 10 },
  gyeongdang: { x: -9, z: 28, w: 9, d: 9 },
  stable: { x: 20, z: 29, w: 13, d: 10 },
  // 성벽은 둘레 전체, 이름표는 정문 자리
  wall: { x: 0, z: WALL.z1, w: 16, d: 7 },
};

export interface CityRoad {
  x: number;
  z: number;
  w: number;
  d: number;
}

/** 정문과 이어진 큰길 (성 안·성 밖). 정문이 고정이라 옮기지 않는다. */
export const MAIN_ROADS: readonly CityRoad[] = [
  { x: 0, z: 11.5, w: 5, d: 53 },
  { x: 0, z: 80, w: 5.5, d: 84 },
];

const SIDE_ROADS: readonly CityRoad[] = [
  { x: 0, z: 6, w: 66, d: 4 },
  { x: 0, z: 21, w: 66, d: 4 },
  { x: -10, z: -11.5, w: 26, d: 3 },
  { x: 14, z: -11.5, w: 22, d: 3 },
  { x: -17, z: -11.5, w: 3, d: 35 },
  { x: 17, z: -11.5, w: 3, d: 35 },
];

/** 일꾼·백성이 걷는 길 (꺾은선). 첫 경로는 성 밖에서 정문을 지나 큰길로 이어진다. */
type WalkPath = Array<[number, number]>;
const DEFAULT_WALK_PATHS: WalkPath[] = [
  [[0, 70], [0, 36], [0, 6], [0, -12]],
  [[-31, 6], [31, 6]],
  [[-31, 21], [31, 21]],
  [[0, 21], [-17, 21], [-17, -11.5], [17, -11.5], [17, 21]],
  [[-30, 6], [-17, 6], [-17, -11]],
];

/** 옮길 수 있는 장식. 연못은 정자와 함께 움직인다. */
export type CityDecorKind = "pine" | "roundTree" | "lantern" | "well" | "pond" | "flowerbed";

interface DecorDef {
  label: string;
  /** 크기 1일 때 바닥 크기 */
  w: number;
  d: number;
  rotates: boolean;
  /** [x, z, 크기] */
  spots: ReadonlyArray<readonly [number, number, number]>;
}

const DECOR: Record<CityDecorKind, DecorDef> = {
  lantern: {
    label: "석등", w: 1.2, d: 1.2, rotates: false,
    spots: [-3.45, 3.45].flatMap((x) => [3.5, 17.2, 32].map((z) => [x, z, 1] as const)),
  },
  flowerbed: {
    label: "화단", w: 3.2, d: 1.6, rotates: true,
    spots: [[-32, -24, 1], [-30, 33.5, 1], [-14, 34, 1], [-5, -30, 1], [6, -29, 1], [31, -31, 1], [10, 34, 1], [33, 27, 1]],
  },
  pond: { label: "연못과 정자", w: 13, d: 9, rotates: false, spots: [[-21, 29, 1]] },
  well: { label: "우물", w: 2.2, d: 2, rotates: true, spots: [[6, 27, 1]] },
  pine: {
    label: "소나무", w: 2.4, d: 2.4, rotates: false,
    spots: [
      [-31, -29, 1], [31, -29, 0.9], [-31, 34, 1], [31, 34, 1.1], [-5, -28.5, 0.8], [5, -28.5, 0.8],
      [-31, 22, 0.8], [8, 32, 0.9],
      [-13.8, 23.4, 0.75], // 경당 뒤 왼쪽 모서리 (앞에 두면 활쏘기를 가린다)
      [31, 6.8, 0.7],
    ],
  },
  roundTree: { label: "활엽수", w: 2.4, d: 2.4, rotates: false, spots: [[30, 21.6, 0.8], [-3.5, 26.5, 0.9]] },
};

/** 나무마다 고정된 방향 (기본 위치로 정해서 매번 같게) */
export const propYaw = (x: number, z: number): number => (Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % (Math.PI * 2);

/** 옮긴 값 하나. 길만 len(길이)·turned(가로세로 바꿈), 일부 장식만 yaw(라디안)를 쓴다. */
export interface CityPlacement {
  x: number;
  z: number;
  len?: number;
  turned?: boolean;
  yaw?: number;
}

/** 항목 id(`lot:keep`, `road:0`, `pine:3`) → 옮긴 값 */
export type CityLayout = Record<string, CityPlacement>;

interface ItemBase {
  id: string;
  x: number;
  z: number;
  /** 바닥에서 차지하는 크기 */
  w: number;
  d: number;
}
export interface CityLotItem extends ItemBase { type: "lot"; key: Exclude<CityLotKey, "wall"> }
export interface CityRoadItem extends ItemBase { type: "road" }
export interface CityDecorItem extends ItemBase { type: "decor"; kind: CityDecorKind; label: string; s: number; yaw: number; rotates: boolean }
export type CityItem = CityLotItem | CityRoadItem | CityDecorItem;

const DEFAULT_ITEMS: readonly CityItem[] = [
  ...(Object.keys(LOTS) as CityLotKey[]).filter((key): key is CityLotItem["key"] => key !== "wall")
    .map((key): CityLotItem => ({ id: `lot:${key}`, type: "lot", key, ...LOTS[key] })),
  ...SIDE_ROADS.map((road, i): CityRoadItem => ({ id: `road:${i}`, type: "road", ...road })),
  ...(Object.keys(DECOR) as CityDecorKind[]).flatMap((kind) => {
    const def = DECOR[kind];
    return def.spots.map(([x, z, s], i): CityDecorItem => ({
      id: `${kind}:${i}`, type: "decor", kind, label: def.label, rotates: def.rotates,
      x, z, s, w: def.w * s, d: def.d * s,
      yaw: kind === "pine" || kind === "roundTree" ? propYaw(x, z) : 0,
    }));
  }),
];
const DEFAULT_BY_ID = new Map(DEFAULT_ITEMS.map((item) => [item.id, item]));

export const MIN_ROAD_LENGTH = 6;
export const MAX_ROAD_LENGTH = 66;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const round = (v: number): number => Math.round(v * 100) / 100;

/** 바닥 크기가 성벽 안쪽에 들어오도록 위치를 당긴다. */
function keepInside<T extends ItemBase>(item: T): T {
  const pad = WALL.t / 2;
  return {
    ...item,
    x: round(clamp(item.x, WALL.x0 + pad + item.w / 2, WALL.x1 - pad - item.w / 2)),
    z: round(clamp(item.z, WALL.z0 + pad + item.d / 2, WALL.z1 - pad - item.d / 2)),
  };
}

/** 기본 항목에 옮긴 값을 적용한다 (성벽 안으로 제한). */
function place(base: CityItem, p: CityPlacement | undefined): CityItem {
  if (!p) return base;
  if (base.type === "lot") return keepInside({ ...base, x: p.x, z: p.z });
  if (base.type === "road") {
    const width = Math.min(base.w, base.d);
    const length = clamp(p.len ?? Math.max(base.w, base.d), MIN_ROAD_LENGTH, MAX_ROAD_LENGTH);
    const alongX = base.w > base.d !== !!p.turned;
    return keepInside({ ...base, x: p.x, z: p.z, w: alongX ? length : width, d: alongX ? width : length });
  }
  const yaw = base.rotates && p.yaw !== undefined ? p.yaw : base.yaw;
  const c = Math.abs(Math.cos(yaw));
  const s = Math.abs(Math.sin(yaw));
  const size = base.rotates ? { w: base.w * c + base.d * s, d: base.w * s + base.d * c } : {};
  return keepInside({ ...base, ...size, x: p.x, z: p.z, yaw });
}

/** 배치를 적용한 모든 항목 */
export const cityItems = (layout: CityLayout): CityItem[] => DEFAULT_ITEMS.map((item) => place(item, layout[item.id]));

/** 한 항목의 값을 바꾼 새 배치 */
export function updatePlacement(layout: CityLayout, id: string, change: Partial<CityPlacement>): CityLayout {
  const base = DEFAULT_BY_ID.get(id);
  if (!base) return layout;
  const next: CityPlacement = { ...(layout[id] ?? { x: base.x, z: base.z }), ...change };
  const placed = place(base, next);
  return { ...layout, [id]: { ...next, x: placed.x, z: placed.z } };
}

/** 건물을 다른 건물 위에 놓았을 때 두 건물의 자리를 바꾼 배치. 바꿔도 겹치면 null. start는 끌기 전 배치. */
export function swapLots(start: CityLayout, id: string, x: number, z: number): CityLayout | null {
  const items = cityItems(start);
  const held = items.find((item) => item.id === id);
  const other = items.find((item) => item.type === "lot" && item.id !== id &&
    Math.abs(item.x - x) < item.w / 2 && Math.abs(item.z - z) < item.d / 2);
  if (held?.type !== "lot" || !other) return null;
  const next = updatePlacement(updatePlacement(start, id, { x: other.x, z: other.z }), other.id, { x: held.x, z: held.z });
  return layoutConflicts(cityItems(next)).size === 0 ? next : null;
}

/** 길·장식을 돌린다 (길 90도, 장식 45도). 돌릴 수 없으면 그대로. */
export function rotateItem(layout: CityLayout, item: CityItem): CityLayout {
  if (item.type === "road") return updatePlacement(layout, item.id, { turned: !layout[item.id]?.turned });
  if (item.type === "decor" && item.rotates) return updatePlacement(layout, item.id, { yaw: (item.yaw + Math.PI / 4) % (Math.PI * 2) });
  return layout;
}

export const roadLength = (item: CityRoadItem): number => Math.max(item.w, item.d);

/** DB·요청 JSON → 배치. 모르는 항목·잘못된 값은 버리고, 기본과 같은 것은 담지 않는다. */
export function parseCityLayout(raw: unknown): CityLayout {
  const out: CityLayout = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  for (const base of DEFAULT_ITEMS) {
    const v = (raw as Record<string, unknown>)[base.id];
    if (typeof v !== "object" || v === null) continue;
    const p = v as Record<string, unknown>;
    if (!finite(p.x) || !finite(p.z)) continue;
    const value: CityPlacement = { x: p.x, z: p.z };
    if (base.type === "road") {
      if (finite(p.len)) value.len = round(clamp(p.len, MIN_ROAD_LENGTH, MAX_ROAD_LENGTH));
      if (value.len === Math.max(base.w, base.d)) delete value.len;
      if (p.turned === true) value.turned = true;
    }
    if (base.type === "decor" && base.rotates && finite(p.yaw)) value.yaw = Math.round((p.yaw % (Math.PI * 2)) * 1000) / 1000;
    if (!value.yaw) delete value.yaw;
    const placed = place(base, value);
    value.x = placed.x;
    value.z = placed.z;
    if (value.x === base.x && value.z === base.z && Object.keys(value).length === 2) continue;
    out[base.id] = value;
  }
  return out;
}

/** 겹치면 안 되는 것(건물·연못·큰길)끼리 겹친 항목 id. 길과 나머지 장식은 겹쳐도 된다. */
export function layoutConflicts(items: readonly CityItem[]): Set<string> {
  const solid: ItemBase[] = [
    ...items.filter((item) => item.type === "lot" || (item.type === "decor" && item.kind === "pond")),
    // 본관 앞마당(z -14)부터 정문까지
    { id: "main-road", x: 0, z: 12, w: MAIN_ROADS[0]!.w, d: 52 },
  ];
  const out = new Set<string>();
  for (let i = 0; i < solid.length; i++) {
    for (let j = i + 1; j < solid.length; j++) {
      const a = solid[i]!;
      const b = solid[j]!;
      const touch = 0.05;
      if (Math.abs(a.x - b.x) < (a.w + b.w) / 2 - touch && Math.abs(a.z - b.z) < (a.d + b.d) / 2 - touch) {
        out.add(a.id);
        out.add(b.id);
      }
    }
  }
  out.delete("main-road");
  return out;
}

/** 배치에 맞춘 보행 경로. 길을 건드리지 않았으면 골목을 도는 기본 경로를 쓴다. */
export function cityWalkPaths(items: readonly CityItem[], layout: CityLayout): WalkPath[] {
  if (!Object.keys(layout).some((id) => id.startsWith("road:"))) return DEFAULT_WALK_PATHS;
  const main = MAIN_ROADS[0]!;
  const north = main.z - main.d / 2 + 3;
  const paths: WalkPath[] = [DEFAULT_WALK_PATHS[0]!, [[main.x, WALL.z1 - 4], [main.x, north]]];
  for (const item of items) {
    if (item.type !== "road") continue;
    const reach = roadLength(item) / 2 - 1.5;
    paths.push(item.w > item.d
      ? [[item.x - reach, item.z], [item.x + reach, item.z]]
      : [[item.x, item.z - reach], [item.x, item.z + reach]]);
  }
  return paths;
}
