import { NextResponse } from "next/server";

import { household, loadAllegiance, topLord } from "@/lib/allegiance";
import prisma from "@/lib/prismadb";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse, withNamedLock } from "@/lib/territory";

const MAX_LENGTH = 300;
const KEEP_MS = 30 * 24 * 3600_000;

/** GET ?after=번호: 같은 주군 아래 있는 사람끼리의 대화. POST {text}: 말하기 */
async function respond(request: Request): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  try {
    // shortcut: 부를 때마다 주종 관계를 모두 읽는다. 동시 접속이 수백 명이 되면 방 번호를 저장해 둔다.
    const bonds = await loadAllegiance(prisma, ctx.missionKey);
    const room = topLord(bonds, userId);
    if (request.method === "POST") {
      const body: unknown = await request.json().catch(() => null);
      const raw = (body as { text?: unknown } | null)?.text;
      const text = typeof raw === "string" ? raw.trim() : "";
      if (!text || text.length > MAX_LENGTH) return NextResponse.json({ ok: false, message: `1~${MAX_LENGTH}자로 적어 주세요.` }, { status: 400 });
      // 한꺼번에 보내도 앞의 것을 세고 넣도록 한 사람의 말은 차례로 받는다
      const sent = await withNamedLock(`chat:${userId}`, async (tx) => {
        if (await tx.territoryChat.count({ where: { userId, createdAt: { gt: new Date(Date.now() - 10_000) } } }) >= 5) return false;
        await tx.territoryChat.create({ data: { missionKey: ctx.missionKey, room, userId, text } });
        return true;
      });
      if (!sent) return NextResponse.json({ ok: false, message: "너무 빨리 보내고 있습니다. 잠시 뒤에 보내 주세요." }, { status: 429 });
      await prisma.territoryChat.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_MS) } } });
    }
    const after = Math.min(2 ** 31 - 1, Math.max(0, Math.trunc(Number(new URL(request.url).searchParams.get("after"))) || 0));
    const rows = await prisma.territoryChat.findMany({
      where: { missionKey: ctx.missionKey, room, id: { gt: after }, createdAt: { gt: new Date(Date.now() - KEEP_MS) } },
      orderBy: { id: "desc" },
      take: 50,
    });
    const names = new Map((await prisma.missionUser.findMany({
      where: { userId: { in: [...new Set(rows.map((row) => row.userId))] } },
      select: { userId: true, nickname: true },
    })).map((row) => [row.userId, row.nickname.trim()]));
    return NextResponse.json({
      ok: true,
      room,
      people: household(bonds, room).size,
      messages: rows.reverse().map((row) => ({ id: row.id, name: names.get(row.userId) || "무명", text: row.text, at: row.createdAt.getTime(), me: row.userId === userId })),
    });
  } catch (error) {
    console.error("[chat]", error);
    return NextResponse.json({ ok: false, message: "대화를 불러오지 못했습니다." }, { status: 500 });
  }
}

export { respond as GET, respond as POST };
