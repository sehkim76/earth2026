// 대규모 부대 전투 — 결정적 시뮬레이션 (서버 판정과 화면이 같은 코드를 돌린다).
//
// - 고정 간격(DT) 계산. 같은 명세·seed·명령 기록이면 어느 기기에서 돌려도 결과가 같다.
//   그래서 삼각함수·hypot 같은 엔진마다 다를 수 있는 Math 함수 대신 사칙연산으로 만든 함수만 쓴다.
// - 부대(squad)가 목표를 정하고, 병사는 대열 자리 → 가까운 적 → 근접·사격 순으로 움직인다.
// - 진형 4종(방진·학익진·어린진·장사진)이 배치와 능력치를 바꾼다.
// - 공성전은 성벽(구간마다 내구도)과 성문이 있는 전장에서 싸운다. 투석기는 성벽을, 보병은 성문을 부순다.
// - 해상전은 배 위에서 싸운다 (배 규칙은 ships.ts).
// - 명령: 이동·돌격·대기·후퇴·부대 공격·퇴각(전투 포기). 명령이 없는 부대는 알아서 싸운다.
// 상성: 보병 > 궁병 > 기병 > 투석기·대포 > 보병 (우위면 피해 +30%).
// 순수 TypeScript (three.js·React·경로 별칭 import 없음 — node로 바로 돌릴 수 있다).

import {
  applyShipOrder, bears, calmSea, cannonTarget, countCrews, createShips, deckCols, deckGap, deckLayout, hitHull, hullAim, keepOnDeck, rainReach, rainReload, sameFight, SEA_BOW, seaSpread, shipFates,
  toWorld, updateShips,
  type MassShip, type MassShipEvent, type MassShipFate, type MassShipSpec,
} from "./ships";
import type { SeaWeather } from "../sea-weather";

export const DT = 0.1;
export const TICKS_PER_SECOND = 10;

export const KIND_INFANTRY = 0;
export const KIND_ARCHER = 1;
export const KIND_CAVALRY = 2;
export const KIND_SIEGE = 3;
export const KIND_CANNON = 4;
export type MassKind = 0 | 1 | 2 | 3 | 4;
/** 여럿이 다루는 무기 (투석기·대포). 멀리서 쏘고, 이것만 남으면 물러난다. */
export const isGun = (kind: number): kind is typeof KIND_SIEGE | typeof KIND_CANNON => kind >= KIND_SIEGE;

/** 겉모습: 0 병사, 1 멧돼지, 2 곰, 3 호랑이 */
export type MassLook = 0 | 1 | 2 | 3;

export const STATE_MARCH = 0;
export const STATE_FIGHT = 1;
export const STATE_DYING = 2;
export const STATE_GONE = 3;

/** 쓰러진 뒤 사라지기까지 (s) */
export const DEATH_SECONDS = 3.5;

// ── 결정적 수학 ───────────────────────────────────────────────────────────

const PI = 3.141592653589793;
const TAU = 6.283185307179586;
const HALF_PI = 1.5707963267948966;

/** [-π, π) 로 감기 */
export function wrapAngle(a: number): number {
  return a - TAU * Math.floor(a / TAU + 0.5);
}

export function dsin(x: number): number {
  let r = wrapAngle(x);
  if (r > HALF_PI) r = PI - r;
  else if (r < -HALF_PI) r = -PI - r;
  const r2 = r * r;
  return r * (1 + r2 * (-1 / 6 + r2 * (1 / 120 + r2 * (-1 / 5040 + r2 * (1 / 362880 - r2 / 39916800)))));
}

export function dcos(x: number): number {
  return dsin(x + HALF_PI);
}

/** atan2 근사 (오차 약 1e-5 rad) */
export function datan2(y: number, x: number): number {
  const ax = Math.abs(x), ay = Math.abs(y);
  if (ax === 0 && ay === 0) return 0;
  const a = ax > ay ? ay / ax : ax / ay;
  const s = a * a;
  let r = ((-0.0464964749 * s + 0.15931422) * s - 0.327622764) * s * a + a;
  if (ay > ax) r = HALF_PI - r;
  if (x < 0) r = PI - r;
  return y < 0 ? -r : r;
}

function dlen(x: number, z: number): number {
  return Math.sqrt(x * x + z * z);
}

/** mulberry32 */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── 병종·진형 ─────────────────────────────────────────────────────────────

interface KindStats {
  hp: number;
  dmg: number;
  /** 근접 공격 간격 (s) */
  cooldown: number;
  speed: number;
  reach: number;
  radius: number;
}

export const STATS: Readonly<Record<MassKind, KindStats>> = {
  [KIND_INFANTRY]: { hp: 100, dmg: 13, cooldown: 1.0, speed: 2.4, reach: 1.25, radius: 0.5 },
  [KIND_ARCHER]: { hp: 70, dmg: 6, cooldown: 1.2, speed: 2.2, reach: 1.2, radius: 0.45 },
  [KIND_CAVALRY]: { hp: 150, dmg: 16, cooldown: 1.1, speed: 5.2, reach: 1.7, radius: 0.85 },
  // 투석기 (수레 + 사수). 근접은 거의 못 하고 멀리서 돌을 던진다.
  [KIND_SIEGE]: { hp: 320, dmg: 3, cooldown: 1.5, speed: 1.3, reach: 1.8, radius: 1.4 },
  // 대포 (바퀴 달린 포가 + 포수)
  [KIND_CANNON]: { hp: 260, dmg: 3, cooldown: 1.5, speed: 1.5, reach: 1.8, radius: 1.2 },
};
/** 대열 자리가 이보다 가까우면 되돌아가도 앞을 본다 (m) */
const KEEP_FACING_M = 8;
/** 걷는 병사가 몸을 돌리는 빠르기 (rad/s) */
const TURN_RATE = 6;
/** 투석기 수레가 도는 빠르기 (rad/s) */
const SIEGE_TURN_RATE = 0.9;
/**
 * 투석기와 대포: 사거리(min~range)·장전 시간·피해·폭발 반경·포탄 속도·성벽 피해·쏘기까지 걸리는 시간.
 * 대포는 곧고 빠르게 날아가 좁은 곳을 세게 때리고, 투석기는 더 멀리 넓게 때린다.
 */
export const GUN = {
  [KIND_SIEGE]: { min: 10, range: 58, cooldown: 6, dmg: 34, splash: 2.8, speed: 22, wall: 70, release: 0.26 },
  [KIND_CANNON]: { min: 6, range: 48, cooldown: 5, dmg: 58, splash: 1.8, speed: 75, wall: 60, release: 0.08 },
} as const;
/** 군선의 방패판 뒤 대포가 맞는 화살 피해 비율 */
const DECK_GUN_COVER = 0.3;
/** 궁병 사거리·사격 간격·화살 피해·화살 속도 */
export const BOW_RANGE = 30;
const BOW_COOLDOWN = 2.4;
const ARROW_DMG = 12;
const ARROW_SPEED = 32;
/** 기병 첫 돌격 피해 배수 */
const CHARGE_MULT = 2.2;
/** 근처 적을 쫓아가는 거리 (자동·대기·이동 중) */
const ENGAGE_AUTO = 9;
const ENGAGE_HOLD = 5;
const ENGAGE_MOVE = 2;
const CELL = 2;
const FIELD_HALF = 160;
/** 병사를 찾는 격자의 절반 너비 (바다의 배는 들판보다 멀리 나간다) */
const GRID_HALF = 240;
/** 공성 안전 상한(초): 시간 제한은 없지만 서버 재계산이 끝없이 돌지 않게 */
export const SIEGE_SAFETY_SECONDS = 45 * 60;
/** 시간 제한(초) */
export const battleSeconds = (spec: MassBattleSpec): number => (spec.walls ? SIEGE_SAFETY_SECONDS : spec.ships?.length ? 300 : 180);
/** 늦게 도착한 부대가 들어오는 곳: 제자리보다 이만큼 뒤 */
const REINFORCE_BACK = 30;
const GRID_W = Math.ceil((GRID_HALF * 2) / CELL);
const SPACING = 1.25;

/** 활을 당기고 놓기까지 (s). 그동안 화살은 손에 있다. */
export const ARROW_RELEASE = 0.12;

export type FormationKey = "bang" | "hakik" | "eorin" | "jangsa";
export const FORMATION_KEYS: readonly FormationKey[] = ["bang", "hakik", "eorin", "jangsa"];

interface FormationMods {
  /** 받는 피해 배수 */
  taken: number;
  /** 궁병·투석기 피해 배수 */
  ranged: number;
  /** 궁병 사거리 배수 */
  bow: number;
  speed: number;
  /** 첫 돌격 피해 배수 (기병, 어린진은 보병도) */
  charge: number;
}

export const FORMATIONS: Readonly<Record<FormationKey, { name: string; summary: string; mods: FormationMods }>> = {
  bang: {
    name: "방진",
    summary: "보병이 앞, 궁병이 뒤, 기병이 양옆. 받는 피해 -15%",
    mods: { taken: 0.85, ranged: 1, bow: 1, speed: 1, charge: 1 },
  },
  hakik: {
    name: "학익진",
    summary: "학이 날개를 펴듯 넓게 감싼다. 궁병 사거리 +20%, 원거리 피해 +15%",
    mods: { taken: 1, ranged: 1.15, bow: 1.2, speed: 1, charge: 1 },
  },
  eorin: {
    name: "어린진",
    summary: "기병을 앞세운 쐐기로 한곳을 뚫는다. 이동 +15%, 돌격 피해 +35%",
    mods: { taken: 1, ranged: 1, bow: 1, speed: 1.15, charge: 1.35 },
  },
  jangsa: {
    name: "장사진",
    summary: "길게 한 줄로 펼쳐 화살을 모은다. 원거리 피해 +25%, 받는 피해 +10%",
    mods: { taken: 1.1, ranged: 1.25, bow: 1.1, speed: 1, charge: 1 },
  },
};

export function counterMult(atk: MassKind, def: MassKind): number {
  const wins = (atk === KIND_INFANTRY && def === KIND_ARCHER) ||
    (atk === KIND_ARCHER && def === KIND_CAVALRY) ||
    (atk === KIND_CAVALRY && isGun(def)) ||
    (isGun(atk) && def === KIND_INFANTRY);
  return wins ? 1.3 : 1;
}

