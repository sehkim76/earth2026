import type { Prisma } from "@/generated/prisma/client";
import { changeLord, endNation, household, loadAllegiance, lockAllegiance, proclamationLock } from "@/lib/allegiance";
import { toJsonObject } from "@/lib/battle-server";
import { FOUNDING_GOLD, FOUNDING_KEEP_LEVEL, parseCityState, settleCity } from "@/lib/city";
import { approvedNation, canInviteToNation, getMyNation } from "@/lib/nations";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import prisma from "@/lib/prismadb";
import { parseCastleMeta, SEASON_ID, spendInfluence, withNamedLock, type Tx } from "@/lib/territory";

export class DeclarationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** 나라를 세운다. 이 동에 신하가 아닌 다른 영주의 성이 없어야 한다. 남의 신하였다면 독립하고, 신하들은 모두 새 나라 사람이 된다. */
export async function proposeNation(userId: string, missionKey: string, castleKey: string, name: string): Promise<void> {
  await withNamedLock(proclamationLock(missionKey), async tx => {
    await lockAllegiance(tx, missionKey, userId);
    const bonds = await loadAllegiance(tx, missionKey);
    if (bonds.nations.get(userId)?.leader === userId) throw new DeclarationError(409, "이미 나라를 다스리고 있습니다.");
    const castle = bonds.castles.find(c => c.key === castleKey);
    if (castle?.owner !== userId) throw new DeclarationError(403, "자신이 보유한 성에서 선포할 수 있습니다.");
    const { dong } = castle;
    if (await tx.territoryDeclaration.findFirst({ where: { missionKey, seasonId: SEASON_ID, dong, status: "approved" }, select: { id: true } }))
      throw new DeclarationError(409, "이미 국가가 선포된 지역입니다.");
    const people = household(bonds, userId);
    const rivals = [...new Set(bonds.castles.filter(c => c.dong === dong && !people.has(c.owner)).map(c => c.owner))];
    if (rivals.length) {
      const names = (await tx.missionUser.findMany({ where: { userId: { in: rivals } }, select: { nickname: true }, take: 3 })).map(r => r.nickname).join(", ");
      throw new DeclarationError(409, `이 동네에 신하가 아닌 영주의 성이 있습니다 (${names}${rivals.length > 3 ? ` 외 ${rivals.length - 3}명` : ""}). 신하로 삼거나 성을 빼앗은 뒤 선포할 수 있습니다.`);
    }
    // 국호는 동이 바뀌어도 같은 미션에서만 유일하다.
    const duplicates = await tx.$queryRaw<{ taken: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM "TerritoryNation"
        WHERE "missionKey" = ${missionKey} AND lower(normalize(btrim(name), NFC)) = lower(normalize(btrim(${name}), NFC))
      ) AS taken
    `;
    if (duplicates[0]?.taken) throw new DeclarationError(409, "이 미션에서 이미 사용 중인 국호입니다. 다른 이름을 입력해 주세요.");
    const city = await tx.territoryCity.findUnique({ where: { userId }, select: { data: true } });
    const now = Date.now();
    if (settleCity(parseCityState(city?.data, now), now).state.buildings.keep < FOUNDING_KEEP_LEVEL)
      throw new DeclarationError(409, `본관을 Lv.${FOUNDING_KEEP_LEVEL}까지 올려야 나라를 세울 수 있습니다.`);
    if (!(await spendInfluence(tx, userId, FOUNDING_GOLD))) throw new DeclarationError(402, `나라를 세우려면 금 ${FOUNDING_GOLD.toLocaleString("ko-KR")}이 필요합니다.`);
    await changeLord(tx, missionKey, bonds, userId, null);
    const nation = await tx.territoryNation.create({ data: {
      name, leaderUserId: userId, missionKey, seasonId: SEASON_ID,
      members: { create: [...people].map(id => ({ userId: id, role: id === userId ? "leader" : "member" })) },
    } });
    await tx.territoryDeclaration.create({ data: { missionKey, seasonId: SEASON_ID, dong, castleKey, proposerId: userId, name, status: "approved", nationId: nation.id } });
  });
}

export async function dissolveNation(userId: string, missionKey: string, nationId: string): Promise<void> {
  await withNamedLock(proclamationLock(missionKey), async tx => {
    await lockAllegiance(tx, missionKey, userId);
    const bonds = await loadAllegiance(tx, missionKey);
    const mine = bonds.nations.get(userId);
    if (mine?.id !== nationId || mine.leader !== userId) throw new DeclarationError(403, "현재 자신이 다스리는 국가만 해체할 수 있습니다.");
    await endNation(tx, missionKey, bonds, nationId);
  });
}

const INVITE_MS = 7 * 86_400_000;
const INVITE_CAP = 5;

/** 받은 초대 (MissionUser.data.nationInvites). 7일이 지나면 사라진다. */
function readInvites(data: unknown): { nationId: string; at: number }[] {
  const raw = toJsonObject(data).nationInvites;
  return (Array.isArray(raw) ? raw as unknown as { nationId: string; at: number }[] : []).filter((invite) => invite.at > Date.now() - INVITE_MS);
}

const saveInvites = async (tx: Tx, userId: string, data: unknown, invites: { nationId: string; at: number }[]): Promise<void> => {
  await tx.missionUser.update({ where: { userId }, data: { data: { ...toJsonObject(data), nationInvites: invites } as unknown as Prisma.InputJsonObject } });
};

/** 국왕이 나라 없는 성주나 다른 나라 국왕을 신하로 초대한다. */
export async function inviteToNation(userId: string, missionKey: string, castleKey: string): Promise<void> {
  await withNamedLock(proclamationLock(missionKey), async tx => {
    const nation = await getMyNation(tx, userId, missionKey);
    if (nation?.myRole !== "leader") throw new DeclarationError(403, "국왕만 초대할 수 있습니다.");
    const castle = await tx.aRMissionEvent.findFirst({ where: { ARMissionKey: missionKey, EventKey: castleKey }, select: { string_param1: true } });
    const target = parseCastleMeta(castle?.string_param1)?.owner;
    if (!target || target === userId) throw new DeclarationError(404, "초대할 성주가 없습니다.");
    if (!canInviteToNation(nation, await getMyNation(tx, target, missionKey))) throw new DeclarationError(409, "이미 다른 국왕을 섬기는 영주입니다.");
    await acquirePgLock(tx, `unit:${target}`);
    const row = await tx.missionUser.findUniqueOrThrow({ where: { userId: target }, select: { data: true } });
    const invites = readInvites(row.data);
    if (invites.some((invite) => invite.nationId === nation.id)) throw new DeclarationError(409, "이미 초대했습니다. 답을 기다려 주세요.");
    await saveInvites(tx, target, row.data, [...invites, { nationId: nation.id, at: Date.now() }].slice(-INVITE_CAP));
  });
}

export async function answerInvite(userId: string, missionKey: string, nationId: string, consent: boolean): Promise<void> {
  await withNamedLock(proclamationLock(missionKey), async tx => {
    await lockAllegiance(tx, missionKey, userId);
    const row = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true } });
    const invites = readInvites(row.data);
    if (!invites.some((invite) => invite.nationId === nationId)) throw new DeclarationError(404, "이미 지난 초대입니다.");
    if (consent) {
      const nation = await tx.territoryNation.findFirst({ where: { ...approvedNation(missionKey), id: nationId }, select: { leaderUserId: true } });
      if (!nation) throw new DeclarationError(404, "사라진 나라입니다.");
      const bonds = await loadAllegiance(tx, missionKey);
      const mine = bonds.nations.get(userId);
      if (mine && mine.leader !== userId) throw new DeclarationError(409, "이미 다른 국왕을 섬기고 있습니다.");
      await changeLord(tx, missionKey, bonds, userId, nation.leaderUserId);
    }
    // 나라를 옮기며 원군이 돌아왔을 수 있어 다시 읽는다
    const { data } = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true } });
    await saveInvites(tx, userId, data, consent ? [] : invites.filter((invite) => invite.nationId !== nationId));
  });
}

/** 답을 기다리는 초대. 사라진 나라의 초대는 뺀다. */
export async function nationInvites(userId: string, missionKey: string): Promise<{ nationId: string; name: string }[]> {
  const row = await prisma.missionUser.findUnique({ where: { userId }, select: { data: true } });
  const ids = readInvites(row?.data).map((invite) => invite.nationId);
  if (!ids.length) return [];
  const nations = await prisma.territoryNation.findMany({ where: { ...approvedNation(missionKey), id: { in: ids } }, select: { id: true, name: true } });
  return nations.map(({ id, name }) => ({ nationId: id, name }));
}
