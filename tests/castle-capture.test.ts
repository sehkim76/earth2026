// 원군이 있는 성을 빼앗기면 부대·명단·주인이 함께 바뀌어야 한다. 하나만 바뀌면 부대가 남의 성에 갇힌다.
// 실행: TEST_DATABASE_URL=postgresql://…@127.0.0.1:5432/이름 npm test (주소가 없으면 건너뛴다. 자료는 남기지 않는다.)
import assert from "node:assert/strict";
import { test } from "node:test";

const url = process.env.TEST_DATABASE_URL;

test("원군이 있는 성 함락", { skip: !url && "TEST_DATABASE_URL 없음" }, async () => {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(url!).hostname), "이 컴퓨터의 시험용 DB에서만 돌린다");
  process.env.DATABASE_URL = process.env.DIRECT_URL = url;
  const { default: prisma } = await import("@/lib/prismadb");
  const { conquerCastle, loadCastle, parseReinforcements, SEASON_ID } = await import("@/lib/territory");
  const { loadUnits } = await import("@/lib/units");
  const missionKey = "TEST_CAPTURE", castleKey = "castle-test-capture", home = { lat: 35.1, lon: 129.1 };
  const undo = new Error("undo");

  await assert.rejects(prisma.$transaction(async (tx) => {
    const unit = (id: string, key: string): object => ({ id, name: id, lat: 35, lon: 129, state: "garrisoned", hq: home, castleKey: key, reviveAt: null, lastMoveAt: 0, moveTarget: null });
    const units = { "test-owner": [unit("own", castleKey)], "test-attacker": [], "test-ally": [unit("sent", castleKey), unit("stay", "castle-test-other")] };
    for (const [userId, list] of Object.entries(units)) {
      await tx.missionUser.create({ data: { userId, password: "", nickname: userId, email: "", ARMissionKey: missionKey, data: { units: list } } });
    }
    const [mine, allied] = await Promise.all(["test-owner", "test-ally"].map((leaderUserId) =>
      tx.territoryNation.create({ data: { name: leaderUserId, leaderUserId, missionKey, seasonId: SEASON_ID } })));
    const kept = { castleKey: "castle-test-other", unitId: "stay", lenderUserId: "test-ally" };
    const { id } = await tx.territoryDiplomacy.create({ data: {
      missionKey, fromNationId: mine!.id, toNationId: allied!.id, type: "alliance", status: "active",
      payload: JSON.stringify({ reinforcements: [{ castleKey, unitId: "sent", lenderUserId: "test-ally" }, kept] }),
    } });
    await tx.aRMissionGPS.create({ data: { ARMissionKey: missionKey, EventKey: castleKey, location: "35.0,129.0", locationname: "시험 요새" } });
    await tx.aRMissionEvent.create({ data: {
      ARMissionKey: missionKey, EventKey: castleKey, string_param5: "", string_param6: "",
      string_param1: JSON.stringify({ owner: "test-owner", kind: "noble", dong: "1", hp: 1, maxHp: 1 }),
    } });

    const castle = await loadCastle(tx, castleKey, missionKey);
    await conquerCastle(tx, missionKey, castle!, "test-attacker");

    const where = async (userId: string): Promise<unknown> =>
      loadUnits((await tx.missionUser.findUniqueOrThrow({ where: { userId } })).data).map((u) => [u.id, u.state, u.castleKey, u.lat]);
    assert.equal((await loadCastle(tx, castleKey, missionKey))?.meta.owner, "test-attacker");
    assert.deepEqual(await where("test-owner"), [["own", "field", null, home.lat]]);
    assert.deepEqual(await where("test-ally"), [["sent", "field", null, home.lat], ["stay", "garrisoned", "castle-test-other", 35]]);
    assert.deepEqual(parseReinforcements((await tx.territoryDiplomacy.findUniqueOrThrow({ where: { id } })).payload), [kept]);
    throw undo;
  }, { timeout: 20_000 }), undo);
  await prisma.$disconnect();
});
