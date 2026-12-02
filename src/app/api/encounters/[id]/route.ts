import { NextResponse } from "next/server";
import { commandEncounter, readEncounter } from "@/lib/atb-server";
import { BattleError } from "@/lib/battle-server";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

interface Context {
  params: Promise<{ id: string }>;
}
async function respond(req: Request, ctx: Context): Promise<NextResponse> {
  try {
    const user = await requireSessionUserId();
    if (!user) return NextResponse.json({ message: "로그인이 필요합니다." }, { status: 401 });
    const territory = await resolveTerritoryContext(user);
    if (!territory) return territoryDisabledResponse();
    const { id } = await ctx.params;
    if (req.method === "GET") return NextResponse.json(await readEncounter(user, territory.missionKey, id));
    const body = await req.json().catch(() => null);
    if (
      !body ||
      !Number.isInteger(body.turn) ||
      !Number.isInteger(body.target) ||
      !["attack", "magic", "guard", "limit", "retreat"].includes(body.command)
    ) {
      return NextResponse.json({ message: "명령이 올바르지 않습니다." }, { status: 400 });
    }
    return NextResponse.json(
      await commandEncounter(user, territory.missionKey, id, body.turn, body.command, body.target),
    );
  } catch (err) {
    if (err instanceof BattleError) return NextResponse.json({ message: err.message }, { status: err.status });
    console.error("[encounter]", err);
    return NextResponse.json({ message: "전투 상태를 확인하지 못했습니다." }, { status: 500 });
  }
}
export { respond as GET, respond as POST };
