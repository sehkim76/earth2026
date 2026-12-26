// 해상전: 지휘관마다 배 한 척. sim.ts가 부르는 배 규칙만 모았다 (sim.ts처럼 결정적이고 순수하다).
//
// - 배는 뱃머리 쪽으로만 나아간다. 키를 꺾어 돌고, 속력은 천천히 붙고 천천히 준다. 바람을 등지면 빠르고 거스르면 느리다.
// - 조류를 타면 빨라지고 거스르면 느려지며, 돛을 내려도 조금씩 떠밀린다. 파도가 높으면 느리고 빗나가며, 비가 오면 사거리와 장전이 나빠진다.
// - 대포는 뱃전(옆구리) 쪽으로만 쏜다. 이물·고물을 길이로 꿰뚫으면(종사) 선체 피해가 크다. 빠른 배는 맞히기 어렵다.
// - 이물로 들이받으면 적 배가 상하고 멈춘다. 그래도 가라앉히는 것은 포격뿐이다.
// - 가까이서 속력이 맞으면 갈고리로 끌어당겨 나란히 묶는다. 묶인 배끼리만 보병이 건너가 근접전을 한다.
// - 병사는 자기가 선 갑판을 벗어나지 못하고, 배가 돌면 함께 돈다. 선체가 다하면 침몰하고, 그 갑판의 병사는 모두 쓰러진다.
// - 갑판에 주인 병사가 없고 적 보병이 올라와 있으면 그 배는 점령된다.

import {
  applyHurt, BOW_RANGE, datan2, dcos, dsin, FORMATIONS, GUN, isGun, KIND_ARCHER, KIND_CANNON, KIND_CAVALRY, KIND_INFANTRY, ORDER_ATTACK, ORDER_AUTO,
  ORDER_CHARGE, ORDER_HELM, ORDER_HOLD, ORDER_MOVE, ORDER_RETREAT, setYaw, SQUAD_MODE_AUTO, SQUAD_MODE_HOLD, SQUAD_MODE_MOVE, SQUAD_MODE_RETREAT,
  STATE_DYING, STATE_GONE, wrapAngle,
  type FormationKey, type MassBattle, type MassKind, type MassOrder, type MassSquad, type MassSquadSpec, type MassStone, type SquadMode,
} from "./sim";
import { rainLevel, sailFactor, waveLevel, type SeaWeather } from "../sea-weather";

/** 갑판의 반 길이(x)와 반 폭(z). 배 안의 좌표는 +x가 이물, z가 뱃전이다. */
export const SHIP_HALF_X = 21;
export const SHIP_HALF_Z = 6.5;
/** 갑판 밖으로 나온 이물·고물까지 잰 배 길이 */
export const HULL_LENGTH = 55;
/** 갈고리로 묶인 두 배의 뱃전 사이 */
export const SHIP_GAP = 1.6;
/** 배 한 척에 그리는 병사 상한 (전투 배율을 정한다) */
export const SHIP_CAP = 160;
/** 배가 다닐 수 있는 바다의 절반 너비·깊이 (배 중심) */
export const SEA_HALF_X = 170;
export const SEA_HALF_Z = 120;
/** 선체 내구도 */
const HULL_HP = 3200;
/** 옆바람에 돛을 다 폈을 때의 속력 (m/s) */
export const SHIP_SPEED = 7;
const ACCEL = 1.1;
const BRAKE = 1.6;
/** 달릴 때 키를 다 꺾으면 도는 빠르기 (rad/s). 서 있으면 노로 천천히 돈다. */
const TURN = 0.24;
/** 해상전의 대포·활 사거리 */
export const SEA_GUN_RANGE = 100;
export const SEA_BOW = 1.5;
/** 뱃전에서 앞뒤로 이만큼까지 쏜다 (옆 거리에 대한 앞뒤 거리의 비, 약 ±54도) */
export const BROADSIDE = 1.4;
/** 종사: 이물·고물 쪽에서 길이로 꿰뚫은 포탄의 선체 피해 배수 */
const RAKE = 1.7;
/** 갈고리: 뱃전 사이 거리와 두 배의 속도 차이 한계 */
const GRAPPLE_GAP = 7;
const GRAPPLE_SPEED = 6;
/** 묶으려면 두 배가 이만큼은 나란해야 한다 */
const MIN_OVERLAP = 14;
/** 부딪힘을 재는 선체 반지름 (묶인 배의 사이보다 좁다) */
const HULL_R = 7;
const RAM_SPEED = 3;
const HALF_PI = 1.5707963267948966;
const PI = 3.141592653589793;

export interface MassShipSpec {
  side: 0 | 1;
  /** 이 배에 탄 지휘관 (부대 명세의 cmd) */
  cmd: number;
  name: string;
  hp: number;
}