// ── 명세 (서버가 만들어 화면에 보낸다) ────────────────────────────────────

export interface MassSquadSpec {
  kind: MassKind;
  look: MassLook;
  /** 병사 수 (투석기는 대 수) */
  n: number;
  /** 체력·공격력 배수 (건물·연구·지휘관 레벨) */
  hp: number;
  atk: number;
  name: string;
  /** 지휘관 깃발을 든 부대 */
  lead?: boolean;
  /** 같은 지휘관의 부대끼리 같은 번호 (장수 표시용, 전투 계산에는 쓰지 않는다) */
  cmd?: number;
  /** 지휘관(장수)이 이 부대와 함께 다닌다 (지휘관마다 첫 부대에만) */
  general?: MassGeneral;
  /** 전장에 도착하는 시각(전투 시작 후 초). 0·없음 = 처음부터 전장에 있다 (늦게 오는 원군) */
  arrive?: number;
}

/** 부대를 이끄는 장수 (화면 표시용) */
export interface MassGeneral {
  name: string;
  /** 영주면 영주 모델 id (lord-roster) */
  lordId?: string;
}

export interface MassArmySpec {
  squads: MassSquadSpec[];
  formation: FormationKey;
}

export interface MassWallSpec {
  segmentHp: number;
  gateHp: number;
  level: number;
  /** 성벽에 세운 치의 수 (없으면 0) */
  chi?: number;
}

export interface MassBattleSpec {
  seed: number;
  armies: [MassArmySpec, MassArmySpec];
  walls: MassWallSpec | null;
  /** 해상전의 배 (지휘관마다 한 척) */
  ships?: MassShipSpec[];
  /** 해상전: 전투를 시작할 때 그 바다의 조류와 날씨 */
  weather?: SeaWeather;
}

// ── 명령 ─────────────────────────────────────────────────────────────────

export const ORDER_MOVE = 0;
export const ORDER_CHARGE = 1;
export const ORDER_HOLD = 2;
export const ORDER_RETREAT = 3;
export const ORDER_ATTACK = 4;
/** 해상전: 키(x: -1 우현 ~ 1 좌현)와 돛(z: 0~1)을 직접 잡기 / 다시 선장에게 맡기기 */
export const ORDER_HELM = 5;
export const ORDER_AUTO = 6;
export const ORDER_FORFEIT = 9;

/** t: 적용할 계산 차례, s: 아군 부대 번호(-1 = 전군), c: 명령, x·z: 이동 지점 또는 x = 공격할 적 부대 번호. 해상전에서는 부대 대신 배 번호. */
export interface MassOrder {
  t: number;
  s: number;
  c: number;
  x?: number;
  z?: number;
}

export const MAX_ORDERS = 600;

const MODE_AUTO = 0;
const MODE_MOVE = 1;
const MODE_HOLD = 2;
const MODE_RETREAT = 3;
export type SquadMode = 0 | 1 | 2 | 3;
export const SQUAD_MODE_AUTO = MODE_AUTO;
export const SQUAD_MODE_MOVE = MODE_MOVE;
export const SQUAD_MODE_HOLD = MODE_HOLD;
export const SQUAD_MODE_RETREAT = MODE_RETREAT;

// ── 상태 ─────────────────────────────────────────────────────────────────

export interface MassSquad {
  side: 0 | 1;
  kind: MassKind;
  look: MassLook;
  name: string;
  lead: boolean;
  /** 지휘관 번호 (-1 = 없음) */
  cmd: number;
  general: MassGeneral | null;
  /** 대열 중심과 진행 방향 */
  cx: number;
  cz: number;
  /** 병사들의 실제 무게중심 (16차례마다 갱신) */
  ax: number;
  az: number;
  yaw: number;
  cosY: number;
  sinY: number;
  homeX: number;
  homeZ: number;
  homeYaw: number;
  initial: number;
  alive: number;
  /** 노리는 적 부대 */
  target: number;
  mode: SquadMode;
  /** 명령으로 정한 적 부대 (-1 = 알아서) */
  forced: number;
  goalX: number;
  goalZ: number;
  hpMul: number;
  atkMul: number;
  members: number[];
  /** 대열을 마지막으로 다시 짠 때의 병사 수 */
  packed: number;
  /** 고정 줄 수 (0 = 진형대로) */
  rows: number;
  formation: FormationKey;
  /** 해상전: 탄 배 번호와 배 중심에서 맞서는 뱃전 쪽으로 잰 대열 자리 (뭍에서는 -1) */
  ship: number;
  berth: number;
  /** 전장에 들어오는 차례 (이 차례 전에는 병사가 전장에 없다, 0 = 처음부터) */
  arriveTick: number;
}

export interface MassArrow {
  active: boolean;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  t: number;
  duration: number;
  target: number;
  side: 0 | 1;
  dmg: number;
}

/** 투석기 돌과 대포알. 떨어진 자리 반경 안의 적이 모두 피해를 입고, 성벽에 떨어지면 성벽이 깎인다. */
export interface MassStone {
  active: boolean;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  t: number;
  duration: number;
  side: 0 | 1;
  dmg: number;
  kind: typeof KIND_SIEGE | typeof KIND_CANNON;
  /** 해상전: 겨눈 배 번호 (뭍에서는 -1) */
  ship: number;
}

/** 돌이 떨어진 자리 (연출용, 최근 것부터 덮어쓴다) */
export interface MassImpact {
  x: number;
  z: number;
  at: number;
  wall: boolean;
}

/** 성벽: z 선을 따라 구간별 내구도. 가운데 구간이 성문. */
export interface MassWall {
  z: number;
  half: number;
  segW: number;
  hp: Float32Array;
  maxHp: Float32Array;
  gate: number;
  height: number;
  breached: boolean;
  /** 치가 붙은 구간 번호 */
  chi: number[];
}

export const WALL_Z = -26;
// 성 화면의 성곽 폭(72m)과 같게: 8m × 9구간
const WALL_SEGMENTS = 9;
const WALL_SEG_W = 8;
const WALL_FACE = 0.9;
export const WALL_HEIGHT = 2.6;
/** 성벽 뒤 걷는 길 끝 (성벽 선에서 안쪽으로). 앞줄 보병 한 줄 + 궁병 두 줄이 선다. */
export const WALL_WALK = 4.6;
/** 사다리: 성벽에 붙은 공격 보병과 성벽 위 수비병이 성벽 너머로 닿는 거리(더하는 값)와 높이에 따른 피해 배율 */
const LADDER_REACH = 2.6;
const LADDER_SPAN_X = 2;
const LADDER_DMG_UP = 0.7;
const LADDER_DMG_DOWN = 1.3;
/**
 * 치: 정문에서 두 구간 옆 앞 성벽에 붙는다 (첫 번째 오른쪽, 두 번째 왼쪽).
 * 계산에서는 길을 막지 않는다. 막으면 공격군이 사다리 싸움을 피해 오히려 수비가 불리해진다.
 */
export const CHI_X: readonly number[] = [16, -16];
export const CHI_HALF_W = 2.5;
/** 성벽 바깥 면에서 앞으로 나온 길이 */
export const CHI_DEPTH = 4;
/** 치의 궁수: 사격 간격(차례)·한 번에 쏘는 화살(처음 공격군 수에 대한 비율)·사거리. 성벽에 이만큼 가까이 붙은 적을 먼저 쏜다. */
const CHI_PERIOD = 24;
const CHI_SHARE = 0.05;
const CHI_RANGE = BOW_RANGE * 1.25;
const CHI_FLANK = 6;
/** 걷는 길 높이 */
export const WALL_WALK_Y = 2.0;

export interface MassBattle {
  count: number;
  tick: number;
  time: number;
  maxTicks: number;
  winner: 0 | 1 | "draw" | null;
  formation: [FormationKey, FormationKey];
  squads: MassSquad[];
  arrows: MassArrow[];
  stones: MassStone[];
  impacts: MassImpact[];
  wall: MassWall | null;
  /** 해상전의 배 (뭍의 전투는 null) */
  ships: MassShip[] | null;
  shipEvents: MassShipEvent[];
  /** 해상전의 조류와 날씨 */
  weather: SeaWeather;
  /** 병사가 선 배 번호 (해상전만) */
  deck: Int8Array;
  x: Float32Array;
  z: Float32Array;
  yaw: Float32Array;
  hp: Float32Array;
  cooldown: Float32Array;
  /** 마지막 공격 뒤 경과 (연출용) */
  swing: Float32Array;
  deathT: Float32Array;
  /** 걸음 위상 (연출용) */
  phase: Float32Array;
  slotX: Float32Array;
  slotZ: Float32Array;
  kind: Uint8Array;
  look: Uint8Array;
  side: Uint8Array;
  state: Uint8Array;
  charged: Uint8Array;
  squad: Uint16Array;
  target: Int32Array;
  aliveBySide: [number, number];
  /** 투석기를 뺀 병사 수. 투석기만 남으면 버티지 못하고 물러난다. */
  fighters: [number, number];
  /** 아직 전장에 오지 않은 원군 병사 수 (오는 중이면 아직 지지 않는다) */
  pending: [number, number];
  hpTotal: [number, number];
  kills: [number, number];
  /** 진영별로 무너뜨린 적 부대 수 */
  routed: [number, number];
  rng: () => number;
  /** 공간 격자 (칸별 첫 병사 → 다음 병사) */
  cellHead: Int32Array;
  cellNext: Int32Array;
}

export interface MassOutcome {
  winner: 0 | 1 | "draw";
  ticks: number;
  /** 부대별 남은 병사 (명세 순서, 진영별) */
  survivors: [number[], number[]];
  kills: [number, number];
  routed: [number, number];
  wallBroken: boolean;
  /** 해상전: 배마다 어떻게 됐나 (명세 순서) */
  ships?: MassShipFate[];
}

// ── 배치 ─────────────────────────────────────────────────────────────────

interface Placement {
  lx: number;
  lf: number;
  cols: number;
  /** 성벽 위처럼 줄 수를 고정한 대열 (병사가 줄어도 이 줄 수로 다시 선다) */
  rows?: number;
}

function squadCols(spec: MassSquadSpec, formation: FormationKey): number {
  if (isGun(spec.kind)) return Math.min(spec.n, 8);
  if (formation === "jangsa") return Math.min(28, Math.max(4, Math.ceil(spec.n / 3)));
  return Math.min(22, Math.max(4, Math.ceil(Math.sqrt(spec.n * 2.2))));
}

