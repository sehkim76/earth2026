"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";

import { BookOpen, GraduationCap, Hammer, Sailboat, Swords } from "lucide-react";

import type { CastleBurn } from "@/lib/castle-side";
import type { LordId } from "@/lib/lord-roster";
import type { BattlePlace } from "@/lib/mass-battle/terrain";
import { CommanderPortrait } from "@/components/territory/commander-portrait";
import { GameBar, LevelBadge } from "@/components/ui/game-ui";
import type { CityLotKey } from "@/components/city/city-scene-models";
import type { ShipSpotKey } from "@/components/city/harbor-dock";
import { createCityWorld, type CityDistrict, type CitySpotKey, type CityWorld } from "@/components/city/city-scene-engine";

export interface CitySceneLot {
  key: CityLotKey;
  name: string;
  level: number;
  /** 성벽에 세운 치의 수 */
  chi?: number;
  /** 공사 중 */
  building: boolean;
  /** 훈련 중 */
  training: boolean;
  researching: boolean;
  operating: boolean;
  /** 공사·훈련 진행률 0~100 */
  progress: number;
  /** 남은 시간 글자 */
  remain: string | null;
}

export interface CityPatrolMember {
  defending: boolean;
  id: string;
  name: string;
  lordCharacter?: LordId;
}

export interface CitySceneFleet {
  key: ShipSpotKey;
  name: string;
  /** 항구에 머무는 배와 만든 배 */
  docked: number;
  owned: number;
}

interface CityScene3DProps {
  fleet: CitySceneFleet[];
  patrol: CityPatrolMember[];
  lots: CitySceneLot[];
  harbor?: boolean;
  /** 항구 둘레의 실제 지형 (처음 받은 값만 쓴다) */
  place?: BattlePlace | null;
  district: CityDistrict;
  siege: { fighting: boolean; burn: CastleBurn; wallLevel: number };
  selected: CitySpotKey | null;
  onSelect: (key: CitySpotKey) => void;
}

