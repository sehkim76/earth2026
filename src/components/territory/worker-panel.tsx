"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";
import { Footprints, House, MapPin } from "lucide-react";

import { cityAction, fetchCity, fmtNum, fmtRemain, type CityActionBody, type CityViewData } from "@/components/city/city-client";
import { availableGatherWorkers, distanceM, type GatherWorker, gatherLoad, gatherParties, gatherPhase, isBuildingFortress, RESOURCE_KINDS, RESOURCE_LABEL, type ResourceKind, workerInventory, WORKER_PHASE_LABEL, type VisibleWorker } from "@/lib/city";
import { ResourceIcon, UnitImage } from "@/components/city/CityIcons";
import { nearbyResources } from "@/components/territory/first-orders";
import { CloseButton, GameBar, GameButton } from "@/components/ui/game-ui";
import { serverNow } from "@/lib/server-clock";

import type { WorkerSelection } from "@/components/territory/map-dialog";

interface WorkerPanelProps {
  selection: WorkerSelection;
  view: CityViewData | null;
  others: VisibleWorker[];
  center: () => { lat: number; lon: number } | null;
  onClose: () => void;
}

export function WorkerPanel({ selection, view, others, center, onClose }: WorkerPanelProps): ReactElement {
  const [now, setNow] = useState(serverNow);
  const [aim, setAim] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNow()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const slot = "slot" in selection ? selection.slot : null;
  const own = view?.state.gathers.find(g => g.slot === slot && g.returnAt > now);
  const foreign = "foreignId" in selection ? others.find(g => g.id === selection.foreignId && g.returnAt > now) : undefined;
  const g = own ?? foreign;
  const phase = g ? gatherPhase(g, now).phase : null;
  const status = phase ? WORKER_PHASE_LABEL[phase] : slot === null ? "귀환 완료" : "성내 대기";
  const until = phase === "going" ? g?.arriveAt : phase === "gathering" || phase === "building" ? g?.doneAt : phase === "returning" ? g?.returnAt : null;
  const name = slot === null ? `${foreign?.ownerNickname || "상대"}의 일꾼` : `일꾼 ${slot + 1}`;
  const partyLimit = view ? gatherParties(view.state.buildings.camp) : 0;
  const building = !!own && isBuildingFortress(own, now);
  const canMove = slot !== null && slot < partyLimit && view !== null &&
    (!!own || view.state.gathers.filter(job => job.returnAt > now).length < partyLimit);
  const cargo = own ? workerInventory(own, now) : {};
  const carried = RESOURCE_KINDS.reduce((sum, kind) => sum + (cargo[kind] ?? 0), 0);
  const command = async (move: boolean): Promise<void> => {
    if (pending.current || slot === null || !view?.home) return;
    let action: CityActionBody;
    if (move) {
      const target = center();
      if (!target) { setMessage("지도 중심 위치를 확인할 수 없습니다."); return; }
      action = { type: "workerMove", slot, gatherId: own?.id ?? null, ...target };
    } else {
      if (!own) return;
      action = { type: "recall", gatherId: own.id };
    }
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = await cityAction(action);
      if (result.ok) { setAim(false); setMessage(move ? "이동 명령을 내렸습니다." : "귀환 명령을 내렸습니다."); }
      else { setMessage(result.message); if (result.code === "changed" || result.code === "gone") void fetchCity(); }
    } finally { pending.current = false; setBusy(false); }
  };
  return <>
    {aim && <div className="pointer-events-none fixed left-1/2 top-1/2 z-[1300] -translate-x-1/2 -translate-y-1/2" aria-hidden="true"><div className="unit-target-center-pin" /></div>}
    <section role="dialog" aria-labelledby="worker-name" className="gx-panel fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+0.5rem)] z-[1200] mx-auto max-w-md p-3">
      <header className="flex items-center gap-3">
        <span className="gx-slot size-[4.5rem]"><UnitImage kind={!g ? "farmer" : g.order === "build" ? "builder" : g.kind === "wood" ? "woodcutter" : g.kind === "stone" ? "stonemason" : "farmer"} size={66} /></span>
        <div className="min-w-0 flex-1">
          <h2 id="worker-name" className="truncate text-xl text-[#5a3110]">{name}</h2>
          <p className="flex items-center gap-1 text-base">{g && !g.order ? <><ResourceIcon kind={g.kind} size={28} /><span className="sr-only">{RESOURCE_LABEL[g.kind]}</span></> : null}{status}{until ? ` · ${fmtRemain(until - now)}` : ""}</p>
        </div>
        <CloseButton onClick={onClose} className="self-start" />
      </header>
      {phase === "building" && g && <GameBar className="mt-2 h-7" tone="gold" label="축성 진행도" value={(now - g.arriveAt) / Math.max(1, g.doneAt - g.arriveAt) * 100} busy />}
      {building && <p className="mt-2 text-center text-base text-[#7a5a34]">요새를 다 지으면 돌아옵니다</p>}
      {own && own.order !== "build" && view && <GameBar className="mt-2 h-7" tone="gold" label="운반량" value={carried / gatherLoad(view.state.buildings.camp) * 100}>{fmtNum(carried)}/{fmtNum(gatherLoad(view.state.buildings.camp))}</GameBar>}
      {slot !== null && view?.home && !building && <div className="mt-3">
        {aim && <p className="mb-2 text-center text-base">지도를 움직여 길 위에 맞추세요</p>}
        <div className="flex gap-2">
          <GameButton disabled={busy || !canMove} className="flex-1" onClick={() => {
            if (aim) void command(true);
            else { setAim(true); setMessage(""); }
          }}>{aim ? <MapPin aria-hidden="true" size={24} /> : <Footprints aria-hidden="true" size={24} />}{busy ? "명령 중…" : aim ? "여기로!" : "이동"}</GameButton>
          {aim ? <GameButton tone="paper" disabled={busy} onClick={() => setAim(false)}>취소</GameButton> : own && phase !== "returning" && <GameButton tone="paper" disabled={busy} onClick={() => void command(false)}><House aria-hidden="true" size={22} />귀환</GameButton>}
        </div>
      </div>}
      {message && <p role="status" className="mt-2 text-center text-base">{message}</p>}
    </section>
  </>;
}

