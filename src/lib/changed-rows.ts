import { Prisma } from "@/generated/prisma/client";
import prisma from "@/lib/prismadb";
import type { Tx } from "@/lib/territory";

/** 서버 하나가 기억하는 조회 결과 수. 오래 안 쓴 것부터 버린다. */
const MAX_KEPT = 200;
const kept = new Map<string, { hash: string; rows: readonly unknown[] }>();

/**
 * 되풀이하는 조회의 전송량을 줄인다. DB가 결과의 지문을 비교해 지난번과 같으면 내용을 보내지 않고, 여기서는 기억해 둔 것을 준다.
 * 매번 DB에 묻기 때문에 낡은 값을 주지 않는다. 돌려준 줄은 함께 쓰므로 고치지 않는다.
 * query는 순서가 정해져 있어야 하고(ORDER BY), 날짜 칸은 글자로 온다.
 */
export async function changedRows<T>(db: Tx | typeof prisma, key: string, query: Prisma.Sql): Promise<readonly T[]> {
  const last = kept.get(key);
  const [found] = await db.$queryRaw<{ hash: string; body: string | null }[]>`
    SELECT hash, CASE WHEN hash = ${last?.hash ?? ""} THEN NULL ELSE body END AS body
    FROM (SELECT md5(body) AS hash, body FROM (SELECT coalesce(json_agg(r)::text, '[]') AS body FROM (${query}) r) b) h
  `;
  const rows = last && found.body === null ? last.rows : JSON.parse(found.body!) as unknown[];
  kept.delete(key);
  kept.set(key, { hash: found.hash, rows });
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  return rows as readonly T[];
}

export const castleEvents = (db: Tx | typeof prisma, missionKey: string): Promise<readonly { EventKey: string; string_param1: string | null }[]> =>
  changedRows(db, `castle-events:${missionKey}`, Prisma.sql`
    SELECT "EventKey", string_param1 FROM "ARMissionEvent" WHERE "ARMissionKey" = ${missionKey} AND "EventKey" LIKE 'castle-%' ORDER BY "EventKey", id`);

export const castleSpots = (missionKey: string): Promise<readonly { id: number; EventKey: string; locationname: string | null; location: string | null }[]> =>
  changedRows(prisma, `castle-spots:${missionKey}`, Prisma.sql`
    SELECT id, "EventKey", locationname, location FROM "ARMissionGPS" WHERE "ARMissionKey" = ${missionKey} AND "EventKey" LIKE 'castle-%' ORDER BY id`);
