// 배에 탄 영주는 싸울 수 없고, 공격한 사람이 떠나도 수비한 사람은 결과를 받고, 시작한 전투는 다시 할 수 없다.
// 실행: TEST_DATABASE_URL=postgresql://…@127.0.0.1:5432/이름 npm test (주소가 없으면 건너뛴다. 만든 자료는 끝나면 지운다.)
import assert from "node:assert/strict";
import { test } from "node:test";

const url = process.env.TEST_DATABASE_URL;

test("탑승 중인 영주와 떠난 공격자", { skip: !url && "TEST_DATABASE_URL 없음" }, async (t) => {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(url!).hostname), "이 컴퓨터의 시험용 DB에서만 돌린다");
  process.env.DATABASE_URL = process.env.DIRECT_URL = url;
  const { default: prisma } = await import("@/lib/prismadb");
  const { resolveCommander } = await import("@/lib/battle-server");
  const { buildArmy } = await import("@/lib/mass-battle/armies");
  const { FORMATION_KEYS } = await import("@/lib/mass-battle/sim");
  const { markEncounterBegun, readMassEncounter, settleAttacksOn } = await import("@/lib/mass-battle/server");

  const now = Date.now(), minute = 60_000;
  const lord = { nickname: "영주", lat: 35, lon: 129, updatedAt: now };
  const riding = (departAt: number, arriveAt: number): object => ({ lordVoyage: {
    fromLat: 35, fromLon: 129, lat: 36, lon: 129, startedAt: now - 60 * minute, endsAt: now + 60 * minute, via: null, path: null,
    rides: [{ ship: "배", from: "가", to: "나", startM: 0, endM: 1000, dockAt: departAt, departAt, arriveAt }],
  } });
  assert.throws(() => resolveCommander(riding(now - minute, now + minute) as never, "lord", lord, now), { code: "aboard" });
  assert.equal(resolveCommander(riding(now + minute, now + 2 * minute) as never, "lord", lord, now).id, "lord", "아직 타지 않았다");
  assert.equal(resolveCommander(riding(now - 2 * minute, now - minute) as never, "lord", lord, now).id, "lord", "이미 내렸다");

  const missionKey = "TEST_BATTLE", owner = "test-battle-owner";
  const attackers = ["done", "waiting", "unbegun"].map((name) => `test-battle-${name}`);
  const users = { userId: { in: [owner, ...attackers] } };
  const clean = async (): Promise<void> => {
    await prisma.territoryEncounter.deleteMany({ where: users });
    await prisma.territorySeasonRecord.deleteMany({ where: users });
    await prisma.territoryCity.deleteMany({ where: users });
    await prisma.missionUser.deleteMany({ where: users });
  };
  t.after(async () => { await clean(); await prisma.$disconnect(); });
  await clean();
  await prisma.missionUser.createMany({ data: [owner, ...attackers].map((userId) => ({ userId, password: "", nickname: userId, email: "", ARMissionKey: missionKey, score: 0, data: {} })) });
  const army = buildArmy([{ commanderId: "lord", name: "영주", kind: "lord", level: 1, troops: null, mult: null }], 1);
  for (const userId of attackers) {
    await prisma.territoryEncounter.create({ data: { userId, missionKey, battleId: userId, state: JSON.parse(JSON.stringify({
      v: 2, requestId: "", createdAt: now, result: null,
      expiresAt: userId.endsWith("waiting") ? now + 10 * minute : now - minute,
      ...(userId.endsWith("unbegun") ? {} : { begun: true, begunAt: now - 10 * minute }),
      spec: { seed: 1, walls: null, armies: [army.army, army.army] },
      setup: {
        target: { type: "lord", targetId: "lord", targetOwnerId: owner }, defenderName: "영주", tier: null, home: false, reinforced: [],
        resolved: [{ kind: "lord", name: "영주", level: 1, commanderId: "lord" }], sources: [army.sources, army.sources],
        defOwner: owner, defLead: "lord",
      },
    })) } });
  }
  await settleAttacksOn(owner, missionKey);
  await settleAttacksOn(owner, missionKey);
  const settled = await prisma.territoryEncounter.findMany({ where: users, select: { userId: true, state: true } });
  assert.deepEqual(settled.filter(({ state }) => (state as { result: unknown }).result).map(({ userId }) => userId), ["test-battle-done"], "시작했고 기한이 지난 전투만 끝낸다");
  const { data } = await prisma.missionUser.findUniqueOrThrow({ where: { userId: owner }, select: { data: true } });
  assert.equal((data as { commanders?: { lord?: { battles: number } } }).commanders?.lord?.battles, 1, "수비한 영주의 전적에 한 번만 남는다");

  const picked = FORMATION_KEYS.find((key) => key !== army.army.formation)!;
  // 준비 화면에서 기한을 다 보내고 시작해도 싸우는 도중에 정산하지 않는다
  const begun = await markEncounterBegun("test-battle-unbegun", missionKey, "test-battle-unbegun", "screen-1", picked);
  await settleAttacksOn(owner, missionKey);
  const { state } = await prisma.territoryEncounter.findUniqueOrThrow({ where: { userId: "test-battle-unbegun" }, select: { state: true } });
  assert.equal((state as { result: unknown }).result, null, "방금 시작한 전투는 아직 끝나지 않는다");

  // 시작했다는 답을 받지 못해 같은 화면에서 다시 누르면 같은 전투를 잇는다
  const again = await markEncounterBegun("test-battle-unbegun", missionKey, "test-battle-unbegun", "screen-1");
  assert.equal(again.result, null, "같은 화면의 재시도는 전투를 끝내지 않는다");
  assert.equal(again.spec.seed, begun.spec.seed, "같은 운으로 싸운다");

  // 지는 싸움을 새로고침하거나 다른 탭에서 시작해 같은 운으로 다시 할 수 없다
  assert.equal((await readMassEncounter("test-battle-waiting", missionKey, "test-battle-waiting")).result?.auto, true, "다시 연 전투는 자동 전투로 끝난다");
  const twice = (await markEncounterBegun("test-battle-unbegun", missionKey, "test-battle-unbegun", "screen-2")).result;
  assert.equal(twice?.auto, true, "두 번 시작한 전투는 자동 전투로 끝난다");
  assert.equal(twice?.formation, picked, "자동 전투도 고른 진형으로 싸운다");
});
