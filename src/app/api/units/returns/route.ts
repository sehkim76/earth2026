import { NextResponse } from "next/server";

import prisma from "@/lib/prismadb";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

type ReturnsBody = {
  ids?: unknown;
};

/** 전투 패배 귀환 표시 지우기: 지도가 귀환 행군을 건 지휘관 id를 pendingReturns에서 뺀다. */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }
  let body: ReturnsBody;
  try {
    body = (await request.json()) as ReturnsBody;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 64))].slice(0, 16)
    : [];
  if (!ids.length) {
    return NextResponse.json({ ok: false, code: "invalid_ids" }, { status: 400 });
  }
  try {
    // 다른 저장과 겹쳐도 다른 키를 덮어쓰지 않게 pendingReturns 키만 한 번에 고친다
    await prisma.$executeRaw`
      UPDATE "MissionUser"
      SET data = (data - 'pendingReturns') || COALESCE((
        SELECT jsonb_build_object('pendingReturns', jsonb_agg(v))
        FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(data->'pendingReturns') = 'array' THEN data->'pendingReturns' ELSE '[]'::jsonb END) AS v
        WHERE v <> ALL(${ids}::text[])
        HAVING count(*) > 0
      ), '{}'::jsonb)
      WHERE "userId" = ${userId} AND data ? 'pendingReturns'
    `;
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[units/returns]", error);
    return NextResponse.json({ ok: false, code: "server_error" }, { status: 500 });
  }
}
