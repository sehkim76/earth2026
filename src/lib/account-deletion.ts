import type { Prisma } from "@/generated/prisma/client";
import type prisma from "@/lib/prismadb";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import { cancelJoin, type Tx } from "@/lib/territory";

interface Reinforcement { castleKey: string; unitId: string; lenderUserId: string }
type Row = [label: string, model: string, where: object];
type StoredUnit = Record<string, unknown> & { hq: { lat: number; lon: number } };

const parse = (raw: string | null): Record<string, unknown> => { try { return JSON.parse(raw ?? "") ?? {}; } catch { return {}; } };

/** 지울 대상을 모은다. rows는 지우는 순서이며, 서로 묶인 표(MissionStatus·국가 선포)를 먼저 지운다. */
export async function collect(db: Tx | typeof prisma, userId: string) {
  const events = await db.aRMissionEvent.findMany({
    where: { EventKey: { startsWith: "castle-" }, string_param1: { contains: userId } },
    select: { EventKey: true, ARMissionKey: true, string_param1: true },
  });
  const castles = events.filter((e) => parse(e.string_param1).owner === userId);
  // 성 번호는 미션마다 따로 매기므로 늘 미션과 함께 찾는다.
  const sites = { OR: castles.map((c) => ({ ARMissionKey: c.ARMissionKey, EventKey: c.EventKey })) };
  const subjects = { OR: castles.map((c) => ({ ARMissionKey: c.ARMissionKey, teamId: c.EventKey })), NOT: { userId } };
  // 성에 들어오지 않았어도 이 사람을 주군으로 적은 사람까지 (lordTag, pendingTag)
  const vassals = { OR: [...subjects.OR, { Features: `lord:${userId}` }, { Features: { startsWith: "join-pending:", endsWith: `:${userId}` } }], NOT: { userId } };
  const nations = await db.territoryNation.findMany({ where: { leaderUserId: userId }, select: { id: true, missionKey: true, seasonId: true } });
  const nationIds = nations.map((n) => n.id);

  const alliances = (await db.territoryDiplomacy.findMany({
    where: { type: "alliance", payload: { contains: "reinforcements" } },
    select: { id: true, missionKey: true, fromNationId: true, toNationId: true, payload: true },
  })).flatMap((row) => {
    const all = parse(row.payload).reinforcements as Reinforcement[] | undefined;
    if (!Array.isArray(all)) return [];
    const ends = nationIds.includes(row.fromNationId) || nationIds.includes(row.toNationId);
    const gone = all.filter((r) => ends || r.lenderUserId === userId ||
      castles.some((c) => c.EventKey === r.castleKey && c.ARMissionKey === row.missionKey));
    return gone.length ? [{ id: row.id, gone, rest: all.filter((r) => !gone.includes(r)) }] : [];
  });

  const rows: Row[] = [
    ["로그인 연결", "socialAccount", { userId }],
    ["전투 기록 (본인)", "territoryEncounter", { userId }],
    ["전투 기록 (이 사람을 공격한 다른 이용자)", "territoryEncounter", { state: { path: ["setup", "defOwner"], equals: userId } }],
    ["공성 기록", "territorySiege", { OR: [...castles.map((c) => ({ missionKey: c.ARMissionKey, castleKey: c.EventKey })), { attackerNationId: { in: [...nationIds, `solo:${userId}`] } }] }],
    ["국가 투표", "territoryDeclarationVote", { userId }],
    ["국가 선포", "territoryDeclaration", { OR: [{ proposerId: userId }, { nationId: { in: nationIds } }] }],
    ["다스리는 국가 (외교·구성원 포함)", "territoryNation", { leaderUserId: userId }],
    ["국가 가입", "territoryNationMember", { userId }],
    ["전적", "territorySeasonRecord", { userId }],
    ["성 위치", "aRMissionGPS", sites],
    ["성 정보", "aRMissionEvent", sites],
    ["소속", "missionTeam", { userId }],
    ["내정", "territoryCity", { userId }],
    ["대화", "territoryChat", { userId }],
    ["공격 알림을 받는 브라우저", "territoryPush", { userId }],
    ["옛 행사 점수", "aRMissionUserScore", { UserId: userId }],
    ["옛 행사 진행", "missionStatus", { UserId: userId }],
    ["옛 행사 잠금", "lockTable", { userId }],
    ["옛 행사 물건", "prefabInstanceTable", { userId }],
    ["계정", "missionUser", { userId }],
  ];
  return { castles, nations, subjects, vassals, alliances, rows };
}

