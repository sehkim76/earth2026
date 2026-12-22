// 공성 사다리 줄서기 (보이기 전용, 계산은 sim.ts). 시뮬레이션에서는 성벽에 붙은 보병이 옆으로 조금씩 밀리므로,
// 사다리를 정해진 자리에 고정해 두고 병사마다 사다리 하나를 맡겨 차례대로 오르게 그린다.
import { KIND_INFANTRY, onLadder, segmentAt, SQUAD_MODE_RETREAT, STATE_DYING, STATE_GONE, type MassBattle } from "@/lib/mass-battle/sim";

/** 사다리 사이 간격 (m) */
const LADDER_GAP = 2.4;
/** 사다리 밑동이 성벽 면에서 나온 거리 */
export const LADDER_FOOT = 1.5;
/** 같은 사다리에서 앞사람과의 높이 차 */
const CLIMB_SPACE = 1.35;
/** 땅에서 기다리는 줄 간격 */
const QUEUE_SPACE = 0.95;
const CLIMB_SPEED = 1.3;
const WALK_SPEED = 3.2;
/** 성벽에서 이만큼 멀어지면 줄에서 빠진다 */
const LEAVE_Z = 4.5;

interface Ladder {
  x: number;
  /** 밑동 (치 앞에서는 치만큼 앞으로) */
  z: number;
  seg: number;
  queue: number[];
  /** 한 번 걸친 사다리는 성벽이 무너질 때까지 남는다 */
  placed: boolean;
}

export class LadderQueues {
  readonly ladders: Ladder[] = [];
  /** 그릴 위치. on이 0이면 시뮬레이션 위치 그대로 그린다. */
  readonly on: Uint8Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly z: Float32Array;
  /** 이번에 움직였는지 (걷거나 오르는 다리 동작) */
  readonly moving: Uint8Array;
  private readonly at: Int16Array;

  constructor(private readonly b: MassBattle, faceZ: number, chiPush: (x: number) => number, chiDepth: number) {
    this.on = new Uint8Array(b.count);
    this.x = new Float32Array(b.count);
    this.y = new Float32Array(b.count);
    this.z = new Float32Array(b.count);
    this.moving = new Uint8Array(b.count);
    this.at = new Int16Array(b.count).fill(-1);
    const w = b.wall;
    if (!w) return;
    const n = Math.floor((w.half * 2) / LADDER_GAP);
    for (let k = 0; k < n; k += 1) {
      const x = (k - (n - 1) / 2) * LADDER_GAP;
      const push = chiPush(x);
      const seg = segmentAt(w, x);
      // 성문과 치 모서리에는 걸지 않는다
      if (seg === w.gate || segmentAt(w, x - 0.4) === w.gate || segmentAt(w, x + 0.4) === w.gate || (push > 0 && push < chiDepth)) continue;
      this.ladders.push({ x, z: faceZ + LADDER_FOOT + push, seg, queue: [], placed: false });
    }
  }

  private stays(i: number): boolean {
    const b = this.b, w = b.wall!;
    const l = this.ladders[this.at[i]!]!;
    return b.state[i]! < STATE_DYING && w.hp[l.seg]! > 0 && b.squads[b.squad[i]!]!.mode !== SQUAD_MODE_RETREAT
      && b.z[i]! >= w.z && b.z[i]! < w.z + LEAVE_Z && Math.abs(b.x[i]! - l.x) < LADDER_GAP * 3;
  }

  private join(i: number): void {
    const b = this.b, w = b.wall!;
    let best = -1, bestCost = Infinity;
    this.ladders.forEach((l, k) => {
      const dx = Math.abs(b.x[i]! - l.x);
      if (w.hp[l.seg]! <= 0 || dx > LADDER_GAP * 2.5) return;
      const cost = dx + l.queue.length * 0.8;
      if (cost < bestCost) { bestCost = cost; best = k; }
    });
    if (best < 0) return;
    this.at[i] = best;
    const l = this.ladders[best]!;
    l.queue.push(i);
    l.placed = true;
    if (!this.on[i]) {
      this.on[i] = 1;
      this.x[i] = b.x[i]!;
      this.y[i] = 0;
      this.z[i] = b.z[i]!;
    }
  }

