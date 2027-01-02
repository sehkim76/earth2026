import { NextResponse } from "next/server";

import type { Prisma } from "@/generated/prisma/client";
import { loadFerryNetwork, scheduleVoyage } from "@/lib/ferries";
import { checkLordPosition } from "@/lib/lord-position";
import { parseVoyage } from "@/lib/order-path";
import { grantInfluence, requireSessionUserId, resolveTerritoryContext, spendInfluence, territoryDisabledResponse, withNamedLock } from "@/lib/territory";
import { isFerryRide, totalFare, unusedFare } from "@/lib/units";

/**
 * 영주의 운임. 영주의 이동은 화면이 들고 있어 부대(units/act)와 따로 낸다.
 * voyage가 있으면 그 편들의 운임을 받고, 앞서 냈지만 아직 타지 않은 운임은 돌려준다. voyage가 null이면 돌려주기만 한다.
 */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  let body: { voyage?: unknown };
  try {
    body = ((await request.json()) ?? {}) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const voyage = parseVoyage(body.voyage);
  if (body.voyage && !voyage) return NextResponse.json({ ok: false, code: "no_ferry" }, { status: 400 });
  try {
    // 떠나는 자리도 화면이 보낸 값이라, 영주가 정말 그곳에 있는지 본다
    if (voyage && "order" in await checkLordPosition(userId, ctx.missionKey, voyage.walks[0]![0]!)) {
      return NextResponse.json({ ok: false, code: "too_fast" }, { status: 409 });
    }
    const net = voyage ? await loadFerryNetwork(new URL(request.url).origin) : null;
    const result = await withNamedLock(`unit:${userId}`, async (tx) => {
      const now = Date.now();
      const row = await tx.missionUser.findUnique({ where: { userId }, select: { data: true } });
      const data = (row?.data ?? {}) as Prisma.JsonObject;
      const paid = Array.isArray(data.lordRides) ? (data.lordRides as unknown[]).filter(isFerryRide) : [];
      const sailing = net && voyage ? scheduleVoyage(net, voyage, now) : null;
      if (voyage && !sailing) return "no_ferry";
      const due = totalFare(sailing?.rides) - unusedFare(paid, now);
      if (!(await spendInfluence(tx, userId, due))) return "fare";
      await grantInfluence(tx, userId, -due);
      const lordRides = (sailing?.rides ?? []) as unknown as Prisma.JsonArray;
      // 배나 역마차에 탄 영주의 위치를 확인할 수 있게 떠난 이동을 남긴다
      const start = sailing?.path[0];
      const lordVoyage = sailing && start
        ? { fromLat: start.lat, fromLon: start.lon, ...sailing.path[sailing.path.length - 1], startedAt: now, endsAt: sailing.endsAt, path: sailing.path, rides: sailing.rides } as unknown as Prisma.JsonObject
        : null;
      await tx.missionUser.update({ where: { userId }, data: { data: { ...data, lordRides, lordVoyage } as Prisma.InputJsonObject }, select: { userId: true } });
      return { sailing };
    });
    if (typeof result === "string") return NextResponse.json({ ok: false, code: result }, { status: result === "fare" ? 402 : 400 });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error("[units/fare] failed", error);
    return NextResponse.json({ ok: false, code: "fare_failed" }, { status: 500 });
  }
}