export interface MassShip {
  /** 지금 주인. 점령되면 바뀐다. */
  side: 0 | 1;
  from: 0 | 1;
  name: string;
  x: number;
  z: number;
  /** 뱃머리 방향: 이물은 (cos, -sin) 쪽 (three.js의 rotation.y와 같다) */
  yaw: number;
  cos: number;
  sin: number;
  speed: number;
  /** 키 (-1 우현 ~ 1 좌현)와 돛 (0 ~ 1) */
  rudder: number;
  sail: number;
  /** 키를 직접 잡았다 (이동 명령 중이면 목표로 스스로 간다) */
  manual: boolean;
  /** 병사가 맞서는 뱃전 (1 또는 -1, 배 안의 z) */
  face: 1 | -1;
  homeX: number;
  homeZ: number;
  goalX: number;
  goalZ: number;
  hp: number;
  maxHp: number;
  /** 갈고리로 묶인 배 (-1 = 없음) */
  hook: number;
  /** 갈고리를 던진 쪽: 상대 옆으로 끌려간다 */
  grapples: boolean;
  /** 나란히 붙어 건너갈 수 있다 */
  locked: boolean;
  /** 마지막으로 들이받은 전투 시각 */
  ramAt: number;
  mode: SquadMode;
  /** 돌격·공격 명령을 받았다: 불리해도 붙는다 */
  charge: boolean;
  /** 명령으로 정한 적 배 (-1 = 알아서) */
  focus: number;
  /** 침몰한 전투 시각 (떠 있으면 null) */
  sunkAt: number | null;
  /** 갑판 위 살아 있는 병사 수 (진영별) */
  crew: [number, number];
}

export interface MassShipEvent {
  at: number;
  kind: "hook" | "sunk" | "taken" | "ram" | "rake";
  ship: number;
}

/** 전투 뒤의 배 (명세 순서) */
export interface MassShipFate {
  sunk: boolean;
  side: 0 | 1;
}

export function shipSpecs(names: [string[], string[]]): MassShipSpec[] {
  return names.flatMap((list, side) => list.map((name, cmd) => ({ side: side as 0 | 1, cmd, name, hp: HULL_HP })));
}

/** 진형대로 배를 늘어놓는다. row는 다섯 척씩 나눈 줄. */
function berthOf(formation: FormationKey, i: number, n: number): { x: number; z: number; bow: boolean } {
  const wide = formation === "bang" ? Math.max(1, Math.ceil(n / 2)) : 5;
  const row = Math.floor(i / wide), inRow = Math.min(wide, n - row * wide);
  const off = (i % wide) - (inRow - 1) / 2, far = Math.abs(off);
  // 어린진은 쐐기로 이물을 겨누고, 나머지는 뱃전을 보인다. 학익진은 날개가 앞으로 나온다.
  const bow = formation === "eorin";
  const ahead = formation === "hakik" ? far * 16 : bow ? -far * 16 : 0;
  return { x: off * (bow ? 40 : HULL_LENGTH + 7), z: 78 + row * (bow ? 62 : 32) - ahead, bow };
}

export function createShips(specs: MassShipSpec[], formations: [FormationKey, FormationKey]): MassShip[] {
  const taken: [number, number] = [0, 0];
  return specs.map((q) => {
    const berth = berthOf(formations[q.side], taken[q.side]++, specs.filter((o) => o.side === q.side).length);
    const dir = q.side === 0 ? 1 : -1;
    const x = berth.x * dir, z = Math.min(SEA_HALF_Z, berth.z) * dir;
    const yaw = (q.side === 0 ? 0 : PI) + (berth.bow ? HALF_PI : 0);
    return {
      side: q.side, from: q.side, name: q.name, x, z, yaw, cos: dcos(yaw), sin: dsin(yaw), speed: SHIP_SPEED / 2, rudder: 0, sail: 0.5, manual: false,
      face: -1, homeX: x, homeZ: z, goalX: x, goalZ: z, hp: q.hp, maxHp: q.hp,
      hook: -1, grapples: false, locked: false, ramAt: -99, mode: SQUAD_MODE_AUTO, charge: false, focus: -1, sunkAt: null, crew: [0, 0],
    };
  });
}

/** 실시간 날씨를 받지 못했을 때: 맑고 잔잔한 바다에 seed마다 다른 쪽으로 부는 바람 */
export function calmSea(seed: number): SeaWeather {
  const toward = ((seed >>> 0) % 16) * (PI / 8);
  return { wind: [dcos(toward) * 6, dsin(toward) * 6], current: [0, 0], wave: 0.5, rain: 0, cloud: 20 };
}

/** 비가 오면 화약이 젖고 앞이 흐려진다: 사거리와 장전 시간의 배수 */
export const rainReach = (w: SeaWeather): number => 1 - 0.3 * rainLevel(w);
export const rainReload = (w: SeaWeather): number => 1 + 0.4 * rainLevel(w);
/** 돛과 상관없이 조류에 떠밀리는 비율 (다 떠밀리면 싸움터 끝에 몰린다) */
const DRIFT = 0.25;
/** 전장의 z는 남쪽이다. 떠밀리는 속도 [x, z]. */
const driftOf = (w: SeaWeather): [number, number] => [limit(w.current[0], 2) * DRIFT, -limit(w.current[1], 2) * DRIFT];

// ── 배 안의 좌표 ──────────────────────────────────────────────────────────

export const toLocal = (s: Pick<MassShip, "x" | "z" | "cos" | "sin">, x: number, z: number): [number, number] => {
  const dx = x - s.x, dz = z - s.z;
  return [dx * s.cos - dz * s.sin, dx * s.sin + dz * s.cos];
};
export const toWorld = (s: MassShip, lx: number, lz: number): [number, number] => [s.x + lx * s.cos + lz * s.sin, s.z - lx * s.sin + lz * s.cos];
/** 그쪽을 보게 하는 뱃머리 방향 */
const headingTo = (dx: number, dz: number): number => datan2(-dz, dx);
const limit = (v: number, m: number): number => Math.max(-m, Math.min(m, v));

