import { findHomeCastle } from "@/lib/city-server";
import { unitTravelMs } from "@/lib/map-movement";
import prisma from "@/lib/prismadb";
import { classAtLeast, getUserClass, haversineM } from "@/lib/territory";
import { isDefeatReturning, positionAtMoveTarget, readLordVoyage, type UnitMoveTarget } from "@/lib/units";

type LatLon = { lat: number; lon: number };

/** 걸리는 시간보다 이만큼 먼저 도착해도 받는다 (길 맞추기와 시계 차이). 앞당긴 시간은 기준 시각에 남아 쌓이지 않는다. */
const LEAD_MS = 120_000;
/** 배·역마차에 탄 영주가 시간표 위치에서 벗어나도 되는 거리 */
const VOYAGE_SLACK_M = 1000;

/** 성을 한 번이라도 가지면 기사 이상이 되고, 성을 모두 잃어도 그 아래로는 내려가지 않는다. */
const hadCastle = async (userId: string): Promise<boolean> => classAtLeast(await getUserClass(prisma, userId), "knight");

/** 새 기기에서 지도를 열 곳. 시작 동네를 고르는 중인 새 영주면 null. */
export interface SavedLord { at: LatLon; home: LatLon & { name: string } }

export async function savedLord(userId: string, missionKey: string, row: { lat: unknown; lon: unknown }): Promise<SavedLord | null> {
  const castle = await findHomeCastle(prisma, userId, missionKey);
  const at = row.lat === null || row.lon === null ? castle : { lat: Number(row.lat), lon: Number(row.lon) };
  if (!at || (!castle && !(await hadCastle(userId)))) return null;
  return { at: { lat: at.lat, lon: at.lon }, home: castle ? { name: castle.name, lat: castle.lat, lon: castle.lon } : { name: "영주가 있던 곳", lat: at.lat, lon: at.lon } };
}

/**
 * 영주 이동은 화면이 들고 있어, 저장된 위치에서 제시간에 갈 수 있는 곳인지 서버가 따로 본다.
 * 갈 수 있으면 새 위치의 기준 시각(at), 없으면 영주가 실제로 있어야 할 이동(order)을 돌려준다.
 */
export async function checkLordPosition(userId: string, missionKey: string, to: LatLon): Promise<{ at: Date } | { order: UnitMoveTarget }> {
  const now = Date.now();
  // 5초마다 부르므로 큰 data는 걸어서 갈 수 없을 때만 읽는다
  const row = await prisma.missionUser.findUnique({ where: { userId }, select: { lat: true, lon: true, location_updated_at: true } });
  if (!row || row.lat === null || row.lon === null || !row.location_updated_at) return { at: new Date(now) };
  const saved = { lat: Number(row.lat), lon: Number(row.lon) };
  const since = row.location_updated_at.getTime();
  const distance = haversineM(saved.lat, saved.lon, to.lat, to.lon);
  const reach = (defeated: boolean): { at: Date } | null => {
    const at = Math.max(now, since + unitTravelMs(distance, defeated));
    // DB는 초까지만 담는다. 늘 올리거나 내리면 한쪽으로 쌓여서 확률로 반올림한다.
    return at <= now + LEAD_MS ? { at: new Date(Math.floor(at / 1000 + Math.random()) * 1000) } : null;
  };
  const walked = reach(false);
  if (walked) return walked;

  const user = await prisma.missionUser.findUnique({ where: { userId }, select: { data: true } });
  const returned = isDefeatReturning(user?.data, "lord", since) ? reach(true) : null;
  if (returned) return returned;
  // 운임을 낸 이동은 도착을 알릴 때까지 시간표대로 간다
  const paid = readLordVoyage(user?.data);
  const voyage = paid && since < paid.endsAt ? paid : null;
  if (voyage) {
    const due = positionAtMoveTarget(voyage, now);
    if (haversineM(due.lat, due.lon, to.lat, to.lon) <= VOYAGE_SLACK_M) return { at: new Date(now) };
  }
  // shortcut: 첫 성을 짓기 전에는 시작 동네를 바꿀 수 있어 어디든 받는다, 시작 동네를 서버에 저장하면 막는다.
  if (!(await findHomeCastle(prisma, userId, missionKey)) && !(await hadCastle(userId))) return { at: new Date(now) };
  return { order: voyage ?? { fromLat: saved.lat, fromLon: saved.lon, ...saved, startedAt: now, endsAt: now, via: null, path: null } };
}
