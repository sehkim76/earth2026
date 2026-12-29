import { approvedNation } from "@/lib/nations";
import type prisma from "@/lib/prismadb";
import { parseCastleMeta, SEASON_ID, type Tx } from "@/lib/territory";

// ---------------------------------------------------------------------------
// 전적 (개인 단위 기록, 국가 랭킹은 구성원 합산)
// ---------------------------------------------------------------------------

export interface BattleRecordInput {
  missionKey: string;
  userId: string;
  won: boolean;
  outlaw: boolean;
}

type Db = Tx | typeof prisma;

/** 오토배틀 1판 기록 (승/패 + 무법자 승리). upsert 원자적이라 락 불필요. */
export async function recordBattleResult(db: Db, input: BattleRecordInput): Promise<void> {
  const client = db as typeof prisma;
  await client.territorySeasonRecord.upsert({
    where: {
      missionKey_seasonId_userId: { missionKey: input.missionKey, seasonId: SEASON_ID, userId: input.userId },
    },
    create: {
      missionKey: input.missionKey,
      seasonId: SEASON_ID,
      userId: input.userId,
      wins: input.won ? 1 : 0,
      losses: input.won ? 0 : 1,
      outlawWins: input.won && input.outlaw ? 1 : 0,
      conquests: 0,
    },
    update: {
      wins: { increment: input.won ? 1 : 0 },
      losses: { increment: input.won ? 0 : 1 },
      outlawWins: { increment: input.won && input.outlaw ? 1 : 0 },
      updatedAt: new Date(),
    },
  });
}

/** 정복 1회 기록 (conquerCastle 정복 경로에서 호출). */
export async function recordConquest(db: Db, missionKey: string, userId: string): Promise<void> {
  const client = db as typeof prisma;
  await client.territorySeasonRecord.upsert({
    where: { missionKey_seasonId_userId: { missionKey, seasonId: SEASON_ID, userId } },
    create: { missionKey, seasonId: SEASON_ID, userId, wins: 0, losses: 0, outlawWins: 0, conquests: 1 },
    update: { conquests: { increment: 1 }, updatedAt: new Date() },
  });
}

export interface UserRankingRow {
  userId: string;
  nickname: string;
  nationId: string | null;
  nationName: string | null;
  wins: number;
  losses: number;
  outlawWins: number;
  conquests: number;
  /** 지금 가진 성·요새·항구·역참 수 */
  castles: number;
}

export interface NationRankingRow {
  nationId: string;
  nationName: string;
  memberCount: number;
  wins: number;
  losses: number;
  outlawWins: number;
  conquests: number;
  castles: number;
}

/** 영주마다 지금 가진 땅의 수 */
async function castleCounts(client: typeof prisma, missionKey: string): Promise<Map<string, number>> {
  const events = await client.aRMissionEvent.findMany({ where: { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" } }, select: { string_param1: true } });
  const counts = new Map<string, number>();
  for (const event of events) {
    const meta = parseCastleMeta(event.string_param1);
    if (meta?.owner && meta.status === "active") counts.set(meta.owner, (counts.get(meta.owner) ?? 0) + 1);
  }
  return counts;
}

/** 영토 랭킹: 지금 가진 땅이 많은 순 (같으면 승리 순). 전체를 돌려준다. */
export async function getLandRankings(db: Db, missionKey: string): Promise<UserRankingRow[]> {
  const client = db as typeof prisma;
  const counts = await castleCounts(client, missionKey);
  const records = await client.territorySeasonRecord.findMany({ where: { missionKey, seasonId: SEASON_ID, userId: { in: [...counts.keys()] } } });
  const byUser = new Map(records.map((r) => [r.userId, r]));
  const rows = [...counts.keys()].map((userId) => byUser.get(userId) ?? { userId, wins: 0, losses: 0, outlawWins: 0, conquests: 0 });
  return (await toUserRows(client, missionKey, rows, counts)).sort((a, b) => b.castles - a.castles || b.wins - a.wins);
}

/** 개인 랭킹 (승리 순). */
export async function getUserRankings(
  db: Db,
  missionKey: string,
  limit: number,
): Promise<UserRankingRow[]> {
  const client = db as typeof prisma;
  const records = await client.territorySeasonRecord.findMany({
    where: { missionKey, seasonId: SEASON_ID },
    orderBy: [{ wins: "desc" }, { conquests: "desc" }],
    take: Math.max(1, Math.min(50, limit)),
  });
  return records.length ? toUserRows(client, missionKey, records, await castleCounts(client, missionKey)) : [];
}

async function toUserRows(
  client: typeof prisma, missionKey: string,
  records: Pick<UserRankingRow, "userId" | "wins" | "losses" | "outlawWins" | "conquests">[], counts: Map<string, number>,
): Promise<UserRankingRow[]> {
  const userIds = records.map((r) => r.userId);
  const [users, memberships] = await Promise.all([
    client.missionUser.findMany({ where: { userId: { in: userIds } }, select: { userId: true, nickname: true } }),
    client.territoryNationMember.findMany({
      where: { userId: { in: userIds }, nation: approvedNation(missionKey) },
      select: { userId: true, nationId: true, nation: { select: { name: true } } },
    }),
  ]);
  const nameById = new Map(users.map((u) => [u.userId, u.nickname]));
  const nationByUser = new Map(memberships.map((m) => [m.userId, { id: m.nationId, name: m.nation.name }]));
  return records.map((r) => {
    const nation = nationByUser.get(r.userId) ?? null;
    return {
      userId: r.userId,
      nickname: nameById.get(r.userId) ?? "무명",
      nationId: nation?.id ?? null,
      nationName: nation?.name ?? null,
      wins: r.wins,
      losses: r.losses,
      outlawWins: r.outlawWins,
      conquests: r.conquests,
      castles: counts.get(r.userId) ?? 0,
    };
  });
}

/** 국가 랭킹 (구성원 합산, 승리 순). */
export async function getNationRankings(
  db: Db,
  missionKey: string,
  limit: number,
): Promise<NationRankingRow[]> {
  const client = db as typeof prisma;
  const [counts, nations, records] = await Promise.all([
    castleCounts(client, missionKey),
    client.territoryNation.findMany({
      where: approvedNation(missionKey),
      select: { id: true, name: true, members: { select: { userId: true } } },
    }),
    client.territorySeasonRecord.findMany({ where: { missionKey, seasonId: SEASON_ID } }),
  ]);
  const byUser = new Map(records.map((r) => [r.userId, r]));
  const rows: NationRankingRow[] = nations.map((n) => {
    let wins = 0;
    let losses = 0;
    let outlawWins = 0;
    let conquests = 0;
    let castles = 0;
    for (const m of n.members) {
      castles += counts.get(m.userId) ?? 0;
      const r = byUser.get(m.userId);
      if (!r) continue;
      wins += r.wins;
      losses += r.losses;
      outlawWins += r.outlawWins;
      conquests += r.conquests;
    }
    return { nationId: n.id, nationName: n.name, memberCount: n.members.length, wins, losses, outlawWins, conquests, castles };
  });
  rows.sort((a, b) => b.wins - a.wins || b.conquests - a.conquests);
  return rows.slice(0, Math.max(1, Math.min(50, limit)));
}
