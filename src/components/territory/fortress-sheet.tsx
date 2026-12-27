"use client";

import { useEffect, useEffectEvent, useState, type ReactElement } from "react";
import { ChevronRight, Clock, Flag, Hourglass, Lock, MapPin, Shield } from "lucide-react";

import { fmtNum, fmtRemain, type CityViewData } from "@/components/city/city-client";
import { ResourceIcon, UiImage, UnitImage } from "@/components/city/CityIcons";
import { CloseButton, GameBar, GameButton, HelpTip } from "@/components/ui/game-ui";
import { availableGatherWorkers, fortressCost, fortressLimit, fortressLimitProblem, fortressMs, MAX_BUILDING_LEVEL, RESOURCE_KINDS, RESOURCE_LABEL } from "@/lib/city";
import { serverNow } from "@/lib/server-clock";

export const FORTRESS_IMAGE = "/markers/castle-fort.webp";
/** 창에 보이는 성 그림 */
export const castleSheetImage = (kind: string | undefined): string =>
  kind === "harbor" || kind === "station" ? `/markers/${kind}.webp` : kind === "noble" ? FORTRESS_IMAGE : "/markers/castle-t4.webp";

const DAY_MS = 86_400_000;

/** 요새 짓기: 쓸모·비용·지금 지을 수 있는지를 보여 준다. 자리는 지도에서 고른다. */
export function FortressSheet({ view, nickname, owned, seasonEndsAt, className, onClose, onOpenKeep, onStart }: {
  view: CityViewData;
  nickname: string;
  /** 이미 가진 요새 수 */
  owned: number;
  seasonEndsAt: number | null;
  className: string;
  onClose: () => void;
  onOpenKeep: () => void;
  onStart: (name: string) => void;
}): ReactElement {
  const defaultName = `${nickname}의 요새${owned ? ` ${owned + 1}` : ""}`;
  const [name, setName] = useState(defaultName);
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNow()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const { state, gold } = view;
  const cost = fortressCost(owned);
  const have = { ...state.res, gold };
  const lacking = RESOURCE_KINDS.filter((kind) => (cost[kind] ?? 0) > have[kind]);
  const locked = fortressLimitProblem(owned, state.buildings.keep);
  const problem = locked
    ?? (lacking.length ? `${lacking.map((kind) => RESOURCE_LABEL[kind]).join("·")} 부족`
      : !availableGatherWorkers(state, now).some((worker) => worker.gatherId === null) ? "성에서 쉬는 일꾼이 없습니다"
        : null);
  return (
    <section className={className} role="dialog" aria-labelledby="fortress-title">
      <header className="gx-title">
        <h2 id="fortress-title">요새 짓기</h2>
        <span className="gx-pill px-2.5" aria-label="가진 요새 수">{owned}/{Math.max(owned, fortressLimit(state.buildings.keep))}</span>
        <HelpTip>영주성에서 4km 안의 길가에 일꾼을 보내 짓습니다. 우리 국가와 동맹의 땅, 주인 없는 땅에만 지을 수 있습니다. 요새도 빼앗길 수 있으니 부대를 주둔시키세요. 시즌이 끝나면 주인 없는 성이 됩니다.</HelpTip>
        <CloseButton onClick={onClose} />
      </header>
      <div className="flex items-center gap-3">
        <UiImage src={FORTRESS_IMAGE} size={112} className={locked ? "grayscale" : "gx-bob"} />
        <ul className="grid min-w-0 flex-1 gap-1 text-base">
          <li className="flex items-center gap-1.5"><ResourceIcon kind="food" size={26} />매일 식량 수확</li>
          <li className="flex items-center gap-1.5"><Shield aria-hidden="true" size={24} className="shrink-0 text-[#8a5a1c]" />다른 나라의 길을 막음</li>
          <li className="flex items-center gap-1.5"><UnitImage kind="soldier" size={26} />부대 주둔·부하 육성</li>
          <li className="flex items-center gap-1.5"><Flag aria-hidden="true" size={24} className="shrink-0 text-[#c53a28]" />그 동네에 국가 선포</li>
        </ul>
      </div>
      <div className="gx-card mt-2 px-2 py-1.5 tabular-nums">
        <p className="grid grid-cols-4 text-base" aria-label="비용">
          {RESOURCE_KINDS.filter((kind) => cost[kind]).map((kind) => (
            <span key={kind} className={`flex items-center justify-center ${lacking.includes(kind) ? "gx-lack" : ""}`}>
              <ResourceIcon kind={kind} size={28} /><span className="sr-only">{RESOURCE_LABEL[kind]} </span>{fmtNum(cost[kind] ?? 0)}
            </span>
          ))}
        </p>
        <p className="flex items-center justify-center gap-1 text-base text-[#7a5a34]">
          <UnitImage kind="builder" size={30} />일꾼 한 부대<Clock aria-label="공사 시간" size={20} className="ml-2" />{fortressMs(owned) / 60_000}분
        </p>
      </div>
      {seasonEndsAt !== null && seasonEndsAt - now < 7 * DAY_MS ? (
        <p className="mt-2 flex items-center justify-center gap-1 text-base text-[#b3601f]"><Hourglass aria-hidden="true" size={20} />{Math.max(1, Math.ceil((seasonEndsAt - now) / DAY_MS))}일 뒤 시즌이 끝나면 주인을 잃습니다</p>
      ) : null}
      <form className="mt-2 grid gap-2.5" onSubmit={(event) => { event.preventDefault(); if (!problem) onStart(name.trim() || defaultName); }}>
        {locked ? null : <input value={name} onChange={(event) => setName(event.target.value)} aria-label="요새 이름" placeholder={defaultName} maxLength={30} className="min-h-12 w-full rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base" />}
        {locked && owned < fortressLimit(MAX_BUILDING_LEVEL) ? (
          <GameButton size="lg" tone="paper" onClick={onOpenKeep}><Lock aria-hidden="true" size={22} />{locked}<ChevronRight aria-hidden="true" size={24} /></GameButton>
        ) : (
          <GameButton type="submit" size="lg" shine={!problem} disabled={problem !== null}>
            {problem ?? <><MapPin aria-hidden="true" size={26} />자리 고르기</>}
          </GameButton>
        )}
      </form>
    </section>
  );
}

/** 짓고 있는 요새의 진행 막대. 완공 시각이 지나면 완공된 성으로 바뀔 때까지 매초 onDone을 부른다. */
export function FortressProgress({ startedAt, readyAt, onDone }: { startedAt: number; readyAt: number; onDone: () => void }): ReactElement {
  const [now, setNow] = useState(serverNow);
  const tick = useEffectEvent((): void => {
    setNow(serverNow());
    if (serverNow() >= readyAt) onDone();
  });
  useEffect(() => {
    const timer = window.setInterval(() => tick(), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="flex items-center gap-2">
      <UnitImage kind="builder" size={64} className="gx-bob" />
      <div className="min-w-0 flex-1">
        <p className="text-base">요새를 짓고 있습니다</p>
        <GameBar value={(now - startedAt) / Math.max(1, readyAt - startedAt) * 100} label="축성 진행도" tone="gold" busy className="h-7">{fmtRemain(readyAt - now)}</GameBar>
      </div>
    </div>
  );
}
