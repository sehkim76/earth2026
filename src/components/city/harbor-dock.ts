// 항구의 돌 안벽·나무 부두·돛배. 지도 항구 마커(scripts/bake-harbor-marker.mjs)와 같은 모양과 색이다.
// 성 화면 좌표를 쓰고, 바다는 성벽을 튼 +x 쪽이다. 성 화면과 공성 전장이 함께 쓴다.
import * as T from "three";
import { BALL, BOX, CYLINDER, merge, paint } from "@/components/battle/mass/mass-models";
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
const WOOD = 0xa8713f, DARK = 0x6b4226, ROPE = 0xe0c48c, SAIL = 0xf3e3bd, RED = 0xc2402f, FOAM = 0xc9eef5, SANDSTONE = 0xcdbf9f;

/** 돛배 하나: 휘어 만든 선체, 돛대, 살이 든 돛 (배 가운데가 원점, 물에 닿는 높이가 0) */
function boat(sail: boolean): T.BufferGeometry[] {
  const N = 14;
  const ring = Array.from({ length: N + 1 }, (_, i) => {
    const t = (i / N) * 2 - 1, half = 0.62 * (1 - Math.abs(t) ** 3 * 0.72), lift = 0.5 * t * t;
    return [[-half, 0.72 + lift], [-half * 0.6, lift * 0.7], [half * 0.6, lift * 0.7], [half, 0.72 + lift]].map(([z, y]) => [t * 1.65, y!, z!]);
  });
  const position: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]): void => void position.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let i = 0; i < N; i += 1) for (let k = 0; k < 3; k += 1) quad(ring[i]![k]!, ring[i]![k + 1]!, ring[i + 1]![k + 1]!, ring[i + 1]![k]!);
  for (const [a, b, c, d] of [ring[0]!, ring[N]!]) quad(a!, b!, c!, d!);
  const hull = new T.BufferGeometry();
  hull.setAttribute("position", new T.Float32BufferAttribute(position, 3));
  hull.computeVertexNormals();
  const tube = (points: T.Vector3[], r: number, steps: number): T.BufferGeometry => new T.TubeGeometry(new T.CatmullRomCurve3(points), steps, r, 6);
  const at = (geo: T.BufferGeometry, hex: number, x = 0, y = 0, z = 0): T.BufferGeometry => paint(geo, hex, x, y, z, 1, 1, 1);
  const out = [at(hull, 0x9a5f33), paint(BOX, PLANKS[0], 0, 0.5, 0, 2.3, 0.06, 0.95)];
  for (const side of [0, 3]) out.push(at(tube(ring.map((r) => new T.Vector3(...r[side]!)), 0.065, 28), DARK));
  if (!sail) {
    for (const x of [-0.5, 0.4]) out.push(paint(BOX, WOOD, x, 0.72, 0, 0.16, 0.08, 1));
    out.push(paint(BALL, 0x4f8f86, 0.95, 0.68, 0, 0.3, 0.17, 0.3));
    return out;
  }
  const cloth = new T.PlaneGeometry(1.75, 2.1, 12, 10), p = cloth.getAttribute("position");
  for (let i = 0; i < p.count; i += 1) {
    const u = p.getX(i) / 0.875, v = p.getY(i) / 1.05;
    p.setXYZ(i, p.getX(i) * (0.92 + 0.12 * v), p.getY(i), 0.28 * (1 - u * u));
  }
  cloth.computeVertexNormals();
  out.push(paint(CYLINDER, DARK, 0.1, 2, 0, 0.065, 3.1, 0.065), at(cloth, SAIL, 0.1, 2.25, 0.08), paint(BOX, RED, 0.42, 3.68, 0, 0.6, 0.3, 0.03));
  for (let k = 0; k < 5; k += 1) {
    const v = -1 + k * 0.5, w = 0.875 * (0.92 + 0.12 * v);
    out.push(at(tube([-1, -0.5, 0, 0.5, 1].map((u) => new T.Vector3(u * w, v * 1.05, 0.3 * (1 - u * u) + 0.02)), 0.035, 16), WOOD, 0.1, 2.25, 0.08));
  }
  return out;
}

/** 배 하나의 모양 (군선은 public/models/city/warship.glb) */
export const boatGeometry = (kind: Exclude<ShipKind, "war">): T.BufferGeometry => merge(boat(kind === "trade"));

export type ShipSpotKey = `ship-${ShipKind}`;
/** 배 종류마다 쓰는 부두 */
export const SHIP_PIER: Readonly<Record<ShipSpotKey, { x: number; z: number; w: number; d: number }>> = {
  "ship-fishing": { x: QUAY_X + 8, z: -20, w: 17, d: 17 },
  "ship-trade": { x: QUAY_X + 8, z: 3, w: 17, d: 17 },
  "ship-war": { x: QUAY_X + 8, z: 26, w: 17, d: 17 },
};
/** i번째 배가 서는 자리: 부두 양옆 둘, 나머지는 그 앞바다에 두 줄로 */
export const shipSpot = (key: ShipSpotKey, i: number): { x: number; z: number; turn: number } => {
  const row = Math.floor(i / 2), side = i % 2 ? -1 : 1;
  return { x: QUAY_X + (row ? 13 + row * 11 : 6.8), z: SHIP_PIER[key].z + side * 5.2, turn: side * 0.08 };
};

/** moored: 부두 옆에 장식 배를 묶어 둔다 (성 화면은 실제로 만든 배를 따로 띄운다) */
export function buildHarborDock(gradient: T.Texture, moored = true): T.Mesh {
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
  const moor = (x: number, z: number, turn: number, scale: number, sail: boolean): void => {
    const place = new T.Matrix4().makeRotationY(turn).scale(new T.Vector3(scale, scale, scale)).setPosition(x, HARBOR_WATER_Y - 0.1 * scale, z);
    for (const piece of boat(sail)) parts.push(piece.applyMatrix4(place));
  };

  // ㅜ자 나무 부두 셋: 바다로 뻗은 다리와 가로 끝, 옆에 묶은 배
  const reach = 13, bar = 13;
  for (const [n, z] of [-20, 3, 26].entries()) {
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
    if (moored) {
      moor(QUAY_X + 6.6, z + 5.2, 0.08, 2.7, true);
      moor(QUAY_X + 7, z - 4.4, -0.1, 2, n === 1);
    }
  }
  for (let i = 0; i < 14; i += 1) {
    const r = 0.8 + (i % 3) * 0.25;
    const wave = new T.TorusGeometry(r, 0.09, 4, 14, Math.PI).rotateX(-Math.PI / 2);
    parts.push(paint(wave, FOAM, QUAY_X + 20 + ((i * 17) % 34), HARBOR_WATER_Y + 0.06, z0 - 8 + i * 6.4, 1, 1, 1));
  }
  const mesh = new T.Mesh(merge(parts), toonMaterial({ vertexColors: true, gradientMap: gradient, side: T.DoubleSide }));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
