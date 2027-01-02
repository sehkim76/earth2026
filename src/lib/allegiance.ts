// 계급 구조: 누가 누구의 신하인지 (서버 전용).
// 주군은 소속 줄(MissionTeam.Features)에 적고, 나라 사람은 주군이 따로 없으면 국왕의 신하로 본다.
import { Prisma } from "@/generated/prisma/client";
import { castleEvents, changedRows } from "@/lib/changed-rows";
import { approvedNation } from "@/lib/nations";
import { acquirePgLock, acquireUserLocks } from "@/lib/pg-advisory-lock";
import type prisma from "@/lib/prismadb";
import {
  cancelJoin, clearAllianceReinforcements, isJoinPending, lordOfTag, lordTag, parseCastleMeta, parseReinforcements, pendingTag, performJoin,
  SEASON_ID, type CastleClass, type LoadedCastle, type Tx,
} from "@/lib/territory";

type Db = Tx | typeof prisma;

export interface Allegiance {
  /** 신하 → 주군. 돌고 도는 관계는 없다. */
  lords: Map<string, string>;
  /** 나라 사람 → 그 나라와 국왕 */
  nations: Map<string, { id: string; leader: string }>;
  /** 다 지은, 주인 있는 성 */
  castles: { key: string; dong: string; owner: string }[];
}

export const proclamationLock = (missionKey: string): string => `proclamation:${missionKey}:${SEASON_ID}`;

export async function loadAllegiance(db: Db, missionKey: string): Promise<Allegiance> {
  const client = db as typeof prisma;
  const [teams, events, members] = await Promise.all([
    changedRows<{ userId: string | null; teamId: string | null; Features: string | null }>(db, `teams:${missionKey}`, Prisma.sql`
      SELECT "userId", "teamId", "Features" FROM "MissionTeam"
      WHERE "ARMissionKey" = ${missionKey} AND ("teamId" IS NOT NULL OR "Features" LIKE '%:%') ORDER BY id`),
    castleEvents(db, missionKey),
    client.territoryNationMember.findMany({
      where: { nation: approvedNation(missionKey) }, select: { userId: true, nationId: true, nation: { select: { leaderUserId: true } } },
    }),
  ]);
  const castles = events.flatMap(({ EventKey: key, string_param1 }) => {
    const meta = parseCastleMeta(string_param1);
    return key && meta?.owner && meta.status === "active" ? [{ key, dong: meta.dong, owner: meta.owner }] : [];
  });
  const ownerOf = new Map(castles.map(({ key, owner }) => [key, owner]));
  // 두 나라에 이름이 남은 예전 자료는 자기가 다스리는 나라를 따른다
  members.sort((a, b) => Number(a.userId === a.nation.leaderUserId) - Number(b.userId === b.nation.leaderUserId));
  const nations = new Map(members.map((m) => [m.userId, { id: m.nationId, leader: m.nation.leaderUserId }]));
  const lords = new Map<string, string>();
  for (const [id, { leader }] of nations) if (id !== leader) lords.set(id, leader);
  for (const { userId, teamId, Features } of teams) {
    if (!userId) continue;
    // 주군을 적기 전에 들어간 신하는 그 성의 주인을 섬긴다
    const lord = lordOfTag(Features) ?? (isJoinPending(Features) ? undefined : ownerOf.get(teamId ?? ""));
    const mine = nations.get(userId);
    if (!lord || lord === userId || mine?.leader === userId) continue;
    if (!mine || nations.get(lord)?.id === mine.id) lords.set(userId, lord);
  }
  // 예전 자료에는 서로가 서로의 신하인 사람이 있을 수 있다. 고리는 국왕에게 잇거나 끊는다.
  for (const id of [...lords.keys()]) {
    const seen = new Set<string>();
    let at = lords.get(id);
    while (at && at !== id && !seen.has(at)) { seen.add(at); at = lords.get(at); }
    if (at !== id) continue;
    const king = nations.get(id)?.leader;
    if (king) lords.set(id, king);
    else lords.delete(id);
  }
  return { lords, nations, castles };
}

