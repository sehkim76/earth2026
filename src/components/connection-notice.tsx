"use client";

import { useSyncExternalStore, type ReactElement } from "react";
import { WifiOff } from "lucide-react";

import { connectionState, subscribeConnection } from "@/lib/connection";

/** 로그인이 풀렸거나 인터넷이 끊긴 것을 지도와 성 화면 위에 알린다. */
export function ConnectionNotice(): ReactElement | null {
  const state = useSyncExternalStore(subscribeConnection, connectionState, () => "ok" as const);
  if (state === "ok") return null;
  if (state === "offline") {
    return (
      <p role="status" className="gx-panel-dark pointer-events-none fixed top-[calc(env(safe-area-inset-top)+0.5rem)] left-1/2 z-[4000] flex w-max max-w-[90vw] -translate-x-1/2 items-center gap-2 px-4 py-2 text-base">
        <WifiOff aria-hidden="true" size={22} className="shrink-0 text-[#ff9d86]" />인터넷이 끊겼습니다. 다시 잇는 중…
      </p>
    );
  }
  return (
    <div className="fixed inset-0 z-[4000] grid place-items-center bg-black/60 p-4">
      <section role="alertdialog" aria-modal="true" aria-labelledby="login-expired-title" className="gx-panel grid w-full max-w-sm gap-3 p-4 text-center">
        <h2 id="login-expired-title" className="text-xl text-[#5a3110]">로그인이 풀렸습니다</h2>
        <p className="text-base">다시 로그인하면 하던 곳에서 이어집니다.</p>
        {/* 쿠키가 남으면 첫 화면이 다시 지도로 보내므로 지우고 간다 */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/api/auth/clear?next=/" className="gx-btn" data-size="lg">다시 로그인</a>
      </section>
    </div>
  );
}
