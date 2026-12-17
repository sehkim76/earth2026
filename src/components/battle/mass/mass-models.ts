// 대규모 전투용 저폴리 툰 병사. 전장 병사(field-models)와 같은 생김새를 면 수를 줄여 만들고,
// 부위마다 메시 하나로 합친다 (색은 정점 색). 몸통과 팔(투석기는 던지는 팔) 두 부위만 따로 움직인다.
//
// 고구려 고분벽화(안악 3호분·무용총·개마총)의 복식을 따른다. 병종 구분 (멀리서도 읽히도록 실루엣을 다르게):
// - 보병(중장보병): 무릎까지 오는 찰갑, 깃 달린 둥근 투구, 장방형 방패, 세운 긴 창
// - 궁병: 절풍에 새 깃 두 개(조우관), 점무늬 저고리, 허리의 화살통, 양 끝이 휜 맥궁
// - 기병(개마무사): 찰갑 입힌 말(마갑·마주)과 찰갑 기수, 긴 창(삭)
// - 투석기: 바퀴 달린 틀과 던지는 팔(평형추·돌 바구니) + 절풍 쓴 사수 한 명
import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { KIND_ARCHER, KIND_CAVALRY, KIND_INFANTRY, KIND_SIEGE, type MassKind } from "@/lib/mass-battle/sim";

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
const DISC = new T.CylinderGeometry(1, 1, 1, 10);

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

interface Palette {
  /** 진영색 (옷·방패·안장 천·깃발) */
  side: number;
  /** 진영색의 어두운 톤 */
  sideDark: number;
  /** 병종 옷색 */
  cloth: number;
}

function paletteOf(kind: MassKind, enemy: boolean): Palette {
  const side = enemy ? 0xc23b3b : 0x2f6fae;
  const sideDark = enemy ? 0x7a2226 : 0x1d4470;
  // 고구려 벽화의 저고리 색 (황토·적갈·백색 계열). 진영은 옷깃·소맷부리·방패·말 장식의 진영색으로 읽힌다.
  const cloth = enemy
    ? ([0xb5563f, 0xe6c07a, 0x8f3a34, 0xa86a48] as const)[kind]
    : ([0x5b7f99, 0xe9dcae, 0x47668a, 0x7d8a92] as const)[kind];
  return { side, sideDark, cloth };
}

const SKIN = 0xeab587;
const DARK = 0x182d39;
const HAIR = 0x1d1a1e;
const GOLD = 0xf5c979;
const WOOD = 0x8a6440;
const STEEL = 0xd8e2e4;
/** 찰갑 (작은 쇳조각을 엮은 갑옷) */
const LAMELLAR = 0xa3afb5;
const LAMELLAR_DARK = 0x667178;
const PLUME = 0xd33b2c;

/**
 * 고구려 복식의 사람: 통 넓은 바지(대구고)와 엉덩이를 덮는 저고리, 옷깃·도련·소맷부리의 선(진영색),
 * 허리띠, 상투 튼 머리. y는 발 높이, x·z는 위치 이동, s는 크기 배율.
 */
function person(out: T.BufferGeometry[], cloth: number, trim: number, y: number, ox = 0, oz = 0, legs = true, s = 1): void {
  const at = (geo: T.BufferGeometry, hex: number, x: number, py: number, z: number, w: number, h: number, d: number, rx = 0, rz = 0): void => {
    out.push(part(geo, hex, ox + x * s, y + py * s, oz + z * s, w * s, h * s, d * s, rx, rz));
  };
  if (legs) {
    // 통 넓은 바지 + 발목을 묶은 목 긴 신
    for (const x of [-0.17, 0.17]) {
      at(BOX, 0xe9e2cf, x, 0.27, 0.02, 0.27, 0.3, 0.32);
      at(BOX, 0x2b2422, x, 0.08, 0.08, 0.2, 0.16, 0.3);
    }
  }
  // 저고리 (엉덩이까지) + 도련 선
  at(CONE, cloth, 0, 0.62, 0, 0.56, 0.66, 0.44);
  at(CYLINDER, trim, 0, 0.36, 0, 0.53, 0.07, 0.41);
  at(BALL, cloth, 0, 0.88, 0, 0.42, 0.4, 0.32);
  // 왼쪽으로 여민 옷깃 선과 허리띠
  at(BOX, trim, 0.08, 0.95, 0.29, 0.07, 0.42, 0.04, 0, 0.5);
  at(CYLINDER, 0x3b2a22, 0, 0.62, 0, 0.42, 0.08, 0.33);
  // 얼굴·눈·머리(상투)
  at(HEAD, SKIN, 0, 1.43, 0, 0.43, 0.43, 0.38);
  for (const x of [-0.145, 0.145]) at(BOX, 0x231f28, x, 1.45, 0.35, 0.07, 0.1, 0.04);
  at(BALL, HAIR, 0, 1.66, -0.04, 0.42, 0.2, 0.36);
}

