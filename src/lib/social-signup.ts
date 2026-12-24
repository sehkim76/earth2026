import type prisma from "@/lib/prismadb";

type Db = Pick<typeof prisma, "missionUser" | "socialAccount">;

type NicknameOwner =
  | { result: "unique" | "duplicate" }
  | { result: "owned"; userId: string };

/** 예전 닉네임 계정은 마지막으로 접속한 기기에서, 아직 아무 로그인과도 이어지지 않았을 때만 이어받을 수 있다. */
export async function findNicknameOwner(db: Db, nickname: string, deviceId: string): Promise<NicknameOwner> {
  const users = await db.missionUser.findMany({
    where: { nickname },
    select: { userId: true, device_id: true },
  });
  if (users.length === 0) return { result: "unique" };

  const mine = deviceId ? users.find((user) => user.device_id === deviceId) : undefined;
  if (!mine || await db.socialAccount.findUnique({ where: { userId: mine.userId } })) {
    return { result: "duplicate" };
  }
  return { result: "owned", userId: mine.userId };
}
