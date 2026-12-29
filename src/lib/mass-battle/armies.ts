// 지휘관·병력 → 대규모 전투 부대 명세. 서버(전투 시작)와 화면(편성 예상)이 같이 쓴다.
//
// - 지휘관마다 병종별 부대 하나 (큰 부대는 120명 단위로 나눈다). 병력이 없는 지휘관은 친위대 12명.
// - 병사 한 명 = 병력 `scale`명. 양쪽 중 큰 쪽이 진영당 SIDE_CAP명을 넘지 않게 같은 배율을 쓴다.
// - 투석기 한 대 = 공성병 10명, 대포 한 문 = 대포병 10명.
// - 무법자는 짐승 무리(멧돼지·곰·호랑이), 주인 없는 성은 기본 수비대.

import { emptyTroops, TROOP_KINDS, TROOP_LABEL, troopTotal, type BuildingKey, type TroopCounts, type TroopKind, type TroopMultipliers } from "@/lib/city";
import {
  aiFormation,
  KIND_ARCHER,
  KIND_CANNON,
  KIND_CAVALRY,
  KIND_INFANTRY,
  KIND_SIEGE,
  STATS,
  counterMult,
  type MassArmySpec,
  type MassKind,
  type MassSquadSpec,
  type MassWallSpec,
} from "@/lib/mass-battle/sim";
import { SHIP_CAP } from "@/lib/mass-battle/ships";
import type { CastleKind } from "@/lib/territory";

export type CommanderKind = "lord" | "infantry" | "archer" | "cavalry" | "mage" | "cannon";

/** 진영당 병사 상한 (서버가 전투를 다시 계산하는 비용) */
export const SIDE_CAP = 400;
/** 투석기 한 대, 대포 한 문을 움직이는 병사 수 */
export const SIEGE_CREW = 10;
/** 쓰러진 병사 가운데 실제로 잃는 몫 (나머지는 부상병으로 돌아온다) */
export const LOSS_SHARE = 0.5;
const SQUAD_MAX = 120;
const GUARD_TROOPS = 12;

export interface ArmyCommander {
  /** null이면 병력 손실을 기록하지 않는 부대 (의용군·수비대). 원군은 allyCommanderId */
  commanderId: string | null;
  name: string;
  kind: CommanderKind;
  level: number;
  troops: TroopCounts | null;
  mult: TroopMultipliers | null;
  /** 영주면 고른 영주 모델 (전투 화면에 그대로 나온다) */
  lordId?: string;
  /** 전장에 도착하기까지 남은 초 (행군 중인 원군). 없으면 처음부터 전장에 있다 */
  arriveIn?: number;
}

/** 원군의 지휘관 번호. 성주의 부대와 섞이지 않게 보낸 사람까지 적는다. */
export const allyCommanderId = (rec: { lenderUserId: string; unitId: string }): string => `ally:${rec.lenderUserId}:${rec.unitId}`;

/** 부대 하나가 어느 지휘관의 어떤 병력인지 (손실 계산용) */
export interface SquadSource {
  commanderId: string | null;
  troopKind: TroopKind | null;
  /** 이 부대가 대표하는 병력 수 */
  troops: number;
}

export interface BuiltArmy {
  army: MassArmySpec;
  sources: SquadSource[];
}

const MASS_KIND: Readonly<Record<TroopKind, MassKind>> = {
  infantry: KIND_INFANTRY,
  archer: KIND_ARCHER,
  cavalry: KIND_CAVALRY,
  mage: KIND_SIEGE,
  cannon: KIND_CANNON,
};

const troopsPerSoldier = (kind: TroopKind, scale: number): number => (kind === "mage" || kind === "cannon" ? SIEGE_CREW : 1) * scale;

/** 병력 합 (투석기는 공성병 수 그대로) */
export function commandersTroops(list: ReadonlyArray<{ troops?: TroopCounts | null }>): number {
  return list.reduce((s, c) => s + (c.troops && troopTotal(c.troops) > 0 ? troopTotal(c.troops) : GUARD_TROOPS), 0);
}

export function battleScale(...totals: number[]): number {
  return Math.max(1, Math.ceil(Math.max(0, ...totals) / SIDE_CAP));
}

