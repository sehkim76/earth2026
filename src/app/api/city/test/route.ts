import { NextResponse } from "next/server";

import { CityError, runCity, runHarbor } from "@/lib/city-server";
import { finishUnitTraining } from "@/lib/finish-unit-training";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse, withNamedLock } from "@/lib/territory";
import { loadUnits, lordGarrisonCastle, withUnits } from "@/lib/units";

export async function POST(request: Request): Promise<NextResponse> {
  // shortcut: 개발 중이라 운영에서도 로그인한 누구나 쓸 수 있다, 정식 공개 전에 다시 막는다
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("type" in body)) return invalid();
  const harborKey = "castleKey" in body && typeof body.castleKey === "string" ? body.castleKey : null;
  const run = (action: Parameters<typeof runCity>[2]): ReturnType<typeof runCity> =>
    harborKey ? runHarbor(userId, ctx.missionKey, harborKey, action) : runCity(userId, ctx.missionKey, action);
  try {
    if (body.type === "finishRecruit" && "id" in body && typeof body.id === "string" && "endsAt" in body && typeof body.endsAt === "number") {
      await withNamedLock(`unit:${userId}`, async (tx) => {
        const row = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true } });
        const units = loadUnits(row.data);
        const index = units.findIndex((u) => u.id === body.id && u.state === "training" && u.trainingCompleteAt === body.endsAt);
        if (index < 0) return;
        const next = await finishUnitTraining(tx, units, units[index]!.id, {
          userId, missionKey: ctx.missionKey, origin: new URL(request.url).origin, lordCastle: lordGarrisonCastle(row.data),
        });
        await tx.missionUser.update({ where: { userId }, data: { data: withUnits(row.data, next) } });
      });
      return NextResponse.json({ ok: true, ...await run(null) });
    }
    const action = body.type === "grantResources" ? { type: "grantResources" as const } :
      body.type === "finishTask" && "id" in body && typeof body.id === "string" && body.id.length <= 256
        ? { type: "finishTask" as const, id: body.id } : null;
    if (!action) return invalid();
    return NextResponse.json({ ok: true, ...await run(action) });
  } catch (error) {
    if (error instanceof CityError) return NextResponse.json({ ok: false, code: error.code, message: error.message }, { status: error.status });
    console.error("[city/test]", error);
    return NextResponse.json({ ok: false, message: "테스트 작업을 처리하지 못했습니다." }, { status: 500 });
  }
}

function invalid(): NextResponse {
  return NextResponse.json({ ok: false, message: "알 수 없는 테스트 명령입니다." }, { status: 400 });
}
