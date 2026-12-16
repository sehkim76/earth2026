// 대규모 부대 전투 시제품 — 병사 수천 명의 결정적 시뮬레이션.
// 부대(squad)가 목표를 정하고, 병사는 대열 자리 → 가까운 적 → 근접·사격 순으로 움직인다.
// 순수 TypeScript (three.js·React 없음). 같은 seed면 같은 결과라 나중에 서버 판정으로 옮길 수 있다.
// 상성은 오토배틀과 같다: 보병 > 궁병 > 기병 > 공성(투석기) > 보병 (우위면 피해 +30%).

export const KIND_INFANTRY = 0;
export const KIND_ARCHER = 1;
export const KIND_CAVALRY = 2;
export const KIND_SIEGE = 3;
export type MassKind = 0 | 1 | 2 | 3;

export const STATE_MARCH = 0;
export const STATE_FIGHT = 1;
export const STATE_DYING = 2;
export const STATE_GONE = 3;

/** 쓰러진 뒤 사라지기까지 (s) */
export const DEATH_SECONDS = 3.5;

interface KindStats {
  hp: number;
  dmg: number;
  /** 근접 공격 간격 (s) */
  cooldown: number;
  speed: number;
  reach: number;
  radius: number;
}

const STATS: Readonly<Record<MassKind, KindStats>> = {
  [KIND_INFANTRY]: { hp: 100, dmg: 13, cooldown: 1.0, speed: 2.4, reach: 1.25, radius: 0.5 },
  [KIND_ARCHER]: { hp: 70, dmg: 6, cooldown: 1.2, speed: 2.2, reach: 1.2, radius: 0.45 },
  [KIND_CAVALRY]: { hp: 150, dmg: 16, cooldown: 1.1, speed: 5.2, reach: 1.7, radius: 0.85 },
  // 투석기 (수레 + 사수). 근접은 거의 못 하고 멀리서 돌을 던진다.
  [KIND_SIEGE]: { hp: 320, dmg: 3, cooldown: 1.5, speed: 1.3, reach: 1.8, radius: 1.4 },
};
/** 투석기 사거리(최소·최대)·장전 시간·피해·폭발 반경·돌 속도 */
const SIEGE_MIN = 10;
const SIEGE_RANGE = 58;
const SIEGE_COOLDOWN = 5.5;
const STONE_DMG = 34;
const STONE_SPLASH = 2.8;
const STONE_SPEED = 22;
/** 궁병 사거리·사격 간격·화살 피해·화살 속도 */
const BOW_RANGE = 30;
const BOW_COOLDOWN = 2.4;
const ARROW_DMG = 12;
const ARROW_SPEED = 32;
/** 기병 첫 돌격 피해 배수 */
const CHARGE_MULT = 2.2;
/** 근처 적을 쫓아가는 거리 */
const ENGAGE_RADIUS = 9;
const CELL = 2;
const FIELD_HALF = 160;
const GRID_W = Math.ceil((FIELD_HALF * 2) / CELL);

