import { NextResponse } from "next/server";

import { recommendStart } from "@/lib/start-town";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

/** 새 영주에게 권할 시작 자리. ?near=성 번호: 초대한 사람의 성 곁 */
export async function GET(request: Request): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  try {
    return NextResponse.json({ ok: true, ...await recommendStart(ctx.missionKey, new URL(request.url).searchParams.get("near") ?? "") });
  } catch (error) {
    console.error("[castles/start]", error);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
