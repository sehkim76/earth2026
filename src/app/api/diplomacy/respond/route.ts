import { NextResponse } from "next/server";

import { errorCode } from "@/lib/api-error";
import { ALLIANCE_CAP, allianceCount, expiryFor, getMyNation } from "@/lib/nations";
import {
  requireSessionUserId,
  resolveTerritoryContext,
  territoryDisabledResponse,
  withNamedLock,
} from "@/lib/territory";

/** POST /api/diplomacy/respond — { diplomacyId, accept } (받는 측 리더만). */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  let body: { diplomacyId?: unknown; accept?: unknown };
  try {
    body = ((await request.json()) ?? {}) as { diplomacyId?: unknown; accept?: unknown };
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const diplomacyId = typeof body.diplomacyId === "string" ? body.diplomacyId.trim() : "";
  if (!diplomacyId || typeof body.accept !== "boolean") {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }

  try {
    // 동맹 수를 세고 맺는 일은 한 번에 하나씩 한다. 제안마다만 잠그면 동시에 받아들인 동맹이 한도를 넘는다.
    const result = await withNamedLock([`alliance-cap:${ctx.missionKey}`, `diplomacy:${diplomacyId}`], async (tx) => {
      const mine = await getMyNation(tx, userId, ctx.missionKey);
      if (!mine) throw new Error("forbidden");
      if (mine.myRole !== "leader") throw new Error("forbidden");
      const row = await tx.territoryDiplomacy.findFirst({
        where: { id: diplomacyId, missionKey: ctx.missionKey, toNationId: mine.id, type: { in: ["nap", "alliance"] }, status: "pending", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      });
      if (!row) throw new Error("not_found");

      if (!body.accept) {
        return tx.territoryDiplomacy.update({
          where: { id: row.id },
          data: { status: "rejected", decidedAt: new Date() },
        });
      }

      if (row.type === "alliance") {
        const [a, b] = await Promise.all([
          allianceCount(tx, ctx.missionKey, row.fromNationId),
          allianceCount(tx, ctx.missionKey, row.toNationId),
        ]);
        if (a >= ALLIANCE_CAP || b >= ALLIANCE_CAP) throw new Error("alliance_full");
        return tx.territoryDiplomacy.update({
          where: { id: row.id },
          data: { status: "active", decidedAt: new Date(), expiresAt: null, payload: JSON.stringify({ reinforcements: [] }) },
        });
      }

      // nap: 받아들인 때부터 48시간.
      return tx.territoryDiplomacy.update({
        where: { id: row.id },
        data: { status: "active", decidedAt: new Date(), expiresAt: expiryFor("nap") },
      });
    });
    return NextResponse.json({ ok: true, diplomacy: result });
  } catch (error) {
    const code = errorCode(error, "diplomacy/respond");
    const status =
      code === "not_found"
        ? 404
        : code === "forbidden"
          ? 403
          : code === "alliance_full"
            ? 409
            : code === "failed"
              ? 500
              : 400;
    return NextResponse.json({ ok: false, code }, { status });
  }
}