/** 소매(소맷부리 선)와 손 (팔 회전축 기준) */
function sleeve(out: T.BufferGeometry[], cloth: number, trim: number): void {
  out.push(part(BALL, cloth, -0.02, -0.1, 0.08, 0.15, 0.2, 0.17));
  out.push(part(CYLINDER, trim, -0.03, -0.2, 0.18, 0.12, 0.06, 0.12, 0.9));
  out.push(part(BALL, SKIN, -0.04, -0.22, 0.25, 0.1, 0.11, 0.11));
}

/** 찰갑: 가슴·어깨 + 무릎까지 내려오는 갑옷 자락 (가로 줄로 미늘 줄을 나타낸다). y는 발 높이. */
function lamellar(out: T.BufferGeometry[], y: number, legs: boolean): void {
  if (legs) {
    out.push(part(CONE, LAMELLAR, 0, y + 0.5, 0, 0.6, 0.6, 0.47));
    for (const h of [0.3, 0.45]) out.push(part(CYLINDER, LAMELLAR_DARK, 0, y + h, 0, 0.53 + (0.45 - h) * 0.3, 0.025, 0.42));
  }
  out.push(part(BOX, LAMELLAR, 0, y + 0.92, 0.03, 0.62, 0.4, 0.44));
  for (const h of [0.8, 0.92, 1.04]) out.push(part(BOX, LAMELLAR_DARK, 0, y + h, 0.26, 0.6, 0.025, 0.02));
  // 어깨 가리개
  for (const x of [-0.4, 0.4]) out.push(part(BALL, LAMELLAR, x, y + 1.03, 0, 0.21, 0.15, 0.21));
}

/** 고구려 투구: 둥근 종장판 투구 + 목가리개(드림) + 꼭대기 깃. y는 발 높이. */
function helmet(out: T.BufferGeometry[], y: number, plume: number, tall = 1): void {
  out.push(part(BALL, LAMELLAR, 0, y + 1.68, -0.02, 0.47, 0.34, 0.42));
  out.push(part(CYLINDER, LAMELLAR_DARK, 0, y + 1.55, -0.08, 0.5, 0.2, 0.42));
  for (const x of [-0.3, 0.3]) out.push(part(BOX, LAMELLAR_DARK, x, y + 1.42, 0.08, 0.06, 0.24, 0.2));
  out.push(part(CONE, GOLD, 0, y + 2.02, -0.02, 0.07, 0.2, 0.07));
  // 뒤로 휘어 넘어가는 깃털 장식
  out.push(part(BOX, plume, 0, y + 2.1 + 0.12 * tall, -0.12, 0.06, 0.34 * tall, 0.1, -0.5));
  out.push(part(BOX, plume, 0, y + 2.02 + 0.1 * tall, -0.32, 0.05, 0.28 * tall, 0.09, -1.1));
}

