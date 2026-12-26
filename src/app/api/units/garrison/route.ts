import { NextResponse } from "next/server";

import { changeCastleGarrison, GarrisonError } from "@/lib/castle-garrison";
import { findHomeCastle } from "@/lib/city-server";
import { isDefeatReturning, lordGarrisonCastle, loadUnits, withUnits } from "@/lib/units";
import {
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
  const mode = body.mode === "in" || body.mode === "out" || body.mode === "defend" || body.mode === "reserve" || body.mode === "board" || body.mode === "land" ? body.mode : null;
  if (!unitId || !castleKey || !mode) {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }

  try {
    const result = await withNamedLock(`unit:${userId}`, async (tx: Tx) => {
      const row = await tx.missionUser.findUniqueOrThrow({
        where: { userId }, select: { data: true, lat: true, lon: true },
      });
      // 영주는 지도에서 이동하므로 도착 좌표를 위치 갱신과 같은 요청으로 확정한다.
      const lordPosition = typeof body.lat === "number" && Number.isFinite(body.lat) && Math.abs(body.lat) <= 90 &&
        typeof body.lon === "number" && Number.isFinite(body.lon) && Math.abs(body.lon) <= 180
        ? { lat: body.lat, lon: body.lon }
        : row.lat !== null && row.lon !== null ? { lat: Number(row.lat), lon: Number(row.lon) } : null;
      // 져서 돌아가는 지휘관은 영주성에만, 군선은 돌아가던 항구에만 들어갈 수 있다
      const returnKey = loadUnits(row.data).find((unit) => unit.id === unitId)?.moveTarget?.returnCastleKey;
      if (isDefeatReturning(row.data, unitId, Date.now()) && (mode !== "in" || (returnKey !== castleKey && (await findHomeCastle(tx, userId, ctx.missionKey))?.castleKey !== castleKey))) {
        throw new GarrisonError("defeat_return");
      }
      const change = await changeCastleGarrison(tx, {
        userId, missionKey: ctx.missionKey, castleKey, unitId, mode,
        units: loadUnits(row.data), lordCastle: lordGarrisonCastle(row.data), lordPosition,
      });
      const { units, lordCastle, ...status } = change;
      if (mode !== "defend" && mode !== "reserve") await tx.missionUser.update({
        where: { userId },
        data: {
          data: { ...withUnits(row.data, units), lordGarrisonCastle: lordCastle, ...(unitId === "lord" ? { lordReturnUntil: null } : {}) },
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
