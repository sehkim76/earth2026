"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import { MessageCircle, Send } from "lucide-react";

import { CloseButton, GameButton, HelpTip } from "@/components/ui/game-ui";
import { cn } from "@/lib/utils";

interface ChatMessage { id: number; name: string; text: string; at: number; me: boolean }
interface ChatPage { room: string; people: number; messages: ChatMessage[]; message?: string }

const SEEN_KEY = "chat-seen";
const clock = new Intl.DateTimeFormat("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

const readSeen = (): number => { try { return Number(localStorage.getItem(SEEN_KEY)) || 0; } catch { return 0; } };
const writeSeen = (id: number): void => { try { localStorage.setItem(SEEN_KEY, String(Math.max(id, readSeen()))); } catch {} };

/** 대화창을 닫아 둔 동안 다른 사람이 말했는지 1분마다 본다 */
export function useUnreadChat(open: boolean): boolean {
  const [unread, setUnread] = useState(false);
  useEffect(() => {
    if (open) return;
    let cancelled = false;
    const check = async (): Promise<void> => {
      if (document.hidden) return;
      const res = await fetch(`/api/chat?after=${readSeen()}`, { cache: "no-store" }).catch(() => null);
      const page = res?.ok ? await res.json() as ChatPage : null;
      if (page && !cancelled) setUnread(page.messages.some((m) => !m.me));
    };
    void check();
    const timer = window.setInterval(() => void check(), 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [open]);
  return unread && !open;
}

/** 대화: 같은 계급도에 있는 사람끼리 이야기한다 */
export function ChatSheet({ className, onClose }: { className: string; onClose: () => void }): ReactElement {
  const [page, setPage] = useState<ChatPage | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLLIElement>(null);
  const last = useRef({ room: "", id: 0 });

  /** 새로 온 말만 뒤에 붙인다. 주군이 바뀌어 방이 달라지면 처음부터 다시 받는다. */
  const accept = useCallback((next: ChatPage): boolean => {
    const moved = last.current.room !== "" && last.current.room !== next.room;
    last.current = { room: next.room, id: moved ? 0 : Math.max(last.current.id, next.messages.at(-1)?.id ?? 0) };
    writeSeen(last.current.id);
    setPage((old) => moved || !old ? { ...next, messages: moved ? [] : next.messages }
      : { ...next, messages: [...old.messages, ...next.messages.filter((m) => m.id > (old.messages.at(-1)?.id ?? 0))] });
    return moved;
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const poll = async (): Promise<void> => {
      let wait = 4000;
      if (!document.hidden) {
        try {
          const res = await fetch(`/api/chat?after=${last.current.id}`, { cache: "no-store" });
          if (!res.ok) throw new Error();
          const next = await res.json() as ChatPage;
          if (cancelled) return;
          if (accept(next)) wait = 0;
          setError("");
        } catch {
          if (!cancelled) setError("대화를 불러오지 못했습니다. 다시 시도하는 중입니다.");
        }
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), wait);
    };
    void poll();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [accept]);

  const newest = page?.messages.at(-1)?.id;
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [newest]);

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/chat?after=${last.current.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
      const next = await res.json() as ChatPage;
      if (res.ok) { accept(next); setText(""); setError(""); } else setError(next.message ?? "보내지 못했습니다.");
    } catch {
      setError("보내지 못했습니다. 연결을 확인해 주세요.");
    }
    setBusy(false);
  };

  return (
    <div className={cn(className, "flex flex-col")} role="dialog" aria-labelledby="chat-title">
      <header className="gx-title">
        <MessageCircle aria-hidden="true" size={32} /><h2 id="chat-title">대화</h2>
        {page && page.people > 1 ? <span className="gx-pill px-2.5">{page.people}명</span> : null}
        <HelpTip>같은 계급도에 있는 주군과 신하끼리만 봅니다. 새로 들어온 사람도 지난 대화를 볼 수 있고, 30일이 지나면 지워집니다. 불편한 말은 소개와 문의 페이지의 이메일로 신고해 주세요.</HelpTip>
        <CloseButton onClick={onClose} />
      </header>
      {!page ? <p role="status" className="py-4 text-center text-base">{error || "불러오는 중…"}</p> : <>
        {page.people === 1 ? <p className="mb-2 text-base text-[#7a5a34]">아직 이야기할 사람이 없습니다. 주군이나 신하가 생기면 여기서 대화합니다.</p> : null}
        <ul aria-live="polite" className="grid min-h-0 flex-1 content-start gap-1.5 overflow-y-auto">
          {page.messages.map((m) => (
            <li key={m.id} className={cn("max-w-[85%]", m.me ? "justify-self-end text-right" : "justify-self-start")}>
              <span className="text-sm text-[#7a5a34]">{m.me ? "" : `${m.name} · `}{clock.format(m.at)}</span>
              <p data-on={m.me || undefined} className="gx-card w-fit whitespace-pre-wrap px-3 py-1.5 text-left text-base [overflow-wrap:anywhere]">{m.text}</p>
            </li>
          ))}
          <li ref={end} aria-hidden="true" />
        </ul>
        {error ? <p role="alert" className="gx-lack mt-1 text-base">{error}</p> : null}
        <form onSubmit={(event) => void send(event)} className="mt-2 flex gap-2">
          <input value={text} onChange={(event) => setText(event.target.value)} maxLength={300} disabled={page.people === 1} aria-label="할 말" placeholder="할 말" autoComplete="off"
            className="min-h-12 min-w-0 flex-1 rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base outline-none focus:border-[#e38a10]" />
          <GameButton type="submit" disabled={busy || !text.trim() || page.people === 1} icon={<Send aria-hidden="true" size={20} />}>보내기</GameButton>
        </form>
      </>}
    </div>
  );
}