function infantry(p: Palette): MassSoldierMesh {
  const body: T.BufferGeometry[] = [], arm: T.BufferGeometry[] = [];
  person(body, p.cloth, p.side, 0);
  // 중장보병: 무릎까지 오는 찰갑 + 깃 달린 투구 (안악 3호분 행렬도)
  lamellar(body, 0, true);
  helmet(body, 0, PLUME);
  // 세로로 긴 장방형 방패 (진영색, 가운데 귀면 문양)
  body.push(part(BOX, p.side, 0.48, 0.82, 0.2, 0.08, 0.95, 0.5, 0, 0.12));
  body.push(part(BOX, p.sideDark, 0.5, 0.82, 0.2, 0.09, 0.85, 0.06, 0, 0.12));
  body.push(part(BALL, GOLD, 0.53, 0.9, 0.2, 0.08, 0.12, 0.12));
  body.push(part(BOX, 0xf1ead6, 0.52, 1.18, 0.2, 0.09, 0.05, 0.42, 0, 0.12));
  // 오른팔 + 세운 긴 창(모)과 붉은 술
  sleeve(arm, p.cloth, p.side);
  arm.push(part(CYLINDER, WOOD, -0.06, 0.6, 0.24, 0.035, 2.4, 0.035));
  arm.push(part(CONE, STEEL, -0.06, 1.92, 0.24, 0.06, 0.36, 0.05));
  arm.push(part(BALL, PLUME, -0.06, 1.7, 0.24, 0.08, 0.09, 0.08));
  return { body: merge(body), arm: merge(arm), armPivot: new T.Vector3(-0.43, 0.99, 0.03) };
}

function archer(p: Palette): MassSoldierMesh {
  const body: T.BufferGeometry[] = [], arm: T.BufferGeometry[] = [];
  person(body, p.cloth, p.side, 0);
  // 점무늬 저고리 (무용총·수렵도)
  for (const [x, y, z] of [[-0.16, 0.95, 0.3], [0.15, 0.82, 0.31], [-0.05, 0.58, 0.33], [0.2, 0.52, 0.27], [-0.24, 0.48, 0.24], [0.02, 1.05, 0.29]] as const) {
    body.push(part(BALL, p.sideDark, x, y, z, 0.045, 0.045, 0.02));
  }
  // 절풍 + 새 깃 두 개 (조우관)
  body.push(part(CONE, 0x3b2b24, 0, 1.86, -0.02, 0.24, 0.36, 0.22));
  body.push(part(CYLINDER, p.side, 0, 1.72, -0.02, 0.27, 0.04, 0.25));
  for (const dir of [-1, 1]) {
    body.push(part(BOX, 0xf3efe2, dir * 0.11, 2.1, -0.04, 0.05, 0.42, 0.08, 0, dir * -0.35));
    body.push(part(BOX, 0x3a3530, dir * 0.19, 2.3, -0.04, 0.052, 0.1, 0.082, 0, dir * -0.35));
  }
  // 허리 오른쪽의 화살통(전동)과 화살 깃
  body.push(part(BOX, 0x6e4a2c, 0.34, 0.72, -0.14, 0.16, 0.62, 0.16, 0.2, -0.12));
  for (const dz of [-0.04, 0.04]) body.push(part(BOX, 0xf3efe2, 0.37, 1.07, -0.08 + dz, 0.05, 0.16, 0.05, 0.2));
  body.push(part(BALL, SKIN, 0.42, 0.75, 0.14, 0.13, 0.15, 0.13));
  // 왼팔에 맥궁: 짧고 양 끝이 앞으로 크게 휜 각궁
  sleeve(arm, p.cloth, p.side);
  for (const dir of [-1, 1]) {
    arm.push(part(BOX, 0x7a4a24, -0.07, dir * 0.24, 0.3, 0.07, 0.5, 0.08, dir * 0.5));
    arm.push(part(BOX, 0x2e2018, -0.07, dir * 0.5, 0.5, 0.07, 0.22, 0.07, dir * -0.6));
  }
  arm.push(part(BOX, GOLD, -0.07, 0, 0.18, 0.09, 0.12, 0.09));
  arm.push(part(BOX, 0xe6daad, -0.07, 0, 0.52, 0.016, 1.12, 0.016));
  return { body: merge(body), arm: merge(arm), armPivot: new T.Vector3(-0.43, 0.99, 0.03) };
}

