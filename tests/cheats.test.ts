// 화면을 거치지 않고 요청을 직접 보내도 규칙이 지켜져야 한다: 영주 순간이동과 동맹 한도.
// 실행: TEST_DATABASE_URL=postgresql://…@127.0.0.1:5432/이름 npm test (주소가 없으면 건너뛴다. 만든 자료는 끝나면 지운다.)
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

const url = process.env.TEST_DATABASE_URL;

test("영주 순간이동과 동맹 한도", { skip: !url && "TEST_DATABASE_URL 없음" }, async (t) => {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(url!).hostname), "이 컴퓨터의 시험용 DB에서만 돌린다");
  process.env.DATABASE_URL = process.env.DIRECT_URL = url;
  const { default: prisma } = await import("@/lib/prismadb");
  const { loadFerryNetwork } = await import("@/lib/ferries");
  const { haversineM, SEASON_ID } = await import("@/lib/territory");
  const { ALLIANCE_CAP, expiryFor } = await import("@/lib/nations");
  const { POST: payFare } = await import("@/app/api/units/fare/route");
  const { POST: saveLocation } = await import("@/app/api/player-location/route");
  const { POST: found } = await import("@/app/api/castles/route");
  const { POST: respond } = await import("@/app/api/diplomacy/respond/route");

  const missionKey = "TEST_CHEATS", home = { lat: 37.5665, lon: 126.978 };
  const ids = Array.from({ length: ALLIANCE_CAP + 2 }, (_, i) => `test-cheat-${i}`);
  const files = createServer((req, res) => {
    readFile(new URL(`../public${req.url}`, import.meta.url)).then((body) => res.end(body), () => res.writeHead(404).end());
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => files.once("listening", resolve));
  const origin = `http://127.0.0.1:${(files.address() as AddressInfo).port}`;
  const clean = async (): Promise<void> => {
    await prisma.territoryDiplomacy.deleteMany({ where: { missionKey } });
    await prisma.territoryDeclaration.deleteMany({ where: { missionKey } });
    await prisma.territoryNation.deleteMany({ where: { missionKey } });
    await prisma.missionTeam.deleteMany({ where: { userId: { in: ids } } });
    await prisma.missionUser.deleteMany({ where: { userId: { in: ids } } });
    await prisma.missionTable.deleteMany({ where: { ARMissionKey: missionKey } });
  };
  t.after(async () => {
    files.close();
    await clean();
    await prisma.$disconnect();
  });
  await clean();
  const post = async (route: (request: Request) => Promise<Response>, body: object): Promise<number> =>
    (await route(new Request(origin, { method: "POST", body: JSON.stringify(body) }))).status;

  await prisma.missionTable.create({ data: { ARMissionKey: missionKey, hasTerritory: true } as never });
  await prisma.missionUser.createMany({ data: ids.map((userId) => ({ userId, password: "", nickname: userId, email: "", ARMissionKey: missionKey, score: 100_000, ...home, location_updated_at: new Date() })) });
  const me = ids[0]!;
  process.env.TEST_USER = me;
  const team = await prisma.missionTeam.create({ data: { ARMissionKey: missionKey, userId: me, teamId: null, classId: "noble", Features: "" } });

  // 성을 가져 본 영주는 성을 모두 잃어도 멀리 뛰지 못한다
  const port = (await loadFerryNetwork(origin))!;
  const from = [...port.crossings].find(([id, to]) => to.size > 0 && haversineM(home.lat, home.lon, port.ports[id]!.lat, port.ports[id]!.lon) > 100_000)![0];
  const to = [...port.crossings.get(from)!.keys()][0]!;
  const spot = (id: number): { lat: number; lon: number } => ({ lat: port.ports[id]!.lat, lon: port.ports[id]!.lon });
  const voyage = { walks: [[spot(from)], [spot(to)]], rides: [[from, to]] };
  assert.equal(await post(saveLocation, spot(from)), 409);
  assert.equal(await post(found, { dongCode: "x", name: "먼 성", ...spot(from) }), 409, "영주가 없는 곳에는 본거지를 세울 수 없다");
  assert.equal(await post(payFare, { voyage }), 409, "영주가 없는 항구에서는 배를 탈 수 없다");
  assert.equal(await post(saveLocation, spot(from)), 409);
  // 정말 그 항구에 있으면 탄다
  await prisma.missionUser.update({ where: { userId: me }, data: { ...spot(from), location_updated_at: new Date() } });
  assert.equal(await post(payFare, { voyage }), 200);
  // 아직 성이 없던 새 영주는 시작 동네를 바꿀 수 있다
  await prisma.missionUser.update({ where: { userId: me }, data: { ...home, location_updated_at: new Date(), data: {} } });
  await prisma.missionTeam.update({ where: { id: team.id }, data: { classId: "commoner" } });
  assert.equal(await post(saveLocation, spot(from)), 200);

  // 여러 나라의 제안을 한꺼번에 받아들여도 동맹은 한도까지만 맺어진다
  const nations: string[] = [];
  for (const userId of ids) {
    const { id } = await prisma.territoryNation.create({ data: { name: userId, leaderUserId: userId, missionKey, seasonId: SEASON_ID, members: { create: { userId, role: "leader" } } } });
    await prisma.territoryDeclaration.create({ data: { missionKey, seasonId: SEASON_ID, dong: userId, castleKey: userId, proposerId: userId, name: userId, status: "approved", nationId: id } });
    nations.push(id);
  }
  const offers = await Promise.all(nations.slice(1).map((fromNationId) =>
    prisma.territoryDiplomacy.create({ data: { missionKey, fromNationId, toNationId: nations[0]!, type: "alliance", status: "pending", expiresAt: expiryFor("alliance") } })));
  const answers = await Promise.all(offers.map(({ id }) => post(respond, { diplomacyId: id, accept: true })));
  assert.equal(answers.filter((status) => status === 200).length, ALLIANCE_CAP);
  assert.equal(await prisma.territoryDiplomacy.count({ where: { missionKey, status: "active", expiresAt: null } }), ALLIANCE_CAP, "맺은 동맹에는 기한이 없다");
});