/** 누른 자리의 배 (없으면 -1) */
export function shipAt(b: MassBattle, x: number, z: number): number {
  return (b.ships ?? []).findIndex((s) => {
    const [lx, lz] = toLocal(s, x, z);
    return s.sunkAt === null && Math.abs(lx) < HULL_LENGTH / 2 + 2 && Math.abs(lz) < SHIP_HALF_Z + 5;
  });
}

// ── 갑판 자리 ─────────────────────────────────────────────────────────────

/** 갑판에서는 대포·투석기를 촘촘히 세운다 */
export const deckGap = (kind: MassKind): number => (isGun(kind) ? 3.4 : kind === KIND_CAVALRY ? 1.8 : 1.25);
export const deckCols = (kind: MassKind, n: number): number =>
  Math.max(1, Math.min(n, Math.floor((SHIP_HALF_X * 2 - 4) / deckGap(kind)), isGun(kind) ? n : Math.max(6, Math.ceil(Math.sqrt(n * 7)))));

/** 배 한 척의 부대 배치: 뱃전에 보병, 그 뒤로 기병·궁병, 맨 뒤에 대포. lf는 배 중심에서 적 쪽으로 잰 앞줄 위치. */
export function deckLayout(specs: MassSquadSpec[], ids: number[]): Map<number, { lf: number; cols: number }> {
  const rank = (k: MassKind): number => (k === KIND_INFANTRY ? 0 : k === KIND_CAVALRY ? 1 : k === KIND_ARCHER ? 2 : 3);
  const out = new Map<number, { lf: number; cols: number }>();
  let lf = SHIP_HALF_Z - 1;
  for (const i of [...ids].sort((a, b) => rank(specs[a]!.kind) - rank(specs[b]!.kind) || a - b)) {
    const { kind, n } = specs[i]!;
    const cols = deckCols(kind, n), gap = deckGap(kind);
    if (isGun(kind)) lf -= 0.8;
    out.set(i, { lf, cols });
    lf -= Math.ceil(n / cols) * gap * 1.1;
  }
  return out;
}

// ── 명령 ─────────────────────────────────────────────────────────────────

/** 해상전의 명령은 배에 내린다 (o.s = 배 번호, -1 = 모든 우리 배). */
export function applyShipOrder(b: MassBattle, o: MassOrder): void {
  const ships = b.ships!;
  const list = ships.filter((s, k) => (o.s === -1 || o.s === k) && s.side === 0 && s.sunkAt === null);
  const mx = list.reduce((n, s) => n + s.x, 0) / (list.length || 1);
  const mz = list.reduce((n, s) => n + s.z, 0) / (list.length || 1);
  for (const ship of list) {
    if (o.c === ORDER_MOVE && typeof o.x === "number" && typeof o.z === "number") {
      ship.mode = SQUAD_MODE_MOVE;
      ship.manual = false;
      ship.goalX = limit(o.x + ship.x - mx, SEA_HALF_X);
      ship.goalZ = limit(o.z + ship.z - mz, SEA_HALF_Z);
    } else if (o.c === ORDER_HELM && typeof o.x === "number" && typeof o.z === "number") {
      ship.mode = SQUAD_MODE_MOVE;
      ship.manual = true;
      ship.rudder = limit(o.x, 1);
      ship.sail = Math.max(0, Math.min(1, o.z));
    } else if (o.c === ORDER_CHARGE) {
      ship.mode = SQUAD_MODE_AUTO;
      ship.charge = true;
    } else if (o.c === ORDER_AUTO) {
      ship.mode = SQUAD_MODE_AUTO;
      ship.charge = false;
      ship.focus = -1;
    } else if (o.c === ORDER_HOLD) {
      ship.mode = SQUAD_MODE_HOLD;
    } else if (o.c === ORDER_RETREAT) {
      ship.mode = SQUAD_MODE_RETREAT;
      ship.goalX = ship.homeX;
      ship.goalZ = ship.from === 0 ? SEA_HALF_Z : -SEA_HALF_Z;
    } else if (o.c === ORDER_ATTACK && typeof o.x === "number" && ships[o.x]?.side === 1) {
      ship.mode = SQUAD_MODE_AUTO;
      ship.charge = false;
      ship.focus = o.x;
    }
  }
}

// ── 한 차례 ───────────────────────────────────────────────────────────────

const dlen = (x: number, z: number): number => Math.sqrt(x * x + z * z);
const other = (side: 0 | 1): 0 | 1 => (1 - side) as 0 | 1;

function kindCount(b: MassBattle, ship: number, side: 0 | 1, match: (kind: MassKind) => boolean): number {
  let n = 0;
  for (const s of b.squads) if (s.ship === ship && s.side === side && match(s.kind)) n += s.alive;
  return n;
}

/** 붙어서 건너가려는 배인가: 보병이 상대의 절반은 되거나, 쏠 병사가 없거나, 돌격 명령을 받았다 */
function wantsBoarding(b: MassBattle, k: number, target: number): boolean {
  const ship = b.ships![k]!;
  if (ship.mode !== SQUAD_MODE_AUTO) return false;
  const infantry = kindCount(b, k, ship.side, (kind) => kind === KIND_INFANTRY);
  if (!infantry) return false;
  return ship.charge || infantry >= b.ships![target]!.crew[other(ship.side)] * 0.5 ||
    kindCount(b, k, ship.side, (kind) => kind === KIND_ARCHER || isGun(kind)) === 0;
}

