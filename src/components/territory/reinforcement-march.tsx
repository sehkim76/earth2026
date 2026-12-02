"use client";

import { useEffect, useRef } from "react";

import { PixelArt } from "@/components/battle/PixelArt";
import { distanceM, TROOP_KINDS, TROOP_LABEL, troopTotal, type LordReinforcement } from "@/lib/city";
import { reinforcementTravelMs } from "@/lib/map-movement";

type Position = LordReinforcement["origin"];
interface Props {
  march: LordReinforcement & { id: number };
  active: boolean;
  getLord: () => Position | null;
  project: (position: Position) => { x: number; y: number } | null;
  onArrival: (id: number) => void;
}

export function ReinforcementMarch({ march, active, project, getLord, onArrival }: Props) {
  const group = useRef<HTMLDivElement>(null);
  const formation = useRef<HTMLDivElement>(null);
  const elapsed = useRef(0);
  const duration = useRef(0);
  const total = troopTotal(march.troops);
  const figures = Math.min(5, total);
  const siegeFigures = march.troops.mage > 0 ? Math.max(1, Math.round(figures * march.troops.mage / total)) : 0;
  const description = TROOP_KINDS.filter(k => march.troops[k] > 0)
    .map(k => `${TROOP_LABEL[k]} ${march.troops[k].toLocaleString("ko-KR")}명`).join(" · ");

  useEffect(() => {
    const root = group.current;
    const soldiers = formation.current;
    if (!active || !root || !soldiers) return;
    let frame = 0;
    let last = 0;
    const draw = (now: number): void => {
      const target = getLord();
      const from = project(march.origin);
      const to = target && project(target);
      if (target && from && to && !document.hidden) {
        if (!duration.current) duration.current = reinforcementTravelMs(distanceM(march.origin, target));
        elapsed.current += last ? Math.min(now - last, 100) : 0;
        const t = Math.min(1, elapsed.current / duration.current);
        const arc = Math.sin(t * Math.PI);
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        // When the lord stands at the gate, show the soldiers filing out around its marker.
        const near = Math.max(0, 1 - Math.hypot(dx, dy) / 85);
        const x = from.x + dx * t + near * 54 * arc;
        const y = from.y + dy * t + (12 + near * 18) * arc;
        root.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        root.style.opacity = String(Math.min(1, t * 12, (1 - t) * 10));
        soldiers.style.transform = `scaleX(${dx + near * 54 * Math.PI * Math.cos(Math.PI * t) >= 0 ? 1 : -1})`;
        if (t === 1) {
          onArrival(march.id);
          return;
        }
        last = now;
      } else {
        root.style.opacity = "0";
        last = 0;
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [march, active, getLord, project, onArrival]);

  return (
    <div hidden={!active} className="pointer-events-none absolute inset-0 z-[850] overflow-hidden" aria-label={`영주 지원 병력 · ${description}`}>
      <div ref={group} data-reinforcement-march="" className="absolute left-0 top-0 opacity-0">
        <div ref={formation} className="relative">
          {Array.from({ length: figures }, (_, i) => i < siegeFigures ? (
            <PixelArt key={i} name="cmd-siege" scale={1} className="absolute" style={{
              left: -15 - (i % 3) * 18 - (i >= 3 ? 8 : 0), bottom: i < 3 ? 6 : -4,
            }} />
          ) : (
            <span key={i} aria-hidden="true" data-walk="1" className="territory-soldier-idle"
              style={{ position: "absolute", transform: "scaleX(-1)", width: 30, height: 30, left: -15 - (i % 3) * 18 - (i >= 3 ? 8 : 0),
                bottom: i < 3 ? 6 : -4, animationDelay: `-${i * 170}ms` }} />
          ))}
        </div>
        <span className="absolute left-0 top-1 -translate-x-1/2 whitespace-nowrap rounded border border-[#e4c982] bg-[#253d32] px-1.5 py-0.5 text-[10px] font-bold text-[#fff1cc] shadow">
          {description} 합류 중
        </span>
      </div>
    </div>
  );
}
