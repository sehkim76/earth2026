// 대규모 전투용 저폴리 툰 병사. 전장 병사(field-models)와 같은 생김새를 면 수를 줄여 만들고,
// 부위마다 메시 하나로 합친다 (색은 정점 색). 몸통과 팔(투석기는 던지는 팔) 두 부위만 따로 움직인다.
//
// 병종 구분 (멀리서도 읽히도록 실루엣을 다르게):
// - 보병(창병): 전립 + 상모 술, 비늘 갑옷, 둥근 방패, 세운 긴 창
// - 궁병: 챙 넓은 패랭이, 가벼운 옷, 등의 화살통, 큰 활
// - 기병: 말(진영색 안장 천) + 투구 깃, 깃발 단 기창
// - 투석기: 바퀴 달린 틀과 던지는 팔(평형추·돌 바구니) + 사수 한 명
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
  const cloth = enemy
    ? ([0xa8423f, 0xc27a52, 0x8f3437, 0x9a5a3a] as const)[kind]
    : ([0x467791, 0x5c8f6a, 0x3f5f86, 0x6f7f8c] as const)[kind];
  return { side, sideDark, cloth };
}

const SKIN = 0xeab587;
const DARK = 0x182d39;
const GOLD = 0xf5c979;
const WOOD = 0x8a6440;
const STEEL = 0xd8e2e4;

/** 사람 몸통 (다리·옷·얼굴). y는 발 높이, x·z는 위치 이동, s는 크기 배율. */
function person(out: T.BufferGeometry[], cloth: number, y: number, ox = 0, oz = 0, legs = true, s = 1): void {
  const at = (geo: T.BufferGeometry, hex: number, x: number, py: number, z: number, w: number, h: number, d: number): void => {
    out.push(part(geo, hex, ox + x * s, y + py * s, oz + z * s, w * s, h * s, d * s));
  };
  if (legs) {
    for (const x of [-0.17, 0.17]) {
      at(BOX, DARK, x, 0.18, 0.04, 0.22, 0.32, 0.3);
      at(BALL, 0x282527, x, 0.06, 0.1, 0.15, 0.08, 0.19);
    }
  }
  at(CONE, cloth, 0, 0.55, 0, 0.55, 0.77, 0.42);
  at(BALL, cloth, 0, 0.86, 0, 0.42, 0.42, 0.32);
  at(CYLINDER, 0x583d33, 0, 0.66, 0, 0.41, 0.12, 0.32);
  at(HEAD, SKIN, 0, 1.43, 0, 0.43, 0.43, 0.38);
  for (const x of [-0.145, 0.145]) at(BOX, 0x231f28, x, 1.45, 0.35, 0.07, 0.1, 0.04);
  at(BALL, DARK, 0, 1.72, -0.025, 0.43, 0.22, 0.37);
}

/** 소매와 손 (팔 회전축 기준) */
function sleeve(out: T.BufferGeometry[], cloth: number): void {
  out.push(part(BALL, cloth, -0.02, -0.12, 0.1, 0.15, 0.2, 0.17));
  out.push(part(BALL, SKIN, -0.04, -0.22, 0.23, 0.11, 0.12, 0.12));
}

function infantry(p: Palette): MassSoldierMesh {
  const body: T.BufferGeometry[] = [], arm: T.BufferGeometry[] = [];
  person(body, p.cloth, 0);
  // 비늘 갑옷 (가슴·어깨), 전립 + 붉은 상모 술
  body.push(part(BOX, 0x5f6b72, 0, 0.92, 0.05, 0.62, 0.36, 0.42));
  for (const y of [0.84, 0.96]) body.push(part(BOX, GOLD, 0, y, 0.27, 0.5, 0.035, 0.03));
  for (const x of [-0.4, 0.4]) body.push(part(BALL, 0x5f6b72, x, 1.02, 0, 0.2, 0.15, 0.2));
  body.push(part(CYLINDER, DARK, 0, 1.76, 0, 0.58, 0.06, 0.52));
  body.push(part(CONE, DARK, 0, 1.92, 0, 0.32, 0.34, 0.3));
  body.push(part(BALL, 0xd33b2c, 0, 2.12, 0, 0.12, 0.14, 0.12));
  // 둥근 방패 (진영색, 금테·징)
  body.push(part(DISC, p.side, 0.47, 0.88, 0.2, 0.36, 0.07, 0.36, Math.PI / 2, 0.25));
  body.push(part(DISC, GOLD, 0.5, 0.88, 0.25, 0.12, 0.05, 0.12, Math.PI / 2, 0.25));
  // 오른팔 + 세운 긴 창
  sleeve(arm, p.cloth);
  arm.push(part(CYLINDER, WOOD, -0.06, 0.55, 0.24, 0.035, 2.3, 0.035));
  arm.push(part(CONE, STEEL, -0.06, 1.82, 0.24, 0.07, 0.3, 0.05));
  arm.push(part(BALL, 0xd33b2c, -0.06, 1.62, 0.24, 0.07, 0.08, 0.07));
  return { body: merge(body), arm: merge(arm), armPivot: new T.Vector3(-0.43, 0.99, 0.03) };
}

