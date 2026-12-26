// 전장 병사 모델 (고구려 고분벽화 복식: 안악 3호분 중장보병, 무용총 궁수, 쌍영총 개마무사).
// 가벼운 예전 모델(mass-models)과 크기·팔 회전축이 같아, 느린 기기에서는 그대로 바꿔 끼운다.
// 둥근 면은 꼭짓점을 공유해 매끈하고, 찰갑 미늘과 점무늬는 텍스처로 그린다.
// 다리와 바퀴는 joint 속성(회전 배율, 축 높이, 축 앞뒤)과 병사마다 다른 gait 값으로 GPU에서 돌린다.
import * as T from "three";
import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { MassSoldierMesh } from "@/components/battle/mass/mass-models";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { KIND_ARCHER, KIND_CANNON, KIND_CAVALRY, KIND_INFANTRY, type MassKind } from "@/lib/mass-battle/sim";
import { toonMaterial } from "@/lib/toon-lighting";

/** 엉덩이 관절 높이 (몸통 기준) */
const HIP_Y = 0.52;

const SKIN = 0xf0bd92;
const HAIR = 0x1d1a1e;
const GOLD = 0xe9b65a;
const STEEL = 0xdfe7ea;
const IRON = 0xb4bfc6;
const IRON_DARK = 0x6d7880;
const LEATHER = 0x4a2f22;
const WOOD = 0x8f6238;
const PLUME = 0xd8392c;

/** 텍스처 세로 구간: 민무늬(흰색) → 점무늬 → 찰갑 미늘 */
const PLAIN_V = 0.05;
const DOT_V0 = 0.12;
const DOT_V1 = 0.44;
const SCALE_V0 = 0.5;
const SCALE_V1 = 0.98;
/** 텍스처 한 장에 든 미늘 줄 수 */
const SCALE_ROWS = 4;

type Vec = readonly [number, number, number];

interface Place {
  at: Vec;
  scale?: Vec;
  rot?: Vec;
  /** 왼다리 -1, 오른다리 1 (엉덩이 관절에서 흔든다) */
  leg?: number;
  /** 다리 말고 다른 축에서 돌 때: [회전 배율, 축 높이, 축 앞뒤] */
  joint?: Vec;
}

/** 무늬: 미늘은 [가로 반복, 줄 수], 점무늬는 가로 반복 */
type Pattern = readonly [number, number] | "dots";

class Sculpt {
  private readonly parts: T.BufferGeometry[] = [];
  private readonly color = new T.Color();

  /** 사람을 통째로 옮길 때 쓰는 기준 위치와 배율 (말 위, 투석기 옆) */
  private origin: Vec = [0, 0, 0];
  private size = 1;

  frame(origin: Vec, size = 1): void {
    this.origin = origin;
    this.size = size;
  }

  /** 도형 하나를 놓고 색과 무늬를 입힌다. */
  add(source: T.BufferGeometry, hex: number, p: Place, pattern?: Pattern): void {
    const geo = source.index ? source : mergeVertices(source);
    const n = geo.getAttribute("position").count;
    const uv = geo.getAttribute("uv");
    const out = new Float32Array(n * 2);
    for (let i = 0; i < n; i += 1) {
      out[i * 2] = pattern === "dots" ? uv.getX(i) * 2 : pattern ? uv.getX(i) * pattern[0] : 0.5;
      out[i * 2 + 1] = pattern === "dots"
        ? DOT_V0 + (DOT_V1 - DOT_V0) * uv.getY(i)
        : pattern ? SCALE_V0 + (SCALE_V1 - SCALE_V0) * uv.getY(i) * (pattern[1] / SCALE_ROWS) : PLAIN_V;
    }
    geo.setAttribute("uv", new T.BufferAttribute(out, 2));
    geo.applyMatrix4(new T.Matrix4().compose(
      new T.Vector3(...p.at),
      new T.Quaternion().setFromEuler(new T.Euler(...(p.rot ?? [0, 0, 0]))),
      new T.Vector3(...(p.scale ?? [1, 1, 1])),
    ));
    const [ox, oy, oz] = this.origin, k = this.size;
    geo.scale(k, k, k);
    geo.translate(ox, oy, oz);
    this.color.setHex(hex);
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) colors.set([this.color.r, this.color.g, this.color.b], i * 3);
    geo.setAttribute("color", new T.BufferAttribute(colors, 3));
    const [turn, jy, jz] = p.joint ?? [p.leg ?? 0, HIP_Y, 0];
    const joint = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) joint.set([turn, oy + jy * k, oz + jz * k], i * 3);
    geo.setAttribute("joint", new T.BufferAttribute(joint, 3));
    this.parts.push(geo);
  }

  merge(): T.BufferGeometry {
    const merged = mergeGeometries(this.parts, false);
    this.parts.forEach((g) => g.dispose());
    if (!merged) throw new Error("mass infantry merge failed");
    merged.computeBoundingSphere();
    return merged;
  }
}

/** 아래에서 위로 [반지름, 높이]를 돌려 만든 둥근 몸 */
function lathe(profile: ReadonlyArray<readonly [number, number]>, segments: number, from = 0, sweep = Math.PI * 2): T.BufferGeometry {
  return new T.LatheGeometry(profile.map(([r, y]) => new T.Vector2(r, y)), segments, from, sweep);
}

const ball = (w = 10, h = 7): T.BufferGeometry => new T.SphereGeometry(1, w, h);
const tube = (points: Vec[], radius: number, along = 6, around = 5): T.BufferGeometry =>
  new T.TubeGeometry(new T.CatmullRomCurve3(points.map((p) => new T.Vector3(...p))), along, radius, around, false);

/** 끝이 휘어 넘어가는 납작한 깃털 */
function feather(length: number, width: number, bend: number): T.BufferGeometry {
  const geo = new T.SphereGeometry(1, 5, 6);
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) {
    const t = (pos.getY(i) + 1) / 2;
    const fat = 0.55 + 0.6 * t;
    pos.setXYZ(i, pos.getX(i) * width * 0.4 * fat, t * length * (1 - 0.25 * bend * t), pos.getZ(i) * width * fat - t * t * length * bend);
  }
  geo.computeVertexNormals();
  return geo;
}

