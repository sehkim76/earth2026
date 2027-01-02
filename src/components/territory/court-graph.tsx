"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactElement } from "react";
import { Crown, LocateFixed, Maximize, Minus, Plus } from "lucide-react";

import { UiImage } from "@/components/city/CityIcons";
import type { CourtPerson } from "@/components/territory/court-sheet";
import { CloseButton, RoundButton } from "@/components/ui/game-ui";
import { useBackClose } from "@/lib/back-close";
import { cn } from "@/lib/utils";

const NODE_W = 136, NODE_H = 148, GAP_X = 18, GAP_Y = 60, PAD = 28;
const MIN_ZOOM = 0.2, MAX_ZOOM = 1.6;
/** 층마다 다른 띠 색 (맨 위부터) */
const RANK_COLORS = ["#c53a28", "#c8741a", "#4d8a2c", "#2b7fc0", "#6b52b5", "#a2467f"];

interface Placed { person: CourtPerson; x: number; y: number; depth: number; vassals: number }
interface View { x: number; y: number; k: number }

/** 신하들을 나란히 놓고 주군을 그 한가운데 위에 둔다. x는 가운데, y는 위쪽 자리다. */
function layOut(people: CourtPerson[]): { nodes: Map<string, Placed>; width: number; height: number } {
  const nodes = new Map<string, Placed>();
  let right = 0, deepest = 0;
  const place = (person: CourtPerson, depth: number): number => {
    deepest = Math.max(deepest, depth);
    const vassals = people.filter((p) => p.lordId === person.userId);
    const xs = vassals.map((v) => place(v, depth + 1));
    const x = xs.length ? (xs[0]! + xs.at(-1)!) / 2 : right + NODE_W / 2;
    if (!xs.length) right += NODE_W + GAP_X;
    nodes.set(person.userId, { person, x, y: depth * (NODE_H + GAP_Y), depth, vassals: vassals.length });
    return x;
  };
  for (const top of people.filter((p) => p.lordId === null)) place(top, 0);
  return { nodes, width: Math.max(0, right - GAP_X), height: deepest * (NODE_H + GAP_Y) + NODE_H };
}

