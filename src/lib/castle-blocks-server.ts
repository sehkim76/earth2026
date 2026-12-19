import type { CastleBlock } from "@/lib/castle-blocks";
import { approvedNation } from "@/lib/nations";
import prisma from "@/lib/prismadb";
import { activeCastleMembers, currentSeasonId, isCastleInSeason, parseCastleMeta, parseLatLon, type CastleMeta } from "@/lib/territory";

interface PlacedCastle {
  key: string;
  meta: CastleMeta;
  name: string;
  location: string | null;
}

/** 이 사용자가 지나갈 수 없는 성: 내 성, 같은 국가 사람의 성, 내가 신하로 있는 성만 빼고 전부. */
export function castleBlocksFor(
  castles: readonly PlacedCastle[], userId: string, compatriots: ReadonlySet<string>, homeCastleKey: string | null,
): CastleBlock[] {
  return castles.flatMap(({ key, meta, name, location }) => {
    const at = parseLatLon(location);
    const friendly = key === homeCastleKey || (meta.owner !== null && (meta.owner === userId || compatriots.has(meta.owner)));
    return !at || meta.status !== "active" || friendly ? [] : [{ lat: at.lat, lon: at.lon, name }];
  });
}

/** 승인된 신하로 소속된 성 키. */
export async function memberCastleKey(userId: string): Promise<string | null> {
  const rows = await prisma.missionTeam.findMany({ where: { userId }, select: { userId: true, teamId: true, Features: true } });
  return activeCastleMembers(rows)[0]?.teamId ?? null;
}

export async function loadCastleBlocks(userId: string, missionKey: string): Promise<CastleBlock[]> {
  const seasonId = currentSeasonId();
  const where = { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" } };
  const nation = approvedNation(missionKey, seasonId);
  const [events, gps, compatriots, home] = await Promise.all([
    prisma.aRMissionEvent.findMany({ where, select: { EventKey: true, string_param1: true } }),
    prisma.aRMissionGPS.findMany({ where, select: { EventKey: true, location: true, locationname: true } }),
    prisma.territoryNationMember.findMany({
      where: { nation: { ...nation, members: { some: { userId } } } },
      select: { userId: true },
    }),
    memberCastleKey(userId),
  ]);
  const placed = new Map(gps.map((g) => [g.EventKey ?? "", g]));
  const castles = events.flatMap((e): PlacedCastle[] => {
    const key = e.EventKey ?? "";
    const meta = parseCastleMeta(e.string_param1);
    const at = placed.get(key);
    return key && meta && at && isCastleInSeason(meta, seasonId)
      ? [{ key, meta, name: at.locationname?.trim() || "성", location: at.location }] : [];
  });
  return castleBlocksFor(castles, userId, new Set(compatriots.map((m) => m.userId)), home);
}
