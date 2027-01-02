import { createHash } from "node:crypto";

import { NextResponse } from "next/server";

import { Prisma } from "@/generated/prisma/client";
import { castleBlocksFor, isForeignLeader, isFriendlyCastle, loadFriends, memberCastleKey } from "@/lib/castle-blocks-server";
import type { CastleBlock } from "@/lib/castle-blocks";
import { castleEvents, castleSpots, changedRows } from "@/lib/changed-rows";
import { countVisit } from "@/lib/daily-visitors";
import prisma from "@/lib/prismadb";
import {
  parseCastleMeta,
  parseLatLon,
  requireSessionUserId,
  resolveTerritoryContext,
  SEASON_ID,
  territoryDisabledResponse,
  type CastleMeta,
} from "@/lib/territory";

/** 미션의 성 목록 (지도 마커의 위치·종류·공사·손상 표시용). 화면이 이미 받은 것(?v=)과 같으면 내용을 보내지 않는다. */
export async function GET(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }
  await countVisit(userId, ctx.missionKey);

  try {
    const [events, gpsRows, regions] = await Promise.all([
      castleEvents(prisma, ctx.missionKey),
      castleSpots(ctx.missionKey),
      prisma.territoryDeclaration.findMany({
        where: { missionKey: ctx.missionKey, seasonId: SEASON_ID, status: "approved" },
        select: { dong: true, nationId: true, name: true, nation: { select: { leaderUserId: true } } },
        orderBy: { dong: "asc" },
      }),
    ]);
    const gpsByKey = new Map(gpsRows.map((row) => [row.EventKey ?? "", row]));
    const castles = [];
    const ownerIds = new Set<string>();
    const parsed: Array<{ key: string; meta: CastleMeta }> = [];
    for (const event of events) {
      const key = event.EventKey ?? "";
      const meta = parseCastleMeta(event.string_param1);
      if (!key || !meta) {
        continue;
      }
      parsed.push({ key, meta });
      if (meta.owner) {
        ownerIds.add(meta.owner);
      }
    }
    const myFortresses = parsed.filter(({ meta }) => meta.owner === userId && meta.kind !== "lord").map(({ key }) => key);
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
    const cityRows = homes.size ? await changedRows<{ userId: string; keep: string | null; build: { key?: string; endsAt?: number; toLevel?: number } | null }>(prisma, `castle-keeps:${ctx.missionKey}`, Prisma.sql`
      SELECT "userId", data #>> '{buildings,keep}' AS keep, data -> 'build' AS build
      FROM "TerritoryCity" WHERE "missionKey" = ${ctx.missionKey} ORDER BY "userId"
    `) : [];
    const keepByCastle = new Map<string, number>();
    const now = Date.now();
    for (const row of cityRows) {
      const key = homes.get(row.userId);
      if (key) keepByCastle.set(key, row.build?.key === "keep" && Number(row.build.endsAt) <= now ?
        Number(row.build.toLevel) : Number(row.keep) || 1);
    }
    const nickRows = ownerIds.size ? await changedRows<{ userId: string; nickname: string | null }>(prisma, `castle-owners:${ctx.missionKey}`, Prisma.sql`
      SELECT "userId", nickname FROM "MissionUser" WHERE "userId" IN (${Prisma.join([...ownerIds])}) ORDER BY "userId"
    `) : [];
    const nickById = new Map(nickRows.map((row) => [row.userId, row.nickname ?? ""]));

    // 국가·외교·공성 게이지 (지도 국가별 색칠·게이지 표시용). 실패해도 성 목록은 낸다.
    type Relation = "mine" | "alliance" | "nap" | "none";
    const nationByUser = new Map<string, { id: string; name: string; solo: boolean }>();
    const relationByNation = new Map<string, Relation>();
    const siegeByCastle = new Map<string, { gauge: number; mine: number }>();
    let myNationId: string | null = null;
    // 지나갈 수 없는 성. 국가 조회가 실패하면 null로 둬 지도가 이전 값을 쓴다.
    let blocks: CastleBlock[] | null = null;
    let friendlyKeys: Set<string> | null = null;
    // 다른 사람이 우리 편(friend)인지 (부대·영주·일꾼 색 구분용). 목록에 없으면 그 외 세력.
    let playerSides: Record<string, "friend"> | null = null;
    // 우리 편이 아닌 나라가 선포한 동 (요새를 지을 수 없다)
    let foreignDongs: string[] = [];
    try {
      const memberRows = await changedRows<{ userId: string; id: string; name: string; members: number }>(prisma, `nation-members:${ctx.missionKey}`, Prisma.sql`
        SELECT m."userId", n.id, n.name, count(*) OVER (PARTITION BY n.id) AS members
        FROM "TerritoryNationMember" m
        JOIN "TerritoryNation" n ON n.id = m."nationId"
        JOIN "TerritoryDeclaration" d ON d."nationId" = n.id AND d.status = 'approved'
        WHERE n."missionKey" = ${ctx.missionKey} AND n."seasonId" = ${SEASON_ID} ORDER BY m."joinedAt", m.id
      `);
      for (const row of memberRows) nationByUser.set(row.userId, { id: row.id, name: row.name, solo: row.members <= 1 });
      myNationId = nationByUser.get(userId)?.id ?? null;
      const [friends, home] = await Promise.all([loadFriends(userId, ctx.missionKey), memberCastleKey(userId)]);
      foreignDongs = regions.filter((r) => isForeignLeader(r.nation?.leaderUserId, userId, friends)).map((r) => r.dong);
      const liege = parsed.find(({ key }) => key === home)?.meta.owner;
      playerSides = Object.fromEntries([...friends, ...(liege ? [liege] : [])].map((id) => [id, "friend"]));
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
            type: { in: ["alliance", "nap"] },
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
    } catch (error) {
      // 국가 정보 없이 진행
      console.error("[castles/list] nation info failed", error);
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
        garrison: meta.owner === userId ? meta.garrison : undefined,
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
    const list = { castles, blocks, playerSides, myNationId, joinRequestCastle: joinRequest?.teamId ?? null, regions: regions.map(r => ({
      dong: r.dong, id: r.nationId, name: r.name, relation: relationByNation.get(r.nationId ?? "") ?? "none", foreign: foreignDongs.includes(r.dong),
    })) };
    const version = createHash("sha1").update(JSON.stringify(list)).digest("hex").slice(0, 16);
    if (new URL(request.url).searchParams.get("v") === version) return NextResponse.json({ ok: true, version });
    return NextResponse.json({ ok: true, version, now, ...list });
  } catch (error) {
    console.error("[castles/list] failed", error);
    return NextResponse.json({ ok: false, code: "failed" }, { status: 500 });
  }
}
