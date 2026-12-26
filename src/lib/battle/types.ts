// 지휘관 공용 타입 (순수, 서버·화면 공용).

/** 지휘관 종류 (outlaw·garrison 은 전투 상대 표시용) */
export type CommanderKind =
  | "lord"
  | "infantry"
  | "archer"
  | "cavalry"
  | "mage"
  | "cannon"
  | "outlaw"
  | "garrison";