function counterMult(atk: MassKind, def: MassKind): number {
  const wins = (atk === KIND_INFANTRY && def === KIND_ARCHER) ||
    (atk === KIND_ARCHER && def === KIND_CAVALRY) ||
    (atk === KIND_CAVALRY && def === KIND_SIEGE) ||
    (atk === KIND_SIEGE && def === KIND_INFANTRY);
  return wins ? 1.3 : 1;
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

export interface MassSquad {
  side: 0 | 1;
  kind: MassKind;
  /** 대열 중심과 진행 방향 */
  cx: number;
  cz: number;
  yaw: number;
  alive: number;
  target: number;
  members: number[];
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
}

/** 투석기 돌. 떨어진 자리 반경 안의 적이 모두 피해를 입는다. */
export interface MassStone {
  active: boolean;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  t: number;
  duration: number;
  side: 0 | 1;
}

/** 돌이 떨어진 자리 (연출용, 최근 것부터 덮어쓴다) */
export interface MassImpact {
  x: number;
  z: number;
  at: number;
}

export interface MassArmy {
  infantry: number;
  archer: number;
  cavalry: number;
  /** 투석기 대수 */
  siege: number;
}

export interface MassBattle {
  count: number;
  time: number;
  winner: 0 | 1 | null;
  squads: MassSquad[];
  arrows: MassArrow[];
  stones: MassStone[];
  impacts: MassImpact[];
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
  side: Uint8Array;
  state: Uint8Array;
  charged: Uint8Array;
  squad: Uint16Array;
  target: Int32Array;
  aliveBySide: [number, number];
  frame: number;
  rng: () => number;
  /** 공간 격자 (칸별 첫 병사 → 다음 병사) */
  cellHead: Int32Array;
  cellNext: Int32Array;
}

const SPACING = 1.25;

function squadSizes(army: MassArmy): Array<{ kind: MassKind; n: number; lane: number; rank: number }> {
  const out: Array<{ kind: MassKind; n: number; lane: number; rank: number }> = [];
  const split = (n: number, parts: number): number[] =>
    Array.from({ length: parts }, (_, i) => Math.floor(n / parts) + (i < n % parts ? 1 : 0));
  // 보병 두 부대가 앞 중앙, 궁병 두 부대가 그 뒤, 기병은 양 날개
  split(army.infantry, 2).forEach((n, i) => out.push({ kind: KIND_INFANTRY, n, lane: i === 0 ? -1 : 1, rank: 0 }));
  split(army.archer, 2).forEach((n, i) => out.push({ kind: KIND_ARCHER, n, lane: i === 0 ? -1 : 1, rank: 1 }));
  split(army.cavalry, 2).forEach((n, i) => out.push({ kind: KIND_CAVALRY, n, lane: i === 0 ? -3 : 3, rank: 0 }));
  if (army.siege > 0) out.push({ kind: KIND_SIEGE, n: army.siege, lane: 0, rank: 2 });
  return out.filter((s) => s.n > 0);
}

export function createMassBattle(armies: [MassArmy, MassArmy], seed: number): MassBattle {
  const plans = armies.map(squadSizes);
  const count = plans.flat().reduce((sum, s) => sum + s.n, 0);
  const b: MassBattle = {
    count,
    time: 0,
    winner: null,
    squads: [],
    arrows: [],
    stones: [],
    impacts: [],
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
    side: new Uint8Array(count),
    state: new Uint8Array(count),
    charged: new Uint8Array(count),
    squad: new Uint16Array(count),
    target: new Int32Array(count).fill(-1),
    aliveBySide: [0, 0],
    frame: 0,
    rng: makeRng(seed),
    cellHead: new Int32Array(GRID_W * GRID_W),
    cellNext: new Int32Array(count),
  };
  let i = 0;
  plans.forEach((plan, sideIdx) => {
    const side = sideIdx as 0 | 1;
    const dir = side === 0 ? -1 : 1; // 0번 진영은 +Z에서 -Z로 진격
    const yaw = side === 0 ? Math.PI : 0;
    for (const p of plan) {
      const cols = p.kind === KIND_SIEGE ? Math.min(p.n, 12) : Math.max(4, Math.ceil(Math.sqrt(p.n * 2.2)));
      const gap = SPACING * (p.kind === KIND_CAVALRY ? 1.5 : p.kind === KIND_SIEGE ? 4.2 : 1);
      const width = cols * gap;
      const squad: MassSquad = {
        side, kind: p.kind,
        cx: p.lane * (width * 0.5 + 3),
        cz: -dir * (34 + p.rank * 14),
        yaw, alive: p.n, target: -1, members: [],
      };
      const si = b.squads.push(squad) - 1;
      for (let k = 0; k < p.n; k += 1, i += 1) {
        const col = k % cols;
        const row = Math.floor(k / cols);
        b.slotX[i] = (col - (cols - 1) / 2) * gap + (b.rng() - 0.5) * 0.3;
        b.slotZ[i] = -row * gap * 1.1 + (b.rng() - 0.5) * 0.3;
        b.kind[i] = p.kind;
        b.side[i] = side;
        b.squad[i] = si;
        b.hp[i] = STATS[p.kind].hp;
        b.phase[i] = b.rng() * Math.PI * 2;
        b.cooldown[i] = b.rng() * STATS[p.kind].cooldown;
        const [wx, wz] = slotWorld(squad, b.slotX[i], b.slotZ[i]);
        b.x[i] = wx;
        b.z[i] = wz;
        b.yaw[i] = yaw;
        squad.members.push(i);
      }
      b.aliveBySide[side] += p.n;
    }
  });
  return b;
}

/** 대열 자리 (부대 중심 기준, 부대 진행 방향으로 회전) */
function slotWorld(s: MassSquad, sx: number, sz: number): [number, number] {
  const c = Math.cos(s.yaw), n = Math.sin(s.yaw);
  return [s.cx + sx * c + sz * n, s.cz - sx * n + sz * c];
}

function cellOf(x: number, z: number): number {
  const cx = Math.min(GRID_W - 1, Math.max(0, Math.floor((x + FIELD_HALF) / CELL)));
  const cz = Math.min(GRID_W - 1, Math.max(0, Math.floor((z + FIELD_HALF) / CELL)));
  return cz * GRID_W + cx;
}

function rebuildGrid(b: MassBattle): void {
  b.cellHead.fill(-1);
  for (let i = 0; i < b.count; i += 1) {
    if (b.state[i] >= STATE_DYING) continue;
    const c = cellOf(b.x[i]!, b.z[i]!);
    b.cellNext[i] = b.cellHead[c]!;
    b.cellHead[c] = i;
  }
}

/** 반경 안의 가장 가까운 적 (격자 탐색) */
function nearestEnemy(b: MassBattle, i: number, radius: number): number {
  const x = b.x[i]!, z = b.z[i]!, side = b.side[i]!;
  const r = Math.ceil(radius / CELL);
  const gx = Math.floor((x + FIELD_HALF) / CELL), gz = Math.floor((z + FIELD_HALF) / CELL);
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
        if (d < bestD) { bestD = d; best = j; }
      }
    }
  }
  return best;
}