/** 개마(갑옷 입힌 말). 기병과 장수가 같이 쓴다. trim은 가장자리 장식색. */
function armoredHorse(out: T.BufferGeometry[], p: Palette, trim: number): void {
  const leg = 0x5a463a, hoof = 0x2b2422;
  // 몸통을 덮은 마갑 (미늘 줄)
  out.push(part(BALL, LAMELLAR, 0, 0.98, -0.05, 0.54, 0.46, 1.0));
  for (const z of [-0.6, -0.25, 0.1, 0.45]) out.push(part(BOX, LAMELLAR_DARK, 0, 0.98, z, 1.1, 0.7, 0.03));
  // 배 아래로 늘어진 마갑 자락과 가장자리 장식
  out.push(part(BOX, LAMELLAR, 0, 0.78, -0.05, 0.66, 0.36, 1.5));
  out.push(part(BOX, trim, 0, 0.6, -0.05, 0.68, 0.05, 1.52));
  for (const x of [-0.24, 0.24]) for (const z of [-0.55, 0.45]) {
    out.push(part(BOX, leg, x, 0.36, z, 0.14, 0.7, 0.16));
    out.push(part(BOX, hoof, x, 0.05, z, 0.17, 0.1, 0.19));
  }
  // 목 갑옷과 말 얼굴 가리개(마주) + 금 장식
  out.push(part(BOX, LAMELLAR, 0, 1.42, 0.78, 0.3, 0.66, 0.34, -0.55));
  for (const t of [0.2, 0.4]) out.push(part(BOX, LAMELLAR_DARK, 0, 1.2 + t * 0.6, 0.64 + t * 0.4, 0.32, 0.03, 0.36, -0.55));
  out.push(part(BOX, 0xc3ccd0, 0, 1.64, 1.1, 0.24, 0.26, 0.5));
  out.push(part(BOX, GOLD, 0, 1.79, 1.1, 0.06, 0.04, 0.5));
  out.push(part(CONE, GOLD, 0, 1.86, 0.92, 0.06, 0.16, 0.06));
  // 진영색 안장 천과 가슴의 붉은 술, 꼬리
  out.push(part(BOX, p.side, 0, 1.28, -0.05, 0.64, 0.24, 0.62));
  out.push(part(BALL, PLUME, 0, 1.08, 0.9, 0.14, 0.12, 0.1));
  out.push(part(BOX, 0x2b2422, 0, 0.98, -1.04, 0.1, 0.55, 0.12, 0.5));
}

function cavalry(p: Palette): MassSoldierMesh {
  const body: T.BufferGeometry[] = [], arm: T.BufferGeometry[] = [];
  const rider = 0.82;
  // 개마무사: 말과 사람 모두 찰갑 (개마총·쌍영총 벽화)
  armoredHorse(body, p, p.side);
  person(body, p.cloth, p.side, rider, 0, 0, false);
  lamellar(body, rider, false);
  helmet(body, rider, PLUME, 1.2);
  body.push(part(BALL, SKIN, 0.42, 0.75 + rider, 0.14, 0.13, 0.15, 0.13));
  // 긴 창(삭) + 진영색 기
  sleeve(arm, p.cloth, p.side);
  arm.push(part(CYLINDER, WOOD, -0.07, 0.45, 0.25, 0.04, 2.8, 0.04));
  arm.push(part(CONE, STEEL, -0.07, 1.98, 0.25, 0.07, 0.42, 0.07));
  arm.push(part(BOX, p.side, -0.07, 1.5, 0.05, 0.02, 0.26, 0.38));
  return { body: merge(body), arm: merge(arm), armPivot: new T.Vector3(-0.43, 0.99 + rider, 0.03) };
}

/**
 * 부대를 이끄는 장수 (영주가 아닌 지휘관): 금테 두른 개마를 탄 장수, 붉은 망토와 큰 투구 깃,
 * 높이 든 환두대도. 한 덩어리 메시 (원점 = 말 발 아래, 정면 +Z).
 */
