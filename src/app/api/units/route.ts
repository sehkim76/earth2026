import { NextResponse } from "next/server";

import { changeCastleGarrison, GarrisonError } from "@/lib/castle-garrison";
import prisma from "@/lib/prismadb";
import { lendArrivals } from "@/lib/reinforcements";
import { storedUnitArray } from "@/lib/unit-query";
import {
  UNIT_CAP_BY_CLASS,
  loadUnits,
  loadShipLosses,
  loadWarships,
  lordGarrisonCastle,
  positionAtMoveTarget,
  readLordReturnUntil,
  readPendingReturns,
  settleExpiredMoveTarget,
  withUnits,
  withWarships,
} from "@/lib/units";
import type { ShipLoss, Unit } from "@/lib/units";
import {
  getUserClass,
  requireSessionUserId,
  ownedHarbors,
  resolveTerritoryContext,
  territoryDisabledResponse,
  withNamedLock,
} from "@/lib/territory";
import { parseTownCity, settleCity, SHIP_KINDS, type ShipKind } from "@/lib/city";
import { runHarbor } from "@/lib/city-server";
import { finishUnitTraining } from "@/lib/finish-unit-training";

/** 부대 목록 조회 (클라 동기화용). 쓰기 경로는 act/dispatch/garrison만 사용한다. */
export async function GET(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  // 락 없이 먼저 읽고, 확정(훈련 완료·만료 주문서)할 부대가 있을 때만 락을 잡는다.
  // 확정 대상이 없으면 락 안 경로도 쓰기 없이 같은 목록을 돌려주므로 응답이 동일하다.
  const loadSettledUnits = async (): Promise<{ units: Unit[]; warships: Unit[]; lordCastle: string | null; pendingReturns: string[]; lordReturnUntil: number | null; shipLosses: ShipLoss[] }> => {
    const [snapshot] = await prisma.$queryRaw<{ units: unknown; warships: unknown; lordGarrisonCastle: string | null; pendingReturns: unknown; lordReturnUntil: unknown; shipLosses: unknown }[]>`
      SELECT ${storedUnitArray} AS units, data->'warships' AS warships, data->>'lordGarrisonCastle' AS "lordGarrisonCastle", data->'pendingReturns' AS "pendingReturns", data->'lordReturnUntil' AS "lordReturnUntil", data->'shipLosses' AS "shipLosses" FROM "MissionUser" WHERE "userId" = ${userId}
    `;
    const pendingReturns = readPendingReturns(snapshot);
    const snapUnits = loadUnits(snapshot);
    const snapNow = Date.now();
    const needsSettle = snapUnits.some(
      (unit) =>
        (unit.state === "training" &&
          typeof unit.trainingCompleteAt === "number" &&
          unit.trainingCompleteAt <= snapNow) ||
        (!!unit.moveTarget && unit.moveTarget.endsAt <= snapNow),
    );
    if (!needsSettle) {
      return { units: snapUnits, warships: loadWarships(snapshot, snapNow), lordCastle: lordGarrisonCastle(snapshot), pendingReturns, lordReturnUntil: readLordReturnUntil(snapshot), shipLosses: loadShipLosses(snapshot) };
    }
    const allied: { unitId: string; castleKey: string }[] = [];
    const settledUnits = await withNamedLock(`unit:${userId}`, async (tx) => {
      const row = await tx.missionUser.findUnique({
        where: { userId },
        select: { data: true },
      });
      const units = loadUnits(row?.data);
      const now = Date.now();
      let changed = false;
      const lordCastle = lordGarrisonCastle(row?.data);
      let updatedUnits: Unit[] = [], warships = loadWarships(row?.data, now);
      const returns: { unitId: string; castleKey: string }[] = [];
      const trained: string[] = [];
      for (const unit of units) {
        if (
          unit.state === "training" &&
          typeof unit.trainingCompleteAt === "number" &&
          unit.trainingCompleteAt <= now
        ) {
          changed = true;
          trained.push(unit.id);
          updatedUnits.push(unit);
          continue;
        }
        // 목적지 반경 제한은 폐지했다.
        // 서버 권위: 만료 주문서는 경로 기준으로 확정한다 (path 주문서는 정확히 도착).
        if (unit.moveTarget && unit.moveTarget.endsAt <= now) {
          const settled = settleExpiredMoveTarget(unit.moveTarget, unit.lat, unit.lon, now);
          if (settled) {
            changed = true;
            if (unit.moveTarget.returnCastleKey && !settled.moveTarget) returns.push({ unitId: unit.id, castleKey: unit.moveTarget.returnCastleKey });
            updatedUnits.push({
              ...unit,
              lat: settled.lat,
              lon: settled.lon,
              lastMoveAt: settled.lastMoveAt,
              moveTarget: settled.moveTarget,
            });
            continue;
          }
          updatedUnits.push(unit);
          continue;
        }
        updatedUnits.push(unit);
      }
      // 육성이 끝난 부하는 육성한 성에 바로 주둔한다.
      for (const unitId of trained) {
        updatedUnits = await finishUnitTraining(tx, updatedUnits, unitId, {
          userId, missionKey: ctx.missionKey, origin: new URL(request.url).origin, lordCastle,
        });
      }
      for (const arrival of returns) {
        try {
          const change = await changeCastleGarrison(tx, {
            ...arrival, userId, missionKey: ctx.missionKey, mode: "in", units: updatedUnits, warships, lordCastle,
          });
          ({ units: updatedUnits, warships } = change);
        } catch (error) {
          // 성을 잃었거나 정원이 찼으면 성 앞 야전에 도착한다.
          if (!(error instanceof GarrisonError)) throw error;
          if (error.message === "not_owner") allied.push(arrival);
        }
      }
      if (changed) {
        await tx.missionUser.update({
          where: { userId },
          data: { data: withWarships(withUnits(row?.data, updatedUnits), warships) },
          select: { userId: true },
        });
      }
      return { units: updatedUnits, warships, lordCastle, pendingReturns: readPendingReturns(row?.data), lordReturnUntil: readLordReturnUntil(row?.data), shipLosses: loadShipLosses(row?.data) };
    });
    // 동맹국 성에 도착한 부대는 원군으로 들어간다
    return await lendArrivals(userId, ctx.missionKey, allied) ? loadSettledUnits() : settledUnits;
  };

  const [klass, { units, warships, lordCastle, pendingReturns, lordReturnUntil, shipLosses }] = await Promise.all([getUserClass(prisma, userId), loadSettledUnits()]);
  const now = Date.now();
  let harbors = await ownedHarbors(prisma, userId, ctx.missionKey);
  // 돌아온 배가 있는 항구만 정산해 짐을 내리고 다시 내보낸다
  const due = harbors.filter(({ city }) => parseTownCity(city, now, "harbor").voyages?.some((v) => Math.max(v.returnAt, v.waitUntil ?? 0) <= now));
  if (due.length) {
    for (const { key } of due) {
      await runHarbor(userId, ctx.missionKey, key, null).catch((error: unknown) => console.error("[units] harbor settle failed", key, error));
    }
    harbors = await ownedHarbors(prisma, userId, ctx.missionKey);
  }
  const fleets = harbors.map(({ key, city }) => {
    const { ships, voyages } = settleCity(parseTownCity(city, now, "harbor"), now).state;
    const away = (kind: ShipKind): number =>
      kind === "war" ? [...units, ...warships].filter((unit) => unit.ship === key).length : (voyages ?? []).filter((v) => v.ship === kind && !v.waitUntil).length;
    // 항구에 대 놓은 배 (바다에 나간 배는 뺀다)
    const docked = SHIP_KINDS.map((kind) => [kind, Math.max(0, (ships?.[kind] ?? 0) - away(kind))] as const);
    return { castleKey: key, voyages: voyages ?? [], docked: Object.fromEntries(docked) };
  });

  // 빈 군선도 부대처럼 고르고 움직이므로 같은 목록에 싣는다 (id로 가른다: isWarshipId)
  const unitList = [...units, ...warships].map((s) => {
    // 이동 중이면 서버 권위 보간 위치를 반환한다 (클라 재계산 불필요).
    const live =
      s.moveTarget && s.moveTarget.endsAt > Date.now()
        ? positionAtMoveTarget(s.moveTarget, Date.now())
        : null;
    return {
      id: s.id,
      name: s.name,
      lat: live ? live.lat : s.lat,
      lon: live ? live.lon : s.lon,
      state: s.state,
      castleKey: s.castleKey,
      reviveAt: s.reviveAt,
      trainingCompleteAt: s.trainingCompleteAt ?? null,
      // 전투 패배 부상 해제 시각 (지도 부상 표시·지휘관 선택용)
      injuredUntil: s.injuredUntil ?? null,
      ship: s.ship,
      moveTarget: s.moveTarget,
    };
  });

  return NextResponse.json({
    ok: true,
    lordGarrisonCastle: lordCastle,
    // 전투에서 져서 성으로 귀환시킬 지휘관 (지도가 /api/units/returns로 귀환을 확정한다)
    pendingReturns,
    // 진 영주가 성에 도착할 때까지 남은 시간(ms)
    lordReturnMs: lordCastle ? 0 : Math.max(0, (lordReturnUntil ?? 0) - Date.now()),
    cap: UNIT_CAP_BY_CLASS[klass],
    // 군선을 잃거나 보낸 원군이 싸운 소식
    shipLosses,
    // 내 항구의 배와 바다에 나간 배
    fleets,
    units: unitList,
  });
}
