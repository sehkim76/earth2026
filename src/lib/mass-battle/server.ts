// 대규모 전투 서버 연결부 (서버 전용).
//
// 흐름: 시작(명세 저장) → 화면이 같은 시뮬레이션을 돌리며 명령을 기록 → 끝나면 진형·명령 기록을 보낸다
// → 서버가 같은 명세·seed로 처음부터 다시 계산해 승패를 정하고 정산한다 (화면 결과는 믿지 않는다).
// 기한(준비 화면이 열린 때부터, 시작을 누르면 그때부터 다시 OUTLAW_HOLD_MS) 안에 결과를 보내지 않거나, 시작한 전투를 다시 열면 명령 없이 자동으로 싸운 결과로 정산한다.

import { Prisma } from "@/generated/prisma/client";
import {
  type ResolvedSlot,
  settleAutoBattle,
  settleDefenderLead,
  settleReinforcement,
} from "@/lib/auto-battle-server";
import { isSameHousehold } from "@/lib/allegiance";
import { BattleError, makeBattleSeed, makeClaim, OUTLAW_HOLD_MS, parseClaim, toJsonObject } from "@/lib/battle-server";
import { HUNT_FOOD, HUNT_GOLD, emptyTroops, TROOP_KINDS, troopTotal, type SiegeTroops, type TroopCounts } from "@/lib/city";
import { applyTroopLossesInTx, findHomeCastle, grantFoodInTx, recordSiegeOnHomeInTx } from "@/lib/city-server";
import { allyCommanderId, captureGold, defaultCastleLook, LOSS_SHARE, type CastleLook, type SquadSource } from "@/lib/mass-battle/armies";
import {
  FORMATION_KEYS,
  MAX_SPEED,
  runMassBattle,
  sanitizeOrders,
  TICKS_PER_SECOND,
  type FormationKey,
  type MassBattleSpec,
  type MassOrder,
  type MassOutcome,
  battleSeconds,
} from "@/lib/mass-battle/sim";
import { placeAt, type BattlePlace } from "@/lib/mass-battle/terrain";
import { calmSea, shipNews } from "@/lib/mass-battle/ships";
import { settleShips, type SeaCrew } from "@/lib/mass-battle/sea-settle";
import { marchDefeatedHome } from "@/lib/mass-battle/retreat";
import { approvedNation, canAttack, siegeFaction, siegeGain } from "@/lib/nations";
import { acquirePgLock, acquireUserLocks } from "@/lib/pg-advisory-lock";
import prisma from "@/lib/prismadb";
import { sendPush } from "@/lib/push";
import { recordBattleResult } from "@/lib/records";
import { readPendingReturns, withPendingReturns, withShipLosses, type ShipLoss } from "@/lib/units";
import {
  castleTroopOwners,
  clearSiegeGauges,
  conquerCastle,
  loadCastle,
  grantInfluence,
  withNamedLock,
  type Tx,
} from "@/lib/territory";

export type MassTarget =
  | { type: "outlaw"; wildId: number }
  | { type: "castle"; castleKey: string }
  | { type: "lord" | "unit"; targetId: string; targetOwnerId: string };

export interface MassSetup {
  target: MassTarget;
  defenderName: string;
  tier: number | null;
  /** 공격 지휘관 (선두 먼저) — 경험치·부상 정산 */
  resolved: ResolvedSlot[];
  sources: [SquadSource[], SquadSource[]];
  defOwner: string | null;
  defLead: string | null;
  reinforced: Array<{ lenderUserId: string; unitId: string }>;
  home: boolean;
  /** 공성 화면에 그릴 성 모습 (성 전투만) */
  castleLook?: CastleLook | null;
  /** 싸우는 지도 위치 (예전 전투 기록에는 없다) */
  at?: { lat: number; lon: number };
  /** 군선끼리의 바다 전투 */
  sea?: true;
  /** 해상전의 배마다 탄 부대 (예전 전투 기록에는 없다) */
  crews?: SeaCrew[];
  /** 출전할 때 낸 식량. 싸우기 전에 돌아가면 돌려준다. */
  food?: number;
}

