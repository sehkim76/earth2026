import { signOut } from "next-auth/react";

export const pushSubscription = async (): Promise<PushSubscription | null> =>
  (await (await navigator.serviceWorker?.getRegistration("/sw.js"))?.pushManager?.getSubscription()) ?? null;

export const savePush = (method: "POST" | "DELETE", body: object): Promise<Response> =>
  fetch("/api/push", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** 로그아웃. 같은 기기를 다음에 쓰는 사람에게 내 공격 알림이 가지 않게 먼저 끊는다. */
export async function leave(callbackUrl: string): Promise<void> {
  try {
    const sub = await pushSubscription();
    // 브라우저 쪽을 끊으면 서버에 남은 줄은 다음에 보낼 때 지워진다
    if (sub) await Promise.all([sub.unsubscribe(), savePush("DELETE", { endpoint: sub.endpoint })]);
  } catch (error) {
    console.error("[push] 알림을 끊지 못했습니다", error);
  }
  await signOut({ callbackUrl });
}