/** 싸울 적 배 (가라앉거나 빈 배는 빼고, 이미 묶인 배는 뒤로 미룬다) */
export function targetShip(b: MassBattle, k: number): number {
  const ships = b.ships!, ship = ships[k]!;
  const fights = (t: number): boolean => ships[t]!.sunkAt === null && ships[t]!.side !== ship.side && ships[t]!.crew[ships[t]!.side] > 0;
  if (ship.hook >= 0 && fights(ship.hook)) return ship.hook;
  if (ship.focus >= 0 && fights(ship.focus)) return ship.focus;
  let best = -1, bestD = Infinity;
  ships.forEach((e, t) => {
    if (!fights(t)) return;
    const d = dlen(e.x - ship.x, e.z - ship.z) + (e.hook >= 0 ? 60 : 0);
    if (d < bestD) { bestD = d; best = t; }
  });
  return best;
}

/** 배를 옮기고 돌린다. 갑판의 병사와, 그 배를 앞질러 겨눈 화살·포탄도 함께 옮긴다. */
function place(b: MassBattle, k: number, x: number, z: number, yaw: number): void {
  const ship = b.ships![k]!;
  const was = { ...ship };
  ship.x = x;
  ship.z = z;
  ship.yaw = wrapAngle(yaw);
  ship.cos = dcos(ship.yaw);
  ship.sin = dsin(ship.yaw);
  const carry = (px: number, pz: number): [number, number] => toWorld(ship, ...toLocal(was, px, pz));
  for (let i = 0; i < b.count; i += 1) {
    if (b.deck[i] !== k || b.state[i] === STATE_GONE) continue;
    [b.x[i], b.z[i]] = carry(b.x[i]!, b.z[i]!);
    b.yaw[i] = wrapAngle(b.yaw[i]! + ship.yaw - was.yaw);
  }
  for (const a of b.arrows) if (a.active && a.target >= 0 && b.deck[a.target] === k) [a.toX, a.toZ] = carry(a.toX, a.toZ);
  for (const s of b.stones) if (s.active && s.ship === k) [s.toX, s.toZ] = carry(s.toX, s.toZ);
}

/** 알아서 싸우는 배의 뱃길: 가고 싶은 방향(벡터)과 돛 */
function captain(b: MassBattle, k: number, target: number, boards: boolean): { dx: number; dz: number; sail: number } {
  const ship = b.ships![k]!, e = b.ships![target]!;
  const dist = dlen(e.x - ship.x, e.z - ship.z) || 1;
  if (boards && e.hook < 0) {
    // 달아나는 길을 앞질러 옆구리에 붙고, 가까워지면 속력을 맞춘다
    const lead = Math.min(5, dist / 10) * e.speed;
    const [ax, az] = toWorld(e, lead, toLocal(e, ship.x, ship.z)[1] >= 0 ? 11 : -11);
    return { dx: ax - ship.x, dz: az - ship.z, sail: dist > 48 ? 1 : Math.min(1, (e.speed + 3) / SHIP_SPEED) };
  }
  // 뱃전을 보이며 사거리를 지킨다: 멀면 비스듬히 다가가고, 가까우면 비스듬히 벌린다
  const keep = kindCount(b, k, ship.side, isGun) ? SEA_GUN_RANGE * 0.6 : BOW_RANGE * SEA_BOW * 0.7 * rainReach(b.weather);
  const err = limit((dist - keep) / keep, 1);
  const to = headingTo(e.x - ship.x, e.z - ship.z), offset = HALF_PI - err * (err > 0 ? 1.3 : 0.8);
  const left = wrapAngle(to + offset - ship.yaw), right = wrapAngle(to - offset - ship.yaw);
  const want = ship.yaw + (Math.abs(left) < Math.abs(right) ? left : right);
  return { dx: dcos(want), dz: -dsin(want), sail: Math.abs(err) < 0.25 ? 0.7 : 1 };
}

