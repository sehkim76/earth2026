"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { DashboardIcon } from "@/components/territory/dashboard-icon";
import { NationDiplomacy } from "@/components/territory/nation-diplomacy";
import { CloseButton, GameBar, GameButton, HelpTip } from "@/components/ui/game-ui";
import { FOUNDING_GOLD, FOUNDING_KEEP_LEVEL } from "@/lib/city";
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
  /** 국왕이 답해야 할 외교 제안 수 */
  proposals: number;
  /** 우리가 보낸 제안에 온 답 (오래된 것부터) */
  /** 우리 나라로 오라는 다른 국왕의 초대 */
  invites: { nationId: string; name: string }[];
  diplomacyNews: { type: string; accepted: boolean; at: number; nation: string }[];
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
      setSnapshot({ declarations: data.declarations, nation: data.nation ?? null, proposals: Number(data.proposals) || 0, invites: Array.isArray(data.invites) ? data.invites : [], diplomacyNews: Array.isArray(data.diplomacyNews) ? data.diplomacyNews : [] });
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
  onAllyCastle: (nationId: string) => void;
  council: NationCouncilState;
  castleKey: string | null;
}

type CouncilAction =
  | { action: "vote"; id: string; consent: boolean }
  | { action: "propose"; castleKey: string; name: string }
  | { action: "answerInvite"; nationId: string; consent: boolean }
  | { action: "dissolve"; nationId: string };

const successMessage = {
  vote: "응답을 기록했습니다.",
  propose: "선포했습니다. 이웃 모두가 동의하면 나라가 섭니다. 부결되면 금을 돌려받습니다.",
  answerInvite: "답을 보냈습니다.",
  dissolve: "국가를 해체했습니다.",
};