function legs(s: Sculpt): void {
  for (const side of [-1, 1]) {
    const x = side * 0.17;
    // 통 넓은 바지: 무릎 아래에서 부풀었다가 발목에서 묶인다
    s.add(lathe([[0.1, 0.17], [0.145, 0.22], [0.175, 0.32], [0.17, 0.46], [0.15, 0.56]], 10), 0xeee6d0, { at: [x, 0, 0.01], leg: side });
    s.add(lathe([[0.11, 0.15], [0.122, 0.175], [0.11, 0.2]], 10), LEATHER, { at: [x, 0, 0.01], leg: side });
    // 코가 살짝 들린 목 긴 신
    s.add(lathe([[0.1, 0.02], [0.115, 0.06], [0.105, 0.17]], 9), 0x2d2522, { at: [x, 0, 0.0], leg: side });
    s.add(ball(8, 5), 0x2d2522, { at: [x, 0.065, 0.1], scale: [0.105, 0.068, 0.17], rot: [-0.12, 0, 0], leg: side });
  }
}

function armor(s: Sculpt, side: number, sideDark: number): void {
  // 갑옷 아래로 보이는 저고리 자락과 진영색 선
  s.add(lathe([[0.38, 0.31], [0.505, 0.28], [0.495, 0.36], [0.44, 0.48]], 16), side, { at: [0, 0, 0], scale: [1, 1, 0.8] });
  s.add(lathe([[0.495, 0.262], [0.52, 0.277], [0.513, 0.308]], 16), sideDark, { at: [0, 0, 0], scale: [1, 1, 0.8] });
  // 찰갑 자락: 무릎까지 넓게 퍼진다
  s.add(lathe([[0.472, 0.41], [0.487, 0.42], [0.45, 0.49], [0.39, 0.58], [0.335, 0.7]], 20), IRON, { at: [0, 0, 0], scale: [1, 1, 0.8] }, [5, 3]);
  // 몸통 찰갑
  s.add(lathe([[0.33, 0.69], [0.35, 0.8], [0.375, 0.94], [0.35, 1.06], [0.25, 1.15], [0.15, 1.18]], 18), IRON, { at: [0, 0, 0], scale: [1, 1, 0.8] }, [4, 4]);
  // 허리띠와 금 띠쇠
  s.add(lathe([[0.338, 0.655], [0.362, 0.67], [0.362, 0.725], [0.338, 0.74]], 14), LEATHER, { at: [0, 0, 0], scale: [1, 1, 0.82] });
  s.add(new T.CylinderGeometry(0.062, 0.062, 0.04, 10), GOLD, { at: [0, 0.698, 0.3], rot: [Math.PI / 2, 0, 0] });
  // 진영색 목깃 (목을 감싼 천)
  s.add(new T.TorusGeometry(0.2, 0.07, 5, 12), side, { at: [0, 1.15, 0.01], scale: [1, 0.86, 0.9], rot: [Math.PI / 2, 0, 0] });
  // 어깨 가리개: 두 겹 미늘판
  for (const x of [-1, 1]) {
    for (const [r, y, out] of [[0.2, 0.9, 0.42], [0.19, 1.0, 0.36]] as const) {
      s.add(new T.SphereGeometry(r, 9, 4, 0, Math.PI * 2, 0, Math.PI * 0.52), IRON, { at: [x * out, y, 0], scale: [0.92, 0.95, 1.05], rot: [0, 0, x * -0.42] }, [2, 2]);
    }
    s.add(new T.TorusGeometry(0.188, 0.024, 3, 10), side, { at: [x * 0.42, 0.9, 0], scale: [0.92, 1.05, 1], rot: [Math.PI / 2, x * -0.42, 0] });
  }
}

function head(s: Sculpt): void {
  s.add(ball(14, 9), SKIN, { at: [0, 1.43, 0.01], scale: [0.38, 0.35, 0.34] });
  // 뺨·코
  s.add(ball(6, 4), 0xf3c69e, { at: [0, 1.385, 0.345], scale: [0.04, 0.034, 0.035] });
  for (const x of [-1, 1]) {
    s.add(ball(6, 4), 0xe99a80, { at: [x * 0.215, 1.335, 0.272], scale: [0.058, 0.034, 0.02], rot: [0.2, x * 0.6, 0] });
    // 눈 + 눈빛, 눈썹
    s.add(ball(7, 5), 0x241f28, { at: [x * 0.135, 1.425, 0.325], scale: [0.046, 0.066, 0.026], rot: [0, x * 0.38, 0] });
    s.add(ball(4, 3), 0xffffff, { at: [x * 0.135 + 0.015, 1.45, 0.348], scale: [0.015, 0.019, 0.01] });
    s.add(ball(5, 3), HAIR, { at: [x * 0.14, 1.516, 0.312], scale: [0.064, 0.017, 0.022], rot: [0, x * 0.4, x * 0.16] });
    // 콧수염
    s.add(ball(5, 3), HAIR, { at: [x * 0.05, 1.334, 0.342], scale: [0.05, 0.014, 0.016], rot: [0, x * 0.2, x * -0.28] });
  }
}

function helmet(s: Sculpt, side: number): void {
  // 세로 철판을 이어 붙인 종장판 투구: 판마다 배가 부르다
  const dome = lathe([[0.425, 1.555], [0.435, 1.62], [0.415, 1.73], [0.35, 1.85], [0.235, 1.945], [0.09, 1.995], [0.001, 2.0]], 20);
  const pos = dome.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) {
    const a = Math.atan2(pos.getX(i), pos.getZ(i));
    const k = 0.95 + 0.07 * Math.abs(Math.cos(a * 2.5));
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i), pos.getZ(i) * k);
  }
  dome.computeVertexNormals();
  s.add(dome, IRON, { at: [0, 0, -0.01], scale: [1, 1, 0.94] });
  // 금 테두리와 이마 장식
  s.add(lathe([[0.425, 1.535], [0.452, 1.55], [0.452, 1.605], [0.425, 1.62]], 16), GOLD, { at: [0, 0, -0.01], scale: [1, 1, 0.94] });
  s.add(new T.ConeGeometry(0.075, 0.17, 4), GOLD, { at: [0, 1.655, 0.425], scale: [1, 1, 0.35], rot: [-0.14, 0, 0] });
  s.add(ball(6, 4), side, { at: [0, 1.62, 0.437], scale: [0.034, 0.034, 0.02] });
  // 뒷목과 볼을 덮는 미늘 드림 (얼굴 쪽은 트여 있다)
  const open = 0.92;
  const drape = lathe([[0.475, 1.2], [0.49, 1.21], [0.455, 1.36], [0.43, 1.56]], 14, open, Math.PI * 2 - open * 2);
  s.add(drape, side, { at: [0, 0, -0.01], scale: [1, 1, 0.94] }, [5, 3]);
  s.add(lathe([[0.478, 1.175], [0.502, 1.19], [0.49, 1.225]], 14, open, Math.PI * 2 - open * 2), GOLD, { at: [0, 0, -0.01], scale: [1, 1, 0.94] });
  // 꼭지와 붉은 깃 세 가닥
  s.add(lathe([[0.075, 1.98], [0.05, 2.02], [0.062, 2.06], [0.03, 2.11], [0.001, 2.12]], 8), GOLD, { at: [0, 0, -0.01] });
  s.add(feather(0.46, 0.085, 0.75), PLUME, { at: [0, 2.05, -0.02] });
  for (const x of [-1, 1]) s.add(feather(0.36, 0.07, 1), 0xb32a22, { at: [x * 0.03, 2.04, -0.04], rot: [-0.25, 0, x * -0.35] });
}

