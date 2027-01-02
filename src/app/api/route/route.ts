import { NextResponse } from "next/server";

import { loadCastleBlocks } from "@/lib/castle-blocks-server";
import { findFerryVoyage } from "@/lib/ferry-route";
import { findServerRoute, setGraphBaseUrl } from "@/lib/server-graph";
import prisma from "@/lib/prismadb";
import { findSeaPath } from "@/lib/sea-route";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";
import { loadTrainRiders } from "@/lib/train-riders";

type RouteBody = {
  fromLat?: unknown;
  fromLon?: unknown;
  toLat?: unknown;
  toLon?: unknown;
  /** true면 배를 타는 길을 찾는다 */
  ferry?: unknown;
  /** true면 군선이 바다로 가는 길을 찾는다 */
  sea?: unknown;
};

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** 서버 통합 그래프 라우팅. POST {fromLat,fromLon,toLat,toLon} → {ok, path, dongs}. ferry가 true면 {ok, voyage}, sea가 true면 바다로만 가는 길. */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  let body: RouteBody;
  try {
    body = ((await request.json()) ?? {}) as RouteBody;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const fromLat = num(body.fromLat);
  const fromLon = num(body.fromLon);
  const toLat = num(body.toLat);
  const toLon = num(body.toLon);
  if (fromLat === null || fromLon === null || toLat === null || toLon === null) {
    return NextResponse.json({ ok: false, code: "invalid_coordinates" }, { status: 400 });
  }

  try {
    if (body.sea === true) {
      const path = await findSeaPath({ lat: fromLat, lon: fromLon }, { lat: toLat, lon: toLon });
      return NextResponse.json(path ? { ok: true, path } : { ok: false, code: "no_path" });
    }
    setGraphBaseUrl(new URL(request.url).origin);
    const castles = await loadCastleBlocks(userId, ctx.missionKey);
    if (body.ferry === true) {
      const voyage = await findFerryVoyage(new URL(request.url).origin, { lat: fromLat, lon: fromLon }, { lat: toLat, lon: toLon }, castles, await loadTrainRiders(prisma, ctx.missionKey, Date.now()));
      return NextResponse.json({ ok: true, voyage });
    }
    const result = await findServerRoute(fromLat, fromLon, toLat, toLon, castles);
    if (!result.ok) {
      return NextResponse.json({ ok: false, code: "no_path", reason: result.reason, legs: result.legs, totalMs: result.totalMs });
    }
    // path 상한 5000 (클라이언트가 RDP 솎음 후 주문 등록).
    const path = result.path.length > 5000
      ? result.path.filter((_, i) => i % Math.ceil(result.path.length / 5000) === 0)
      : result.path;
    return NextResponse.json({ ok: true, path, dongs: result.dongs, legs: result.legs, totalMs: result.totalMs });
  } catch (error) {
    console.error("[server-route]", error);
    return NextResponse.json({ ok: false, code: "route_failed" }, { status: 500 });
  }
}