function gapOf(kind: MassKind, look: MassLook): number {
  if (look !== 0) return SPACING * (look === 1 ? 1.1 : 1.45);
  return SPACING * (kind === KIND_CAVALRY ? 1.5 : isGun(kind) ? 4.2 : 1);
}

function squadSize(spec: MassSquadSpec, cols: number): { w: number; d: number } {
  const gap = gapOf(spec.kind, spec.look);
  const rows = Math.ceil(spec.n / cols);
  return { w: cols * gap, d: rows * gap * 1.1 };
}

/** 한 줄로 나란히 (가운데 정렬) */
function placeRow(out: Map<number, Placement>, ids: number[], specs: MassSquadSpec[], formation: FormationKey, lf: number, gap = 3): void {
  const sizes = ids.map((i) => squadSize(specs[i]!, squadCols(specs[i]!, formation)).w);
  const total = sizes.reduce((s, w) => s + w, 0) + gap * Math.max(0, ids.length - 1);
  let x = -total / 2;
  ids.forEach((id, k) => {
    out.set(id, { lx: x + sizes[k]! / 2, lf, cols: squadCols(specs[id]!, formation) });
    x += sizes[k]! + gap;
  });
}

/** 가운데부터 좌우로 번갈아 벌려 놓는다. forward(k)는 가운데에서 k번째 떨어진 부대의 앞뒤 위치. */
function placeSpread(
  out: Map<number, Placement>,
  ids: number[],
  specs: MassSquadSpec[],
  formation: FormationKey,
  forward: (k: number) => number,
): void {
  let right = 0, left = 0;
  ids.forEach((id, k) => {
    const cols = squadCols(specs[id]!, formation);
    const w = squadSize(specs[id]!, cols).w;
    if (k === 0) {
      out.set(id, { lx: 0, lf: forward(0), cols });
      right = w / 2;
      left = w / 2;
      return;
    }
    const rank = Math.ceil(k / 2);
    if (k % 2 === 1) {
      out.set(id, { lx: right + 3 + w / 2, lf: forward(rank), cols });
      right += 3 + w;
    } else {
      out.set(id, { lx: -(left + 3 + w / 2), lf: forward(rank), cols });
      left += 3 + w;
    }
  });
}

function layout(specs: MassSquadSpec[], formation: FormationKey): Map<number, Placement> {
  const out = new Map<number, Placement>();
  const ids = specs.map((_, i) => i);
  const of = (k: MassKind): number[] => ids.filter((i) => specs[i]!.kind === k);
  const inf = of(KIND_INFANTRY), arc = of(KIND_ARCHER), cav = of(KIND_CAVALRY), sie = ids.filter((i) => isGun(specs[i]!.kind));
  const depth = (list: number[]): number =>
    list.reduce((m, i) => Math.max(m, squadSize(specs[i]!, squadCols(specs[i]!, formation)).d), 0);
  if (formation === "bang") {
    // 앞줄: 보병 가운데, 기병은 양 끝 / 둘째 줄: 궁병 / 맨 뒤: 투석기
    const front = [...inf];
    cav.forEach((c, k) => (k % 2 === 0 ? front.push(c) : front.unshift(c)));
    placeRow(out, front, specs, formation, 0);
    placeRow(out, arc, specs, formation, -(depth(front) + 4));
    placeRow(out, sie, specs, formation, -(depth(front) + depth(arc) + 12));
  } else if (formation === "hakik") {
    // 가운데 보병은 물러서고, 궁병·기병이 날개 끝으로 갈수록 앞으로 나온다
    const wing = [...inf, ...arc, ...cav];
    placeSpread(out, wing, specs, formation, (k) => (k === 0 ? -4 : -4 + k * 4.5));
    placeRow(out, sie, specs, formation, -(depth(wing) + 14));
  } else if (formation === "eorin") {
    // 쐐기: 기병이 꼭짓점, 보병이 V자로 뒤를 받치고, 궁병은 그 뒤
    const wedge = [...cav, ...inf];
    placeSpread(out, wedge, specs, formation, (k) => 8 - k * 5);
    const back = -(Math.ceil(wedge.length / 2) * 5 + depth(wedge));
    placeRow(out, arc, specs, formation, back);
    placeRow(out, sie, specs, formation, back - depth(arc) - 10);
  } else {
    // 장사진: 얕고 넓은 한 줄. 기병이 양 끝.
    const line: number[] = [];
    const mid = [...inf];
    arc.forEach((a, k) => mid.splice(Math.min(mid.length, k * 2 + 1), 0, a));
    line.push(...mid);
    cav.forEach((c, k) => (k % 2 === 0 ? line.push(c) : line.unshift(c)));
    placeRow(out, line, specs, formation, 0, 2);
    placeRow(out, sie, specs, formation, -(depth(line) + 12));
  }
  return out;
}

/** 성을 지키는 쪽 배치: 궁병은 성벽 위, 근접 부대는 성문 뒤, 투석기는 안쪽 */
function wallLayout(specs: MassSquadSpec[]): Map<number, Placement> {
  const out = new Map<number, Placement>();
  const ids = specs.map((_, i) => i);
  const inf = ids.filter((i) => specs[i]!.kind === KIND_INFANTRY);
  const arc = ids.filter((i) => specs[i]!.kind === KIND_ARCHER);
  const cav = ids.filter((i) => specs[i]!.kind === KIND_CAVALRY);
  const sie = ids.filter((i) => isGun(specs[i]!.kind));
  const span = WALL_SEGMENTS * WALL_SEG_W - 6;
  // 성벽 위 맨 앞(여장): 보병 한 줄로 사다리를 막는다. 한 줄에 다 서지 못한 보병 부대는 성 안 예비대.
  const front: number[] = [];
  const reserve: number[] = [];
  let used = 0;
  for (const i of inf) {
    const w = specs[i]!.n * gapOf(specs[i]!.kind, specs[i]!.look);
    if (used + w <= span || front.length === 0) {
      front.push(i);
      used += w + 2;
    } else reserve.push(i);
  }
  const line = (list: number[], lf0: number, rows: number): number => {
    if (!list.length) return lf0;
    const widths = list.map((i) => {
      const q = specs[i]!;
      const gap = gapOf(q.kind, q.look);
      const cols = Math.max(4, Math.min(Math.ceil(q.n / rows), Math.floor(span / gap)));
      return { i, cols, w: cols * gap, depth: gap * 1.1 * Math.ceil(q.n / cols) };
    });
    const total = widths.reduce((s, w) => s + w.w, 0) + 2 * Math.max(0, widths.length - 1);
    const left = -Math.min(total, span) / 2;
    let x = left, lf = lf0, depth = 0;
    for (const w of widths) {
      if (x + w.w > span / 2 + 0.01 && x > left) {
        lf -= depth;
        depth = 0;
        x = left;
      }
      out.set(w.i, { lx: x + w.w / 2, lf, cols: w.cols, rows: Math.ceil(specs[w.i]!.n / w.cols) });
      depth = Math.max(depth, w.depth);
      x += w.w + 2;
    }
    return lf - depth;
  };
  // 그 뒤로 궁병 두 줄 (걷는 길을 넘친 줄은 성벽 아래에서 쏜다)
  line(arc, line(front, -1.2, 1) - 0.1, 2);
  packReserve(out, [...reserve, ...cav, ...sie], specs);
  return out;
}

/** 성 안 예비대 자리: 옆 성벽 안쪽, 앞 성벽 뒤 8m부터 성 안 건물 줄 앞까지 (건물과 겹치지 않게) */
const RESERVE_HALF = 32;
const RESERVE_FRONT = -8;
const RESERVE_BACK = -18.5;

/** 성 안 예비대(보병·기병·투석기)를 빈 마당에 채운다. 한 줄에 다 못 서면 부대를 넓게 펴서 여러 줄로 선다. */
function packReserve(out: Map<number, Placement>, list: number[], specs: MassSquadSpec[]): void {
  if (!list.length) return;
  const span = RESERVE_HALF * 2;
  const room = RESERVE_FRONT - RESERVE_BACK;
  const plan = (bands: number) => {
    const limit = room / bands - 1;
    const items = list.map((i) => {
      const q = specs[i]!;
      const gap = gapOf(q.kind, q.look);
      const rows = Math.max(1, Math.floor(limit / (gap * 1.1)) + 1);
      const cols = Math.max(Math.min(4, q.n), Math.ceil(q.n / rows));
      return { i, cols, w: cols * gap, depth: gap * 1.1 * Math.max(0, Math.ceil(q.n / cols) - 1) + gap };
    });
    // 줄마다 왼쪽부터 채운다
    const lines: Array<typeof items> = [[]];
    let used = 0;
    for (const it of items) {
      if (used > 0 && used + it.w > span) {
        lines.push([]);
        used = 0;
      }
      lines[lines.length - 1]!.push(it);
      used += it.w + 1.5;
    }
    return { lines, fits: lines.length <= bands };
  };
  let best = plan(1);
  for (let bands = 2; bands <= 4 && !best.fits; bands += 1) best = plan(bands);
  let lf = RESERVE_FRONT;
  for (const line of best.lines) {
    const total = line.reduce((sum, it) => sum + it.w, 0) + 1.5 * Math.max(0, line.length - 1);
    let x = -total / 2;
    let depth = 0;
    for (const it of line) {
      out.set(it.i, { lx: x + it.w / 2, lf, cols: it.cols });
      x += it.w + 1.5;
      depth = Math.max(depth, it.depth);
    }
    lf -= depth + 1;
  }
}

/** 대열 자리 (부대 중심 기준, 부대 진행 방향으로 회전) */
function slotWorldX(s: MassSquad, sx: number, sz: number): number {
  return s.cx + sx * s.cosY + sz * s.sinY;
}
function slotWorldZ(s: MassSquad, sx: number, sz: number): number {
  return s.cz - sx * s.sinY + sz * s.cosY;
}

export function setYaw(s: MassSquad, yaw: number): void {
  s.yaw = wrapAngle(yaw);
  s.cosY = dcos(s.yaw);
  s.sinY = dsin(s.yaw);
}

