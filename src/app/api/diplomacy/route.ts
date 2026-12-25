import { NextResponse } from "next/server";

import {
  approvedNation,
  ALLIANCE_CAP,
  allianceCount,
  canAttack,
  getMyNation,
  expiryFor,
  parseTributePayload,
  type DiplomacyType,
} from "@/lib/nations";
import prisma from "@/lib/prismadb";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse, withNamedLock } from "@/lib/territory";

const isDiplomacyType = (v: unknown): v is DiplomacyType =>
  v === "nap" || v === "alliance" || v === "tribute" || v === "war";

/** GET /api/diplomacy — 이번 시즌의 다른 나라와, 우리와 맺었거나 답을 기다리는 외교 (만료 lazy 정산 포함). */
export async function GET() {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  const mine = await getMyNation(prisma, userId, ctx.missionKey);
  if (!mine) return NextResponse.json({ ok: true, nationId: null, nations: [], diplomacy: [] });
  await prisma.territoryDiplomacy.updateMany({
    where: { missionKey: ctx.missionKey, status: { in: ["pending", "active"] }, expiresAt: { lt: new Date() } },
    data: { status: "expired", decidedAt: new Date() },
  });
  const [nations, rows] = await Promise.all([
    prisma.territoryNation.findMany({
      where: { ...approvedNation(ctx.missionKey), id: { not: mine.id } },
      orderBy: { name: "asc" },
      select: { id: true, name: true, _count: { select: { members: true } } },
    }),
    prisma.territoryDiplomacy.findMany({
      where: {
        missionKey: ctx.missionKey, status: { in: ["pending", "active"] },
        OR: [{ fromNationId: mine.id }, { toNationId: mine.id }],
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, fromNationId: true, toNationId: true, type: true, status: true, expiresAt: true },
    }),
  ]);
  return NextResponse.json({
    ok: true, nationId: mine.id,
    nations: nations.map(({ id, name, _count }) => ({ id, name, members: _count.members })),
    diplomacy: rows,
  });
}

/** POST /api/diplomacy — 제안 { toNationId, type, payload? }. */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  let body: { toNationId?: unknown; type?: unknown; payload?: unknown };
  try {
    body = (await request.json()) as { toNationId?: unknown; type?: unknown; payload?: unknown };
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const toNationId = typeof body.toNationId === "string" ? body.toNationId.trim() : "";
  if (!toNationId || !isDiplomacyType(body.type)) {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }
  const type = body.type;

  const mine = await getMyNation(prisma, userId, ctx.missionKey);
  if (!mine) return NextResponse.json({ ok: false, code: "forbidden" }, { status: 403 });
  if (mine.id === toNationId) return NextResponse.json({ ok: false, code: "self" }, { status: 400 });
  const target = await prisma.territoryNation.findFirst({
    where: { id: toNationId, ...approvedNation(ctx.missionKey) },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ ok: false, code: "not_found" }, { status: 404 });

  // 리더만 제안 (1인 국가는 본인이 리더라 항상 가능).
  if (mine.myRole !== "leader") return NextResponse.json({ ok: false, code: "forbidden" }, { status: 403 });

  if (type === "alliance") {
    const [a, b] = await Promise.all([
      allianceCount(prisma, ctx.missionKey, mine.id),
      allianceCount(prisma, ctx.missionKey, toNationId),
    ]);
    if (a >= ALLIANCE_CAP || b >= ALLIANCE_CAP) {
      return NextResponse.json({ ok: false, code: "alliance_full" }, { status: 409 });
    }
  }
  if (type === "war" || type === "nap") {
    const gate = await canAttack(prisma, ctx.missionKey, mine.id, toNationId);
    if (type === "war" && !gate.ok) {
      return NextResponse.json({ ok: false, code: "already_blocked", reason: gate.reason }, { status: 409 });
    }
  }
  if (type === "tribute") {
    parseTributePayload(body.payload);
  }

  const row = await withNamedLock(`diplomacy-pair:${[mine.id, toNationId].sort().join(":")}`, async (tx) => {
    // 두 나라 사이에 답을 기다리는 제안이나 같은 약속은 하나만 둔다. 동맹 뒤의 불가침은 동맹을 덮으므로 막는다.
    const existing = await tx.territoryDiplomacy.findFirst({
      where: {
        missionKey: ctx.missionKey,
        AND: [
          { OR: [{ fromNationId: mine.id, toNationId }, { fromNationId: toNationId, toNationId: mine.id }] },
          { OR: [{ status: "pending" }, { status: "active", type: { in: type === "nap" ? ["nap", "alliance"] : [type] } }] },
          { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        ],
      },
      select: { id: true },
    });
    if (existing) return null;
    return tx.territoryDiplomacy.create({
      data: {
        missionKey: ctx.missionKey,
        fromNationId: mine.id,
        toNationId,
        type,
        status: "pending",
        payload: body.payload === undefined ? null : JSON.stringify(body.payload).slice(0, 2000),
        expiresAt: expiryFor(type),
      },
    });
  });
  if (!row) return NextResponse.json({ ok: false, code: "exists" }, { status: 409 });
  return NextResponse.json({ ok: true, diplomacy: row });
}
