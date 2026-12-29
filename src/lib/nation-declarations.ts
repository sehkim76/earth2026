import type { Prisma } from "@/generated/prisma/client";
import { toJsonObject } from "@/lib/battle-server";
import { FOUNDING_GOLD, FOUNDING_KEEP_LEVEL, parseCityState, settleCity } from "@/lib/city";
import { hasFoundedNation, proclamationLock, ratify, refundFounding, VOTING_PERIOD_MS, votingClosed } from "@/lib/nation-ratification";
import { scheduleDeclarationDeadline } from "@/lib/nation-vote-schedule";
import { approvedNation, getMyNation } from "@/lib/nations";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import prisma from "@/lib/prismadb";
import { dongBboxServer, isInDongServer } from "@/lib/server-walkable";
import { clearAllianceReinforcements, parseCastleMeta, SEASON_ID, spendInfluence, withNamedLock, type Tx } from "@/lib/territory";

export class DeclarationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function proposeNation(userId: string, missionKey: string, castleKey: string, name: string): Promise<{ founded: boolean }> {
  const pending = await withNamedLock(proclamationLock(missionKey, SEASON_ID), async tx => {
    if (await hasFoundedNation(tx, missionKey, SEASON_ID, userId))
      throw new DeclarationError(409, "국왕은 현재 국가를 해체한 뒤 새 국가를 선포할 수 있습니다.");
    const events = await tx.aRMissionEvent.findMany({
      where: { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" } },
      select: { EventKey: true, string_param1: true },
    });
    const castles = events.map(e => ({ key: e.EventKey, meta: parseCastleMeta(e.string_param1) }))
      .filter(c => c.meta?.status === "active");
    const castle = castles.find(c => c.key === castleKey)?.meta;
    if (!castle || castle.owner !== userId) throw new DeclarationError(403, "자신이 보유한 성에서 선포할 수 있습니다.");
    const dong = castle.dong;
    const active = await tx.territoryDeclaration.findFirst({
      where: { missionKey, seasonId: SEASON_ID, dong, status: { in: ["pending", "approved"] } },
    });
    if (active) throw new DeclarationError(409, active.status === "pending" ? "이미 이 지역에서 동의를 받고 있습니다." : "이미 국가가 선포된 지역입니다.");
    // 국호는 동이 바뀌어도 같은 미션에서만 유일하다. 부결된 선포는 이름을 반환한다.
    const duplicates = await tx.$queryRaw<{ taken: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM "TerritoryNation"
        WHERE "missionKey" = ${missionKey} AND lower(normalize(btrim(name), NFC)) = lower(normalize(btrim(${name}), NFC))
        UNION ALL
        SELECT 1 FROM "TerritoryDeclaration"
        WHERE "missionKey" = ${missionKey} AND status IN ('pending', 'approved')
          AND lower(normalize(btrim(name), NFC)) = lower(normalize(btrim(${name}), NFC))
      ) AS taken
    `;
    if (duplicates[0]?.taken) throw new DeclarationError(409, "이 미션에서 이미 사용 중인 국호입니다. 다른 이름을 입력해 주세요.");
    const bounds = dongBboxServer(dong);
    if (!bounds) throw new DeclarationError(503, "행정동 경계를 확인할 수 없어 선포를 보류했습니다. 다시 시도해 주세요.");
    const owners = castles.filter(c => c.meta?.dong === dong).flatMap(c => c.meta?.owner ? [c.meta.owner] : []);
    const residents = await tx.missionUser.findMany({
      where: { ARMissionKey: missionKey, OR: [
        { userId: { in: owners } },
        { lat: { gte: bounds.minLat, lte: bounds.maxLat }, lon: { gte: bounds.minLon, lte: bounds.maxLon } },
      ] },
      select: { userId: true, lat: true, lon: true },
    });
    const ownerIds = new Set(owners);
    const voters = residents.filter(r => ownerIds.has(r.userId) ||
      (r.lat !== null && r.lon !== null && isInDongServer(dong, Number(r.lat), Number(r.lon))));
    if (!voters.some(v => v.userId === userId)) throw new DeclarationError(409, "현재 미션 소속을 확인해 주세요.");
    const city = await tx.territoryCity.findUnique({ where: { userId }, select: { data: true } });
    const now = Date.now();
    if (settleCity(parseCityState(city?.data, now), now).state.buildings.keep < FOUNDING_KEEP_LEVEL)
      throw new DeclarationError(409, `본관을 Lv.${FOUNDING_KEEP_LEVEL}까지 올려야 나라를 세울 수 있습니다.`);
    if (!(await spendInfluence(tx, userId, FOUNDING_GOLD))) throw new DeclarationError(402, `나라를 세우려면 금 ${FOUNDING_GOLD.toLocaleString("ko-KR")}이 필요합니다.`);
    const proposal = await tx.territoryDeclaration.create({ data: {
      missionKey, seasonId: SEASON_ID, dong, castleKey, proposerId: userId, name,
      votes: { create: voters.map(v => ({ userId: v.userId, consent: v.userId === userId ? true : null })) },
    } });
    if (voters.length === 1) {
      await ratify(tx, proposal.id);
      return null;
    }
    return proposal;
  });
  // 커밋 뒤에 마감 정산을 예약한다. 실패해도 선포는 유지되고 /api/nations 조회 때 정산된다.
  if (pending) {
    await scheduleDeclarationDeadline(pending.id, pending.createdAt.getTime() + VOTING_PERIOD_MS)
      .catch((error: unknown) => console.error("[nations] deadline schedule failed", error));
  }
  return { founded: !pending };
}

export async function dissolveNation(userId: string, missionKey: string, nationId: string): Promise<void> {
  await withNamedLock(proclamationLock(missionKey, SEASON_ID), async tx => {
    const nation = await tx.territoryNation.findFirst({
      where: { ...approvedNation(missionKey), id: nationId, leaderUserId: userId },
      select: { id: true },
    });
    if (!nation) throw new DeclarationError(403, "현재 자신이 다스리는 국가만 해체할 수 있습니다.");
    const alliances = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "TerritoryDiplomacy" WHERE "missionKey" = ${missionKey} AND type = 'alliance'
        AND ("fromNationId" = ${nationId} OR "toNationId" = ${nationId}) ORDER BY id FOR UPDATE
    `;
    for (const alliance of alliances) await clearAllianceReinforcements(tx, alliance.id);
    await tx.territoryDeclaration.update({ where: { nationId }, data: { nationId: null, status: "dissolved" } });
    await tx.territorySiege.deleteMany({ where: { missionKey, attackerNationId: nationId } });
    await tx.territoryNation.delete({ where: { id: nationId } });
  });
}

export async function voteOnNation(userId: string, missionKey: string, id: string, consent: boolean): Promise<void> {
  const expired = await withNamedLock(proclamationLock(missionKey, SEASON_ID), async tx => {
    const vote = await tx.territoryDeclarationVote.findUnique({
      where: { declarationId_userId: { declarationId: id, userId } }, include: { declaration: true },
    });
    if (!vote || vote.declaration.missionKey !== missionKey || vote.declaration.seasonId !== SEASON_ID)
      throw new DeclarationError(404, "응답할 수 있는 선포가 없습니다.");
    if (vote.consent === consent) return false;
    if (vote.declaration.status === "pending" && votingClosed(vote.declaration.createdAt)) {
      await ratify(tx, id);
      return true;
    }
    if (vote.declaration.status !== "pending" || vote.consent !== null)
      throw new DeclarationError(409, "이미 응답했거나 투표가 끝났습니다.");
    await tx.territoryDeclarationVote.update({
      where: { declarationId_userId: { declarationId: id, userId } }, data: { consent },
    });
    if (consent) await ratify(tx, id);
    else {
      await tx.territoryDeclaration.update({ where: { id }, data: { status: "rejected" } });
      await refundFounding(tx, vote.declaration.proposerId);
    }
    return false;
  });
  if (expired) throw new DeclarationError(409, "24시간의 응답 기한이 지났습니다.");
}

const INVITE_MS = 7 * 86_400_000;
const INVITE_CAP = 5;

/** 받은 초대 (MissionUser.data.nationInvites). 7일이 지나면 사라진다. */
function readInvites(data: unknown): { nationId: string; at: number }[] {
  const raw = toJsonObject(data).nationInvites;
  return (Array.isArray(raw) ? raw as unknown as { nationId: string; at: number }[] : []).filter((invite) => invite.at > Date.now() - INVITE_MS);
}

const saveInvites = async (tx: Tx, userId: string, data: unknown, invites: { nationId: string; at: number }[]): Promise<void> => {
  await tx.missionUser.update({ where: { userId }, data: { data: { ...toJsonObject(data), nationInvites: invites } as unknown as Prisma.InputJsonObject } });
};

/** 국왕이 나라 없는 성주를 초대한다. */
export async function inviteToNation(userId: string, missionKey: string, castleKey: string): Promise<void> {
  await withNamedLock(proclamationLock(missionKey, SEASON_ID), async tx => {
    const nation = await getMyNation(tx, userId, missionKey);
    if (nation?.myRole !== "leader") throw new DeclarationError(403, "국왕만 초대할 수 있습니다.");
    const castle = await tx.aRMissionEvent.findFirst({ where: { ARMissionKey: missionKey, EventKey: castleKey }, select: { string_param1: true } });
    const target = parseCastleMeta(castle?.string_param1)?.owner;
    if (!target || target === userId) throw new DeclarationError(404, "초대할 성주가 없습니다.");
    if (await getMyNation(tx, target, missionKey)) throw new DeclarationError(409, "이미 나라가 있는 영주입니다.");
    await acquirePgLock(tx, `unit:${target}`);
    const row = await tx.missionUser.findUniqueOrThrow({ where: { userId: target }, select: { data: true } });
    const invites = readInvites(row.data);
    if (invites.some((invite) => invite.nationId === nation.id)) throw new DeclarationError(409, "이미 초대했습니다. 답을 기다려 주세요.");
    await saveInvites(tx, target, row.data, [...invites, { nationId: nation.id, at: Date.now() }].slice(-INVITE_CAP));
  });
}

export async function answerInvite(userId: string, missionKey: string, nationId: string, consent: boolean): Promise<void> {
  await withNamedLock(proclamationLock(missionKey, SEASON_ID), async tx => {
    await acquirePgLock(tx, `unit:${userId}`);
    const row = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true } });
    const invites = readInvites(row.data);
    if (!invites.some((invite) => invite.nationId === nationId)) throw new DeclarationError(404, "이미 지난 초대입니다.");
    if (consent) {
      const nation = await tx.territoryNation.findFirst({ where: { ...approvedNation(missionKey), id: nationId }, select: { id: true } });
      if (!nation) throw new DeclarationError(404, "사라진 나라입니다.");
      if (await getMyNation(tx, userId, missionKey)) throw new DeclarationError(409, "이미 소속된 나라가 있습니다.");
      const own = await tx.territoryDeclaration.findFirst({ where: { missionKey, seasonId: SEASON_ID, proposerId: userId, status: "pending" }, select: { id: true } });
      if (own) throw new DeclarationError(409, "내가 낸 국가 선포의 투표가 끝난 뒤에 들어갈 수 있습니다.");
      await tx.territoryNationMember.create({ data: { nationId, userId, role: "member" } });
    }
    await saveInvites(tx, userId, row.data, consent ? [] : invites.filter((invite) => invite.nationId !== nationId));
  });
}