/** 계정과 게임 기록을 모두 지운다. 되돌릴 수 없다. */
export async function deleteAccount(tx: Tx, userId: string): Promise<void> {
  // 게임과 같은 순서로 잠근다: 국가 → 부대 → 성 → 내정. 잠근 뒤 다시 읽어야 그 사이 바뀐 것까지 지운다.
  const before = await collect(tx, userId);
  const lenders = before.alliances.flatMap((a) => a.gone.map((r) => r.lenderUserId));
  for (const name of [...new Set(before.nations.map((n) => `proclamation:${n.missionKey}:${n.seasonId}`))].sort()) await acquirePgLock(tx, name);
  for (const id of [...new Set([userId, ...lenders])].sort()) await acquirePgLock(tx, `unit:${id}`);
  for (const key of [...new Set(before.castles.map((c) => c.EventKey))].sort()) await acquirePgLock(tx, `castle:${key}`);
  await acquirePgLock(tx, `city:${userId}`);

  // 원군 명단은 성이 함락될 때도 바뀐다 (@/lib/territory의 lockReinforcements와 같은 잠금)
  for (const id of before.alliances.map((a) => a.id).sort()) await tx.$queryRaw`SELECT id FROM "TerritoryDiplomacy" WHERE id = ${id} FOR UPDATE`;
  const { subjects, vassals, alliances, rows } = await collect(tx, userId);
  for (const { id, gone, rest } of alliances) {
    for (const rec of gone) {
      if (rec.lenderUserId === userId) continue;
      if (!lenders.includes(rec.lenderUserId)) throw new Error("그 사이 원군이 바뀌었습니다. 다시 실행해 주세요.");
      const data = (await tx.missionUser.findUnique({ where: { userId: rec.lenderUserId }, select: { data: true } }))?.data as Record<string, unknown> | null | undefined;
      if (!data) continue;
      const next = { ...data };
      for (const field of ["units", "servants"]) {
        const units = data[field];
        if (!Array.isArray(units)) continue;
        next[field] = (units as StoredUnit[]).map((u) => u.id === rec.unitId && u.state === "garrisoned" && u.castleKey === rec.castleKey
          ? { ...u, state: "field", castleKey: null, lat: u.hq.lat, lon: u.hq.lon, lastMoveAt: Date.now() } : u);
      }
      await tx.missionUser.update({ where: { userId: rec.lenderUserId }, data: { data: next as Prisma.InputJsonObject } });
    }
    await tx.territoryDiplomacy.update({ where: { id }, data: { payload: JSON.stringify({ reinforcements: rest }) } });
  }
  await tx.missionTeam.updateMany({ where: { ...subjects, classId: "noble" }, data: { classId: "knight" } });
  // 승인을 기다리던 사람은 신청을 거둔 것과 같다: 낸 금과 원래 주군을 돌려받는다
  for (const row of await tx.missionTeam.findMany({ where: vassals, select: { userId: true } })) if (row.userId) await cancelJoin(tx, row.userId);
  await tx.missionTeam.updateMany({ where: vassals, data: { teamId: null, Features: "" } });
  const tables = tx as unknown as Record<string, { deleteMany(args: { where: object }): Promise<unknown> }>;
  for (const [, model, where] of rows) await tables[model].deleteMany({ where });
}
