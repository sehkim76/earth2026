"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";

import type { LordId } from "@/lib/lord-roster";
import { CommanderPortrait } from "@/components/territory/commander-portrait";
import type { CityLotKey } from "@/components/city/city-scene-models";
import type { CitySceneEditor } from "@/components/city/city-layout-editor";
import { createCityWorld, type CityDistrict, type CityWorld } from "@/components/city/city-scene-engine";

export interface CitySceneLot {
  key: CityLotKey;
  name: string;
  level: number;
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

interface CityScene3DProps {
  patrol: CityPatrolMember[];
  lots: CitySceneLot[];
  district: CityDistrict;
  siege: { active: boolean; wallLevel: number };
  selected: CityLotKey | null;
  onSelect: (key: CityLotKey) => void;
  editor: CitySceneEditor;
}

/** 성 안 3D 마당 (three.js). 이름표는 3D 위치를 따라다니는 HTML. */
export default function CityScene3D({ lots, patrol, district, siege: { active, wallLevel }, selected, onSelect, editor }: CityScene3DProps): ReactElement | null {
  const [unavailable, setUnavailable] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<CityWorld | null>(null);
  const labelsRef = useRef(new Map<CityLotKey, HTMLDivElement>());
  const patrolLabels = useRef(new Map<string, HTMLDivElement>());
  const onSelectRef = useRef(onSelect);
  const editorRef = useRef(editor);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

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
        onEditSelect: (id) => editorRef.current.onSelect(id),
        onEditChange: (layout) => editorRef.current.onChange(layout),
        onEditBlocked: () => editorRef.current.onBlocked(),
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
  }, []);

  const { editing, selectedId } = editor;
  // 서버 갱신마다 새 객체가 오므로 내용이 바뀔 때만 다시 놓는다
  const layoutSig = JSON.stringify(editor.layout);
  useEffect(() => {
    worldRef.current?.setLayout(JSON.parse(layoutSig) as CitySceneEditor["layout"]);
  }, [layoutSig]);

  useEffect(() => {
    worldRef.current?.setEditing(editing, selectedId);
  }, [editing, selectedId]);

  useEffect(() => {
    worldRef.current?.setPatrol(patrol, wallLevel);
  }, [patrol, wallLevel]);

  const lotSig = lots.map((l) => `${l.key}:${l.level}:${l.building ? 1 : 0}:${l.operating ? 1 : 0}`).join(",");
  useEffect(() => {
    worldRef.current?.setLots(lots.map((l) => ({ key: l.key, level: l.level, building: l.building, operating: l.operating })));
    // lotSig가 바뀔 때만 다시 짓는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lotSig]);

  useEffect(() => {
    worldRef.current?.setDistrict(district);
  }, [district]);

  useEffect(() => {
    worldRef.current?.setSiege(active, wallLevel);
  }, [active, wallLevel]);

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
              disabled={editing}
              onClick={() => onSelect(l.key)}
              className={`${editing ? "pointer-events-none" : "pointer-events-auto"} flex flex-col items-center drop-shadow-[0_2px_3px_rgba(0,0,0,0.55)] transition active:scale-95 ${
                selected === l.key ? "scale-110" : ""
              }`}
            >
              {l.building || l.training || l.researching ? (
                <span
                  className={`mb-0.5 flex items-center gap-1 rounded-full px-1.5 py-[1px] text-[10px] font-black tabular-nums text-white ${
                    l.building ? "bg-[#c9852a]" : "bg-[#8e2f2f]"
                  }`}
                >
                  {l.building ? "공사" : l.researching ? "연구" : l.key === "gyeongdang" ? "육성" : "훈련"}
                  {l.remain ? <span>{l.remain}</span> : null}
                </span>
              ) : null}
              <span
                className={`flex items-center overflow-hidden rounded-md border text-[11px] font-black leading-none ${
                  l.level > 0 ? "border-[#e7c66f] bg-[#2a2016]/88 text-[#fff4d8]" : "border-dashed border-[#f3e8ce]/80 bg-black/45 text-[#f3e8ce]"
                }`}
              >
                <span className={`px-1.5 py-1 ${l.level > 0 ? "bg-[#e7c66f] text-[#2a2016]" : "bg-[#f3e8ce]/25"}`}>
                  {l.key === "gyeongdang" ? "弓" : l.level > 0 ? l.level : "+"}
                </span>
                <span className="px-1.5 py-1">{l.name}</span>
              </span>
              {l.building || l.training || l.researching ? (
                <span className="mt-0.5 h-1 w-14 overflow-hidden rounded bg-black/60">
                  <span
                    className={`block h-full ${l.building ? "bg-[#f0d99d]" : "bg-[#e88a7a]"}`}
                    style={{ width: `${Math.round(l.progress)}%` }}
                  />
                </span>
              ) : null}
            </button>
          </div>
        ))}
        {patrol.map((member) => (
          <div key={member.id} data-city-patrol={member.id} data-duty={member.defending ? "wall" : "courtyard"}
            ref={(el) => { if (el) patrolLabels.current.set(member.id, el); else patrolLabels.current.delete(member.id); }}
            style={{ visibility: "hidden" }}
            className="pointer-events-none absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap rounded-lg border border-[#bc9557] bg-[#fff3d8] p-0.5 pr-2 text-[11px] font-black text-[#36291d] shadow-md after:absolute after:left-1/2 after:top-full after:-ml-1 after:border-x-4 after:border-t-[5px] after:border-x-transparent after:border-t-[#bc9557] [&>img]:size-6 [&>svg]:size-6">
            <CommanderPortrait compact seed={member.id} lordCharacter={member.lordCharacter} />
            {member.name}
          </div>
        ))}
      </div>
    </div>
  );
}