/** 성 안 3D 마당 (three.js). 이름표는 3D 위치를 따라다니는 HTML. */
export default function CityScene3D({ lots, fleet, harbor = false, place = null, patrol, district, siege: { fighting, burn, wallLevel }, selected, onSelect }: CityScene3DProps): ReactElement | null {
  const [unavailable, setUnavailable] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<CityWorld | null>(null);
  const labelsRef = useRef(new Map<CitySpotKey, HTMLDivElement>());
  const patrolLabels = useRef(new Map<string, HTMLDivElement>());
  const onSelectRef = useRef(onSelect);
  const placeRef = useRef(place);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const labels = labelsRef.current;
    let world: CityWorld;
    try {
      world = createCityWorld(host, {
        onPick: (k) => onSelectRef.current(k),
        patrolLabelFor: (id) => patrolLabels.current.get(id) ?? null,
        labelFor: (k) => labels.get(k) ?? null,
        harbor,
        place: placeRef.current,
      });
    } catch (error) {
      console.error("[city] 3D renderer unavailable", error);
      const timer = window.setTimeout(() => setUnavailable(true), 0);
      return () => window.clearTimeout(timer);
    }
    worldRef.current = world;
    return () => {
      world.dispose();
      worldRef.current = null;
    };
  }, [harbor]);

  useEffect(() => {
    worldRef.current?.setPatrol(patrol, wallLevel);
  }, [patrol, wallLevel]);

  const lotSig = lots.map((l) => `${l.key}:${l.level}:${l.building ? 1 : 0}:${l.operating ? 1 : 0}:${l.chi ?? 0}`).join(",");
  useEffect(() => {
    worldRef.current?.setLots(lots.map((l) => ({ key: l.key, level: l.level, building: l.building, operating: l.operating, chi: l.chi })));
    // lotSig가 바뀔 때만 다시 짓는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lotSig]);

  const fleetSig = fleet.map((f) => `${f.key}:${f.docked}`).join(",");
  useEffect(() => {
    if (!fleetSig) return;
    const docked = Object.fromEntries(fleet.map((f) => [f.key, f.docked]));
    worldRef.current?.setFleet({ "ship-fishing": 0, "ship-trade": 0, "ship-war": 0, ...docked });
    // fleetSig가 바뀔 때만 다시 띄운다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fleetSig]);

  useEffect(() => {
    worldRef.current?.setDistrict(district);
  }, [district]);

  useEffect(() => {
    worldRef.current?.setSiege({ fighting, burn, wallLevel });
  }, [fighting, burn, wallLevel]);

  useEffect(() => {
    worldRef.current?.setSelected(selected);
  }, [selected]);

  if (unavailable) {
    return (
      <div className={`absolute inset-x-3 top-48 overflow-y-auto pb-6 text-[#f8e7c5] sm:left-5 sm:right-auto sm:w-80 md:bottom-0 ${district === "buildings" && !selected ? "bottom-0" : "bottom-[46%]"}`}>
        <p className="mb-2 text-sm">3D 화면을 사용할 수 없습니다. 목록에서 건물을 선택하세요.</p>
        <div className="grid grid-cols-2 gap-2">
          {lots.map((lot) => (
            <button key={lot.key} type="button" data-city-surface="button" className="min-h-11 px-2 text-sm" onClick={() => onSelect(lot.key)}>
              {lot.name}{lot.key !== "gyeongdang" && (lot.level ? ` · Lv.${lot.level}` : " · 미건설")}
            </button>
          ))}
          {fleet.map((f) => (
            <button key={f.key} type="button" data-city-surface="button" className="min-h-11 px-2 text-sm" onClick={() => onSelect(f.key)}>{f.name} · {f.docked}/{f.owned}척</button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 overflow-hidden">
      <div ref={hostRef} className="absolute inset-0" />
      <div data-city-labels className="pointer-events-none absolute inset-0">
        {lots.map((l) => (
          <div
            key={l.key}
            ref={(el) => {
              if (el) labelsRef.current.set(l.key, el);
              else labelsRef.current.delete(l.key);
            }}
            className="absolute left-0 top-0"
            style={{ transform: "translate(-9999px, 0)", visibility: "hidden" }}
          >
            <button
              type="button"
              onClick={() => onSelect(l.key)}
              data-selected={selected === l.key}
              className="city-tag pointer-events-auto flex min-h-11 flex-col items-center justify-end"
            >
              {l.building || l.training || l.researching ? (
                <span className="mb-0.5 flex items-center gap-1">
                  <span aria-hidden="true" className="gx-bob grid size-8 place-items-center rounded-full border-2 border-[#35200f] bg-[#ffd166] text-[#5a3110]">
                    {l.building ? <Hammer size={18} strokeWidth={2.6} /> : l.researching ? <BookOpen size={18} strokeWidth={2.6} /> : <Swords size={18} strokeWidth={2.6} />}
                  </span>
                  <GameBar value={l.progress} tone={l.building ? "gold" : "blue"} busy className="w-24"
                    label={`${l.name} ${l.building ? "공사" : l.researching ? "연구" : l.key === "gyeongdang" ? "육성" : "훈련"} 진행률`}>
                    {l.remain}
                  </GameBar>
                </span>
              ) : null}
              <span className={`flex items-center gap-1 rounded-full border-2 py-0.5 pr-2.5 pl-0.5 text-sm leading-none ${
                l.level > 0 ? "border-[#35200f] bg-[#4a2c14eb] text-[#fff4d8]" : "border-dashed border-[#ffe9bd] bg-black/55 text-[#ffe9bd]"
              }`}>
                {l.key === "gyeongdang" ? <GraduationCap aria-hidden="true" size={22} className="ml-1 text-[#ffd166]" /> :
                  l.level > 0 ? <LevelBadge level={l.level} /> : <span className="gx-level" aria-label="짓지 않음">+</span>}
                {l.name}
              </span>
            </button>
          </div>
        ))}
        {fleet.filter((f) => f.owned > 0).map((f) => (
          <div
            key={f.key}
            ref={(el) => {
              if (el) labelsRef.current.set(f.key, el);
              else labelsRef.current.delete(f.key);
            }}
            className="absolute left-0 top-0"
            style={{ transform: "translate(-9999px, 0)", visibility: "hidden" }}
          >
            <button type="button" onClick={() => onSelect(f.key)} data-selected={selected === f.key} aria-label={`${f.name} ${f.owned}척 중 ${f.docked}척 정박`}
              className="city-tag pointer-events-auto flex min-h-11 flex-col items-center justify-end">
              <span className="flex items-center gap-1 rounded-full border-2 border-[#35200f] bg-[#1f4a63eb] px-2.5 py-1 text-sm leading-none text-[#e6f6ff]">
                <Sailboat aria-hidden="true" size={18} />{f.name} {f.docked}/{f.owned}
              </span>
            </button>
          </div>
        ))}
        {patrol.map((member) => (
          <div key={member.id} data-city-patrol={member.id} data-duty={member.defending ? "wall" : "courtyard"}
            ref={(el) => { if (el) patrolLabels.current.set(member.id, el); else patrolLabels.current.delete(member.id); }}
            style={{ visibility: "hidden" }}
            className="pointer-events-none absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap rounded-lg border border-[#bc9557] bg-[#fff3d8] p-0.5 pr-2 text-xs text-[#36291d] shadow-md after:absolute after:left-1/2 after:top-full after:-ml-1 after:border-x-4 after:border-t-[5px] after:border-x-transparent after:border-t-[#bc9557] [&>img]:size-6 [&>svg]:size-6">
            <CommanderPortrait compact seed={member.id} lordCharacter={member.lordCharacter} />
            {member.name}
          </div>
        ))}
      </div>
    </div>
  );
}