/** 키와 돛을 정하고 한 차례 나아간다 */
function sailShip(b: MassBattle, k: number, target: number, boards: boolean, dt: number): void {
  const ships = b.ships!, ship = ships[k]!;
  const [driftX, driftZ] = driftOf(b.weather);
  if (ship.crew[ship.side] === 0) {
    // 빈 배는 바람과 조류에 떠내려간다
    ship.speed = Math.max(0, ship.speed - BRAKE * dt);
    const [we, wn] = b.weather.wind;
    place(b, k, limit(ship.x + (ship.cos * ship.speed + limit(we, 10) * 0.12 + driftX) * dt, SEA_HALF_X), limit(ship.z - (ship.sin * ship.speed + limit(wn, 10) * 0.12 - driftZ) * dt, SEA_HALF_Z), ship.yaw);
    return;
  }
  const going = !ship.manual && (ship.mode === SQUAD_MODE_MOVE || ship.mode === SQUAD_MODE_RETREAT);
  let course: { dx: number; dz: number; sail: number } | null = null;
  if (going) {
    const dx = ship.goalX - ship.x, dz = ship.goalZ - ship.z, dist = dlen(dx, dz);
    if (dist < 12) ship.mode = SQUAD_MODE_HOLD;
    // 가까운 곳이 옆이나 뒤에 있으면 늦춰서 제자리를 맴돌지 않게 한다
    else course = { dx, dz, sail: dist < 70 && Math.abs(wrapAngle(headingTo(dx, dz) - ship.yaw)) > 0.5 ? 0.15 : Math.min(1, 0.3 + dist / 60) };
  } else if (ship.mode === SQUAD_MODE_AUTO && target >= 0) course = captain(b, k, target, boards);
  if (course) {
    const len = dlen(course.dx, course.dz) || 1;
    let dx = course.dx / len, dz = course.dz / len;
    // 우리 배와 바다 끝을 피한다
    ships.forEach((o, i) => {
      if (i === k || o.sunkAt !== null || (i === target && boards)) return;
      const ox = ship.x - o.x, oz = ship.z - o.z, d = dlen(ox, oz) || 1;
      if (d < 48) { dx += (ox / d) * (1 - d / 48) * 2; dz += (oz / d) * (1 - d / 48) * 2; }
    });
    if (!going) {
      dx -= limit(Math.max(0, Math.abs(ship.x) - SEA_HALF_X + 40) / 20, 2) * (ship.x > 0 ? 1 : -1);
      dz -= limit(Math.max(0, Math.abs(ship.z) - SEA_HALF_Z + 40) / 20, 2) * (ship.z > 0 ? 1 : -1);
    }
    ship.rudder = limit(wrapAngle(headingTo(dx, dz) - ship.yaw) / 0.35, 1);
    ship.sail = course.sail;
  } else if (!ship.manual || ship.mode !== SQUAD_MODE_MOVE) {
    ship.rudder = 0;
    ship.sail = 0;
  }
  const top = SHIP_SPEED * sailFactor(b.weather, ship.cos, ship.sin) * FORMATIONS[b.formation[ship.side]].mods.speed * (0.6 + 0.4 * (ship.hp / ship.maxHp)) * (1 - 0.25 * Math.abs(ship.rudder));
  ship.speed += Math.max(-BRAKE * dt, Math.min(ACCEL * dt, ship.sail * top - ship.speed));
  const yaw = ship.yaw + ship.rudder * TURN * (0.35 + 0.65 * Math.min(1, ship.speed / SHIP_SPEED)) * dt;
  place(b, k, limit(ship.x + (ship.cos * ship.speed + driftX) * dt, SEA_HALF_X), limit(ship.z + (driftZ - ship.sin * ship.speed) * dt, SEA_HALF_Z), yaw);
}

/** 갈고리를 던진 배를 상대 옆에 나란히 끌어당긴다 */
function pullAlongside(b: MassBattle, k: number, dt: number): void {
  const ship = b.ships![k]!, e = b.ships![ship.hook]!;
  const glide = Math.max(0, e.speed - BRAKE * dt);
  e.speed = glide;
  ship.speed = glide;
  place(b, ship.hook, limit(e.x + e.cos * glide * dt, SEA_HALF_X), limit(e.z - e.sin * glide * dt, SEA_HALF_Z), e.yaw);
  const [lx, lz] = toLocal(e, ship.x, ship.z);
  const [gx, gz] = toWorld(e, limit(lx, SHIP_HALF_X * 2 - MIN_OVERLAP - 4), (lz >= 0 ? 1 : -1) * (SHIP_HALF_Z * 2 + SHIP_GAP));
  const along = wrapAngle(e.yaw - ship.yaw);
  const turn = Math.abs(along) <= HALF_PI ? along : wrapAngle(along + PI);
  const dx = gx - ship.x, dz = gz - ship.z, dist = dlen(dx, dz);
  if (ship.locked || (dist < 0.4 && Math.abs(turn) < 0.05)) {
    if (!ship.locked) note(b, "hook", k);
    ship.locked = true;
    e.locked = true;
    place(b, k, gx, gz, ship.yaw + turn);
    return;
  }
  const step = Math.min(1, (6 * dt) / (dist || 1));
  place(b, k, ship.x + dx * step, ship.z + dz * step, ship.yaw + limit(turn, 0.6 * dt));
}

/** 두 선체(가운데 선분)의 가장 가까운 점: 배 안의 x와 떨어진 벡터 */
function nearestHulls(a: MassShip, c: MassShip): { la: number; lc: number; dx: number; dz: number; dist: number } {
  const half = HULL_LENGTH / 2 - HULL_R;
  let la = 0, lc = 0, ax = a.x, az = a.z, cx = c.x, cz = c.z;
  // 번갈아 투영해 좁힌다 (평행이 아니면 몇 번이면 충분하다)
  for (let i = 0; i < 6; i += 1) {
    lc = limit(toLocal(c, ax, az)[0], half);
    [cx, cz] = toWorld(c, lc, 0);
    la = limit(toLocal(a, cx, cz)[0], half);
    [ax, az] = toWorld(a, la, 0);
  }
  return { la, lc, dx: ax - cx, dz: az - cz, dist: dlen(ax - cx, az - cz) };
}

const vel = (s: MassShip): [number, number] => [s.cos * s.speed, -s.sin * s.speed];

