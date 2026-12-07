"use client";

import { useState, type ReactElement } from "react";

import CityScene3D, { type CitySceneLot } from "@/components/city/CityScene3D";
import { LOTS, type CityLotKey } from "@/components/city/city-scene-models";

interface CityDemoProps {
  level: number;
}

/** 개발용: 모든 건물을 같은 레벨로 세운 성 안 장면. */
export function CityDemo({ level }: CityDemoProps): ReactElement {
  const [selected, setSelected] = useState<CityLotKey | null>(null);
  const lots: CitySceneLot[] = (Object.keys(LOTS) as CityLotKey[]).map((key) => ({
    key,
    name: key,
    level,
    building: false,
    training: false,
    researching: false,
    operating: false,
    progress: 0,
    remain: null,
  }));
  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <CityScene3D
        lots={lots}
        patrol={[]}
        district="buildings"
        siege={{ active: false, wallLevel: level }}
        selected={selected}
        onSelect={setSelected}
      />
    </div>
  );
}
