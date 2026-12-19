"use client";

import { useCallback, useState, type ReactElement } from "react";

import type { CityLayout } from "@/lib/city-layout";
import CityScene3D, { type CityPatrolMember, type CitySceneLot } from "@/components/city/CityScene3D";
import { CityLayoutBar, useCityLayoutDraft } from "@/components/city/city-layout-editor";
import { LOTS, type CityLotKey } from "@/components/city/city-scene-models";

import "@/components/city/city-interface.css";

interface CityDemoProps {
  level: number;
  /** 모든 자리를 공사 중으로 (공사장 일꾼 확인용) */
  building?: boolean;
}

/** 순찰 확인용: 성벽 위 병사 둘, 마당의 병사 하나와 영주 하나 */
const DEMO_PATROL: CityPatrolMember[] = [
  { id: "demo-wall-1", name: "병사", defending: true },
  { id: "demo-wall-2", name: "병사", defending: true },
  { id: "demo-yard-1", name: "병사", defending: false },
  { id: "demo-yard-2", name: "영주", defending: false, lordCharacter: "goguryeo-falcon" },
];

/** 개발용: 모든 건물을 같은 레벨로 세운 성 안 장면. */
export function CityDemo({ level, building = false }: CityDemoProps): ReactElement {
  const [selected, setSelected] = useState<CityLotKey | null>(null);
  const [layout, setLayout] = useState<CityLayout>({});
  const [blocked, setBlocked] = useState(0);
  const draft = useCityLayoutDraft(layout, useCallback(() => setBlocked((n) => n + 1), []));
  const lots: CitySceneLot[] = (Object.keys(LOTS) as CityLotKey[]).map((key) => ({
    key,
    name: key,
    level,
    building,
    training: false,
    researching: false,
    operating: true, // 건물 앞 일꾼까지 보이게
    progress: 0,
    remain: null,
  }));
  return (
    <div data-city-interface style={{ position: "fixed", inset: 0 }}>
      <CityScene3D
        lots={lots}
        patrol={DEMO_PATROL}
        district="buildings"
        siege={{ active: false, wallLevel: level }}
        selected={selected}
        onSelect={setSelected}
        editor={draft.scene}
      />
      {draft.scene.editing ? (
        <CityLayoutBar draft={draft} busy={false} onSave={() => {
          setLayout(draft.scene.layout);
          draft.stop();
        }} />
      ) : (
        <button type="button" onClick={draft.start} className="absolute top-2 left-2 bg-white px-3 py-2 text-sm">배치 편집</button>
      )}
      <output data-demo-blocked={blocked} data-demo-layout={JSON.stringify(draft.scene.layout)} hidden />
    </div>
  );
}