function shield(s: Sculpt, side: number, sideDark: number): void {
  // 세로로 긴 방패: 모서리가 둥글고 가운데가 바깥으로 볼록하다
  const plate = (w: number, h: number, depth: number): T.BufferGeometry => {
    const shape = new T.Shape();
    const r = w * 0.36;
    shape.moveTo(-w + r, -h);
    shape.lineTo(w - r, -h);
    shape.quadraticCurveTo(w, -h, w, -h + r);
    shape.lineTo(w, h - r);
    shape.quadraticCurveTo(w, h, w - r, h);
    shape.lineTo(-w + r, h);
    shape.quadraticCurveTo(-w, h, -w, h - r);
    shape.lineTo(-w, -h + r);
    shape.quadraticCurveTo(-w, -h, -w + r, -h);
    return new T.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 3 });
  };
  const at = (y: number, out: number, z = 0): Vec => [0.5 + out - y * 0.12, 0.82 + y, 0.2 + z];
  const turned = (geo: T.BufferGeometry): T.BufferGeometry => geo.rotateY(Math.PI / 2);
  const tilt: Vec = [0, 0, 0.12];
  s.add(turned(plate(0.29, 0.52, 0.05)), GOLD, { at: at(0, -0.04), rot: tilt });
  s.add(turned(plate(0.245, 0.475, 0.07)), side, { at: at(0, -0.05), rot: tilt });
  s.add(turned(plate(0.24, 0.47, 0.02)), WOOD, { at: at(0, -0.06), rot: tilt });
  s.add(turned(plate(0.05, 0.42, 0.03)), sideDark, { at: at(0, 0.005), rot: tilt });
  // 가운데 귀면: 둥근 금판에 눈과 이빨
  s.add(ball(10, 5), GOLD, { at: at(0.06, 0.045), scale: [0.055, 0.15, 0.15], rot: tilt });
  for (const z of [-1, 1]) {
    s.add(ball(6, 4), 0x2a1d18, { at: at(0.1, 0.092, z * 0.055), scale: [0.02, 0.03, 0.026], rot: tilt });
    s.add(ball(6, 4), 0xfff3d6, { at: at(-0.015, 0.084, z * 0.05), scale: [0.02, 0.035, 0.016], rot: tilt });
    for (const y of [-0.38, 0.38]) s.add(ball(5, 3), GOLD, { at: at(y, 0.03, z * 0.16), scale: [0.025, 0.032, 0.032] });
  }
  // 방패를 쥔 왼팔
  s.add(tube([[0.38, 0.98, 0], [0.44, 0.84, 0.08], [0.43, 0.8, 0.2]], 0.085, 5, 7), side, { at: [0, 0, 0] });
  s.add(ball(8, 5), SKIN, { at: [0.415, 0.79, 0.22], scale: [0.075, 0.09, 0.09] });
}

function spearArm(s: Sculpt, cloth: number, side: number): void {
  // 소매 → 진영색 소맷부리 → 가죽 팔찌 → 손
  s.add(tube([[0, -0.02, 0], [-0.02, -0.12, 0.05], [-0.04, -0.19, 0.16]], 0.105, 5, 8), cloth, { at: [0, 0, 0] });
  s.add(new T.CylinderGeometry(0.122, 0.128, 0.07, 10), side, { at: [-0.04, -0.195, 0.165], rot: [1.15, 0, 0] });
  s.add(ball(8, 6), SKIN, { at: [-0.055, -0.21, 0.24], scale: [0.1, 0.095, 0.1] });
  // 긴 창: 자루, 금 고리, 붉은 술, 능선이 선 창날, 물미
  s.add(new T.CylinderGeometry(0.03, 0.034, 2.4, 8), WOOD, { at: [-0.06, 0.6, 0.24] });
  s.add(new T.ConeGeometry(0.045, 0.14, 7), IRON_DARK, { at: [-0.06, -0.62, 0.24], rot: [Math.PI, 0, 0] });
  s.add(lathe([[0.04, 0], [0.055, 0.02], [0.05, 0.07], [0.036, 0.16]], 8), GOLD, { at: [-0.06, 1.68, 0.24] });
  const blade = new T.CylinderGeometry(0.001, 0.085, 0.36, 4, 1);
  blade.translate(0, 0.18, 0);
  s.add(blade, STEEL, { at: [-0.06, 1.9, 0.24], scale: [1, 1, 0.42] });
  const foot = new T.CylinderGeometry(0.085, 0.03, 0.09, 4, 1);
  s.add(foot, STEEL, { at: [-0.06, 1.856, 0.24], scale: [1, 1, 0.42] });
  s.add(lathe([[0.02, 0], [0.085, 0.015], [0.1, 0.06], [0.07, 0.17], [0.035, 0.22]], 9), PLUME, { at: [-0.06, 1.5, 0.24] });
}