  /** topY: 맨 앞 병사가 싸우는 높이, ladderTop: 사다리 꼭대기 높이 */
  update(dt: number, topY: number, ladderTop: number): void {
    const b = this.b, w = b.wall;
    if (!w) return;
    for (let i = 0; i < b.count; i += 1) {
      if (b.side[i] !== 0 || b.kind[i] !== KIND_INFANTRY || b.look[i] !== 0) continue;
      this.moving[i] = 0;
      if (this.at[i]! >= 0 && !this.stays(i)) {
        const q = this.ladders[this.at[i]!]!.queue;
        q.splice(q.indexOf(i), 1);
        this.at[i] = -1;
      }
      if (this.at[i]! < 0 && this.y[i] === 0 && b.state[i]! < STATE_DYING && b.squads[b.squad[i]!]!.mode !== SQUAD_MODE_RETREAT && onLadder(b, i)) this.join(i);
      if (this.at[i]! >= 0 || !this.on[i]) continue;
      // 줄에서 빠진 병사: 떨어지거나 내려온 뒤 제자리로 돌아간다 (쓰러진 병사는 그 자리에 떨어진다)
      this.y[i] = Math.max(0, this.y[i]! - dt * 7);
      if (b.state[i] === STATE_GONE) this.on[i] = 0;
      else if (b.state[i]! < STATE_DYING && this.y[i] === 0) {
        // 땅에 내려선 뒤 걷고, 멀리 떨어졌을수록 빨리 따라잡는다
        const gap = Math.hypot(b.x[i]! - this.x[i]!, b.z[i]! - this.z[i]!);
        if (this.walk(i, b.x[i]!, b.z[i]!, dt * Math.max(1.8, gap / 2))) this.on[i] = 0;
      }
    }
    for (const l of this.ladders) {
      if (w.hp[l.seg]! <= 0) l.placed = false;
      let above = Infinity;
      let waiting = 0;
      for (const i of l.queue) {
        // 앞사람이 올라가 자리가 나야 다음 사람이 오른다
        const room = Math.min(topY, above - CLIMB_SPACE);
        const canClimb = waiting === 0 && (room > 0.3 || this.y[i]! > 0);
        if (canClimb && (this.y[i]! > 0 || this.walk(i, l.x, l.z + 0.3, dt))) {
          const step = Math.max(-dt * CLIMB_SPEED, Math.min(dt * CLIMB_SPEED, Math.max(0, room) - this.y[i]!));
          this.y[i] = this.y[i]! + step;
          this.moving[i] = Math.abs(step) > 1e-4 ? 1 : 0;
          this.x[i] = l.x;
          this.z[i] = l.z + 0.3 - LADDER_FOOT * (this.y[i]! / ladderTop);
          above = this.y[i]!;
        } else if (canClimb) {
          above = 0;
        } else {
          // 사다리 뒤에 두 줄로 선다
          this.walk(i, l.x + (waiting % 2 ? 0.5 : -0.5), l.z + 0.3 + (1 + (waiting >> 1)) * QUEUE_SPACE, dt);
          waiting += 1;
        }
      }
    }
  }

  /** 목표로 걸어간다. 다 왔으면 true. */
  private walk(i: number, tx: number, tz: number, dt: number): boolean {
    const dx = tx - this.x[i]!, dz = tz - this.z[i]!;
    const d = Math.hypot(dx, dz), step = WALK_SPEED * dt;
    if (d <= step) {
      this.x[i] = tx;
      this.z[i] = tz;
      return true;
    }
    this.x[i] = this.x[i]! + (dx / d) * step;
    this.z[i] = this.z[i]! + (dz / d) * step;
    this.moving[i] = 1;
    return false;
  }

  /** 사다리 줄에 선 병사 */
  inQueue(i: number): boolean {
    return this.at[i]! >= 0;
  }
}
