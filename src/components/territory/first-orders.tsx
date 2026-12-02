"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";
import Link from "next/link";
import { milestone } from "@/lib/first-play";
import { distanceM, type ResourceNode } from "@/lib/city";
import { nodesInBounds } from "@/lib/resource-nodes";

interface Point { lat: number; lon: number }
export interface Boar extends Point { id: number }
interface Props {
  scope: string;
  stage: "sortie" | "castle" | "gather";
  troops: number;
  boars: Boar[];
  origin: () => Point | null;
  onHunt: (id: number) => void;
  onCastle: () => void;
  onGather: (node: ResourceNode) => void;
  used: Record<string, number>;
  occupied: string[];
  requested: boolean;
}
async function nearbyResources(home: Point, signal: AbortSignal): Promise<ResourceNode[]> {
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
    const origin = props.origin();
    if (!origin) { setMessage("지도에서 영주의 위치를 확인한 뒤 다시 눌러 주세요."); return; }
    const abort = new AbortController();
    pending.current = abort;
    setBusy(true);
    setMessage("");
    try {
      const hunt = props.stage === "sortie";
      const items = hunt ? props.boars : (await nearbyResources(origin, abort.signal)).filter(n =>
        (n.mine?.available ?? n.amount - (props.used[n.id] ?? 0)) > 0 && !props.occupied.includes(n.id));
      for (const item of [...items].sort((a,b) => distanceM(a, origin) - distanceM(b, origin)).slice(0, 8)) {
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
      setMessage(hunt ? "가까운 길에서 아기 멧돼지를 찾지 못했습니다. 훈련장에서 먼저 연습할 수 있습니다." : "주변에 파견할 수 있는 자원지를 찾지 못했습니다. 지도에서 다른 자원지를 선택해 주세요.");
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
  return <aside className="joseon-sheet fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+3.5rem)] z-[1100] mx-auto max-w-sm p-2 text-sm">
    {message && <p role="status" className="mb-2">{message}</p>}
    <div className="flex items-center gap-1">
      <button type="button" disabled={busy} onClick={() => void run()} className="flex-1 rounded-lg bg-[#365748] px-2 py-2 font-bold text-white disabled:opacity-60">
        {busy ? "가는 길 확인 중…" : props.stage === "sortie" ? `보병 ${props.troops}명과 첫 출정` : props.stage === "castle" ? "이 동네에 내 성 세우기" : "첫 채집 · 자원지 찾기"}
      </button>
      <button type="button" aria-label="이 안내 닫기" className="rounded px-2 py-2" onClick={() => {
        pending.current?.abort(); setHidden(true); try { localStorage.setItem(storageKey, "1"); } catch {}
      }}>닫기</button>
    </div>
    {props.stage === "sortie" && <div className="flex justify-between pt-1">
      <button onClick={props.onCastle} className="px-1 py-1 underline">성부터 세우기</button>
      {drill && <Link prefetch={false} className="px-1 py-1 font-bold underline" href="/battle/first-drill">첫 토벌 연습</Link>}
    </div>}
  </aside>;
}
