"use client";

import { useState, type ReactElement } from "react";
import { signOut } from "next-auth/react";

import { GameButton } from "@/components/ui/game-ui";

/** 설정의 탈퇴 칸. 닉네임을 그대로 적어야 지울 수 있다. */
export function AccountDeletion({ nickname }: { nickname: string }): ReactElement {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const remove = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/account", {
        method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nickname }),
      });
      if (!res.ok) throw new Error();
    } catch {
      setError("탈퇴하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
      setBusy(false);
      return;
    }
    // 이 기기에 남은 닉네임·기기 구분값·시작 위치도 함께 지운다.
    try { localStorage.clear(); sessionStorage.clear(); } catch {}
    await signOut({ callbackUrl: "/" });
  };

  return (
    <details className="mt-2 border-t border-[#d9b878] pt-2">
      <summary className="min-h-11 cursor-pointer py-2 text-[#c53a28]">탈퇴하기</summary>
      <form className="grid gap-2 pb-2" onSubmit={(event) => { event.preventDefault(); void remove(); }}>
        <p>성, 부대, 자원, 전투 기록과 로그인 연결이 모두 지워집니다. 내가 국왕이면 나라도 사라집니다. <b>되돌릴 수 없습니다.</b></p>
        <label htmlFor="delete-nickname">확인을 위해 닉네임 <b className="break-all">{nickname}</b>을(를) 적어 주세요.</label>
        <input id="delete-nickname" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)}
          className="min-h-12 w-full rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base" />
        <GameButton type="submit" tone="red" disabled={busy || !nickname || typed.trim() !== nickname}>{busy ? "지우는 중…" : "계정 지우기"}</GameButton>
        {error ? <p role="alert" className="gx-lack">{error}</p> : null}
      </form>
    </details>
  );
}
