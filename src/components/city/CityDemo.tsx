"use client";

import { useState, type ReactElement } from "react";

import CityScene3D, { type CityPatrolMember, type CitySceneFleet, type CitySceneLot } from "@/components/city/CityScene3D";
import type { CitySpotKey } from "@/components/city/city-scene-engine";
import type { CastleBurn } from "@/lib/castle-side";
import { isBuiltIn, type Town } from "@/lib/city";
import type { BattlePlace } from "@/lib/mass-battle/terrain";
import { LOTS, type CityLotKey } from "@/components/city/city-scene-models";

interface CityDemoProps {
  level: number;
  /** 모든 자리를 공사 중으로 (공사장 일꾼 확인용) */
  building?: boolean;
  /** 성벽에 세울 치의 수 */
  chi?: number;
  /** 공성 중인 장면 (성벽 위 병사 확인용) */
  siege?: boolean;
  /** 불타는 정도 */
  burn?: CastleBurn;
  /** 항구나 역참으로 그린다. 항구는 place의 지형에 놓는다 */
  town?: Town;
  place?: BattlePlace;
}

/** 순찰 확인용: 성벽 위 병사 둘, 마당의 병사 하나와 영주 하나 */
const DEMO_FLEET: CitySceneFleet[] = [
  { key: "ship-fishing", name: "어선 부두", docked: 4, owned: 5 },
  { key: "ship-trade", name: "무역선 부두", docked: 2, owned: 2 },
  { key: "ship-war", name: "군선 부두", docked: 3, owned: 3 },
  { key: "ship-ferry", name: "여객선 부두", docked: 4, owned: 5 },
];
const DEMO_PATROL: CityPatrolMember[] = [
  { id: "demo-wall-1", name: "병사", defending: true },
  { id: "demo-wall-2", name: "병사", defending: true },
  { id: "demo-yard-1", name: "병사", defending: false },
  { id: "demo-yard-2", name: "영주", defending: false, lordCharacter: "goguryeo-falcon" },
];

/** 개발용: 모든 건물을 같은 레벨로 세운 성 안 장면. */
export function CityDemo({ level, building = false, chi = 0, siege = false, burn = 0, town, place }: CityDemoProps): ReactElement {
  const [selected, setSelected] = useState<CitySpotKey | null>(null);
  const lots: CitySceneLot[] = (Object.keys(LOTS) as CityLotKey[]).filter((key) => key === "gyeongdang" || isBuiltIn(key, town)).map((key) => ({
    key,
    name: key,
    level,
    chi: key === "wall" ? chi : undefined,
    building,
    training: false,
    researching: false,
    operating: true, // 건물 앞 일꾼까지 보이게
    progress: 0,
    remain: null,
  }));
  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <CityScene3D
        town={town}
        place={place}
        lots={lots}
        fleet={town === "harbor" ? DEMO_FLEET : []}
        patrol={DEMO_PATROL}
        district="buildings"
        siege={{ fighting: siege, burn, wallLevel: level }}
        selected={selected}
        onSelect={setSelected}
      />
    </div>
  );
}