export interface MassResult {
  winner: 0 | 1 | "draw";
  formation: FormationKey;
  ticks: number;
  kills: [number, number];
  reward: string[];
  /** 끝까지 싸우지 않아 자동 전투로 정산했나 */
  auto: boolean;
}

interface MassEncounter {
  v: 2;
  setup: MassSetup;
  spec: MassBattleSpec;
  requestId: string;
  createdAt: number;
  expiresAt: number;
  /** 「전투 시작」을 눌렀나. 그 뒤로는 취소할 수 없다. */
  begun?: true;
  /** 누른 시각. 싸울 시간이 지나기 전에 온 결과는 받지 않는다. */
  begunAt?: number;
  /** 시작을 누른 화면의 번호. 답을 받지 못해 다시 누른 것인지 가린다. */
  beginId?: string;
  result: MassResult | null;
}

export interface MassEncounterView {
  battleId: string;
  spec: MassBattleSpec;
  defenderName: string;
  tier: number | null;
  castle: boolean;
  captured?: string;
  castleLook: CastleLook | null;
  place: BattlePlace | null;
  expiresAt: number;
  serverNow: number;
  result: MassResult | null;
}

function parse(state: unknown): MassEncounter | null {
  const fight = state as Partial<MassEncounter> | null;
  return fight && fight.v === 2 && fight.spec && fight.setup ? (fight as MassEncounter) : null;
}

function present(fight: MassEncounter, battleId: string): MassEncounterView {
  return {
    battleId,
    spec: fight.spec,
    defenderName: fight.setup.defenderName,
    tier: fight.setup.tier,
    castle: fight.setup.target.type === "castle",
    // 방금 점령했으면 지도에서 바로 그 성을 열 수 있게 알려 준다
    captured: fight.setup.target.type === "castle" && fight.result?.reward.includes("성 점령") ? fight.setup.target.castleKey : undefined,
    castleLook: fight.setup.castleLook ?? (fight.setup.target.type === "castle" ? defaultCastleLook("noble") : null),
    place: fight.setup.at ? { ...placeAt(fight.setup.at.lat, fight.setup.at.lon), ...(fight.setup.sea ? { sea: true as const } : {}) } : null,
    expiresAt: fight.expiresAt,
    serverNow: Date.now(),
    result: fight.result,
  };
}

/** 기한이 지난 전투를 자동 전투 결과로 정산한다. 새 전투와 한 묶음이면 새 전투가 거절될 때 정산까지 취소되어, 따로 먼저 부른다. */
export async function settleExpiredEncounter(userId: string, missionKey: string): Promise<void> {
  const row = await prisma.territoryEncounter.findUnique({ where: { userId } });
  const fight = row?.missionKey === missionKey ? parse(row.state) : null;
  if (row && fight && !fight.result && fight.expiresAt <= Date.now()) await readMassEncounter(userId, missionKey, row.battleId);
}

/** 공격한 사람이 시작해 놓고 돌아오지 않은 전투를 정산한다. 그러지 않으면 수비한 사람이 결과를 알 수 없다. */
export async function settleAttacksOn(userId: string, missionKey: string): Promise<void> {
  const rows = await prisma.territoryEncounter.findMany({
    where: {
      missionKey,
      AND: [
        { state: { path: ["setup", "defOwner"], equals: userId } },
        { state: { path: ["begun"], equals: true } },
        { state: { path: ["result"], equals: Prisma.JsonNull } },
        { state: { path: ["expiresAt"], lte: Date.now() } },
      ],
    },
    select: { userId: true, battleId: true },
  });
  for (const row of rows) {
    await readMassEncounter(row.userId, missionKey, row.battleId).catch((error: unknown) => console.error("[mass-battle] settle attack failed", error));
  }
}

/** 싸움의 운을 새로 뽑는다. 준비 화면에 미리 보인 운으로 결과를 계산해 볼 수 없게 한다. 바다 날씨는 보여 준 그대로 둔다. */
function rollSeed({ spec }: MassEncounter): void {
  if (spec.ships) spec.weather ??= calmSea(spec.seed);
  spec.seed = makeBattleSeed();
}

/** 결과를 기다리는 기한. 늦게 오는 원군이 있으면 마지막 원군이 도착한 뒤로 늦춘다. */
const deadline = (spec: MassBattleSpec, from: number): number =>
  from + OUTLAW_HOLD_MS + Math.max(0, ...spec.armies.flatMap((a) => a.squads.map((q) => q.arrive ?? 0))) * 1000;