/** 해상전 배율: 배마다 갑판에 설 수 있는 병사 수도 넘지 않게 한다 */
export function seaScale(...fleets: ArmyCommander[][]): number {
  return Math.max(battleScale(...fleets.map(commandersTroops)), Math.ceil(Math.max(0, ...fleets.flat().map((c) => commandersTroops([c]))) / SHIP_CAP));
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

function commanderBoost(c: ArmyCommander): { hp: number; atk: number } {
  const lv = Math.max(1, Math.floor(c.level));
  const lord = c.kind === "lord" ? 1.2 : 1;
  return { hp: (1 + (lv - 1) * 0.02) * lord, atk: (1 + (lv - 1) * 0.03) * lord };
}

/** 지휘관 목록 → 부대 명세 (첫 지휘관이 선두) */
export function buildArmy(list: ArmyCommander[], scale: number): BuiltArmy {
  const squads: MassSquadSpec[] = [];
  const sources: SquadSource[] = [];
  list.forEach((c, ci) => {
    const boost = commanderBoost(c);
    const owned = c.troops && troopTotal(c.troops) > 0 ? c.troops : null;
    const kinds: Array<[TroopKind, number, boolean]> = owned
      ? TROOP_KINDS.filter((k) => (owned[k] ?? 0) > 0).map((k) => [k, Math.floor(owned[k]), true])
      : [[c.kind === "lord" ? "infantry" : c.kind, GUARD_TROOPS, false]];
    let first = true;
    for (const [kind, troops, counted] of kinds) {
      const total = Math.max(1, Math.round(troops / troopsPerSoldier(kind, scale)));
      const parts = Math.ceil(total / SQUAD_MAX);
      const m = c.mult?.[kind] ?? { hp: 1, atk: 1 };
      for (let p = 0; p < parts; p += 1) {
        const n = Math.floor(total / parts) + (p < total % parts ? 1 : 0);
        squads.push({
          kind: MASS_KIND[kind],
          look: 0,
          n,
          hp: round2(m.hp * boost.hp),
          atk: round2(m.atk * boost.atk),
          name: `${c.name} ${TROOP_LABEL[kind]}${parts > 1 ? ` ${p + 1}` : ""}`,
          lead: ci === 0 && first,
          cmd: ci,
          ...(first ? { general: { name: c.name, ...(c.kind === "lord" && c.lordId ? { lordId: c.lordId } : {}) } } : {}),
          ...(c.arriveIn && c.arriveIn > 0 ? { arrive: Math.round(c.arriveIn * 10) / 10 } : {}),
        });
        sources.push({
          commanderId: counted ? c.commanderId : null,
          troopKind: counted ? kind : null,
          troops: counted ? Math.round((troops * n) / total) : 0,
        });
        first = false;
      }
    }
  });
  const army: MassArmySpec = { squads, formation: "bang" };
  army.formation = aiFormation(squads);
  return { army, sources };
}

// ── 무법자 (짐승 무리) ─────────────────────────────────────────────────────

/** 등급별 무리 (병력 단위 — 배율로 나눠 병사 수가 된다) */
const OUTLAW_PACKS: Readonly<Record<1 | 2 | 3, Array<{ look: 1 | 2 | 3; kind: MassKind; troops: number; hp: number; atk: number; name: string }>>> = {
  1: [{ look: 1, kind: KIND_INFANTRY, troops: 12, hp: 1.4, atk: 1.2, name: "멧돼지 무리" }],
  // 모의전(2026-12-16): 곰 55마리는 영주 Lv.1 혼자 0/6, 영주 + 부대 60명 6/6.
  2: [{ look: 2, kind: KIND_INFANTRY, troops: 55, hp: 3, atk: 2.2, name: "곰 무리" }],
  // 호랑이 90 + 곰 105: 영주 Lv.2 + 부대 2기(80명) 0/6, 영주 Lv.3 + 부대 3기(80명) 6/6.
  3: [
    { look: 3, kind: KIND_CAVALRY, troops: 90, hp: 2.2, atk: 2, name: "호랑이 무리" },
    { look: 2, kind: KIND_INFANTRY, troops: 105, hp: 3, atk: 2.2, name: "곰 무리" },
  ],
};

export function outlawTroops(tier: 1 | 2 | 3): number {
  return OUTLAW_PACKS[tier].reduce((s, p) => s + p.troops, 0);
}

export function outlawArmy(tier: 1 | 2 | 3, scale: number): BuiltArmy {
  const squads: MassSquadSpec[] = OUTLAW_PACKS[tier].map((p, i) => ({
    kind: p.kind,
    look: p.look,
    n: Math.max(1, Math.round(p.troops / scale)),
    hp: p.hp,
    atk: p.atk,
    name: p.name,
    lead: i === 0,
  }));
  return {
    army: { squads, formation: aiFormation(squads) },
    sources: squads.map(() => ({ commanderId: null, troopKind: null, troops: 0 })),
  };
}

// ── 성 ───────────────────────────────────────────────────────────────────

/** 주인 없는 성 수비대 (성급별) */
export function garrisonCommanders(kind: CastleKind, castleKey = ""): ArmyCommander[] {
  if (kind === "lord") return [{ commanderId: null, name: "성주 대리", kind: "lord", level: 3, troops: { ...emptyTroops(), infantry: 120, archer: 90, cavalry: 30, mage: 20 }, mult: null }];
  const name = kind === "harbor" ? "항구 수비대" : kind === "station" ? "역참 수비대" : "성 수비대";
  // 거점마다 수비대의 크기와 주력 병종이 다르다 (이름에서 정해지므로 늘 같다). 항구에서는 기병 대신 대포병이 지킨다.
  let hash = 0;
  for (const ch of castleKey) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const [infantry, archer, special] = [[70, 50, 20], [60, 20, 10], [40, 100, 20], [110, 40, 30]][hash % 4]!;
  return [{ commanderId: null, name, kind: "infantry", level: 2, troops: { ...emptyTroops(), infantry, archer, [kind === "harbor" ? "cannon" : "cavalry"]: special }, mult: null }];
}

/** 주인 없는 거점을 처음 점령했을 때 얻는 금. 수비대가 클수록 많다. */
export const captureGold = (kind: CastleKind, castleKey: string): number => 2 * garrisonCommanders(kind, castleKey).reduce((sum, { troops }) => sum + troopTotal(troops), 0);

/** 지킬 지휘관이 없는 성: 성 의용군 */
export function militiaCommanders(gauge = 0): ArmyCommander[] {
  const left = siegeWear(gauge);
  return [{ commanderId: null, name: "성 의용군", kind: "infantry", level: 1, troops: { ...emptyTroops(), infantry: Math.round(40 * left), archer: Math.round(30 * left) }, mult: null }];
}

/** 앞선 공성의 피해가 남은 몫: 게이지 100%에 가까울수록 성벽과 의용군이 절반까지 준다 */
const siegeWear = (gauge: number): number => 1 - Math.max(0, Math.min(100, gauge)) / 200;

export function wallSpec(level: number, chi = 0, gauge = 0): MassWallSpec {
  const left = siegeWear(gauge);
  const lv = Math.max(0, Math.floor(level));
  return { level: lv, segmentHp: Math.round((500 + lv * 180) * left), gateHp: Math.round((350 + lv * 120) * left), ...(chi > 0 ? { chi } : {}) };
}

/** 성에 쓸 성벽 단계: 영주 본거지·항구·역참은 성벽 건물 레벨, 그 밖은 성급별 기본값 */
export function castleWallLevel(castleKind: CastleKind, homeWallLevel: number | null): number {
  if (homeWallLevel !== null) return Math.max(1, homeWallLevel);
  return castleKind === "lord" ? 4 : 2;
}

// ── 공성 전장의 성 모습 ──────────────────────────────────────────────────

/** 공성 화면에 그릴 성 안 건물 레벨 (전투 계산에는 쓰지 않는다) */
export interface CastleLook {
  buildings: Partial<Record<BuildingKey, number>>;
  /** 요새: 지도 그림처럼 석성으로 두르고 본관 자리에 큰 망루를 세운다 */
  fort?: true;
  /** 항구: 무역·어업 건물로 그린다 */
  harbor?: true;
  /** 역참: 역참 건물로 그리고 옆에 마차길을 놓는다 */
  station?: true;
}

/** 주인 없는 성·본거지가 아닌 성의 기본 모습: 영주성은 단청(Lv.7) 단계, 요새는 큰 망루와 군사 건물만 */
export function defaultCastleLook(castleKind: Exclude<CastleKind, "harbor" | "station">): CastleLook {
  if (castleKind === "noble") return { fort: true, buildings: { storehouse: 4, camp: 4, tower: 4, barracks: 4, range: 4 } };
  const lv = 7;
  const small = 5;
  return {
    buildings: {
      keep: lv,
      academy: small,
      storehouse: lv,
      camp: small,
      mint: small,
      forge: small,
      tower: lv,
      sawmill: small,
      quarry: small,
      barracks: lv,
      range: small,
    },
  };
}

// ── 예상 승률 ─────────────────────────────────────────────────────────────

const RATE: Readonly<Record<MassKind, number>> = { 0: 1, 1: 0.9, 2: 1.1, 3: 1.6, 4: 1.7 };

/** 란체스터 제곱 법칙으로 본 대략의 전투력 (상성 반영) */
function power(own: MassSquadSpec[], foe: MassSquadSpec[]): number {
  const foeTotal = foe.reduce((s, q) => s + q.n, 0) || 1;
  let sum = 0;
  for (const q of own) {
    const counter = foe.reduce((s, f) => s + counterMult(q.kind, f.kind) * f.n, 0) / foeTotal;
    sum += q.n * Math.sqrt(STATS[q.kind].hp * q.hp * STATS[q.kind].dmg * q.atk * RATE[q.kind] * counter);
  }
  return sum * sum;
}

/** 예상 승률 (%) — 명령 없이 자동으로 싸울 때의 대략값 */
export function estimateMassWinRate(mine: MassSquadSpec[], enemy: MassSquadSpec[]): number | null {
  if (!mine.length) return null;
  if (!enemy.length) return 100;
  const a = power(mine, enemy), b = power(enemy, mine);
  const ratio = b / (a || 1);
  return Math.max(1, Math.min(99, Math.round(100 / (1 + Math.pow(ratio, 2.5)))));
}