/** 상대 AI 진형: 병종 구성으로 정한다 */
export function aiFormation(army: MassSquadSpec[]): FormationKey {
  const total = army.reduce((s, q) => s + q.n, 0) || 1;
  const share = (k: MassKind): number => army.filter((q) => q.kind === k).reduce((s, q) => s + q.n, 0) / total;
  if (army.some((q) => q.look !== 0)) return "eorin";
  if (share(KIND_ARCHER) >= 0.35) return "hakik";
  if (share(KIND_CAVALRY) >= 0.3) return "eorin";
  return "bang";
}

export function createMassBattle(spec: MassBattleSpec, formation0?: FormationKey): MassBattle {
  const formation: [FormationKey, FormationKey] = [
    formation0 && FORMATION_KEYS.includes(formation0) ? formation0 : spec.armies[0].formation,
    spec.armies[1].formation,
  ];
  const count = spec.armies.reduce((sum, a) => sum + a.squads.reduce((s, q) => s + Math.max(0, Math.floor(q.n)), 0), 0);
  const rng = makeRng(spec.seed);
  const b: MassBattle = {
    count,
    tick: 0,
    time: 0,
    // 공성은 시간 제한이 없다 (끝없이 돌지 않게 안전 상한만 둔다)
    maxTicks: battleSeconds(spec) * TICKS_PER_SECOND,
    winner: null,
    formation,
    squads: [],
    arrows: [],
    stones: [],
    impacts: [],
    wall: null,
    ships: spec.ships?.length ? createShips(spec.ships, formation) : null,
    shipEvents: [],
    weather: spec.weather ?? calmSea(spec.seed),
    deck: new Int8Array(count).fill(-1),
    x: new Float32Array(count),
    z: new Float32Array(count),
    yaw: new Float32Array(count),
    hp: new Float32Array(count),
    cooldown: new Float32Array(count),
    swing: new Float32Array(count).fill(9),
    deathT: new Float32Array(count),
    phase: new Float32Array(count),
    slotX: new Float32Array(count),
    slotZ: new Float32Array(count),
    kind: new Uint8Array(count),
    look: new Uint8Array(count),
    side: new Uint8Array(count),
    state: new Uint8Array(count),
    charged: new Uint8Array(count),
    squad: new Uint16Array(count),
    target: new Int32Array(count).fill(-1),
    aliveBySide: [0, 0],
    fighters: [0, 0],
    pending: [0, 0],
    hpTotal: [0, 0],
    kills: [0, 0],
    routed: [0, 0],
    rng,
    cellHead: new Int32Array(GRID_W * GRID_W),
    cellNext: new Int32Array(count),
  };
  if (spec.walls) {
    const hp = new Float32Array(WALL_SEGMENTS).fill(Math.max(1, spec.walls.segmentHp));
    const gate = (WALL_SEGMENTS - 1) / 2;
    hp[gate] = Math.max(1, spec.walls.gateHp);
    b.wall = {
      z: WALL_Z,
      half: (WALL_SEGMENTS * WALL_SEG_W) / 2,
      segW: WALL_SEG_W,
      hp,
      maxHp: new Float32Array(hp),
      gate,
      height: WALL_HEIGHT,
      breached: false,
      chi: [],
    };
    const w = b.wall;
    w.chi = CHI_X.slice(0, Math.max(0, Math.floor(spec.walls.chi ?? 0))).map((x) => segmentAt(w, x));
  }
  let i = 0;
  spec.armies.forEach((army, sideIdx) => {
    const side = sideIdx as 0 | 1;
    const walled = !!b.wall && side === 1;
    const berths = b.ships ? seaPlaces(spec.ships!, army.squads, side) : null;
    const places = walled ? wallLayout(army.squads) : layout(army.squads, formation[side]);
    // 0번 진영(공격)은 +Z에서 -Z로 진격한다
    const front = side === 0 ? PI : 0;
    const dir = side === 0 ? -1 : 1;
    const anchor = walled ? WALL_Z : side === 0 ? (b.wall ? 40 : 34) : -34;
    army.squads.forEach((q, qi) => {
      const n = Math.max(0, Math.floor(q.n));
      const berth = berths?.get(qi);
      const ship = berth ? b.ships![berth.ship]! : null;
      const yaw = ship ? ship.yaw + PI : front;
      const place = berth ?? places.get(qi) ?? { lx: 0, lf: 0, cols: 4 };
      const cols = Math.max(1, place.cols);
      const gap = berth ? deckGap(q.kind) : gapOf(q.kind, q.look);
      const squad: MassSquad = {
        side,
        kind: q.kind,
        look: q.look,
        name: q.name,
        lead: !!q.lead,
        cmd: typeof q.cmd === "number" ? q.cmd : -1,
        general: q.general ?? null,
        cx: ship ? toWorld(ship, 0, -place.lf)[0] : side === 0 ? place.lx : -place.lx,
        cz: ship ? toWorld(ship, 0, -place.lf)[1] : anchor + dir * place.lf,
        ax: 0,
        az: 0,
        yaw,
        cosY: 0,
        sinY: 0,
        homeX: 0,
        homeZ: 0,
        homeYaw: yaw,
        initial: n,
        alive: n,
        target: -1,
        mode: walled ? MODE_HOLD : MODE_AUTO,
        forced: -1,
        goalX: 0,
        goalZ: 0,
        hpMul: Math.max(0.1, q.hp),
        atkMul: Math.max(0.1, q.atk),
        members: [],
        packed: n,
        rows: place.rows ?? 0,
        formation: walled ? "bang" : formation[side],
        ship: berth?.ship ?? -1,
        berth: place.lf,
        arriveTick: walled || ship ? 0 : arriveTickOf(q.arrive),
      };
      // 늦게 오는 부대는 제자리보다 뒤에서 들어온다
      if (squad.arriveTick > 0) squad.cz -= dir * REINFORCE_BACK;
      squad.ax = squad.cx;
      squad.az = squad.cz;
      squad.homeX = squad.cx;
      squad.homeZ = squad.cz;
      squad.goalX = squad.cx;
      squad.goalZ = squad.cz;
      setYaw(squad, yaw);
      const si = b.squads.push(squad) - 1;
      for (let k = 0; k < n; k += 1, i += 1) {
        const col = k % cols;
        const row = Math.floor(k / cols);
        b.slotX[i] = (col - (cols - 1) / 2) * gap + (rng() - 0.5) * 0.3;
        b.slotZ[i] = -row * gap * 1.1 + (rng() - 0.5) * 0.3;
        b.kind[i] = q.kind;
        b.look[i] = q.look;
        b.side[i] = side;
        b.squad[i] = si;
        b.deck[i] = squad.ship;
        b.hp[i] = STATS[q.kind].hp * squad.hpMul;
        b.hpTotal[side] += b.hp[i]!;
        b.phase[i] = rng() * TAU;
        b.cooldown[i] = rng() * STATS[q.kind].cooldown;
        b.x[i] = slotWorldX(squad, b.slotX[i]!, b.slotZ[i]!);
        b.z[i] = slotWorldZ(squad, b.slotX[i]!, b.slotZ[i]!);
        b.yaw[i] = yaw;
        squad.members.push(i);
        if (squad.arriveTick > 0) b.state[i] = STATE_GONE;
      }
      if (squad.arriveTick > 0) {
        squad.alive = 0;
        if (!isGun(q.kind)) b.pending[side] += n;
      } else {
        b.aliveBySide[side] += n;
        if (!isGun(q.kind)) b.fighters[side] += n;
      }
    });
  });
  if (b.ships) countCrews(b);
  return b;
}

/** 해상전 배치: 부대마다 탈 배와 갑판 자리 */
function seaPlaces(ships: MassShipSpec[], squads: MassSquadSpec[], side: 0 | 1): Map<number, Placement & { ship: number }> {
  const out = new Map<number, Placement & { ship: number }>();
  ships.forEach((q, ship) => {
    if (q.side !== side) return;
    const ids = squads.flatMap((s, i) => ((s.cmd ?? 0) === q.cmd ? [i] : []));
    for (const [i, place] of deckLayout(squads, ids)) out.set(i, { ...place, lx: 0, ship });
  });
  return out;
}

// ── 격자·피해 ─────────────────────────────────────────────────────────────

function cellOf(x: number, z: number): number {
  const cx = Math.min(GRID_W - 1, Math.max(0, Math.floor((x + GRID_HALF) / CELL)));
  const cz = Math.min(GRID_W - 1, Math.max(0, Math.floor((z + GRID_HALF) / CELL)));
  return cz * GRID_W + cx;
}

function rebuildGrid(b: MassBattle): void {
  b.cellHead.fill(-1);
  for (let i = 0; i < b.count; i += 1) {
    if (b.state[i]! >= STATE_DYING) continue;
    const c = cellOf(b.x[i]!, b.z[i]!);
    b.cellNext[i] = b.cellHead[c]!;
    b.cellHead[c] = i;
  }
}

export function segmentAt(w: MassWall, x: number): number {
  return Math.min(w.hp.length - 1, Math.max(0, Math.floor((x + w.half) / w.segW)));
}

export function segmentCenter(w: MassWall, seg: number): number {
  return -w.half + (seg + 0.5) * w.segW;
}

/** 두 지점 사이에 아직 서 있는 성벽이 있나 (근접 부대는 넘어가지 못한다) */
function wallBetween(b: MassBattle, x0: number, z0: number, x1: number, z1: number): boolean {
  const w = b.wall;
  if (!w) return false;
  if ((z0 >= w.z) === (z1 >= w.z)) return false;
  const t = (w.z - z0) / (z1 - z0);
  return w.hp[segmentAt(w, x0 + (x1 - x0) * t)]! > 0;
}

/** 성벽 위에 선 수비 병사 (화살 피해 절반, 사거리 +25%) */
export function onWall(b: MassBattle, i: number): boolean {
  const w = b.wall;
  if (!w || b.side[i] !== 1) return false;
  const z = b.z[i]!;
  return z < w.z - WALL_FACE + 0.05 && z > w.z - WALL_WALK && w.hp[segmentAt(w, b.x[i]!)]! > 0;
}

