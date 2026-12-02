"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { pollActiveMap } from "@/lib/map-polling";

interface Proclamation {
  id: string;
  name: string;
  castleName: string;
  proposer: string;
  mine: boolean;
  status: "pending" | "approved" | "rejected";
  consent: boolean | null;
  deadline: number;
  agreed: number;
  total: number;
}

interface CouncilSnapshot {
  declarations: Proclamation[];
  nation: { id: string; name: string; myRole: string } | null;
}

export function useNationCouncil(enabled: boolean) {
  const [snapshot, setSnapshot] = useState<CouncilSnapshot | null>(null);
  const [loadError, setLoadError] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async (): Promise<void> => {
    if (!enabled) return;
    const seq = ++sequence.current;
    try {
      const res = await fetch("/api/nations", { cache: "no-store" });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (seq !== sequence.current) return;
      if (!Array.isArray(data.declarations)) throw new Error();
      setSnapshot({ declarations: data.declarations, nation: data.nation ?? null });
      setLoadError(false);
    } catch {
      if (seq === sequence.current) setLoadError(true);
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    const stopPolling = pollActiveMap(refresh, 15_000);
    return () => {
      sequence.current++;
      stopPolling();
    };
  }, [enabled, refresh]);
  const nation = snapshot?.nation;
  const title = nation ? (nation.myRole === "leader" ? "국왕" : "제후") : "부족장";
  return { snapshot, refresh, loadError, title };
}

export type NationCouncilState = ReturnType<typeof useNationCouncil>;

interface CouncilProps {
  council: NationCouncilState;
  castleKey: string | null;
}

const command = "joseon-command min-h-9 rounded-lg bg-[#263b31] px-3 text-sm font-bold text-[#fff4d8] disabled:opacity-50";

type CouncilAction =
  | { action: "vote"; id: string; consent: boolean }
  | { action: "propose"; castleKey: string; name: string }
  | { action: "dissolve"; nationId: string };

const successMessage = {
  vote: "응답을 기록했습니다.",
  propose: "선포를 접수했습니다.",
  dissolve: "국가를 해체했습니다.",
};

