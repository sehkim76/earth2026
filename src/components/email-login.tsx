"use client";

import { useState, type FormEvent, type ReactElement } from "react";
import { signIn } from "next-auth/react";

import { GameButton } from "@/components/ui/game-ui";

const MESSAGES: Record<string, string> = {
  email: "이메일 주소를 다시 확인해 주세요.",
  password: "비밀번호는 8자 이상 100자 이하로 적어 주세요.",
  taken: "이미 가입된 이메일이에요. 로그인해 주세요.",
  wrong: "이메일이나 비밀번호가 맞지 않아요.",
  locked: "여러 번 틀려서 잠시 잠겼어요. 10분 뒤에 다시 해 주세요.",
};
const INPUT = "min-h-14 w-full rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-4 text-lg text-[#43290f] outline-none focus:border-[#e38a10]";

/** 이메일·비밀번호 로그인과 가입. 가입은 여기서 이메일을 정한 뒤 영주 만들기 화면으로 이어진다. */
export function EmailLogin(): ReactElement {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isSignup = mode === "signup";

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    if (isSignup && password !== form.get("password2")) {
      setError("두 비밀번호가 서로 달라요.");
      return;
    }
    setError("");
    setBusy(true);
    try {
      const result = await signIn("email", { redirect: false, email: String(form.get("email")), password, mode });
      if (result?.ok && !result.error) {
        // 서버가 로그인 상태에 맞는 화면(지도 또는 영주 만들기)을 다시 고르게 한다. 지난 오류 표시는 뺀다.
        const next = new URL(window.location.href);
        next.searchParams.delete("error");
        window.location.replace(next);
        return;
      }
      setError(MESSAGES[result?.error ?? ""] ?? "로그인하지 못했어요. 다시 시도해 주세요.");
    } catch {
      setError("연결이 끊겼어요. 다시 시도해 주세요.");
    }
    setBusy(false);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-2 border-t border-[#d9b878] pt-3">
      <input name="email" type="email" required maxLength={200} autoComplete="email" aria-label="이메일" placeholder="이메일" className={INPUT} />
      <input name="password" type="password" required minLength={8} maxLength={100} autoComplete={isSignup ? "new-password" : "current-password"} aria-label="비밀번호" placeholder="비밀번호 (8자 이상)" className={INPUT} />
      {isSignup ? <>
        <input name="password2" type="password" required maxLength={100} autoComplete="new-password" aria-label="비밀번호 확인" placeholder="비밀번호 한 번 더" className={INPUT} />
        <p className="text-center text-base text-[#7a5a34]">비밀번호를 잊으면 되찾을 수 없으니 꼭 적어 두세요.</p>
      </> : null}
      {error ? <p role="alert" className="gx-lack text-center text-base">{error}</p> : null}
      <GameButton type="submit" size="lg" disabled={busy} className="w-full">{busy ? "확인하는 중…" : isSignup ? "이메일로 가입하기" : "로그인"}</GameButton>
      <button type="button" onClick={() => { setMode(isSignup ? "login" : "signup"); setError(""); }} className="min-h-11 text-base underline">
        {isSignup ? "이미 가입했어요 · 로그인" : "처음이에요 · 이메일로 가입"}
      </button>
    </form>
  );
}
