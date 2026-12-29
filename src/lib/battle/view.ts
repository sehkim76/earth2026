// 지휘관 목록 API 계약 (GET /api/battle/commanders).

import type { TroopCounts } from "@/lib/city";
import type { CommanderKind } from "./types";

export interface BattleErrorResponse {
  ok: false;
  code: string;
  message?: string;
}

// GET /api/battle/commanders → CommandersResponse
// 지휘관 선택창용: 영주 + 내 부대의 레벨·출전 가능 여부·부상 해제 시각.

export interface CommanderListItem {
  troops?: TroopCounts;
  /** "lord" 또는 부대 id */
  id: string;
  /** 배치 병력이 더하는 체력·공격력 (영주성 내정) */
  bonusHp?: number;
  bonusAtk?: number;
  /** 배치 병력 수 */
  troopCount?: number;
  name: string;
  kind: CommanderKind;
  level: number;
  /** 부대 상태 (영주는 "field") */
  state: "field" | "training" | "garrisoned" | "dead";
  /** 부상 해제 시각(ms). 부상 중이 아니면 null */
  injuredUntil: number | null;
  /** 지금 출전할 수 있는지 (부상·상태 기준. 거리는 시작 시 서버가 확인) */
  available: boolean;
  /** 전투에서 져서 성으로 돌아가는 중 (귀환 말고 다른 명령 불가) */
  returning?: boolean;
  /** 내 성에서 멀어 병력을 늘릴 수 없다 (성 내정에서만 채운다) */
  far?: boolean;
  /** 부하의 지금 위치 (도착 시간 어림용) */
  at?: { lat: number; lon: number };
  /** 군선에 타고 있다 */
  ship?: boolean;
  /** 주둔 중인 성 (출전하면 주둔을 풀고 나간다) */
  garrisonCastle?: string | null;
  /** 누적 경험치 / 현재 레벨 시작 경험치 / 다음 레벨 경험치 (최대 레벨이면 null) */
  xp?: number;
  levelXpStart?: number;
  nextLevelXp?: number | null;
  /** 전투 전적 */
  wins?: number;
  battles?: number;
}

export interface CommandersResponse {
  ok: true;
  /** 서버 현재 시각(ms) — 부상 남은 시간 계산용 */
  serverNow: number;
  commanders: CommanderListItem[];
  /** 창고에 있는 식량 (출전 창 표시용) */
  food?: number;
}