/** 궁병·사수: 점무늬 저고리(무용총 수렵도)와 허리띠, 왼쪽으로 여민 옷깃 */
function robe(s: Sculpt, cloth: number, side: number): void {
  s.add(lathe([[0.4, 0.31], [0.475, 0.29], [0.44, 0.42], [0.37, 0.56], [0.315, 0.68]], 18), cloth, { at: [0, 0, 0], scale: [1, 1, 0.82] }, "dots");
  s.add(lathe([[0.465, 0.26], [0.492, 0.275], [0.478, 0.345], [0.455, 0.36]], 18), side, { at: [0, 0, 0], scale: [1, 1, 0.82] });
  s.add(lathe([[0.315, 0.67], [0.345, 0.8], [0.365, 0.93], [0.33, 1.05], [0.23, 1.14], [0.15, 1.17]], 18), cloth, { at: [0, 0, 0], scale: [1, 1, 0.8] }, "dots");
  // 허리띠와 늘어뜨린 끈
  s.add(lathe([[0.32, 0.645], [0.35, 0.66], [0.35, 0.715], [0.32, 0.73]], 14), LEATHER, { at: [0, 0, 0], scale: [1, 1, 0.83] });
  for (const x of [-0.03, 0.04]) s.add(tube([[x, 0.69, 0.29], [x * 1.4, 0.58, 0.33], [x * 2, 0.45, 0.37]], 0.022, 3, 4), LEATHER, { at: [0, 0, 0] });
  // 엇갈려 여민 옷깃
  s.add(tube([[-0.17, 1.15, 0.1], [-0.08, 1.02, 0.275], [0.07, 0.86, 0.3], [0.17, 0.73, 0.255]], 0.034, 7, 5), side, { at: [0, 0, 0] });
  s.add(tube([[0.17, 1.15, 0.1], [0.1, 1.04, 0.26], [0.01, 0.95, 0.295]], 0.034, 5, 5), side, { at: [0, 0, 0] });
  // 반대쪽 소매와 손
  s.add(tube([[0.33, 1.02, 0], [0.43, 0.86, 0.05], [0.4, 0.78, 0.2]], 0.1, 5, 7), cloth, { at: [0, 0, 0] });
  s.add(new T.CylinderGeometry(0.115, 0.12, 0.07, 9), side, { at: [0.4, 0.78, 0.19], rot: [1.35, 0, 0.15] });
  s.add(ball(8, 5), SKIN, { at: [0.385, 0.77, 0.27], scale: [0.08, 0.08, 0.085] });
}

/** 절풍: 고깔 모양 모자 + 새 깃 두 개(조우관). 머리카락은 뒤통수를 덮는다. */
function featherCap(s: Sculpt, side: number, feathers: boolean): void {
  s.add(new T.SphereGeometry(1, 14, 7, 0, Math.PI * 2, 0, Math.PI * 0.56), HAIR, { at: [0, 1.45, -0.03], scale: [0.4, 0.365, 0.36], rot: [-0.32, 0, 0] });
  for (const x of [-1, 1]) s.add(ball(6, 4), HAIR, { at: [x * 0.35, 1.4, 0.06], scale: [0.045, 0.13, 0.07] });
  s.add(lathe([[0.275, 1.7], [0.29, 1.72], [0.25, 1.86], [0.17, 2.0], [0.07, 2.07], [0.001, 2.08]], 14), 0x4a352a, { at: [0, 0, -0.03], scale: [1, 1, 0.92] });
  s.add(lathe([[0.27, 1.675], [0.305, 1.69], [0.3, 1.755], [0.27, 1.765]], 14), side, { at: [0, 0, -0.03], scale: [1, 1, 0.92] });
  s.add(ball(6, 4), GOLD, { at: [0, 1.725, 0.255], scale: [0.04, 0.045, 0.02] });
  if (!feathers) return;
  for (const x of [-1, 1]) {
    s.add(feather(0.52, 0.07, 0.25), 0xf7f2e4, { at: [x * 0.2, 1.78, -0.02], rot: [0, 0, x * -0.42] });
    s.add(ball(5, 4), 0x3a3530, { at: [x * 0.395, 2.22, -0.13], scale: [0.035, 0.075, 0.06], rot: [0, 0, x * -0.42] });
  }
}

/** 허리 뒤 화살통과 화살 깃 */
function quiver(s: Sculpt, side: number): void {
  const at: Vec = [0.2, 0.78, -0.33];
  const rot: Vec = [0.1, 0, -0.42];
  const put = (geo: T.BufferGeometry, hex: number, x: number, y: number, z: number, scale?: Vec): void => {
    const v = new T.Vector3(x, y, z).applyEuler(new T.Euler(...rot));
    s.add(geo, hex, { at: [at[0] + v.x, at[1] + v.y, at[2] + v.z], rot, scale });
  };
  put(new T.CylinderGeometry(0.115, 0.09, 0.6, 9), 0x7a4e2c, 0, 0, 0);
  put(new T.CylinderGeometry(0.125, 0.125, 0.06, 9), side, 0, 0.28, 0);
  put(new T.CylinderGeometry(0.105, 0.1, 0.05, 9), GOLD, 0, -0.2, 0);
  for (const [x, z] of [[-0.05, 0.03], [0.05, 0.02], [0, -0.05]] as const) {
    put(new T.CylinderGeometry(0.012, 0.012, 0.22, 4), WOOD, x, 0.38, z);
    put(ball(5, 4), 0xf7f2e4, x, 0.47, z, [0.014, 0.085, 0.045]);
  }
}

/** 활을 든 팔. 팔을 앞으로 들면(약 -1.35) 활이 곧게 서고, 내리면 앞뒤로 눕는다. */
function bowArm(s: Sculpt, cloth: number, side: number): void {
  s.add(ball(8, 5), cloth, { at: [0.02, 0, 0], scale: [0.125, 0.11, 0.115] });
  s.add(tube([[0, 0, 0], [-0.02, -0.14, 0.01], [-0.02, -0.3, 0.03]], 0.1, 5, 8), cloth, { at: [0, 0, 0] });
  s.add(new T.CylinderGeometry(0.112, 0.118, 0.07, 10), side, { at: [-0.02, -0.3, 0.03] });
  s.add(new T.CylinderGeometry(0.07, 0.08, 0.08, 8), LEATHER, { at: [-0.02, -0.37, 0.035] });
  s.add(ball(8, 6), SKIN, { at: [-0.02, -0.44, 0.04], scale: [0.085, 0.085, 0.09] });
  // 맥궁: 짧고 양 끝이 바깥으로 되휜 각궁
  for (const d of [-1, 1]) {
    const z = (v: number): number => 0.04 + d * v;
    s.add(tube([[-0.02, -0.47, z(0.04)], [-0.02, -0.46, z(0.22)], [-0.02, -0.32, z(0.42)], [-0.02, -0.2, z(0.52)]], 0.032, 8, 6), 0x8a5226, { at: [0, 0, 0] });
    s.add(tube([[-0.02, -0.2, z(0.52)], [-0.02, -0.17, z(0.58)], [-0.02, -0.22, z(0.67)]], 0.025, 4, 5), 0x2e2018, { at: [0, 0, 0] });
    s.add(new T.CylinderGeometry(0.037, 0.037, 0.04, 6), GOLD, { at: [-0.02, -0.45, z(0.24)], rot: [Math.PI / 2, 0, 0] });
  }
  s.add(new T.CylinderGeometry(0.04, 0.04, 0.15, 7), LEATHER, { at: [-0.02, -0.47, 0.04], rot: [Math.PI / 2, 0, 0] });
  s.add(new T.CylinderGeometry(0.008, 0.008, 1.12, 3), 0xf0e6c4, { at: [-0.02, -0.18, 0.04], rot: [Math.PI / 2, 0, 0] });
}