export function NationCouncil({ council, castleKey }: CouncilProps) {
  const panel = useRef<HTMLDialogElement>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState<"propose" | "dissolve" | null>(null);
  const [feedback, setFeedback] = useState("");
  const inFlight = useRef(false);
  const nation = council.snapshot?.nation;
  const isKing = nation?.myRole === "leader";
  const heading = isKing ? "국가 해체" : castleKey ? "국가 선포" : "국가 선포 소식";
  useEffect(() => {
    if (panelOpen && !panel.current?.open) panel.current?.showModal();
  }, [panelOpen]);
  const declarations = council.snapshot?.declarations.filter(p => !isKing || (p.status === "pending" && p.consent === null));
  const submit = async (body: CouncilAction): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback("");
    try {
      const response = await fetch("/api/nations", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.message || "요청을 처리하지 못했습니다.");
      if (body.action !== "vote") setFinished(body.action);
      setFeedback(successMessage[body.action]);
      window.dispatchEvent(new Event("nation-territory-changed"));
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "연결을 확인해 주세요.");
    } finally {
      await council.refresh();
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 border-t border-[#ae976a] pt-3">
      <button type="button" aria-haspopup="dialog" className={`${command} w-full`}
        onClick={() => { setName(""); setFeedback(""); setFinished(null); setPanelOpen(true); }}>
        {heading}
      </button>
      {panelOpen && <dialog ref={panel} aria-labelledby="city-council-heading" data-city-scroll
        className="fixed inset-0 m-auto max-h-[80dvh] w-[min(25rem,calc(100%_-_2rem))] overflow-y-auto overscroll-contain rounded-xl border-2 border-[#987847] bg-[#fff4da] p-4 text-[#342d21] shadow-xl backdrop:bg-black/45"
        onCancel={(event) => { if (inFlight.current) event.preventDefault(); }}
        onClose={() => setPanelOpen(false)}>
        <header className="mb-3 flex items-center justify-between gap-2 border-b border-[#c6ac77] pb-2">
          <h3 id="city-council-heading" className="city-sign-title font-black">{finished === "propose" ? "국가 선포" : finished === "dissolve" ? "국가 해체" : heading}</h3>
          <button type="button" className="joseon-button" disabled={busy} onClick={() => panel.current?.close()}>닫기</button>
        </header>
        {!finished && <>
          {!council.snapshot && !council.loadError && <p role="status">국가 소식을 불러오는 중…</p>}
          {council.snapshot && !castleKey && !nation && !declarations?.length && <p>아직 국가 선포 소식이 없습니다.</p>}
          {nation && <p className="mb-2 font-bold">{nation.name} · {council.title}</p>}
          {isKing && <>
            <p className="text-sm">국가를 해체하면 모든 구성원의 소속이 해제되고 지도에서 영토 표시가 사라집니다.</p>
            <button type="button" className={`${command} mt-2`} disabled={busy}
              onClick={() => void submit({ action: "dissolve", nationId: nation.id })}>국가 해체</button>
          </>}
          {council.loadError && <p role="status">소식을 불러오지 못했습니다. <button className="underline" onClick={() => void council.refresh()}>다시 불러오기</button></p>}
          {council.snapshot && !isKing && castleKey && <form className="grid gap-2" onSubmit={e => {
            e.preventDefault();
            void submit({ action: "propose", castleKey, name: name.trim() });
          }}>
            <label htmlFor="city-proclamation-name" className="text-sm font-bold">국호</label>
            <input id="city-proclamation-name" autoFocus required minLength={2} maxLength={30}
              className="w-full rounded-md border border-[#aa9062] bg-[#fffaf0] px-3 py-2"
              value={name} onChange={e => setName(e.target.value)} placeholder="국호 (2~30자)" />
            <p className="text-xs leading-5">이 동에 성이 있거나 마지막 게임 위치가 이 동인 플레이어에게 알립니다. 전원 동의 시 즉시 건국하며, 한 명이라도 반대하면 부결됩니다. 24시간이 지나면 동의한 사람만 참여합니다. 선포자는 국왕, 동의자는 제후가 되며 미응답자는 가입하지 않습니다.</p>
            <button type="submit" className={command} disabled={busy || name.trim().length < 2}>선포하기</button>
          </form>}
          {isKing && !!declarations?.length && <h4 className="mt-3 font-bold">다른 국가의 선포 알림</h4>}
          {declarations?.map(p => (
            <article key={p.id} className="mt-2 rounded-lg border border-[#aa9062] bg-[#fffaf0] px-3 py-2 text-sm">
              <div className="flex items-start justify-between gap-2"><strong className="break-all">{p.name}</strong><span className="shrink-0">{p.status === "pending" ? "동의 대기" : p.status === "approved" ? "건국 성립" : "부결"}</span></div>
              <p>{p.castleName} · 선포자 {p.proposer}</p>
              {p.status === "approved" && p.consent === null && <p>응답 기한 만료 · 미가입</p>}
              {p.status === "pending" && <p>응답 기한 {new Date(p.deadline).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>}
              {p.status === "pending" && <p className="mt-1">동의 {p.agreed} / {p.total}명{p.consent === true ? " · 내 동의 완료" : ""}</p>}
              {p.status === "pending" && p.consent === null && <div className="mt-2 flex gap-2">
                <button className={command} disabled={busy} onClick={() => void submit({ action: "vote", id: p.id, consent: true })}>동의</button>
                <button className="rounded-lg border border-[#90784e] px-3 font-bold" disabled={busy} onClick={() => void submit({ action: "vote", id: p.id, consent: false })}>반대</button>
              </div>}
            </article>
          ))}
        </>}
        {feedback && <p role="status" className="mt-2 text-sm font-bold">{feedback}</p>}
      </dialog>}
    </div>
  );
}