/** 성벽(성문 말고)에 사다리를 걸고 오르는 공격 보병 */
export function onLadder(b: MassBattle, i: number): boolean {
  const w = b.wall;
  if (!w || b.side[i] !== 0 || b.kind[i] !== KIND_INFANTRY || b.look[i] !== 0) return false;
  const z = b.z[i]!;
  if (z < w.z || z > w.z + WALL_FACE + 0.35) return false;
  const seg = segmentAt(w, b.x[i]!);
  return seg !== w.gate && w.hp[seg]! > 0;
}

/** 사다리 위 공격 보병과 바로 위 성벽의 수비병 (성벽 너머로 맞붙는다) */
function ladderPair(b: MassBattle, i: number, j: number): boolean {
  if (Math.abs(b.x[i]! - b.x[j]!) > LADDER_SPAN_X) return false;
  return (onLadder(b, i) && onWall(b, j)) || (onWall(b, i) && onLadder(b, j));
}

/** 반경 안의 가장 가까운 적 (격자 탐색). 근접 병사는 성벽 너머 적을 무시한다 (사다리 싸움은 예외). */
function nearestEnemy(b: MassBattle, i: number, radius: number, throughWalls: boolean): number {
  const x = b.x[i]!, z = b.z[i]!, side = b.side[i]!;
  const r = Math.ceil(radius / CELL);
  const gx = Math.floor((x + GRID_HALF) / CELL), gz = Math.floor((z + GRID_HALF) / CELL);
  let best = -1, bestD = radius * radius;
  for (let dz = -r; dz <= r; dz += 1) {
    const cz = gz + dz;
    if (cz < 0 || cz >= GRID_W) continue;
    for (let dx = -r; dx <= r; dx += 1) {
      const cx = gx + dx;
      if (cx < 0 || cx >= GRID_W) continue;
      for (let j = b.cellHead[cz * GRID_W + cx]!; j !== -1; j = b.cellNext[j]!) {
        if (b.side[j] === side) continue;
        const ex = b.x[j]! - x, ez = b.z[j]! - z;
        const d = ex * ex + ez * ez;
        if (d >= bestD) continue;
        if (b.ships && !sameFight(b, i, j)) continue;
        if (!throughWalls && wallBetween(b, x, z, b.x[j]!, b.z[j]!) && !ladderPair(b, i, j)) continue;
        bestD = d;
        best = j;
      }
    }
  }
  return best;
}

function hurt(b: MassBattle, victim: number, amount: number): void {
  if (b.state[victim]! >= STATE_DYING) return;
  const side = b.side[victim]! as 0 | 1;
  b.hp[victim] = b.hp[victim]! - amount * FORMATIONS[b.formation[side]].mods.taken;
  if (b.hp[victim]! > 0) return;
  b.state[victim] = STATE_DYING;
  b.deathT[victim] = 0;
  const squad = b.squads[b.squad[victim]!]!;
  squad.alive -= 1;
  b.aliveBySide[side] -= 1;
  if (!isGun(b.kind[victim])) b.fighters[side] -= 1;
  b.kills[(1 - side) as 0 | 1] += 1;
  if (squad.alive === 0) b.routed[(1 - side) as 0 | 1] += 1;
}

export const applyHurt = hurt;

function damageWall(b: MassBattle, seg: number, amount: number): void {
  const w = b.wall;
  if (!w || w.hp[seg]! <= 0) return;
  w.hp[seg] = Math.max(0, w.hp[seg]! - amount);
  if (w.hp[seg] === 0) w.breached = true;
}

// ── 화살·돌 ───────────────────────────────────────────────────────────────

/** 돌 던지기 (지점 지정) */
export function launchStone(b: MassBattle, from: number, toX: number, toZ: number, dmg: number, ship = -1): void {
  const kind = b.kind[from] === KIND_CANNON ? KIND_CANNON : KIND_SIEGE;
  const gun = GUN[kind];
  let stone = b.stones.find((a) => !a.active);
  if (!stone) {
    stone = { active: false, fromX: 0, fromZ: 0, toX: 0, toZ: 0, t: 0, duration: 1, side: 0, dmg: 0, kind, ship };
    b.stones.push(stone);
  }
  stone.active = true;
  stone.fromX = b.x[from]!;
  stone.fromZ = b.z[from]!;
  stone.toX = toX;
  stone.toZ = toZ;
  stone.t = -gun.release;
  stone.duration = Math.max(kind === KIND_SIEGE ? 1 : 0.15, dlen(toX - stone.fromX, toZ - stone.fromZ) / gun.speed);
  stone.kind = kind;
  stone.ship = ship;
  stone.side = b.side[from]! as 0 | 1;
  stone.dmg = dmg;
}

/** 화살 쏘기. target이 -1이면 맞히지 않는다 (연출용). */
export function launchArrow(b: MassBattle, from: number, toX: number, toZ: number, target: number, dmg: number): void {
  launchArrowFrom(b, b.x[from]!, b.z[from]!, b.side[from]! as 0 | 1, toX, toZ, target, dmg);
}

function launchArrowFrom(b: MassBattle, fromX: number, fromZ: number, side: 0 | 1, toX: number, toZ: number, target: number, dmg: number): void {
  let arrow = b.arrows.find((a) => !a.active);
  if (!arrow) {
    arrow = { active: false, fromX: 0, fromZ: 0, toX: 0, toZ: 0, t: 0, duration: 1, target: -1, side: 0, dmg: 0 };
    b.arrows.push(arrow);
  }
  arrow.active = true;
  arrow.fromX = fromX;
  arrow.fromZ = fromZ;
  arrow.toX = toX;
  arrow.toZ = toZ;
  arrow.t = -ARROW_RELEASE;
  arrow.duration = Math.max(0.4, dlen(toX - arrow.fromX, toZ - arrow.fromZ) / ARROW_SPEED);
  arrow.target = target;
  arrow.side = side;
  arrow.dmg = dmg;
}

function land(b: MassBattle, stone: MassStone): void {
  const gun = GUN[stone.kind];
  const r = Math.ceil(gun.splash / CELL);
  const gx = Math.floor((stone.toX + GRID_HALF) / CELL), gz = Math.floor((stone.toZ + GRID_HALF) / CELL);
  for (let dz = -r; dz <= r; dz += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      const cx = gx + dx, cz = gz + dz;
      if (cx < 0 || cz < 0 || cx >= GRID_W || cz >= GRID_W) continue;
      for (let j = b.cellHead[cz * GRID_W + cx]!; j !== -1; j = b.cellNext[j]!) {
        if (b.side[j] === stone.side) continue;
        const d = dlen(b.x[j]! - stone.toX, b.z[j]! - stone.toZ);
        if (d > gun.splash) continue;
        hurt(b, j, stone.dmg * gun.dmg * (1 - (d / gun.splash) * 0.6) * counterMult(stone.kind, b.kind[j]! as MassKind));
      }
    }
  }
  const w = b.wall;
  let wallHit = false;
  if (w && stone.side === 0 && Math.abs(stone.toZ - w.z) < 2.4) {
    const seg = segmentAt(w, stone.toX);
    if (w.hp[seg]! > 0) {
      damageWall(b, seg, stone.dmg * gun.wall);
      wallHit = true;
    }
  }
  if (b.ships && stone.kind === KIND_CANNON) wallHit = hitHull(b, stone, stone.dmg * gun.wall);
  b.impacts.push({ x: stone.toX, z: stone.toZ, at: b.time, wall: wallHit });
  if (b.impacts.length > 64) b.impacts.shift();
}

function fire(b: MassBattle, from: number, target: number): void {
  const spread = b.ships ? seaSpread(b, from, b.deck[target]!, false) : 1.2;
  const s = b.squads[b.squad[from]!]!;
  launchArrow(
    b,
    from,
    b.x[target]! + (b.rng() - 0.5) * spread,
    b.z[target]! + (b.rng() - 0.5) * spread,
    target,
    s.atkMul * FORMATIONS[b.formation[s.side]].mods.ranged,
  );
}

/** 치의 궁수가 성벽에 붙은 적을 옆에서 쏜다. 붙은 적이 없으면 사거리 안의 적을 쏜다. */
function fireFromChi(b: MassBattle): void {
  const w = b.wall;
  if (!w || !w.chi.length || b.tick % CHI_PERIOD !== 0) return;
  const volley = Math.max(2, Math.round(b.squads.reduce((sum, s) => sum + (s.side === 0 ? s.initial : 0), 0) * CHI_SHARE));
  for (const seg of w.chi) {
    if (w.hp[seg]! <= 0) continue;
    const cx = segmentCenter(w, seg), cz = w.z + WALL_FACE + CHI_DEPTH / 2;
    const close: number[] = [], far: number[] = [];
    for (let i = 0; i < b.count; i += 1) {
      if (b.side[i] !== 0 || b.state[i]! >= STATE_DYING) continue;
      if (dlen(b.x[i]! - cx, b.z[i]! - cz) > CHI_RANGE) continue;
      far.push(i);
      if (b.z[i]! >= w.z && b.z[i]! - w.z <= CHI_FLANK) close.push(i);
    }
    const pool = close.length ? close : far;
    if (!pool.length) continue;
    for (let k = 0; k < volley; k += 1) {
      const t = pool[Math.floor(b.rng() * pool.length)]!;
      launchArrowFrom(b, cx, cz, 1, b.x[t]! + (b.rng() - 0.5) * 1.2, b.z[t]! + (b.rng() - 0.5) * 1.2, t, 1);
    }
  }
}

function hurl(b: MassBattle, from: number, toX: number, toZ: number, ship = -1): void {
  const spread = ship >= 0 && b.kind[from] === KIND_CANNON ? seaSpread(b, from, ship, true) : 3;
  const s = b.squads[b.squad[from]!]!;
  launchStone(
    b,
    from,
    toX + (b.rng() - 0.5) * spread,
    toZ + (b.rng() - 0.5) * spread,
    s.atkMul * FORMATIONS[b.formation[s.side]].mods.ranged,
    ship,
  );
}

function advanceProjectiles(b: MassBattle, dt: number): void {
  for (const a of b.arrows) {
    if (!a.active) continue;
    a.t += dt;
    if (a.t < a.duration) continue;
    a.active = false;
    const t = a.target;
    if (t >= 0 && b.state[t]! < STATE_DYING && dlen(b.x[t]! - a.toX, b.z[t]! - a.toZ) < 1.4) {
      const cover = onWall(b, t) ? 0.5 : 1;
      hurt(b, t, ARROW_DMG * a.dmg * cover * (b.ships && isGun(b.kind[t]!) ? DECK_GUN_COVER : 1) * counterMult(KIND_ARCHER, b.kind[t]! as MassKind) * (0.8 + b.rng() * 0.4));
    }
  }
  for (const st of b.stones) {
    if (!st.active) continue;
    st.t += dt;
    if (st.t < st.duration) continue;
    st.active = false;
    land(b, st);
  }
}