export function buildMassGeneral(enemy: boolean): T.BufferGeometry {
  const p = paletteOf(KIND_CAVALRY, enemy);
  const out: T.BufferGeometry[] = [];
  const rider = 0.82;
  armoredHorse(out, p, GOLD);
  person(out, p.side, GOLD, rider, 0, 0, false);
  lamellar(out, rider, false);
  // 금빛 가슴 장식과 붉은 망토
  out.push(part(BOX, GOLD, 0, 0.98 + rider, 0.26, 0.36, 0.2, 0.03));
  out.push(part(BOX, 0xa3262a, 0, 0.78 + rider, -0.34, 0.66, 0.9, 0.06, 0.25));
  helmet(out, rider, GOLD, 1.6);
  out.push(part(BALL, PLUME, 0, 2.36 + rider, -0.05, 0.12, 0.12, 0.12));
  // 왼손 고삐, 오른손 높이 든 환두대도
  out.push(part(BALL, SKIN, 0.42, 0.75 + rider, 0.14, 0.13, 0.15, 0.13));
  out.push(part(BALL, p.side, -0.44, 1.2 + rider, 0.08, 0.15, 0.24, 0.16, 0, 0.5));
  out.push(part(BALL, SKIN, -0.55, 1.44 + rider, 0.12, 0.1, 0.11, 0.11));
  out.push(part(BOX, STEEL, -0.58, 1.98 + rider, 0.12, 0.05, 1.0, 0.09, 0, -0.12));
  out.push(part(DISC, GOLD, -0.55, 1.45 + rider, 0.12, 0.09, 0.03, 0.09, Math.PI / 2));
  return merge(out);
}

function siege(p: Palette): MassSoldierMesh {
  const body: T.BufferGeometry[] = [], arm: T.BufferGeometry[] = [];
  const timber = 0xa77243, iron = 0x414b52;
  // 바퀴 달린 틀
  for (const x of [-0.6, 0.6]) {
    body.push(part(BOX, timber, x, 0.45, 0, 0.18, 0.18, 2.6));
    for (const z of [-0.85, 0.85]) {
      body.push(part(DISC, iron, x * 1.15, 0.42, z, 0.42, 0.14, 0.42, 0, Math.PI / 2));
      body.push(part(DISC, timber, x * 1.2, 0.42, z, 0.2, 0.12, 0.2, 0, Math.PI / 2));
    }
    // 기둥 두 개 (뒤로 기울어진 버팀대 포함)
    body.push(part(BOX, timber, x, 1.25, 0.1, 0.16, 1.6, 0.18));
    body.push(part(BOX, timber, x, 1.05, -0.45, 0.14, 1.3, 0.14, 0.55));
  }
  for (const z of [-1.1, 1.1]) body.push(part(BOX, timber, 0, 0.5, z, 1.3, 0.16, 0.16));
  body.push(part(BOX, iron, 0, 2.02, 0.1, 1.4, 0.14, 0.14));
  // 진영 깃발
  body.push(part(CYLINDER, WOOD, -0.72, 2.25, 0.1, 0.03, 1.5, 0.03));
  body.push(part(BOX, p.side, -0.72, 2.78, -0.15, 0.02, 0.36, 0.5));
  // 사수 (오른쪽 앞)
  // 투석기는 병사보다 크게 그리므로(0.95 대 0.62) 사수는 줄여서 같은 키로 보이게 한다
  const crew = 0.62 / 0.95;
  person(body, p.cloth, p.side, 0, 1.15, 0.95, true, crew);
  // 사수는 절풍을 쓴다
  body.push(part(CONE, 0x3b2b24, 1.15, 1.86 * crew, 0.93, 0.24 * crew, 0.36 * crew, 0.22 * crew));
  body.push(part(CYLINDER, p.side, 1.15, 1.72 * crew, 0.93, 0.27 * crew, 0.04 * crew, 0.25 * crew));
  // 던지는 팔: 회전축(가로대)에서 뒤(-Z)로 돌 바구니, 앞으로 평형추
  arm.push(part(BOX, timber, 0, 0, -0.9, 0.16, 0.16, 2.4));
  arm.push(part(BOX, iron, 0, -0.1, 0.5, 0.6, 0.5, 0.45));
  arm.push(part(BOX, 0x6e4a2c, 0, 0.05, -2.05, 0.5, 0.18, 0.5));
  arm.push(part(BALL, 0x8b8f8c, 0, 0.25, -2.05, 0.26, 0.24, 0.26));
  return { body: merge(body), arm: merge(arm), armPivot: new T.Vector3(0, 2.02, 0.1) };
}

