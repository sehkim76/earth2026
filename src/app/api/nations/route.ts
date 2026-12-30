import { NextResponse } from "next/server";

import { answerInvite, DeclarationError, dissolveNation, inviteToNation, nationInvites, proposeNation } from "@/lib/nation-declarations";
import { getMyNation } from "@/lib/nations";
import prisma from "@/lib/prismadb";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

export async function GET(): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  try {
    const nation = await getMyNation(prisma, userId, ctx.missionKey);
    // 국왕도 다른 나라의 초대를 받아 그 국왕의 신하가 될 수 있다
    const invites = nation && nation.myRole !== "leader" ? [] : await nationInvites(userId, ctx.missionKey);
    const members = nation ? await prisma.territoryNationMember.findMany({
      where: { nationId: nation.id }, select: { userId: true, role: true },
    }) : [];
    // 국왕에게 온, 아직 답하지 않은 외교 제안 수
    const proposals = nation?.myRole === "leader" ? await prisma.territoryDiplomacy.count({
      where: { toNationId: nation.id, status: "pending", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    }) : 0;
    // 우리가 보낸 제안에 온 답 (최근 7일)
    const answers = nation ? await prisma.territoryDiplomacy.findMany({
      where: { fromNationId: nation.id, status: { in: ["active", "rejected"] }, decidedAt: { gt: new Date(Date.now() - 7 * 86_400_000) } },
      orderBy: { decidedAt: "asc" }, select: { type: true, status: true, decidedAt: true, toNationId: true },
    }) : [];
    const names = answers.length ? await prisma.territoryNation.findMany({ where: { id: { in: answers.map((a) => a.toNationId) } }, select: { id: true, name: true } }) : [];
    const diplomacyNews = answers.map((a) => ({
      type: a.type, accepted: a.status === "active", at: a.decidedAt!.getTime(), nation: names.find(({ id }) => id === a.toNationId)?.name ?? "다른 나라",
    }));
    return NextResponse.json({ ok: true, nation: nation ? { ...nation, members } : null, proposals, diplomacyNews, invites });
  } catch (error) {
    console.error("[nation-inbox]", error);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  const body = await request.json().catch(() => null);
  try {
    if (body?.action === "propose" && typeof body.castleKey === "string" && typeof body.name === "string") {
      const name = body.name.trim().normalize("NFC");
      if (name.length < 2 || name.length > 30) throw new DeclarationError(400, "국호를 2~30자로 입력해 주세요.");
      await proposeNation(userId, ctx.missionKey, body.castleKey, name);
    } else if (body?.action === "invite" && typeof body.castleKey === "string") {
      await inviteToNation(userId, ctx.missionKey, body.castleKey);
    } else if (body?.action === "answerInvite" && typeof body.nationId === "string" && typeof body.consent === "boolean") {
      await answerInvite(userId, ctx.missionKey, body.nationId, body.consent);
    } else if (body?.action === "dissolve" && typeof body.nationId === "string" && body.nationId) {
      await dissolveNation(userId, ctx.missionKey, body.nationId);
    } else throw new DeclarationError(400, "국가 요청 내용을 확인해 주세요.");
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DeclarationError) return NextResponse.json({ ok: false, message: error.message }, { status: error.status });
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ ok: false, message: "동시에 접수된 선포와 중복됩니다. 국호와 지역을 확인해 주세요." }, { status: 409 });
    }
    console.error("[nation-declaration]", error);
    return NextResponse.json({ ok: false, message: "국가 요청을 처리하지 못했습니다." }, { status: 500 });
  }
}
