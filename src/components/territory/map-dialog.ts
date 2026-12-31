import type { ResourceKind, ShipKind } from "@/lib/city";
import type { CitySpotKey } from "@/components/city/city-scene-engine";
import type { CastleBattleRequest } from "@/components/battle/AutoBattleHost";
/** 지도에서 고른 전투 상대 */
export type BattleTargetRequest =
  | { type: "outlaw"; wildId: number }
  /** ship: 군선에 탄 부대 */
  | { type: "unit" | "lord"; ownerId: string; targetId: string; name: string; ship?: boolean };

/** 지도 화면의 전투 요청 */
export interface OutlawBattleRequest {
  target: BattleTargetRequest;
  nonce: number;
  /** 선두로 세울 지휘관 ("lord" 또는 부대 id) — 지도에서 다가간 지휘관 */
  leadId?: string;
  firstSortie?: boolean;
  approachHold?: { id: string; until: number };
}

export interface MarkerPanel {
  title: string;
  lines: string[];
  /** 배처럼 따로 보여 줄 그림 */
  image?: string;
  wildId?: number;
  /** 다른 영주의 부대·영주 (공격 버튼) */
  pvpTarget?: { type: "unit" | "lord"; ownerId: string; targetId: string; name: string; ship?: boolean };
  /** 자원지 (일꾼 보내기 버튼) */
  resourceNodeId?: string;
  /** 자원지 그림과 남은 양 막대 */
  resource?: { kind: ResourceKind; left: number; total: number };
  bankMineId?: string;
  /** 바다에 나간 어선·무역선 (경로를 그린다) */
  voyageId?: string;
  /** 역마차에 탄 부대들 (누르면 그 부대를 연다) */
  riders?: { id: string; name: string; mine: boolean }[];
  eventKey?: string;
  isProximity?: boolean;
  lat?: number;
  lon?: number;
}

export interface ScoutResult {
  unitName: string;
  castles: { castleKey: string; name: string; distance: number; mine: boolean }[];
}

export type TerritorySheet = "units" | "move" | "rank" | "build" | "lands" | "court" | "chat";

export type WorkerSelection = { slot: number } | { foreignId: string };

type MapDialogView =
  | { kind: "worker"; selection: WorkerSelection }
  | { kind: "marker"; panel: MarkerPanel }
  | { kind: "castle"; castleKey: string }
  | { kind: "sheet"; sheet: TerritorySheet }
  /** 항구에 대 놓은 배 */
  | { kind: "dock"; castleKey: string; ship: ShipKind; count: number }
  | { kind: "action"; title: string; message: string }
  | { kind: "scout"; result: ScoutResult }
  | { kind: "outlawFormation"; request: OutlawBattleRequest }
  | { kind: "castleFormation"; request: CastleBattleRequest }
  | { kind: "city"; office?: CitySpotKey; castleKey?: string }
  | { kind: "homePrompt" | "settings" | "start" | "battle" };

/** 목록에서 연 상세 화면만 닫을 때 돌아갈 화면을 가진다. */
export type MapDialog = MapDialogView & { parent?: MapDialog };

/** 신하는 주인이 있는 남의 요새에만 들어간다 (영주성은 그 영주 한 사람의 본거지다). */
export function showsCastleMembership(kind: string, owner: string | null, isOwner: boolean): boolean {
  return !isOwner && owner !== null && kind !== "lord";
}
