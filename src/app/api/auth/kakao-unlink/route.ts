import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

import { deleteAccount } from "@/lib/account-deletion";
import prisma from "@/lib/prismadb";

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

async function unlink(request: Request, params: URLSearchParams): Promise<NextResponse> {
  const key = process.env.KAKAO_ADMIN_KEY;
  // 키를 넣지 않은 서버에서는 누구의 요청도 받지 않는다.
  if (!key || !timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`KakaoAK ${key}`))) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const id = `kakao:${params.get("user_id") ?? ""}`;
  try {
    const link = await prisma.socialAccount.findUnique({ where: { id } });
    if (link) await prisma.$transaction((tx) => deleteAccount(tx, link.userId), { maxWait: 10000, timeout: 60000 });
  } catch (error) {
    // 카카오는 다시 보내지 않으므로, 직접 지울 수 있게 번호를 남긴다 (scripts/delete-account.mjs).
    console.error(`[kakao-unlink] delete failed ${id}`, error);
  }
  // 회원이 없거나 처리에 실패해도 200으로 답하는 것이 카카오의 규칙이다.
  return NextResponse.json({ ok: true });
}

/** 카카오 계정에서 Tribes 연결을 끊거나 카카오를 탈퇴하면 카카오가 부른다. 계정과 게임 기록을 지운다. */
export async function GET(request: Request): Promise<NextResponse> {
  return unlink(request, new URL(request.url).searchParams);
}

export async function POST(request: Request): Promise<NextResponse> {
  return unlink(request, new URLSearchParams(await request.text()));
}