// ── 명령 ─────────────────────────────────────────────────────────────────

function clampField(v: number): number {
  return Math.max(-FIELD_HALF + 5, Math.min(FIELD_HALF - 5, v));
}

/** 명령 하나 적용 (아군 = 0번 진영만). 잘못된 명령은 무시한다. */
export function applyOrder(b: MassBattle, o: MassOrder): void {
  if (b.winner !== null) return;
  if (o.c === ORDER_FORFEIT) {
    b.winner = 1;
    return;
  }
  if (b.ships) {
    applyShipOrder(b, o);
    return;
  }
  const own = b.squads.map((s, i) => (s.side === 0 && s.alive > 0 ? i : -1)).filter((i) => i >= 0);
  const picked = o.s === -1 ? own : own.includes(o.s) ? [o.s] : [];
  if (!picked.length) return;
  // 전군 이동은 지금 대열 모양을 유지한 채 무게중심을 옮긴다
  let mx = 0, mz = 0;
  for (const si of picked) {
    mx += b.squads[si]!.cx;
    mz += b.squads[si]!.cz;
  }
  mx /= picked.length;
  mz /= picked.length;
  for (const si of picked) {
    const s = b.squads[si]!;
    if (o.c === ORDER_MOVE && typeof o.x === "number" && typeof o.z === "number" && Number.isFinite(o.x) && Number.isFinite(o.z)) {
      s.mode = MODE_MOVE;
      s.forced = -1;
      s.goalX = clampField(o.x + (picked.length > 1 ? s.cx - mx : 0));
      s.goalZ = clampField(o.z + (picked.length > 1 ? s.cz - mz : 0));
    } else if (o.c === ORDER_CHARGE) {
      s.mode = MODE_AUTO;
      s.forced = -1;
    } else if (o.c === ORDER_HOLD) {
      s.mode = MODE_HOLD;
      s.goalX = s.cx;
      s.goalZ = s.cz;
    } else if (o.c === ORDER_RETREAT) {
      s.mode = MODE_RETREAT;
      s.forced = -1;
      s.goalX = s.homeX;
      s.goalZ = s.homeZ;
    } else if (o.c === ORDER_ATTACK && typeof o.x === "number" && Number.isInteger(o.x)) {
      const e = b.squads[o.x];
      if (!e || e.side === 0 || e.alive <= 0) continue;
      s.mode = MODE_AUTO;
      s.forced = o.x;
    } else {
      continue;
    }
    // 새 명령을 받으면 기병은 다시 돌격할 수 있다
    for (const m of s.members) b.charged[m] = 0;
  }
}

/** 명령 기록 검사·정리 (서버 판정 입력) */
export function sanitizeOrders(raw: unknown, maxTicks: number): MassOrder[] {
  if (!Array.isArray(raw)) return [];
  const out: MassOrder[] = [];
  let last = 0;
  for (const v of raw.slice(0, MAX_ORDERS)) {
    if (typeof v !== "object" || v === null) continue;
    const r = v as Record<string, unknown>;
    const t = typeof r.t === "number" && Number.isInteger(r.t) ? r.t : -1;
    const s = typeof r.s === "number" && Number.isInteger(r.s) ? r.s : -2;
    const c = typeof r.c === "number" && Number.isInteger(r.c) ? r.c : -1;
    if (t < last || t > maxTicks || s < -1 || s > 200 || ![0, 1, 2, 3, 4, 5, 6, 9].includes(c)) continue;
    const order: MassOrder = { t, s, c };
    if (typeof r.x === "number" && Number.isFinite(r.x)) order.x = Math.round(Math.max(-500, Math.min(500, r.x)) * 10) / 10;
    if (typeof r.z === "number" && Number.isFinite(r.z)) order.z = Math.round(Math.max(-500, Math.min(500, r.z)) * 10) / 10;
    out.push(order);
    last = t;
  }
  return out;
}

// ── 부대 ─────────────────────────────────────────────────────────────────

/** 성벽 너머 목표면 가장 가까운 무너진 구간(없으면 성문 앞)을 거쳐 간다 */
function waypoint(b: MassBattle, s: MassSquad, tx: number, tz: number): [number, number] {
  const w = b.wall;
  if (!w || (s.cz >= w.z) === (tz >= w.z)) return [tx, tz];
  let best = -1, bestD = Infinity;
  for (let seg = 0; seg < w.hp.length; seg += 1) {
    if (w.hp[seg]! > 0) continue;
    const d = Math.abs(segmentCenter(w, seg) - s.cx);
    if (d < bestD) { bestD = d; best = seg; }
  }
  const outside = s.cz >= w.z;
  if (best < 0) return [segmentCenter(w, w.gate), outside ? w.z + 0.5 : w.z - 0.5];
  const bx = segmentCenter(w, best);
  if (Math.abs(s.cx - bx) > 2.5 || Math.abs(s.cz - w.z) > 7) return [bx, w.z + (outside ? 4 : -4)];
  return [bx, w.z + (outside ? -6 : 6)];
}

function turnToward(s: MassSquad, want: number, rate: number): void {
  const turn = wrapAngle(want - s.yaw);
  setYaw(s, s.yaw + Math.max(-rate, Math.min(rate, turn)));
}

function moveCenter(b: MassBattle, s: MassSquad, tx: number, tz: number, stopAt: number, dt: number): boolean {
  const dx = tx - s.cx, dz = tz - s.cz;
  const dist = dlen(dx, dz);
  if (dist < 1e-3) return true;
  turnToward(s, datan2(dx, dz), dt * 0.8);
  if (dist <= stopAt) return true;
  const speed = STATS[s.kind].speed * 0.92 * FORMATIONS[b.formation[s.side]].mods.speed * (s.mode === MODE_RETREAT ? 1.1 : 1);
  const step = Math.min(dist - stopAt, speed * dt);
  s.cx += (dx / dist) * step;
  s.cz += (dz / dist) * step;
  return dist - step <= stopAt + 0.05;
}

/** 전투 시작 후 초 → 도착 차례 (안전 상한 안으로) */
function arriveTickOf(sec: number | undefined): number {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return 0;
  return Math.min(SIEGE_SAFETY_SECONDS * TICKS_PER_SECOND - 1, Math.max(1, Math.round(sec * TICKS_PER_SECOND)));
}

/** 이번 차례에 도착한 원군을 전장에 세운다 (대열 뒤쪽에서 진형대로 들어온다) */
function arriveSquads(b: MassBattle): void {
  for (const s of b.squads) {
    if (s.arriveTick !== b.tick) continue;
    const n = s.members.length;
    for (const m of s.members) {
      b.state[m] = STATE_MARCH;
      b.x[m] = slotWorldX(s, b.slotX[m]!, b.slotZ[m]!);
      b.z[m] = slotWorldZ(s, b.slotX[m]!, b.slotZ[m]!);
      b.yaw[m] = s.yaw;
    }
    s.alive = n;
    s.ax = s.cx;
    s.az = s.cz;
    b.aliveBySide[s.side] += n;
    if (!isGun(s.kind)) {
      b.fighters[s.side] += n;
      b.pending[s.side] -= n;
    }
  }
}

function updateSquads(b: MassBattle, dt: number): void {
  const w = b.wall;
  // 성벽이 뚫리면 성 안에서 대기하던 수비 근접 부대가 나가 싸운다 (성벽 위 보병은 사다리를 막으며 자리를 지킨다)
  if (w && w.breached) {
    for (const s of b.squads) {
      // 성벽에 붙어 있던 공격 보병은 다시 진형대로 모여 뚫린 곳으로 간다
      if (s.side === 0 && s.rows === 2 && s.kind === KIND_INFANTRY) {
        s.rows = 0;
        if (s.members.length) repack(s, b);
      }
      if (s.side === 1 && s.mode === MODE_HOLD && s.rows === 0 && s.kind !== KIND_ARCHER && !isGun(s.kind)) s.mode = MODE_AUTO;
    }
  }
  for (const s of b.squads) {
    if (s.alive <= 0) continue;
    if (s.forced >= 0 && b.squads[s.forced]!.alive <= 0) s.forced = -1;
    // 노릴 적 부대: 가장 가까운 부대 (병종 상성에 따라 가중)
    let best = s.forced, bestD = Infinity;
    if (best < 0) {
      b.squads.forEach((e, ei) => {
        if (e.side === s.side || e.alive <= 0) return;
        let d = dlen(e.ax - s.cx, e.az - s.cz);
        if (s.kind === KIND_CAVALRY && e.kind === KIND_ARCHER) d *= 1.8;
        if (s.kind === KIND_CAVALRY && isGun(e.kind)) d *= 0.6;
        if (isGun(s.kind) && e.kind === KIND_INFANTRY) d *= 0.8;
        if (s.kind === KIND_INFANTRY && e.kind === KIND_ARCHER) d *= 0.8;
        if (d < bestD) { bestD = d; best = ei; }
      });
    }
    s.target = best;
    const e = best >= 0 ? b.squads[best]! : null;

    if (s.mode === MODE_MOVE || s.mode === MODE_RETREAT) {
      const [wx, wz] = waypoint(b, s, s.goalX, s.goalZ);
      if (moveCenter(b, s, wx, wz, 0, dt) && wx === s.goalX && wz === s.goalZ) {
        if (s.mode === MODE_RETREAT) setYaw(s, s.homeYaw);
        s.mode = MODE_HOLD;
      }
      continue;
    }
    if (s.mode === MODE_HOLD) {
      if (e) turnToward(s, datan2(e.ax - s.cx, e.az - s.cz), dt * 0.5);
      continue;
    }
    // 자동: 공격 쪽은 성벽이 서 있으면 성문·성벽부터
    if (w && s.side === 0 && !w.breached && s.forced < 0 && s.cz >= w.z) {
      const gx = segmentCenter(w, w.gate);
      if (s.kind === KIND_ARCHER) moveCenter(b, s, s.cx * 0.6 + gx * 0.4, w.z + BOW_RANGE * 0.75, 0, dt);
      else if (isGun(s.kind)) moveCenter(b, s, s.cx, w.z + GUN[s.kind].range * 0.7, 0, dt);
      else if (s.kind === KIND_INFANTRY && s.look === 0) {
        // 보병: 성벽 가까이 오면 두 줄로 길게 펼쳐 성벽 앞에 붙고 사다리를 걸어 오른다 (성문 앞 병사는 성문을 친다)
        if (s.cz - w.z < 25 && s.rows !== 2) {
          s.rows = 2;
          repack(s, b);
        }
        const halfW = s.rows === 2 ? (Math.ceil(s.members.length / 2) * gapOf(s.kind, s.look)) / 2 : 6;
        const room = Math.max(0, w.half - 1 - halfW);
        moveCenter(b, s, Math.max(-room, Math.min(room, s.cx)), w.z + 1, 0, dt);
      } else moveCenter(b, s, gx + (s.homeX > 0 ? 1.5 : -1.5), w.z + 0.5, 0, dt);
      continue;
    }
    if (!e) continue;
    // 궁병은 사거리 끝에서 멈추고, 근접 부대는 맞닿을 때까지 전진한다
    const stopAt = s.kind === KIND_ARCHER ? BOW_RANGE * 0.85 : isGun(s.kind) ? GUN[s.kind].range * 0.8 : 0;
    const [wx, wz] = waypoint(b, s, e.ax, e.az);
    moveCenter(b, s, wx, wz, wx === e.ax && wz === e.az ? stopAt : 0, dt);
  }
}