function hurt(b: MassBattle, victim: number, amount: number): void {
  if (b.state[victim]! >= STATE_DYING) return;
  b.hp[victim] = b.hp[victim]! - amount;
  if (b.hp[victim]! > 0) return;
  b.state[victim] = STATE_DYING;
  b.deathT[victim] = 0;
  b.squads[b.squad[victim]!]!.alive -= 1;
  b.aliveBySide[b.side[victim]! as 0 | 1] -= 1;
}

/** 활을 당기고 놓기까지, 투석기 팔이 정점에 오르기까지 (s). 그동안 화살·돌은 손·바구니에 있다. */
export const ARROW_RELEASE = 0.12;
export const STONE_RELEASE = 0.26;

/** 돌 던지기 (지점 지정). 나머지 계산은 stepMassBattle·stepProjectiles가 한다. */
export function launchStone(b: MassBattle, from: number, toX: number, toZ: number): void {
  let stone = b.stones.find((a) => !a.active);
  if (!stone) {
    stone = { active: false, fromX: 0, fromZ: 0, toX: 0, toZ: 0, t: 0, duration: 1, side: 0 };
    b.stones.push(stone);
  }
  stone.active = true;
  stone.fromX = b.x[from]!;
  stone.fromZ = b.z[from]!;
  stone.toX = toX;
  stone.toZ = toZ;
  stone.t = -STONE_RELEASE;
  stone.duration = Math.max(1, Math.hypot(toX - stone.fromX, toZ - stone.fromZ) / STONE_SPEED);
  stone.side = b.side[from]! as 0 | 1;
}

function hurl(b: MassBattle, from: number, target: number): void {
  const spread = 3;
  launchStone(b, from, b.x[target]! + (b.rng() - 0.5) * spread, b.z[target]! + (b.rng() - 0.5) * spread);
}

