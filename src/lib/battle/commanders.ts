// 지휘관 종류 이름·경험치/레벨 규칙.

import type { CommanderKind } from "./types";

export const MAX_LEVEL = 10;
export const LORD_MAX_LEVEL = 100;

export function commanderLevelCap(id: string): number {
  return id === "lord" ? LORD_MAX_LEVEL : MAX_LEVEL;
}

export const COMMANDER_KIND_LABEL: Readonly<Record<CommanderKind, string>> = {
  lord: "영주",
  infantry: "보병 부대",
  archer: "궁병 부대",
  cavalry: "기병 부대",
  mage: "공성 부대",
  cannon: "대포 부대",
  outlaw: "무법자",
  garrison: "성 수비대",
};

// ---------------------------------------------------------------------------
// 경험치 / 레벨
// ---------------------------------------------------------------------------

/** level → level+1 에 필요한 경험치 = round(100 × level^1.5) */
export function xpToNextLevel(level: number): number {
  return Math.round(100 * Math.pow(Math.max(1, Math.min(LORD_MAX_LEVEL, Math.floor(level))), 1.5));
}

const XP_THRESHOLDS: number[] = [0, 0];
for (let level = 2; level <= LORD_MAX_LEVEL; level++) {
  XP_THRESHOLDS[level] = XP_THRESHOLDS[level - 1] + xpToNextLevel(level - 1);
}

export function xpForLevel(level: number): number {
  return XP_THRESHOLDS[Math.max(1, Math.min(LORD_MAX_LEVEL, Math.floor(level)))];
}

export function levelFromXp(xp: number, id = ""): number {
  let level = 1;
  const max = commanderLevelCap(id);
  while (level < max && xp >= XP_THRESHOLDS[level + 1]) level++;
  return level;
}

export const XP_AWARD = {
  participate: 10,
  win: 30,
  killPerSoldier: 2,
  /** 사냥감 등급별 */
  outlawWin: { 1: 20, 2: 60, 3: 150 },
} as const;

export interface BattleXpInput {
  won: boolean;
  /** 처치한 적 병사 수 */
  kills: number;
  /** 무법자 전투면 그 등급 */
  outlawTier: 1 | 2 | 3 | null;
}

/** 한 전투에서 얻는 경험치 */
export function battleXp(input: BattleXpInput): number {
  let xp = XP_AWARD.participate + XP_AWARD.killPerSoldier * Math.max(0, input.kills);
  if (input.won) xp += XP_AWARD.win + (input.outlawTier ? XP_AWARD.outlawWin[input.outlawTier] : 0);
  return xp;
}