// ── 한 차례 계산 ───────────────────────────────────────────────────────────

export function stepMassBattle(b: MassBattle): void {
  const dt = DT;
  if (b.winner !== null) {
    // 끝난 뒤에도 쓰러지는 연출은 이어간다
    b.time += dt;
    for (let i = 0; i < b.count; i += 1) {
      if (b.state[i] === STATE_DYING && (b.deathT[i] = b.deathT[i]! + dt) > DEATH_SECONDS) b.state[i] = STATE_GONE;
    }
    return;
  }
  b.tick += 1;
  b.time += dt;
  arriveSquads(b);
  if (b.ships) updateShips(b, dt);
  else updateSquads(b, dt);
  rebuildGrid(b);
  const lane = b.tick & 3; // 표적 탐색은 4묶음으로 나눠 번갈아 한다
  const w = b.wall;

  for (let i = 0; i < b.count; i += 1) {
    const st = b.state[i]!;
    if (st === STATE_GONE) continue;
    if (st === STATE_DYING) {
      b.deathT[i] = b.deathT[i]! + dt;
      if (b.deathT[i]! > DEATH_SECONDS) b.state[i] = STATE_GONE;
      continue;
    }
    const kind = b.kind[i]! as MassKind;
    const stats = STATS[kind];
    const s = b.squads[b.squad[i]!]!;
    const mods = FORMATIONS[b.formation[s.side]].mods;
    b.cooldown[i] = b.cooldown[i]! - dt;
    b.swing[i] = b.swing[i]! + dt;
    let tgt = b.target[i]!;
    if (tgt >= 0 && b.state[tgt]! >= STATE_DYING) tgt = -1;
    const x = b.x[i]!, z = b.z[i]!;
    // 배가 움직이거나 물러나는 동안에도 갑판에서는 자리를 지키며 쏜다
    const mode = b.ships && s.mode !== MODE_AUTO ? MODE_HOLD : s.mode;
    const ranged = kind === KIND_ARCHER || isGun(kind);
    const bowRange = BOW_RANGE * mods.bow * (onWall(b, i) ? 1.25 : b.ships ? SEA_BOW * rainReach(b.weather) : 1);
    let wallTarget = -1;

    if (mode === MODE_RETREAT) {
      tgt = -1;
    } else if ((i & 3) === lane || tgt < 0) {
      if ((i & 3) === lane) {
        const radius = ranged ? 5 : mode === MODE_MOVE ? ENGAGE_MOVE : mode === MODE_HOLD ? ENGAGE_HOLD : ENGAGE_AUTO;
        tgt = nearestEnemy(b, i, radius, false);
      }
      const enemy = s.target >= 0 ? b.squads[s.target] : undefined;
      if (isGun(kind) && (i & 3) === lane) {
        // 투석기: 너무 가까운 적은 버리고 목표 부대에서 사거리 안의 병사를 고른다
        if (tgt >= 0 && dlen(b.x[tgt]! - x, b.z[tgt]! - z) < GUN[kind].min) tgt = -1;
        // 노리던 병사가 아직 사거리 안이면 계속 노린다 (표적을 자꾸 바꾸면 수레가 이리저리 돈다)
        const held = b.target[i]!;
        if (tgt < 0 && mode !== MODE_MOVE && held >= 0 && b.state[held]! < STATE_DYING) {
          const d = dlen(b.x[held]! - x, b.z[held]! - z);
          if (d <= GUN[kind].range && d >= GUN[kind].min && (s.forced < 0 || b.squad[held] === s.forced)) tgt = held;
        }
        if (tgt < 0 && mode !== MODE_MOVE && enemy && enemy.alive > 0) {
          for (let tries = 0; tries < 4; tries += 1) {
            const j = enemy.members[Math.floor(b.rng() * enemy.members.length)]!;
            const d = dlen(b.x[j]! - x, b.z[j]! - z);
            if (b.state[j]! < STATE_DYING && d <= GUN[kind].range && d >= GUN[kind].min) { tgt = j; break; }
          }
        }
      }
      if (tgt < 0 && kind === KIND_ARCHER && mode !== MODE_MOVE && (i & 3) === lane && enemy && enemy.alive > 0) {
        // 궁병: 목표 부대에서 사거리 안의 병사를 하나 고른다
        for (let tries = 0; tries < 4; tries += 1) {
          const j = enemy.members[Math.floor(b.rng() * enemy.members.length)]!;
          if (b.state[j]! < STATE_DYING && dlen(b.x[j]! - x, b.z[j]! - z) <= bowRange) { tgt = j; break; }
        }
      }
    }
    // 공격 쪽 투석기는 성벽이 서 있으면 성벽을 노린다 (성문 먼저)
    if (isGun(kind) && w && s.side === 0 && !w.breached && mode !== MODE_MOVE && mode !== MODE_RETREAT && z >= w.z) {
      for (const seg of [w.gate, w.gate - 1, w.gate + 1]) {
        const d = dlen(segmentCenter(w, seg) - x, w.z - z);
        if (w.hp[seg]! > 0 && d <= GUN[kind].range && d >= GUN[kind].min) { wallTarget = seg; break; }
      }
      if (wallTarget >= 0) tgt = -1;
    }
    const hull = b.ships && kind === KIND_CANNON ? cannonTarget(b, i) : -1;
    if (hull >= 0 || (b.ships && kind === KIND_CANNON && tgt >= 0 && !bears(b, i, b.x[tgt]!, b.z[tgt]!))) tgt = -1;
    b.target[i] = tgt;

    let mx = 0, mz = 0;
    let face: number | null = null;
    let speed = stats.speed * mods.speed;
    b.state[i] = STATE_MARCH;
    if (hull >= 0 && isGun(kind)) {
      // 해상전의 대포: 적 배의 선체를 겨눈다 (갑판의 병사도 함께 맞는다)
      const [ax, az] = hullAim(b, i, hull);
      b.state[i] = STATE_FIGHT;
      const turn = wrapAngle(datan2(ax - x, az - z) - b.yaw[i]!);
      b.yaw[i] = wrapAngle(b.yaw[i]! + Math.max(-dt * SIEGE_TURN_RATE, Math.min(dt * SIEGE_TURN_RATE, turn)));
      if (b.cooldown[i]! <= 0 && Math.abs(turn) < 0.2) {
        hurl(b, i, ax, az, hull);
        b.cooldown[i] = GUN[kind].cooldown * rainReload(b.weather) * (0.9 + b.rng() * 0.2);
        b.swing[i] = 0;
      }
    } else if (isGun(kind) && wallTarget >= 0 && w) {
      const ex = segmentCenter(w, wallTarget) - x, ez = w.z - z;
      b.state[i] = STATE_FIGHT;
      const turn = wrapAngle(datan2(ex, ez) - b.yaw[i]!);
      b.yaw[i] = wrapAngle(b.yaw[i]! + Math.max(-dt * SIEGE_TURN_RATE, Math.min(dt * SIEGE_TURN_RATE, turn)));
      if (b.cooldown[i]! <= 0 && Math.abs(turn) < 0.2) {
        hurl(b, i, segmentCenter(w, wallTarget), w.z);
        b.cooldown[i] = GUN[kind].cooldown * (0.9 + b.rng() * 0.2);
        b.swing[i] = 0;
      }
    } else if (tgt >= 0) {
      const ex = b.x[tgt]! - x, ez = b.z[tgt]! - z;
      const d = dlen(ex, ez) || 1e-3;
      const ladder = !!w && !ranged && ladderPair(b, i, tgt);
      const reach = stats.reach + STATS[b.kind[tgt]! as MassKind].radius * 0.5 + (ladder ? LADDER_REACH : 0);
      if (isGun(kind) && d >= GUN[kind].min) {
        b.state[i] = STATE_FIGHT;
        const turn = wrapAngle(datan2(ex, ez) - b.yaw[i]!);
        b.yaw[i] = wrapAngle(b.yaw[i]! + Math.max(-dt * SIEGE_TURN_RATE, Math.min(dt * SIEGE_TURN_RATE, turn)));
        if (b.cooldown[i]! <= 0 && Math.abs(turn) < 0.2) {
          hurl(b, i, b.x[tgt]!, b.z[tgt]!, b.deck[tgt]!);
          b.cooldown[i] = GUN[kind].cooldown * (0.9 + b.rng() * 0.2);
          b.swing[i] = 0;
        }
      } else if (kind === KIND_ARCHER && d > reach + 1.5) {
        if (d <= bowRange) {
          face = datan2(ex, ez);
          b.state[i] = STATE_FIGHT;
          if (b.cooldown[i]! <= 0) {
            fire(b, i, tgt);
            b.cooldown[i] = BOW_COOLDOWN * (0.85 + b.rng() * 0.3);
            b.swing[i] = 0;
          }
        } else {
          b.target[i] = -1;
        }
      } else if (d <= reach) {
        face = datan2(ex, ez);
        b.state[i] = STATE_FIGHT;
        if (b.cooldown[i]! <= 0) {
          let dmg = stats.dmg * s.atkMul * counterMult(kind, b.kind[tgt]! as MassKind) * (0.8 + b.rng() * 0.4);
          // 사다리 싸움: 위에서 내려치는 쪽이 유리하다
          if (ladder) dmg *= s.side === 0 ? LADDER_DMG_UP : LADDER_DMG_DOWN;
          if (!b.charged[i] && (kind === KIND_CAVALRY || (kind === KIND_INFANTRY && b.formation[s.side] === "eorin"))) {
            dmg *= (kind === KIND_CAVALRY ? CHARGE_MULT : 1.3) * mods.charge;
            b.charged[i] = 1;
          }
          hurt(b, tgt, dmg);
          b.cooldown[i] = stats.cooldown * (0.85 + b.rng() * 0.3);
          b.swing[i] = 0;
        }
      } else if (!isGun(kind)) {
        mx = ex / d; mz = ez / d;
      }
    }
    if (b.state[i] === STATE_MARCH && mx === 0 && mz === 0) {
      // 대열 자리로
      const wx = slotWorldX(s, b.slotX[i]!, b.slotZ[i]!);
      const wz = slotWorldZ(s, b.slotX[i]!, b.slotZ[i]!);
      const fx = wx - x, fz = wz - z;
      const d = dlen(fx, fz);
      if (d > 0.15) {
        mx = fx / d; mz = fz / d;
        speed = Math.min(stats.speed * mods.speed * (mode === MODE_RETREAT ? 1.25 : 1.15), d * 3);
        // 자리를 맞추느라 조금 물러설 때는 뒤돌지 않고 부대가 보는 쪽을 본다
        if (mode !== MODE_RETREAT && d < KEEP_FACING_M) face = s.yaw;
      } else {
        face = s.yaw;
      }
    }

    // 겹침 밀어내기 (같은 칸·이웃 칸 몇 명만)
    let px = 0, pz = 0;
    const gx = Math.floor((x + GRID_HALF) / CELL), gz = Math.floor((z + GRID_HALF) / CELL);
    let checked = 0;
    for (let dz = -1; dz <= 1 && checked < 10; dz += 1) {
      for (let dx = -1; dx <= 1 && checked < 10; dx += 1) {
        const cx = gx + dx, cz = gz + dz;
        if (cx < 0 || cz < 0 || cx >= GRID_W || cz >= GRID_W) continue;
        for (let j = b.cellHead[cz * GRID_W + cx]!; j !== -1 && checked < 10; j = b.cellNext[j]!) {
          if (j === i) continue;
          checked += 1;
          const ox = x - b.x[j]!, oz = z - b.z[j]!;
          const min = stats.radius + STATS[b.kind[j]! as MassKind].radius;
          const d2 = ox * ox + oz * oz;
          if (d2 < min * min && d2 > 1e-6) {
            const d = Math.sqrt(d2);
            const push = (min - d) / d;
            px += ox * push; pz += oz * push;
          }
        }
      }
    }

    let nx = x, nz = z;
    if (mx !== 0 || mz !== 0) {
      nx = x + mx * speed * dt;
      nz = z + mz * speed * dt;
      face ??= datan2(mx, mz);
      b.phase[i] = b.phase[i]! + dt * speed * (kind === KIND_CAVALRY || b.look[i] !== 0 ? 2.2 : isGun(kind) ? 1.6 : 4.2);
    }
    if (face !== null) {
      // 병사 방향은 보이기만 하지만, 투석기는 방향이 발사 조건이다
      const turn = wrapAngle(face - b.yaw[i]!);
      const rate = dt * (isGun(kind) ? SIEGE_TURN_RATE : TURN_RATE);
      b.yaw[i] = wrapAngle(b.yaw[i]! + Math.max(-rate, Math.min(rate, turn)));
    }
    nx += px * 0.5;
    nz += pz * 0.5;

    // 성벽: 서 있는 구간은 넘지 못한다. 막힌 공격 쪽 근접 병사는 성문·성벽을 친다.
    if (w) {
      const seg = segmentAt(w, nx);
      if (w.hp[seg]! > 0) {
        const outside = z >= w.z;
        const limit = outside ? w.z + WALL_FACE : w.z - WALL_FACE;
        if (outside ? nz < limit : nz > limit) {
          nz = limit;
          if (s.side === 0 && outside && !ranged && mode !== MODE_RETREAT && b.state[i] === STATE_MARCH) {
            if (w.breached && seg !== w.gate) {
              // 이미 뚫린 곳이 있으면 그쪽으로 비켜 간다
              let best = -1, bestD = Infinity;
              for (let k = 0; k < w.hp.length; k += 1) {
                if (w.hp[k]! > 0) continue;
                const d = Math.abs(segmentCenter(w, k) - nx);
                if (d < bestD) { bestD = d; best = k; }
              }
              if (best >= 0) nx += Math.sign(segmentCenter(w, best) - nx) * speed * dt;
            } else {
              b.state[i] = STATE_FIGHT;
              b.yaw[i] = PI;
              if (b.cooldown[i]! <= 0) {
                const vsGate = seg === w.gate ? 1 : 0.25;
                const ram = kind === KIND_INFANTRY ? 1 : 0.4;
                damageWall(b, seg, stats.dmg * s.atkMul * vsGate * ram);
                b.cooldown[i] = stats.cooldown * (0.85 + b.rng() * 0.3);
                b.swing[i] = 0;
              }
            }
          }
        }
      }
      nx = Math.max(-w.half + 0.6, Math.min(w.half - 0.6, nx));
    }
    if (b.ships) [nx, nz] = keepOnDeck(b, i, nx, nz);
    const half = (b.ships ? GRID_HALF : FIELD_HALF) - 1;
    b.x[i] = Math.max(-half, Math.min(half, nx));
    b.z[i] = Math.max(-half, Math.min(half, nz));
  }

  fireFromChi(b);
  advanceProjectiles(b, dt);

  // 자동으로 싸우는 부대의 중심은 싸우는 병사들 쪽으로 따라간다 (흩어진 대열이 다시 모이는 기준점)
  if ((b.tick & 15) === 0) {
    for (const s of b.squads) {
      if (s.arriveTick > b.tick) continue;
      s.members = s.members.filter((m) => b.state[m]! < STATE_DYING);
      if (!s.members.length) continue;
      if (s.members.length < s.packed * 0.85) repack(s, b);
      let sx = 0, sz = 0;
      for (const m of s.members) { sx += b.x[m]!; sz += b.z[m]!; }
      const mx = sx / s.members.length, mz = sz / s.members.length;
      s.ax = mx;
      s.az = mz;
      if (s.mode !== MODE_AUTO) continue;
      s.cx += (mx - s.cx) * 0.35;
      s.cz += (mz - s.cz) * 0.35;
    }
  }

  // 원군이 오는 중인 쪽은 아직 지지 않는다
  const standing = (side: 0 | 1): boolean => (b.ships ? b.aliveBySide[side] : b.fighters[side]) > 0 || b.pending[side] > 0;
  if (!standing(0) || !standing(1)) {
    // 싸울 병사가 없는 쪽은 진다 (투석기만 남으면 물러난다). 둘 다 없으면 남은 체력으로 가린다.
    b.winner = standing(0) ? 0 : standing(1) ? 1 : timeUpWinner(b);
  } else if (b.tick >= b.maxTicks) {
    b.winner = timeUpWinner(b);
  }
}

