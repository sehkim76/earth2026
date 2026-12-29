"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";
import Link from "next/link";
import { UiImage, UnitImage } from "@/components/city/CityIcons";
import { CloseButton, GameButton } from "@/components/ui/game-ui";
import { milestone } from "@/lib/first-play";
import { distanceM, type ResourceKind, type ResourceNode } from "@/lib/city";
import { nodesInBounds } from "@/lib/resource-nodes";

interface Point { lat: number; lon: number }
export interface Boar extends Point { id: number }
/** 첫 채집 뒤에 이어지는 할 일. 그 건물 창을 열어 준다. */
export type GrowthStep = "keep" | "barracks" | "gyeongdang";
const GROWTH: Readonly<Record<GrowthStep, { label: string; hint: string }>> = {
  keep: { label: "본관 올리기", hint: "다음 할 일: 본관을 올리면 다른 건물도 더 올릴 수 있어요." },
  barracks: { label: "병영 짓기", hint: "다음 할 일: 병영에서 보병을 훈련해 병력을 늘리세요." },
  gyeongdang: { label: "부하 기르기", hint: "다음 할 일: 부하가 있으면 여러 부대로 싸울 수 있어요." },
};
const isGrowth = (stage: Props["stage"]): stage is GrowthStep => stage in GROWTH;
interface Props {
  scope: string;
  stage: "sortie" | "castle" | "gather" | GrowthStep;
  troops: number;
  boars: Boar[];
  origin: () => Point | null;
  onHunt: (id: number) => void;
  onCastle: () => void;
  onGrow: (step: GrowthStep) => void;
  onGather: (node: ResourceNode) => void;
  used: Record<string, number>;
  occupied: string[];
  requested: boolean;
  /** 창고에 있는 양. 모자란 자원부터 캔다 */
  stock: (kind: ResourceKind) => number;
}
/** 영주성 둘레에서 일꾼이 갈 수 있는 자원지 */
export async function nearbyResources(home: Point, signal?: AbortSignal): Promise<ResourceNode[]> {
  const dy = 4000 / 110540;
  const dx = 4000 / (111320 * Math.cos(home.lat * Math.PI / 180));
  const area = { south: home.lat - dy, west: home.lon - dx, north: home.lat + dy, east: home.lon + dx };
  const params = new URLSearchParams(Object.entries(area).map(([k,v]) => [k, String(v)]));
  const [nodes, mines] = await Promise.all([
    nodesInBounds(area.south, area.west, area.north, area.east, Date.now()),
    fetch("/api/city/mines?" + params, { signal }).then(async r => r.ok ? (await r.json()).mines as ResourceNode[] : []).catch((): ResourceNode[] => []),
  ]);
  return nodes.concat(mines ?? []).filter(n => distanceM(home, n) <= 4000);
}

export function FirstOrders(props: Props): ReactElement | null {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [hidden, setHidden] = useState(false);
  const [drill, setDrill] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const storageKey = "tribes:hide-guide:" + props.scope + props.stage;
  useEffect(() => {
    try { setHidden(!props.requested && localStorage.getItem(storageKey) === "1"); } catch {}
    return () => { pending.current?.abort(); };
  }, [storageKey, props.requested]);
  async function run(): Promise<void> {
    if (pending.current) return;
    if (props.stage === "castle") { props.onCastle(); return; }
    if (isGrowth(props.stage)) { props.onGrow(props.stage); return; }
    const origin = props.origin();
    if (!origin) { setMessage("영주의 위치를 확인한 뒤 다시 눌러 주세요."); return; }
    const abort = new AbortController();
    pending.current = abort;
    setBusy(true);
    setMessage("");
    try {
      const hunt = props.stage === "sortie";
      const items = hunt ? props.boars : (await nearbyResources(origin, abort.signal)).filter(n =>
        (n.mine?.available ?? n.amount - (props.used[n.id] ?? 0)) > 0 && !props.occupied.includes(n.id));
      for (const item of [...items].sort((a, b) => ("kind" in a && "kind" in b ? props.stock(a.kind) - props.stock(b.kind) : 0) || distanceM(a, origin) - distanceM(b, origin)).slice(0, 8)) {
        if (abort.signal.aborted) return;
        const res = await fetch("/api/route", { method: "POST", signal: abort.signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fromLat: origin.lat, fromLon: origin.lon, toLat: item.lat, toLon: item.lon }) });
        if (!res.ok) throw new Error();
        if (!(await res.json()).ok || abort.signal.aborted) continue;
        if (typeof item.id === "number") {
          milestone("sortie");
          props.onHunt(item.id);
        } else if ("amount" in item) props.onGather(item);
        return;
      }
      setMessage(hunt ? "가까운 멧돼지가 없어요. 먼저 연습해 보세요." : "갈 수 있는 자원지가 없어요. 지도에서 골라 주세요.");
      setDrill(hunt);
    } catch {
      if (!abort.signal.aborted) setMessage("길을 확인하지 못했습니다. 다시 시도해 주세요.");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
      pending.current = null;
    }
  }
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; });
  useEffect(() => {
    if (!props.requested || props.stage !== "gather") return;
    const timer = window.setTimeout(() => void runRef.current(), 0);
    return () => clearTimeout(timer);
  }, [props.requested, props.stage]);
  if (hidden) return null;
  return <aside className="gx-panel fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+7.6rem)] z-[1100] mr-[4.6rem] ml-0 max-w-sm p-2">
    {isGrowth(props.stage) && <p className="mb-2 px-1 text-base">{GROWTH[props.stage].hint}</p>}
    {message && <p role="status" className="mb-2 px-1 text-base">{message}</p>}
    <div className="flex items-center gap-2">
      {props.stage === "sortie" ? <span aria-hidden="true" className="outlaw-animal-sprite gx-bob shrink-0" data-outlaw-tier="1" style={{ width: 52, height: 52 }} /> :
        props.stage === "castle" || props.stage === "keep" ? <UiImage src="/markers/castle-t4.webp" size={56} className="gx-bob" /> : isGrowth(props.stage) ? <UnitImage kind="soldier" size={56} className="gx-bob" /> : <UnitImage kind="farmer" size={56} className="gx-bob" />}
      <GameButton shine disabled={busy} onClick={() => void run()} className="min-w-0 flex-1 px-2">
        {busy ? "길 찾는 중…" : props.stage === "sortie" ? "첫 사냥!" : props.stage === "castle" ? "성 세우기" : isGrowth(props.stage) ? GROWTH[props.stage].label : "첫 채집!"}
      </GameButton>
      <CloseButton label="이 안내 닫기" className="ml-0" onClick={() => {
        pending.current?.abort(); setHidden(true); try { localStorage.setItem(storageKey, "1"); } catch {}
      }} />
    </div>
    {props.stage === "sortie" && <div className="mt-2 flex gap-2">
      <GameButton size="sm" tone="paper" className="flex-1" onClick={props.onCastle}>성부터 세우기</GameButton>
      {drill && <Link prefetch={false} className="gx-btn flex-1" data-size="sm" data-tone="blue" href="/battle/first-drill">연습</Link>}
    </div>}
  </aside>;
}
