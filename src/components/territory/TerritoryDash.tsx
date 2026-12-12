"use client";

import { useEffect, useState } from "react";

import { CITY_EVENT, fmtNum, lastCityView, type CityViewData } from "@/components/city/city-client";
import { ResourceIcon } from "@/components/city/CityIcons";
import { DashboardIcon } from "@/components/territory/dashboard-icon";

import type { ArmyCount } from "@/lib/units";

interface TerritoryMe extends ArmyCount {
  nickname: string;
  class: string;
  influence: number;
  ownedCastles: number;
  contribution: number;
}

const ROLL_DIGIT_PX = 20;

/** 슬롯머신식 숫자 롤러 (자릿수별 세로 릴). */
function RollingNumber({ value }: { value: number }) {
  const digits = String(Math.max(0, Math.trunc(value))).split("");
  return (
    <span
      className="flex h-5 items-center leading-none tabular-nums"
      aria-label={String(value)}
    >
      {digits.map((digit, index) => (
        <span
          key={`${index}-${digits.length}`}
          className="inline-block h-5 w-[0.62em] overflow-hidden text-center"
        >
          <span
            className="flex flex-col"
            style={{
              transform: `translateY(${-(Number(digit) * ROLL_DIGIT_PX)}px)`,
              transition: `transform 0.7s cubic-bezier(0.2, 0.7, 0.2, 1) ${index * 90}ms`,
            }}
          >
            {["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
              <span
                key={d}
                className="flex h-5 items-center justify-center text-sm font-extrabold leading-none"
              >
                {d}
              </span>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}

/** 영토전 모드 좌상단 플레이어 대시. */
export default function TerritoryDash({ title, army }: { title: string; army: ArmyCount | null }) {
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

  if (!me) {
    return (
      <div className="joseon-dashboard pointer-events-auto w-max max-w-[72vw] whitespace-nowrap rounded-2xl border border-[#b9995d]/70 bg-[#14201f]/95 p-3 text-[#f3e8ce]">
        <p className="flex items-center gap-1 text-sm font-black"><DashboardIcon kind="scroll" />영지 상황판</p>
        <p className="mt-1 text-xs text-[#c8bea8]">전황을 불러오는 중…</p>
      </div>
    );
  }

  return (
    <section
      aria-label="영토전 지휘 상황"
      className="joseon-dashboard pointer-events-auto w-max max-w-[72vw] overflow-hidden rounded-2xl border border-[#b9995d]/75 bg-[#14201f]/95 text-[#f3e8ce]"
    >
      <header className="flex items-center gap-2 whitespace-nowrap bg-[#1c2c28] px-2.5 py-1.5">
        <p className="flex items-center gap-1 text-xs font-black leading-none"><DashboardIcon kind="scroll" size={20} /><span className="max-w-[40vw] truncate">{me.nickname || "영지 상황판"}</span></p>
        <span className="inline-flex items-center gap-1 rounded-md bg-[#344333] px-1.5 py-0.5 text-[11px] font-black text-[#f0d99d]">
          <DashboardIcon kind={title === "국왕" ? "king" : title === "제후" ? "vassal" : "chief"} />
          {title}
        </span>
      </header>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-[#263631] px-2.5 py-1">
        <div className="inline-flex items-center gap-1 whitespace-nowrap" title="보유 성">
          <span className="flex items-center gap-1 text-[11px] font-bold text-[#e3d6bb]"><DashboardIcon kind="gate" />성</span>
          <span className="text-sm font-black leading-none tabular-nums">{me.ownedCastles}</span>
        </div>
        <div className="inline-flex items-center gap-1 whitespace-nowrap" title="부대">
          <span className="flex items-center gap-1 text-[11px] font-bold text-[#e3d6bb]"><DashboardIcon kind="soldier" />부대</span>
          <span className="text-sm font-black leading-none tabular-nums">{(army ?? me).unitsAlive}/{(army ?? me).unitCap}</span>
        </div>
        <div className="inline-flex items-center gap-1 whitespace-nowrap" title="전투 승리">
          <span className="flex items-center gap-1 text-[11px] font-bold text-[#e3d6bb]"><DashboardIcon kind="victory" />승리</span>
          <span className="text-sm font-black leading-none tabular-nums"><RollingNumber value={me.contribution} /></span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-[#b9995d]/30 bg-[#1c2c28] px-2.5 py-1 text-[13px] font-black tabular-nums" aria-label="자원">
        <span title="금" aria-label="금" className="inline-flex items-center gap-1 whitespace-nowrap text-[#f0d99d]"><ResourceIcon kind="gold" size={24} />{fmtNum(res?.gold ?? me.influence)}</span>
        {res ? (
          <>
            <span title="석재" aria-label="석재" className="inline-flex items-center gap-1 whitespace-nowrap text-[#cfd6dc]"><ResourceIcon kind="stone" size={24} />{fmtNum(res.stone)}</span>
            <span title="나무" aria-label="나무" className="inline-flex items-center gap-1 whitespace-nowrap text-[#b8d98a]"><ResourceIcon kind="wood" size={24} />{fmtNum(res.wood)}</span>
            <span title="철광석" aria-label="철광석" className="inline-flex items-center gap-1 whitespace-nowrap text-[#9fb4cc]"><ResourceIcon kind="iron" size={24} />{fmtNum(res.iron)}</span>
          </>
        ) : null}
      </div>
    </section>
  );
}
