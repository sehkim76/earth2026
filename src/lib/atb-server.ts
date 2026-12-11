import { startAtb, issueCommand, type AtbState, type Command, type EncounterView } from "@/lib/atb";
import type { AutoFormation } from "@/lib/auto-battle";
import {
  type ResolvedSlot,
  settleAutoBattle,
  settleDefenderLead,
  settleReinforcement,
  troopLossesFor,
} from "@/lib/auto-battle-server";
import { BattleError, OUTLAW_HOLD_MS, parseClaim, toJsonObject } from "@/lib/battle-server";
import { troopTotal, type TroopCounts } from "@/lib/city";
import { applyTroopLossesInTx, recordSiegeOnHomeInTx } from "@/lib/city-server";
import { approvedNation, canAttack, siegeFaction, siegeGain } from "@/lib/nations";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import prisma from "@/lib/prismadb";
import { recordBattleResult } from "@/lib/records";
import {
  clearSiegeGauges,
  conquerCastle,
  currentSeasonId,
  ensureCastleSeason,
  grantInfluence,
  withNamedLock,
  type Tx,
} from "@/lib/territory";

export interface EncounterSetup {
  target:
    | { type: "outlaw"; wildId: number }
    | { type: "castle"; castleKey: string }
    | { type: "lord" | "unit"; targetId: string; targetOwnerId: string };
  attacker: AutoFormation;
  defender: AutoFormation;
  tier: number | null;
  defenderName: string;
  resolved: ResolvedSlot[];
  atkIds: Array<string | null>;
  atkTroops: Record<string, TroopCounts>;
  defOwner: string | null;
  defIds: Array<string | null>;
  defTroops: Record<string, TroopCounts>;
  defLead: string | null;
  reinforced: Array<{ lenderUserId: string; unitId: string }>;
  home: boolean;
}
interface Encounter {
  setup: EncounterSetup;
  state: AtbState;
  requestId: string;
  expiresAt: number;
  readyAt: number;
  reward: string[];
}

export async function resumeEncounter(
  tx: Tx,
  userId: string,
  missionKey: string,
  requestId: string,
  now: number,
): Promise<{ battleId: string } | null> {
  const row = await tx.territoryEncounter.findUnique({ where: { userId } });
  if (!row || row.missionKey !== missionKey) return null;
  const fight = row.state as unknown as Encounter;
  return (requestId && requestId === fight.requestId) || (fight.expiresAt > now && fight.state.winner === null)
    ? { battleId: row.battleId }
    : null;
}

export async function beginEncounter(
  tx: Tx,
  userId: string,
  missionKey: string,
  battleId: string,
  requestId: string,
  seed: number,
  now: number,
  setup: EncounterSetup,
): Promise<{ encounter: { battleId: string } }> {
  const state = startAtb(setup.attacker, setup.defender, seed);
  const fight: Encounter = {
    setup,
    state,
    requestId,
    readyAt: now + state.time,
    expiresAt: now + OUTLAW_HOLD_MS,
    reward: [],
  };
  if (state.winner !== null) await settle(tx, userId, missionKey, battleId, fight, now);
  const data = { missionKey, battleId, state: fight as unknown as object };
  await tx.territoryEncounter.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return { encounter: { battleId } };
}

function present(fight: Encounter, battleId: string): EncounterView {
  const { state, setup, readyAt, expiresAt, reward } = fight;
  const { teams, time, actor, turn, moves, winner } = state;
  return {
    battleId,
    teams,
    time,
    actor,
    turn,
    moves,
    winner,
    readyAt,
    expiresAt,
    reward,
    serverNow: Date.now(),
    defenderName: setup.defenderName,
    castle: setup.target.type === "castle",
    tier: setup.tier,
  };
}

async function load(
  db: Tx | typeof prisma,
  userId: string,
  missionKey: string,
  battleId: string,
): Promise<Encounter> {
  const row = await db.territoryEncounter.findUnique({ where: { userId } });
  if (!row || row.battleId !== battleId || row.missionKey !== missionKey)
    throw new BattleError("missing", 404, "전투를 찾을 수 없습니다.");
  const fight = row.state as unknown as Encounter;
  if (fight.state.winner === null && Date.now() >= fight.expiresAt)
    throw new BattleError("expired", 410, "전투 시간이 만료되었습니다.");
  return fight;
}
export async function readEncounter(userId: string, missionKey: string, battleId: string): Promise<EncounterView> {
  return present(await load(prisma, userId, missionKey, battleId), battleId);
}

