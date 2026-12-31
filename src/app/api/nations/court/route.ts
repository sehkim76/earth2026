import { NextResponse } from "next/server";

import { household, loadAllegiance, topLord } from "@/lib/allegiance";
import { findHomeCastle } from "@/lib/city-server";
import { parsePlayerCharacter } from "@/lib/map-settings";
import { playerTitles } from "@/lib/nations";
import prisma from "@/lib/prismadb";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

/** 계급도: 맨 위 주군부터 그 아래 신하까지, 나와 한 무리인 사람 모두 */
export async function GET(): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  try {
    const bonds = await loadAllegiance(prisma, ctx.missionKey);
    const top = topLord(bonds, userId);
    const ids = [...household(bonds, top)];
    const [rows, titles, nation, home] = await Promise.all([
      prisma.$queryRaw<{ userId: string; nickname: string | null; lord: string | null }[]>`
        SELECT "userId", nickname, data #>> '{mapSettings,selectedCharacter}' AS lord FROM "MissionUser" WHERE "userId" = ANY(${ids})
      `,
      playerTitles(prisma, ctx.missionKey, ids),
      bonds.nations.has(top) ? prisma.territoryNation.findUnique({ where: { id: bonds.nations.get(top)!.id }, select: { name: true } }) : null,
      findHomeCastle(prisma, userId, ctx.missionKey),
    ]);
    const names = new Map(rows.map((row) => [row.userId, row]));
    return NextResponse.json({
      ok: true,
      nation: nation?.name ?? null,
      home: home?.castleKey ?? null,
      people: ids.map((id) => ({
        userId: id,
        nickname: names.get(id)?.nickname?.trim() || "무명",
        title: titles.get(id) ?? "부족장",
        lordId: id === top ? null : bonds.lords.get(id) ?? null,
        castles: bonds.castles.filter(({ owner }) => owner === id).length,
        me: id === userId,
        lord: parsePlayerCharacter(names.get(id)?.lord),
      })),
    });
  } catch (error) {
    console.error("[nations/court]", error);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
