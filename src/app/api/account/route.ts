import { NextResponse } from "next/server";

import { deleteAccount } from "@/lib/account-deletion";
import prisma from "@/lib/prismadb";
import { requireSessionUserId } from "@/lib/territory";

/** 탈퇴. 실수로 부르지 않게 화면에서 직접 입력한 닉네임을 함께 받는다. */
export async function DELETE(request: Request): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const body = await request.json().catch(() => null) as { nickname?: unknown } | null;
  try {
    const user = await prisma.missionUser.findUnique({ where: { userId }, select: { nickname: true } });
    if (user && body?.nickname !== user.nickname.trim()) return NextResponse.json({ ok: false, code: "nickname" }, { status: 400 });
    if (user) await prisma.$transaction((tx) => deleteAccount(tx, userId), { maxWait: 10000, timeout: 60000 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[account] delete failed", error);
    return NextResponse.json({ ok: false, code: "failed" }, { status: 500 });
  }
}
