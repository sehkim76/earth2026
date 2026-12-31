import { NextResponse } from "next/server";

import prisma from "@/lib/prismadb";
import { isPushEndpoint, pushKeys } from "@/lib/push";
import { requireSessionUserId } from "@/lib/territory";

const MAX_BROWSERS = 5;

/** GET: 알림 공개 열쇠. POST {endpoint, keys}: 이 브라우저로 받기. DELETE {endpoint}: 그만 받기 */
async function respond(request: Request): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  try {
    if (request.method === "GET") return NextResponse.json({ ok: true, key: pushKeys().publicKey });
    const body = await request.json().catch(() => null) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
    const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
    if (!isPushEndpoint(endpoint)) return NextResponse.json({ ok: false }, { status: 400 });
    if (request.method === "DELETE") {
      await prisma.territoryPush.deleteMany({ where: { endpoint, userId } });
      return NextResponse.json({ ok: true });
    }
    const { p256dh, auth } = body?.keys ?? {};
    if (typeof p256dh !== "string" || typeof auth !== "string" || !/^[\w-]{80,100}=*$/.test(p256dh) || !/^[\w-]{20,30}=*$/.test(auth)) {
      return NextResponse.json({ ok: false }, { status: 400 });
    }
    const row = { userId, p256dh, auth, createdAt: new Date() };
    await prisma.territoryPush.upsert({ where: { endpoint }, create: { endpoint, ...row }, update: row });
    const old = await prisma.territoryPush.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, skip: MAX_BROWSERS, select: { endpoint: true } });
    if (old.length) await prisma.territoryPush.deleteMany({ where: { endpoint: { in: old.map((o) => o.endpoint) } } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[push]", error);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}

export { respond as GET, respond as POST, respond as DELETE };