/** 답을 기다리는 초대. 사라진 나라의 초대는 뺀다. */
export async function nationInvites(userId: string, missionKey: string): Promise<{ nationId: string; name: string }[]> {
  const row = await prisma.missionUser.findUnique({ where: { userId }, select: { data: true } });
  const ids = readInvites(row?.data).map((invite) => invite.nationId);
  if (!ids.length) return [];
  const nations = await prisma.territoryNation.findMany({ where: { ...approvedNation(missionKey), id: { in: ids } }, select: { id: true, name: true } });
  return nations.map(({ id, name }) => ({ nationId: id, name }));
}

export async function declarationInbox(userId: string, missionKey: string) {
  const where = { missionKey, seasonId: SEASON_ID, votes: { some: { userId } } };
  const select = {
    id: true, createdAt: true, name: true, dong: true, castleKey: true, proposerId: true, status: true,
    votes: { where: { userId }, select: { consent: true } },
    _count: { select: { votes: { where: { consent: true } } } },
  } as const;
  const [current, rejected] = await Promise.all([
    prisma.territoryDeclaration.findMany({ where: { ...where, status: { in: ["pending", "approved"] } }, select, orderBy: { createdAt: "desc" } }),
    prisma.territoryDeclaration.findMany({ where: { ...where, status: "rejected" }, select, orderBy: { createdAt: "desc" }, take: 5 }),
  ]);
  const proposals = [...current, ...rejected];
  if (!proposals.length) return [];
  const [counts, gps, players] = await Promise.all([
    prisma.territoryDeclarationVote.groupBy({ by: ["declarationId"], where: { declarationId: { in: proposals.map(p => p.id) } }, _count: true }),
    prisma.aRMissionGPS.findMany({ where: { ARMissionKey: missionKey, EventKey: { in: proposals.map(p => p.castleKey) } }, select: { EventKey: true, locationname: true } }),
    prisma.missionUser.findMany({ where: { userId: { in: proposals.map(p => p.proposerId) } }, select: { userId: true, nickname: true } }),
  ]);
  const totals = new Map(counts.map(c => [c.declarationId, c._count]));
  const castles = new Map(gps.map(c => [c.EventKey, c.locationname]));
  const names = new Map(players.map(p => [p.userId, p.nickname]));
  return proposals.map(p => ({
    id: p.id, name: p.name, deadline: p.createdAt.getTime() + VOTING_PERIOD_MS, castleName: castles.get(p.castleKey) || p.castleKey,
    proposer: names.get(p.proposerId) || "영주", mine: p.proposerId === userId,
    status: p.status, consent: p.votes[0]?.consent ?? null, agreed: p._count.votes, total: totals.get(p.id) ?? 0,
  }));
}
