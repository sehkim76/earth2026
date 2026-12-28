// 이메일·비밀번호 로그인 (서버 전용). SocialAccount에 `email:주소`로 이어 두고, 비밀번호 해시는 MissionUser.password에 둔다.
// 저장 형식: scrypt:소금:해시:연속 실패 수:잠긴 시각(ms). 구글·카카오 계정의 password는 이 형식이 아니라 로그인에 쓸 수 없다.

import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

import prisma from "@/lib/prismadb";

export const EMAIL_PROVIDER = "email";

const MAX_FAILURES = 10;
const LOCK_MS = 10 * 60_000;
const HASH_BYTES = 32;
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

const digest = (password: string, salt: string): Promise<Buffer> =>
  new Promise((resolve, reject) => scrypt(password, salt, HASH_BYTES, COST, (error, key) => (error ? reject(error) : resolve(key))));

const isHash = (stored: string): boolean => /^scrypt:[0-9a-f]{32}:[0-9a-f]{64}(:|$)/.test(stored);
/** 실패 기록을 뺀 비밀번호 부분 */
const hashPart = (stored: string): string => stored.split(":", 3).join(":");

/**
 * 로그인 표가 이 계정의 비밀번호로 만들어졌는지. 이메일 주인을 확인하지 않으므로,
 * 같은 이메일로 가입하다 만 사람이 나중에 만들어진 남의 계정에 들어가지 못하게 막는다.
 */
export const isSamePassword = (stored: string, passwordHash: string | undefined): boolean =>
  passwordHash !== undefined && isHash(passwordHash) && hashPart(stored) === hashPart(passwordHash);

/** 가입이면 새 비밀번호 해시를, 로그인이면 맞는 비밀번호인지 확인해 저장된 해시를 돌려준다. 규칙에 걸리면 그 이름으로 Error를 던진다. */
export async function checkEmailLogin(input: { email?: unknown; password?: unknown; mode?: unknown }, now: number = Date.now()): Promise<{ id: string; passwordHash: string }> {
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("email");
  if (password.length < 8 || password.length > 100) throw new Error("password");
  const link = await prisma.socialAccount.findUnique({ where: { id: `${EMAIL_PROVIDER}:${email}` } });

  if (input.mode === "signup") {
    if (link) throw new Error("taken");
    const salt = randomBytes(16).toString("hex");
    return { id: email, passwordHash: `scrypt:${salt}:${(await digest(password, salt)).toString("hex")}` };
  }

  const user = link && await prisma.missionUser.findUnique({ where: { userId: link.userId }, select: { userId: true, password: true } });
  if (!user || !isHash(user.password)) {
    // 답이 빨리 오는 것만으로 없는 이메일임을 알 수 없게 같은 계산을 한다
    await digest(password, "none");
    throw new Error("wrong");
  }
  const [, salt, hash, failures, lockedUntil] = user.password.split(":");
  if (Number(lockedUntil ?? 0) > now) throw new Error("locked");
  // 맞춰 보기 전에 실패로 먼저 적어, 여러 요청을 한꺼번에 보내도 횟수를 넘기지 못하게 한다
  const count = (Number(lockedUntil ?? 0) ? 0 : Number(failures ?? 0)) + 1;
  const passwordHash = hashPart(user.password);
  const tried = `${passwordHash}:${count}:${count >= MAX_FAILURES ? now + LOCK_MS : 0}`;
  const claimed = await prisma.missionUser.updateMany({ where: { userId: user.userId, password: user.password }, data: { password: tried } });
  if (claimed.count !== 1) throw new Error("busy");
  if (!timingSafeEqual(await digest(password, salt), Buffer.from(hash, "hex"))) throw new Error("wrong");
  await prisma.missionUser.updateMany({ where: { userId: user.userId, password: tried }, data: { password: passwordHash } });
  return { id: email, passwordHash };
}
