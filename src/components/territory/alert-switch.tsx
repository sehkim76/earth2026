"use client";

import { useEffect, useState, type ReactElement } from "react";
import { Bell } from "lucide-react";

import { SwitchMark } from "@/components/ui/game-ui";

type State = "loading" | "unsupported" | "blocked" | "off" | "on";

const save = (method: "POST" | "DELETE", body: object): Promise<Response> =>
  fetch("/api/push", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** 게임을 닫아 두어도 공격받으면 이 기기로 알린다 */
export function AlertSwitch(): ReactElement | null {
  const [state, setState] = useState<State>("loading");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const read = async (): Promise<State> => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
      if (Notification.permission === "denied") return "blocked";
      const sub = await (await navigator.serviceWorker.getRegistration("/sw.js"))?.pushManager.getSubscription();
      if (!sub) return "off";
      // 같은 기기에서 다른 계정으로 들어왔으면 지금 계정의 알림으로 바꾼다
      return (await save("POST", sub.toJSON())).ok ? "on" : "off";
    };
    read().catch((): State => "off").then((next) => { if (!cancelled) setState(next); });
    return () => { cancelled = true; };
  }, []);

  const toggle = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (state === "on") {
        const sub = await (await navigator.serviceWorker.getRegistration("/sw.js"))?.pushManager.getSubscription();
        if (sub) {
          const res = await save("DELETE", { endpoint: sub.endpoint });
          if (!res.ok) throw new Error();
          await sub.unsubscribe();
        }
        setState("off");
      } else if (await Notification.requestPermission() !== "granted") {
        if (Notification.permission === "denied") setState("blocked");
      } else {
        const { key } = await (await fetch("/api/push")).json() as { key: string };
        await navigator.serviceWorker.register("/sw.js");
        const registration = await navigator.serviceWorker.ready;
        // 서명 열쇠가 바뀌었으면 예전 연결로는 새로 만들 수 없다
        await (await registration.pushManager.getSubscription())?.unsubscribe();
        const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        if (!(await save("POST", sub.toJSON())).ok) throw new Error();
        setState("on");
      }
    } catch {
      setError("알림을 바꾸지 못했습니다. 다시 시도해 주세요.");
    }
    setBusy(false);
  };

  if (state === "loading") return null;
  if (state === "unsupported" || state === "blocked") {
    return <p className="gx-card flex items-center gap-2 px-3 py-2 text-base"><Bell aria-hidden="true" size={24} className="shrink-0" />
      {state === "blocked" ? "브라우저 설정에서 이 사이트의 알림을 허용하면 공격받을 때 알려 드립니다."
        : "아이폰은 공유 단추에서 “홈 화면에 추가”한 뒤 그 아이콘으로 열면 공격 알림을 켤 수 있습니다."}</p>;
  }
  return (
    <div>
      <button type="button" role="switch" aria-checked={state === "on"} disabled={busy} onClick={() => void toggle()} className="gx-card flex w-full items-center gap-2 px-3 py-2 text-left text-base">
        <Bell aria-hidden="true" size={24} className="shrink-0" />
        <span className="flex-1">공격 알림<span className="block text-sm text-[#7a5a34]">게임을 닫아 두어도 알려 드립니다</span></span>
        <SwitchMark on={state === "on"} />
      </button>
      {error ? <p role="alert" className="gx-lack mt-1 text-base">{error}</p> : null}
    </div>
  );
}