function archer(p: Palette): MassSoldierMesh {
  const body: T.BufferGeometry[] = [], arm: T.BufferGeometry[] = [];
  person(body, p.cloth, 0);
  // 진영색 허리띠·두건 끈, 챙 넓은 패랭이
  body.push(part(CYLINDER, p.side, 0, 0.66, 0, 0.43, 0.1, 0.34));
  body.push(part(CYLINDER, 0xd9b76f, 0, 1.74, 0, 0.66, 0.05, 0.6));
  body.push(part(CONE, 0xd9b76f, 0, 1.88, 0, 0.36, 0.26, 0.34));
  body.push(part(CYLINDER, p.side, 0, 1.79, 0, 0.37, 0.05, 0.35));
  // 등의 화살통과 화살 깃
  body.push(part(BOX, 0x6e4a2c, 0.12, 0.98, -0.32, 0.18, 0.6, 0.16, 0.3));
  for (const dx of [-0.05, 0.05]) body.push(part(BOX, 0xf3efe2, 0.2 + dx, 1.33, -0.36, 0.05, 0.16, 0.05, 0.3));
  body.push(part(BALL, SKIN, 0.42, 0.75, 0.14, 0.13, 0.15, 0.13));
  // 왼팔에 큰 활
  sleeve(arm, p.cloth);
  for (const dir of [-1, 1]) arm.push(part(BOX, 0xb07a3c, -0.07, dir * 0.3, 0.26, 0.07, 0.68, 0.08, dir * 0.42));
  for (const dir of [-1, 1]) arm.push(part(BOX, 0x4a2f1d, -0.07, dir * 0.62, 0.4, 0.08, 0.12, 0.08));
  arm.push(part(BOX, 0xe6daad, -0.07, 0, 0.12, 0.016, 1.3, 0.016));
  return { body: merge(body), arm: merge(arm), armPivot: new T.Vector3(-0.43, 0.99, 0.03) };
}

function cavalry(p: Palette, enemy: boolean): MassSoldierMesh {
  const body: T.BufferGeometry[] = [], arm: T.BufferGeometry[] = [];
  const coat = enemy ? 0x4a3a32 : 0xc9a27a, mane = 0x2b2422, rider = 0.78;
  // 말
  body.push(part(BALL, coat, 0, 0.95, -0.05, 0.5, 0.42, 0.95));
  for (const x of [-0.24, 0.24]) for (const z of [-0.55, 0.45]) {
    body.push(part(BOX, coat, x, 0.42, z, 0.15, 0.8, 0.17));
    body.push(part(BOX, mane, x, 0.05, z, 0.17, 0.1, 0.19));
  }
  body.push(part(BOX, coat, 0, 1.38, 0.78, 0.24, 0.62, 0.3, -0.55));
  body.push(part(BOX, coat, 0, 1.6, 1.08, 0.22, 0.24, 0.5));
  body.push(part(BOX, mane, 0, 1.55, 0.62, 0.08, 0.6, 0.18, -0.55));
  body.push(part(BOX, mane, 0, 0.95, -1.0, 0.1, 0.55, 0.12, 0.5));
  // 진영색 안장 천 (금테)
  body.push(part(BOX, p.side, 0, 1.2, -0.05, 0.6, 0.34, 0.72));
  body.push(part(BOX, GOLD, 0, 1.03, -0.05, 0.62, 0.05, 0.74));
  // 기수: 갑옷 + 투구와 붉은 깃
  person(body, p.cloth, rider, 0, 0, false);
  body.push(part(BOX, 0x5f6b72, 0, 0.92 + rider, 0.05, 0.6, 0.34, 0.4));
  body.push(part(CONE, 0x8a949a, 0, 1.86 + rider, 0, 0.44, 0.42, 0.4));
  body.push(part(CYLINDER, 0x8a949a, 0, 1.72 + rider, 0, 0.47, 0.08, 0.43));
  body.push(part(CONE, 0xd33b2c, 0, 2.2 + rider, -0.05, 0.1, 0.42, 0.1));
  body.push(part(BALL, SKIN, 0.42, 0.75 + rider, 0.14, 0.13, 0.15, 0.13));
  // 기창 + 진영색 깃발
  sleeve(arm, p.cloth);
  arm.push(part(CYLINDER, WOOD, -0.07, 0.35, 0.25, 0.04, 2.3, 0.04));
  arm.push(part(CONE, STEEL, -0.07, 1.6, 0.25, 0.08, 0.34, 0.08));
  arm.push(part(BOX, p.side, -0.07, 1.22, 0.05, 0.02, 0.26, 0.38));
  return { body: merge(body), arm: merge(arm), armPivot: new T.Vector3(-0.43, 0.99 + rider, 0.03) };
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
  person(body, p.cloth, 0, 1.15, 0.95, true, crew);
  body.push(part(CYLINDER, p.side, 1.15, 1.76 * crew, 0.95, 0.5 * crew, 0.06 * crew, 0.46 * crew));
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
  if (kind === KIND_CAVALRY) return cavalry(p, enemy);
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
export function buildWallSegment(segW: number, height: number): T.BufferGeometry {
  const parts = [
    part(BOX, STONE, 0, (height + 0.3) / 2, 0.45, segW, height + 0.3, 0.9),
    part(BOX, STONE_DARK, 0, (height - 0.6) / 2, -2.05, segW, height - 0.6, 2.3),
    part(BOX, 0x9a927f, 0, 0.25, 0.95, segW, 0.5, 0.2),
  ];
  for (let x = -segW / 2 + 0.5; x < segW / 2; x += 1.25) {
    parts.push(part(BOX, STONE, x, height + 0.5, 0.45, 0.65, 0.45, 0.9));
  }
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