/** 「전투 시작」을 눌렀다고 남기고, 새로 뽑은 운으로 싸울 명세를 돌려준다. 같은 화면(beginId)이 다시 누르면 같은 전투를 돌려준다. */
export async function markEncounterBegun(userId: string, missionKey: string, battleId: string, beginId?: string, formation?: unknown): Promise<MassEncounterView> {
  let begun: MassEncounter | null = null;
  let again = false;
  const view = await withNamedLock(`autobattle:${userId}`, async (tx) => {
    const fight = await load(tx, userId, missionKey, battleId);
    if (!fight.begun && !fight.result) {
      rollSeed(fight);
      fight.begun = true;
      // 싸우다 나가도 고른 진형으로 정산한다
      if (FORMATION_KEYS.includes(formation as FormationKey)) fight.spec.armies[0].formation = formation as FormationKey;
      fight.beginId = beginId;
      const now = fight.begunAt = Date.now();
      // 준비 화면에서 보낸 시간 때문에 싸우는 도중에 자동으로 정산되지 않게 한다
      fight.expiresAt = deadline(fight.spec, now);
      const { target } = fight.setup;
      const wild = target.type === "outlaw" ? await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId }, select: { dong: true } }) : null;
      if (wild && target.type === "outlaw") {
        await acquirePgLock(tx, `neutral:${wild.dong.trim()}`);
        const held = await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId }, select: { quizKey: true } });
        if (parseClaim(held?.quizKey)?.battleId === battleId) {
          await tx.territoryNeutralUnit.update({
            where: { id: target.wildId },
            data: { legEndsAt: BigInt(fight.expiresAt), updatedAt: BigInt(now), quizKey: makeClaim({ userId, battleId, until: fight.expiresAt }) },
          });
        }
      }
      await tx.territoryEncounter.update({ where: { userId }, data: { state: fight as unknown as object } });
      begun = fight;
    } else again = !!beginId && fight.beginId === beginId && fight.expiresAt > Date.now();
    return present(fight, battleId);
  });
  // 다른 탭에서 이미 시작한 전투를 같은 운으로 다시 싸우지 못하게 바로 끝낸다
  if (!begun && !again && !view.result) return readMassEncounter(userId, missionKey, battleId);
  await alertDefender(userId, begun);
  return view;
}

/** 공격받은 사람에게 알린다. 게임을 닫아 두었어도 알림을 켰으면 받는다. 잠금을 푼 뒤에 부른다. */
async function alertDefender(userId: string, fight: MassEncounter | null): Promise<void> {
  const owner = fight?.setup.defOwner;
  if (!fight || !owner || owner === userId) return;
  const me = await prisma.missionUser.findUnique({ where: { userId }, select: { nickname: true } }).catch(() => null);
  const { target, defenderName } = fight.setup;
  const winner = fight.result?.winner;
  const lost = fight.result?.reward.some((line) => line === "성 점령" || line.startsWith("영주성 함락"));
  await sendPush(owner, {
    title: !fight.result ? "공격받고 있습니다!" : lost ? "성을 잃었습니다" : winner === 1 ? "공격을 막아냈습니다" : winner === 0 ? "전투에서 졌습니다" : "전투가 끝났습니다",
    body: `${me?.nickname?.trim() || "다른"} 영주의 공격 · ${defenderName}`,
    url: target.type === "castle" && !lost ? `/map?castle=${encodeURIComponent(target.castleKey)}` : "/map",
  });
}

/**
 * 아직 시작하지 않은 전투를 없던 일로 하고 식량을 돌려준다. 시작한 전투는 그대로 둔다.
 * city 잠금을 먼저 잡게 되므로 castle 잠금을 잡는 새 전투와 한 묶음으로 부르지 않는다.
 */
