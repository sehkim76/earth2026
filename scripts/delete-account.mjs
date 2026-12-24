/**
 * 탈퇴를 요청한 이용자의 계정과 게임 기록을 지운다. 지운 자료는 되돌릴 수 없다.
 * 기본은 미리보기(아무것도 지우지 않음). 실제 삭제는 --apply. 지운 뒤 미리보기를 다시 돌려 모두 0인지 확인한다.
 *   node --import ./scripts/ts-ext-loader.mjs scripts/delete-account.mjs <닉네임 또는 userId>
 *   node --import ./scripts/ts-ext-loader.mjs scripts/delete-account.mjs <userId> --apply
 * DB는 .env.production 의 DATABASE_URL 을 쓴다.
 */
import { createHash } from "node:crypto";
import { config } from "dotenv";

const parse = (raw) => { try { return JSON.parse(raw ?? "") ?? {}; } catch { return {}; } };

// src/lib/pg-advisory-lock.ts 와 같은 번호를 써야 게임의 저장과 서로 기다린다.
const lock = (tx, name) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(${BigInt(`0x${createHash("sha1").update(name).digest("hex").slice(0, 15)}`)})`;

/** 지울 대상을 모은다. rows는 지우는 순서이며, 서로 묶인 표(MissionStatus·국가 선포)를 먼저 지운다. */
export async function collect(db, userId) {
  const events = await db.aRMissionEvent.findMany({
    where: { EventKey: { startsWith: "castle-" }, string_param1: { contains: userId } },
    select: { EventKey: true, ARMissionKey: true, string_param1: true },
  });
  const castles = events.filter((e) => parse(e.string_param1).owner === userId);
  // 성 번호는 미션마다 따로 매기므로 늘 미션과 함께 찾는다.
  const sites = { OR: castles.map((c) => ({ ARMissionKey: c.ARMissionKey, EventKey: c.EventKey })) };
  const vassals = { OR: castles.map((c) => ({ ARMissionKey: c.ARMissionKey, teamId: c.EventKey })), NOT: { userId } };
  const nations = await db.territoryNation.findMany({ where: { leaderUserId: userId }, select: { id: true, missionKey: true, seasonId: true } });
  const nationIds = nations.map((n) => n.id);

  const alliances = (await db.territoryDiplomacy.findMany({
    where: { type: "alliance", payload: { contains: "reinforcements" } },
    select: { id: true, missionKey: true, fromNationId: true, toNationId: true, payload: true },
  })).flatMap((row) => {
    const all = parse(row.payload).reinforcements;
    if (!Array.isArray(all)) return [];
    const ends = nationIds.includes(row.fromNationId) || nationIds.includes(row.toNationId);
    const gone = all.filter((r) => ends || r.lenderUserId === userId ||
      castles.some((c) => c.EventKey === r.castleKey && c.ARMissionKey === row.missionKey));
    return gone.length ? [{ id: row.id, gone, rest: all.filter((r) => !gone.includes(r)) }] : [];
  });

  const rows = [
    ["로그인 연결", "socialAccount", { userId }],
    ["전투 기록 (본인)", "territoryEncounter", { userId }],
    ["전투 기록 (이 사람을 공격한 다른 이용자)", "territoryEncounter", { state: { path: ["setup", "defOwner"], equals: userId } }],
    ["공성 기록", "territorySiege", { OR: [...castles.map((c) => ({ missionKey: c.ARMissionKey, castleKey: c.EventKey })), { attackerNationId: { in: nationIds } }] }],
    ["국가 투표", "territoryDeclarationVote", { userId }],
    ["국가 선포", "territoryDeclaration", { OR: [{ proposerId: userId }, { nationId: { in: nationIds } }] }],
    ["다스리는 국가 (외교·구성원 포함)", "territoryNation", { leaderUserId: userId }],
    ["국가 가입", "territoryNationMember", { userId }],
    ["시즌 전적", "territorySeasonRecord", { userId }],
    ["성 위치", "aRMissionGPS", sites],
    ["성 정보", "aRMissionEvent", sites],
    ["소속", "missionTeam", { userId }],
    ["내정", "territoryCity", { userId }],
    ["옛 행사 점수", "aRMissionUserScore", { UserId: userId }],
    ["옛 행사 진행", "missionStatus", { UserId: userId }],
    ["옛 행사 잠금", "lockTable", { userId }],
    ["옛 행사 물건", "prefabInstanceTable", { userId }],
    ["계정", "missionUser", { userId }],
  ];
  return { castles, nations, vassals, alliances, rows };
}

export async function deleteAccount(tx, userId) {
  // 게임과 같은 순서로 잠근다: 국가 → 부대 → 성 → 내정. 잠근 뒤 다시 읽어야 그 사이 바뀐 것까지 지운다.
  const before = await collect(tx, userId);
  const lenders = before.alliances.flatMap((a) => a.gone.map((r) => r.lenderUserId));
  for (const name of [...new Set(before.nations.map((n) => `proclamation:${n.missionKey}:${n.seasonId}`))].sort()) await lock(tx, name);
  for (const id of [...new Set([userId, ...lenders])].sort()) await lock(tx, `unit:${id}`);
  for (const key of [...new Set(before.castles.map((c) => c.EventKey))].sort()) await lock(tx, `castle:${key}`);
  await lock(tx, `city:${userId}`);

  const { vassals, alliances, rows } = await collect(tx, userId);
  for (const { id, gone, rest } of alliances) {
    for (const rec of gone) {
      if (rec.lenderUserId === userId) continue;
      if (!lenders.includes(rec.lenderUserId)) throw new Error("그 사이 원군이 바뀌었습니다. 다시 실행해 주세요.");
      const data = (await tx.missionUser.findUnique({ where: { userId: rec.lenderUserId }, select: { data: true } }))?.data;
      if (!data) continue;
      const next = { ...data };
      for (const field of ["units", "servants"]) {
        if (!Array.isArray(data[field])) continue;
        next[field] = data[field].map((u) => u.id === rec.unitId && u.state === "garrisoned" && u.castleKey === rec.castleKey
          ? { ...u, state: "field", castleKey: null, lat: u.hq.lat, lon: u.hq.lon, lastMoveAt: Date.now() } : u);
      }
      await tx.missionUser.update({ where: { userId: rec.lenderUserId }, data: { data: next } });
    }
    await tx.territoryDiplomacy.update({ where: { id }, data: { payload: JSON.stringify({ reinforcements: rest }) } });
  }
  await tx.missionTeam.updateMany({ where: { ...vassals, classId: "noble" }, data: { classId: "knight" } });
  await tx.missionTeam.updateMany({ where: vassals, data: { teamId: null, Features: "" } });
  for (const [, model, where] of rows) await tx[model].deleteMany({ where });
}

async function main() {
  config({ path: ".env.production" });
  const [target, flag] = process.argv.slice(2);
  if (!target || (flag && flag !== "--apply")) throw new Error("사용법: delete-account.mjs <닉네임 또는 userId> [--apply]");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  const prisma = new PrismaClient();
  try {
    const users = await prisma.missionUser.findMany({
      where: { OR: [{ userId: target }, { nickname: target }] },
      select: { userId: true, nickname: true, ARMissionKey: true, createdate: true, access_time: true },
    });
    console.table(users);
    if (users.length > 1) throw new Error("같은 닉네임이 여럿입니다. userId로 다시 실행해 주세요.");
    // 닉네임은 겹치거나 바뀔 수 있어, 지울 때는 미리보기에 나온 userId만 받는다.
    if (flag && users[0]?.userId !== target) throw new Error("--apply 는 userId로만 실행할 수 있습니다.");
    const userId = users[0]?.userId ?? target;
    if (flag) await prisma.$transaction((tx) => deleteAccount(tx, userId), { maxWait: 10000, timeout: 60000 });
    const { rows, vassals, alliances } = await collect(prisma, userId);
    for (const [label, model, where] of rows) console.log(`${label}: ${await prisma[model].count({ where })}`);
    console.log(`풀려나는 신하: ${await prisma.missionTeam.count({ where: vassals })}, 정리할 원군: ${alliances.flatMap((a) => a.gone).length}`);
    console.log(flag ? "삭제 완료 (위 숫자가 모두 0이어야 합니다)" : "미리보기입니다. 지우려면 userId 뒤에 --apply 를 붙이세요.");
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] === import.meta.filename) await main();