export function buildMassSoldier(kind: MassKind, enemy: boolean): MassSoldierMesh {
  const p = paletteOf(kind, enemy);
  if (kind === KIND_INFANTRY) return infantry(p);
  if (kind === KIND_ARCHER) return archer(p);
  if (kind === KIND_CAVALRY) return cavalry(p);
  if (kind === KIND_SIEGE) return siege(p);
  throw new Error(`unknown kind ${String(kind)}`);
}

export function buildArrow(): T.BufferGeometry {
  return merge([
    part(BOX, 0x8a6a45, 0, 0, 0, 0.05, 0.05, 1.1),
    part(CONE, 0xd0d6d8, 0, 0, 0.6, 0.07, 0.2, 0.07, Math.PI / 2),
    part(BOX, 0xf3efe2, 0, 0, -0.5, 0.16, 0.02, 0.18),
  ]);
}

export function buildStone(): T.BufferGeometry {
  return merge([part(BALL, 0x8b8f8c, 0, 0, 0, 0.5, 0.45, 0.5)]);
}

/** 돌이 떨어진 자리의 흙먼지 */
export function buildDust(): T.BufferGeometry {
  return merge([
    part(BALL, 0xb39b78, 0, 0.3, 0, 1, 0.55, 1),
    part(BALL, 0xc9b48f, 0.6, 0.25, 0.3, 0.6, 0.4, 0.6),
    part(BALL, 0xa38a68, -0.5, 0.2, -0.4, 0.55, 0.35, 0.55),
  ]);
}

// ── 짐승 (무법자) ───────────────────────────────────────────────────────────
// 네 발 짐승은 몸통 + 머리(팔 자리에 둔다. 물 때 고개를 숙였다 든다).

function quadruped(
  coat: number,
  belly: number,
  size: { w: number; h: number; d: number; leg: number; legW: number },
): T.BufferGeometry[] {
  const out: T.BufferGeometry[] = [];
  const y = size.leg + size.h * 0.45;
  out.push(part(BALL, coat, 0, y, 0, size.w, size.h, size.d));
  out.push(part(BALL, belly, 0, y - size.h * 0.35, 0.05, size.w * 0.8, size.h * 0.45, size.d * 0.8));
  for (const x of [-size.w * 0.55, size.w * 0.55]) {
    for (const z of [-size.d * 0.55, size.d * 0.55]) {
      out.push(part(BOX, coat, x, size.leg / 2, z, size.legW, size.leg + 0.1, size.legW * 1.1));
      out.push(part(BOX, 0x2a2420, x, 0.05, z + 0.03, size.legW * 1.1, 0.1, size.legW * 1.3));
    }
  }
  return out;
}

