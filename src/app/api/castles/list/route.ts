import { NextResponse } from "next/server";

import { castleBlocksFor, friendsOf, isForeignLeader, isFriendlyCastle, loadPlayerSides, memberCastleKey } from "@/lib/castle-blocks-server";
import type { CastleBlock } from "@/lib/castle-blocks";
import { approvedNation } from "@/lib/nations";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import prisma from "@/lib/prismadb";
import {
  currentSeasonId,
  ensureCastleSeason,
  isCastleInSeason,
  parseCastleMeta,
  parseCastleThisSeason,
  parseLatLon,
  requireSessionUserId,
  resolveTerritoryContext,
  seasonEndsAt,
  territoryDisabledResponse,
  withNamedLock,
  type CastleMeta,
} from "@/lib/territory";

/** 미션의 성 목록 (지도 마커의 위치·종류·공사·손상 표시용). */
export async function GET() {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  try {
    const seasonId = currentSeasonId();
    const [events, gpsRows, regions] = await Promise.all([
      prisma.aRMissionEvent.findMany({
        where: { ARMissionKey: ctx.missionKey, EventKey: { startsWith: "castle-" } },
        select: { EventKey: true, string_param1: true },
      }),
      prisma.aRMissionGPS.findMany({
        where: { ARMissionKey: ctx.missionKey, EventKey: { startsWith: "castle-" } },
        select: { id: true, EventKey: true, locationname: true, location: true },
      }),
      prisma.territoryDeclaration.findMany({
        where: { missionKey: ctx.missionKey, seasonId, status: "approved" },
        select: { dong: true, nationId: true, name: true, nation: { select: { leaderUserId: true } } },
      }),
    ]);
    const gpsByKey = new Map(gpsRows.map((row) => [row.EventKey ?? "", row]));
    const castles = [];
    const ownerIds = new Set<string>();
    const parsed: Array<{ key: string; meta: CastleMeta }> = [];
    for (const event of events) {
      const key = event.EventKey ?? "";
      const stored = parseCastleMeta(event.string_param1);
      if (!key || !stored) {
        continue;
      }
      // 시즌이 끝난 내 요새를 비운다. 이때 주둔 부대가 영주성으로 돌아온다.
      if (stored.owner === userId && !isCastleInSeason(stored, seasonId)) {
        await withNamedLock(`unit:${userId}`, async (tx) => {
          await acquirePgLock(tx, `castle:${key}`);
          await ensureCastleSeason(tx, key, ctx.missionKey);
        });
      }
      const meta = parseCastleThisSeason(event.string_param1)!;
      parsed.push({ key, meta });
      if (meta.owner) {
        ownerIds.add(meta.owner);
      }
    }
    const myFortresses = parsed.filter(({ meta }) => meta.owner === userId && meta.kind === "noble").map(({ key }) => key);
    const joinRequest = myFortresses.length ? await prisma.missionTeam.findFirst({
      where: { teamId: { in: myFortresses }, Features: { startsWith: "join-pending:" } },
      select: { teamId: true },
    }) : null;
    // 성 내정은 영주당 하나이며, 가장 먼저 세운 영주성이 본성이다.
    const homes = new Map<string, string>();
    for (const { key, meta } of [...parsed].sort((a, b) =>
      String(a.meta.createdAt ?? "").localeCompare(String(b.meta.createdAt ?? "")) || a.key.localeCompare(b.key))) {
      if (meta.kind === "lord" && meta.owner && !homes.has(meta.owner)) homes.set(meta.owner, key);
    }
    const cityRows = homes.size ? await prisma.$queryRaw<{ userId: string; keep: string | null; build: { key?: string; endsAt?: number; toLevel?: number } | null }[]>`
      SELECT "userId", data #>> '{buildings,keep}' AS keep, data -> 'build' AS build
      FROM "TerritoryCity" WHERE "missionKey" = ${ctx.missionKey}
    ` : [];
    const keepByCastle = new Map<string, number>();
    const now = Date.now();
    for (const row of cityRows) {
      const key = homes.get(row.userId);
      if (key) keepByCastle.set(key, row.build?.key === "keep" && Number(row.build.endsAt) <= now ?
        Number(row.build.toLevel) : Number(row.keep) || 1);
    }
    const nickRows =
      ownerIds.size > 0
        ? await prisma.missionUser.findMany({
            where: { userId: { in: [...ownerIds] } },
            select: { userId: true, nickname: true },
          })
        : [];
    const nickById = new Map(nickRows.map((row) => [row.userId, row.nickname ?? ""]));

    // 국가·외교·공성 게이지 (지도 국가별 색칠·게이지 표시용). 실패해도 성 목록은 낸다.
    type Relation = "mine" | "alliance" | "nap" | "war" | "none";
    const nationByUser = new Map<string, { id: string; name: string; solo: boolean }>();
    const relationByNation = new Map<string, Relation>();
    const siegeByCastle = new Map<string, { gauge: number; mine: number }>();
    let myNationId: string | null = null;
    // 지나갈 수 없는 성. 국가 조회가 실패하면 null로 둬 지도가 이전 값을 쓴다.
    let blocks: CastleBlock[] | null = null;
    let friendlyKeys: Set<string> | null = null;
    // 다른 사람이 우리 편(friend)인지 전쟁 상대(war)인지 (부대·영주·일꾼 색 구분용). 목록에 없으면 그 외 세력.
    let playerSides: Record<string, "friend" | "war"> | null = null;
    // 우리 편이 아닌 나라가 선포한 동 (요새를 지을 수 없다)
    let foreignDongs: string[] = [];
    try {
      const seasonFilter = approvedNation(ctx.missionKey, seasonId);
      const memberRows = await prisma.territoryNationMember.findMany({
        where: { userId: { in: [...ownerIds, userId] }, nation: seasonFilter },
        select: { userId: true, nation: { select: { id: true, name: true, _count: { select: { members: true } } } } },
      });
      for (const row of memberRows) {
        nationByUser.set(row.userId, { id: row.nation.id, name: row.nation.name, solo: row.nation._count.members <= 1 });
      }
      myNationId = nationByUser.get(userId)?.id ?? null;
      const [sides, home] = await Promise.all([loadPlayerSides(userId, ctx.missionKey, seasonId), memberCastleKey(userId)]);
      const friends = friendsOf(sides);
      foreignDongs = regions.filter((r) => isForeignLeader(r.nation?.leaderUserId, userId, sides)).map((r) => r.dong);
      const liege = parsed.find(({ key }) => key === home)?.meta.owner;
      if (liege) sides.set(liege, "friend");
      playerSides = Object.fromEntries(sides);
      friendlyKeys = new Set(parsed.filter(({ key, meta }) => isFriendlyCastle(key, meta.owner, userId, friends, home)).map(({ key }) => key));
      blocks = castleBlocksFor(
        parsed.map(({ key, meta }) => ({ key, meta, name: gpsByKey.get(key)?.locationname?.trim() || "성", location: gpsByKey.get(key)?.location ?? null })),
        userId,
        friends,
        home,
      );
      if (myNationId) {
        relationByNation.set(myNationId, "mine");
        const now = new Date();
        const rels = await prisma.territoryDiplomacy.findMany({
          where: {
            missionKey: ctx.missionKey,
            status: "active",
            type: { in: ["alliance", "nap", "war"] },
            OR: [{ fromNationId: myNationId }, { toNationId: myNationId }],
            AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
          },
          orderBy: { createdAt: "asc" },
          select: { fromNationId: true, toNationId: true, type: true },
        });
        // 최근 관계가 이전 관계를 덮는다 (canAttack과 같은 기준).
        for (const rel of rels) {
          const other = rel.fromNationId === myNationId ? rel.toNationId : rel.fromNationId;
          relationByNation.set(other, rel.type as Relation);
        }
      }
      const sieges = await prisma.territorySiege.findMany({
        where: { missionKey: ctx.missionKey, gauge: { gt: 0 } },
        select: { castleKey: true, attackerNationId: true, gauge: true },
      });
      for (const sg of sieges) {
        const cur = siegeByCastle.get(sg.castleKey) ?? { gauge: 0, mine: 0 };
        cur.gauge = Math.max(cur.gauge, sg.gauge);
        if (sg.attackerNationId === (myNationId ?? `solo:${userId}`)) cur.mine = sg.gauge;
        siegeByCastle.set(sg.castleKey, cur);
      }
    } catch {
      // 국가 정보 없이 진행
    }
    for (const { key, meta } of parsed) {
      const gps = gpsByKey.get(key);
      const at = parseLatLon(gps?.location);
      castles.push({
        castleKey: key,
        id: gps?.id ?? null,
        lat: at?.lat ?? null,
        lon: at?.lon ?? null,
        // 짓고 있는 요새의 완공 시각
        readyAt: meta.status === "pending" ? meta.readyAt : null,
        kind: meta.kind,
        keepLevel: keepByCastle.get(key) ?? 1,
        name: gps?.locationname ?? key,
        owner: meta.owner,
        ownerNickname: meta.owner ? (nickById.get(meta.owner) ?? "") : "",
        dong: meta.dong,
        hp: meta.hp,
        maxHp: meta.maxHp,
        mine: meta.owner === userId,
        // 지나갈 수 있는 성인지. 국가 조회가 실패하면 null.
        friendly: friendlyKeys?.has(key) ?? null,
        nationId: meta.owner ? (nationByUser.get(meta.owner)?.id ?? null) : null,
        nationName: meta.owner ? (nationByUser.get(meta.owner)?.name ?? null) : null,
        nationSolo: meta.owner ? (nationByUser.get(meta.owner)?.solo ?? true) : true,
        relation: (() => {
          const nid = meta.owner ? nationByUser.get(meta.owner)?.id : undefined;
          if (meta.owner === userId) return "mine";
          return nid ? (relationByNation.get(nid) ?? "none") : "none";
        })(),
        siegeGauge: siegeByCastle.get(key)?.gauge ?? 0,
        mySiegeGauge: siegeByCastle.get(key)?.mine ?? 0,
      });
    }
    return NextResponse.json({ ok: true, now, castles, blocks, playerSides, myNationId, seasonEndsAt: seasonEndsAt(), joinRequestCastle: joinRequest?.teamId ?? null, regions: regions.map(r => ({
      dong: r.dong, id: r.nationId, name: r.name, relation: relationByNation.get(r.nationId ?? "") ?? "none", foreign: foreignDongs.includes(r.dong),
    })) });
  } catch {
    return NextResponse.json({ ok: false, code: "failed" }, { status: 500 });
  }
}