/** 이물로 들이받기: 선체와 부딪힌 곳의 병사가 다치고 둘 다 느려진다. 이것만으로는 가라앉지 않는다. */
function ram(b: MassBattle, k: number, t: number, x: number, z: number, closing: number): void {
  const ship = b.ships![k]!, e = b.ships![t]!;
  ship.ramAt = b.time;
  const bruise = (s: MassShip, amount: number): void => {
    s.hp = Math.min(s.hp, Math.max(s.maxHp * 0.1, s.hp - amount));
  };
  bruise(e, closing * 60);
  bruise(ship, closing * 15);
  for (let i = 0; i < b.count; i += 1) {
    if (b.deck[i] === t && b.side[i] === e.side && dlen(b.x[i]! - x, b.z[i]! - z) < 10) applyHurt(b, i, closing * 9);
  }
  ship.speed *= 0.3;
  e.speed *= 0.4;
  note(b, "ram", t);
}

/** 겹친 배를 떼어 놓고, 빠르게 부딪혔으면 충돌 피해를 준다 */
function collide(b: MassBattle): void {
  const ships = b.ships!;
  const shift = (k: number, dx: number, dz: number): void => {
    // 묶인 배는 붙잡힌 쪽을 밀면 던진 쪽이 따라온다
    const root = ships[k]!.grapples ? ships[k]!.hook : k, s = ships[root]!;
    place(b, root, limit(s.x + dx, SEA_HALF_X), limit(s.z + dz, SEA_HALF_Z), s.yaw);
  };
  for (let k = 0; k < ships.length; k += 1) {
    for (let t = k + 1; t < ships.length; t += 1) {
      const a = ships[k]!, c = ships[t]!;
      if (a.sunkAt !== null || c.sunkAt !== null || a.hook === t || dlen(a.x - c.x, a.z - c.z) > HULL_LENGTH) continue;
      const { la, lc, dx, dz, dist } = nearestHulls(a, c);
      if (dist >= HULL_R * 2) continue;
      // 중심선이 엇갈려 지나갔으면 배 중심끼리 밀어낸다
      const far = dist < 0.5, wx = far ? a.x - c.x : dx, wz = far ? a.z - c.z : dz, w = dlen(wx, wz) || 1;
      const ux = w > 1e-3 ? wx / w : 0, uz = w > 1e-3 ? wz / w : 1;
      const [avx, avz] = vel(a), [cvx, cvz] = vel(c);
      const closing = -((avx - cvx) * ux + (avz - cvz) * uz);
      if (a.side !== c.side && closing > RAM_SPEED) {
        // 이물로 부딪힌 쪽이 들이받은 배다. 이물끼리면 서로 들이받는다.
        const x = (a.x + c.x) / 2, z = (a.z + c.z) / 2;
        if (la > 12 && b.time - a.ramAt > 5) ram(b, k, t, x, z, closing);
        if (lc > 12 && b.time - c.ramAt > 5) ram(b, t, k, x, z, closing);
      }
      const push = (HULL_R * 2 - dist) / 2;
      a.speed *= 0.96;
      c.speed *= 0.96;
      shift(k, ux * push, uz * push);
      shift(t, -ux * push, -uz * push);
    }
  }
}

export function countCrews(b: MassBattle): void {
  for (const s of b.ships!) s.crew = [0, 0];
  for (let i = 0; i < b.count; i += 1) {
    if (b.state[i]! < STATE_DYING) b.ships![b.deck[i]!]!.crew[b.side[i]! as 0 | 1] += 1;
  }
}

function note(b: MassBattle, kind: MassShipEvent["kind"], ship: number): void {
  b.shipEvents.push({ at: b.time, kind, ship });
}