function land(b: MassBattle, stone: MassStone): void {
  const r = Math.ceil(STONE_SPLASH / CELL);
  const gx = Math.floor((stone.toX + FIELD_HALF) / CELL), gz = Math.floor((stone.toZ + FIELD_HALF) / CELL);
  for (let dz = -r; dz <= r; dz += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      const cx = gx + dx, cz = gz + dz;
      if (cx < 0 || cz < 0 || cx >= GRID_W || cz >= GRID_W) continue;
      for (let j = b.cellHead[cz * GRID_W + cx]!; j !== -1; j = b.cellNext[j]!) {
        if (b.side[j] === stone.side) continue;
        const d = Math.hypot(b.x[j]! - stone.toX, b.z[j]! - stone.toZ);
        if (d > STONE_SPLASH) continue;
        hurt(b, j, STONE_DMG * (1 - (d / STONE_SPLASH) * 0.6) * counterMult(KIND_SIEGE, b.kind[j]! as MassKind));
      }
    }
  }
  b.impacts.push({ x: stone.toX, z: stone.toZ, at: b.time });
  if (b.impacts.length > 64) b.impacts.shift();
}

/** 화살 쏘기. target이 -1이면 맞히지 않는다 (연출용). */
export function launchArrow(b: MassBattle, from: number, toX: number, toZ: number, target: number): void {
  let arrow = b.arrows.find((a) => !a.active);
  if (!arrow) {
    arrow = { active: false, fromX: 0, fromZ: 0, toX: 0, toZ: 0, t: 0, duration: 1, target: -1, side: 0 };
    b.arrows.push(arrow);
  }
  arrow.active = true;
  arrow.fromX = b.x[from]!;
  arrow.fromZ = b.z[from]!;
  arrow.toX = toX;
  arrow.toZ = toZ;
  arrow.t = -ARROW_RELEASE;
  arrow.duration = Math.max(0.4, Math.hypot(toX - arrow.fromX, toZ - arrow.fromZ) / ARROW_SPEED);
  arrow.target = target;
  arrow.side = b.side[from]! as 0 | 1;
}

function fire(b: MassBattle, from: number, target: number): void {
  const spread = 1.2;
  launchArrow(b, from, b.x[target]! + (b.rng() - 0.5) * spread, b.z[target]! + (b.rng() - 0.5) * spread, target);
}