/** 맨 위 주군. 섬기는 사람이 없으면 자기 자신이다. */
export function topLord({ lords }: Pick<Allegiance, "lords">, userId: string): string {
  let at = userId;
  for (let up = lords.get(at); up; up = lords.get(at)) at = up;
  return at;
}

/** 이 사람과 그 아래 신하 모두 (신하의 신하까지) */
export function household({ lords }: Pick<Allegiance, "lords">, userId: string): Set<string> {
  const group = new Set([userId]);
  // Set은 도는 동안 더한 사람도 이어서 돈다
  for (const id of group) for (const [vassal, lord] of lords) if (lord === id) group.add(vassal);
  return group;
}

/** 같은 주군 아래 있는 사람끼리는 싸우지 않는다 */
export async function isSameHousehold(db: Db, missionKey: string, a: string, b: string): Promise<boolean> {
  const bonds = await loadAllegiance(db, missionKey);
  return topLord(bonds, a) === topLord(bonds, b);
}

/** 나라나 주군이 바뀌기 전에 잡는 잠금: 국가 선포 → 동맹 → 부대. 성 잠금은 이 뒤에 잡는다. */
export async function lockAllegiance(tx: Tx, missionKey: string, userId: string): Promise<void> {
  await acquirePgLock(tx, proclamationLock(missionKey));
  const member = await tx.territoryNationMember.findFirst({ where: { userId, nation: approvedNation(missionKey) }, select: { nationId: true } });
  const lenders: string[] = [];
  for (const id of member ? await allianceIds(tx, member.nationId) : []) {
    await acquirePgLock(tx, `diplomacy:${id}`);
    const row = await tx.territoryDiplomacy.findUnique({ where: { id }, select: { payload: true } });
    lenders.push(...parseReinforcements(row?.payload).map((r) => r.lenderUserId));
  }
  await acquireUserLocks(tx, "unit", [userId, ...lenders]);
}

async function allianceIds(tx: Tx, nationId: string): Promise<string[]> {
  const rows = await tx.territoryDiplomacy.findMany({
    where: { type: "alliance", OR: [{ fromNationId: nationId }, { toNationId: nationId }] }, orderBy: { id: "asc" }, select: { id: true },
  });
  return rows.map(({ id }) => id);
}

/** 소속 줄에 주군을 적는다. 들어가 있는 성과 신청은 그대로 둔다. */
async function writeLord(tx: Tx, missionKey: string, userId: string, lordId: string): Promise<void> {
  const row = await tx.missionTeam.findFirst({ where: { userId }, select: { id: true, Features: true } });
  if (!row) await tx.missionTeam.create({ data: { ARMissionKey: missionKey, userId, teamId: null, Features: lordTag(lordId) } });
  else await tx.missionTeam.update({ where: { id: row.id }, data: { Features: isJoinPending(row.Features) ? pendingTag(parseInt(row.Features!.split(":")[1]!, 10), lordId) : lordTag(lordId) } });
}

/** 나라를 없앤다. 국왕을 바로 섬기던 사람들은 나라가 없어져도 그의 신하로 남는다. */
export async function endNation(tx: Tx, missionKey: string, bonds: Allegiance, nationId: string): Promise<void> {
  for (const [userId, nation] of bonds.nations) {
    if (nation.id === nationId && userId !== nation.leader) await writeLord(tx, missionKey, userId, bonds.lords.get(userId) ?? nation.leader);
  }
  for (const id of await allianceIds(tx, nationId)) await clearAllianceReinforcements(tx, id);
  await tx.territoryDeclaration.updateMany({ where: { nationId }, data: { nationId: null, status: "dissolved" } });
  await tx.territorySiege.deleteMany({ where: { missionKey, attackerNationId: nationId } });
  await tx.territoryNation.delete({ where: { id: nationId } });
}