/** 병사가 줄면 남은 병사로 앞줄부터 대열을 다시 짠다 (뒷줄 자리에 남은 병사가 부대를 뒤로 끌지 않게) */
function repack(s: MassSquad, b: MassBattle): void {
  const n = s.members.length;
  const cols = s.ship >= 0 ? deckCols(s.kind, n) : s.rows > 0 ? Math.max(1, Math.ceil(n / s.rows)) : squadCols({ kind: s.kind, look: s.look, n, hp: 1, atk: 1, name: "" }, s.formation);
  const gap = s.ship >= 0 ? deckGap(s.kind) : gapOf(s.kind, s.look);
  s.members.forEach((m, k) => {
    b.slotX[m] = ((k % cols) - (cols - 1) / 2) * gap;
    b.slotZ[m] = -Math.floor(k / cols) * gap * 1.1;
  });
  s.packed = n;
}

/** 시간이 다 되면: 공성은 수비 승, 들판은 남은 체력 비율이 크게 앞선 쪽 승 */
function timeUpWinner(b: MassBattle): 0 | 1 | "draw" {
  if (b.wall) return 1;
  const left: [number, number] = [0, 0];
  for (let i = 0; i < b.count; i += 1) {
    if (b.state[i]! < STATE_DYING) left[b.side[i]! as 0 | 1] += b.hp[i]!;
  }
  const f0 = left[0] / (b.hpTotal[0] || 1), f1 = left[1] / (b.hpTotal[1] || 1);
  if (f0 > f1 + 0.05) return 0;
  if (f1 > f0 + 0.05) return 1;
  return "draw";
}

export function outcomeOf(b: MassBattle): MassOutcome {
  const survivors: [number[], number[]] = [[], []];
  for (const s of b.squads) survivors[s.side].push(Math.max(0, s.alive));
  return {
    winner: b.winner === null ? "draw" : b.winner,
    ticks: b.tick,
    survivors,
    kills: [b.kills[0], b.kills[1]],
    routed: [b.routed[0], b.routed[1]],
    wallBroken: !!b.wall?.breached,
    ...(b.ships ? { ships: shipFates(b) } : {}),
  };
}

/** 서버 판정: 명세 + 고른 진형 + 명령 기록으로 끝까지 계산한다 */
export function runMassBattle(spec: MassBattleSpec, formation0: FormationKey, orders: MassOrder[]): MassOutcome {
  const b = createMassBattle(spec, formation0);
  let k = 0;
  while (b.winner === null) {
    while (k < orders.length && orders[k]!.t <= b.tick) applyOrder(b, orders[k++]!);
    if (b.winner !== null) break;
    stepMassBattle(b);
  }
  return outcomeOf(b);
}
