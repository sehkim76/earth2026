import { NextResponse } from "next/server";

import { castleDefenderIds, CASTLE_DEFENDER_CAP, loadUnits, lordGarrisonCastle, stationedCommanderIds } from "@/lib/units";
import { household, loadAllegiance, topLord } from "@/lib/allegiance";
import { liegeCastleKey } from "@/lib/castle-blocks-server";
import { castleSiteProblem, troopTotal } from "@/lib/city";
import { readTroopBonuses } from "@/lib/city-server";
import { captureGold, garrisonCommanders, militiaCommanders } from "@/lib/mass-battle/armies";
import { canInviteToNation, getMyNation, playerTitles, hasRaided, siegeFaction, siegeWait } from "@/lib/nations";
import { checkLordPosition } from "@/lib/lord-position";
import prisma from "@/lib/prismadb";
import { reinforcementSlot } from "@/lib/reinforcements";
import { confirmDong, setRasterBaseUrl } from "@/lib/server-walkable";
import {
  activeCastleMembers,
  CASTLE_MEMBER_CAP,
  createCastle,
  loadCastle,
  listReinforcements,
  lockCastleSites,
  requireSessionUserId,
  resolveTerritoryContext,
  territoryDisabledResponse,
  withNamedLock,
  type Tx,
} from "@/lib/territory";

type FoundBody = {
  dongCode?: unknown;
  name?: unknown;
  lat?: unknown;
  lon?: unknown;
};

/** 공격하기 전에 보여 줄 수비 병력. 정확한 수는 숨기고 열 명 단위로 알린다. */
async function defenderTroops( missionKey: string, castle: NonNullable<Awaited<ReturnType<typeof loadCastle>>>, reinforcements: Awaited<ReturnType<typeof listReinforcements>>, gauge: number): Promise<number> {
  const { owner, kind, defenderIds } = castle.meta;
  const now = Date.now();
  let total = 0;
  if (owner) {
    const row = await prisma.missionUser.findUnique({ where: { userId: owner }, select: { data: true } });
    const units = loadUnits(row?.data);
    const { troops } = await readTroopBonuses(prisma, owner, missionKey);
    const ids = castleDefenderIds(stationedCommanderIds(units, lordGarrisonCastle(row?.data), castle.castleKey), defenderIds)
      .filter((id) => (units.find((unit) => unit.id === id)?.injuredUntil ?? 0) <= now);
    for (const id of ids) total += troopTotal(troops[id]);
    for (const { lenderUserId, unitId } of reinforcements.slice(0, Math.max(0, CASTLE_DEFENDER_CAP - ids.length))) {
      total += troopTotal((await readTroopBonuses(prisma, lenderUserId, missionKey)).troops[unitId]);
    }
  }
  if (!total) total = (owner ? militiaCommanders(gauge) : garrisonCommanders(kind, castle.castleKey)).reduce((sum, { troops }) => sum + troopTotal(troops), 0);
  return Math.max(10, Math.round(total / 10) * 10);
}

const refuse = (status: number, code: string, message: string): NextResponse =>
  NextResponse.json({ ok: false, code, message }, { status });

/** 본거지 영주성 세우기. 한 사람당 하나, 바로 선다. (요새는 일꾼이 짓는다: /api/city/action의 fortress) */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) return refuse(401, "login", "로그인이 필요합니다.");
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  const body = (await request.json().catch(() => null)) as FoundBody | null;
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 30) : "";
  const dong = typeof body?.dongCode === "string" ? body.dongCode.trim().slice(0, 64) : "";
  const { lat, lon } = body ?? {};
  if (!name || !dong || typeof lat !== "number" || typeof lon !== "number" || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
    return refuse(400, "invalid", "잘못된 요청입니다.");
  }
  if ("order" in (await checkLordPosition(userId, ctx.missionKey, { lat, lon }))) return refuse(409, "too_fast", "영주가 아직 그 자리에 도착하지 않았습니다.");
  setRasterBaseUrl(new URL(request.url).origin);
  if (!(await confirmDong(dong, lat, lon))) return refuse(400, "dong", "이 자리의 동네를 확인하지 못했습니다. 다시 골라 주세요.");

  try {
    return await withNamedLock(`castle-builder:${ctx.missionKey}:${userId}`, async (tx: Tx) => {
      const sites = await lockCastleSites(tx, ctx.missionKey);
      if (sites.some(({ meta }) => meta.owner === userId && meta.kind === "lord")) {
        return refuse(409, "already_home", "이미 본거지 영주성이 있습니다.");
      }
      const problem = castleSiteProblem({ lat, lon }, sites);
      if (problem) return refuse(409, "site", problem);
      const castleKey = await createCastle(tx, ctx.missionKey, sites, { owner: userId, kind: "lord", dong, name, lat, lon });
      // 본거지를 세우면 영주가 된다. 소속(teamId)은 남의 성에 신하로 들어갈 때만 쓴다.
      const { count } = await tx.missionTeam.updateMany({ where: { userId }, data: { classId: "lord" } });
      if (count === 0) {
        await tx.missionTeam.create({
          data: { ARMissionKey: ctx.missionKey, userId, teamId: null, classId: "lord", Features: "" },
        });
      }
      const me = await tx.missionUser.findUnique({ where: { userId }, select: { data: true } });
      return NextResponse.json({ ok: true, castleKey, shielded: !hasRaided(me?.data) });
    });
  } catch (error) {
    console.error("[castles] build failed", error);
    return refuse(500, "build_failed", "성을 세우지 못했습니다. 다시 시도하세요.");
  }
}

