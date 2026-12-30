import { household, loadAllegiance, topLord } from "@/lib/allegiance";
import type { CastleBlock } from "@/lib/castle-blocks";
import { approvedNation } from "@/lib/nations";
import prisma from "@/lib/prismadb";
import { activeCastleMembers, loadCastle, parseCastleMeta, parseLatLon, SEASON_ID, type CastleMeta, type Tx } from "@/lib/territory";

interface PlacedCastle {
  key: string;
  meta: CastleMeta;
  name: string;
  location: string | null;
}

/** 이 사용자가 지나갈 수 있는 성인가: 내 성, 같은 국가·동맹국 사람의 성, 내가 신하로 있는 성. */
export const isFriendlyCastle = (
  key: string, owner: string | null, userId: string, friends: ReadonlySet<string>, homeCastleKey: string | null,
): boolean => owner !== null && (key === homeCastleKey || owner === userId || friends.has(owner));

/** 이 사용자가 지나갈 수 없는 성: 내 성, 같은 국가·동맹국 사람의 성, 내가 신하로 있는 성만 빼고 전부. */
export function castleBlocksFor(
  castles: readonly PlacedCastle[], userId: string, friends: ReadonlySet<string>, homeCastleKey: string | null,
): CastleBlock[] {
  return castles.flatMap(({ key, meta, name, location }) => {
    const at = parseLatLon(location);
    const friendly = isFriendlyCastle(key, meta.owner, userId, friends, homeCastleKey);
    // 항구와 역참은 배와 역마차가 서는 곳이라 누가 차지해도 지나갈 수 있다
    return !at || meta.status !== "active" || meta.kind === "harbor" || meta.kind === "station" || friendly ? [] : [{ lat: at.lat, lon: at.lon, name }];
  });
}

/** 같은 국가·동맹국 사람과 같은 주군 아래 있는 사람은 friend, 전쟁 중인 나라 사람은 war (그 외는 없음). 두 나라의 가장 최근 관계를 따른다 (canAttack과 같은 기준). */
export async function loadPlayerSides(userId: string, missionKey: string): Promise<Map<string, "friend" | "war">> {
  const nation = approvedNation(missionKey);
  const [memberships, bonds] = await Promise.all([
    prisma.territoryNationMember.findMany({ where: { userId, nation }, select: { nationId: true } }), loadAllegiance(prisma, missionKey),
  ]);
  const mine = memberships.map((row) => row.nationId);
  const sides = new Map<string, "friend" | "war">([...household(bonds, topLord(bonds, userId))].map((id) => [id, "friend"]));
  if (!mine.length) return sides;
  const relations = await prisma.territoryDiplomacy.findMany({
    where: {
      missionKey,
      status: "active",
      OR: [{ fromNationId: { in: mine } }, { toNationId: { in: mine } }],
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }],
    },
    orderBy: { createdAt: "asc" },
    select: { fromNationId: true, toNationId: true, type: true },
  });
  const latest = new Map<string, string>();
  for (const rel of relations) latest.set(mine.includes(rel.fromNationId) ? rel.toNationId : rel.fromNationId, rel.type);
  const sideOfNation = new Map<string, "friend" | "war">();
  for (const [id, type] of latest) if (type === "alliance" || type === "war") sideOfNation.set(id, type === "war" ? "war" : "friend");
  for (const id of mine) sideOfNation.set(id, "friend");
  const members = await prisma.territoryNationMember.findMany({
    where: { nationId: { in: [...sideOfNation.keys()] }, nation },
    select: { userId: true, nationId: true },
  });
  for (const row of members) {
    const side = sideOfNation.get(row.nationId);
    // 여러 나라에 속한 사람은 우리 편 관계가 앞선다.
    if (side && sides.get(row.userId) !== "friend") sides.set(row.userId, side);
  }
  return sides;
}

export const friendsOf = (sides: ReadonlyMap<string, "friend" | "war">): Set<string> =>
  new Set([...sides].filter(([, side]) => side === "friend").map(([id]) => id));

/** 이 나라 왕의 땅이 우리 편(내 나라·우리 국가·동맹국)이 아닌지. 선포한 나라가 없는 땅은 누구에게나 열려 있다. */
export const isForeignLeader = (leader: string | undefined, userId: string, sides: ReadonlyMap<string, "friend" | "war">): boolean =>
  leader !== undefined && leader !== userId && sides.get(leader) !== "friend";

/** 우리 국가도 동맹국도 아닌 나라가 선포한 동인지 (요새를 지을 수 없다). */
export async function isForeignLand(userId: string, missionKey: string, dong: string): Promise<boolean> {
  const [land, sides] = await Promise.all([
    prisma.territoryDeclaration.findFirst({
      where: { missionKey, seasonId: SEASON_ID, dong, status: "approved" },
      select: { nation: { select: { leaderUserId: true } } },
    }),
    loadPlayerSides(userId, missionKey),
  ]);
  return isForeignLeader(land?.nation?.leaderUserId, userId, sides);
}

/** 승인된 신하로 소속된 성 키. */
export async function memberCastleKey(userId: string, db: Tx | typeof prisma = prisma): Promise<string | null> {
  const rows = await db.missionTeam.findMany({ where: { userId }, select: { userId: true, teamId: true, Features: true } });
  return activeCastleMembers(rows)[0]?.teamId ?? null;
}

/** 신하로 섬기는 남의 성 키. 주인이 사라진 성과, 예전에 성을 세우며 소속으로 남은 자기 성은 뺀다. */
export async function liegeCastleKey(tx: Tx, userId: string, missionKey: string): Promise<string | null> {
  const key = await memberCastleKey(userId, tx);
  const castle = key ? await loadCastle(tx, key, missionKey) : null;
  return castle?.meta.owner && castle.meta.owner !== userId ? key : null;
}

export async function loadCastleBlocks(userId: string, missionKey: string): Promise<CastleBlock[]> {
  const where = { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" } };
  const [events, gps, sides, home] = await Promise.all([
    prisma.aRMissionEvent.findMany({ where, select: { EventKey: true, string_param1: true } }),
    prisma.aRMissionGPS.findMany({ where, select: { EventKey: true, location: true, locationname: true } }),
    loadPlayerSides(userId, missionKey),
    memberCastleKey(userId),
  ]);
  const placed = new Map(gps.map((g) => [g.EventKey ?? "", g]));
  const castles = events.flatMap((e): PlacedCastle[] => {
    const key = e.EventKey ?? "";
    const meta = parseCastleMeta(e.string_param1);
    const at = placed.get(key);
    return key && meta && at ? [{ key, meta, name: at.locationname?.trim() || "성", location: at.location }] : [];
  });
  return castleBlocksFor(castles, userId, friendsOf(sides), home);
}