export async function cancelUnbegunEncounter(userId: string, missionKey: string, only: { battleId?: string; notRequestId?: string }): Promise<void> {
  await withNamedLock(`autobattle:${userId}`, async (tx) => {
    const row = await tx.territoryEncounter.findUnique({ where: { userId } });
    const fight = row?.missionKey === missionKey ? parse(row.state) : null;
    if (!row || !fight || fight.begun || fight.result) return;
    if ((only.battleId && only.battleId !== row.battleId) || (only.notRequestId && only.notRequestId === fight.requestId)) return;
    const { target, food } = fight.setup;
    if (target.type === "outlaw") {
      const wild = await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId }, select: { dong: true } });
      if (wild) await acquirePgLock(tx, `neutral:${wild.dong.trim()}`);
      const held = await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId }, select: { quizKey: true } });
      if (parseClaim(held?.quizKey)?.battleId === row.battleId) {
        const now = BigInt(Date.now());
        await tx.territoryNeutralUnit.update({ where: { id: target.wildId }, data: { quizKey: "", updatedAt: now, legEndsAt: now } });
      }
    }
    if (food) await grantFoodInTx(tx, userId, missionKey, food);
    await tx.territoryEncounter.delete({ where: { userId } });
  });
}

/** 시작하고 끝내지 않은 전투가 있으면 그 전투로 보낸다. */
export async function resumeMassEncounter(
  tx: Tx,
  userId: string,
  missionKey: string,
  requestId: string,
): Promise<{ battleId: string } | null> {
  const row = await tx.territoryEncounter.findUnique({ where: { userId } });
  if (!row || row.missionKey !== missionKey) return null;
  const fight = parse(row.state);
  if (!fight) return null;
  if (requestId && requestId === fight.requestId) return { battleId: row.battleId };
  return fight.result ? null : { battleId: row.battleId };
}

export async function beginMassEncounter(
  tx: Tx,
  userId: string,
  missionKey: string,
  battleId: string,
  requestId: string,
  now: number,
  setup: MassSetup,
  spec: MassBattleSpec,
): Promise<{ battleId: string }> {
  const fight: MassEncounter = { v: 2, setup, spec, requestId, createdAt: now, expiresAt: deadline(spec, now), result: null };
  const data = { missionKey, battleId, state: fight as unknown as object };
  await tx.territoryEncounter.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return { battleId };
}

async function load(db: Tx | typeof prisma, userId: string, missionKey: string, battleId: string): Promise<MassEncounter> {
  const row = await db.territoryEncounter.findUnique({ where: { userId } });
  const fight = row && row.battleId === battleId && row.missionKey === missionKey ? parse(row.state) : null;
  if (!fight) throw new BattleError("missing", 404, "전투를 찾을 수 없습니다.");
  return fight;
}

/** 전투를 연다. 시작한 전투를 다시 열면 지는 싸움을 처음부터 다시 할 수 없게 자동 전투 결과로 끝낸다. */
export async function readMassEncounter(userId: string, missionKey: string, battleId: string): Promise<MassEncounterView> {
  const fight = await load(prisma, userId, missionKey, battleId);
  if (!fight.result && (fight.begun || fight.expiresAt <= Date.now())) {
    let retreat: Retreat | null = null;
    let settled: MassEncounter | null = null;
    const view = await withNamedLock(`autobattle:${userId}`, async (tx) => {
      const current = await load(tx, userId, missionKey, battleId);
      if (!current.result) {
        if (!current.begun) rollSeed(current);
        retreat = await settleAndStore(tx, userId, missionKey, battleId, current, current.spec.armies[0].formation, [], Date.now(), true);
        settled = current;
      }
      return present(current, battleId);
    });
    await Promise.all([sendRetreat(retreat, missionKey), alertDefender(userId, settled)]);
    return view;
  }
  return present(fight, battleId);
}

