import { NextResponse } from "next/server";

import { ATTACK_RANGE_M, ATTACK_RANGE_SLACK_M } from "@/lib/auto-battle";
import { BattleError, OUTLAW_HOLD_MS, holdOutlawTx, makeClaim, outlawPositionAt, parseClaim, resolveCommander, toJsonObject } from "@/lib/battle-server";
import prisma from "@/lib/prismadb";
import { haversineM, requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse, withNamedLock } from "@/lib/territory";
import { isDefeatReturning } from "@/lib/units";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const userId = await requireSessionUserId();
    if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
    if (!(await resolveTerritoryContext(userId))) return territoryDisabledResponse();
    const body = await request.json().catch(() => null) as {
      action?: unknown; wildId?: unknown; holdId?: unknown; leadId?: unknown;
    } | null;
    const { action, wildId, holdId, leadId } = body ?? {};
    if (typeof wildId !== "number" || !Number.isSafeInteger(wildId) || wildId < 1 ||
        typeof holdId !== "string" || !/^[a-f0-9-]{36}$/i.test(holdId) ||
        (action !== "acquire" && action !== "renew" && action !== "release") ||
        (action === "acquire" && (typeof leadId !== "string" || !leadId))) {
      return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
    }
    const key = `approach-${holdId}`;
    const peek = await prisma.territoryNeutralUnit.findUnique({ where: { id: wildId }, select: { dong: true } });
    if (!peek) throw new BattleError("outlaw_gone", 404);
    const result = await withNamedLock(`neutral:${peek.dong}`, async tx => {
      const row = await tx.territoryNeutralUnit.findUnique({ where: { id: wildId } });
      if (!row) throw new BattleError("outlaw_gone", 404);
      const now = Date.now();
      const claim = parseClaim(row.quizKey);
      const ours = claim?.userId === userId && claim.battleId === key;
      if (action === "release") {
        if (ours) await tx.territoryNeutralUnit.update({ where: { id: wildId }, data: {
          quizKey: "", legEndsAt: BigInt(now), updatedAt: BigInt(now),
        } });
        return {};
      }
      const until = now + OUTLAW_HOLD_MS;
      if (action === "renew") {
        if (!ours || claim.until <= now) throw new BattleError("approach_expired", 409);
        await tx.territoryNeutralUnit.update({ where: { id: wildId }, data: {
          legEndsAt: BigInt(until), updatedAt: BigInt(now), quizKey: makeClaim({ userId, battleId: key, until }),
        } });
        return { until };
      }
      if (claim && claim.until > now && !ours) throw new BattleError("outlaw_busy", 409);
      const user = await tx.missionUser.findUnique({ where: { userId }, select: {
        nickname: true, data: true, lat: true, lon: true, location_updated_at: true,
      } });
      if (!user || typeof leadId !== "string") throw new BattleError("commander_unavailable", 409);
      if (isDefeatReturning(user.data, leadId, now)) throw new BattleError("defeat_return", 409);
      const lead = resolveCommander(toJsonObject(user.data), leadId, {
        nickname: user.nickname, lat: user.lat === null ? null : Number(user.lat),
        lon: user.lon === null ? null : Number(user.lon), updatedAt: user.location_updated_at?.getTime() ?? null,
      }, now);
      const pos = outlawPositionAt(row, now);
      if (haversineM(lead.lat, lead.lon, pos.lat, pos.lon) > ATTACK_RANGE_M + ATTACK_RANGE_SLACK_M) {
        throw new BattleError("out_of_range", 409);
      }
      await holdOutlawTx(tx, row, userId, key, now, pos);
      return { lat: pos.lat, lon: pos.lon, until };
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof BattleError) return NextResponse.json({ ok: false, code: error.code }, { status: error.status });
    console.error("[neutral-units/approach]", error);
    return NextResponse.json({ ok: false, code: "failed" }, { status: 500 });
  }
}
