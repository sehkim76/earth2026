// 대규모 전투 예상 승률 (순수 계산, 클라이언트용).
// 지도 무법자 이름표 색·편성 화면이 서버와 같은 군대 구성(buildArmy·outlawArmy)으로 계산한다.

import type { TroopCounts } from "@/lib/city";
import { battleScale, buildArmy, commandersTroops, estimateMassWinRate, outlawArmy, outlawTroops, type ArmyCommander, type CommanderKind } from "@/lib/mass-battle/armies";

export interface EstimateCommander {
  troops?: TroopCounts;
  kind: CommanderKind;
  name: string;
  level: number;
}

/** 출전 순서 (첫 번째가 선두) */
export type EstimateFormation = EstimateCommander[];

/** 가용 지휘관 → 추천 출전 순서 (영주 먼저, 그다음 레벨 높은 순, 최대 5기) */
export function recommendFormation(list: EstimateCommander[]): EstimateFormation {
  return [...list].sort((a, b) => (a.kind === "lord" ? -1 : b.kind === "lord" ? 1 : b.level - a.level)).slice(0, 5);
}

function toArmy(list: EstimateFormation): ArmyCommander[] {
  return list.map((c) => ({ commanderId: null, name: c.name, kind: c.kind, level: c.level, troops: c.troops ?? null, mult: null }));
}

/** 무법자 무리 상대 예상 승률(%) */
export function estimateWinRate(formation: EstimateFormation, tier: 1 | 2 | 3): number | null {
  if (!formation.length) return null;
  const mine = toArmy(formation);
  const scale = battleScale(commandersTroops(mine), outlawTroops(tier));
  return estimateMassWinRate(buildArmy(mine, scale).army.squads, outlawArmy(tier, scale).army.squads);
}

export type OutlawDifficulty = "easy" | "even" | "hard";

/** 예상 승률 → 난이도 (쉬움 70% 이상, 보통 40% 이상, 어려움 그 밖) */
export function difficultyOf(winRate: number | null): OutlawDifficulty | null {
  if (winRate === null) return null;
  return winRate >= 70 ? "easy" : winRate >= 40 ? "even" : "hard";
}