/** 개마: 찰갑을 입은 말. trim은 마갑 가장자리 색. */
function armoredHorse(s: Sculpt, side: number, trim: number): void {
  const coat = 0x80502f, dark = 0x2b1f1a;
  // 대각선으로 짝지어 딛는 네 다리
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    const cx = x * 0.23, cz = z * 0.52 - 0.05;
    const joint: Vec = [x * z * 0.8, 0.78, cz];
    s.add(lathe([[0.062, 0.1], [0.058, 0.22], [0.075, 0.36], [0.07, 0.44], [0.115, 0.66], [0.13, 0.8]], 8), coat, { at: [cx, 0, cz], joint });
    s.add(lathe([[0.1, 0], [0.095, 0.05], [0.07, 0.12]], 8), dark, { at: [cx, 0, cz + 0.015], joint });
  }
  // 몸을 덮은 마갑
  const body: Vec = [0.47, 1, 0.98];
  s.add(lathe([[0.97, 0.56], [1, 0.58], [1.02, 0.72], [0.98, 0.9], [0.84, 1.1], [0.55, 1.26], [0.15, 1.32], [0.001, 1.32]], 24), IRON, { at: [0, 0, -0.05], scale: body }, [9, 4]);
  s.add(lathe([[0.98, 0.515], [1.03, 0.53], [1.03, 0.61], [1, 0.625]], 24), trim, { at: [0, 0, -0.05], scale: body });
  // 목 갑옷, 갈기, 머리
  s.add(lathe([[0.29, 0], [0.26, 0.2], [0.205, 0.45], [0.165, 0.66], [0.001, 0.74]], 14), IRON, { at: [0, 1.02, 0.62], scale: [0.86, 1, 1.12], rot: [0.5, 0, 0] }, [4, 4]);
  s.add(ball(6, 7), trim === GOLD ? side : dark, { at: [0, 1.5, 0.7], scale: [0.055, 0.37, 0.13], rot: [0.5, 0, 0] });
  s.add(ball(12, 8), coat, { at: [0, 1.62, 1.08], scale: [0.155, 0.175, 0.23], rot: [0.35, 0, 0] });
  s.add(ball(10, 6), 0x96633f, { at: [0, 1.5, 1.28], scale: [0.115, 0.115, 0.155], rot: [0.35, 0, 0] });
  // 말 얼굴 가리개(마주)
  s.add(ball(10, 6), STEEL, { at: [0, 1.68, 1.13], scale: [0.135, 0.12, 0.25], rot: [0.55, 0, 0] });
  s.add(ball(6, 4), trim, { at: [0, 1.79, 1.1], scale: [0.04, 0.03, 0.15], rot: [0.55, 0, 0] });
  for (const x of [-1, 1]) {
    s.add(new T.ConeGeometry(0.05, 0.16, 5), coat, { at: [x * 0.1, 1.83, 0.95], rot: [-0.1, 0, x * -0.2] });
    s.add(ball(6, 5), 0x1c1715, { at: [x * 0.137, 1.65, 1.14], scale: [0.025, 0.042, 0.04] });
    s.add(ball(4, 3), 0x3a241a, { at: [x * 0.05, 1.5, 1.395], scale: [0.018, 0.018, 0.014] });
    s.add(tube([[x * 0.12, 1.53, 1.22], [x * 0.27, 1.5, 0.75], [x * 0.2, 1.62, 0.3]], 0.016, 5, 3), LEATHER, { at: [0, 0, 0] });
  }
  s.add(feather(0.3, 0.06, 0.6), PLUME, { at: [0, 1.83, 0.98] });
  // 가슴 술, 안장 천과 안장, 꼬리
  s.add(ball(8, 6), PLUME, { at: [0, 1.0, 0.95], scale: [0.11, 0.15, 0.08] });
  s.add(ball(6, 4), GOLD, { at: [0, 1.15, 0.94], scale: [0.05, 0.05, 0.04] });
  s.add(new T.SphereGeometry(1, 14, 5, 0, Math.PI * 2, 0, Math.PI * 0.5), side, { at: [0, 0.94, -0.08], scale: [0.5, 0.42, 0.46] });
  s.add(new T.TorusGeometry(1, 0.06, 4, 16), GOLD, { at: [0, 0.95, -0.08], scale: [0.49, 0.45, 0.4], rot: [Math.PI / 2, 0, 0] });
  s.add(ball(10, 5), LEATHER, { at: [0, 1.35, -0.08], scale: [0.24, 0.08, 0.33] });
  s.add(tube([[0, 1.1, -0.98], [0, 1.02, -1.15], [0, 0.7, -1.2], [0, 0.42, -1.14]], 0.075, 6, 6), dark, { at: [0, 0, 0] });
}

/** 말에 앉은 다리와 등자 */
function ridingLegs(s: Sculpt): void {
  for (const x of [-1, 1]) {
    s.add(tube([[x * 0.16, 0.6, 0.02], [x * 0.46, 0.46, 0.18], [x * 0.52, 0.18, 0.12]], 0.115, 5, 7), 0xeee6d0, { at: [0, 0, 0] });
    s.add(ball(8, 5), 0x2d2522, { at: [x * 0.53, 0.08, 0.17], scale: [0.095, 0.1, 0.18] });
  }
}

