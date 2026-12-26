// 전투에서 진 상대(수비) 부대를 서버가 직접 영주성으로 귀환시킨다 (서버 전용).
// 상대가 접속해 있지 않아도 돌아가야 해서, 지도 대신 서버 길찾기로 행군 주문서를 쓴다.
// 도착하면 그 플레이어의 부대 목록 갱신(/api/units)이 returnCastleKey로 성에 주둔시킨다.

import type { CastleBlock } from "@/lib/castle-blocks";
import { loadCastleBlocks } from "@/lib/castle-blocks-server";
import { distanceM } from "@/lib/city";
import { findHomeCastle } from "@/lib/city-server";
import { unitTravelMs } from "@/lib/map-movement";
import prisma from "@/lib/prismadb";
import { HARBOR_BY_KEY } from "@/lib/harbors";
import { findSeaPath } from "@/lib/sea-route";
import { voyageTimeFactor } from "@/lib/sea-weather";
import { loadSeaWeather } from "@/lib/sea-weather-server";
import { findServerRoute } from "@/lib/server-graph";
import { ownedHarbors, withNamedLock } from "@/lib/territory";
import { settleReturnArrivals } from "@/lib/unit-returns";
import { loadUnits, lordGarrisonCastle, movePathLengthM, positionAtMoveTarget, readPendingReturns, withPendingReturns, withUnits, type Unit, type UnitMoveTarget } from "@/lib/units";

type LatLon = { lat: number; lon: number };

const herePos = (unit: Unit, now: number): LatLon =>
  unit.moveTarget && unit.moveTarget.endsAt > now ? positionAtMoveTarget(unit.moveTarget, now) : { lat: unit.lat, lon: unit.lon };

/** 길찾기 (실패하면 직선). 다른 나라 성은 돌아가되, 포위됐으면 그냥 지나 돌아온다. 경로는 5000점 이하로 솎는다. */
async function routeHome(from: LatLon, to: LatLon, castles: readonly CastleBlock[]): Promise<Array<LatLon> | null> {
  try {
    let found = await findServerRoute(from.lat, from.lon, to.lat, to.lon, castles);
    if (!found.ok && castles.length) found = await findServerRoute(from.lat, from.lon, to.lat, to.lon);
    if (!found.ok || found.path.length < 2) return null;
    const step = Math.ceil(found.path.length / 5000);
    const path = step > 1 ? found.path.filter((_, i) => i % step === 0 || i === found.path.length - 1) : found.path;
    return path.map((p) => ({ lat: p.lat, lon: p.lon }));
  } catch (error) {
    console.error("[retreat] route failed", error);
    return null;
  }
}

/**
 * 진 수비 부대(부하 지휘관)를 영주성으로 귀환 행군시킨다. 영주는 서버가 행군을 들고 있지 않아 영주성 앞으로 옮기고, 지도에 귀환 표시를 남긴다.
 * 정산 트랜잭션이 끝난 뒤 부른다 (길찾기가 오래 걸릴 수 있어 잠금 밖에서 경로를 구한다).
 */