async function settle(
  tx: Tx,
  userId: string,
  missionKey: string,
  battleId: string,
  fight: Encounter,
  now: number,
): Promise<void> {
  const { setup, state, reward } = fight;
  if (state.winner === null) throw new Error("unfinished encounter");
  const { target, defOwner } = setup;
  if (defOwner) {
    const holder = await tx.territoryNationMember.findFirst({
      where: { userId: defOwner, nation: approvedNation(missionKey) },
      select: { nationId: true },
    });
    if (
      holder &&
      !(await canAttack(tx, missionKey, (await siegeFaction(tx, userId, missionKey)).id, holder.nationId)).ok
    ) {
      state.winner = "draw";
      reward.push("외교 관계가 바뀌어 교전을 종료했습니다.");
      return;
    }
  }
  if (target.type === "outlaw") {
    const row = await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId }, select: { dong: true } });
    if (row) await acquirePgLock(tx, `neutral:${row.dong.trim()}`);
    const held = await tx.territoryNeutralUnit.findUnique({
      where: { id: target.wildId },
      select: { quizKey: true },
    });
    if (parseClaim(held?.quizKey)?.battleId !== battleId) {
      state.winner = "draw";
      reward.push("대상이 전장을 떠나 교전을 종료했습니다.");
      return;
    }
  }
  let castle = null;
  if (target.type === "castle") {
    await acquirePgLock(tx, `castle:${target.castleKey}`);
    castle = await ensureCastleSeason(tx, target.castleKey, missionKey);
    if (!castle || (castle.meta.owner ?? null) !== defOwner) {
      state.winner = "draw";
      reward.push("성의 소유권이 바뀌어 교전을 종료했습니다.");
      return;
    }
  }
  const won = state.winner === 0;
  const seasonId = currentSeasonId();
  const me = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true, nickname: true } });
  const settled = settleAutoBattle({
    data: toJsonObject(me.data),
    resolved: setup.resolved,
    winner: state.winner,
    kills: state.kills[0],
    vsOutlaw: target.type === "outlaw",
    now,
  });
  await tx.missionUser.update({ where: { userId }, data: { data: settled.data } });
  for (const p of settled.progress) {
    const name = setup.resolved.find((slot) => slot.commanderId === p.id)?.name ?? "지휘관";
    reward.push(
      `${name}  +${p.xpAfter - p.xpBefore} XP${p.levelAfter > p.levelBefore ? ` · Lv.${p.levelAfter}` : ""}`,
    );
  }
  if (settled.injuredUntil) reward.push("선두 지휘관 부상 · 30분");
  const losses = troopLossesFor(state.teams[0], setup.atkIds, setup.atkTroops);
  const lost = Object.values(losses).reduce((n, troops) => n + troopTotal(troops), 0);
  if (lost) reward.push(`병력 손실 ${lost}명`);
  await applyTroopLossesInTx(tx, userId, missionKey, losses);
  if (defOwner) {
    await applyTroopLossesInTx(tx, defOwner, missionKey, troopLossesFor(state.teams[1], setup.defIds, setup.defTroops));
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
    const gain = siegeGain(mine.isSolo, won);
    const siege = await tx.territorySiege.upsert({
      where: { missionKey_castleKey_attackerNationId: key },
      create: { ...key, gauge: gain },
      update: { gauge: { increment: gain } },
    });
    let conquered = false;
    let razed = false;
    if (siege.gauge >= 100) {
      const done = await conquerCastle(tx, missionKey, castle, userId);
      conquered = done.conquered;
      razed = done.razed === true;
      await clearSiegeGauges(tx, missionKey, target.castleKey);
    }
    reward.push(razed ? "영주성 함락 · 성이 무너졌습니다" : conquered ? "성 점령" : `공성 게이지 ${Math.min(100, siege.gauge)}%`);
    if (setup.home && defOwner)
      await recordSiegeOnHomeInTx(tx, defOwner, missionKey, {
        castleKey: target.castleKey,
        at: now,
        by: me.nickname ?? "영주",
        defended: !won,
        conquered,
      });
  } else if (won) {
    const gold = target.type === "outlaw" ? 20 : 10;
    await grantInfluence(tx, userId, gold);
    reward.push(`금 +${gold}`);
  }
  await recordBattleResult(tx, { missionKey, seasonId, userId, won, outlaw: target.type === "outlaw" });
  if (defOwner && setup.defLead) {
    await acquirePgLock(tx, `autobattle:${defOwner}`);
    await settleDefenderLead(tx, defOwner, setup.defLead, state.winner === 1, state.kills[1], now);
    await recordBattleResult(tx, {
      missionKey,
      seasonId,
      userId: defOwner,
      won: state.winner === 1,
      outlaw: false,
    });
  }
  for (const rec of setup.reinforced) {
    await acquirePgLock(tx, `autobattle:${rec.lenderUserId}`);
    await settleReinforcement(tx, rec.lenderUserId, rec.unitId, now);
  }
}

export async function commandEncounter(
  userId: string,
  missionKey: string,
  id: string,
  turn: number,
  command: Command | "retreat",
  target: number,
): Promise<EncounterView> {
  return withNamedLock(`autobattle:${userId}`, async (tx) => {
    const fight = await load(tx, userId, missionKey, id);
    const state = fight.state;
    const now = Date.now();
    if (state.turn !== turn || state.winner !== null) return present(fight, id);
    const previous = state.time;
    if (command === "retreat") {
      state.moves = [];
      state.winner = 1;
      state.turn++;
    } else {
      if (now < fight.readyAt) throw new BattleError("charging", 409, "아직 행동 게이지가 차지 않았습니다.");
      if (!issueCommand(state, command, target))
        throw new BattleError("invalid_command", 400, "사용할 수 없는 명령 또는 대상입니다.");
    }
    if (state.winner !== null) await settle(tx, userId, missionKey, id, fight, now);
    fight.readyAt = now + Math.max(420 * state.moves.length, state.time - previous);
    await tx.territoryEncounter.update({ where: { userId }, data: { state: fight as unknown as object } });
    return present(fight, id);
  });
}