export function NationCouncil({ council, castleKey, onAllyCastle }: CouncilProps) {
  const panel = useRef<HTMLDialogElement>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState<"propose" | "dissolve" | null>(null);
  const [feedback, setFeedback] = useState("");
  const inFlight = useRef(false);
  const nation = council.snapshot?.nation;
  const isKing = nation?.myRole === "leader";
  const heading = isKing ? "국가 운영" : castleKey ? "국가 선포" : "국가 선포 소식";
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
      if (body.action === "propose" || body.action === "dissolve") setFinished(body.action);
      setFeedback(body.action === "propose" && data.founded ? `건국! ${body.name}의 국왕이 되었습니다.` : successMessage[body.action]);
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
    <div className="mt-2">
      <GameButton tone="gold" aria-haspopup="dialog" className="w-full"
        onClick={() => { setName(""); setFeedback(""); setFinished(null); setPanelOpen(true); }}>
        <DashboardIcon kind="king" size={32} />{heading}{council.snapshot?.proposals ? ` · 외교 제안 ${council.snapshot.proposals}` : council.snapshot?.invites.length ? " · 초대 도착" : ""}
      </GameButton>
      {panelOpen && <dialog ref={panel} aria-labelledby="city-council-heading" data-city-scroll
        className="gx-panel fixed inset-0 m-auto max-h-[80dvh] w-[min(25rem,calc(100%_-_2rem))] overflow-y-auto overscroll-contain p-4 backdrop:bg-black/60"
        onCancel={(event) => { if (inFlight.current) event.preventDefault(); }}
        onClose={() => setPanelOpen(false)}>
        <header className="gx-title">
          <DashboardIcon kind="king" size={44} />
          <h3 id="city-council-heading">{finished === "propose" ? "국가 선포" : finished === "dissolve" ? "국가 해체" : heading}</h3>
          {!isKing && castleKey && !finished ? <HelpTip>이 동네의 플레이어에게 알려 모두 동의하면 나라를 세웁니다. 한 명이라도 반대하면 부결됩니다. 24시간이 지나면 동의한 사람만 참여합니다. 선포한 사람이 국왕, 동의한 사람이 제후가 되고, 답하지 않은 사람은 가입하지 않습니다.</HelpTip> : null}
          <CloseButton disabled={busy} onClick={() => panel.current?.close()} />
        </header>
        {!finished && <>
          {!council.snapshot && !council.loadError && <p role="status">국가 소식을 불러오는 중…</p>}
          {council.snapshot && !castleKey && !nation && !declarations?.length && !council.snapshot.invites.length && <p>아직 국가 선포 소식이 없습니다.</p>}
          {nation && <p className="mb-2 text-lg">{nation.name} · {council.title}</p>}
          {council.snapshot?.invites.map((invite) => (
            <article key={invite.nationId} className="gx-card mb-2 px-3 py-2 text-base">
              <p><strong className="break-all">{invite.name}</strong>에서 함께하자고 초대했습니다.</p>
              <div className="mt-2 flex gap-2">
                <GameButton className="flex-1" disabled={busy} onClick={() => void submit({ action: "answerInvite", nationId: invite.nationId, consent: true })}>들어가기</GameButton>
                <GameButton className="flex-1" tone="red" disabled={busy} onClick={() => void submit({ action: "answerInvite", nationId: invite.nationId, consent: false })}>거절</GameButton>
              </div>
            </article>
          ))}
          {nation && <NationDiplomacy onAllyCastle={onAllyCastle} isKing={isKing} onChanged={council.refresh} />}
          {isKing && <>
            <h4 className="mt-4 text-lg">국가 해체</h4>
            <p className="text-base">모두의 소속이 풀리고 지도에서 영토가 사라집니다.</p>
            <GameButton tone="red" className="mt-2 w-full" disabled={busy}
              onClick={() => void submit({ action: "dissolve", nationId: nation.id })}>해체하기</GameButton>
          </>}
          {council.loadError && <p role="status">소식을 불러오지 못했습니다. <button className="underline" onClick={() => void council.refresh()}>다시 불러오기</button></p>}
          {council.snapshot && !isKing && castleKey && <form className="grid gap-2" onSubmit={e => {
            e.preventDefault();
            void submit({ action: "propose", castleKey, name: name.trim() });
          }}>
            <label htmlFor="city-proclamation-name" className="sr-only">국호</label>
            <input id="city-proclamation-name" autoFocus required minLength={2} maxLength={30}
              className="min-h-12 w-full rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base"
              value={name} onChange={e => setName(e.target.value)} placeholder="나라 이름 (2자 이상)" />
            <p className="flex items-center gap-2 text-base">이웃 모두가 동의하면 건국! <HelpTip>이 동네에 성이 있거나 머무는 사람에게 묻습니다. 한 명이라도 반대하면 무산됩니다. 24시간이 지나면 동의한 사람만 함께합니다. 선포자는 국왕, 동의자는 제후가 됩니다.</HelpTip></p>
            <p className="flex flex-wrap items-center gap-x-2 text-base text-[#7a5a34]">필요: 본관 Lv.{FOUNDING_KEEP_LEVEL} · 금 {FOUNDING_GOLD.toLocaleString("ko-KR")}</p>
            <GameButton type="submit" size="lg" shine disabled={busy || name.trim().length < 2}>선포하기</GameButton>
          </form>}
          {isKing && !!declarations?.length && <h4 className="mt-3 font-bold">다른 국가의 선포 알림</h4>}
          {declarations?.map(p => (
            <article key={p.id} className="gx-card mt-2 px-3 py-2 text-base">
              <div className="flex items-start justify-between gap-2"><strong className="break-all">{p.name}</strong><span className="shrink-0">{p.status === "pending" ? "동의 대기" : p.status === "approved" ? "건국 성립" : "부결"}</span></div>
              <p className="text-sm text-[#7a5a34]">{p.castleName} · {p.proposer}</p>
              {p.status === "approved" && p.consent === null && <p>응답 기한 만료 · 미가입</p>}
              {p.status === "pending" && <p className="text-sm text-[#7a5a34]">{new Date(p.deadline).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}까지</p>}
              {p.status === "pending" && <GameBar value={p.total ? p.agreed / p.total * 100 : 0} label="동의한 사람" className="mt-1">동의 {p.agreed}/{p.total}{p.consent === true ? " ✓" : ""}</GameBar>}
              {p.status === "pending" && p.consent === null && <div className="mt-2 flex gap-2">
                <GameButton className="flex-1" disabled={busy} onClick={() => void submit({ action: "vote", id: p.id, consent: true })}>동의</GameButton>
                <GameButton className="flex-1" tone="red" disabled={busy} onClick={() => void submit({ action: "vote", id: p.id, consent: false })}>반대</GameButton>
              </div>}
            </article>
          ))}
        </>}
        {feedback && <p role="status" className="mt-2 text-center text-base">{feedback}</p>}
      </dialog>}
    </div>
  );
}