export async function marchDefeatedHome(ownerId: string, missionKey: string, commanderIds: string[]): Promise<void> {
  if (!commanderIds.length) return;
  const home = await findHomeCastle(prisma, ownerId, missionKey);
  if (!home) {
    // 돌아갈 영주성이 없으면 귀환 표시를 지워 다시 명령할 수 있게 한다
    await withNamedLock(`unit:${ownerId}`, async (tx) => {
      const lost = await tx.missionUser.findUnique({ where: { userId: ownerId }, select: { data: true } });
      const pending = readPendingReturns(lost?.data);
      if (!pending.some((id) => commanderIds.includes(id))) return;
      await tx.missionUser.update({
        where: { userId: ownerId },
        data: { data: withPendingReturns(lost?.data, pending.filter((id) => !commanderIds.includes(id))) },
        select: { userId: true },
      });
    });
    return;
  }
  const now = Date.now();
  const row = await prisma.missionUser.findUnique({ where: { userId: ownerId }, select: { data: true } });
  const castles = await loadCastleBlocks(ownerId, missionKey);
  const routes = new Map<string, { from: LatLon; path: Array<LatLon> | null; harborKey?: string }>();
  const berths = (await ownedHarbors(prisma, ownerId, missionKey)).flatMap(({ key }) => {
    const berth = HARBOR_BY_KEY.get(key)?.berth;
    return berth ? [{ key, ...berth }] : [];
  });
  for (const unit of loadUnits(row?.data)) {
    if (!commanderIds.includes(unit.id) || unit.state !== "field") continue;
    const from = herePos(unit, now);
    if (unit.ship) {
      // 배를 탄 부대는 가까운 내 항구로 돌아간다. 갈 항구가 없으면 배를 버리고 영주성으로 간다.
      const near = [...berths].sort((a, b) => distanceM(from, a) - distanceM(from, b))[0];
      const path = near ? await findSeaPath(from, near) : null;
      if (near && path) {
        routes.set(unit.id, { from, path, harborKey: near.key });
        continue;
      }
    }
    routes.set(unit.id, { from, path: await routeHome(from, home, castles) });
  }
  const seaWeather = [...routes.values()].some((plan) => plan.harborKey) ? await loadSeaWeather() : null;
  await withNamedLock(`unit:${ownerId}`, async (tx) => {
    const fresh = await tx.missionUser.findUnique({ where: { userId: ownerId }, select: { data: true } });
    const at = Date.now();
    let changed = false;
    const units = loadUnits(fresh?.data).map((unit) => {
      const plan = routes.get(unit.id);
      if (!plan || unit.state !== "field") return unit;
      const goal = plan.harborKey ? plan.path![plan.path!.length - 1]! : home;
      const target: UnitMoveTarget = {
        returnCastleKey: plan.harborKey ?? home.castleKey,
        defeated: true,
        fromLat: plan.from.lat,
        fromLon: plan.from.lon,
        lat: goal.lat,
        lon: goal.lon,
        startedAt: at,
        endsAt: at,
        via: null,
        path: plan.path,
      };
      // 성 바로 앞(30m 안)이면 행군 없이 바로 주둔한다
      const length = movePathLengthM(target);
      target.endsAt = length < 30 ? at : at + unitTravelMs(length, true, !!plan.harborKey) * (plan.harborKey ? voyageTimeFactor(seaWeather, [plan.from, ...plan.path!]) : 1);
      changed = true;
      return { ...unit, ship: plan.harborKey ? unit.ship : null, lat: plan.from.lat, lon: plan.from.lon, lastMoveAt: at, moveTarget: target };
    });
    // 접속 중인 영주는 지도가 위치를 정하므로, 지도가 성까지 귀환시키도록 표시도 남긴다
    const lordLost = commanderIds.includes("lord") && !lordGarrisonCastle(fresh?.data);
    // 행군을 건 부하의 귀환 표시는 지운다 (이제 행군 주문서가 귀환 중임을 알려 준다)
    const before = readPendingReturns(fresh?.data);
    const pending = before.filter((id) => id === "lord" || !commanderIds.includes(id));
    if (lordLost) pending.push("lord");
    if (changed || lordLost || pending.length !== before.length) {
      const data = withPendingReturns(withUnits(fresh?.data, units), pending);
      await tx.missionUser.update({ where: { userId: ownerId }, data: { data }, select: { userId: true } });
    }
    if (lordLost) {
      // 접속하지 않은 영주도 다른 플레이어에게는 바로 영주성 앞에 보인다
      await tx.missionUser.update({
        where: { userId: ownerId },
        data: { lat: home.lat, lon: home.lon, location_updated_at: new Date(at) },
        select: { userId: true },
      });
    }
  });
  // 이미 도착한 부대는 지금 주둔시킨다. 행군 중인 부대는 도착 뒤 누가 지도를 보거나 공격할 때 서버가 주둔시킨다.
  await settleReturnArrivals(ownerId, missionKey);
}