/** look: 1 멧돼지, 2 곰, 3 호랑이 */
export function buildMassBeast(look: 1 | 2 | 3): MassSoldierMesh {
  const body: T.BufferGeometry[] = [];
  const head: T.BufferGeometry[] = [];
  if (look === 1) {
    const coat = 0x5b4232;
    body.push(...quadruped(coat, 0x6d5442, { w: 0.5, h: 0.5, d: 0.85, leg: 0.35, legW: 0.13 }));
    body.push(part(BOX, 0x2e231c, 0, 0.98, -0.1, 0.1, 0.18, 0.9));
    body.push(part(BOX, coat, 0, 0.72, -0.95, 0.05, 0.35, 0.05, 0.6));
    head.push(part(BALL, coat, 0, 0, 0.25, 0.38, 0.36, 0.45));
    head.push(part(CYLINDER, 0xc58e7a, 0, -0.05, 0.65, 0.16, 0.14, 0.16, Math.PI / 2));
    for (const x of [-0.12, 0.12]) {
      head.push(part(CONE, 0xf3ead6, x, 0.05, 0.6, 0.04, 0.22, 0.04, -0.6));
      head.push(part(CONE, coat, x * 1.6, 0.32, 0.15, 0.08, 0.2, 0.06));
      head.push(part(BOX, 0x1d1714, x * 1.2, 0.12, 0.5, 0.05, 0.06, 0.03));
    }
    return { body: merge(body), arm: merge(head), armPivot: new T.Vector3(0, 0.72, 0.62) };
  }
  if (look === 2) {
    const coat = 0x4a3427;
    body.push(...quadruped(coat, 0x5c4333, { w: 0.85, h: 0.85, d: 1.35, leg: 0.55, legW: 0.28 }));
    body.push(part(BALL, coat, 0, 1.55, -0.25, 0.7, 0.45, 0.6));
    head.push(part(BALL, coat, 0, 0, 0.3, 0.5, 0.48, 0.5));
    head.push(part(BALL, 0x8b6a4c, 0, -0.08, 0.72, 0.24, 0.2, 0.26));
    head.push(part(BALL, 0x1a1412, 0, -0.02, 0.92, 0.08, 0.06, 0.06));
    for (const x of [-0.3, 0.3]) {
      head.push(part(BALL, coat, x, 0.38, 0.2, 0.16, 0.16, 0.1));
      head.push(part(BOX, 0x15110f, x * 0.55, 0.12, 0.66, 0.06, 0.06, 0.03));
    }
    return { body: merge(body), arm: merge(head), armPivot: new T.Vector3(0, 1.25, 1.05) };
  }
  const coat = 0xd9822b, stripe = 0x2a1d17, white = 0xf2ead8;
  body.push(...quadruped(coat, white, { w: 0.55, h: 0.55, d: 1.3, leg: 0.5, legW: 0.15 }));
  for (const z of [-0.8, -0.45, -0.1, 0.25, 0.6]) body.push(part(BOX, stripe, 0, 1.0, z, 0.62, 0.1, 0.09, 0, 0));
  body.push(part(CYLINDER, coat, 0, 1.05, -1.6, 0.06, 0.9, 0.06, -1.0));
  body.push(part(CYLINDER, stripe, 0, 1.42, -1.95, 0.065, 0.2, 0.065, -1.0));
  head.push(part(BALL, coat, 0, 0, 0.25, 0.42, 0.4, 0.42));
  head.push(part(BALL, white, 0, -0.1, 0.55, 0.26, 0.2, 0.2));
  head.push(part(BOX, stripe, 0, 0.22, 0.42, 0.3, 0.05, 0.05));
  for (const x of [-0.24, 0.24]) {
    head.push(part(CONE, coat, x, 0.36, 0.15, 0.12, 0.18, 0.06));
    head.push(part(BOX, 0x3a6b2a, x * 0.6, 0.1, 0.6, 0.07, 0.05, 0.03));
  }
  return { body: merge(body), arm: merge(head), armPivot: new T.Vector3(0, 1.05, 1.05) };
}

// ── 깃발·성벽 ──────────────────────────────────────────────────────────────

/** 부대 깃발 (선두 부대는 금테를 두른 큰 깃발). 깃대 밑동이 원점. */
export function buildBanner(enemy: boolean, lead: boolean): T.BufferGeometry {
  const side = enemy ? 0xc23b3b : 0x2f6fae;
  const s = lead ? 1.25 : 1;
  const parts = [
    part(CYLINDER, WOOD, 0, 1.8 * s, 0, 0.05, 3.6 * s, 0.05),
    part(BOX, side, 0, 3.05 * s, -0.5 * s, 0.04, 0.85 * s, 1.0 * s),
    part(CONE, GOLD, 0, 3.75 * s, 0, 0.1, 0.3, 0.1),
  ];
  if (lead) {
    parts.push(part(BOX, GOLD, 0, 3.5 * s, -0.5 * s, 0.05, 0.08, 1.02 * s));
    parts.push(part(BOX, GOLD, 0, 2.62 * s, -0.5 * s, 0.05, 0.08, 1.02 * s));
  }
  return merge(parts);
}

const STONE = 0xb8b1a2;
const STONE_DARK = 0x857e72;