/**
 * 주군이 바뀐 사람과 그 아래 신하들의 나라를 새 주군에 맞춘다 (lockAllegiance 뒤에 부른다).
 * lordId가 null이면 지금의 주군에게서 독립한다. bonds는 바뀌기 전의 관계다.
 */
export async function moveHousehold(tx: Tx, missionKey: string, bonds: Allegiance, userId: string, lordId: string | null): Promise<void> {
  const group = household(bonds, userId);
  if (lordId && group.has(lordId)) throw new Error("own_vassal");
  const mine = bonds.nations.get(userId);
  const target = lordId ? bonds.nations.get(lordId) : undefined;
  if (mine && mine.id === target?.id) return;
  if (mine?.leader === userId) await endNation(tx, missionKey, bonds, mine.id);
  else if (mine) {
    // 떠나는 사람이 보냈거나 받은 원군만 돌려보낸다
    const homes = new Set(bonds.castles.filter(({ owner }) => group.has(owner)).map(({ key }) => key));
    for (const id of await allianceIds(tx, mine.id)) await clearAllianceReinforcements(tx, id, (r) => group.has(r.lenderUserId) || homes.has(r.castleKey));
  }
  await tx.territoryNationMember.deleteMany({ where: { nation: { missionKey }, userId: { in: [...group] } } });
  if (target) await tx.territoryNationMember.createMany({ data: [...group].map((id) => ({ nationId: target.id, userId: id, role: "member" })), skipDuplicates: true });
}

/** 성을 거치지 않고 신하가 되거나(초대) 주군을 떠난다(독립). 다른 사람의 성에 든 소속과 신청은 푼다. */
export async function changeLord(tx: Tx, missionKey: string, bonds: Allegiance, userId: string, lordId: string | null): Promise<void> {
  await moveHousehold(tx, missionKey, bonds, userId, lordId);
  await cancelJoin(tx, userId);
  await tx.missionTeam.updateMany({ where: { userId }, data: { teamId: null, Features: "" } });
  if (lordId) await writeLord(tx, missionKey, userId, lordId);
}

/** 남의 성에 신하로 들어간다. 주군이 바뀌는 이적은 transfer, 국왕이 나라를 버리는 일은 abdicate로 뜻을 확인한다. */
export async function joinCastle(
  tx: Tx, missionKey: string, userId: string, klass: CastleClass, castle: LoadedCastle, consent: { transfer: boolean; abdicate: boolean },
): Promise<{ pending: boolean }> {
  const { owner } = castle.meta;
  if (!owner) throw new Error("no_owner");
  if (owner === userId) throw new Error("own_castle_membership");
  const bonds = await loadAllegiance(tx, missionKey);
  if (household(bonds, userId).has(owner)) throw new Error("own_vassal");
  if (bonds.nations.get(userId)?.leader === userId && !consent.abdicate) throw new Error("king_join");
  const row = await tx.missionTeam.findFirst({ where: { userId }, select: { teamId: true, Features: true } });
  // 섬기는 성. 주인이 사라진 성과, 예전에 성을 세우며 소속으로 남은 자기 성은 뺀다.
  const seat = row && !isJoinPending(row.Features) && bonds.castles.some(({ key, owner: held }) => key === row.teamId && held !== userId) ? row.teamId : null;
  const lord = bonds.lords.get(userId) ?? null;
  const from = seat ?? (lord && lord !== owner ? `lord:${lord}` : null);
  if (seat === castle.castleKey || (from && !consent.transfer)) throw new Error("already_member");
  // 다른 성의 답을 기다리고 있었으면 그 신청을 거두고 새로 신청한다
  await cancelJoin(tx, userId);
  const joined = await performJoin(tx, missionKey, userId, klass, castle, from, lord);
  if (!joined.pending) await moveHousehold(tx, missionKey, bonds, userId, owner);
  return joined;
}
