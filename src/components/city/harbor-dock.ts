// 항구의 돌 안벽·나무 부두. 지도 항구 마커(scripts/bake-harbor-marker.mjs)와 같은 모양과 색이다.
// 성 화면 좌표를 쓰고, 바다는 성벽을 튼 +x 쪽이다. 성 화면과 공성 전장이 함께 쓴다.
import * as T from "three";
import { BOX, CYLINDER, merge, paint } from "@/components/battle/mass/mass-models";
import { WALL } from "@/components/city/city-scene-models";
import type { ShipKind } from "@/lib/city";
import { toonMaterial } from "@/lib/toon-lighting";

/** 안벽의 바다 쪽 끝 */
export const QUAY_X = 44;
/** 바다 높이 (안벽 위가 0) */
export const HARBOR_WATER_Y = -2.4;
export const HARBOR_SEA = 0x3f9fc4;

const PLANKS = [0xc08a52, 0xb37d47, 0xcb975f] as const;
const STONE = [0xb9b2a6, 0xa79f93, 0xc7c1b5] as const;
const WOOD = 0xa8713f, DARK = 0x6b4226, ROPE = 0xe0c48c, FOAM = 0xc9eef5, SANDSTONE = 0xcdbf9f;

/** 부두를 쓰는 배: 만든 배와, 시간표대로 다니는 여객선 */
export type DockShip = ShipKind | "ferry";
export type ShipSpotKey = `ship-${DockShip}`;
/** 배 종류마다 쓰는 부두. 여객선 부두는 여객선이 다니는 항구에만 있다 */
export const SHIP_PIER: Readonly<Record<ShipSpotKey, { x: number; z: number; w: number; d: number }>> = {
  "ship-fishing": { x: QUAY_X + 8, z: -25, w: 17, d: 17 },
  "ship-trade": { x: QUAY_X + 8, z: -7, w: 17, d: 17 },
  "ship-war": { x: QUAY_X + 8, z: 11, w: 17, d: 17 },
  "ship-ferry": { x: QUAY_X + 8, z: 29, w: 17, d: 17 },
};
/** i번째 배가 서는 자리: 부두 양옆 둘, 나머지는 그 앞바다에 두 줄로 */
export const shipSpot = (key: ShipSpotKey, i: number): { x: number; z: number; turn: number } => {
  const row = Math.floor(i / 2), side = i % 2 ? -1 : 1;
  return { x: QUAY_X + (row ? 13 + row * 11 : 6.8), z: SHIP_PIER[key].z + side * 5.2, turn: side * 0.08 };
};

/** ㅜ자 나무 부두 하나: 바다로 뻗은 다리와 가로 끝 */
function addPier(parts: T.BufferGeometry[], z: number): void {
  const reach = 13, bar = 13;
  const post = (x: number, z: number): void => {
    parts.push(paint(CYLINDER, DARK, x, -1.2, z, 0.26, 4, 0.26), paint(CYLINDER, ROPE, x, 0.45, z, 0.33, 0.28, 0.33));
  };
  const barrel = (x: number, z: number): void => {
    parts.push(paint(CYLINDER, WOOD, x, 0.6, z, 0.46, 1.1, 0.46));
    for (const y of [0.32, 0.9]) parts.push(paint(CYLINDER, DARK, x, y, z, 0.5, 0.13, 0.5));
  };
  const crate = (x: number, y: number, z: number, s: number): void => {
    parts.push(paint(BOX, PLANKS[1], x, y + s / 2, z, s, s, s));
    for (const e of [-0.5, 0.5]) for (const f of [-0.5, 0.5]) parts.push(paint(BOX, DARK, x + e * s, y + s / 2, z + f * s, s * 0.13, s * 1.04, s * 0.13));
  };
  const planks = 20;
  for (let i = 0; i < planks; i += 1) parts.push(paint(BOX, PLANKS[i % 3]!, QUAY_X + ((i + 0.5) * reach) / planks, 0.02, z, reach / planks - 0.07, 0.24, 3.4));
  for (let i = 0; i < planks; i += 1) parts.push(paint(BOX, PLANKS[i % 3]!, QUAY_X + reach + 1.4, 0.02, z + ((i + 0.5) / planks - 0.5) * bar, 2.9, 0.24, bar / planks - 0.07));
  for (const side of [-1.8, 1.8]) for (const x of [2.5, 8]) post(QUAY_X + x, z + side);
  for (const side of [-bar / 2, bar / 2]) for (const x of [0.1, 2.8]) post(QUAY_X + reach + x, z + side);
  barrel(QUAY_X + reach + 0.8, z - 4.6);
  barrel(QUAY_X + reach + 1.9, z - 3.8);
  barrel(QUAY_X + reach + 1.4, z + 4.4);
  crate(QUAY_X - 3, 0, z + 5, 1.5);
  crate(QUAY_X - 4.6, 0, z + 5.6, 1.2);
  crate(QUAY_X - 3.1, 1.5, z + 5, 1.1);
}

const dockMesh = (parts: T.BufferGeometry[], gradient: T.Texture): T.Mesh => {
  const mesh = new T.Mesh(merge(parts), toonMaterial({ vertexColors: true, gradientMap: gradient, side: T.DoubleSide }));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
};

export function buildFerryPier(gradient: T.Texture): T.Mesh {
  const parts: T.BufferGeometry[] = [];
  addPier(parts, SHIP_PIER["ship-ferry"].z);
  return dockMesh(parts, gradient);
}

export function buildHarborDock(gradient: T.Texture): T.Mesh {
  const parts: T.BufferGeometry[] = [];
  const { x0, z0, z1 } = WALL;
  // 모래빛 돌마당과 바다 쪽 안벽
  parts.push(paint(BOX, SANDSTONE, (x0 + QUAY_X) / 2, -0.25, (z0 + z1) / 2, QUAY_X - x0, 0.5, z1 - z0));
  const blocks = 30, size = (z1 - z0) / blocks;
  for (let row = 0; row < 4; row += 1) {
    for (let i = 0; i < blocks; i += 1) {
      const z = z0 + (i + 0.5) * size + (row % 2) * size * 0.25;
      parts.push(paint(BOX, STONE[(i * 2 + row) % 3]!, QUAY_X - 0.4, -0.62 - row * 0.8, z, 1.4, 0.76, size - 0.1));
    }
    for (const z of [z0, z1]) for (let i = 0; i < 4; i += 1) parts.push(paint(BOX, STONE[(i + row) % 3]!, QUAY_X - 2 - i * 2.4, -0.62 - row * 0.8, z, 2.3, 0.76, 1.2));
  }
  for (const key of ["ship-fishing", "ship-trade", "ship-war"] as const) addPier(parts, SHIP_PIER[key].z);
  for (let i = 0; i < 14; i += 1) {
    const r = 0.8 + (i % 3) * 0.25;
    const wave = new T.TorusGeometry(r, 0.09, 4, 14, Math.PI).rotateX(-Math.PI / 2);
    parts.push(paint(wave, FOAM, QUAY_X + 20 + ((i * 17) % 34), HARBOR_WATER_Y + 0.06, z0 - 8 + i * 6.4, 1, 1, 1));
  }
  return dockMesh(parts, gradient);
}
