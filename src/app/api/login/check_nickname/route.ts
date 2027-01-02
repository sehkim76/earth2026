import { NextResponse } from "next/server";

import { isValidNickname } from "@/lib/auth-claim";
import prisma from "@/lib/prismadb";
import { findNicknameOwner } from "@/lib/social-signup";

type RequestBody = {
  nickname?: unknown;
  deviceId?: unknown;
};

export async function POST(request: Request) {
  try {
    const body = ((await request.json()) ?? {}) as RequestBody;
    const nickname = typeof body.nickname === "string" ? body.nickname.trim() : "";
    const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";

    if (!isValidNickname(nickname)) {
      return NextResponse.json({ result: "invalid" });
    }

    return NextResponse.json({ result: (await findNicknameOwner(prisma, nickname, deviceId)).result });
  } catch (error) {
    console.error("[check_nickname] 오류:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