function lance(s: Sculpt, cloth: number, side: number): void {
  s.add(tube([[0, -0.02, 0], [-0.02, -0.12, 0.05], [-0.04, -0.19, 0.16]], 0.105, 5, 8), cloth, { at: [0, 0, 0] });
  s.add(new T.CylinderGeometry(0.122, 0.128, 0.07, 10), side, { at: [-0.04, -0.195, 0.165], rot: [1.15, 0, 0] });
  s.add(ball(8, 6), SKIN, { at: [-0.06, -0.21, 0.25], scale: [0.1, 0.095, 0.1] });
  s.add(new T.CylinderGeometry(0.032, 0.038, 2.8, 8), WOOD, { at: [-0.07, 0.45, 0.25] });
  s.add(lathe([[0.042, 0], [0.058, 0.02], [0.05, 0.08], [0.036, 0.16]], 8), GOLD, { at: [-0.07, 1.74, 0.25] });
  s.add(new T.CylinderGeometry(0.001, 0.085, 0.42, 4), STEEL, { at: [-0.07, 2.17, 0.25], scale: [1, 1, 0.42] });
  s.add(new T.CylinderGeometry(0.085, 0.03, 0.09, 4), STEEL, { at: [-0.07, 1.915, 0.25], scale: [1, 1, 0.42] });
  // 뒤로 나부끼는 진영색 기: 두 갈래 꼬리
  for (const y of [1.6, 1.45]) {
    const tail = new T.BoxGeometry(0.02, 0.15, 0.5, 1, 1, 4);
    const pos = tail.getAttribute("position");
    for (let i = 0; i < pos.count; i += 1) {
      const t = 0.5 - pos.getZ(i) / 0.5;
      pos.setXYZ(i, pos.getX(i) + Math.sin(t * 4.5) * 0.045, pos.getY(i) * (1 - t * 0.75) - t * 0.05, pos.getZ(i) - 0.25);
    }
    tail.computeVertexNormals();
    s.add(tail, side, { at: [-0.07, y, 0.24] });
  }
}

const TIMBER = 0xb07a48;
const TIMBER_DARK = 0x8c5c34;

function beam(s: Sculpt, w: number, h: number, d: number, at: Vec, hex = TIMBER, rx = 0): void {
  s.add(new RoundedBoxGeometry(w, h, d, 1, Math.min(w, h, d) * 0.22), hex, { at, rot: [rx, 0, 0] });
}

/** 투석기 틀: 살 달린 바퀴, 쇠띠 두른 기둥, 밧줄 감은 굴대 */
function catapult(s: Sculpt, side: number): void {
  const iron = 0x4a555d, rope = 0xd8c08c;
  for (const x of [-0.6, 0.6]) {
    beam(s, 0.2, 0.2, 2.6, [x, 0.48, 0]);
    for (const z of [-0.85, 0.85]) {
      const joint: Vec = [1, 0.42, z];
      const wx = x * 1.22;
      s.add(new T.TorusGeometry(0.36, 0.062, 6, 18), TIMBER_DARK, { at: [wx, 0.42, z], rot: [0, Math.PI / 2, 0], joint });
      s.add(new T.TorusGeometry(0.405, 0.03, 4, 18), iron, { at: [wx, 0.42, z], scale: [1, 1, 1.8], rot: [0, Math.PI / 2, 0], joint });
      for (let k = 0; k < 3; k += 1) s.add(new T.BoxGeometry(0.055, 0.7, 0.07), TIMBER, { at: [wx, 0.42, z], rot: [(k * Math.PI) / 3, 0, 0], joint });
      s.add(new T.CylinderGeometry(0.1, 0.1, 0.2, 10), iron, { at: [wx, 0.42, z], rot: [0, 0, Math.PI / 2], joint });
    }
    beam(s, 0.18, 1.62, 0.2, [x, 1.28, 0.1]);
    beam(s, 0.14, 1.5, 0.14, [x, 1.16, -0.4], TIMBER_DARK, 0.6);
    beam(s, 0.14, 1.3, 0.14, [x, 1.1, 0.5], TIMBER_DARK, -0.5);
    for (const y of [0.72, 1.82]) s.add(new T.BoxGeometry(0.21, 0.07, 0.23), iron, { at: [x, y, 0.1] });
    s.add(new T.CylinderGeometry(0.1, 0.1, 0.1, 10), GOLD, { at: [x * 1.22, 2.02, 0.1], rot: [0, 0, Math.PI / 2] });
  }
  for (const z of [-1.1, 0, 1.1]) beam(s, 1.3, 0.16, 0.18, [0, 0.52, z], TIMBER_DARK);
  s.add(new T.CylinderGeometry(0.075, 0.075, 1.42, 10), iron, { at: [0, 2.02, 0.1], rot: [0, 0, Math.PI / 2] });
  // 뒤쪽 굴대와 감긴 밧줄
  s.add(new T.CylinderGeometry(0.08, 0.08, 1.3, 10), TIMBER_DARK, { at: [0, 0.74, -1.0], rot: [0, 0, Math.PI / 2] });
  s.add(new T.CylinderGeometry(0.12, 0.12, 0.5, 10), rope, { at: [0, 0.74, -1.0], rot: [0, 0, Math.PI / 2] });
  // 진영 깃발
  s.add(new T.CylinderGeometry(0.028, 0.034, 1.5, 7), WOOD, { at: [-0.72, 2.25, 0.1] });
  s.add(new T.ConeGeometry(0.05, 0.14, 6), GOLD, { at: [-0.72, 3.06, 0.1] });
  const cloth = new T.BoxGeometry(0.02, 0.4, 0.56, 1, 1, 5);
  const pos = cloth.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) pos.setX(i, pos.getX(i) + Math.sin((0.28 - pos.getZ(i)) * 8) * 0.05);
  cloth.computeVertexNormals();
  s.add(cloth, side, { at: [-0.72, 2.76, -0.19] });
}

/** 던지는 팔: 뒤(-Z)에 돌 바구니, 앞에 평형추 */
function throwingArm(s: Sculpt): void {
  const iron = 0x4a555d, rope = 0xd8c08c;
  beam(s, 0.17, 0.17, 2.6, [0, 0, -0.8]);
  for (const z of [-1.5, -0.9, -0.3]) s.add(new T.CylinderGeometry(0.128, 0.128, 0.13, 8), rope, { at: [0, 0, z], rot: [Math.PI / 2, 0, 0] });
  beam(s, 0.62, 0.52, 0.46, [0, -0.12, 0.5], TIMBER_DARK);
  for (const y of [-0.28, 0.04]) s.add(new T.BoxGeometry(0.65, 0.06, 0.49), iron, { at: [0, y, 0.5] });
  for (const [x, z] of [[-0.15, 0.42], [0.14, 0.45], [0, 0.6]] as const) s.add(new T.IcosahedronGeometry(0.14, 0), 0x9a9d98, { at: [x, 0.16, z] });
  s.add(lathe([[0.1, -0.06], [0.24, -0.02], [0.3, 0.12], [0.32, 0.16], [0.27, 0.15], [0.2, 0.03]], 12), 0x7a4e2c, { at: [0, 0.02, -2.05] });
  s.add(new T.IcosahedronGeometry(0.25, 1), 0x979b97, { at: [0, 0.25, -2.05], scale: [1, 0.92, 1] });
}

