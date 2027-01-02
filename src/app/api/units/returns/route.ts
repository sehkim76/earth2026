import { NextResponse } from "next/server";

import { findHomeCastle } from "@/lib/city-server";
import { marchDefeatedHome } from "@/lib/mass-battle/retreat";
import { unitTravelMs } from "@/lib/map-movement";
import prisma from "@/lib/prismadb";
import { haversineM, requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse, withNamedLock } from "@/lib/territory";
import { isDefeatReturning, lordGarrisonCastle, readPendingReturns, withPendingReturns } from "@/lib/units";

/** 영주 귀환 잠금의 최대 길이 (부대 행군 상한과 같은 3일) */
const MAX_LORD_RETURN_MS = 3 * 24 * 3600 * 1000;

type ReturnsBody = {
  ids?: unknown;
  /** 지도가 건 영주 귀환 행군의 남은 시간(ms) */
  lordMs?: unknown;
};

const pendingLord = (data: unknown): boolean => isDefeatReturning(data, "lord", Date.now()) || readPendingReturns(data).includes("lord");

/** 전투 패배 귀환 확정: 부하는 서버가 귀환 행군을 걸고, 영주는 지도가 건 행군이 끝날 시각까지 다른 명령을 막는다. */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }
  let body: ReturnsBody;
  try {
    body = ((await request.json()) ?? {}) as ReturnsBody;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 64))].slice(0, 16)
    : [];
  if (!ids.length) {
    return NextResponse.json({ ok: false, code: "invalid_ids" }, { status: 400 });
  }
  const lordMs = typeof body.lordMs === "number" && Number.isFinite(body.lordMs) ? Math.min(Math.max(body.lordMs, 0), MAX_LORD_RETURN_MS) : null;
  try {
    const home = await findHomeCastle(prisma, userId, ctx.missionKey);
    const row = await prisma.missionUser.findUnique({ where: { userId }, select: { data: true } });
    const pending = readPendingReturns(row?.data);
    // 부하는 서버가 행군을 건다. 영주성이 없으면 영주까지 귀환 표시만 지운다.
    const marching = ids.filter((id) => pending.includes(id) && (id !== "lord" || !home));
    await marchDefeatedHome(userId, ctx.missionKey, marching);
    if (home && ids.includes("lord") && pendingLord(row?.data)) {
      await withNamedLock(`unit:${userId}`, async (tx) => {
        const fresh = await tx.missionUser.findUnique({ where: { userId }, select: { data: true, lat: true, lon: true } });
        const inside = !!lordGarrisonCastle(fresh?.data);
        // 행군을 걸지 않았으면 귀환 표시를 그대로 둔다
        if (!inside && lordMs === null) return;
        const data = withPendingReturns(fresh?.data, readPendingReturns(fresh?.data).filter((id) => id !== "lord"));
        // 화면이 알린 시간이 저장된 위치에서 곧장 가는 시간보다 짧을 수는 없다. 성 앞 도로에서 멈추므로 500m는 뺀다.
        const away = fresh && fresh.lat !== null && fresh.lon !== null ? haversineM(Number(fresh.lat), Number(fresh.lon), home.lat, home.lon) : 0;
        data.lordReturnUntil = inside ? null : Date.now() + Math.max(lordMs ?? 0, unitTravelMs(Math.max(0, away - 500), true));
        await tx.missionUser.update({ where: { userId }, data: { data }, select: { userId: true } });
      });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[units/returns]", error);
    return NextResponse.json({ ok: false, code: "server_error" }, { status: 500 });
  }
}
