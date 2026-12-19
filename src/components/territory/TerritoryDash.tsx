"use client";

import { useEffect, useState } from "react";
import { Castle, Flag } from "lucide-react";

import { CITY_EVENT, fmtNum, lastCityView, type CityViewData } from "@/components/city/city-client";
import { ResourceIcon, UiImage } from "@/components/city/CityIcons";
import { DashboardIcon } from "@/components/territory/dashboard-icon";

import { RESOURCE_LABEL } from "@/lib/city";

import type { LordId } from "@/lib/lord-roster";
import type { ArmyCount } from "@/lib/units";

interface TerritoryMe extends ArmyCount {
  nickname: string;
  class: string;
  influence: number;
  ownedCastles: number;
  contribution: number;
}

/** 영토전 모드 좌상단 플레이어 대시. */
export default function TerritoryDash({ title, army, lord }: { title: string; army: ArmyCount | null; lord: LordId }) {
  const [me, setMe] = useState<TerritoryMe | null>(null);
  // 금·석재·나무·철광석 (성 내정 갱신 알림으로 받는다)
  const [res, setRes] = useState<{ gold: number; stone: number; wood: number; iron: number } | null>(null);
  useEffect(() => {
    const apply = (v: CityViewData | null): void => {
      if (v) setRes({ gold: v.gold, stone: v.state.res.stone, wood: v.state.res.wood, iron: v.state.res.iron });
    };
    apply(lastCityView());
    const on = (e: Event): void => apply((e as CustomEvent<CityViewData>).detail);
    window.addEventListener(CITY_EVENT, on);
    return () => window.removeEventListener(CITY_EVENT, on);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/territory/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (cancelled || !data || typeof data !== "object") {
          return;
        }
        const payload = data as Record<string, unknown>;
        if (payload.ok !== true) {
          return;
        }
        const next: TerritoryMe = {
          nickname: typeof payload.nickname === "string" ? payload.nickname.trim() : "",
          class: typeof payload.class === "string" ? payload.class : "slave",
          influence: typeof payload.influence === "number" ? payload.influence : 0,
          ownedCastles: typeof payload.ownedCastles === "number" ? payload.ownedCastles : 0,
          unitsAlive:
            typeof payload.unitsAlive === "number" ? payload.unitsAlive : 0,
          unitCap: typeof payload.unitCap === "number" ? payload.unitCap : 0,
          contribution:
            typeof payload.contribution === "number" ? payload.contribution : 0,
        };
        setMe(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const shown = army ?? me;
  const resources = [["gold", res?.gold ?? me?.influence], ["stone", res?.stone], ["wood", res?.wood], ["iron", res?.iron]] as const;
  return (
    <section aria-label="영토전 지휘 상황" className="pointer-events-auto w-[min(17.5rem,72vw)]">
      <div className="gx-panel-dark relative ml-5 flex h-[58px] items-center gap-2 pr-3 pl-12">
        <span className="absolute -left-5 grid size-[68px] place-items-center overflow-hidden rounded-full border-[3px] border-[#35200f] bg-[radial-gradient(circle_at_50%_30%,#fff4cf,#d79b43)] shadow-[inset_0_0_0_2px_#ffd166,0_4px_8px_#0008]">
          <UiImage src={`/map-assets/lords/${lord}-portrait.webp`} size={64} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-base leading-tight">{me?.nickname || "내 영지"}</p>
          <div className="flex items-center gap-2.5 text-sm leading-tight tabular-nums text-[#ffd9a0]">
            <span className="flex items-center gap-0.5" title={title}><DashboardIcon kind={title === "국왕" ? "king" : title === "제후" ? "vassal" : "chief"} size={22} />{title}</span>
            <span className="flex items-center gap-0.5" title="보유 성"><Castle aria-label="보유 성" size={18} />{me?.ownedCastles ?? "·"}</span>
            <span className="flex items-center gap-0.5" title="부대"><Flag aria-label="부대" size={17} />{shown ? `${shown.unitsAlive}/${shown.unitCap}` : "·"}</span>
          </div>
        </div>
      </div>
      <dl aria-label="자원" className="mt-2 grid grid-cols-2 gap-x-1.5 gap-y-1.5">
        {resources.map(([kind, amount]) => (
          <div key={kind} className="gx-pill" title={RESOURCE_LABEL[kind]}>
            <dt><span className="sr-only">{RESOURCE_LABEL[kind]}</span><ResourceIcon kind={kind} size={34} className="-my-1.5" /></dt>
            <dd className="flex-1 text-center">{amount === undefined ? "…" : fmtNum(amount)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
