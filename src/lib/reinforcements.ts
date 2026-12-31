// 원군: 동맹국 성에 부대를 주둔시키고 다시 불러온다 (서버 전용).
// 명단은 동맹 기록 하나에 모여 있어 동맹 단위로 잠그고, 순서는 diplomacy: → unit: → castle: 이다.

import { GarrisonError } from "@/lib/castle-garrison";
import { troopTotal } from "@/lib/city";
import { readTroopBonuses } from "@/lib/city-server";
import { approvedNation, getMyNation } from "@/lib/nations";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import prisma from "@/lib/prismadb";
import { countReinforced, haversineM, JOIN_RADIUS_M, loadCastle, lockReinforcements, parseReinforcements, withNamedLock, type LoadedCastle, type Tx } from "@/lib/territory";
import { isDefeatReturning, loadUnits, positionAtMoveTarget, UNIT_GARRISON_CAP_PER_CASTLE, withUnits } from "@/lib/units";

/** 동맹 하나가 보낼 수 있는 원군 수 (성마다 1부대) */
export const REINFORCEMENT_CAP = 3;

type Db = Tx | typeof prisma;
type Spot = { lat: number; lon: number };
interface ReinforcementOrder {
  userId: string;
  missionKey: string;
  castleKey: string;
  unitId: string;
}

/** 이 성의 주인 나라와 맺은 동맹과, 지금 원군을 더 보낼 수 없는 까닭. 동맹국 성이 아니면 null. */
export async function reinforcementSlot(
  db: Db, userId: string, missionKey: string, castle: LoadedCastle,
): Promise<{ allianceId: string; payload: string | null; problem: string | null } | null> {
  if (!castle.meta.owner || castle.meta.owner === userId) return null;
  const client = db as typeof prisma;
  const [mine, holder] = await Promise.all([
    getMyNation(db, userId, missionKey),
    client.territoryNationMember.findFirst({
      where: { userId: castle.meta.owner, nation: approvedNation(missionKey) },
      select: { nationId: true },
    }),
  ]);
  if (!mine || !holder || holder.nationId === mine.id) return null;
  const alliance = await client.territoryDiplomacy.findFirst({
    where: {
      missionKey, type: "alliance", status: "active",
      OR: [{ fromNationId: mine.id, toNationId: holder.nationId }, { fromNationId: holder.nationId, toNationId: mine.id }],
    },
    select: { id: true, payload: true },
  });
  if (!alliance) return null;
  const sent = parseReinforcements(alliance.payload);
  const problem = castle.meta.status !== "active" ? "castle_pending"
    : sent.some((r) => r.castleKey === castle.castleKey) ? "ally_slot"
    : sent.length >= REINFORCEMENT_CAP ? "ally_cap"
    : castle.meta.garrison + await countReinforced(db, missionKey, castle.castleKey) >= UNIT_GARRISON_CAP_PER_CASTLE ? "garrison_full"
    : null;
  return { allianceId: alliance.id, payload: alliance.payload, problem };
}

