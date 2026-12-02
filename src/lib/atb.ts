import {
  counterBonusOf,
  unitStats,
  type AutoFormation,
  type AutoResolvedUnit,
  type AutoUnitKind,
} from "@/lib/auto-battle";

export type Command = "attack" | "magic" | "guard" | "limit";
export type Side = 0 | 1;
export interface Fighter extends AutoResolvedUnit {
  ready: number;
  mp: number;
  limit: number;
  guarding: boolean;
}
export interface Strike {
  side: Side;
  actor: number;
  target: number;
  command: Command;
  damage: number;
}
export interface AtbState {
  teams: [Fighter[], Fighter[]];
  time: number;
  actor: number;
  turn: number;
  random: number;
  kills: [number, number];
  moves: Strike[];
  winner: Side | "draw" | null;
}
export interface EncounterView extends Omit<AtbState, "random" | "kills"> {
  battleId: string;
  defenderName: string;
  tier: number | null;
  castle: boolean;
  readyAt: number;
  serverNow: number;
  expiresAt: number;
  reward: string[];
}
export const COMMAND_NAMES: Record<Command, string> = {
  attack: "공격",
  magic: "화염술",
  guard: "방어",
  limit: "비격참",
};
export function commandName(kind: AutoUnitKind, command: Command): string {
  if (kind === "mage" && command !== "guard") {
    return { attack: "투석", magic: "집중 투석", limit: "일제 투석" }[command];
  }
  return COMMAND_NAMES[command];
}

export const CHARGE_MS: Record<AutoUnitKind, number> = {
  lord: 2500,
  infantry: 2800,
  cavalry: 2100,
  archer: 2300,
  mage: 3000,
};
const MAX_ACTIONS = 220;

function random(state: AtbState): number {
  state.random = (Math.imul(state.random, 1664525) + 1013904223) >>> 0;
  return state.random / 4294967296;
}

export function startAtb(attacker: AutoFormation, defender: AutoFormation, seed: number): AtbState {
  const deploy = (slots: AutoFormation, side: Side): Fighter[] =>
    slots.map((slot, i) => {
      const unit = slot ?? { name: "", kind: "infantry", level: 1 };
      const { maxHp, atk } = unitStats(unit);
      return {
        ...unit,
        hp: slot ? maxHp : 0,
        maxHp: slot ? maxHp : 0,
        atk,
        alive: !!slot && maxHp > 0,
        mp: 6,
        limit: 0,
        guarding: false,
        ready: CHARGE_MS[unit.kind] * 0.6 + i * 90 + side * 750,
      };
    });
  const state: AtbState = {
    teams: [deploy(attacker, 0), deploy(defender, 1)],
    time: 0,
    actor: 0,
    turn: 0,
    random: seed,
    kills: [0, 0],
    moves: [],
    winner: null,
  };
  advance(state);
  return state;
}

function act(state: AtbState, side: Side, index: number, command: Command, target: number): void {
  const actor = state.teams[side][index];
  actor.guarding = command === "guard";
  let damage = 0;
  if (actor.guarding) {
    actor.mp = Math.min(6, actor.mp + 2);
  } else {
    const foe = state.teams[side === 0 ? 1 : 0][target];
    const multiplier = command === "limit" ? 2.8 : command === "magic" ? 1.65 : 1;
    const bonus = counterBonusOf(actor.kind, foe.kind) ? 1.3 : 1;
    damage = Math.max(
      1,
      Math.round(actor.atk * multiplier * bonus * (0.85 + 0.3 * random(state)) * (foe.guarding ? 0.5 : 1)),
    );
    foe.hp = Math.max(0, foe.hp - damage);
    foe.alive = foe.hp > 0;
    if (!foe.alive) state.kills[side]++;
    foe.limit = Math.min(100, foe.limit + Math.ceil((150 * damage) / foe.maxHp));
    actor.limit = command === "limit" ? 0 : Math.min(100, actor.limit + 15);
    if (command === "magic") actor.mp -= 3;
  }
  actor.ready = state.time + CHARGE_MS[actor.kind];
  state.moves.push({ side, actor: index, command, target, damage });
  state.turn++;
}

function advance(state: AtbState): void {
  while (state.teams[0].some((u) => u.alive) && state.teams[1].some((u) => u.alive) && state.turn < MAX_ACTIONS) {
    let side: Side = 0;
    let index = -1;
    let time = Infinity;
    for (const team of [0, 1] as const) {
      state.teams[team].forEach((unit, i) => {
        if (unit.alive && unit.ready < time) {
          time = unit.ready;
          index = i;
          side = team;
        }
      });
    }
    state.time = time;
    if (side === 0) {
      state.actor = index;
      return;
    }
    const targets = state.teams[0].map((u, i) => (u.alive ? i : -1)).filter((i) => i >= 0);
    const front = targets.filter((i) => i < 3);
    const pool = front.length ? front : targets;
    const target = pool[Math.floor(random(state) * pool.length)];
    const enemy = state.teams[1][index];
    act(
      state,
      1,
      index,
      enemy.limit >= 100 ? "limit" : enemy.kind === "mage" && enemy.mp >= 3 ? "magic" : "attack",
      target,
    );
  }
  state.winner = !state.teams[1].some((u) => u.alive) ? 0 : !state.teams[0].some((u) => u.alive) ? 1 : "draw";
}

export function issueCommand(state: AtbState, command: Command, target: number): boolean {
  const actor = state.teams[0][state.actor];
  if (
    state.winner !== null ||
    (command !== "guard" && !state.teams[1][target]?.alive) ||
    (command === "magic" && actor.mp < 3) ||
    (command === "limit" && actor.limit < 100)
  )
    return false;
  state.moves = [];
  act(state, 0, state.actor, command, command === "guard" ? state.actor : target);
  advance(state);
  return true;
}