function advanceProjectiles(b: MassBattle, dt: number): void {
  for (const a of b.arrows) {
    if (!a.active) continue;
    a.t += dt;
    if (a.t < a.duration) continue;
    a.active = false;
    const t = a.target;
    if (t >= 0 && b.state[t]! < STATE_DYING && Math.hypot(b.x[t]! - a.toX, b.z[t]! - a.toZ) < 1.4) {
      hurt(b, t, ARROW_DMG * counterMult(KIND_ARCHER, b.kind[t]! as MassKind) * (0.8 + b.rng() * 0.4));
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

/** 병사는 움직이지 않고 화살·돌만 진행한다 (병종 보기 연출용). */
export function stepProjectiles(b: MassBattle, dt: number): void {
  b.time += dt;
  rebuildGrid(b);
  advanceProjectiles(b, dt);
}

/** 부대 목표: 가장 가까운 적 부대 (기병은 궁병을 피하고 보병을 노린다) */
function updateSquads(b: MassBattle, dt: number): void {
  for (const s of b.squads) {
    if (s.alive <= 0) continue;
    let best = -1, bestD = Infinity;
    b.squads.forEach((e, ei) => {
      if (e.side === s.side || e.alive <= 0) return;
      let d = Math.hypot(e.cx - s.cx, e.cz - s.cz);
      if (s.kind === KIND_CAVALRY && e.kind === KIND_ARCHER) d *= 1.8;
      if (s.kind === KIND_CAVALRY && e.kind === KIND_SIEGE) d *= 0.6;
      if (s.kind === KIND_SIEGE && e.kind === KIND_INFANTRY) d *= 0.8;
      if (s.kind === KIND_INFANTRY && e.kind === KIND_ARCHER) d *= 0.8;
      if (d < bestD) { bestD = d; best = ei; }
    });
    s.target = best;
    if (best < 0) continue;
    const e = b.squads[best]!;
    const dx = e.cx - s.cx, dz = e.cz - s.cz;
    const dist = Math.hypot(dx, dz) || 1;
    // 궁병은 사거리 끝에서 멈추고, 근접 부대는 맞닿을 때까지 전진한다
    const stopAt = s.kind === KIND_ARCHER ? BOW_RANGE * 0.85 : s.kind === KIND_SIEGE ? SIEGE_RANGE * 0.8 : 0;
    const want = Math.atan2(dx, dz);
    let turn = want - s.yaw;
    while (turn > Math.PI) turn -= Math.PI * 2;
    while (turn < -Math.PI) turn += Math.PI * 2;
    s.yaw += Math.max(-dt * 0.8, Math.min(dt * 0.8, turn));
    if (dist > stopAt) {
      const step = Math.min(dist - stopAt, STATS[s.kind].speed * 0.92 * dt);
      s.cx += (dx / dist) * step;
      s.cz += (dz / dist) * step;
    }
  }
}

export function stepMassBattle(b: MassBattle, dt: number): void {
  if (b.winner !== null) {
    // 끝난 뒤에도 쓰러지는 연출은 이어간다
    for (let i = 0; i < b.count; i += 1) {
      if (b.state[i] === STATE_DYING && (b.deathT[i] = b.deathT[i]! + dt) > DEATH_SECONDS) b.state[i] = STATE_GONE;
    }
    return;
  }
  b.time += dt;
  b.frame += 1;
  updateSquads(b, dt);
  rebuildGrid(b);
  const lane = b.frame & 3; // 표적 탐색은 4묶음으로 나눠 번갈아 한다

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
    b.cooldown[i] = b.cooldown[i]! - dt;
    b.swing[i] = b.swing[i]! + dt;
    let tgt = b.target[i]!;
    if (tgt >= 0 && b.state[tgt]! >= STATE_DYING) tgt = -1;
    const x = b.x[i]!, z = b.z[i]!;

    if ((i & 3) === lane || tgt < 0) {
      if ((i & 3) === lane) tgt = nearestEnemy(b, i, kind === KIND_ARCHER ? 5 : ENGAGE_RADIUS);
      if (kind === KIND_SIEGE && (i & 3) === lane) {
        // 투석기: 너무 가까운 적은 버리고 목표 부대에서 사거리 안의 병사를 고른다
        if (tgt >= 0 && Math.hypot(b.x[tgt]! - x, b.z[tgt]! - z) < SIEGE_MIN) tgt = -1;
        const s = b.squads[b.squad[i]!]!;
        const enemy = s.target >= 0 ? b.squads[s.target] : undefined;
        if (tgt < 0 && enemy && enemy.alive > 0) {
          for (let tries = 0; tries < 4; tries += 1) {
            const j = enemy.members[Math.floor(b.rng() * enemy.members.length)]!;
            const d = Math.hypot(b.x[j]! - x, b.z[j]! - z);
            if (b.state[j]! < STATE_DYING && d <= SIEGE_RANGE && d >= SIEGE_MIN) { tgt = j; break; }
          }
        }
      }
      if (tgt < 0 && kind === KIND_ARCHER && (i & 3) === lane) {
        // 궁병: 목표 부대에서 사거리 안의 병사를 하나 고른다
        const s = b.squads[b.squad[i]!]!;
        const enemy = s.target >= 0 ? b.squads[s.target] : undefined;
        if (enemy && enemy.alive > 0) {
          for (let tries = 0; tries < 4; tries += 1) {
            const j = enemy.members[Math.floor(b.rng() * enemy.members.length)]!;
            if (b.state[j]! < STATE_DYING && Math.hypot(b.x[j]! - x, b.z[j]! - z) <= BOW_RANGE) { tgt = j; break; }
          }
        }
      }
    }
    b.target[i] = tgt;

    let mx = 0, mz = 0;
    let speed = stats.speed;
    b.state[i] = STATE_MARCH;
    if (tgt >= 0) {
      const ex = b.x[tgt]! - x, ez = b.z[tgt]! - z;
      const d = Math.hypot(ex, ez) || 1e-3;
      const reach = stats.reach + STATS[b.kind[tgt]! as MassKind].radius * 0.5;
      if (kind === KIND_SIEGE && d >= SIEGE_MIN) {
        b.state[i] = STATE_FIGHT;
        const want = Math.atan2(ex, ez);
        let turn = want - b.yaw[i]!;
        while (turn > Math.PI) turn -= Math.PI * 2;
        while (turn < -Math.PI) turn += Math.PI * 2;
        b.yaw[i] = b.yaw[i]! + Math.max(-dt * 0.9, Math.min(dt * 0.9, turn));
        if (b.cooldown[i]! <= 0 && Math.abs(turn) < 0.2) {
          hurl(b, i, tgt);
          b.cooldown[i] = SIEGE_COOLDOWN * (0.9 + b.rng() * 0.2);
          b.swing[i] = 0;
        }
      } else if (kind === KIND_ARCHER && d > reach + 1.5) {
        // 사격
        b.yaw[i] = Math.atan2(ex, ez);
        b.state[i] = STATE_FIGHT;
        if (b.cooldown[i]! <= 0) {
          fire(b, i, tgt);
          b.cooldown[i] = BOW_COOLDOWN * (0.85 + b.rng() * 0.3);
          b.swing[i] = 0;
        }
      } else if (d <= reach) {
        b.yaw[i] = Math.atan2(ex, ez);
        b.state[i] = STATE_FIGHT;
        if (b.cooldown[i]! <= 0) {
          let dmg = stats.dmg * counterMult(kind, b.kind[tgt]! as MassKind) * (0.8 + b.rng() * 0.4);
          if (kind === KIND_CAVALRY && !b.charged[i]) { dmg *= CHARGE_MULT; b.charged[i] = 1; }
          hurt(b, tgt, dmg);
          b.cooldown[i] = stats.cooldown * (0.85 + b.rng() * 0.3);
          b.swing[i] = 0;
        }
      } else {
        mx = ex / d; mz = ez / d;
      }
    } else {
      // 대열 자리로
      const s = b.squads[b.squad[i]!]!;
      const [wx, wz] = slotWorld(s, b.slotX[i]!, b.slotZ[i]!);
      const fx = wx - x, fz = wz - z;
      const d = Math.hypot(fx, fz);
      if (d > 0.15) {
        mx = fx / d; mz = fz / d;
        speed = Math.min(stats.speed * 1.15, d * 3);
      } else {
        b.yaw[i] = s.yaw;
      }
    }

    // 겹침 밀어내기 (같은 칸·이웃 칸 몇 명만)
    let px = 0, pz = 0;
    const gx = Math.floor((x + FIELD_HALF) / CELL), gz = Math.floor((z + FIELD_HALF) / CELL);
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

    if (mx !== 0 || mz !== 0) {
      b.x[i] = x + mx * speed * dt;
      b.z[i] = z + mz * speed * dt;
      b.yaw[i] = Math.atan2(mx, mz);
      b.phase[i] = b.phase[i]! + dt * speed * (kind === KIND_CAVALRY ? 2.2 : kind === KIND_SIEGE ? 1.6 : 4.2);
    }
    b.x[i] = b.x[i]! + px * 0.5;
    b.z[i] = b.z[i]! + pz * 0.5;
  }

  advanceProjectiles(b, dt);

  // 부대 중심은 싸우는 병사들 쪽으로 따라간다 (흩어진 대열이 다시 모이는 기준점)
  if ((b.frame & 15) === 0) {
    for (const s of b.squads) {
      s.members = s.members.filter((m) => b.state[m]! < STATE_DYING);
      if (!s.members.length) continue;
      let sx = 0, sz = 0;
      for (const m of s.members) { sx += b.x[m]!; sz += b.z[m]!; }
      const mx = sx / s.members.length, mz = sz / s.members.length;
      s.cx += (mx - s.cx) * 0.35;
      s.cz += (mz - s.cz) * 0.35;
    }
  }

  if (b.aliveBySide[0] <= 0 || b.aliveBySide[1] <= 0) b.winner = b.aliveBySide[0] > 0 ? 0 : 1;
}