/** 침몰·점령을 정하고, 배를 몰고, 부대 중심을 갑판에 맞춘다. updateSquads 대신 부른다. */
export function updateShips(b: MassBattle, dt: number): void {
  const ships = b.ships!;
  countCrews(b);
  ships.forEach((ship, k) => {
    if (ship.sunkAt !== null) return;
    if (ship.hp <= 0) {
      ship.sunkAt = b.time;
      note(b, "sunk", k);
      for (let i = 0; i < b.count; i += 1) if (b.deck[i] === k) applyHurt(b, i, Infinity);
      ship.crew = [0, 0];
      return;
    }
    const foe = other(ship.side);
    if (ship.crew[ship.side] === 0 && ship.crew[foe] > 0) {
      let boarders = false;
      for (let i = 0; i < b.count && !boarders; i += 1) {
        boarders = b.deck[i] === k && b.side[i] === foe && b.kind[i] === KIND_INFANTRY && b.state[i]! < STATE_DYING;
      }
      if (boarders) {
        ship.side = foe;
        ship.focus = -1;
        note(b, "taken", k);
      }
    }
  });

  // 배를 잃은 부대는 병사가 올라가 있는 배를 자기 배로 삼는다
  for (const s of b.squads) {
    if (s.alive <= 0) continue;
    const own = ships[s.ship]!;
    if (own.sunkAt === null && own.side === s.side) continue;
    const m = s.members.find((i) => b.state[i]! < STATE_DYING);
    if (m !== undefined) s.ship = b.deck[m]!;
  }

  // 갈고리 풀기: 상대가 가라앉았거나 비었거나, 점령이 끝나고 건너갔던 병사가 모두 돌아왔을 때
  ships.forEach((ship, k) => {
    if (ship.hook < 0) return;
    const p = ships[ship.hook]!;
    const away = (at: number, home: number): boolean => {
      for (let i = 0; i < b.count; i += 1) {
        if (b.deck[i] === at && b.state[i]! < STATE_DYING && b.squads[b.squad[i]!]!.ship === home) return true;
      }
      return false;
    };
    // 쏘는 병사만 남아 빈 배를 점령할 수 없으면 갈고리를 푼다
    const emptied = p.side !== ship.side && p.crew[0] + p.crew[1] === 0 && !kindCount(b, k, ship.side, (kind) => kind === KIND_INFANTRY);
    const freed = ship.sunkAt !== null || p.sunkAt !== null || emptied || (p.side === ship.side && !away(ship.hook, k) && !away(k, ship.hook));
    if (freed) for (const s of [p, ship]) Object.assign(s, { hook: -1, grapples: false, locked: false });
  });

  const target = ships.map((ship, k) => (ship.sunkAt === null && ship.crew[ship.side] > 0 ? targetShip(b, k) : -1));
  const boards = target.map((t, k) => t >= 0 && wantsBoarding(b, k, t));
  ships.forEach((ship, k) => {
    if (ship.sunkAt === null && ship.hook < 0) sailShip(b, k, target[k]!, boards[k]!, dt);
    else if (ship.sunkAt === null && ship.grapples) pullAlongside(b, k, dt);
  });
  collide(b);
  // 동시에 닿았을 때 늘 같은 편이 먼저 던지지 않게 차례를 번갈아 바꾼다
  const order = ships.map((_, k) => k);
  if (b.tick & 1) order.reverse();
  order.forEach((k) => {
    const ship = ships[k]!;
    const t = target[k]!, e = ships[t];
    if (!boards[k] || !e || ship.hook >= 0 || e.hook >= 0) return;
    const { dist } = nearestHulls(ship, e), [vx, vz] = vel(ship), [ex, ez] = vel(e);
    if (dist > SHIP_HALF_Z * 2 + GRAPPLE_GAP || dlen(vx - ex, vz - ez) > GRAPPLE_SPEED) return;
    ship.hook = t;
    ship.grapples = true;
    e.hook = k;
  });

  for (const s of b.squads) {
    if (s.alive <= 0) continue;
    const ship = ships[s.ship]!, foe = ships[target[s.ship]!];
    s.mode = ship.mode;
    // 적이 반대쪽 뱃전으로 넘어가면 갑판의 대열도 돌아선다
    if (foe) {
      const lz = toLocal(ship, foe.x, foe.z)[1];
      if (Math.abs(lz) > 9) ship.face = lz > 0 ? 1 : -1;
    }
    setYaw(s, ship.yaw + (ship.face > 0 ? 0 : PI));
    // 붙은 배로 건너가는 보병은 대열 자리도 적 갑판으로 옮긴다
    const over = ship.locked && ships[ship.hook]!.side !== s.side && s.kind === KIND_INFANTRY && boards[s.ship] ? ships[ship.hook]! : ship;
    [s.cx, s.cz] = toWorld(over, 0, over === ship ? s.berth * ship.face : 0);
    s.target = nearestSquad(b, s, target[s.ship]!);
  }
}

/** 쏠 적 부대: 마주한 배에 탄 부대 먼저, 그다음 가까운 부대 */
function nearestSquad(b: MassBattle, s: MassSquad, ship: number): number {
  let best = -1, bestD = Infinity;
  b.squads.forEach((e, ei) => {
    if (e.side === s.side || e.alive <= 0) return;
    const d = dlen(e.ax - s.cx, e.az - s.cz) + (e.ship === ship ? 0 : 40);
    if (d < bestD) { bestD = d; best = ei; }
  });
  return best;
}

/** 두 병사가 맞붙을 수 있나 (같은 갑판이거나 나란히 묶인 배) */
export function sameFight(b: MassBattle, i: number, j: number): boolean {
  const a = b.deck[i]!, c = b.deck[j]!;
  return a === c || (b.ships![a]!.locked && b.ships![a]!.hook === c);
}

/** 대포가 그쪽으로 쏠 수 있나 (뱃전 쪽만) */
export function bears(b: MassBattle, i: number, x: number, z: number): boolean {
  const ship = b.ships![b.deck[i]!]!;
  const [lx, lz] = toLocal(ship, x, z);
  return Math.abs(lx) <= Math.abs(lz) * BROADSIDE;
}

/** 대포가 겨눌 배. 우리 병사가 올라가 싸우는 배는 쏘지 않는다. */
export function cannonTarget(b: MassBattle, i: number): number {
  const ships = b.ships!, side = b.side[i]! as 0 | 1;
  const x = b.x[i]!, z = b.z[i]!;
  let best = -1, bestD = Infinity;
  const mine = targetShip(b, b.squads[b.squad[i]!]!.ship);
  ships.forEach((e, k) => {
    if (e.sunkAt !== null || e.side === side || e.crew[e.side] === 0 || e.crew[side] > 0) return;
    const d = dlen(e.x - x, e.z - z);
    if (d > SEA_GUN_RANGE * rainReach(b.weather) || d < GUN[KIND_CANNON].min || !bears(b, i, e.x, e.z)) return;
    const score = k === mine ? d - 100 : d;
    if (score < bestD) { bestD = score; best = k; }
  });
  return best;
}

