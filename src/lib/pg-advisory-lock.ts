import { createHash } from "node:crypto";

type RawClient = {
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>;
};

/** Neon Postgres용 네임드 락. MySQL GET_LOCK 대체. 트랜잭션 종료 시 자동 해제된다. */
export const pgLockKey = (name: string): bigint => {
  const hex = createHash("sha1").update(name).digest("hex").slice(0, 15);
  return BigInt(`0x${hex}`);
};

export const acquirePgLock = async (tx: RawClient, name: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${pgLockKey(name)})`;
};

/** 여러 사람의 같은 종류 잠금을 늘 같은 순서로 잡는다. 서로 공격한 두 정산이 상대를 기다리다 막히지 않게 한다. */
export const acquireUserLocks = async (tx: RawClient, kind: "unit" | "city", userIds: ReadonlyArray<string | null>): Promise<void> => {
  const ids = [...new Set(userIds)].filter((id): id is string => !!id).sort();
  for (const id of ids) await acquirePgLock(tx, `${kind}:${id}`);
};