/**
 * 성 상세 (W2 팝업용).
 * GET /api/castles?castleKey=castle-...-01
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
    const castle = await loadCastle(prisma, castleKey, ctx.missionKey);
    if (!castle) {
      throw new Error("castle_not_found");
    }
    const [members, liege, reinforcements, slot] = await Promise.all([
      prisma.missionTeam.findMany({
        where: { teamId: castleKey },
        select: { userId: true, Features: true },
      }),
      liegeCastleKey(prisma, userId, ctx.missionKey),
      listReinforcements(prisma, ctx.missionKey, castleKey),
      reinforcementSlot(prisma, userId, ctx.missionKey, castle),
    ]);
    const isOwner = castle.meta.owner === userId;
    const gauge = (await prisma.territorySiege.aggregate({ where: { missionKey: ctx.missionKey, castleKey }, _max: { gauge: true } }))._max.gauge ?? 0;
    const myNation = isOwner ? null : await getMyNation(prisma, userId, ctx.missionKey);
    const canInvite = !!castle.meta.owner && myNation?.myRole === "leader" && canInviteToNation(myNation, await getMyNation(prisma, castle.meta.owner, ctx.missionKey));
    const bonds = await loadAllegiance(prisma, ctx.missionKey);
    const myLord = bonds.lords.get(userId) ?? null;
    const { owner } = castle.meta;
    const wait = await siegeWait(prisma, ctx.missionKey, castle, myNation?.id ?? (await siegeFaction(prisma, userId, ctx.missionKey)).id);
    const lenders = isOwner && reinforcements.length ? await prisma.missionUser.findMany({
      where: { userId: { in: reinforcements.map(rec => rec.lenderUserId) } },
      select: { userId: true, data: true },
    }) : [];
    const alliedUnits = reinforcements.map(rec => {
      const lender = lenders.find(row => row.userId === rec.lenderUserId);
      const unit = lender && loadUnits(lender.data).find(u => u.id === rec.unitId);
      return { id: `ally:${rec.lenderUserId}:${rec.unitId}`, name: unit?.name ?? "동맹 원군" };
    });
    const ownDefenders = castle.meta.defenderIds?.length ?? Math.min(CASTLE_DEFENDER_CAP, castle.meta.garrison);
    // 성주는 자기 성의 소속원이 아니어도 성 사람으로 보여 준다
    const people = [...new Set([castle.meta.owner, ...activeCastleMembers(members).map((m) => m.userId)])].filter((id): id is string => !!id);
    const nicknames = await prisma.missionUser.findMany({
      where: { userId: { in: people } },
      select: { userId: true, nickname: true },
    });
    const titles = await playerTitles(prisma, ctx.missionKey, nicknames.map(n => n.userId));
    const nicknameById = new Map(nicknames.map((n) => [n.userId, n.nickname]));
    const myRow = members.find((m) => m.userId === userId);
    const myPending =
      typeof myRow?.Features === "string" && myRow.Features.startsWith("join-pending:");

    const result = {
      castleKey,
      name: castle.name,
      lat: castle.lat,
      lon: castle.lon,
      kind: castle.meta.kind,
      hp: castle.meta.hp,
      maxHp: castle.meta.maxHp,
      owner: castle.meta.owner,
      status: castle.meta.status,
      // 공사 진행 막대용
      createdAt: Date.parse(castle.meta.createdAt),
      readyAt: castle.meta.readyAt ?? null,
      garrison: castle.meta.garrison + alliedUnits.length,
      defenderCount: Math.min(CASTLE_DEFENDER_CAP, ownDefenders + alliedUnits.length),
      defenderTroops: isOwner ? undefined : await defenderTroops(ctx.missionKey, castle, reinforcements, gauge),
      captureGold: castle.meta.owner ? 0 : captureGold(castle.meta.kind, castleKey),
      // 주인 없는 거점의 수비대 구성 (어떤 병종을 데려갈지 정하도록)
      garrisonTroops: castle.meta.owner ? null : garrisonCommanders(castle.meta.kind, castleKey)[0]!.troops,
      siegeGauge: Math.min(100, gauge),
      // 지금 공격할 수 없으면 다시 칠 수 있을 때까지 남은 시간
      attackWait: wait && { ms: wait.until - Date.now(), reason: wait.reason },
      // 내가 국왕이고 성주가 나라 없는 영주이거나 다른 나라 국왕이면 신하로 초대할 수 있다
      canInvite,
      // 동맹국 성이면 원군을 보낼 수 있는지 (problem: 못 보내는 까닭)
      reinforce: slot && { problem: slot.problem },
      alliedUnits: isOwner ? alliedUnits : undefined,
      defenderIds: castle.meta.owner === userId ? castle.meta.defenderIds : undefined,
      joinMode: castle.settings.joinMode,
      members: people.map((id) => ({
        userId: id,
        nickname: nicknameById.get(id) ?? id,
        title: titles.get(id) ?? "부족장",
        isOwner: id === castle.meta.owner,
      })),
      capacity: CASTLE_MEMBER_CAP[castle.meta.kind],
      isOwner: castle.meta.owner === userId,
      // 내가 신하로 섬기는 성 (이 성일 수도 있다)
      myMemberCastle: liege,
      // 이미 다른 주군이 있어, 이 성에 들어가려면 이적해야 하는지
      needsTransfer: !!liege || (!!myLord && myLord !== owner),
      sameHousehold: !isOwner && !!owner && topLord(bonds, userId) === topLord(bonds, owner),
      ownerIsMyVassal: !isOwner && !!owner && household(bonds, userId).has(owner),
      myPending,
    };
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const code =
      error instanceof Error && error.message === "castle_not_found"
        ? "castle_not_found"
        : "detail_failed";
    if (code === "detail_failed") {
      console.error("[castles] detail failed", error);
    }
    return NextResponse.json(
      { ok: false, code },
      { status: code === "castle_not_found" ? 404 : 500 },
    );
  }
}
