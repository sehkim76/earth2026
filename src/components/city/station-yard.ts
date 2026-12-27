// 역참의 철로와 나무 승강장. 성벽을 튼 +x 쪽에 놓는다 (항구의 선착장 자리와 같다).
// 성 화면 좌표를 쓰고, 성 화면과 공성 전장이 함께 쓴다.
import * as T from "three";
import { BOX, merge, paint } from "@/components/battle/mass/mass-models";
import { WALL } from "@/components/city/city-scene-models";
import { toonMaterial } from "@/lib/toon-lighting";

export const RAIL_X = 47;
/** 레일 위 높이 */
export const RAIL_TOP = 0.62;
const REACH = 150;
const BED = 0xb8a684, TIE = 0x6b4226, RAIL = 0x8d8478, POST = 0x9c3b2c;
const PLANKS = [0xc08a52, 0xb37d47, 0xcb975f] as const;

/** 역마차 자리: 달려와 승강장에 섰다가 떠나기를 되풀이한다 */
export const wagonZ = (seconds: number): number => {
  const t = seconds % 30;
  if (t < 8) return -REACH * (1 - t / 8) ** 2;
  return t < 20 ? 0 : REACH * ((t - 20) / 10) ** 2;
};

export function buildStationYard(gradient: T.Texture): T.Mesh {
  const parts: T.BufferGeometry[] = [paint(BOX, BED, RAIL_X, 0.1, 0, 7, 0.24, REACH * 2)];
  for (let z = -REACH; z < REACH; z += 2) parts.push(paint(BOX, TIE, RAIL_X, 0.32, z, 5.2, 0.24, 0.8));
  for (const side of [-1, 1]) parts.push(paint(BOX, RAIL, RAIL_X + side * 1.7, 0.52, 0, 0.26, 0.2, REACH * 2));
  // 승강장: 성 안마당에서 철로까지 이어진 나무 바닥
  const x0 = WALL.x1 - 3, x1 = RAIL_X - 4, half = 17, boards = 34;
  for (let i = 0; i < boards; i += 1) {
    parts.push(paint(BOX, PLANKS[i % 3]!, (x0 + x1) / 2, 0.5, -half + (i + 0.5) * (half * 2 / boards), x1 - x0, 0.3, half * 2 / boards - 0.08));
  }
  for (const z of [-half, 0, half]) {
    parts.push(paint(BOX, POST, x1 - 0.5, 1.9, z, 0.45, 3, 0.45), paint(BOX, PLANKS[0], x1 - 0.5, 3.5, z, 0.9, 0.3, 0.9));
  }
  const mesh = new T.Mesh(merge(parts), toonMaterial({ vertexColors: true, gradientMap: gradient }));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