/** 포가: 살 달린 두 바퀴, 뒤로 뻗은 꼬리, 쌓아 둔 포탄 */
function gunCarriage(s: Sculpt, side: number): void {
  const iron = 0x4a555d;
  for (const x of [-0.4, 0.4]) {
    beam(s, 0.16, 0.36, 1.5, [x, 0.72, 0.1], TIMBER, 0.08);
    beam(s, 0.14, 0.2, 1.5, [x * 0.8, 0.4, -0.95], TIMBER_DARK, -0.3);
    const joint: Vec = [1, 0.42, 0.25], wx = x * 1.65;
    s.add(new T.TorusGeometry(0.36, 0.07, 6, 18), TIMBER_DARK, { at: [wx, 0.42, 0.25], rot: [0, Math.PI / 2, 0], joint });
    s.add(new T.TorusGeometry(0.405, 0.03, 4, 18), iron, { at: [wx, 0.42, 0.25], scale: [1, 1, 2], rot: [0, Math.PI / 2, 0], joint });
    for (let k = 0; k < 3; k += 1) s.add(new T.BoxGeometry(0.06, 0.7, 0.08), TIMBER, { at: [wx, 0.42, 0.25], rot: [(k * Math.PI) / 3, 0, 0], joint });
    s.add(new T.CylinderGeometry(0.1, 0.1, 0.2, 10), GOLD, { at: [wx, 0.42, 0.25], rot: [0, 0, Math.PI / 2], joint });
  }
  for (const z of [-0.45, 0.65]) beam(s, 0.8, 0.2, 0.18, [0, 0.66, z], side);
  for (const [x, y, z] of [[-1.0, 0.13, -0.5], [-1.25, 0.13, -0.5], [-1.12, 0.13, -0.28], [-1.12, 0.33, -0.43]] as const) s.add(new T.IcosahedronGeometry(0.13, 1), 0x30353a, { at: [x, y, z] });
}

/** 청동 포신 (앞이 +Z) */
function gunBarrel(s: Sculpt): void {
  const bronze = 0xc4923f;
  s.add(lathe([[0.05, -0.85], [0.13, -0.8], [0.1, -0.7], [0.28, -0.62], [0.29, 0], [0.22, 0.9], [0.21, 1.3], [0.3, 1.36], [0.3, 1.5], [0.15, 1.5], [0.14, 1.2]], 16), bronze, { at: [0, 0, 0], rot: [Math.PI / 2, 0, 0] });
  for (const z of [-0.5, 0.1, 0.8]) s.add(new T.TorusGeometry(z > 0.5 ? 0.235 : 0.29, 0.035, 5, 16), 0x8a6328, { at: [0, 0, z] });
  s.add(new T.CylinderGeometry(0.14, 0.14, 0.02, 12), 0x17181a, { at: [0, 0, 1.44], rot: [Math.PI / 2, 0, 0] });
  s.add(new T.CylinderGeometry(0.07, 0.07, 0.96, 10), 0x4a555d, { at: [0, 0, 0], rot: [0, 0, Math.PI / 2] });
}

interface Sides {
  side: number;
  sideDark: number;
}

const sidesOf = (enemy: boolean): Sides => enemy ? { side: 0xc9403c, sideDark: 0x7a2226 } : { side: 0x2f78c0, sideDark: 0x1d4470 };
/** 말 등에 앉은 기수의 발 높이 */
const RIDER_Y = 0.82;

/** 병종별 병사 (앞이 +Z) */
export function buildFineSoldier(kind: MassKind, enemy: boolean): MassSoldierMesh {
  const { side, sideDark } = sidesOf(enemy);
  const body = new Sculpt(), arm = new Sculpt();
  let pivot: Vec = [-0.43, 0.99, 0.03];
  if (kind === KIND_INFANTRY) {
    legs(body);
    armor(body, side, sideDark);
    head(body);
    helmet(body, side);
    shield(body, side, sideDark);
    spearArm(arm, enemy ? 0xb5563f : 0x5b7f99, side);
  } else if (kind === KIND_ARCHER) {
    const cloth = enemy ? 0xf0c987 : 0xf2e6bc;
    legs(body);
    robe(body, cloth, side);
    head(body);
    featherCap(body, side, true);
    quiver(body, side);
    bowArm(arm, cloth, side);
  } else if (kind === KIND_CAVALRY) {
    armoredHorse(body, side, side);
    body.frame([0, RIDER_Y, -0.06]);
    ridingLegs(body);
    armor(body, side, sideDark);
    head(body);
    helmet(body, side);
    body.add(tube([[0.38, 0.98, 0], [0.44, 0.84, 0.1], [0.3, 0.76, 0.32]], 0.085, 5, 7), side, { at: [0, 0, 0] });
    body.add(ball(8, 5), SKIN, { at: [0.26, 0.75, 0.37], scale: [0.08, 0.08, 0.085] });
    lance(arm, enemy ? 0x8f3a34 : 0x47668a, side);
    pivot = [-0.43, 0.99 + RIDER_Y, -0.03];
  } else {
    const cannon = kind === KIND_CANNON;
    if (cannon) gunCarriage(body, side);
    else catapult(body, side);
    // 투석기는 병사보다 크게 그리므로(0.95 대 0.62) 사수는 줄여서 같은 키로 보이게 한다
    body.frame(cannon ? [1.15, 0, -0.5] : [1.2, 0, 0.95], 0.62 / 0.95);
    const cloth = enemy ? 0xd08a5c : 0xb9c4c8;
    legs(body);
    robe(body, cloth, side);
    head(body);
    featherCap(body, side, false);
    body.add(tube([[-0.33, 1.02, 0], [-0.46, 0.9, 0.12], [-0.44, 0.92, 0.32]], 0.1, 5, 7), cloth, { at: [0, 0, 0] });
    body.add(ball(8, 5), SKIN, { at: [-0.44, 0.93, 0.36], scale: [0.085, 0.085, 0.09] });
    if (cannon) gunBarrel(arm);
    else throwingArm(arm);
    pivot = cannon ? [0, 1.06, 0.25] : [0, 2.02, 0.1];
  }
  return { body: body.merge(), arm: arm.merge(), armPivot: new T.Vector3(...pivot) };
}

