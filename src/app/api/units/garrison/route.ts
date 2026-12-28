import { NextResponse } from "next/server";

import { changeCastleGarrison, GarrisonError, launchWarship } from "@/lib/castle-garrison";
import { findHomeCastle } from "@/lib/city-server";
import { checkLordPosition } from "@/lib/lord-position";
import prisma from "@/lib/prismadb";
import { lendUnit, recallUnit } from "@/lib/reinforcements";
import { findShoreRoad } from "@/lib/shore-landing";
import { isDefeatReturning, isWarshipId, lordGarrisonCastle, loadUnits, loadWarships, positionAtMoveTarget, withUnits, withWarships } from "@/lib/units";
import { HARBOR_BY_KEY } from "@/lib/harbors";
import {
  haversineM,
  JOIN_RADIUS_M,
  loadCastle,
  requireSessionUserId,
  resolveTerritoryContext,
  territoryDisabledResponse,
  withNamedLock,
  type Tx,
} from "@/lib/territory";

type GarrisonBody = {
  unitId?: unknown;
  servantId?: unknown;
  castleKey?: unknown;
  /** board: 바다에 세워 둔 이 군선에 탄다 */
  shipId?: unknown;
  mode?: unknown;
  lat?: unknown;
  lon?: unknown;
};

export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  let body: GarrisonBody;
  try {
    body = (await request.json()) as GarrisonBody;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }

  const requestedUnitId = typeof body.unitId === "string" ? body.unitId : body.servantId;
  const unitId = typeof requestedUnitId === "string" ? requestedUnitId.trim() : "";
  const castleKey = typeof body.castleKey === "string" ? body.castleKey.trim() : "";
  const mode = body.mode === "in" || body.mode === "out" || body.mode === "defend" || body.mode === "reserve" || body.mode === "board" || body.mode === "land" || body.mode === "launch" ? body.mode : null;
  const shipId = typeof body.shipId === "string" ? body.shipId : undefined;
  // 성 없이 내리면 바닷가 도로에 내린다
  if ((!unitId && mode !== "launch") || !mode || (!castleKey && mode !== "land" && !(mode === "board" && shipId))) {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }

  try {
    // 동맹국 성에는 원군으로 드나든다. 잠금 순서가 달라(동맹 → 부대 → 성) 내 성이 아닌 것을 안 뒤에 따로 잠근다.
    if ((mode === "in" || mode === "out") && unitId && unitId !== "lord" && !isWarshipId(unitId)) {
      const castle = await loadCastle(prisma, castleKey, ctx.missionKey);
      if (castle?.meta.owner && castle.meta.owner !== userId) {
        const spot = await (mode === "in" ? lendUnit : recallUnit)({ userId, missionKey: ctx.missionKey, castleKey, unitId });
        return NextResponse.json({ ok: true, unitId, castleKey, mode, reinforcement: true, ...spot });
      }
    }
    let shore: { lat: number; lon: number } | null = null;
    if (!castleKey && mode === "land") {
      // 도로 찾기는 오래 걸릴 수 있어 잠금 밖에서 한다. 거리는 잠금 안에서 다시 잰다.
      const row = await prisma.missionUser.findUnique({ where: { userId }, select: { data: true } });
      const sailor = loadUnits(row?.data).find((unit) => unit.id === unitId);
      if (sailor?.ship) {
        const at = sailor.moveTarget ? positionAtMoveTarget(sailor.moveTarget, Date.now()) : sailor;
        shore = await findShoreRoad(new URL(request.url).origin, userId, ctx.missionKey, at);
      }
    }
    // 영주는 지도에서 이동하므로 도착 좌표를 같은 요청으로 받되, 제시간에 갈 수 없는 곳이면 저장된 위치로 본다
    const claimed = unitId === "lord" && typeof body.lat === "number" && Number.isFinite(body.lat) && Math.abs(body.lat) <= 90 &&
      typeof body.lon === "number" && Number.isFinite(body.lon) && Math.abs(body.lon) <= 180
      ? { lat: body.lat, lon: body.lon } : null;
    const arrived = claimed && "at" in (await checkLordPosition(userId, ctx.missionKey, claimed)) ? claimed : null;
    const result = await withNamedLock(`unit:${userId}`, async (tx: Tx) => {
      const row = await tx.missionUser.findUniqueOrThrow({
        where: { userId }, select: { data: true, lat: true, lon: true },
      });
      const warships = loadWarships(row.data, Date.now());
      if (mode === "launch" || isWarshipId(unitId)) {
        // 빈 군선: 항구에서 내보내거나(launch) 만든 항구에 다시 댄다(in)
        const berth = HARBOR_BY_KEY.get(castleKey)?.berth;
        const ship = mode === "launch"
          ? await launchWarship(tx, { userId, missionKey: ctx.missionKey, castleKey, units: loadUnits(row.data), warships })
          : warships.find((item) => item.id === unitId);
        if (mode !== "launch") {
          if (mode !== "in" || !berth || (ship && ship.ship !== castleKey)) throw new GarrisonError("unit_unavailable");
          const pos = ship?.moveTarget ? positionAtMoveTarget(ship.moveTarget, Date.now()) : ship;
          if (pos && haversineM(pos.lat, pos.lon, berth.lat, berth.lon) > JOIN_RADIUS_M) throw new GarrisonError("out_of_range");
        }
        const next = mode === "launch" ? [...warships, ship!] : warships.filter((item) => item !== ship);
        await tx.missionUser.update({ where: { userId }, data: { data: withWarships(row.data, next) } });
        return { shipId: ship?.id, ...berth!, lordGarrisonCastle: lordGarrisonCastle(row.data) };
      }
      const lordPosition = arrived
        ?? (row.lat !== null && row.lon !== null ? { lat: Number(row.lat), lon: Number(row.lon) } : null);
      // 져서 돌아가는 지휘관은 영주성에만, 군선은 돌아가던 항구에만 들어갈 수 있다
      const returnKey = loadUnits(row.data).find((unit) => unit.id === unitId)?.moveTarget?.returnCastleKey;
      if (isDefeatReturning(row.data, unitId, Date.now()) && (mode !== "in" || (returnKey !== castleKey && (await findHomeCastle(tx, userId, ctx.missionKey))?.castleKey !== castleKey))) {
        throw new GarrisonError("defeat_return");
      }
      const change = await changeCastleGarrison(tx, {
        userId, missionKey: ctx.missionKey, castleKey, unitId, mode, shore, shipId, warships,
        units: loadUnits(row.data), lordCastle: lordGarrisonCastle(row.data), lordPosition,
      });
      const { units, lordCastle, warships: nextWarships, ...status } = change;
      if (mode !== "defend" && mode !== "reserve") await tx.missionUser.update({
        where: { userId },
        data: {
          data: { ...withWarships(withUnits(row.data, units), nextWarships), lordGarrisonCastle: lordCastle, ...(unitId === "lord" ? { lordReturnUntil: null, lordVoyage: null } : {}) },
          ...(unitId === "lord" ? { lat: status.lat, lon: status.lon, location: `${status.lat},${status.lon}`, location_updated_at: new Date() } : {}),
        },
      });
      return { ...status, lordGarrisonCastle: lordCastle };
    });
    return NextResponse.json({ ok: true, unitId, servantId: unitId, castleKey, mode, ...result });
  } catch (error) {
    if (error instanceof GarrisonError) {
      const code = error.message;
      const status = code.endsWith("_not_found") ? 404 : code === "not_owner" ? 403 : 409;
      return NextResponse.json({ ok: false, code }, { status });
    }
    console.error("[units/garrison] failed", error);
    return NextResponse.json({ ok: false, code: "garrison_failed" }, { status: 500 });
  }
}
