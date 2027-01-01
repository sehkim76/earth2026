import { NextResponse } from "next/server";

import prisma from "@/lib/prismadb";
import { UNIT_CAP_BY_CLASS, armyCount, activeUnits, loadUnits } from "@/lib/units";
import {
  getInfluence,
  getUserClass,
  getUserStats,
  requireSessionUserId,
  resolveTerritoryContext,
  territoryDisabledResponse,
} from "@/lib/territory";

/** 영토전 플레이어 대시 정보 (좌상단 표시용). */
export async function GET() {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  try {
    const [klass, influence, stats, userRow] = await Promise.all([
      getUserClass(prisma, userId),
      getInfluence(prisma, userId),
      getUserStats(prisma, userId),
      prisma.missionUser.findUnique({ where: { userId }, select: { data: true, nickname: true } }),
    ]);

    return NextResponse.json({
      ok: true,
      nickname: userRow?.nickname ?? "",
      class: klass,
      influence,
      ...armyCount(activeUnits(loadUnits(userRow?.data)).length, UNIT_CAP_BY_CLASS[klass]),
      wins: stats.wins,
    });
  } catch (error) {
    console.error("[territory/me] failed", error);
    return NextResponse.json({ ok: false, code: "failed" }, { status: 500 });
  }
}