/** 성벽 한 구간: 앞 여장(총안) + 뒤 걷는 길. 원점은 구간 가운데 성벽 선. */
export function buildWallSegment(segW: number, height: number, walkDepth: number): T.BufferGeometry {
  const parts = [
    part(BOX, STONE, 0, (height + 0.3) / 2, 0.45, segW, height + 0.3, 0.9),
    part(BOX, STONE_DARK, 0, (height - 0.6) / 2, -walkDepth / 2, segW, height - 0.6, walkDepth),
    part(BOX, 0x9a927f, 0, 0.25, 0.95, segW, 0.5, 0.2),
  ];
  for (let x = -segW / 2 + 0.5; x < segW / 2; x += 1.25) {
    parts.push(part(BOX, STONE, x, height + 0.5, 0.45, 0.65, 0.45, 0.9));
  }
  return merge(parts);
}

/** 공성 사다리 (높이 1, 원점 = 밑동, +Y로 선다). 그릴 때 성벽 높이만큼 늘인다. */
export function buildLadder(): T.BufferGeometry {
  const parts: T.BufferGeometry[] = [];
  for (const x of [-0.28, 0.28]) parts.push(part(BOX, 0x7a5432, x, 0.5, 0, 0.08, 1, 0.08));
  for (let y = 0.08; y < 1; y += 0.12) parts.push(part(BOX, 0x9a7048, 0, y, 0, 0.56, 0.03, 0.05));
  return merge(parts);
}

/** 성문: 양쪽 망루 + 문짝 + 문루 지붕 */
export function buildGate(segW: number, height: number): { frame: T.BufferGeometry; door: T.BufferGeometry } {
  const roof = 0x39454c;
  const frame: T.BufferGeometry[] = [];
  for (const x of [-segW / 2 + 1, segW / 2 - 1]) {
    frame.push(part(BOX, STONE, x, (height + 1.6) / 2, -0.6, 2, height + 1.6, 3.2));
    frame.push(part(BOX, STONE_DARK, x, height + 1.75, -0.6, 2.2, 0.3, 3.4));
  }
  frame.push(part(BOX, STONE, 0, height + 0.6, 0, segW, 1.2, 1.4));
  frame.push(part(BOX, 0x8c3a2c, 0, height + 1.75, 0, segW - 1.2, 1.1, 1.2));
  frame.push(part(CONE, roof, 0, height + 3.0, 0, segW * 0.72, 1.4, 2.6));
  const door: T.BufferGeometry[] = [part(BOX, 0x6b4a2e, 0, height / 2, 0.3, segW - 4, height, 0.4)];
  for (const y of [0.6, 1.4, 2.1]) door.push(part(BOX, 0x3b3f44, 0, y, 0.52, segW - 4, 0.12, 0.06));
  return { frame: merge(frame), door: merge(door) };
}

/** 무너진 성벽 잔해 */
export function buildRubble(segW: number): T.BufferGeometry {
  const parts: T.BufferGeometry[] = [];
  for (let k = 0; k < 9; k += 1) {
    const x = -segW / 2 + ((k * 37) % 10) / 10 * segW;
    const z = -2.5 + ((k * 53) % 10) / 10 * 3.5;
    const s = 0.5 + ((k * 29) % 7) / 10;
    parts.push(part(BALL, k % 2 ? STONE : STONE_DARK, x, s * 0.3, z, s, s * 0.6, s));
  }
  return merge(parts);
}

/** 성 안 초가·기와집 (배경) */
export function buildHouse(tiled: boolean): T.BufferGeometry {
  return merge([
    part(BOX, 0xe9dfc8, 0, 1, 0, 4, 2, 3),
    part(BOX, WOOD, 0, 0.15, 0, 4.2, 0.3, 3.2),
    part(CONE, tiled ? 0x3d474e : 0xc8a565, 0, 2.6, 0, 3.6, 1.4, 2.6),
  ]);
}

/** 전장 가장자리 바위 능선 (공성전에서 성벽 양 끝을 막는다) */
export function buildRidge(): T.BufferGeometry {
  return merge([
    part(BALL, 0x7d7a70, 0, 2, 0, 5, 4, 5),
    part(BALL, 0x6b685f, 2.5, 1.5, 2, 3.5, 3, 3.5),
    part(BALL, 0x8d897e, -2, 1.2, -2.5, 3, 2.4, 3),
  ]);
}
