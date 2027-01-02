"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { DashboardIcon } from "@/components/territory/dashboard-icon";
import { NationDiplomacy } from "@/components/territory/nation-diplomacy";
import { CloseButton, GameButton, HelpTip } from "@/components/ui/game-ui";
import { FOUNDING_GOLD, FOUNDING_KEEP_LEVEL } from "@/lib/city";
import { useBackClose } from "@/lib/back-close";
import { pollActiveMap } from "@/lib/map-polling";

interface CouncilSnapshot {
  nation: { id: string; name: string; myRole: string } | null;
  /** 국왕이 답해야 할 외교 제안 수 */
  proposals: number;
  /** 신하로 오라는 다른 국왕의 초대 */
  invites: { nationId: string; name: string }[];
  /** 우리가 보낸 제안에 온 답 (오래된 것부터) */
  diplomacyNews: { type: string; accepted: boolean; at: number; nation: string }[];
}

export function useNationCouncil() {
  const [snapshot, setSnapshot] = useState<CouncilSnapshot | null>(null);
  const [loadError, setLoadError] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async (): Promise<void> => {
    const seq = ++sequence.current;
    try {
      const res = await fetch("/api/nations", { cache: "no-store" });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (seq !== sequence.current) return;
      setSnapshot({ nation: data.nation ?? null, proposals: Number(data.proposals) || 0, invites: Array.isArray(data.invites) ? data.invites : [], diplomacyNews: Array.isArray(data.diplomacyNews) ? data.diplomacyNews : [] });
      setLoadError(false);
    } catch {
      if (seq === sequence.current) setLoadError(true);
    }
  }, []);
  useEffect(() => {
    const stopPolling = pollActiveMap(refresh, 15_000);
    return () => {
      sequence.current++;
      stopPolling();
    };
  }, [refresh]);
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
  | { action: "propose"; castleKey: string; name: string }
  | { action: "answerInvite"; nationId: string; consent: boolean }
  | { action: "dissolve"; nationId: string };

const successMessage = {
  answerInvite: "답을 보냈습니다.",
  dissolve: "국가를 해체했습니다. 신하들은 그대로 남아 있습니다.",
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
  const heading = isKing ? "국가 운영" : nation ? "국가 소식" : castleKey ? "국가 선포" : "국가 소식";
  useEffect(() => {
    if (panelOpen && !panel.current?.open) panel.current?.showModal();
  }, [panelOpen]);
  useBackClose(panelOpen ? 1 : 0, () => { if (!inFlight.current) panel.current?.close(); });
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
      setFeedback(body.action === "propose" ? `건국! ${body.name}의 국왕이 되었습니다.` : successMessage[body.action]);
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
          {!isKing && castleKey && !finished ? <HelpTip>이 성이 있는 동네에 내 신하가 아닌 다른 영주의 성이 없으면 바로 나라가 섭니다. 나는 국왕이 되고, 내 신하들은 모두 새 나라의 제후가 됩니다.</HelpTip> : null}
          <CloseButton disabled={busy} onClick={() => panel.current?.close()} />
        </header>
        {!finished && <>
          {!council.snapshot && !council.loadError && <p role="status">국가 소식을 불러오는 중…</p>}
          {council.snapshot && !castleKey && !nation && !council.snapshot.invites.length && <p>아직 국가 소식이 없습니다.</p>}
          {nation && <p className="mb-2 text-lg">{nation.name} · {council.title}</p>}
          {council.snapshot?.invites.map((invite) => (
            <article key={invite.nationId} className="gx-card mb-2 px-3 py-2 text-base">
              <p><strong className="break-all">{invite.name}</strong>의 국왕이 신하로 초대했습니다.</p>
              {isKing && <p className="text-[#b3401f]">받아들이면 내 나라({nation.name})는 사라집니다. 내 신하들은 그대로 내 신하로 남아 함께 새 국왕을 따릅니다.</p>}
              <div className="mt-2 flex gap-2">
                <GameButton className="flex-1" disabled={busy} onClick={() => void submit({ action: "answerInvite", nationId: invite.nationId, consent: true })}>{isKing ? "나라를 버리고 신하되기" : "신하되기"}</GameButton>
                <GameButton className="flex-1" tone="red" disabled={busy} onClick={() => void submit({ action: "answerInvite", nationId: invite.nationId, consent: false })}>거절</GameButton>
              </div>
            </article>
          ))}
          {nation && <NationDiplomacy onAllyCastle={onAllyCastle} isKing={isKing} onChanged={council.refresh} />}
          {isKing && <>
            <h4 className="mt-4 text-lg">국가 해체</h4>
            <p className="text-base">나라와 지도의 영토가 사라집니다. 신하들은 그대로 내 신하로 남습니다.</p>
            <GameButton tone="red" className="mt-2 w-full" disabled={busy}
              onClick={() => void submit({ action: "dissolve", nationId: nation.id })}>해체하기</GameButton>
          </>}
          {council.loadError && <p role="status">소식을 불러오지 못했습니다. <button className="underline" onClick={() => void council.refresh()}>다시 불러오기</button></p>}
          {council.snapshot && !isKing && castleKey && <form className="grid gap-2" onSubmit={e => {
            e.preventDefault();
            void submit({ action: "propose", castleKey, name: name.trim() });
          }}>
            {nation && <h4 className="mt-4 text-lg">독립하기</h4>}
            <label htmlFor="city-proclamation-name" className="sr-only">국호</label>
            <input id="city-proclamation-name" autoFocus={!nation} required minLength={2} maxLength={30}
              className="min-h-12 w-full rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base"
              value={name} onChange={e => setName(e.target.value)} placeholder="나라 이름 (2자 이상)" />
            <p className="text-base">이 동네에 내 신하가 아닌 영주의 성이 없어야 합니다.{nation ? ` 나라를 세우면 지금 나라(${nation.name})를 떠나 독립합니다. 내 신하들도 함께 떠납니다.` : ""}</p>
            <p className="flex flex-wrap items-center gap-x-2 text-base text-[#7a5a34]">필요: 본관 Lv.{FOUNDING_KEEP_LEVEL} · 금 {FOUNDING_GOLD.toLocaleString("ko-KR")}</p>
            <GameButton type="submit" size="lg" shine disabled={busy || name.trim().length < 2}>선포하기</GameButton>
          </form>}
        </>}
        {feedback && <p role="status" className="mt-2 text-center text-base">{feedback}</p>}
      </dialog>}
    </div>
  );
}