/** 대포가 겨눌 자리: 마주 보는 뱃전의 한 곳 */
export function hullAim(b: MassBattle, i: number, k: number): [number, number] {
  const e = b.ships![k]!;
  return toWorld(e, limit(toLocal(e, b.x[i]!, b.z[i]!)[0], SHIP_HALF_X * 0.8), 0);
}

/** 쏘는 배와 맞는 배가 빠를수록, 멀수록, 파도가 높을수록 빗나간다 (겨눈 자리에서 흩어지는 너비) */
export function seaSpread(b: MassBattle, i: number, k: number, gun: boolean): number {
  const own = b.ships![b.deck[i]!]!, e = b.ships![k]!;
  if (own.hook === k || own === e) return gun ? 5 : 1.2;
  const wide = gun ? 6 + dlen(e.x - own.x, e.z - own.z) * 0.06 + e.speed * 1.5 + own.speed * 0.6 : 1.2 + e.speed * 0.25 + own.speed * 0.12;
  return wide * (1 + 0.5 * waveLevel(b.weather));
}

/** 대포알이 떨어진 배의 선체를 깎는다. 맞았으면 true. */
export function hitHull(b: MassBattle, stone: MassStone, amount: number): boolean {
  const { side } = stone;
  for (const [k, ship] of b.ships!.entries()) {
    if (ship.sunkAt !== null || ship.side === side || ship.crew[side] > 0) continue;
    const [lx, lz] = toLocal(ship, stone.toX, stone.toZ);
    if (Math.abs(lx) > SHIP_HALF_X + 1 || Math.abs(lz) > SHIP_HALF_Z + 1) continue;
    const [fx, fz] = toLocal(ship, stone.fromX, stone.fromZ);
    const rake = Math.abs(fx) > Math.abs(fz) * BROADSIDE;
    ship.hp = Math.max(0, ship.hp - amount * (rake ? RAKE : 1));
    if (rake && !b.shipEvents.some((v) => v.kind === "rake" && v.ship === k && b.time - v.at < 12)) note(b, "rake", k);
    return true;
  }
  return false;
}

const EDGE_X = SHIP_HALF_X - 0.7;
const EDGE_Z = SHIP_HALF_Z - 0.5;

/** 갑판 밖으로 나가지 않게 자리를 고친다. 묶인 배로는 보병만, 뱃전이 겹친 곳에서 건너간다. */
export function keepOnDeck(b: MassBattle, i: number, nx: number, nz: number): [number, number] {
  const ships = b.ships!, ship = ships[b.deck[i]!]!;
  const s = b.squads[b.squad[i]!]!;
  const [lx, lz] = toLocal(ship, nx, nz);
  if (ship.locked && b.kind[i] === KIND_INFANTRY && (s.mode === SQUAD_MODE_AUTO || b.deck[i] !== s.ship)) {
    const p = ships[ship.hook]!;
    const [px, pz] = toLocal(ship, p.x, p.z);
    const dir = pz > 0 ? 1 : -1, rail = dir * EDGE_Z;
    if ((lz - rail) * dir > 0) {
      const lo = Math.max(0, px) - EDGE_X, hi = Math.min(0, px) + EDGE_X;
      if (lx < lo || lx > hi) return toWorld(ship, limit(lx + (lx < lo ? 0.2 : -0.2), EDGE_X), rail);
      if ((lz - (pz - dir * EDGE_Z)) * dir < 0) return [nx, nz];
      b.deck[i] = ship.hook;
    }
  }
  const at = ships[b.deck[i]!]!;
  const [ax, az] = toLocal(at, nx, nz);
  return toWorld(at, limit(ax, EDGE_X), limit(az, EDGE_Z));
}

/** 전투 뒤의 배. 진 쪽의 빈 배는 이긴 쪽에 보병이 남아 있으면 점령한다. 묶인 채 퇴각해도 배를 빼앗긴다. */
export function shipFates(b: MassBattle): MassShipFate[] {
  const winner = b.winner;
  return b.ships!.map((ship) => {
    const sunk = ship.sunkAt !== null || ship.hp <= 0;
    if (sunk || winner === null || winner === "draw" || ship.side === winner) return { sunk, side: ship.side };
    const infantry = b.squads.some((s) => s.side === winner && s.kind === KIND_INFANTRY && s.alive > 0);
    const fled = b.aliveBySide[ship.side] > 0;
    return { sunk, side: infantry && (!fled || (b.tick < b.maxTicks && ship.hook >= 0)) ? winner : ship.from };
  });
}

/** 결과 창에 보여 줄 배 소식 (0번 진영 기준) */
export function shipNews(specs: readonly MassShipSpec[], fates: readonly MassShipFate[]): string[] {
  const count = (side: 0 | 1, sunk: boolean): number =>
    specs.filter((q, i) => q.side === side && (sunk ? fates[i]!.sunk : !fates[i]!.sunk && fates[i]!.side !== side)).length;
  return ([
    [count(1, true), "적 군선", "침몰시킴"], [count(1, false), "적 군선", "점령"],
    [count(0, true), "우리 군선", "침몰"], [count(0, false), "우리 군선", "빼앗김"],
  ] as const).flatMap(([n, who, what]) => (n ? [`${who} ${n}척 ${what}`] : []));
}
