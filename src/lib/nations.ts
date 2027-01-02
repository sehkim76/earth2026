import prisma from "@/lib/prismadb";
import { SEASON_ID, type LoadedCastle, type Tx } from "@/lib/territory";
import { HOME_SHIELD_DAYS } from "@/lib/units";

// ---------------------------------------------------------------------------
// 동의 절차로 성립한 국가와 외교
// ---------------------------------------------------------------------------

export const ALLIANCE_CAP = 3;
export const NAP_HOURS = 48;
/** 동맹 제안에 답을 기다리는 날 수. 맺은 동맹에는 기한이 없다. */
const ALLIANCE_OFFER_DAYS = 7;
export const SOLO_GAUGE_PER_WIN = 25;
export const NATION_GAUGE_PER_WIN = 15;
/** 같은 쪽이 주인 있는 성을 다시 치기까지 쉬는 시간 */
export const SIEGE_REST_MS = 10 * 60_000;
/** 남을 공격한 적 없는 영주의 새 영주성을 지켜 주는 시간 */
export const HOME_SHIELD_MS = HOME_SHIELD_DAYS * 24 * 3600_000;
/** 갓 완공한 요새를 지켜 주는 시간 */
export const FORTRESS_SHIELD_MS = 30 * 60_000;

export type DiplomacyType = "nap" | "alliance";

export interface NationSummary {
  id: string;
  name: string;
  leaderUserId: string;
  memberCount: number;
  isSolo: boolean;
  myRole: string | null;
}

export const approvedNation = (missionKey: string) => ({
  missionKey, seasonId: SEASON_ID, declaration: { is: { status: "approved" } },
});

export async function playerTitles(db: Tx | typeof prisma, missionKey: string, userIds: string[]): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  if (!userIds.length) return titles;
  const members = await db.territoryNationMember.findMany({
    where: { userId: { in: userIds }, nation: approvedNation(missionKey) },
    select: { userId: true, role: true },
  });
  for (const member of members) {
    if (titles.get(member.userId) !== "국왕") titles.set(member.userId, member.role === "leader" ? "국왕" : "제후");
  }
  return titles;
}

export async function getMyNation(
  db: Tx | typeof prisma,
  userId: string,
  missionKey: string,
): Promise<NationSummary | null> {
  const client = db as typeof prisma;
  const existing = await client.territoryNationMember.findFirst({
    where: { userId, nation: approvedNation(missionKey) },
    orderBy: [{ role: "asc" }, { joinedAt: "asc" }, { id: "asc" }],
    include: { nation: { include: { _count: { select: { members: true } } } } },
  });
  if (!existing) return null;
  const count = existing.nation._count.members;
  return {
    id: existing.nation.id,
    name: existing.nation.name,
    leaderUserId: existing.nation.leaderUserId,
    memberCount: count,
    isSolo: count <= 1,
    myRole: existing.role,
  };
}

/** 국왕은 나라 없는 영주와 다른 나라의 국왕을 신하로 초대할 수 있다. 남의 제후는 부르지 못한다. */
export const canInviteToNation = (mine: NationSummary | null, theirs: NationSummary | null): boolean =>
  mine?.myRole === "leader" && theirs?.id !== mine.id && (!theirs || theirs.myRole === "leader");

/** 무소속 영주도 개인 공성 게이지를 쌓을 수 있다. */
export async function siegeFaction(db: Tx, userId: string, missionKey: string): Promise<{ id: string; isSolo: boolean }> {
  return (await getMyNation(db, userId, missionKey)) ?? { id: `solo:${userId}`, isSolo: true };
}

// ---------------------------------------------------------------------------
// 외교
// ---------------------------------------------------------------------------

/** 두 국가가 서로 공격 가능한가 (동맹/불가침이면 불가). */
export async function canAttack(
  db: Tx | typeof prisma,
  missionKey: string,
  fromNationId: string,
  toNationId: string,
): Promise<{ ok: boolean; reason: string | null }> {
  if (fromNationId === toNationId) return { ok: false, reason: "same_nation" };
  const client = db as typeof prisma;
  const now = new Date();
  const rel = await client.territoryDiplomacy.findFirst({
    where: {
      missionKey,
      status: "active",
      OR: [
        { fromNationId, toNationId },
        { fromNationId: toNationId, toNationId: fromNationId },
      ],
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
    },
    orderBy: { createdAt: "desc" },
  });
  if (!rel) return { ok: true, reason: null };
  if (rel.type === "alliance" || rel.type === "nap") {
    return { ok: false, reason: rel.type };
  }
  return { ok: true, reason: null };
}

/** 동맹 수 (상한 3개국). */
export async function allianceCount(
  db: Tx | typeof prisma,
  missionKey: string,
  nationId: string,
): Promise<number> {
  const client = db as typeof prisma;
  const now = new Date();
  return client.territoryDiplomacy.count({
    where: {
      missionKey,
      type: "alliance",
      status: "active",
      OR: [{ fromNationId: nationId }, { toNationId: nationId }],
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
    },
  });
}

/** 제안의 기한. 불가침은 받아들인 때부터 다시 잰다. */
export function expiryFor(type: DiplomacyType): Date {
  return new Date(Date.now() + (type === "nap" ? NAP_HOURS : ALLIANCE_OFFER_DAYS * 24) * 3600_000);
}

// ---------------------------------------------------------------------------
// 공성 게이지
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 공성 게이지 단가 (적립·정복은 호출 측 트랜잭션에서 수행)
// ---------------------------------------------------------------------------

/** 다른 영주를 공격한 적이 있나 (전투를 정산할 때 MissionUser.data.raidedAt에 남긴다) */
export const hasRaided = (data: unknown): boolean => typeof data === "object" && data !== null && "raidedAt" in data;

/** 이 성을 지금 칠 수 없으면 다시 칠 수 있는 시각과 까닭. 주인 없는 성은 언제나 칠 수 있다. */
export async function siegeWait(db: Tx | typeof prisma, missionKey: string, castle: Pick<LoadedCastle, "castleKey" | "meta">, factionId: string): Promise<{ until: number; reason: "home" | "shield" | "rest" } | null> {
  const { owner, kind, readyAt, createdAt } = castle.meta;
  if (!owner) return null;
  const now = Date.now();
  const home = kind === "lord" ? Date.parse(createdAt) + HOME_SHIELD_MS : 0;
  if (home > now) {
    const row = await (db as typeof prisma).missionUser.findUnique({ where: { userId: owner }, select: { data: true } });
    if (row && !hasRaided(row.data)) return { until: home, reason: "home" };
  }
  const shield = kind === "noble" && readyAt ? readyAt + FORTRESS_SHIELD_MS : 0;
  if (shield > now) return { until: shield, reason: "shield" };
  const last = await (db as typeof prisma).territorySiege.findUnique({
    where: { missionKey_castleKey_attackerNationId: { missionKey, castleKey: castle.castleKey, attackerNationId: factionId } },
    select: { updatedAt: true },
  });
  const rest = last ? last.updatedAt.getTime() + SIEGE_REST_MS : 0;
  return rest > now ? { until: rest, reason: "rest" } : null;
}

/** 1회 기여 게이지: 솔로 25 / 국가원 15, 패배는 절반(하한 +5). */
export function siegeGain(solo: boolean, won: boolean): number {
  const base = solo ? SOLO_GAUGE_PER_WIN : NATION_GAUGE_PER_WIN;
  return won ? base : Math.max(5, Math.floor(base / 2));
}
