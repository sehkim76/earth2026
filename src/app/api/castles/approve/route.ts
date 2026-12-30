import { NextResponse } from "next/server";

import { loadAllegiance, lockAllegiance, moveHousehold, proclamationLock } from "@/lib/allegiance";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import {
  activeCastleMembers,
  cancelJoin,
  CASTLE_MEMBER_CAP,
  JOIN_APPROVAL_EXPIRE_HOURS,
  isJoinPending,
  loadCastle,
  lordTag,
  requireSessionUserId,
  resolveTerritoryContext,
  territoryDisabledResponse,
  withCastleLock,
  withNamedLock,
  type Tx,
} from "@/lib/territory";

type ApproveBody = {
  castleKey?: unknown;
  targetUserId?: unknown;
  action?: unknown;
};

/**
 * 가입 승인대기 목록 (W6용). 성 주인만 조회 가능.
 * GET /api/castles/approve?castleKey=castle-...-01
 */
export async function GET(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  const { searchParams } = new URL(request.url);
  const castleKey = (searchParams.get("castleKey") ?? "").trim();
  if (!castleKey) {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }

  try {
    const result = await withCastleLock(castleKey, async (tx: Tx) => {
      const castle = await loadCastle(tx, castleKey, ctx.missionKey);
      if (!castle) {
        throw new Error("castle_not_found");
      }
      if (castle.meta.owner !== userId) {
        throw new Error("not_owner");
      }
      const rows = await tx.missionTeam.findMany({
        where: { teamId: castleKey },
        select: { userId: true, Features: true },
      });
      const pendingRows = rows.filter(
        (r): r is { userId: string; Features: string } =>
          typeof r.userId === "string" &&
          isJoinPending(r.Features),
      );
      const nicknames = await tx.missionUser.findMany({
        where: { userId: { in: pendingRows.map((r) => r.userId) } },
        select: { userId: true, nickname: true },
      });
      const nicknameById = new Map(nicknames.map((n) => [n.userId, n.nickname]));
      return {
        pending: pendingRows.map((r) => ({
          userId: r.userId,
          nickname: nicknameById.get(r.userId) ?? r.userId,
          requestedAt: parseInt(r.Features.slice("join-pending:".length), 10) || 0,
        })),
      };
    });
    return NextResponse.json({ ok: true, castleKey, ...result });
  } catch (error) {
    const code =
      error instanceof Error && ["castle_not_found", "not_owner"].includes(error.message)
        ? error.message
        : "list_failed";
    const status = code === "castle_not_found" ? 404 : code === "not_owner" ? 403 : 500;
    if (code === "list_failed") {
      console.error("[castles/approve] list failed", error);
    }
    return NextResponse.json({ ok: false, code }, { status });
  }
}

/** 주인승인제(joinMode=manual) 가입 승인/거절. 성 주인만 가능. */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  let body: ApproveBody;
  try {
    body = (await request.json()) as ApproveBody;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }

  const castleKey = typeof body.castleKey === "string" ? body.castleKey.trim() : "";
  const targetUserId = typeof body.targetUserId === "string" ? body.targetUserId.trim() : "";
  const action = body.action === "approve" || body.action === "reject" ? body.action : null;
  if (!castleKey || !targetUserId || !action || targetUserId === userId) {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }

  try {
    const result = await withNamedLock(proclamationLock(ctx.missionKey), async (tx: Tx) => {
      await lockAllegiance(tx, ctx.missionKey, targetUserId);
      await acquirePgLock(tx, `castle:${castleKey}`);
      const bonds = await loadAllegiance(tx, ctx.missionKey);
      const castle = await loadCastle(tx, castleKey, ctx.missionKey);
      if (!castle) {
        throw new Error("castle_not_found");
      }
      if (castle.meta.owner !== userId) {
        throw new Error("not_owner");
      }
      const pending = await tx.missionTeam.findFirst({
        where: { userId: targetUserId, teamId: castleKey },
        select: { id: true, Features: true, classId: true },
      });
      const stamp =
        pending?.Features && isJoinPending(pending.Features)
          ? parseInt(pending.Features.slice("join-pending:".length), 10)
          : NaN;
      if (!pending || !Number.isFinite(stamp)) {
        throw new Error("no_pending");
      }
      if (action === "reject" || Date.now() - stamp > JOIN_APPROVAL_EXPIRE_HOURS * 3600 * 1000) {
        // 줄을 지우면 신청자의 계급까지 사라지므로 소속만 비운다
        await cancelJoin(tx, targetUserId, pending.Features);
        return { approved: false as const };
      }
      const members = await tx.missionTeam.findMany({
        where: { teamId: castleKey },
        select: { userId: true, Features: true },
      });
      const active = activeCastleMembers(members, castle.meta.owner).length;
      if (active >= CASTLE_MEMBER_CAP[castle.meta.kind]) {
        throw new Error("capacity");
      }
      await tx.missionTeam.updateMany({
        where: { userId: targetUserId, teamId: castleKey },
        data: { Features: lordTag(userId) },
      });
      await moveHousehold(tx, ctx.missionKey, bonds, targetUserId, userId);
      return { approved: true as const };
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const code =
      error instanceof Error &&
      ["castle_not_found", "not_owner", "no_pending", "capacity", "own_vassal"].includes(
        error.message,
      )
        ? error.message
        : "approve_failed";
    const status = code === "castle_not_found" ? 404 : code === "not_owner" ? 403 : 400;
    if (code === "approve_failed") {
      console.error("[castles/approve] failed", error);
    }
    return NextResponse.json({ ok: false, code }, { status });
  }
}