/** 화면이 끝낸 전투: 진형·명령 기록으로 서버가 다시 계산해 정산한다. 이미 정산했으면 그 결과를 돌려준다. */
export async function finishMassEncounter(
  userId: string,
  missionKey: string,
  battleId: string,
  formationRaw: unknown,
  ordersRaw: unknown,
): Promise<MassEncounterView> {
  const before = await load(prisma, userId, missionKey, battleId);
  if (before.result) return present(before, battleId);
  if (!before.begun) throw new BattleError("not_begun", 409, "아직 시작하지 않은 전투입니다.");
  const formation = FORMATION_KEYS.includes(formationRaw as FormationKey) ? (formationRaw as FormationKey) : before.spec.armies[0].formation;
  const orders = sanitizeOrders(ordersRaw, battleSeconds(before.spec) * TICKS_PER_SECOND);
  // 다시 계산은 잠금 밖에서 (명세가 같으면 결과도 같다)
  const outcome = runMassBattle(before.spec, formation, orders);
  if (Date.now() < (before.begunAt ?? 0) + (outcome.ticks / TICKS_PER_SECOND / MAX_SPEED) * 1000) throw new BattleError("too_early", 409, "아직 전투가 끝나지 않았습니다.");
  let retreat: Retreat | null = null;
  let settled: MassEncounter | null = null;
  const view = await withNamedLock(`autobattle:${userId}`, async (tx) => {
    const fight = await load(tx, userId, missionKey, battleId);
    if (!fight.result) {
      retreat = await settleAndStore(tx, userId, missionKey, battleId, fight, formation, orders, Date.now(), false, outcome);
      settled = fight;
    }
    return present(fight, battleId);
  });
  await Promise.all([sendRetreat(retreat, missionKey), alertDefender(userId, settled)]);
  return view;
}

/** 진 부대 귀환 (주인이 접속해 있지 않아도 서버가 행군을 건다) */
interface Retreat {
  ownerId: string;
  ids: string[];
}

async function sendRetreat(retreat: Retreat | null, missionKey: string): Promise<void> {
  if (!retreat) return;
  try {
    await marchDefeatedHome(retreat.ownerId, missionKey, retreat.ids);
  } catch (error) {
    // 귀환 실패가 전투 결과를 막지는 않는다
    console.error("[mass-battle] retreat failed", error);
  }
}

async function settleAndStore(
  tx: Tx,
  userId: string,
  missionKey: string,
  battleId: string,
  fight: MassEncounter,
  formation: FormationKey,
  orders: MassOrder[],
  now: number,
  auto: boolean,
  known?: MassOutcome,
): Promise<Retreat | null> {
  const outcome = known ?? runMassBattle(fight.spec, formation, orders);
  const reward: string[] = [];
  const winner = await settle(tx, userId, missionKey, battleId, fight, outcome, reward, now);
  if (auto) {
    reward.unshift("끝까지 싸우지 않아 자동 전투 결과로 정산했습니다.");
    await addNews(tx, userId, { at: now, message: `${fight.setup.defenderName}: 자동으로 싸워 ${winner === 0 ? "이겼습니다" : winner === 1 ? "졌습니다" : "승부를 내지 못했습니다"}.` });
  }
  fight.result = { winner, formation, ticks: outcome.ticks, kills: outcome.kills, reward, auto };
  await tx.territoryEncounter.update({ where: { userId }, data: { state: fight as unknown as object } });
  // 공격하다 진 부하도 서버가 바로 돌려보낸다. 영주는 지도가 행군을 걸어야 해서 귀환 표시만 남아 있다.
  if (winner === 1) {
    const ids = fight.setup.resolved.map((slot) => slot.commanderId).filter((id) => id !== "lord");
    return ids.length ? { ownerId: userId, ids } : null;
  }
  // 들판에서 공격받아 진 상대 지휘관(부대·영주)은 영주성으로 돌아간다 (성 수비군은 성에 남는다)
  const { target, defOwner } = fight.setup;
  if (winner !== 0 || !defOwner || defOwner === userId || (target.type !== "unit" && target.type !== "lord")) return null;
  return { ownerId: defOwner, ids: [target.type === "lord" ? "lord" : target.targetId] };
}

/** 부대별 쓰러진 병사 → 지휘관별 잃은 병력 */
function lossesOf(spec: MassBattleSpec, side: 0 | 1, sources: SquadSource[], survivors: number[]): Record<string, TroopCounts> {
  const out: Record<string, TroopCounts> = {};
  spec.armies[side].squads.forEach((q, i) => {
    const src = sources[i];
    if (!src?.commanderId || !src.troopKind || q.n <= 0) return;
    const dead = Math.max(0, q.n - (survivors[i] ?? q.n));
    const lost = Math.min(src.troops, Math.ceil(src.troops * (dead / q.n) * LOSS_SHARE));
    if (lost <= 0) return;
    const t = (out[src.commanderId] ??= emptyTroops());
    t[src.troopKind] += lost;
  });
  return out;
}