/** 성 앞에 도착한 부대를 동맹국 성에 원군으로 들여보낸다. unit 잠금 밖에서 부른다. */
export async function lendUnit({ userId, missionKey, castleKey, unitId }: ReinforcementOrder): Promise<Spot> {
  const slotOf = async (db: Db) => {
    const castle = await loadCastle(db, castleKey, missionKey);
    if (!castle) throw new GarrisonError("castle_not_found");
    const slot = await reinforcementSlot(db, userId, missionKey, castle);
    if (!slot) throw new GarrisonError("not_owner");
    return { castle, ...slot };
  };
  const { allianceId } = await slotOf(prisma);
  return withNamedLock(`diplomacy:${allianceId}`, async (tx) => {
    await acquirePgLock(tx, `unit:${userId}`);
    await acquirePgLock(tx, `castle:${castleKey}`);
    await lockReinforcements(tx, allianceId);
    const { castle, payload, problem, allianceId: current } = await slotOf(tx);
    if (current !== allianceId) throw new GarrisonError("not_owner");
    const row = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true } });
    const units = loadUnits(row.data);
    const unit = units.find((u) => u.id === unitId);
    if (!unit) throw new GarrisonError("unit_not_found");
    const now = Date.now();
    if (isDefeatReturning(row.data, unitId, now)) throw new GarrisonError("defeat_return");
    if (unit.state !== "field" || unit.ship) throw new GarrisonError("unit_unavailable");
    if (unit.moveTarget && unit.moveTarget.endsAt > now) throw new GarrisonError("still_moving");
    const at = unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : unit;
    if (haversineM(at.lat, at.lon, castle.lat, castle.lon) > JOIN_RADIUS_M) throw new GarrisonError("out_of_range");
    if (problem) throw new GarrisonError(problem);
    if (!troopTotal((await readTroopBonuses(tx, userId, missionKey)).troops[unitId])) throw new GarrisonError("no_troops");
    const { lat, lon } = castle;
    await tx.territoryDiplomacy.update({
      where: { id: allianceId },
      data: { payload: JSON.stringify({ reinforcements: [...parseReinforcements(payload), { castleKey, unitId, lenderUserId: userId }] }) },
    });
    await tx.missionUser.update({
      where: { userId },
      data: { data: withUnits(row.data, units.map((u) => u.id === unitId ? { ...u, state: "garrisoned" as const, castleKey, lat, lon, moveTarget: null, lastMoveAt: now } : u)) },
    });
    return { lat, lon };
  });
}

/** 원군을 성 밖으로 불러낸다. 보낸 사람이면 동맹 상태와 상관없이 언제든 된다. */
export async function recallUnit({ userId, missionKey, castleKey, unitId }: ReinforcementOrder): Promise<Spot> {
  const isMine = (r: { castleKey: string; unitId: string; lenderUserId: string }): boolean =>
    r.castleKey === castleKey && r.unitId === unitId && r.lenderUserId === userId;
  const rows = await prisma.territoryDiplomacy.findMany({
    where: { missionKey, type: "alliance", payload: { contains: JSON.stringify(unitId) } },
    select: { id: true, payload: true },
  });
  const locks = rows.filter((row) => parseReinforcements(row.payload).some(isMine)).map((row) => row.id).sort();
  return withNamedLock(locks.map((id) => `diplomacy:${id}`), async (tx) => {
    await acquirePgLock(tx, `unit:${userId}`);
    const row = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true } });
    const units = loadUnits(row.data);
    const unit = units.find((u) => u.id === unitId);
    if (unit?.state !== "garrisoned" || unit.castleKey !== castleKey) throw new GarrisonError("not_garrisoned");
    for (const id of locks) await lockReinforcements(tx, id);
    for (const alliance of await tx.territoryDiplomacy.findMany({ where: { id: { in: locks } }, select: { id: true, payload: true } })) {
      await tx.territoryDiplomacy.update({
        where: { id: alliance.id },
        data: { payload: JSON.stringify({ reinforcements: parseReinforcements(alliance.payload).filter((r) => !isMine(r)) }) },
      });
    }
    const { lat, lon } = (await loadCastle(tx, castleKey, missionKey)) ?? unit;
    await tx.missionUser.update({
      where: { userId },
      data: { data: withUnits(row.data, units.map((u) => u.id === unitId ? { ...u, state: "field" as const, castleKey: null, lat, lon, moveTarget: null, lastMoveAt: Date.now() } : u)) },
    });
    return { lat, lon };
  });
}

/** 행군을 마친 부대들을 원군으로 들여보낸다. 들어갈 수 없으면 성 앞에 그대로 선다. 들어간 부대 수를 돌려준다. */
export async function lendArrivals(userId: string, missionKey: string, arrivals: { unitId: string; castleKey: string }[]): Promise<number> {
  let lent = 0;
  for (const arrival of arrivals) {
    try {
      await lendUnit({ userId, missionKey, ...arrival });
      lent += 1;
    } catch (error) {
      if (!(error instanceof GarrisonError)) throw error;
    }
  }
  return lent;
}
