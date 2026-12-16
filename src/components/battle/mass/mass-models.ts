// 대규모 전투용 저폴리 툰 병사. 전장 병사(field-models)와 같은 생김새를 면 수를 줄여 만들고,
// 부위마다 메시 하나로 합친다 (색은 정점 색). 몸통과 팔 두 부위만 따로 움직인다.
import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { KIND_ARCHER, KIND_CAVALRY, type MassKind } from "@/lib/mass-battle/sim";

export interface MassSoldierMesh {
  body: T.BufferGeometry;
  arm: T.BufferGeometry;
  /** 몸통 기준 팔 회전축 위치 */
  armPivot: T.Vector3;
}

const BOX = new T.BoxGeometry();
const BALL = new T.IcosahedronGeometry(1, 0);
const HEAD = new T.IcosahedronGeometry(1, 1);
const CONE = new T.ConeGeometry(1, 1, 6);
const CYLINDER = new T.CylinderGeometry(1, 1, 1, 8);

const color = new T.Color();

function part(geo: T.BufferGeometry, hex: number, x: number, y: number, z: number, w: number, h: number, d: number, rx = 0, rz = 0): T.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  g.deleteAttribute("uv");
  const m = new T.Matrix4().compose(
    new T.Vector3(x, y, z),
    new T.Quaternion().setFromEuler(new T.Euler(rx, 0, rz)),
    new T.Vector3(w, h, d),
  );
  g.applyMatrix4(m);
  color.setHex(hex).convertSRGBToLinear();
  const n = g.getAttribute("position").count;
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) colors.set([color.r, color.g, color.b], i * 3);
  g.setAttribute("color", new T.BufferAttribute(colors, 3));
  return g;
}

function merge(parts: T.BufferGeometry[]): T.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!merged) throw new Error("mass soldier merge failed");
  merged.computeBoundingSphere();
  return merged;
}

export function buildMassSoldier(kind: MassKind, enemy: boolean): MassSoldierMesh {
  const cloth = enemy
    ? ({ 0: 0xb34344, 1: 0xc0604a, 2: 0x8f3437 } as const)[kind]
    : ({ 0: 0x467791, 1: 0x438060, 2: 0x84552d } as const)[kind];
  const gold = 0xf5c979, dark = 0x182d39, skin = 0xeab587;
  const rider = kind === KIND_CAVALRY ? 0.78 : 0;
  const body: T.BufferGeometry[] = [];
  const arm: T.BufferGeometry[] = [];

  if (kind === KIND_CAVALRY) {
    const coat = enemy ? 0x4a3a32 : 0xc9a27a, mane = 0x2b2422;
    body.push(part(BALL, coat, 0, 0.95, -0.05, 0.5, 0.42, 0.95));
    for (const x of [-0.24, 0.24]) for (const z of [-0.55, 0.45]) body.push(part(BOX, coat, x, 0.42, z, 0.15, 0.8, 0.17));
    for (const x of [-0.24, 0.24]) for (const z of [-0.55, 0.45]) body.push(part(BOX, mane, x, 0.05, z, 0.17, 0.1, 0.19));
    body.push(part(BOX, coat, 0, 1.38, 0.78, 0.24, 0.62, 0.3, -0.55));
    body.push(part(BOX, coat, 0, 1.6, 1.08, 0.22, 0.24, 0.5));
    body.push(part(BOX, mane, 0, 1.55, 0.62, 0.08, 0.6, 0.18, -0.55));
    body.push(part(BOX, mane, 0, 0.95, -1.0, 0.1, 0.55, 0.12, 0.5));
    body.push(part(BOX, enemy ? 0x6b2427 : 0x2e5566, 0, 1.3, -0.05, 0.56, 0.12, 0.6));
  } else {
    for (const x of [-0.17, 0.17]) {
      body.push(part(BOX, dark, x, 0.18, 0.04, 0.22, 0.32, 0.3));
      body.push(part(BALL, 0x282527, x, 0.06, 0.1, 0.15, 0.08, 0.19));
    }
  }
  body.push(part(CONE, cloth, 0, 0.55 + rider, 0, 0.55, 0.77, 0.42));
  body.push(part(BALL, cloth, 0, 0.86 + rider, 0, 0.42, 0.42, 0.32));
  body.push(part(CYLINDER, 0x583d33, 0, 0.66 + rider, 0, 0.41, 0.12, 0.32));
  body.push(part(BOX, gold, 0, 0.69 + rider, 0.31, 0.12, 0.12, 0.06));
  body.push(part(HEAD, skin, 0, 1.43 + rider, 0, 0.43, 0.43, 0.38));
  for (const x of [-0.145, 0.145]) body.push(part(BOX, 0x231f28, x, 1.45 + rider, 0.35, 0.07, 0.1, 0.04));
  body.push(part(BALL, dark, 0, 1.72 + rider, -0.025, 0.43, 0.22, 0.37));
  body.push(part(CYLINDER, dark, 0, 1.76 + rider, 0, 0.55, 0.06, 0.49));
  body.push(part(CONE, cloth, 0, 1.9 + rider, 0, 0.35, 0.36, 0.32));
  body.push(part(BALL, skin, 0.42, 0.75 + rider, 0.14, 0.13, 0.15, 0.13));
  if (kind === 0) body.push(part(BALL, 0x99724b, 0.44, 0.83, 0.26, 0.25, 0.32, 0.11));
  if (kind === KIND_ARCHER) body.push(part(BOX, 0x6e4a2c, 0.12, 0.95, -0.3, 0.16, 0.55, 0.14, 0.3));

  const armPivot = new T.Vector3(-0.43, 0.99 + rider, 0.03);
  arm.push(part(BALL, cloth, -0.02, -0.12, 0.1, 0.15, 0.2, 0.17));
  arm.push(part(BALL, skin, -0.04, -0.22, 0.23, 0.11, 0.12, 0.12));
  if (kind === KIND_CAVALRY) {
    arm.push(part(CYLINDER, 0x825b39, -0.07, 0.2, 0.25, 0.04, 1.9, 0.04));
    arm.push(part(CONE, 0xdce5da, -0.07, 1.25, 0.25, 0.09, 0.32, 0.09));
  } else if (kind === KIND_ARCHER) {
    for (const dir of [-1, 1]) arm.push(part(BOX, 0xca9858, -0.07, dir * 0.22, 0.24, 0.07, 0.53, 0.08, dir * 0.49));
    arm.push(part(BOX, 0xe6daad, -0.07, 0, 0.11, 0.016, 0.95, 0.016));
  } else {
    arm.push(part(BOX, gold, -0.05, -0.05, 0.25, 0.29, 0.08, 0.12));
    arm.push(part(BOX, 0xd4e9eb, -0.05, 0.34, 0.25, 0.08, 0.66, 0.05));
  }
  return { body: merge(body), arm: merge(arm), armPivot };
}

export function buildArrow(): T.BufferGeometry {
  return merge([
    part(BOX, 0x8a6a45, 0, 0, 0, 0.05, 0.05, 1.1),
    part(CONE, 0xd0d6d8, 0, 0, 0.6, 0.07, 0.2, 0.07, Math.PI / 2),
    part(BOX, 0xf3efe2, 0, 0, -0.5, 0.16, 0.02, 0.18),
  ]);
}