/** 병종별 출전·쓰러진 병력 (성주에게 보여 줄 보고용). 병력 기록이 없는 수비대 등은 화면의 병사 수로 센다. */
function siegeTroops(spec: MassBattleSpec, side: 0 | 1, sources: SquadSource[], survivors: number[]): SiegeTroops {
  const out: SiegeTroops = {};
  spec.armies[side].squads.forEach((q, i) => {
    if (q.n <= 0) return;
    // MassKind는 TROOP_KINDS와 같은 순서다 (보병·궁병·기병·공성병·대포병)
    const kind = sources[i]?.troopKind ?? TROOP_KINDS[q.kind]!;
    const troops = sources[i]?.troops || q.n;
    const dead = Math.max(0, q.n - (survivors[i] ?? q.n));
    const row = (out[kind] ??= [0, 0]);
    row[0] += troops;
    row[1] += Math.round((troops * dead) / q.n);
  });
  return out;
}

/** 다음에 지도를 볼 때 알려 줄 소식. unit 잠금을 잡은 상태에서 부른다. */
async function addNews(tx: Tx, userId: string, news: ShipLoss): Promise<void> {
  const row = await tx.missionUser.findUnique({ where: { userId }, select: { data: true } });
  if (row) await tx.missionUser.update({ where: { userId }, data: { data: withShipLosses(toJsonObject(row.data), [news]) } });
}

