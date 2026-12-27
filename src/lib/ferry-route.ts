import { castleAtDestination, stopAtCastle, type CastleBlock } from "@/lib/castle-blocks";
import { loadFerryNetwork, planFerry, type FerryVoyage } from "@/lib/ferries";
import { findServerRoute } from "@/lib/server-graph";
import type { FerryRide } from "@/lib/units";

type Point = { lat: number; lon: number };

/** 이 시간 안에 실패했을 때만 다른 항구·역으로 다시 찾는다 (길찾기 전체가 20초를 넘지 않게). */
const RETRY_WITHIN_MS = 5000;

/** 배나 역마차를 타고 가는 길 (서버 전용). 걷는 편이 빠르거나 갈 수 없으면 null. */
export async function findFerryVoyage(origin: string, from: Point, to: Point, castles: readonly CastleBlock[], riders: readonly FerryRide[]): Promise<FerryVoyage | null> {
  const net = await loadFerryNetwork(origin);
  const startedAt = Date.now();
  const banned = new Set<number>();
  do {
    const rides = planFerry(net, from, to, Date.now(), banned, riders);
    if (!rides) return null;
    const walks = await Promise.all([...rides, null].map(async (next, i): Promise<Point[] | null> => {
      const landed = i > 0 ? net.ports[rides[i - 1][1]] : null;
      const boarding = next ? net.ports[next[0]] : null;
      const a = landed ? landed.road ?? landed : from;
      const b = boarding ? boarding.road ?? boarding : to;
      const near = Math.hypot((a.lat - b.lat) * 110_540, (a.lon - b.lon) * 90_000) < 30;
      const found = near ? null : await findServerRoute(a.lat, a.lon, b.lat, b.lon, castles);
      if (found && !found.ok) return null;
      const walk = [...(landed ? [landed, ...landed.via.toReversed()] : []), a, ...(found ? found.path : []), b, ...(boarding ? [...boarding.via, boarding] : [])]
        .map(({ lat, lon }) => ({ lat, lon }));
      const gate = next ? null : castleAtDestination(castles, a, to);
      return gate ? stopAtCastle(walk, gate) : walk;
    }));
    const failed = walks.findIndex((walk) => !walk);
    if (failed < 0) return { walks: walks as Point[][], rides };
    banned.add(failed === 0 ? rides[0][0] : rides[failed - 1][1]);
  } while (Date.now() - startedAt < RETRY_WITHIN_MS);
  return null;
}
