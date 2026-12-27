// 건물·병종·자원 그림. 게임 안 3D 모델을 투명 배경으로 구운 이미지를 쓴다.

import type { ReactElement } from "react";

import type { BuildingKey, ResourceKind, Town, TroopKind } from "@/lib/city";
import { cn } from "@/lib/utils";

/** 건물 레벨에 맞는 모습의 단계 (성 안 3D 모델과 같은 기준) */
const tierOf = (level: number): number => (level <= 3 ? 1 : level <= 6 ? 2 : level <= 9 ? 3 : 4);

export type UnitImageKind = "soldier" | "archer" | "horse" | "siege" | "cannon" | "farmer" | "woodcutter" | "stonemason" | "builder" | "scholar";

const TROOP_IMAGE: Readonly<Record<TroopKind, UnitImageKind>> = {
  infantry: "soldier",
  archer: "archer",
  cavalry: "horse",
  mage: "siege",
  cannon: "cannon",
};

function Picture({ src, size, className }: { src: string; size: number; className?: string }): ReactElement {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- 이미 줄여 둔 작은 아이콘이라 최적화 서버를 거치지 않는다
    <img src={src} alt="" width={size} height={size} draggable={false} className={cn("pointer-events-none shrink-0 object-contain", className)} style={{ width: size, height: size }} />
  );
}

/** 항구·역참에서 전용 건물로 바뀌는 자리 (city-glb의 TOWN_LOTS와 같다. 여기서 가져오면 three.js까지 딸려 온다) */
const TOWN_KINDS: Readonly<Record<Town, readonly string[]>> = { harbor: ["sawmill", "quarry", "camp", "academy", "tower"], station: ["keep", "mint", "sawmill"] };

export function BuildingIcon({ kind, level = 1, town, size = 48, className }: {
  kind: BuildingKey | "gyeongdang";
  level?: number;
  town?: Town;
  size?: number;
  className?: string;
}): ReactElement {
  if (town && TOWN_KINDS[town].includes(kind)) return <Picture src={`/ui/buildings/${town}-${kind}.webp`} size={size} className={className} />;
  const tier = kind === "gyeongdang" ? 1 : tierOf(level);
  return <Picture src={`/ui/buildings/${kind}-${tier}.webp`} size={size} className={className} />;
}

export function UnitImage({ kind, size = 40, className }: { kind: UnitImageKind; size?: number; className?: string }): ReactElement {
  return <Picture src={`/ui/units/${kind}.webp`} size={size} className={className} />;
}

export function TroopIcon({ kind, size = 32, className }: { kind: TroopKind; size?: number; className?: string }): ReactElement {
  return <UnitImage kind={TROOP_IMAGE[kind]} size={size} className={className} />;
}

export function ResourceIcon({ kind, size = 24, className }: { kind: ResourceKind; size?: number; className?: string }): ReactElement {
  return <Picture src={`/markers/resource-${kind}.webp`} size={size} className={className} />;
}

/** 지도 표식처럼 이미 있는 그림을 화면 부품으로 쓸 때 */
export function UiImage({ src, size = 60, className }: { src: string; size?: number; className?: string }): ReactElement {
  return <Picture src={src} size={size} className={className} />;
}