/** 성 안에서 자원만 고르면 가장 가까운 자원지로 쉬는 일꾼을 보낸다. */
export function SendWorkers({ view }: { view: CityViewData }): ReactElement | null {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { home, state } = view;
  const idle = availableGatherWorkers(state, serverNow()).filter((worker) => !worker.gatherId);
  if (!home || (!idle.length && !message)) return null;
  const send = async (kind: ResourceKind): Promise<void> => {
    setBusy(true);
    setMessage("");
    try {
      const nodes = (await nearbyResources(home))
        .filter((n) => n.kind === kind && (n.mine?.available ?? n.amount - (state.nodeUsed[n.id] ?? 0)) > 0 && !state.gathers.some((g) => g.nodeId === n.id))
        .sort((a, b) => distanceM(a, home) - distanceM(b, home)).slice(0, 4);
      let result: Awaited<ReturnType<typeof cityAction>> | null = null;
      // 길이 이어지지 않은 자원지는 건너뛴다
      for (const node of nodes) {
        result = await cityAction({ type: "gather", nodeId: node.id, worker: idle[0] });
        if (result.ok) break;
      }
      setMessage(result ? result.ok ? `${RESOURCE_LABEL[kind]} 자원지로 보냈습니다.` : result.message : `4km 안에 ${RESOURCE_LABEL[kind]} 자원지가 없습니다.`);
    } catch {
      setMessage("자원지를 찾지 못했습니다. 다시 시도해 주세요.");
    } finally { setBusy(false); }
  };
  return <div className="gx-card mb-2 p-2">
    {idle.length ? <>
      <p className="mb-1.5 text-base">쉬는 일꾼 {idle.length}부대 · 무엇을 캘까요?</p>
      <div className="flex flex-wrap gap-2">
        {RESOURCE_KINDS.filter((kind) => kind !== "food").map((kind) => <GameButton key={kind} size="sm" tone="paper" disabled={busy} onClick={() => void send(kind)}><ResourceIcon kind={kind} size={26} />{RESOURCE_LABEL[kind]}</GameButton>)}
      </div>
    </> : null}
    {message ? <p role="status" className="mt-1 text-base">{message}</p> : null}
  </div>;
}

/** 자원지 패널에서 성내·현장 대기 부대 중 파견할 일꾼을 고른다. */
export function GatherDispatch({ view, send }: {
  view: CityViewData | null;
  send: (worker?: GatherWorker) => Promise<void>;
}): ReactElement {
  const [now, setNow] = useState(serverNow);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNow()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const workers = view ? availableGatherWorkers(view.state, now) : [];
  const dispatch = async (worker?: GatherWorker): Promise<void> => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try { await send(worker); } finally { pending.current = false; setBusy(false); }
  };
  const picture = <UnitImage kind="farmer" size={40} className="-my-2" />;
  if (!view) return <GameButton shine className="w-full" disabled={busy} onClick={() => void dispatch()}>{picture}보내기</GameButton>;
  if (!workers.length) return <span className="flex items-center gap-1 text-base"><UnitImage kind="farmer" size={40} className="grayscale" />쉬는 일꾼이 없어요</span>;
  return <div className="grid gap-2">
    {workers.map(worker => <GameButton key={worker.slot} shine={worker === workers[0]} disabled={busy} onClick={() => void dispatch(worker)}
      aria-label={`일꾼 ${worker.slot + 1}부대 보내기, ${worker.gatherId ? "현장 대기" : "성내 대기"}`}>
      {picture}{workers.length === 1 && !worker.gatherId ? "보내기" : `일꾼 ${worker.slot + 1} 보내기`}{worker.gatherId ? <MapPin aria-hidden="true" size={20} /> : null}
    </GameButton>)}
  </div>;
}
