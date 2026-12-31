import { createECDH, hkdfSync } from "node:crypto";
import { sendNotification } from "web-push";

import prisma from "@/lib/prismadb";

/** 브라우저 회사들의 알림 서버. 화면이 보낸 주소로 서버가 요청하므로 이곳만 허락한다. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|[\w.-]+\.push\.services\.mozilla\.com|[\w.-]+\.push\.apple\.com|[\w.-]+\.notify\.windows\.com)$/;

export function isPushEndpoint(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.port && raw.length <= 1000 && PUSH_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

/** 알림 서명 열쇠. 로그인 비밀값에서 계산하므로 그 값을 바꾸면 이용자가 알림을 다시 켜야 한다. */
export function pushKeys(): { publicKey: string; privateKey: string } {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET 값이 없습니다.");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(hkdfSync("sha256", secret, "", "tribes web push", 32)));
  return { publicKey: ecdh.getPublicKey("base64url"), privateKey: ecdh.getPrivateKey("base64url") };
}

/** 이 사람이 알림을 켜 둔 모든 브라우저로 보낸다. 실패해도 게임은 계속된다. */
export async function sendPush(userId: string, message: { title: string; body: string; url: string }): Promise<void> {
  try {
    const targets = await prisma.territoryPush.findMany({ where: { userId } });
    if (!targets.length) return;
    const vapidDetails = { subject: "https://tribes.oceanwalk.kr", ...pushKeys() };
    await Promise.all(targets.map(async ({ endpoint, p256dh, auth }) => {
      try {
        await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify(message), { vapidDetails, TTL: 3600, urgency: "high", timeout: 3000 });
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        // 이용자가 알림을 끊었거나 브라우저를 지웠다
        if (status === 404 || status === 410) await prisma.territoryPush.deleteMany({ where: { endpoint } });
        else console.error("[push] send failed", status ?? (error as Error).message);
      }
    }));
  } catch (error) {
    console.error("[push] failed", error);
  }
}