/** 계급도 전체화면: 끌어서 옮기고, 두 손가락이나 휠로 키운다 */
export function CourtGraph({ nation, people, onClose }: { nation: string | null; people: CourtPerson[]; onClose: () => void }): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const [view, setView] = useState<View | null>(null);
  const { nodes, width, height } = useMemo(() => layOut(people), [people]);
  const placed = [...nodes.values()];
  const me = placed.find(({ person }) => person.me);
  // 나에게서 맨 위 주군까지 이어지는 줄을 밝게 그린다
  const myLine = new Set<string>();
  for (let at = me; at; at = nodes.get(at.person.lordId ?? "")) myLine.add(at.person.userId);

  /** 화면의 한 점을 붙잡고 확대·축소한다 */
  const zoomAt = (x: number, y: number, factor: number): void => setView((v) => {
    if (!v) return v;
    const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.k * factor));
    return { k, x: x - (x - v.x) * k / v.k, y: y - (y - v.y) * k / v.k };
  });
  const zoomCenter = (factor: number): void => {
    const box = stage.current;
    if (box) zoomAt(box.clientWidth / 2, box.clientHeight / 2, factor);
  };
  const showMe = (): void => {
    const box = stage.current;
    if (box && me) setView({ k: 1, x: box.clientWidth / 2 - me.x, y: box.clientHeight / 2 - me.y - NODE_H / 2 });
  };
  const showAll = (): void => {
    const box = stage.current;
    if (box) setView(fit(box, width, height));
  };

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  useBackClose(1, () => dialog.current?.close());
  useEffect(() => {
    const box = stage.current;
    if (!box) return;
    // 처음 열 때와 화면을 돌릴 때 전체가 보이게 맞춘다
    const observer = new ResizeObserver(() => setView(fit(box, width, height)));
    observer.observe(box);
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const at = box.getBoundingClientRect();
      zoomAt(event.clientX - at.left, event.clientY - at.top, Math.exp(-event.deltaY * 0.0015));
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => { observer.disconnect(); box.removeEventListener("wheel", onWheel); };
  }, [width, height]);

  const onMove = (event: PointerEvent<HTMLDivElement>): void => {
    const before = fingers.current.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    const other = [...fingers.current].find(([id]) => id !== event.pointerId)?.[1];
    fingers.current.set(event.pointerId, now);
    if (!other) return setView((v) => v && { ...v, x: v.x + now.x - before.x, y: v.y + now.y - before.y });
    const at = event.currentTarget.getBoundingClientRect();
    const span = (p: { x: number; y: number }): number => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
    zoomAt((now.x + other.x) / 2 - at.left, (now.y + other.y) / 2 - at.top, span(now) / span(before));
    setView((v) => v && { ...v, x: v.x + (now.x - before.x) / 2, y: v.y + (now.y - before.y) / 2 });
  };
  const release = (event: PointerEvent<HTMLDivElement>): void => { fingers.current.delete(event.pointerId); };

  return (
    <dialog ref={dialog} aria-labelledby="court-graph-title" onClose={onClose}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-[radial-gradient(circle_at_50%_20%,#41604f,#1d3128_60%,#101d17)] p-0 text-[#43290f]">
      <div ref={stage} className="absolute inset-0 cursor-grab touch-none select-none active:cursor-grabbing"
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY }); }}
        onPointerMove={onMove} onPointerUp={release} onPointerCancel={release}>
        {view ? (
          <div className="absolute left-0 top-0 origin-top-left" style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
            <svg aria-hidden="true" width={width} height={height} className="absolute inset-0 overflow-visible" fill="none" strokeLinecap="round">
              {/* 내 줄이 다른 줄 위에 오도록 나중에 그린다 */}
              {placed.filter(({ person }) => person.lordId).sort((a, b) => Number(myLine.has(a.person.userId)) - Number(myLine.has(b.person.userId))).map(({ person, x, y }) => {
                const lord = nodes.get(person.lordId!)!;
                const from = lord.y + NODE_H - 4, middle = (from + y) / 2;
                const path = `M${lord.x} ${from}C${lord.x} ${middle} ${x} ${middle} ${x} ${y + 4}`;
                const mine = myLine.has(person.userId);
                return (
                  <g key={person.userId}>
                    <path d={path} stroke="#0c1611" strokeWidth={mine ? 10 : 7} />
                    <path d={path} stroke={mine ? "#ffd166" : "#b39a68"} strokeWidth={mine ? 5 : 3} />
                  </g>
                );
              })}
            </svg>
            <ul>
              {placed.map(({ person, x, y, depth, vassals }) => {
                const lord = nodes.get(person.lordId ?? "")?.person.nickname;
                return (
                  <li key={person.userId} aria-current={person.me || undefined} style={{ left: x - NODE_W / 2, top: y, width: NODE_W, height: NODE_H }}
                    className="absolute flex flex-col items-center">
                    {person.title === "국왕" ? <Crown aria-hidden="true" size={34} className="absolute -top-6 z-[2] fill-[#ffcb45] text-[#7a4706] drop-shadow-[0_2px_2px_#0008]" /> : null}
                    <span className={cn("z-[1] grid size-[72px] shrink-0 place-items-center overflow-hidden rounded-full border-[3px] bg-[radial-gradient(circle_at_50%_30%,#fff4cf,#d79b43)]",
                      person.me ? "border-[#ffd166] shadow-[0_0_0_4px_#ffd16680,0_0_18px_#ffd166]" : "border-[#35200f] shadow-[inset_0_0_0_2px_#ffd166,0_4px_8px_#0008]")}>
                      <UiImage src={`/map-assets/lords/${person.lord}-portrait.webp`} size={68} />
                    </span>
                    <div className={cn("-mt-4 flex w-full flex-1 flex-col items-center overflow-hidden rounded-2xl border-2 border-[#35200f] pt-4 text-center shadow-[0_4px_8px_#0007]", person.me ? "bg-[#ffe9a8]" : "bg-[#fff3d6]")}>
                      <p className="w-full truncate px-1.5 text-base leading-tight" title={person.nickname}>{person.nickname}</p>
                      <p className="text-sm leading-tight text-[#7a5a34]">성 {person.castles}{vassals ? ` · 신하 ${vassals}` : ""}</p>
                      <p className="mt-auto w-full py-0.5 text-sm leading-tight text-white" style={{ background: RANK_COLORS[Math.min(depth, RANK_COLORS.length - 1)] }}>
                        {person.title}{person.me ? " · 나" : ""}<span className="sr-only">{lord ? `, 주군은 ${lord}` : ""}</span>
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>
      <header className="pointer-events-none absolute inset-x-0 top-0 flex items-start gap-2 p-3 pt-[calc(env(safe-area-inset-top)+0.75rem)]">
        <h2 id="court-graph-title" className="gx-panel-dark min-w-0 truncate px-4 py-2 text-xl text-white">{nation ?? "계급도"} <span className="text-base text-[#ffd166]">{people.length}명</span></h2>
        <CloseButton label="전체화면 닫기" className="pointer-events-auto ml-auto" onClick={() => dialog.current?.close()} />
      </header>
      <div className="absolute bottom-[calc(env(safe-area-inset-bottom)+1rem)] right-3 grid gap-2.5">
        <RoundButton label="확대" onClick={() => zoomCenter(1.3)}><Plus aria-hidden="true" size={28} strokeWidth={3} /></RoundButton>
        <RoundButton label="축소" onClick={() => zoomCenter(1 / 1.3)}><Minus aria-hidden="true" size={28} strokeWidth={3} /></RoundButton>
        <RoundButton label="전체" onClick={showAll}><Maximize aria-hidden="true" size={25} /></RoundButton>
        <RoundButton label="나" tone="green" onClick={showMe}><LocateFixed aria-hidden="true" size={26} /></RoundButton>
      </div>
    </dialog>
  );
}

/** 위쪽 제목을 비우고 전체가 들어오게 맞춘다 */
function fit(box: HTMLElement, width: number, height: number): View {
  const top = 104, roomX = box.clientWidth - PAD * 2, roomY = box.clientHeight - top - PAD;
  const k = Math.min(1.15, Math.max(MIN_ZOOM, Math.min(roomX / width, roomY / height)));
  return { k, x: (box.clientWidth - width * k) / 2, y: top + Math.max(0, (roomY - height * k) / 2) };
}