/** 부대를 이끄는 장수: 금테 개마, 붉은 망토, 높이 든 환두대도. 한 덩어리 모델. */
export function buildFineGeneral(enemy: boolean): T.BufferGeometry {
  const { side, sideDark } = sidesOf(enemy);
  const s = new Sculpt();
  armoredHorse(s, side, GOLD);
  s.frame([0, RIDER_Y, -0.06]);
  ridingLegs(s);
  armor(s, side, sideDark);
  head(s);
  helmet(s, side);
  // 투구 깃을 더 높이 세우고 가슴에 금판, 어깨에 망토를 두른다
  s.add(feather(0.75, 0.12, 0.6), GOLD, { at: [0, 2.06, -0.06] });
  s.add(ball(10, 5), GOLD, { at: [0, 0.94, 0.285], scale: [0.15, 0.12, 0.035] });
  const sweep = Math.PI * 1.05;
  s.add(lathe([[0.75, 0.28], [0.66, 0.45], [0.5, 0.75], [0.4, 1.0], [0.24, 1.16]], 14, Math.PI - sweep / 2, sweep), 0xb52b2e, { at: [0, 0, -0.04] });
  s.add(lathe([[0.765, 0.25], [0.765, 0.3], [0.735, 0.32]], 14, Math.PI - sweep / 2, sweep), GOLD, { at: [0, 0, -0.04] });
  // 왼손 고삐, 오른손 환두대도
  s.add(tube([[0.38, 0.98, 0], [0.44, 0.84, 0.1], [0.3, 0.76, 0.32]], 0.085, 5, 7), side, { at: [0, 0, 0] });
  s.add(ball(8, 5), SKIN, { at: [0.26, 0.75, 0.37], scale: [0.08, 0.08, 0.085] });
  s.add(tube([[-0.36, 1.0, 0], [-0.52, 1.12, 0.06], [-0.58, 1.36, 0.1]], 0.1, 5, 8), side, { at: [0, 0, 0] });
  s.add(ball(8, 6), SKIN, { at: [-0.59, 1.45, 0.11], scale: [0.095, 0.095, 0.095] });
  s.add(new T.CylinderGeometry(0.032, 0.032, 0.3, 7), LEATHER, { at: [-0.595, 1.47, 0.11], rot: [0, 0, 0.1] });
  s.add(new T.TorusGeometry(0.07, 0.02, 5, 12), GOLD, { at: [-0.575, 1.27, 0.11] });
  s.add(new T.CylinderGeometry(0.09, 0.09, 0.035, 10), GOLD, { at: [-0.61, 1.62, 0.11], scale: [0.7, 1, 1], rot: [0, 0, 0.1] });
  s.add(new T.BoxGeometry(0.035, 0.92, 0.1), STEEL, { at: [-0.658, 2.1, 0.11], rot: [0, 0, 0.1] });
  s.add(new T.CylinderGeometry(0.001, 0.07, 0.16, 4), STEEL, { at: [-0.712, 2.635, 0.11], scale: [0.35, 1, 1], rot: [0, 0, 0.1] });
  return s.merge();
}

/** 무늬 텍스처: 아래는 민무늬, 가운데는 점무늬, 위는 엇갈려 겹친 미늘 네 줄과 엮은 끈 */
function patternTexture(): T.CanvasTexture {
  const size = 256;
  const tall = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = tall;
  const g = canvas.getContext("2d");
  if (g) {
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, size, tall);
    const dotTop = tall * (1 - DOT_V1), dotH = tall * (DOT_V1 - DOT_V0);
    g.fillStyle = "#8a6a5c";
    for (let row = 0; row < 3; row += 1) {
      for (let c = 0; c < 4; c += 1) {
        g.beginPath();
        g.ellipse((c + 0.25 + (row % 2) * 0.5) * (size / 4), dotTop + (row + 0.5) * (dotH / 3), 9, 11, 0, 0, Math.PI * 2);
        g.fill();
      }
    }
    const top = tall * (1 - SCALE_V1), bottom = tall * (1 - SCALE_V0);
    const rowH = (bottom - top) / SCALE_ROWS;
    const cols = 5, w = size / cols;
    g.fillStyle = "#59626a";
    g.fillRect(0, 0, size, bottom);
    // 아래 줄부터 그려 윗줄이 아랫줄을 덮는다
    for (let row = SCALE_ROWS - 1; row >= 0; row -= 1) {
      for (let c = -1; c <= cols; c += 1) {
        const x = (c + (row % 2) * 0.5) * w, y = top + row * rowH;
        const shade = g.createLinearGradient(0, y, 0, y + rowH);
        shade.addColorStop(0, "#c4ccd2");
        shade.addColorStop(0.55, "#ffffff");
        shade.addColorStop(1, "#dde4e8");
        g.fillStyle = shade;
        g.beginPath();
        g.roundRect(x + 2.5, y - 4, w - 5, rowH + 1, [0, 0, w * 0.42, w * 0.42]);
        g.fill();
        g.strokeStyle = "#4b545c";
        g.lineWidth = 3;
        g.stroke();
        // 미늘을 엮은 붉은 끈
        g.fillStyle = "#a8463a";
        g.fillRect(x + w / 2 - 4, y + rowH * 0.2, 8, rowH * 0.26);
      }
    }
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.wrapS = T.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

/** 병사 재질. map은 재질을 버릴 때 함께 버린다. */
export function fineSoldierMaterial(gradientMap: T.Texture): T.MeshToonMaterial {
  const map = patternTexture();
  const material = toonMaterial({ vertexColors: true, gradientMap, map, side: T.DoubleSide });
  const toon = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    toon.call(material, shader, renderer);
    // 다리와 바퀴를 저마다의 축에서 돌린다
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 joint;\nattribute float gait;")
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
        float stride = gait * joint.x;
        float strideCos = cos(stride), strideSin = sin(stride);
        mat3 strideTurn = mat3(1.0, 0.0, 0.0, 0.0, strideCos, strideSin, 0.0, -strideSin, strideCos);
        objectNormal = strideTurn * objectNormal;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vec3 hip = vec3(0.0, joint.yz);
        transformed = strideTurn * (transformed - hip) + hip;`);
  };
  material.customProgramCacheKey = () => "fine-soldier";
  material.addEventListener("dispose", () => map.dispose());
  return material;
}
