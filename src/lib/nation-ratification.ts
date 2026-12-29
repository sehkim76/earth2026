import { FOUNDING_GOLD } from "@/lib/city";
import prisma from "@/lib/prismadb";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import type { Tx } from "@/lib/territory";
import { scheduleDeclarationDeadline } from "@/lib/nation-vote-schedule";

export const VOTING_PERIOD_MS = 24 * 60 * 60 * 1000;
export const votingClosed = (createdAt: Date): boolean => Date.now() >= createdAt.getTime() + VOTING_PERIOD_MS;
export const proclamationLock = (missionKey: string, seasonId: number): string => `proclamation:${missionKey}:${seasonId}`;

export async function hasFoundedNation(tx: Tx, missionKey: string, seasonId: number, proposerId: string): Promise<boolean> {
  return !!await tx.territoryDeclaration.findFirst({
    where: { missionKey, seasonId, proposerId, status: "approved", nationId: { not: null } },
    select: { id: true },
  });
}

/** 부결된 선포에 낸 금을 돌려준다 */
export async function refundFounding(tx: Tx, proposerId: string, count = 1): Promise<void> {
  if (count > 0) await tx.missionUser.updateMany({ where: { userId: proposerId }, data: { score: { increment: FOUNDING_GOLD * count } } });
}

export async function ratify(tx: Tx, id: string): Promise<void> {
  const proposal = await tx.territoryDeclaration.findUniqueOrThrow({
    where: { id }, include: { votes: true },
  });
  if (proposal.status !== "pending" || proposal.votes.some(v => v.consent === false)) return;
  const consenting = proposal.votes.filter(v => v.consent === true);
  if (consenting.length !== proposal.votes.length && !votingClosed(proposal.createdAt)) return;
  if (await hasFoundedNation(tx, proposal.missionKey, proposal.seasonId, proposal.proposerId)) {
    await tx.territoryDeclaration.update({ where: { id }, data: { status: "rejected" } });
    await refundFounding(tx, proposal.proposerId);
    return;
  }
  const nation = await tx.territoryNation.create({
    data: {
      name: proposal.name, leaderUserId: proposal.proposerId,
      missionKey: proposal.missionKey, seasonId: proposal.seasonId,
      members: { create: consenting.map(v => ({
        userId: v.userId, role: v.userId === proposal.proposerId ? "leader" : "member",
      })) },
    },
  });
  await tx.territoryDeclaration.update({ where: { id }, data: { nationId: nation.id, status: "approved" } });
  const dropped = await tx.territoryDeclaration.updateMany({
    where: { missionKey: proposal.missionKey, seasonId: proposal.seasonId, proposerId: proposal.proposerId, status: "pending" },
    data: { status: "rejected" },
  });
  await refundFounding(tx, proposal.proposerId, dropped.count);
}

/** 무접속 중에도 만료를 정산한다. 중복 실행과 마감 직전 투표는 같은 잠금으로 직렬화한다. */
export async function settleExpiredDeclarations(missionKey?: string): Promise<void> {
  const due = await prisma.territoryDeclaration.findMany({
    where: { missionKey, status: "pending", createdAt: { lte: new Date(Date.now() - VOTING_PERIOD_MS) } },
    select: { id: true, missionKey: true, seasonId: true },
    orderBy: { createdAt: "asc" },
  });
  for (const row of due) {
    await prisma.$transaction(async tx => {
      await acquirePgLock(tx, proclamationLock(row.missionKey, row.seasonId));
      await ratify(tx, row.id);
    }, { timeout: 20000 });
  }
}

/**
 * 마감 예약(EventBridge Scheduler)이 부르는 정산 함수.
 * 다음으로 마감될 선포도 예약해 둔다: 예약이 빠진 선포(배포 전 선포 등)가 있어도 마감 순서대로 이어진다.
 * 마감이 아직 남은 선포만 예약하므로 같은 선포를 되풀이해 부르지 않는다.
 */
export async function handler(_event: unknown, context?: { invokedFunctionArn?: string }): Promise<void> {
  await settleExpiredDeclarations();
  const next = await prisma.territoryDeclaration.findFirst({
    where: { status: "pending", createdAt: { gt: new Date(Date.now() - VOTING_PERIOD_MS) } },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  if (next) {
    await scheduleDeclarationDeadline(next.id, next.createdAt.getTime() + VOTING_PERIOD_MS, context?.invokedFunctionArn)
      .catch((error: unknown) => console.error("[nations] next deadline schedule failed", error));
  }
}
