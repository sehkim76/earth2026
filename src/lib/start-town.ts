import { haversineM } from "@/lib/geo";
import prisma from "@/lib/prismadb";
import { isCastleEventKey, parseCastleMeta, parseLatLon } from "@/lib/territory";

/** 추천 시작 지역의 한가운데 (부산 해운대구 좌2동) */
const HOME_AREA = { lat: 35.1693, lon: 129.1745 };
const AREA_M = 30_000;
const NEIGHBOUR_M = 3000;

export interface StartTown { lat: number; lon: number; neighbours: number; host: string | null }

/** 초대한 사람의 성. 짓고 있거나 무너진 성은 치지 않는다. */
export async function findInviteCastle(missionKey: string, castleKey: string): Promise<{ lat: number; lon: number; name: string } | null> {
  if (!isCastleEventKey(castleKey)) return null;
  const where = { ARMissionKey: missionKey, EventKey: castleKey };
  const [event, gps] = await Promise.all([
    prisma.aRMissionEvent.findFirst({ where, select: { string_param1: true } }),
    prisma.aRMissionGPS.findFirst({ where, select: { location: true, locationname: true } }),
  ]);
  const meta = parseCastleMeta(event?.string_param1);
  const at = parseLatLon(gps?.location);
  return at && meta?.owner && meta.kind === "lord" && meta.status === "active" ? { ...at, name: gps?.locationname?.trim() || "영주성" } : null;
}

/** 새 영주에게 권할 자리: 초대받았으면 그 성 곁, 아니면 부산에서 영주가 가장 많이 모인 곳 */
export async function recommendStart(missionKey: string, inviteKey: string): Promise<StartTown> {
  const [events, places, host] = await Promise.all([
    prisma.aRMissionEvent.findMany({ where: { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" } }, select: { EventKey: true, string_param1: true } }),
    prisma.aRMissionGPS.findMany({ where: { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" } }, select: { EventKey: true, location: true } }),
    findInviteCastle(missionKey, inviteKey),
  ]);
  const at = new Map(places.map((p) => [p.EventKey, parseLatLon(p.location)]));
  const homes = events.flatMap((e) => {
    const meta = parseCastleMeta(e.string_param1);
    const place = at.get(e.EventKey);
    return place && meta?.owner && meta.kind === "lord" && meta.status === "active" ? [place] : [];
  });
  const around = (p: { lat: number; lon: number }): number => homes.filter((h) => haversineM(p.lat, p.lon, h.lat, h.lon) <= NEIGHBOUR_M).length;
  if (host) return { lat: host.lat, lon: host.lon, neighbours: around(host), host: host.name };
  const best = homes.filter((h) => haversineM(HOME_AREA.lat, HOME_AREA.lon, h.lat, h.lon) <= AREA_M)
    .map((h) => ({ ...h, neighbours: around(h) })).sort((a, b) => b.neighbours - a.neighbours)[0];
  return { ...(best ?? { ...HOME_AREA, neighbours: 0 }), host: null };
}
