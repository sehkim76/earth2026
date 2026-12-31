"use client";

import { useEffect, useState, type ReactElement } from "react";
import { Maximize, UserPlus } from "lucide-react";

import { CourtGraph } from "@/components/territory/court-graph";
import { DashboardIcon } from "@/components/territory/dashboard-icon";
import { CloseButton, GameButton, HelpTip } from "@/components/ui/game-ui";
import type { LordId } from "@/lib/lord-roster";

export interface CourtPerson {
  userId: string;
  nickname: string;
  title: string;
  lordId: string | null;
  castles: number;
  me: boolean;
  /** 고른 영주 그림 */
  lord: LordId;
}

/** 계급도: 맨 위 주군부터 신하의 신하까지 한눈에 본다 */
export function CourtSheet({ className, onClose }: { className: string; onClose: () => void }): ReactElement {
  const [court, setCourt] = useState<{ nation: string | null; home: string | null; people: CourtPerson[] } | null>(null);
  const [copied, setCopied] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [full, setFull] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/nations/court", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok || !Array.isArray(data.people)) throw new Error();
        if (!cancelled) { setCourt(data); setFailed(false); }
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [attempt]);

  /** 친구가 내 성 가까이에서 시작하는 주소를 보낸다 */
  const invite = async (): Promise<void> => {
    const url = `${window.location.origin}/${court?.home ? `?near=${encodeURIComponent(court.home)}` : ""}`;
    try {
      if (navigator.share) await navigator.share({ title: "Tribes", text: "우리 동네에 내 성이 있어. 옆에 성을 세워 봐!", url });
      else { await navigator.clipboard.writeText(url); setCopied("초대 주소를 복사했습니다. 친구에게 붙여 넣어 주세요."); }
    } catch (error) {
      // 보내기 창을 그냥 닫은 것은 실패가 아니다
      if ((error as Error).name !== "AbortError") setCopied(`이 주소를 보내 주세요: ${url}`);
    }
  };
  const people = court?.people ?? [];
  const branch = (lordId: string | null): ReactElement[] => people.filter((p) => p.lordId === lordId).map((p) => {
    const vassals = people.filter((v) => v.lordId === p.userId).length;
    return (
      <li key={p.userId}>
        <div data-on={p.me || undefined} aria-current={p.me || undefined} className="gx-card flex items-center gap-2 px-2 py-1.5">
          <DashboardIcon kind={p.title === "국왕" ? "king" : p.lordId ? "vassal" : "chief"} size={36} />
          <p className="min-w-0 flex-1 text-base">
            <span className="block truncate">{p.nickname}{p.me ? " (나)" : ""}</span>
            <span className="block text-sm text-[#7a5a34]">{p.title} · 성 {p.castles}곳{vassals ? ` · 신하 ${vassals}명` : ""}</span>
          </p>
        </div>
        {vassals ? <ul aria-label={`${p.nickname}의 신하`} className="ml-3 mt-1.5 grid gap-1.5 border-l-2 border-[#b98a45] pl-2">{branch(p.userId)}</ul> : null}
      </li>
    );
  });

  return (
    <div className={className} role="dialog" aria-labelledby="court-title">
      <header className="gx-title">
        <DashboardIcon kind="king" size={40} /><h2 id="court-title">계급도</h2>
        {people.length > 1 ? <span className="gx-pill px-2.5">{people.length}명</span> : null}
        <HelpTip>위에 있는 사람이 아래 사람의 주군입니다. 같은 계급도에 있는 사람끼리는 서로 공격하지 못합니다. 국왕이 다른 사람의 신하가 되면 나라는 사라지지만, 그의 신하들은 그대로 남아 함께 새 주군을 따릅니다.</HelpTip>
        <CloseButton onClick={onClose} />
      </header>
      {failed ? <p role="status" className="text-base">계급도를 불러오지 못했습니다. <GameButton size="sm" onClick={() => setAttempt((n) => n + 1)}>다시 불러오기</GameButton></p>
        : !court ? <p role="status" className="py-4 text-center text-base">불러오는 중…</p>
        : <>
          {court.nation ? <p className="mb-2 text-lg">{court.nation}</p> : null}
          <GameButton tone="gold" className="mb-2 w-full" onClick={() => setFull(true)}><Maximize aria-hidden="true" size={22} />전체화면 그래프로 보기</GameButton>
          {full ? <CourtGraph nation={court.nation} people={court.people} onClose={() => setFull(false)} /> : null}
          <ul className="grid gap-1.5">{branch(null)}</ul>
          <GameButton tone="blue" className="mt-2 w-full" icon={<UserPlus aria-hidden="true" size={22} />} onClick={() => void invite()}>친구 초대하기</GameButton>
          {copied ? <p role="status" className="mt-1 text-base [overflow-wrap:anywhere]">{copied}</p> : null}
          {people.length === 1 ? <p className="mt-2 text-base text-[#7a5a34]">아직 주군도 신하도 없습니다. 다른 영주의 요새 가까이 가서 신하가 되거나, 내 요새에 신하를 받을 수 있습니다.</p> : null}
        </>}
    </div>
  );
}
