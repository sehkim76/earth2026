import { NextResponse } from "next/server";
import { BattleError } from "@/lib/battle-server";
import { cancelUnbegunEncounter, finishMassEncounter, markEncounterBegun, readMassEncounter } from "@/lib/mass-battle/server";
import { setGraphBaseUrl } from "@/lib/server-graph";
import { setRasterBaseUrl } from "@/lib/server-walkable";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

interface Context {
  params: Promise<{ id: string }>;
}

/** GET: 전투 명세(시드·양군·성벽)와 결과. POST {formation, orders}: 화면이 끝낸 전투를 서버가 다시 계산해 정산.
 * POST {action: "begin", beginId, formation}: 전투 시작을 남기고 싸울 명세를 돌려줌. {action: "cancel"}: 시작하기 전에 돌아감. */
async function respond(req: Request, ctx: Context): Promise<NextResponse> {
  try {
    const user = await requireSessionUserId();
    if (!user) return NextResponse.json({ message: "로그인이 필요합니다." }, { status: 401 });
    const territory = await resolveTerritoryContext(user);
    if (!territory) return territoryDisabledResponse();
    const { id } = await ctx.params;
    // 진 상대 부대를 귀환시킬 때 서버 길찾기가 그래프 파일을 받아 온다
    const origin = new URL(req.url).origin;
    setGraphBaseUrl(origin);
    setRasterBaseUrl(origin);
    if (req.method === "GET") return NextResponse.json(await readMassEncounter(user, territory.missionKey, id));
    const body: unknown = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return NextResponse.json({ message: "전투 기록이 올바르지 않습니다." }, { status: 400 });
    const { action, beginId, formation, orders } = body as { action?: unknown; beginId?: unknown; formation?: unknown; orders?: unknown };
    if (action === "begin") return NextResponse.json(await markEncounterBegun(user, territory.missionKey, id, typeof beginId === "string" ? beginId.slice(0, 64) : undefined, formation));
    if (action === "cancel") {
      await cancelUnbegunEncounter(user, territory.missionKey, { battleId: id });
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json(await finishMassEncounter(user, territory.missionKey, id, formation, orders));
  } catch (err) {
    if (err instanceof BattleError) return NextResponse.json({ message: err.message }, { status: err.status });
    console.error("[encounter]", err);
    return NextResponse.json({ message: "전투 상태를 확인하지 못했습니다." }, { status: 500 });
  }
}

export { respond as GET, respond as POST };
