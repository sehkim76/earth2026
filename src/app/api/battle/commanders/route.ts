import { NextResponse } from "next/server";

import type { BattleErrorResponse, CommandersResponse } from "@/lib/battle";
import prisma from "@/lib/prismadb";
import { BattleError, commandersForUser } from "@/lib/battle-server";
import { emptyTroops, troopTotal } from "@/lib/city";
import { readTroopBonuses } from "@/lib/city-server";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

export const dynamic = "force-dynamic";

/** 지휘관 선택창: 영주 + 내 부대의 레벨·출전 가능 여부·부상 해제 시각. */
export async function GET(): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json<BattleErrorResponse>({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }
  try {
    const res = await commandersForUser(userId);
    const army = await readTroopBonuses(prisma, userId, ctx.missionKey);
    res.commanders = res.commanders.map((c) => {
      const troops = army.troops[c.id] ?? emptyTroops();
      const count = troopTotal(troops);
      const stats = army.bonus[c.id];
      return { ...c, troops, troopCount: count, bonusHp: stats?.hp ?? 0, bonusAtk: stats?.atk ?? 0,
        available: c.available && !c.returning && (c.id !== "lord" || count > 0) };
    });
    return NextResponse.json<CommandersResponse>({ ...res, food: army.food });
  } catch (error) {
    if (error instanceof BattleError) {
      return NextResponse.json<BattleErrorResponse>({ ok: false, code: error.code, message: error.message }, { status: error.status });
    }
    console.error("[battle/commanders] failed", error);
    return NextResponse.json<BattleErrorResponse>({ ok: false, code: "battle_failed" }, { status: 500 });
  }
}
