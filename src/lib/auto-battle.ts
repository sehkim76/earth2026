// 전투 공용 상수·타입 (순수, 서버·화면 공용). 전투 계산은 @/lib/mass-battle.

import type { TroopCounts } from "@/lib/city";
import type { LordId } from "@/lib/lord-roster";

/** 무법자·상대 부대·영주 공격 가능 거리 (m). 멀면 지도에서 먼저 다가간 뒤 전투한다. */
export const ATTACK_RANGE_M = 20;
/** 서버 판정 여유 (영주 위치 기록 주기·이동 보간 오차) */
export const ATTACK_RANGE_SLACK_M = 10;
/** 행군 없이 바로 공성을 여는 거리 (m). 행군은 성 앞 32m(CASTLE_STOP_M)에서 멈춘다. */
export const SIEGE_ADJACENT_M = 50;

export type AutoUnitKind = "lord" | "infantry" | "archer" | "cavalry" | "mage" | "cannon";

/** 출전 지휘관 한 명 (서버가 지휘관 목록에서 확인한 값) */
export interface AutoSlot {
  lordId?: LordId;
  troops?: TroopCounts;
  kind: AutoUnitKind;
  name: string;
  level: number;
  /** 병력(보병·궁병·기병·공성병)이 더하는 체력·공격력 (영주성 내정) */
  bonusHp?: number;
  bonusAtk?: number;
}

export type AutoFormation = Array<AutoSlot | null>;

/** 무법자 등급별 표시 레벨 (지도 이름표·패널) */
export const OUTLAW_AUTO_LEVEL: Readonly<Record<1 | 2 | 3, number>> = { 1: 1, 2: 2, 3: 3 };

/** 무법자 등급별 권장 전력 (대규모 전투 모의전 기준, 2026-12-16 조정) */
export const OUTLAW_AUTO_ADVICE: Readonly<Record<1 | 2 | 3, string>> = {
  1: "영주 혼자도 충분",
  2: "영주 + 병력 있는 부대 1기 이상",
  3: "영주 Lv.3 + 부대 3기 이상",
};
