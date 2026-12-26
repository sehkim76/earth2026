"use client";

import { useEffect, useRef } from "react";

import { distanceM, emptyTroops, TROOP_KINDS, TROOP_LABEL, troopTotal, type LordReinforcement, type TroopCounts, type TroopKind } from "@/lib/city";
import { reinforcementTravelMs } from "@/lib/map-movement";

type Position = LordReinforcement["origin"];
interface Props {
  march: LordReinforcement & { id: number };
  active: boolean;
  getLord: () => Position | null;
  project: (position: Position) => { x: number; y: number } | null;
  onArrival: (id: number) => void;
}

/** 앞장서는 순서 (기병이 앞, 투석기와 대포가 맨 뒤) */
const MARCH_ORDER: readonly TroopKind[] = ["cavalry", "infantry", "archer", "mage", "cannon"];
/** 그림 한 칸의 크기. 칸마다 모델 배율이 달라 사람 키가 서로 비슷해지도록 맞춘 값이다. */
const FIGURE_PX: Readonly<Record<TroopKind, number>> = { infantry: 62, archer: 51, cavalry: 80, mage: 94, cannon: 80 };
/** 앞사람과의 간격 */
const FIGURE_GAP: Readonly<Record<TroopKind, number>> = { infantry: 28, archer: 28, cavalry: 45, mage: 70, cannon: 64 };

/** 최대 다섯을 병종 비율대로 나누되, 온 병종은 적어도 하나씩 보인다. x는 대열 가운데 기준. */
function marchFigures(troops: TroopCounts): Array<{ kind: TroopKind; x: number }> {
  const count = Math.min(5, troopTotal(troops));
  const shown: TroopCounts = emptyTroops();
  for (let i = 0; i < count; i += 1) {
    const next = MARCH_ORDER.reduce((a, b) => (troops[b] / (shown[b] || 1e-6) > troops[a] / (shown[a] || 1e-6) ? b : a));
    shown[next] += 1;
  }
  const line = MARCH_ORDER.flatMap((kind) => Array.from({ length: shown[kind] }, () => kind));
  let x = line.reduce((sum, kind) => sum + FIGURE_GAP[kind], 0) / 2;
  return line.map((kind) => {
    const at = x - FIGURE_GAP[kind] / 2;
    x -= FIGURE_GAP[kind];
    return { kind, x: at };
  });
}

export function ReinforcementMarch({ march, active, project, getLord, onArrival }: Props) {
  const group = useRef<HTMLDivElement>(null);
  const formation = useRef<HTMLDivElement>(null);
  const elapsed = useRef(0);
  const duration = useRef(0);
  const figures = marchFigures(march.troops);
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
          {figures.map(({ kind, x }, i) => (
            <span key={i} aria-hidden="true" className="march-troop" style={{
              backgroundImage: `url("/markers/march-${kind}.webp")`, width: FIGURE_PX[kind], height: FIGURE_PX[kind],
              left: x - FIGURE_PX[kind] / 2, bottom: i % 2 ? -4 : 4, zIndex: i % 2, animationDelay: `-${i * 170}ms`,
            }} />
          ))}
        </div>
        <span className="absolute left-0 top-1 -translate-x-1/2 whitespace-nowrap rounded-full border-2 border-[#35200f] bg-[#4a2c14e6] px-2.5 py-0.5 text-sm text-[#fff4d8] shadow">
          {description} 합류 중
        </span>
      </div>
    </div>
  );
}
