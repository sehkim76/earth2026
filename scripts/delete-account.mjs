/**
 * 탈퇴를 요청한 이용자의 계정과 게임 기록을 지운다. 지운 자료는 되돌릴 수 없다.
 * 기본은 미리보기(아무것도 지우지 않음). 실제 삭제는 --apply. 지운 뒤 미리보기를 다시 돌려 모두 0인지 확인한다.
 *   node --import ./scripts/ts-ext-loader.mjs scripts/delete-account.mjs <닉네임 또는 userId>
 *   node --import ./scripts/ts-ext-loader.mjs scripts/delete-account.mjs <userId> --apply
 * DB는 .env.production 의 DATABASE_URL 을 쓴다.
 */
import { config } from "dotenv";
import { collect, deleteAccount } from "../src/lib/account-deletion.ts";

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

await main();
