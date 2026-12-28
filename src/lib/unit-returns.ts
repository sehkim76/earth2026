// 영주성 귀환 행군을 마친 부대를 서버가 주둔시킨다 (서버 전용).
// 주인이 접속해 있지 않아도 되도록, 다른 플레이어가 지도를 볼 때나 공격할 때도 부른다.

import { changeCastleGarrison, GarrisonError } from "@/lib/castle-garrison";
import prisma from "@/lib/prismadb";
import { lendArrivals } from "@/lib/reinforcements";
import { withNamedLock } from "@/lib/territory";
import { loadUnits, loadWarships, lordGarrisonCastle, settleExpiredMoveTarget, withUnits, withWarships, type Unit } from "@/lib/units";

/** 귀환 행군이 끝났는데 아직 주둔하지 않은 부대가 있나 */
export const hasArrivedReturn = (unit: Unit, now: number): boolean =>
  unit.state === "field" && !!unit.moveTarget?.returnCastleKey && unit.moveTarget.endsAt <= now;

/** 한 플레이어의 귀환 도착 부대를 성에 주둔시킨다. 동맹국 성이면 원군으로 들어간다. 성을 잃었거나 정원이 찼으면 성 앞 야전에 선다. 주둔시킨 부대 수를 돌려준다. */
export async function settleReturnArrivals(ownerId: string, missionKey: string): Promise<number> {
  const allied: { unitId: string; castleKey: string }[] = [];
  const stationed = await withNamedLock(`unit:${ownerId}`, async (tx) => {
    const row = await tx.missionUser.findUnique({ where: { userId: ownerId }, select: { data: true } });
    const now = Date.now();
    const lordCastle = lordGarrisonCastle(row?.data);
    const arrivals: { unitId: string; castleKey: string }[] = [];
    let units = loadUnits(row?.data).map((unit) => {
      if (!hasArrivedReturn(unit, now) || !unit.moveTarget) return unit;
      const settled = settleExpiredMoveTarget(unit.moveTarget, unit.lat, unit.lon, now);
      if (!settled) return unit;
      if (!settled.moveTarget) arrivals.push({ unitId: unit.id, castleKey: unit.moveTarget.returnCastleKey! });
      return { ...unit, lat: settled.lat, lon: settled.lon, lastMoveAt: settled.lastMoveAt, moveTarget: settled.moveTarget };
    });
    if (!arrivals.length) return 0;
    let garrisoned = 0, warships = loadWarships(row?.data, now);
    for (const arrival of arrivals) {
      try {
        const change = await changeCastleGarrison(tx, { ...arrival, userId: ownerId, missionKey, mode: "in", units, warships, lordCastle });
        ({ units, warships } = change);
        garrisoned += 1;
      } catch (error) {
        if (!(error instanceof GarrisonError)) throw error;
        if (error.message === "not_owner") allied.push(arrival);
      }
    }
    await tx.missionUser.update({ where: { userId: ownerId }, data: { data: withWarships(withUnits(row?.data, units), warships) }, select: { userId: true } });
    return garrisoned;
  });
  return stationed + await lendArrivals(ownerId, missionKey, allied);
}

/** 여러 플레이어의 귀환 도착을 정리한다 (실패는 기록만, 한 번에 최대 limit명). */
export async function settleReturnArrivalsFor(ownerIds: string[], missionKey: string, limit = 8): Promise<void> {
  for (const ownerId of [...new Set(ownerIds)].slice(0, limit)) {
    try {
      await settleReturnArrivals(ownerId, missionKey);
    } catch (error) {
      console.error("[unit-returns] settle failed", ownerId, error);
    }
  }
}

/** 한 부대의 주인 쪽 귀환 도착만 확인해 정리한다 (공격 직전 등) */
export async function settleReturnArrivalOf(ownerId: string, missionKey: string, unitId: string): Promise<void> {
  const row = await prisma.missionUser.findUnique({ where: { userId: ownerId }, select: { data: true } });
  const unit = loadUnits(row?.data).find((u) => u.id === unitId);
  if (unit && hasArrivedReturn(unit, Date.now())) await settleReturnArrivalsFor([ownerId], missionKey, 1);
}
