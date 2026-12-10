/**
 * 한 사람이 영주성을 여러 개 가진 경우, 가장 먼저 지은 본거지(=findHomeCastle 기준)만 남기고 나머지를 지운다.
 * 기본은 미리보기(아무것도 지우지 않음). 실제 삭제는 --apply.
 *   node --import ./scripts/ts-ext-loader.mjs scripts/dedupe-lord-castles.mjs            # 목록만
 *   node --import ./scripts/ts-ext-loader.mjs scripts/dedupe-lord-castles.mjs --apply    # 삭제
 * DB는 .env.production 의 DATABASE_URL 을 쓴다.
 */
import { config } from "dotenv";

config({ path: ".env.production" });
const { PrismaClient } = await import("../src/generated/prisma/client.ts");
const prisma = new PrismaClient();
const apply = process.argv.includes("--apply");

const events = await prisma.aRMissionEvent.findMany({
  where: { EventKey: { startsWith: "castle-" } },
  select: { EventKey: true, ARMissionKey: true, string_param1: true },
});
const groups = new Map();
for (const e of events) {
  let meta = null;
  try { meta = JSON.parse(e.string_param1 ?? ""); } catch { continue; }
  if (meta?.kind !== "lord" || typeof meta.owner !== "string" || !e.EventKey || !e.ARMissionKey) continue;
  const lord = { key: e.EventKey, mission: e.ARMissionKey, owner: meta.owner, createdAt: String(meta.createdAt ?? "") };
  const g = `${lord.mission}|${lord.owner}`;
  groups.set(g, [...(groups.get(g) ?? []), lord]);
}

let total = 0;
for (const list of groups.values()) {
  if (list.length < 2) continue;
  list.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key));
  const [home, ...dups] = list;
  const user = await prisma.missionUser.findUnique({ where: { userId: home.owner }, select: { nickname: true, data: true } });
  const names = new Map((await prisma.aRMissionGPS.findMany({
    where: { ARMissionKey: home.mission, EventKey: { in: list.map((c) => c.key) } },
    select: { EventKey: true, locationname: true },
  })).map((g) => [g.EventKey, g.locationname]));
  console.log(`\n[${user?.nickname ?? home.owner}] (${home.mission})`);
  console.log(`  남김  ${home.key}  "${names.get(home.key) ?? ""}"  ${home.createdAt}`);
  for (const d of dups) console.log(`  삭제  ${d.key}  "${names.get(d.key) ?? ""}"  ${d.createdAt}`);
  total += dups.length;
  if (!apply) continue;
  const dupKeys = dups.map((d) => d.key);
  await prisma.$transaction(async (tx) => {
    await tx.aRMissionGPS.deleteMany({ where: { ARMissionKey: home.mission, EventKey: { in: dupKeys } } });
    await tx.aRMissionEvent.deleteMany({ where: { ARMissionKey: home.mission, EventKey: { in: dupKeys } } });
    // 지운 성에 주둔하던 부대는 야전으로 돌린다.
    const data = user?.data;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const record = data;
      let changed = false;
      for (const field of ["units", "servants"]) {
        const arr = record[field];
        if (!Array.isArray(arr)) continue;
        record[field] = arr.map((u) => {
          if (u && typeof u === "object" && dupKeys.includes(u.castleKey)) {
            changed = true;
            return { ...u, castleKey: null, state: u.state === "garrisoned" ? "field" : u.state };
          }
          return u;
        });
      }
      if (changed) await tx.missionUser.update({ where: { userId: home.owner }, data: { data: record } });
    }
  });
}
console.log(`\n중복 영주성 ${total}개 ${apply ? "삭제 완료" : "(미리보기, 지우려면 --apply)"}`);
await prisma.$disconnect();
