import { CASTLE_BLOCK_M } from "@/lib/castle-blocks";
import { loadCastleBlocks } from "@/lib/castle-blocks-server";
import { BOARD_REACH_M } from "@/lib/harbors";
import { isOpenSea } from "@/lib/sea-route";
import { roadsNear, setGraphBaseUrl } from "@/lib/server-graph";
import { haversineM } from "@/lib/territory";

type Point = { lat: number; lon: number };

/** 바다 위 배에서 내릴 수 있는 가장 가까운 바닷가 도로. 바다 위 다리와 다른 나라 성이 막은 자리는 뺀다. 없으면 null. */
export async function findShoreRoad(origin: string, userId: string, missionKey: string, at: Point): Promise<Point | null> {
  setGraphBaseUrl(origin);
  // 저장할 때 다른 식으로 다시 재므로 1% 여유를 둔다
  const [roads, castles] = await Promise.all([roadsNear(at, BOARD_REACH_M * 0.99), loadCastleBlocks(userId, missionKey)]);
  for (const road of roads) {
    if (!castles.some((castle) => haversineM(castle.lat, castle.lon, road.lat, road.lon) < CASTLE_BLOCK_M) && !(await isOpenSea(road))) return road;
  }
  return null;
}