/** 정산 (한 트랜잭션). 외교·소유권이 바뀌었으면 무승부로 끝낸다. 실제 승패를 돌려준다. */
async function settle(
  tx: Tx,
  userId: string,
  missionKey: string,
  battleId: string,
  fight: MassEncounter,
  outcome: MassOutcome,
  reward: string[],
  now: number,
): Promise<0 | 1 | "draw"> {
  const { setup, spec } = fight;
  const { target, defOwner } = setup;
  const holders = target.type === "castle" ? await castleTroopOwners(tx, missionKey, target.castleKey) : [];
  await acquireUserLocks(tx, "unit", [userId, defOwner, ...setup.reinforced.map((rec) => rec.lenderUserId), ...holders]);
  if (defOwner) {
    const holder = await tx.territoryNationMember.findFirst({
      where: { userId: defOwner, nation: approvedNation(missionKey) },
      select: { nationId: true },
    });
    if (holder && !(await canAttack(tx, missionKey, (await siegeFaction(tx, userId, missionKey)).id, holder.nationId)).ok) {
      reward.push("외교 관계가 바뀌어 교전을 종료했습니다.");
      return "draw";
    }
    if (await isSameHousehold(tx, missionKey, userId, defOwner)) {
      reward.push("같은 주군을 섬기게 되어 교전을 종료했습니다.");
      return "draw";
    }
  }
  if (target.type === "outlaw") {
    const row = await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId }, select: { dong: true } });
    if (row) await acquirePgLock(tx, `neutral:${row.dong.trim()}`);
    const held = await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId }, select: { quizKey: true } });
    if (parseClaim(held?.quizKey)?.battleId !== battleId) {
      reward.push("대상이 전장을 떠나 교전을 종료했습니다.");
      return "draw";
    }
  }
  let castle = null;
  if (target.type === "castle") {
    await acquirePgLock(tx, `castle:${target.castleKey}`);
    castle = await loadCastle(tx, target.castleKey, missionKey);
    if (!castle || (castle.meta.owner ?? null) !== defOwner) {
      reward.push("성의 소유권이 바뀌어 교전을 종료했습니다.");
      return "draw";
    }
  }
  for (const key of [...new Set(setup.crews?.map((crew) => crew.harborKey))].sort()) await acquirePgLock(tx, `castle:${key}`);
  // 금을 고치기 전에 잡는다. 성 정산(city → 금)과 순서가 같아야 서로 막히지 않는다.
  await acquireUserLocks(tx, "city", [userId, defOwner, ...setup.reinforced.map((rec) => rec.lenderUserId)]);
  const winner = outcome.winner;
  const won = winner === 0;
  const outlawTier = target.type === "outlaw" ? (setup.tier ?? 1) as 1 | 2 | 3 : null;
  const me = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true, nickname: true } });
  const settled = settleAutoBattle({
    data: toJsonObject(me.data),
    resolved: setup.resolved,
    winner,
    kills: Math.min(5, outcome.routed[0]),
    outlawTier,
    now,
  });
  // 진 부대에 귀환 표시를 남긴다 (행군이 걸리기 전에도 다른 명령을 막는다). 돌아갈 영주성이 없으면 그 자리에 남는다.
  const nextData = winner === 1 && (await findHomeCastle(tx, userId, missionKey))
    ? withPendingReturns(settled.data, [...readPendingReturns(settled.data), ...setup.resolved.map((slot) => slot.commanderId)])
    : settled.data;
  await tx.missionUser.update({ where: { userId }, data: { data: defOwner && defOwner !== userId ? { ...nextData, raidedAt: now } : nextData } });
  if (outcome.kills[0] > 0) reward.push(`적 ${outcome.kills[0]}명 격파`);
  for (const p of settled.progress) {
    const name = setup.resolved.find((slot) => slot.commanderId === p.id)?.name ?? "지휘관";
    reward.push(`${name}  +${p.xpAfter - p.xpBefore} XP${p.levelAfter > p.levelBefore ? ` · Lv.${p.levelAfter}` : ""}`);
  }
  if (settled.injuredUntil) reward.push("선두 지휘관 부상 · 30분");
  const losses = lossesOf(spec, 0, setup.sources[0], outcome.survivors[0]);
  const lost = Object.values(losses).reduce((n, troops) => n + troopTotal(troops), 0);
  if (lost) reward.push(`병력 손실 ${lost}명 (쓰러진 병사의 절반은 부상병으로 돌아옵니다)`);
  await applyTroopLossesInTx(tx, userId, missionKey, losses);
  const defLosses = lossesOf(spec, 1, setup.sources[1], outcome.survivors[1]);
  // 원군이 잃은 병력은 성주가 아니라 보낸 사람에게서 뺀다
  const allyLost: number[] = [];
  for (const rec of setup.reinforced) {
    const id = allyCommanderId(rec);
    allyLost.push(troopTotal(defLosses[id]));
    if (defLosses[id]) await applyTroopLossesInTx(tx, rec.lenderUserId, missionKey, { [rec.unitId]: defLosses[id] });
    delete defLosses[id];
  }
  if (defOwner && defOwner !== userId) {
    await applyTroopLossesInTx(tx, defOwner, missionKey, defLosses);
  }
  if (target.type === "outlaw") {
    if (won) await tx.territoryNeutralUnit.delete({ where: { id: target.wildId } });
    else
      await tx.territoryNeutralUnit.update({
        where: { id: target.wildId },
        data: { quizKey: "", updatedAt: BigInt(now), legEndsAt: BigInt(now) },
      });
  }
  if (target.type === "castle" && castle) {
    const mine = await siegeFaction(tx, userId, missionKey);
    const key = { missionKey, castleKey: target.castleKey, attackerNationId: mine.id };
    // 주인 없는 항구와 역참은 한 번 이기면 바로 점령한다
    // 휴식 시간은 공성이 끝날 때 시작된다. 함께 시작한 같은 세력의 공성은 먼저 끝난 하나만 쌓는다.
    const last = await tx.territorySiege.findUnique({ where: { missionKey_castleKey_attackerNationId: key }, select: { updatedAt: true } });
    const rested = !castle.meta.owner || !last || last.updatedAt.getTime() <= fight.createdAt;
    const gain = !rested ? 0 : won && (castle.meta.kind === "harbor" || castle.meta.kind === "station") && !castle.meta.owner ? 100 : siegeGain(mine.isSolo, won);
    const siege = await tx.territorySiege.upsert({
      where: { missionKey_castleKey_attackerNationId: key },
      create: { ...key, gauge: gain, updatedAt: new Date(now) },
      update: rested ? { gauge: { increment: gain }, updatedAt: new Date(now) } : {},
    });
    if (!rested) reward.push("같은 세력의 공성이 먼저 끝나 이번 게이지는 쌓이지 않았습니다");
    let conquered = false;
    let razed = false;
    if (siege.gauge >= 100) {
      const done = await conquerCastle(tx, missionKey, castle, userId);
      conquered = done.conquered;
      razed = done.razed === true;
      await clearSiegeGauges(tx, missionKey, target.castleKey);
    }
    if (outcome.wallBroken) reward.push("성벽 돌파");
    reward.push(razed ? "영주성 함락 · 성이 무너졌습니다" : conquered ? "성 점령" : `공성 게이지 ${Math.min(100, siege.gauge)}%`);
    if (conquered && !castle.meta.owner) {
      const gold = captureGold(castle.meta.kind, target.castleKey);
      await grantInfluence(tx, userId, gold);
      reward.push(`점령 보상 금 +${gold}`);
    }
    if (defOwner) {
      const by = `${castle.name}: ${me.nickname?.trim() || "다른"} 영주의 공격`;
      await addNews(tx, defOwner, { at: now, castleKey: target.castleKey, ...(razed || conquered ? { lost: razed ? "home" as const : "fortress" as const } : {}), message: razed ? `${by}에 성이 무너졌습니다.` : conquered ? `${by}에 성을 빼앗겼습니다.` : `${by}을 ${won ? "막지 못했습니다" : "막아냈습니다"}. 공성 ${Math.min(100, siege.gauge)}%` });
    }
    if (setup.home && defOwner)
      await recordSiegeOnHomeInTx(tx, defOwner, missionKey, {
        castleKey: target.castleKey,
        at: now,
        by: me.nickname ?? "영주",
        defended: !won,
        conquered,
        report: {
          seconds: Math.round(outcome.ticks / TICKS_PER_SECOND),
          attacker: siegeTroops(spec, 0, setup.sources[0], outcome.survivors[0]),
          defender: siegeTroops(spec, 1, setup.sources[1], outcome.survivors[1]),
          lost: Object.values(defLosses).reduce((n, troops) => n + troopTotal(troops), 0),
          wallBroken: outcome.wallBroken,
          gauge: Math.min(100, siege.gauge),
        },
      });
  } else if (won) {
    const gold = outlawTier ? HUNT_GOLD[outlawTier] : 10;
    await grantInfluence(tx, userId, gold);
    reward.push(`금 +${gold}`);
    if (outlawTier) {
      const food = await grantFoodInTx(tx, userId, missionKey, HUNT_FOOD[outlawTier]);
      reward.push(food ? `식량 +${food}` : "창고가 가득 차 식량을 얻지 못했습니다");
    }
  }
  await recordBattleResult(tx, { missionKey, userId, won, outlaw: target.type === "outlaw" });
  if (defOwner && setup.defLead) {
    await settleDefenderLead(tx, defOwner, setup.defLead, winner === 1, Math.min(5, outcome.routed[1]), now);
    // 귀환 행군을 걸지 못해도 상대가 접속하면 지도가 다시 건다
    if (won && (await findHomeCastle(tx, defOwner, missionKey))) {
      const row = await tx.missionUser.findUnique({ where: { userId: defOwner }, select: { data: true } });
      if (row) await tx.missionUser.update({ where: { userId: defOwner }, data: { data: withPendingReturns(row.data, [...readPendingReturns(row.data), setup.defLead]) } });
    }
    await recordBattleResult(tx, { missionKey, userId: defOwner, won: winner === 1, outlaw: false });
  }
  if (setup.crews && outcome.ships && defOwner) {
    await settleShips(tx, missionKey, [userId, defOwner], me.nickname?.trim() || "다른", setup.crews, outcome.ships, now);
    reward.push(...shipNews(spec.ships ?? [], outcome.ships));
  }
  for (const [i, rec] of setup.reinforced.entries()) {
    const lostNews = allyLost[i] ? `병력 ${allyLost[i]}명을 잃었습니다.` : "잃은 병력은 없습니다.";
    await settleReinforcement(tx, rec.lenderUserId, rec.unitId, now, `${castle?.name ?? "동맹국 성"}에서 ${me.nickname?.trim() || "다른"} 영주의 공격을 ${won ? "막지 못했습니다" : "막아냈습니다"}. ${lostNews}`);
  }
  return winner;
}
