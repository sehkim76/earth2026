// 탈퇴는 되돌릴 수 없다. 그 사람의 기록은 모두 지우고, 남의 기록은 건드리지 않아야 한다.
// 실행: TEST_DATABASE_URL=postgresql://…@127.0.0.1:5432/이름 npm test (주소가 없으면 건너뛴다. 자료는 남기지 않는다.)
import assert from "node:assert/strict";
import { test } from "node:test";

const url = process.env.TEST_DATABASE_URL;

test("국왕 탈퇴", { skip: !url && "TEST_DATABASE_URL 없음" }, async () => {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(url!).hostname), "이 컴퓨터의 시험용 DB에서만 돌린다");
  process.env.DATABASE_URL = process.env.DIRECT_URL = url;
  const { default: prisma } = await import("@/lib/prismadb");
  const { collect, deleteAccount } = await import("@/lib/account-deletion");
  const { loadCastle, lordTag, SEASON_ID } = await import("@/lib/territory");
  const missionKey = "TEST_DELETE", king = "test-del-king", vassal = "test-del-vassal";
  const undo = new Error("undo");

  await assert.rejects(prisma.$transaction(async (tx) => {
    for (const userId of [king, vassal]) {
      await tx.missionUser.create({ data: { userId, password: "", nickname: userId, email: "", ARMissionKey: missionKey, score: 500, data: {} } });
      await tx.socialAccount.create({ data: { id: `google:${userId}`, userId } });
      await tx.missionTeam.create({ data: { ARMissionKey: missionKey, userId, teamId: userId === vassal ? `castle-${king}` : null, classId: "lord", Features: userId === vassal ? lordTag(king) : "" } });
      await tx.territoryCity.create({ data: { userId, missionKey, data: {} } });
      await tx.territorySeasonRecord.create({ data: { userId, missionKey, seasonId: SEASON_ID, wins: 1 } });
      await tx.territoryChat.create({ data: { missionKey, room: userId, userId, text: "안녕" } });
      await tx.territoryPush.create({ data: { endpoint: `https://example.test/${userId}`, userId, p256dh: "", auth: "" } });
      await tx.aRMissionGPS.create({ data: { ARMissionKey: missionKey, EventKey: `castle-${userId}`, location: "35.0,129.0", locationname: "시험 성" } });
      await tx.aRMissionEvent.create({ data: {
        ARMissionKey: missionKey, EventKey: `castle-${userId}`, string_param5: "", string_param6: "",
        string_param1: JSON.stringify({ owner: userId, kind: "lord", dong: "1", hp: 1, maxHp: 1 }),
      } });
    }
    const { id: nationId } = await tx.territoryNation.create({ data: {
      name: king, leaderUserId: king, missionKey, seasonId: SEASON_ID,
      members: { create: [{ userId: king, role: "leader" }, { userId: vassal }] },
    } });
    await tx.territoryDeclaration.create({ data: { missionKey, seasonId: SEASON_ID, dong: "1", castleKey: `castle-${king}`, proposerId: king, name: king, status: "approved", nationId } });
    // 나라를 세우기 전에 혼자 공성한 기록에는 나라 대신 이용자 번호가 있다
    await tx.territorySiege.create({ data: { missionKey, castleKey: "castle-other", attackerNationId: `solo:${king}`, gauge: 25 } });
    // 신하가 국왕을 공격한 적이 있으면 그 전투 기록에도 국왕의 번호가 있다
    await tx.territoryEncounter.create({ data: { userId: vassal, missionKey, battleId: "test-del", state: { setup: { defOwner: king } } } });

    // 새 표에 이용자 번호를 담고 탈퇴 목록에 넣지 않으면 여기서 걸린다
    const listed = new Set((await collect(tx, king)).rows.map(([, model]) => model.toLowerCase()));
    const holding = await tx.$queryRaw<{ name: string }[]>`
      SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND lower(c.column_name) = 'userid'`;
    assert.deepEqual(holding.map(({ name }) => name).filter((name) => !listed.has(name.toLowerCase())), []);

    const tables = await tx.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    const mentions = async (userId: string): Promise<string[]> => {
      const found: string[] = [];
      for (const { name } of tables) {
        const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${name}" x WHERE strpos(x::text, $1) > 0`, userId);
        if (row!.n) found.push(name);
      }
      return found.sort();
    };
    const before = await mentions(vassal);
    await deleteAccount(tx, king);

    assert.deepEqual(await mentions(king), []);
    // 나라와 국왕을 공격한 전투는 함께 사라지고, 신하의 나머지는 그대로다
    assert.deepEqual(await mentions(vassal), before.filter((name) => !["TerritoryNationMember", "TerritoryEncounter"].includes(name)));
    assert.equal((await loadCastle(tx, `castle-${vassal}`, missionKey))?.meta.owner, vassal);
    const team = await tx.missionTeam.findFirstOrThrow({ where: { userId: vassal } });
    assert.deepEqual([team.teamId, team.Features, team.classId], [null, "", "lord"]);
    throw undo;
  }, { timeout: 60_000 }), undo);
  await prisma.$disconnect();
});
