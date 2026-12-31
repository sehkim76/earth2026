"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Castle, Check, ChevronRight, Clock, Crosshair, Crown, DoorOpen, Flag, Footprints, GraduationCap, Handshake, HeartPulse, House, LocateFixed, LogOut, MapPin, MessageCircle, Octagon, Sailboat, Shield, Swords, Telescope, Trophy, Wheat, X } from "lucide-react";

import { FirstOrders } from "@/components/territory/first-orders";
import { castleSheetImage, FortressProgress, FortressSheet } from "@/components/territory/fortress-sheet";
import { availableGatherWorkers, RESOURCE_LABEL, SHIP_LABEL, TOWN_LABEL, troopTotal, gatherParties, gatherPhase, isBuildingFortress, VOYAGE_PHASE_LABEL, WORKER_PHASE_LABEL, type VisibleWorker, type Voyage, type ShipKind, type LordReinforcement, type Town, type TroopCounts } from "@/lib/city";
import { STATIONS, townOf } from "@/lib/towns";
import type { LordId } from "@/lib/lord-roster";
import { noteServerTime, serverNow } from "@/lib/server-clock";
import { cn } from "@/lib/utils";
import { AlertSwitch } from "@/components/territory/alert-switch";
import { ChatSheet, useUnreadChat } from "@/components/territory/chat-sheet";
import { CourtSheet } from "@/components/territory/court-sheet";
import { NationCouncil, type NationCouncilState } from "@/components/territory/nation-council";
import { territoryOwnerColor } from "@/lib/territory-colors";
import { mapPollingActive, noteMapTravel, pollActiveMap } from "@/lib/map-polling";
import { CITY_EVENT, fetchCity, fmtRemain, whenLabel, type CityHome, type CityViewData, fmtNum } from "@/components/city/city-client";
import { CityView, SHIP_IMAGE, Warships, type CityCrewUnit } from "@/components/city/CityView";
import type { CitySpotKey } from "@/components/city/city-scene-engine";
import type { BattleTargetRequest } from "@/components/territory/map-dialog";
import type { SiegeMarchRequest } from "@/components/battle/AutoBattleHost";
import { startFieldBattle } from "@/components/battle/auto-battle-api";
import { ATTACK_RANGE_M, OUTLAW_AUTO_LEVEL } from "@/lib/auto-battle";
import { estimateWinRate, recommendFormation, type EstimateCommander } from "@/lib/auto-battle-estimate";
import { haversineM } from "@/lib/geo";
import { BOARD_REACH_M, HARBOR_BY_KEY, HARBORS, type HarborSite } from "@/lib/harbors";
import { OUTLAW_TIER_LABEL, outlawTierForId } from "@/lib/battle/outlaw";
import { castleAtDestination, routeBlocks, segmentBlocked, stopAtCastle, type CastleBlock } from "@/lib/castle-blocks";
import { DEFEAT_RETURN_SPEED_MULTIPLIER, unitTravelMs } from "@/lib/map-movement";
import { FASTEST_SAIL, fetchSeaWeather, voyageTimeFactor } from "@/lib/sea-weather";
import { estimateTrip, loadFerryNetwork, loadRails, needsFerry, nextTrains, planFerry, scheduleVoyage, type FerryVoyage } from "@/lib/ferries";
import { castleDefenderIds, CASTLE_DEFENDER_CAP, UNIT_GARRISON_CAP_PER_CASTLE, UNIT_GARRISON_DEFENSE_EACH, unitTrainingMs, activeUnits, armyCount, isAboardFerry, isFerryRide, isWarshipId, movePolyline, positionAtMoveTarget, totalFare, unusedFare } from "@/lib/units";
import type { ArmyCount, FerryRide, HomeSite, ShipLoss, UnitMoveTarget } from "@/lib/units";
import {
  ensureWalkableData,
  findWalkablePathRecursive,
  isWalkableGridSync,
  smoothPathLatLon,
  snapToNearestWalkableLocation,
} from "@/lib/walkable-client";

import { showsCastleMembership, type MapDialog, type TerritorySheet } from "@/components/territory/map-dialog";
import { DashboardIcon } from "@/components/territory/dashboard-icon";
import { CommanderPortrait } from "@/components/territory/commander-portrait";
import { RosterTroops } from "@/components/territory/roster-troops";
import { CommanderInfoCard } from "@/components/territory/CommanderInfoCard";
import { ResourceIcon, UiImage, UnitImage } from "@/components/city/CityIcons";
import { CloseButton, GameBar, GameButton, HelpTip, RoundButton, SwitchMark } from "@/components/ui/game-ui";

export interface TerritoryCastlePoint {
  eventKey: string;
  lat: number;
  lon: number;
  label: string;
}

/** 지도에서 보낸 공격 요청 (다가간 뒤 전투) */
export interface AttackApproachRequest {
  target: BattleTargetRequest;
  /** 추적 대상 id (getTrackTargetPosition 키) */
  trackId: string;
  name: string;
  nonce: number;
  firstSortie?: boolean;
}

export interface TrackTarget {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** 내 성·항구면 그 키 (따라가지 않고 도착해서 주둔한다) */
  castleKey?: string;
  /** 동맹국 성 (원군으로 들어간다) */
  ally?: boolean;
}

/** 내 영토 목록의 한 줄 */
interface OwnTerritory {
  castleKey: string;
  name: string;
  kind: string;
  siegeGauge: number;
  garrison: number;
  building: boolean;
}

interface TerritoryUIProps {
  territories: readonly OwnTerritory[];
  /** 다른 사람의 편. 목록에 없으면 그 외 세력이다 */
  playerSides: Readonly<Record<string, string>>;
  /** 그 나라의 성을 지도에서 연다 */
  onAllyCastle: (nationId: string) => void;
  guideKey: string;
  firstLord: boolean | null;
  selectedCharacter: LordId;
  playerNickname: string;
  castleKey: string | null;
  dialog: MapDialog | null;
  openDialog: (dialog: MapDialog, onlyIfIdle?: boolean) => void;
  closeDialog: (kind: MapDialog["kind"]) => void;
  castlePoints: TerritoryCastlePoint[];
  /** 같은 국가도 동맹도 아니라서 지나갈 수 없는 성 */
  castleBlocks: readonly CastleBlock[];
  myLocation: { lat: number; lon: number; accuracy?: number } | null;
  getMapCenter: () => { lat: number; lon: number } | null;
  panToLocation: (lat: number, lon: number) => void;
  /** 위치가 창(화면 좌표)에 가려질 때만 창 위쪽으로 지도를 옮긴다. follow면 가려지지 않아도 늘 옮긴다. */
  revealAbovePanel: (lat: number, lon: number, panel: DOMRect, follow: boolean) => void;
  /** 지도를 손으로 끌기 시작할 때 알린다. 돌려준 함수를 부르면 그만둔다. */
  onMapDrag: (listener: () => void) => () => void;
  getPlayerLocation: () => { lat: number; lon: number } | null;
  isLocationVisible: (lat: number, lon: number) => boolean;
  workerCity: CityViewData | null;
  joinableCastleKeys: ReadonlySet<string>;
  onReinforce: (march: LordReinforcement) => void;
  army: ArmyCount | null;
  onArmyChange: (army: ArmyCount) => void;
  onVisibleWorkers: (workers: VisibleWorker[]) => void;
  /** 내 항구의 배와 바다에 나간 배 */
  onFleets: (fleets: HarborFleet[]) => void;
  onUnitMarks: (marks: { id: string; name: string; lat: number; lon: number; mine: boolean; moving: boolean; selected: boolean; injured?: boolean; ship?: boolean; ownerId?: string; ownerName?: string; outlawTier?: 1 | 2 | 3; outlawWinRate?: number | null; moveTarget: { fromLat: number; fromLon: number; lat: number; lon: number; startedAt: number; endsAt: number; via: Array<{ lat: number; lon: number }> | null } | null }[]) => void;
  unitMarkerSelection: { id: string; nonce: number } | null;
  onUnitMarkerSelectionHandled: () => void;
  targetMarkerUrl: string | null;
  onMovePath: (path: Array<{ lat: number; lon: number }> | null) => void;
  onMoveDestination: (dest: { lat: number; lon: number } | null) => void;
  /** 이동 목표 지정 중 지도 중앙 좌표 (이동가능영역 표시용). */
  onMoveTargetCenter: (center: { lat: number; lon: number } | null) => void;
  /** 목적지 지정 중 출발점 (지도에 출발점→화면 중앙 점선 표시용). 지정 중이 아니면 null. */
  onMoveAimOrigin?: (origin: { lat: number; lon: number } | null) => void;
  /** 화면 중앙(조준점) 위의 추적 대상 (무법자·남의 부대·남의 영주)이나 내 성·항구. 없으면 null. */
  findTrackTargetAtCenter?: () => TrackTarget | null;
  /** 추적 대상의 현재 위치. 사라졌으면 null. */
  getTrackTargetPosition?: (targetId: string) => { lat: number; lon: number } | null;
  /** 공격 요청: 가까운 지휘관이 대상에게 다가간 뒤 전투를 연다 (지도 패널 「토벌」·「공격」). */
  attackApproach?: AttackApproachRequest | null;
  /** 편성 창에서 성이 멀다고 넘겨준 공성 행군 */
  siegeMarch?: SiegeMarchRequest | null;
  onSiegeMarchHandled?: () => void;
  onAttackApproachHandled?: () => void;
  /** 지도에서 선택된 행정구역 코드 (축성 동 자동 지정용). */
  dongCode: string | null;
  /** 플레이어가 위치한 동 코드 (중립 부대 스폰·조회 기준). */
  playerDongCode?: string | null;
  /** 화면에 보이는 동 시드 (동 코드 + 대표 좌표). */
  wildSeeds?: Array<{ dong: string; lat: number; lon: number }>;
  /** 값이 바뀌면 무법자 목록을 즉시 다시 조회한다 (전투 결과 반영용). */
  neutralRefreshNonce?: number;
  /** 축성 2단계: 위치 지정 모드 시작. */
  placingCastle: boolean;
  /** 내 요새 수 (짓고 있는 곳 포함) */
  fortressCount: number;
  onStartPlacement: (draft: CastleBuildDraft) => void;
  /** 위치 지정 완료/실패 알림 (표시용). */
  placementNotice: { id: number; message: string } | null;
  /** 나가기(로그아웃). */
  onExit: () => void;
  /** 영주(플레이어) 이동 주문 상태 (부대와 동일한 이동 지시 방식). */
  lordGarrisonCastle: string | null;
  onLordGarrisonChange: (castleKey: string | null) => void;
  lordMoveTarget?: UnitMoveTarget | null;
  /** 영주 이동 주문 등록. */
  onLordMoveOrder?: (target: UnitMoveTarget) => void;
  /** 영주 이동 중지. */
  onLordMoveStop?: () => void;
  /** 영주 시작 위치 지정 (위치 미확인 시 지도 중앙을 기점으로 삼는다). */
  onLordSetBase?: (pos: { lat: number; lon: number }) => void;
  /** 영토전 시작 위치 (시작지점 버튼용). */
  territoryStart?: { lat: number; lon: number; sido: string; sigungu: string; dong: string } | null;
  /** 내가 주인인 성 키 (성 메뉴 "나의 성" 목록용). */
  ownedCastleKeys?: string[];
  /** 신하 신청이 와 있는 내 요새 */
  joinRequestCastle: string | null;
  council: NationCouncilState;
  /** 성 키 → 이름 (목록 표시용). */
  castleNames?: Record<string, string>;
  choosingStart: boolean;
  /** 영주 선택 상태 변경 알림 (플레이어 마커 선택 테두리용). */
  onLordSelectedChange?: (selected: boolean) => void;
  /** 성 공성 전투 진입 (오토배틀). */
  onCastleBattle?: (castleKey: string, name: string, defenders?: number) => void;
  /** 값이 바뀌면 열린 성 상세 정보를 다시 조회한다 (전투 결과 반영용). */
  castleRefreshNonce?: number;
}

export interface HarborFleet {
  castleKey: string;
  voyages: Voyage[];
  /** 항구에 대 놓은 배의 수 */
  docked: Record<ShipKind, number>;
}

interface UnitInfo {
  /** 타고 있는 군선의 항구 */
  ship?: string | null;
  id: string;
  name: string;
  lat: number;
  lon: number;
  state: "training" | "field" | "garrisoned" | "dead";
  castleKey: string | null;
  reviveAt: number | null;
  trainingCompleteAt?: number | null;
  /** 전투 패배 부상 해제 시각 (지도 부상 표시) */
  injuredUntil?: number | null;
  moveTarget?: {
    returnCastleKey?: string;
    defeated?: true;
    lat: number;
    lon: number;
    startedAt: number;
    endsAt: number;
    fromLat?: number;
    fromLon?: number;
    via?: Array<{ lat: number; lon: number }> | null;
    path?: Array<{ lat: number; lon: number }> | null;
    rides?: FerryRide[];
  } | null;
}

interface CastleMember {
  title?: string;
  userId: string;
  nickname: string;
  isOwner: boolean;
}

export interface CastleBuildDraft {
  name: string;
  /** 본거지 영주성. 아니면 요새다. */
  home?: boolean;
  /** 영주를 성 자리로 보낸다. 성은 도착하면 선다. */
  march?: (site: HomeSite) => Promise<"ok" | "fail" | "skip">;
}

interface CastleDetail {
  castleKey: string;
  name: string;
  lat: number;
  lon: number;
  kind: "lord" | "noble" | Town;
  hp: number;
  maxHp: number;
  owner: string | null;
  status: string;
  createdAt: number;
  /** 요새가 완공되는(완공된) 시각 */
  readyAt: number | null;
  garrison: number;
  defenderIds?: string[];
  defenderCount: number;
  /** 남의 성을 지키는 병력 어림 */
  defenderTroops?: number;
  alliedUnits?: { id: string; name: string }[];
  /** 동맹국 성이면 원군을 보낼 수 있는지 */
  reinforce: { problem: string | null } | null;
  joinMode: "auto" | "manual";
  members: CastleMember[];
  capacity: number;
  isOwner: boolean;
  myMemberCastle: string | null;
  myPending: boolean;
  /** 주인 없는 거점을 점령하면 얻는 금 */
  captureGold: number;
  garrisonTroops: TroopCounts | null;
  siegeGauge: number;
  attackWait: { ms: number; reason: "shield" | "rest" } | null;
  canInvite: boolean;
  /** 다른 주군을 떠나 옮겨야 하는지 */
  needsTransfer: boolean;
  /** 같은 주군 아래 있는 사람의 성 (공격할 수 없다) */
  sameHousehold: boolean;
  ownerIsMyVassal: boolean;
}


interface RankUserRow {
  userId: string;
  nickname: string;
  nationId?: string | null;
  nationName: string | null;
  wins: number;
  losses: number;
  outlawWins: number;
  conquests: number;
  castles: number;
}

interface RankNationRow {
  nationId: string;
  nationName: string;
  memberCount: number;
  wins: number;
  losses: number;
  outlawWins: number;
  conquests: number;
  castles: number;
}

type RankScope = "land" | "user" | "nation";
const RANK_LABEL: Readonly<Record<RankScope, string>> = { land: "영토", user: "전적", nation: "국가" };

interface RankEntry {
  castles: number;
  key: string;
  name: string;
  sub: string | null;
  colorKey: string;
  wins: number;
  losses: number;
  conquests: number;
  outlawWins: number;
  mine: boolean;
}

const RANK_MEDAL: Readonly<Record<number, string>> = {
  1: "bg-[linear-gradient(135deg,#fde68a,#d4a017)] text-[#4a3300] ring-2 ring-[#f5d76e]",
  2: "bg-[linear-gradient(135deg,#f1f5f9,#a8b3c2)] text-[#2d3748] ring-2 ring-[#d6dde6]",
  3: "bg-[linear-gradient(135deg,#f3c39a,#b7703a)] text-[#3d1f05] ring-2 ring-[#e0a774]",
};

/** 랭킹 한 줄: 순위 메달, 영토 색, 이름, 승률 막대, 승리·점령 수 */
function RankRow({ entry, rank, showOutlaw, land }: { entry: RankEntry; rank: number; showOutlaw: boolean; land: boolean }) {
  const games = entry.wins + entry.losses;
  const rate = games > 0 ? Math.round((entry.wins / games) * 100) : 0;
  return (
    <li data-on={entry.mine} className="gx-card flex list-none items-center gap-2.5 px-2 py-1.5">
      <span className={`grid size-10 shrink-0 place-items-center rounded-full text-lg tabular-nums ${RANK_MEDAL[rank] ?? "bg-[#e5d2a8] text-[#5a3613]"}`}>{rank}</span>
      <span aria-hidden="true" className="h-10 w-2 shrink-0 rounded-full" style={{ backgroundColor: territoryOwnerColor(entry.colorKey) }} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5">
          <span className="truncate text-base">{entry.name}</span>
          {entry.sub ? <span className="shrink-0 truncate text-sm text-[#7a5a34]">{entry.sub}</span> : null}
        </span>
        {land ? null : <GameBar value={rate} label="승률" tone="gold" className="mt-0.5 h-5">{rate}%</GameBar>}
      </span>
      <span className="grid shrink-0 grid-cols-[auto_auto] items-center gap-x-1 text-base tabular-nums" title={`${entry.wins}승 ${entry.losses}패 · 점령 ${entry.conquests}${showOutlaw ? ` · 토벌 ${entry.outlawWins}` : ""}`}>
        {land ? <><Castle aria-hidden="true" size={24} className="text-[#8a5a1c]" /><span>{entry.castles}곳</span></> : <>
          <Trophy aria-label="승리" size={20} className="fill-[#ffcb45] text-[#a86a10]" /><span>{entry.wins}</span>
          <Flag aria-label="점령" size={20} className="text-[#8a5a1c]" /><span>{entry.conquests}</span>
        </>}
      </span>
    </li>
  );
}

/** 부대 목록에 표시되는 영주(플레이어) 가상 ID. 서버 부대가 아니라 이동 지시용이다. */
export const LORD_UNIT_ID = "__lord__";

const CODE_MESSAGE: Record<string, string> = {
  login: "로그인이 필요합니다.",
  territory_disabled: "지원하지 않는 미션입니다.",
  accuracy: "GPS 정확도가 낮습니다. 실외로 이동하세요.",
  invalid_coordinates: "GPS 위치를 확인할 수 없습니다.",
  stale_location: "위치를 켜고 잠시 걸어 주세요.",
  training_active: "이미 부하를 육성 중입니다.",
  training_failed: "부하 육성을 시작하지 못했습니다.",
  training_castle_required: "육성할 보유 성을 선택해 주세요.",
  training_castle_not_owned: "내 성에서만 육성할 수 있습니다.",
  training_castle_unavailable: "지금은 이 성에서 육성할 수 없습니다.",
  funds: "금이 부족합니다.",
  class_ineligible: "내 성을 먼저 세우세요.",
  capacity: "정원이 가득 찼습니다.",
  ally_slot: "우리 나라 원군이 이미 이 성을 지키고 있습니다.",
  ally_cap: "이 동맹에 보낼 수 있는 원군 3부대를 모두 보냈습니다.",
  defense_full: "성벽 수비대가 가득 찼습니다.",
  not_garrisoned: "이 성에 주둔 중인 부대만 배치할 수 있습니다.",
  garrison_full: "주둔 정원이 가득 차 성 앞에서 대기합니다.",
  still_moving: "아직 성에 도착하지 않았습니다.",
  outlaw_busy: "다른 토벌에서 이 동물을 상대하고 있습니다.",
  outlaw_gone: "대상이 지도에서 사라졌습니다.",
  approach_expired: "대상을 다시 추적해 주세요.",
  location_stale: "영주의 현재 위치를 확인할 수 없습니다.",
  out_of_range: "너무 멉니다. 가까이 이동하세요.",
  stale_order: "이동 중 상태가 바뀌었습니다. 다시 시도하세요.",
  order_failed: "주문 등록에 실패했습니다. 다시 시도하세요.",
  already_member: "이미 소속된 성이 있습니다.",
  join_pending: "승인 대기 중입니다.",
  transfer_cooldown: "이적 쿨다운 중입니다.",
  recall: "파견 반경을 벗어났습니다. 자동 귀환했습니다.",
  recall_dest: "3km 안쪽만 갈 수 있습니다.",
  too_fast: "너무 빠릅니다. 천천히 이동하세요.",
  unit_full: "부하 수가 가득 찼습니다.",
  unit_dead: "사망한 부대입니다.",
  too_far: "상대가 멀어졌습니다. 다시 공격하세요.",
  target_unavailable: "그 군선은 이미 떠났거나 부대가 탔습니다.",
  guarded: "가까이에 부대가 탄 적 군선이 있습니다. 그 군선을 먼저 물리쳐야 합니다.",
  aboard_ship: "바다 위의 군선은 군선에 탄 부대만 공격할 수 있습니다.",
  no_troops: "병사가 없는 부대입니다. 병사를 배치해야 합니다.",
  blocked: "외교 관계상 공격할 수 없습니다.",
  defeat_return: "져서 성으로 돌아가는 중입니다. 도착할 때까지 명령할 수 없습니다.",
  unit_garrisoned: "주둔 중입니다. 해제 후 조작하세요.",
  castle_not_found: "성을 찾을 수 없습니다.",
  castle_pending: "아직 짓고 있는 성입니다.",
  fare: "운임을 낼 금이 모자랍니다. 금을 모은 뒤 다시 출발하세요.",
  no_owner: "주인 없는 성에는 신하로 들어갈 수 없습니다.",
  aboard: "배나 역마차를 타고 있습니다. 내린 뒤에 명령할 수 있습니다.",
  no_sea: "군선은 바다로만 갈 수 있습니다.",
  off_road: "길을 따라갈 수 없는 곳입니다. 다른 곳을 골라 주세요.",
  no_shore_road: "군선 둘레의 원 안에 도로가 없습니다. 도로가 원 안에 들어오게 배를 더 붙여 주세요.",
  no_ship: "이 항구에 남은 군선이 없습니다.",
  lord_ashore: "영주는 군선에 탈 수 없습니다.",
  no_ferry: "탈 배나 역마차를 찾지 못했습니다. 다시 눌러 주세요.",
  castle_blocked: "다른 나라 성이 길을 막고 있습니다.",
  own_castle_membership: "내 소유의 성에는 신하로 가입할 수 없습니다.",
  own_castle: "자기 성은 공격할 수 없습니다.",
  same_household: "같은 주군 아래 있는 사람은 공격할 수 없습니다.",
  own_vassal: "내 신하의 신하가 될 수는 없습니다.",
  king_join: "국왕이 신하가 되면 나라가 사라집니다. 지도에서 그 성을 눌러 신하되기를 고르세요.",
  not_owner: "성 주인만 가능합니다.",
  not_member: "소속원이 아닙니다.",
  checkin_required: "이번 주 GPS 체크인이 필요합니다.",
};

async function callApi<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || !payload || (payload as { ok?: unknown }).ok !== true) {
    const code =
      payload && typeof (payload as { code?: unknown }).code === "string"
        ? (payload as { code: string }).code
        : `http_${res.status}`;
    throw new Error(code);
  }
  return payload as T;
}

/** 길찾기 전체 제한 시간. 서버가 먼저 찾고, 남은 시간만 화면에서 더 찾는다. */
const ROUTE_TOTAL_MS = 19_000;
const ROUTE_SERVER_MS = 15_000;

/** 서버 길찾기. 제때 답이 없거나 길이 없으면 null. */
async function requestRoute<T>(from: { lat: number; lon: number }, to: { lat: number; lon: number }, by?: "ferry" | "sea"): Promise<T | null> {
  try {
    return await Promise.race([
      callApi<T>("/api/route", { fromLat: from.lat, fromLon: from.lon, toLat: to.lat, toLon: to.lon, ferry: by === "ferry", sea: by === "sea" }),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ROUTE_SERVER_MS)),
    ]);
  } catch {
    return null;
  }
}

/** 바다를 건너야 하거나 역마차가 걷기보다 빠르면 타고 가는 길을 찾는다. sea인데 voyage가 null이면 탈 배가 없다. 운임을 낼 금(gold)이 모자라면 걷는다. */
async function findSeaRoute(from: { lat: number; lon: number }, to: { lat: number; lon: number }, gold: number): Promise<{ sea: boolean; voyage: FerryVoyage | null }> {
  const net = await loadFerryNetwork().catch(() => null);
  if (!net) return { sea: false, voyage: null };
  const sea = needsFerry(net, from, to);
  if (!sea && !planFerry(net, from, to, Date.now())) return { sea, voyage: null };
  const voyage = (await requestRoute<{ voyage: FerryVoyage | null }>(from, to, "ferry"))?.voyage ?? null;
  const poor = !sea && voyage && totalFare(scheduleVoyage(net, voyage, Date.now())?.rides) > gold;
  return { sea, voyage: poor ? null : voyage };
}

const DIPLOMACY_LABEL: Readonly<Record<string, string>> = { alliance: "동맹", nap: "불가침", war: "전쟁" };

const NO_FERRY_MESSAGE = "그곳까지 가는 배가 없거나 항구까지 길이 막혔습니다.";

/** 배나 역마차를 타는 이동이 지금 어디쯤인지. 남은 편이 없으면 null. */
const ferryLabel = (rides: readonly FerryRide[] | undefined, now: number): string | null => {
  const ride = rides?.find((item) => now < item.arriveAt);
  if (!ride) return null;
  if (now >= ride.departAt) return `${ride.ship} 타고 ${ride.to} 가는 중 · ${whenLabel(ride.arriveAt, now)} 내림`;
  return `${ride.from} ${now >= ride.dockAt ? "대기 중" : "가는 중"} · ${whenLabel(ride.departAt, now)} ${ride.ship} ${ride.stops ? "탑승" : "승선"}`;
};

/** 떠날 때 알리는 글: 탈 편과 낸 운임 */
const departLabel = (rides: readonly FerryRide[]): string => `${ferryLabel(rides, Date.now()) ?? ""} · 운임 ${fmtNum(totalFare(rides))}금`;

/** 역참 창: 다음에 떠나는 역마차들 */
function TrainBoard({ castleKey }: { castleKey: string }): React.ReactNode {
  const [board, setBoard] = useState<{ now: number; trains: ReturnType<typeof nextTrains> } | null>(null);
  useEffect(() => {
    let alive = true;
    const show = (): void => {
      loadRails().then(({ trains }) => {
        const now = serverNow();
        if (alive) setBoard({ now, trains: nextTrains(trains, STATIONS.findIndex(({ key }) => key === castleKey), now, 4) });
      }).catch((error: unknown) => console.error("[rails] 역마차 시간표를 불러오지 못했습니다", error));
    };
    show();
    const timer = window.setInterval(show, 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [castleKey]);
  if (!board) return null;
  return (
    <section aria-label="다음 역마차" className="text-base">
      <h3 className="text-[#7a5a34]">다음 역마차 <span className="text-sm">(운임 5금 + 10km마다 1금)</span></h3>
      <ul>
        {board.trains.map(({ name, to, departAt }) => (
          <li key={`${name}-${departAt}`} className="flex justify-between gap-2"><span className="truncate">{to} · {name.replace("역마차 ", "")}</span><span className="shrink-0">{whenLabel(departAt, board.now)}</span></li>
        ))}
      </ul>
    </section>
  );
}

/** 이동 창의 도착 시각과 배편 안내 */
function MoveSchedule({ endsAt, rides, now }: { endsAt: number; rides?: readonly FerryRide[]; now: number }): React.ReactNode {
  const ferry = ferryLabel(rides, now);
  return (
    <div className="mb-1.5 text-base text-[#7a5a34]">
      {ferry ? <p className="text-[#1f5f86]">{ferry}</p> : null}
      <p>{whenLabel(endsAt, now)} 도착{totalFare(rides) ? ` · 운임 ${fmtNum(totalFare(rides))}금` : ""}</p>
    </div>
  );
}

const approachUrl = "/api/neutral-units/approach";

async function releaseApproach(wildId: number, holdId: string): Promise<void> {
  await fetch(approachUrl, {
    method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "release", wildId, holdId }),
  }).catch(() => undefined);
}

const messageOf = (error: unknown): string => {
  const code = error instanceof Error ? error.message : "";
  if (code in CODE_MESSAGE) {
    return CODE_MESSAGE[code] as string;
  }
  // 서버 상태 코드 뭉개기 금지 — 다음 원인 특정용으로 노출한다.
  if (/^http_\d+$/.test(code)) {
    return `서버 오류(${code.slice(5)})가 발생했습니다. 다시 시도하세요.`;
  }
  return CODE_MESSAGE[code] ?? "실패했습니다. 다시 시도하세요.";
};

const sheetStyle =
  "gx-panel fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+0.5rem)] z-[1200] mx-auto max-h-[min(70dvh,640px)] w-auto max-w-xl overflow-y-auto p-3";
const modalStyle = "fixed inset-0 z-[1400] flex items-center justify-center bg-[#101713]/70 p-4";

const buttonPrimary = "joseon-command";
const buttonGhost = "joseon-button";
const inputStyle =
  "min-h-12 w-full rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base text-[#43290f] outline-none focus:border-[#e38a10]";

export default function TerritoryUI(props: TerritoryUIProps) {
  const {
    dialog,
    openDialog,
    closeDialog,
    onUnitMarks,
    onArmyChange,
    onLordGarrisonChange,
    onVisibleWorkers,
    onFleets,
    unitMarkerSelection,
    onUnitMarkerSelectionHandled,
    getMapCenter,
    onMoveTargetCenter,
    onMovePath,
    onMoveDestination,
    panToLocation,
    revealAbovePanel,
    isLocationVisible,
  } = props;
  const [cityHome, setCityHome] = useState<CityHome | null>(null);
  const cityOpen = dialog?.kind === "city";
  const ownedKeys = props.ownedCastleKeys ?? [];
  const castleKey = cityOpen
    ? dialog.castleKey ?? cityHome?.castleKey ?? ownedKeys[0] ?? null
    : props.castleKey;
  // 이동 경로·목적지 표시는 부대별로 유지한다. 지도에는 한 부대분만 표시되며,
  // 다른 부대가 끝나도 표시 중인 부대의 것은 지우지 않는다.
  const routeCacheRef = useRef(
    new Map<string, { path: Array<{ lat: number; lon: number }> | null; dest: { lat: number; lon: number } | null }>(),
  );
  const displayedRouteOwnerRef = useRef<string | null>(null);
  const cacheRoute = useCallback(
    (
      unitId: string,
      path: Array<{ lat: number; lon: number }> | null,
      dest: { lat: number; lon: number } | null,
    ): void => {
      routeCacheRef.current.set(unitId, { path, dest });
    },
    [],
  );
  const publishRoute = useCallback(
    (unitId: string): void => {
      const cached = routeCacheRef.current.get(unitId);
      if (!cached) {
        return;
      }
      displayedRouteOwnerRef.current = unitId;
      onMovePath(cached.path ? [...cached.path] : null);
      onMoveDestination(cached.dest ? { ...cached.dest } : null);
    },
    [onMovePath, onMoveDestination],
  );
  const publishRouteLive = useCallback(
    (
      unitId: string,
      path: Array<{ lat: number; lon: number }>,
      dest: { lat: number; lon: number },
      force = false,
    ): void => {
      cacheRoute(unitId, [...path], { ...dest });
      const owner = displayedRouteOwnerRef.current;
      // 다른 부대 표시를 가로채지 않는다 (선택 시 해당 부대 것으로 복원된다).
      // 단, 사용자가 직접 이동을 명령한 부대는 즉시 표시한다.
      if (!force && owner !== null && owner !== unitId && movingUnitIdsRef.current.has(owner)) {
        return;
      }
      displayedRouteOwnerRef.current = unitId;
      onMovePath([...path]);
      onMoveDestination({ ...dest });
    },
    [cacheRoute, onMovePath, onMoveDestination],
  );
  const clearRoute = useCallback(
    (unitId: string): void => {
      routeCacheRef.current.delete(unitId);
      if (displayedRouteOwnerRef.current === unitId) {
        displayedRouteOwnerRef.current = null;
        onMovePath(null);
        onMoveDestination(null);
      }
    },
    [onMovePath, onMoveDestination],
  );
  // 지도를 다시 열어도 가던 영주의 길을 이어서 보여 준다
  useEffect(() => {
    const target = props.lordMoveTarget;
    if (target && target.endsAt > Date.now() && !routeCacheRef.current.has(LORD_UNIT_ID)) publishRouteLive(LORD_UNIT_ID, movePolyline(target), { lat: target.lat, lon: target.lon });
  }, [props.lordMoveTarget, publishRouteLive]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // 위에 뜬 창(나라 창 등)이 있으면 그 창만 닫힌다. 전투를 정하는 창은 자기 단추로 닫는다.
      if (event.key !== "Escape" || !dialog || dialog.kind === "outlawFormation" || dialog.kind === "castleFormation" || dialog.kind === "start" || dialog.kind === "battle" || document.querySelector("dialog[open]")) return;
      closeDialog(dialog.kind);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, closeDialog]);
  const sheet = dialog?.kind === "sheet" ? dialog.sheet : null;
  const unreadChat = useUnreadChat(sheet === "chat");
  const openSheet = useCallback((sheet: TerritorySheet): void => openDialog({ kind: "sheet", sheet }), [openDialog]);
  const unitList = dialog?.kind === "sheet" && dialog.sheet === "units" ? dialog : undefined;
  const rosterScroll = useRef(new WeakMap<MapDialog, number>());
  const restoreRosterScroll = useCallback((node: HTMLDivElement | null): void => {
    if (node && unitList) node.scrollTop = rosterScroll.current.get(unitList) ?? 0;
  }, [unitList]);
  const [rankScope, setRankScope] = useState<RankScope>("land");
  const [rankRows, setRankRows] = useState<{
    users: RankUserRow[];
    nations: RankNationRow[];
    meUser: { rank: number; row: RankUserRow } | null;
    meNation: { rank: number; row: RankNationRow } | null;
    myUserId: string | null;
    myNationId: string | null;
  } | null>(null);
  const [rankLoading, setRankLoading] = useState(false);

  const refreshRank = useCallback(async (scope: RankScope) => {
    setRankLoading(true);
    try {
      const data = await callApi<{
        rows: unknown[];
        myUserId?: string;
        myNationId?: string | null;
        me?: { rank: number; row: unknown } | null;
      }>(`/api/rankings?scope=${scope}&limit=20`);
      setRankRows((prev) => ({
        users: scope !== "nation" ? (data.rows as RankUserRow[]) : (prev?.users ?? []),
        nations: scope === "nation" ? (data.rows as RankNationRow[]) : (prev?.nations ?? []),
        meUser: scope !== "nation" ? ((data.me as { rank: number; row: RankUserRow } | null | undefined) ?? null) : (prev?.meUser ?? null),
        meNation:
          scope === "nation" ? ((data.me as { rank: number; row: RankNationRow } | null | undefined) ?? null) : (prev?.meNation ?? null),
        myUserId: data.myUserId ?? prev?.myUserId ?? null,
        myNationId: data.myNationId !== undefined ? data.myNationId : (prev?.myNationId ?? null),
      }));
    } catch {
      setRankRows(
        (prev) =>
          prev ?? { users: [], nations: [], meUser: null, meNation: null, myUserId: null, myNationId: null },
      );
    } finally {
      setRankLoading(false);
    }
  }, []);
  const [notice, setNotice] = useState<string | null>(null);
  const flash = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => {
      setNotice((current) => (current === message ? null : current));
    }, 4000);
  }, []);
  const actionDialog = dialog?.kind === "action" ? dialog : null;
  const showActionDialog = useCallback((message: { title: string; message: string }): void => {
    if (cityOpen) {
      flash(message.message);
      return;
    }
    openDialog({ kind: "action", ...message });
  }, [cityOpen, flash, openDialog]);
  const scoutResult = dialog?.kind === "scout" ? dialog.result : null;
  const [units, setUnits] = useState<UnitInfo[]>([]);
  const [unitsLoaded, setUnitsLoaded] = useState(false);
  const [fleets, setFleets] = useState<HarborFleet[]>([]);
  const [shipLosses, setShipLosses] = useState<ShipLoss[]>([]);
  const [unitTrainingName, setUnitTrainingName] = useState("");
  const [trainingNow, setTrainingNow] = useState<number | null>(null);
  const [selectedUnit, setSelectedUnit] = useState<string | null>(null);
  // 이동 다이얼로그가 열려 있는 동안 1초마다 부대 화면 이탈 여부를 갱신한다.
  const [unitOffscreenTick, setUnitOffscreenTick] = useState(0);
  useEffect(() => {
    if (sheet !== "move" || !selectedUnit) {
      return;
    }
    const timerId = window.setInterval(() => {
      setUnitOffscreenTick((tick) => tick + 1);
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [sheet, selectedUnit]);
  const [otherUnitMarks, setOtherUnitMarks] = useState<
    Array<{ id: string; name: string; ownerId?: string; ownerName?: string; lat: number; lon: number; mine: false; moving: boolean; selected: false; moveTarget: { fromLat: number; fromLon: number; lat: number; lon: number; startedAt: number; endsAt: number; via: Array<{ lat: number; lon: number }> | null } | null }>
  >([]);
  const [movingUnitIds, setMovingUnitIds] = useState<string[]>([]);
  const resumedMoveIdsRef = useRef<Set<string>>(new Set());
  const resumeUnitMovementRef = useRef<(unit: UnitInfo) => Promise<void>>(
    async () => {},
  );
  // refreshUnits를 units/movingUnitIds에 의존시키면 콜백 identity가 바뀌어
  // 마운트 effect가 반복 실행되는 순환이 생기므로 ref로 최신값을 참조한다.
  const unitsRef = useRef<UnitInfo[]>([]);
  const activeUnitRoutes = useRef(new Map<string, UnitMoveTarget>());
  const movingUnitIdsRef = useRef<Set<string>>(new Set());
  const selectedUnitRef = useRef<string | null>(null);
  const moveSheetOpenRef = useRef(false);
  useEffect(() => {
    unitsRef.current = units;
  }, [units]);
  useEffect(() => {
    selectedUnitRef.current = selectedUnit;
  }, [selectedUnit]);
  useEffect(() => {
    moveSheetOpenRef.current = sheet === "move" && selectedUnit !== null;
    props.onLordSelectedChange?.(sheet === "move" && selectedUnit === LORD_UNIT_ID);
  }, [sheet, selectedUnit]);
  // 선택 테두리는 해당 부대의 이동 다이얼로그가 열린 동안에만 표시한다.
  const isDialogSelected = useCallback(
    (unitId: string): boolean =>
      selectedUnitRef.current === unitId && moveSheetOpenRef.current,
    [],
  );
  const moveTasks = useRef(new Map<string, Promise<void>>());
  const addMovingUnit = useCallback((unitId: string): (() => void) => {
    movingUnitIdsRef.current.add(unitId);
    setMovingUnitIds([...movingUnitIdsRef.current]);
    let finish!: () => void;
    moveTasks.current.set(unitId, new Promise<void>((resolve) => { finish = resolve; }));
    return () => {
      movingUnitIdsRef.current.delete(unitId);
      setMovingUnitIds([...movingUnitIdsRef.current]);
      moveTasks.current.delete(unitId);
      finish();
    };
  }, []);
  const [moveProgressMap, setMoveProgressMap] = useState<
    Record<
      string,
      {
        startedAt: number;
        durationMs: number;
        destLat: number;
        destLon: number;
        // 장거리 청크 행군 표시용 (현재 구간 라벨 + 최종 목적지).
        legLabel?: string;
        finalLat?: number;
        finalLon?: number;
        rides?: FerryRide[];
      }
    >
  >({});
  const [findingPathUnitId, setFindingPathUnitId] = useState<string | null>(null);
  // 길찾기 진행률 (다리 단위 — 장거리에서 멈춘 것처럼 보이지 않게).
  const [findingProgress, setFindingProgress] = useState<{ done: number; total: number } | null>(null);
  // 사용자가 이동중지를 눌렀는지 (조용한 중단 vs 오류 메시지 구분용).
  const stopRequestedRef = useRef<Set<string>>(new Set());
  // 길찾기 전체 시간 예산 (초과 시 풀린 앞부분까지만 부분 행군한다).
  const ROUTE_BUDGET_MS = ROUTE_TOTAL_MS;
  // 다구간 이동의 전체 소요시간 추정치 (구간 확정마다 정교화, 동기화 시 서버에 전달).
  // 단일 체인 구간 길이 상한 (m). 초과분은 다음 구간으로 넘긴다.
  const CHAIN_LEG_M = 5000;
  const [moveNow, setMoveNow] = useState<number | null>(null);
  const [loadedDetail, setDetail] = useState<CastleDetail | null>(null);
  const detail = loadedDetail?.castleKey === castleKey ? loadedDetail : null;
  const selectedDefenders = detail?.defenderIds;
  const alliedUnits = detail?.alliedUnits;
  const patrol = useMemo(() => {
    if (!cityOpen || !castleKey) return [];
    const officers = units.filter(unit => unit.state === "garrisoned" && unit.castleKey === castleKey)
      .map(unit => ({ id: unit.id, name: unit.name }));
    const stationed = props.lordGarrisonCastle === castleKey
      ? [{ id: "lord", name: props.playerNickname || "영주", lordCharacter: props.selectedCharacter }, ...officers]
      : officers;
    const defenders = castleDefenderIds(stationed.map(member => member.id), selectedDefenders);
    return [
      ...stationed.map(member => ({ ...member, allied: false, defending: defenders.includes(member.id) })),
      ...(alliedUnits ?? []).map((member, i) => ({ ...member, allied: true, defending: i + defenders.length < CASTLE_DEFENDER_CAP })),
    ];
  }, [cityOpen, castleKey, units, selectedDefenders, alliedUnits, props.lordGarrisonCastle, props.playerNickname, props.selectedCharacter]);
  const detailRequestRef = useRef<symbol | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 전투에서 져서 성으로 귀환시킬 지휘관 (서버가 정산 때 남긴다) */
  const [pendingReturns, setPendingReturns] = useState<string[]>([]);
  /** 진 영주가 성에 도착할 시각 (서버 기준 남은 시간으로 계산). 다른 기기에서 열어도 귀환을 잇는다 */
  const [lordReturnUntil, setLordReturnUntil] = useState(0);
  /** 마지막으로 건 영주 이동 주문 (상태 반영을 기다리지 않고 도착 시각을 서버에 알린다) */
  const lordOrderRef = useRef<UnitMoveTarget | null>(null);
  const lordFareRef = useRef<Promise<unknown>>(Promise.resolve());
  /** 영주가 타는 편의 운임을 내고 그 편들을 받는다. null이면 그만둔 이동의 타지 않은 운임만 돌려받는다. */
  const payLordFare = (voyage: FerryVoyage | null): Promise<ReturnType<typeof scheduleVoyage>> => {
    // 앞선 환불이 새로 낸 운임까지 돌려주지 않게 차례로 보낸다
    const paid = lordFareRef.current.then(async () => {
      const { sailing } = await callApi<{ sailing: ReturnType<typeof scheduleVoyage> }>("/api/units/fare", { voyage });
      void fetchCity();
      return sailing;
    });
    lordFareRef.current = paid.catch(() => null);
    return paid;
  };
  const refundLordFare = (): void => {
    if (unusedFare(props.lordMoveTarget?.rides, Date.now()) > 0) {
      payLordFare(null).catch((error: unknown) => console.error("[fare] 영주 운임을 돌려받지 못했습니다", error));
    }
  };
  /** 운임으로 낼 수 있는 금. 지금 이동에서 돌려받을 운임도 센다. */
  const spendable = (target: { rides?: FerryRide[] } | null | undefined): number => (props.workerCity?.gold ?? 0) + unusedFare(target?.rides, Date.now());
  const orderLord = (order: UnitMoveTarget): void => {
    if (!order.rides) refundLordFare();
    if (props.lordMoveTarget?.buildHome && !order.buildHome) flash("성 짓기를 멈췄습니다.");
    lordOrderRef.current = order;
    props.onLordMoveOrder?.(order);
  };
  /** 전투에서 져서 성으로 돌아가는 중인지. 이때는 귀환 말고 다른 명령을 받지 않는다. */
  const returningIn = (list: readonly UnitInfo[], cid: string): boolean => {
    if (cid === LORD_UNIT_ID) {
      return !props.lordGarrisonCastle &&
        (pendingReturns.includes("lord") || props.lordMoveTarget?.defeated === true || lordReturnUntil > Date.now());
    }
    const unit = list.find((item) => item.id === cid);
    return unit?.state === "field" && (pendingReturns.includes(cid) || unit.moveTarget?.defeated === true);
  };
  /** 명령 처리용: 가장 최근 부대 목록으로 본다 */
  const isReturning = (cid: string): boolean => returningIn(unitsRef.current, cid);
  /** 배를 타고 바다 위에 있는지. 내릴 때까지 명령을 받지 않는다. */
  const isAboard = (cid: string): boolean =>
    isAboardFerry(cid === LORD_UNIT_ID ? props.lordMoveTarget : activeUnitRoutes.current.get(cid), Date.now());
  /** 지금 귀환 명령을 처리 중인 지휘관 */
  const returningRef = useRef(new Set<string>());
  const lastMoveRef = useRef(0);
  const trainingMs = unitTrainingMs(units);
  const trainingLabel = trainingMs < 60_000 ? `${trainingMs / 1000}초` : `${trainingMs / 60_000}분`;
  const hasUnitTraining = units.some((unit) => unit.state === "training");
  const trainingUnit = units.find((unit) => unit.state === "training") ?? null;



  useEffect(() => {
    if (props.placementNotice) {
      flash(props.placementNotice.message);
    }
  }, [props.placementNotice, flash]);

  const workerRequestRef = useRef<symbol | null>(null);
  const refreshUnits = useCallback(async () => {
    const request = Symbol();
    workerRequestRef.current = request;
    const center = getMapCenter();
    try {
      const [own, others] = await Promise.all([
        callApi<{ cap: number; units: UnitInfo[]; lordGarrisonCastle: string | null; pendingReturns?: unknown; lordReturnMs?: number; shipLosses?: ShipLoss[]; fleets?: HarborFleet[] }>("/api/units"),
        callApi<{ units?: unknown; workers?: VisibleWorker[]; serverNow?: number }>(`/api/units/visible${center ? `?lat=${center.lat}&lon=${center.lon}` : ""}`)
          .then((snapshot) => {
            if (request === workerRequestRef.current && Array.isArray(snapshot.workers)) {
              noteServerTime(snapshot.serverNow, Date.now());
              onVisibleWorkers(snapshot.workers);
            }
            return snapshot;
          }).catch(() => null),
      ]);
      const data = own;
      if (request !== workerRequestRef.current) return;
      onLordGarrisonChange(data.lordGarrisonCastle ?? null);
      onFleets(data.fleets ?? []);
      setFleets(data.fleets ?? []);
      setShipLosses(data.shipLosses ?? []);
      setUnitsLoaded(true);
      const pending = Array.isArray(data.pendingReturns) ? data.pendingReturns.filter((id): id is string => typeof id === "string") : [];
      setPendingReturns((cur) => (cur.join(",") === pending.join(",") ? cur : pending));
      const until = data.lordReturnMs ? Date.now() + data.lordReturnMs : 0;
      setLordReturnUntil((cur) => (Math.abs(cur - until) < 3000 ? cur : until));
      const nextUnits = Array.isArray(data.units) ? (data.units as UnitInfo[]) : [];
      if (typeof data.cap === "number") onArmyChange(armyCount(activeUnits(nextUnits).filter((unit) => !isWarshipId(unit.id)).length, data.cap));
      const movingIds = movingUnitIdsRef.current;
      // 이동 애니메이션 중인 부대는 서버 스냅샷으로 로컬 위치를 덮어쓰지 않는다.
      if (movingIds.size === 0) {
        setUnits(nextUnits);
        unitsRef.current = nextUnits;
      } else {
        const serverById = new Map(nextUnits.map((unit) => [unit.id, unit]));
        // 부대가 타거나 정박해 사라진 빈 군선은 뺀다
        const merged = unitsRef.current.filter((unit) => !isWarshipId(unit.id) || serverById.has(unit.id)).map((unit) =>
          movingIds.has(unit.id) && serverById.get(unit.id)?.state === "field" ? unit : (serverById.get(unit.id) ?? unit),
        );
        for (const unit of nextUnits) {
          if (!merged.some((existing) => existing.id === unit.id)) {
            merged.push(unit);
          }
        }
        setUnits(merged);
        unitsRef.current = merged;
      }
      setTrainingNow(nextUnits.some((unit) => unit.state === "training") ? Date.now() : null);
      // 새로고침 후에도 진행 중 이동이 있으면 이어받는다 (서버 도착시각 기준).
      if (movingUnitIdsRef.current.size > 0) {
        // 다른 부대가 이동 중이어도, 져서 돌아가는 부대는 바로 행군을 보여 준다
        for (const unit of nextUnits) {
          if (unit.state === "field" && unit.moveTarget?.defeated && unit.moveTarget.endsAt > Date.now() && !movingUnitIdsRef.current.has(unit.id)) {
            void resumeUnitMovementRef.current(unit);
          }
        }
      } else {
        const activeIds = new Set<string>();
        for (const unit of nextUnits) {
          if (unit.moveTarget && unit.moveTarget.endsAt > Date.now()) {
            activeIds.add(unit.id);
          }
        }
        for (const id of [...resumedMoveIdsRef.current]) {
          if (!activeIds.has(id)) {
            resumedMoveIdsRef.current.delete(id);
          }
        }
        const resumables = nextUnits.filter(
          (unit) =>
            unit.state === "field" &&
            unit.moveTarget &&
            unit.moveTarget.endsAt > Date.now() &&
            !resumedMoveIdsRef.current.has(unit.id),
        );
        for (const resumable of resumables) {
          void resumeUnitMovementRef.current(resumable);
        }
      }
      const otherRows = others && Array.isArray(others.units) ? (others.units as Record<string, unknown>[]) : [];
      const otherMarks = otherRows
        .filter(
          (row) =>
            typeof row.id === "string" &&
            typeof row.name === "string" &&
            typeof row.lat === "number" &&
            typeof row.lon === "number" &&
            Number.isFinite(row.lat) &&
            Number.isFinite(row.lon),
        )
        .map((row) => {
          const rawTarget = row.moveTarget as Record<string, unknown> | null | undefined;
        const rawVia = Array.isArray(rawTarget?.via) ? rawTarget.via : null;
          const via = rawVia
            ? (
                rawVia.filter(
                  (point: unknown): point is { lat: number; lon: number } =>
                    typeof point === "object" &&
                    point !== null &&
                    typeof (point as { lat?: unknown }).lat === "number" &&
                    typeof (point as { lon?: unknown }).lon === "number",
                ) as Array<{ lat: number; lon: number }>
              ).slice(0, 200)
            : null;
          const rawPath = Array.isArray(rawTarget?.path) ? rawTarget.path : null;
          const path = rawPath
            ? (
                rawPath.filter(
                  (point: unknown): point is { lat: number; lon: number } =>
                    typeof point === "object" &&
                    point !== null &&
                    typeof (point as { lat?: unknown }).lat === "number" &&
                    typeof (point as { lon?: unknown }).lon === "number",
                ) as Array<{ lat: number; lon: number }>
              ).slice(0, 5000)
            : null;
          const moveTarget =
            rawTarget &&
            typeof rawTarget.fromLat === "number" &&
            typeof rawTarget.fromLon === "number" &&
            typeof rawTarget.lat === "number" &&
            typeof rawTarget.lon === "number" &&
            typeof rawTarget.startedAt === "number" &&
            typeof rawTarget.endsAt === "number"
              ? {
                  fromLat: rawTarget.fromLat,
                  fromLon: rawTarget.fromLon,
                  lat: rawTarget.lat,
                  lon: rawTarget.lon,
                  startedAt: rawTarget.startedAt,
                  endsAt: rawTarget.endsAt,
                  via,
                  path,
                  ...(Array.isArray(rawTarget.rides) && rawTarget.rides.every(isFerryRide) ? { rides: rawTarget.rides } : {}),
                }
              : null;
          return {
            id: row.id as string,
            name: row.name as string,
            lat: row.lat as number,
            lon: row.lon as number,
            mine: false as const,
            selected: false as const,
            moving: !!moveTarget && moveTarget.endsAt > Date.now(),
            injured: typeof row.injuredUntil === "number" && row.injuredUntil > Date.now(),
            ship: typeof row.ship === "string",
            ownerId: typeof row.ownerId === "string" ? row.ownerId : undefined,
            ownerName: typeof row.ownerNickname === "string" ? row.ownerNickname : undefined,
            moveTarget,
          };
        });
      setOtherUnitMarks(otherMarks);
      const ownSource = movingIds.size === 0 ? nextUnits : unitsRef.current;
      const ownMarks = ownSource
        .filter((unit) => unit.state === "field")
        .map((unit) => ({
          id: unit.id,
          name: unit.name,
          lat: unit.lat,
          lon: unit.lon,
          mine: true as const,
          moving: movingIds.has(unit.id),
          selected: isDialogSelected(unit.id),
          injured: typeof unit.injuredUntil === "number" && unit.injuredUntil > Date.now(),
          ship: !!unit.ship,
          moveTarget: movingIds.has(unit.id) ? activeUnitRoutes.current.get(unit.id) ?? null : null,
        }));
      onUnitMarks([...ownMarks, ...otherMarks, ...toNeutralMarks(neutralUnitsRef.current)]);
    } catch {
      // 조회 실패 시 기존 목록 유지
    }
  }, [getMapCenter, isDialogSelected, onArmyChange, onLordGarrisonChange, onUnitMarks, onVisibleWorkers]);

  interface NeutralUnitRow {
    id: number;
    lat: number;
    lon: number;
    fromLat: number;
    fromLon: number;
    destLat: number;
    destLon: number;
    startedAt: number;
    endsAt: number;
    moving: boolean;
    path?: Array<{ lat: number; lon: number }> | null;
    /** 현재 다리 목적지가 놓인 경로 구간의 끝 정점 인덱스 (서버 진행 인덱스). */
    pathIdx?: number | null;
  }
  const [neutralUnits, setNeutralUnits] = useState<NeutralUnitRow[]>([]);
  const neutralUnitsRef = useRef<NeutralUnitRow[]>([]);
  // 조회 순번: 여러 동을 순차 처리하는 조회는 수 초씩 걸려 응답이 뒤바뀔 수 있다.
  // 이미 반영한 것보다 먼저 보낸 요청의 응답은 버린다 (옛 위치로 되돌아가는 순간이동 방지).
  const neutralReqSeqRef = useRef(0);
  const neutralAppliedSeqRef = useRef(0);
  // 무법자 등급별 예상 승률 (내 가용 지휘관 추천 편성으로 모의전). 지도 이름표 색에 쓴다.
  // 영주 부상 치료 (시작지점 버튼 위)
  const [healingLord, setHealingLord] = useState(false);
  const [commandersNonce, setCommandersNonce] = useState(0);
  const healLord = async (): Promise<void> => {
    if (healingLord) return;
    setHealingLord(true);
    try {
      const res = await fetch("/api/battle/heal-lord", { method: "POST", credentials: "include", cache: "no-store" });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; healed?: boolean; message?: string } | null;
      if (!res.ok || !body?.ok) {
        flash(body?.message ?? "치료하지 못했습니다.");
        return;
      }
      flash(body.healed ? "영주와 부하가 다 나았습니다!" : "다친 사람이 없습니다.");
      setCommandersNonce((n) => n + 1);
      if (body.healed) await refreshUnits();
    } catch {
      flash("치료하지 못했습니다.");
    } finally {
      setHealingLord(false);
    }
  };
  const lordInjuredUntilRef = useRef<number | null>(null);
  // ── 영주성 내정: 상태 폴링(상황판·지도도 같은 값을 받음), 성 안 화면, 첫 영주성 세우기 안내 ──
  const [cityLoaded, setCityLoaded] = useState(false);
  const [nextOrder, setNextOrder] = useState("");
  const [enrolled, setEnrolled] = useState(false);
  const [recap, setRecap] = useState<string[]>([]);
  const addRecap = (...news: string[]): void => setRecap((old) => [...old, ...news]);
  useEffect(() => {
    if (!recap.length || dialog) return;
    // 화면을 보고 있을 때만 시간을 잰다. 지난 소식은 「내 영토」 창에 남는다.
    let shown = 0;
    const timer = window.setInterval(() => {
      if (!document.hidden && ++shown >= 8) setRecap([]);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recap, dialog]);
  useEffect(() => {
    const url = new URL(window.location.href);
    const next = url.searchParams.get("next");
    if (next === "castle" || next === "gather") {
      setNextOrder(next);
      url.searchParams.delete("next");
      window.history.replaceState(window.history.state, "", url);
    }
    try { setEnrolled(localStorage.getItem("tribes:enrolled:" + props.guideKey) === "1"); } catch {}
  }, [props.guideKey]);
  // 전투 결과의 「관리·주둔하기」로 왔으면 그 성을 연다
  useEffect(() => {
    const key = new URLSearchParams(window.location.search).get("castle");
    const at = key && props.castlePoints.find((c) => c.eventKey === key);
    if (!cityLoaded || !at) return;
    window.history.replaceState(window.history.state, "", "/map");
    panToLocation(at.lat, at.lon);
    openDialog({ kind: "castle", castleKey: at.eventKey });
  }, [cityLoaded, props.castlePoints, panToLocation, openDialog]);
  useEffect(() => {
    if (!props.territoryStart || !props.firstLord || !cityLoaded || cityHome || enrolled || props.workerCity?.state.gatheredBefore) return;
    setEnrolled(true);
    try { localStorage.setItem("tribes:enrolled:" + props.guideKey, "1"); } catch {}
  }, [props.territoryStart, props.firstLord, props.guideKey, props.workerCity, cityLoaded, cityHome, enrolled]);
  useEffect(() => {
    if (!cityLoaded || props.choosingStart || nextOrder !== "castle") return;
    setNextOrder(cityHome ? "gather" : "");
    if (!cityHome) openDialog({ kind: "homePrompt" });
  }, [cityLoaded, cityHome, props.choosingStart, nextOrder, openDialog]);
  const receipt = props.workerCity?.state.lastCompletion;
  useEffect(() => {
    if (!receipt) return;
    try {
      const key = "tribes:receipt:" + props.guideKey;
      if (Number(localStorage.getItem(key)) >= receipt.at) return;
      addRecap(...receipt.messages);
      localStorage.setItem(key, String(receipt.at));
    } catch {}
  }, [receipt, props.guideKey]);
  useEffect(() => {
    if (!shipLosses.length) return;
    try {
      const key = "tribes:ship-losses:" + props.guideKey, seen = Number(localStorage.getItem(key));
      const news = shipLosses.filter((loss) => loss.at > seen);
      if (!news.length) return;
      addRecap(...news.map((loss) => loss.message));
      if (news.some((loss) => loss.castleKey)) window.dispatchEvent(new Event("nation-territory-changed"));
      localStorage.setItem(key, String(Math.max(...news.map((loss) => loss.at))));
    } catch {}
  }, [shipLosses, props.guideKey]);
  const diplomacyNews = props.council.snapshot?.diplomacyNews;
  useEffect(() => {
    if (!diplomacyNews?.length) return;
    try {
      const key = "tribes:diplomacy-news:" + props.guideKey, seen = Number(localStorage.getItem(key));
      const news = diplomacyNews.filter((item) => item.at > seen);
      if (!news.length) return;
      addRecap(...news.map(({ nation, type, accepted }) => `${nation}에서 ${DIPLOMACY_LABEL[type] ?? "외교"} 제안을 ${accepted ? "받아들였습니다" : "거절했습니다"}`));
      localStorage.setItem(key, String(news[news.length - 1].at));
    } catch {}
  }, [diplomacyNews, props.guideKey]);
  const defaultHomeName = `${props.playerNickname}의 성`;
  const [homeName, setHomeName] = useState(defaultHomeName);
  useEffect(() => {
    const on = (e: Event): void => {
      const v = (e as CustomEvent<CityViewData>).detail;

      setCityHome(v.home);
      setCityLoaded(true);
    };
    window.addEventListener(CITY_EVENT, on);
    return () => {
      window.removeEventListener(CITY_EVENT, on);
    };
  }, [openDialog]);
  useEffect(() => {
    if (!cityOpen) return pollActiveMap(fetchCity, 30_000);
  }, [cityOpen]);
  // 30초 조회만 기다리면 일꾼이 성에 사라진 뒤 자원이 늦게 는다. 가장 이른 귀환·요새 완공 시각에 맞춰 한 번 더 정산을 받는다.
  useEffect(() => {
    if (cityOpen) return;
    const now = serverNow();
    const wait = Math.min(...(props.workerCity?.state.gathers ?? []).map((g) => isBuildingFortress(g, now) ? g.doneAt : g.returnAt)) - now;
    // 현장 대기 일꾼은 returnAt이 사실상 무한대라, setTimeout 한도(2^31ms)를 넘으면 곧바로 실행된다
    if (wait >= 2 ** 31) return;
    const timer = window.setTimeout(() => void fetchCity(), Math.max(0, wait) + 50);
    return () => window.clearTimeout(timer);
  }, [cityOpen, props.workerCity]);
  const openHomePrompt = (): void => {
    if (props.lordMoveTarget?.buildHome && props.lordMoveTarget.endsAt > Date.now()) flash("영주가 성을 지으러 가는 중입니다. 도착하면 바로 섭니다.");
    else openDialog({ kind: "homePrompt" });
  };
  const openCity = (office?: CitySpotKey, targetCastle?: string): void => {
    if (!office && cityLoaded && !cityHome && !ownedKeys.length && !props.council.snapshot?.nation) openHomePrompt();
    else openDialog({ kind: "city", office, castleKey: targetCastle });
  };
  const startHomePlacement = (): void => {
    props.onStartPlacement({
      name: homeName.trim() || defaultHomeName,
      home: true,
      march: (site) => moveLordRef.current({ dest: site, buildHome: site }),
    });
    closeDialog("homePrompt");
  };
  const [outlawWinRates, setOutlawWinRates] = useState<Record<1 | 2 | 3, number | null> | null>(null);
  const outlawWinRatesRef = useRef(outlawWinRates);
  useEffect(() => {
    outlawWinRatesRef.current = outlawWinRates;
  }, [outlawWinRates]);
  useEffect(() => {
    let alive = true;
    const load = async (): Promise<void> => {
      if (document.hidden) {
        return;
      }
      try {
        const res = await fetch("/api/battle/commanders", { credentials: "include", cache: "no-store" });
        const body = (await res.json()) as {
          ok?: boolean;
          serverNow?: number;
          commanders?: Array<{
            name: string;
            kind: string;
            level: number;
            available: boolean;
            injuredUntil: number | null;
            troops?: TroopCounts;
            bonusHp?: number;
            bonusAtk?: number;
          }>;
        };
        if (!alive || !body.ok || !Array.isArray(body.commanders)) {
          return;
        }
        const lordRow = body.commanders.find((c) => c.kind === "lord");
        lordInjuredUntilRef.current =
          lordRow && typeof lordRow.injuredUntil === "number"
            ? lordRow.injuredUntil + (Date.now() - (body.serverNow ?? Date.now()))
            : null;
        const kinds: readonly string[] = ["lord", "infantry", "archer", "cavalry", "mage", "cannon"];
        const avail: EstimateCommander[] = body.commanders
          .filter((c) => c.available && (c.injuredUntil === null || c.injuredUntil <= (body.serverNow ?? Date.now())))
          .map((c) => ({
            kind: (kinds.includes(c.kind) ? c.kind : "infantry") as EstimateCommander["kind"],
            name: c.name,
            level: c.level,
            troops: c.troops,
          }));
        const mine = recommendFormation(avail);
        const next = { 1: null, 2: null, 3: null } as Record<1 | 2 | 3, number | null>;
        for (const tier of [1, 2, 3] as const) {
          next[tier] = estimateWinRate(mine, tier);
        }
        setOutlawWinRates(next);
      } catch {
        // 계산 실패 시 색 없이 레벨만 표시
      }
    };
    const stopPolling = pollActiveMap(load, 60_000);
    return () => {
      alive = false;
      stopPolling();
    };
  }, [commandersNonce]);
  const toNeutralMarks = (rows: NeutralUnitRow[]): Parameters<TerritoryUIProps["onUnitMarks"]>[0] =>
    rows.map((row) => {
      const tier = outlawTierForId(row.id);
      return {
        id: `neutral-${row.id}`,
        name: `${OUTLAW_TIER_LABEL[tier]} Lv.${OUTLAW_AUTO_LEVEL[tier]}`,
        outlawTier: tier,
        outlawWinRate: outlawWinRatesRef.current?.[tier] ?? null,
        lat: row.lat,
        lon: row.lon,
        mine: false as const,
        moving: row.moving,
        selected: false as const,
        moveTarget: !row.moving ? null : {
          fromLat: row.fromLat,
          fromLon: row.fromLon,
          lat: row.destLat,
          lon: row.destLon,
          startedAt: row.startedAt,
          endsAt: row.endsAt,
          via: null,
          path: row.path && row.path.length >= 2 ? row.path : null,
          pathIdx: row.path && row.path.length >= 2 ? (row.pathIdx ?? null) : null,
        },
      };
    });
  // getPlayerLocation은 부모가 영주 이동 중 수백 ms마다 새로 만들 수 있으므로
  // ref로 최신 함수를 참조한다 (콜백 identity가 바뀌어 폴링이 재시작되지 않게).
  const getPlayerLocationRef = useRef(props.getPlayerLocation);
  useEffect(() => {
    getPlayerLocationRef.current = props.getPlayerLocation;
  });
  // 시드 배열은 내용이 같아도 새 배열로 올 수 있으므로 내용 키로 안정화한다.
  const wildSeedsKey = JSON.stringify(
    (props.wildSeeds ?? [])
      .filter(
        (s) => s && typeof s.dong === "string" && s.dong.length > 0 && Number.isFinite(s.lat) && Number.isFinite(s.lon),
      )
      .map((s) => ({ dong: s.dong, lat: s.lat, lon: s.lon })),
  );
  const stableWildSeeds = useMemo(
    () => JSON.parse(wildSeedsKey) as Array<{ dong: string; lat: number; lon: number }>,
    [wildSeedsKey],
  );
  const refreshNeutralUnits = useCallback(async () => {
    neutralReqSeqRef.current += 1;
    const seq = neutralReqSeqRef.current;
    try {
      const loc = getPlayerLocationRef.current();
      const seeds = stableWildSeeds;
      let data: { units?: unknown; serverNow?: unknown };
      if (seeds.length > 0) {
        // 화면 내 복수 동 일괄 조회 (보이는 모든 동의 방랑부대 표시).
        data = await callApi<{ units?: unknown; serverNow?: unknown }>("/api/neutral-units", { seeds });
      } else {
        const dong = props.playerDongCode ?? props.dongCode;
        if (!dong || !loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) {
          return;
        }
        data = await callApi<{ units?: unknown; serverNow?: unknown }>(
          `/api/neutral-units?dong=${encodeURIComponent(dong)}&lat=${loc.lat}&lon=${loc.lon}`,
        );
      }
      noteServerTime(data.serverNow, Date.now());
      const rows = (Array.isArray(data.units) ? data.units : []).flatMap((u): NeutralUnitRow[] => {
        if (typeof u !== "object" || u === null) {
          return [];
        }
        const r = u as Record<string, unknown>;
        if (
          typeof r.id !== "number" ||
          typeof r.lat !== "number" ||
          typeof r.lon !== "number" ||
          typeof r.fromLat !== "number" ||
          typeof r.fromLon !== "number" ||
          typeof r.destLat !== "number" ||
          typeof r.destLon !== "number" ||
          typeof r.startedAt !== "number" ||
          typeof r.endsAt !== "number"
        ) {
          return [];
        }
        const rawPath = (r as Record<string, unknown>).path;
        const path = Array.isArray(rawPath)
          ? (rawPath as unknown[]).flatMap((pt): Array<{ lat: number; lon: number }> => {
              if (typeof pt !== "object" || pt === null) {
                return [];
              }
              const { lat, lon } = pt as { lat?: unknown; lon?: unknown };
              return typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon)
                ? [{ lat, lon }]
                : [];
            })
          : null;
        return [
          {
            id: r.id,
            lat: r.lat,
            lon: r.lon,
            fromLat: r.fromLat,
            fromLon: r.fromLon,
            destLat: r.destLat,
            destLon: r.destLon,
            startedAt: r.startedAt,
            endsAt: r.endsAt,
            moving: r.moving === true,
            path,
            pathIdx:
              typeof r.pathIdx === "number" && Number.isInteger(r.pathIdx) && r.pathIdx >= 0 ? r.pathIdx : null,
          },
        ];
      });
      if (seq < neutralAppliedSeqRef.current) {
        return;
      }
      neutralAppliedSeqRef.current = seq;
      neutralUnitsRef.current = rows;
      setNeutralUnits(rows);
      try {
        if (window.sessionStorage.getItem("map-perf-enabled") === "1") {
          // eslint-disable-next-line no-console
          console.log(`[perf] neutral fetch seeds=${seeds.length} got=${rows.length}`);
        }
      } catch {}
    } catch {
      // 조회 실패 시 기존 목록 유지
    }
  }, [stableWildSeeds, props.playerDongCode, props.dongCode]);

  useEffect(() => () => { workerRequestRef.current = null; }, []);

  // 부대 조회는 이동 중이면 입력이 없어도 계속한다 (다른 조회는 2분 입력이 없으면 멈춘다).
  useEffect(() => pollActiveMap(refreshUnits, 15_000, true, "travel"), [refreshUnits]);

  // 훈련 중이면 별도 폴링 대신 가장 이른 훈련 완료 시각에 맞춰 갱신한다.
  const earliestTrainingCompleteAt = units.reduce<number | null>((earliest, unit) => {
    if (unit.state !== "training" || typeof unit.trainingCompleteAt !== "number") {
      return earliest;
    }
    return earliest === null ? unit.trainingCompleteAt : Math.min(earliest, unit.trainingCompleteAt);
  }, null);
  useEffect(() => {
    if (earliestTrainingCompleteAt === null) {
      return;
    }
    let timerId: number | null = null;
    const schedule = (): void => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      if (document.hidden) {
        return;
      }
      const delay = Math.max(0, earliestTrainingCompleteAt - Date.now()) + 500;
      timerId = window.setTimeout(() => {
        // 성 안에서는 지도 조회가 쉬므로 여기서 직접 부른다. 기기 시계가 빨라 아직 훈련 중이면 다시 묻는다.
        timerId = window.setInterval(() => void refreshUnits(), 5000);
        void refreshUnits();
      }, delay);
    };
    // 숨김 중에는 예약하지 않는다 (다시 보이면 15초 폴링 effect가 즉시 갱신한다).
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [earliestTrainingCompleteAt, refreshUnits]);

  useEffect(() => pollActiveMap(refreshNeutralUnits, 15_000, true, "travel"), [refreshNeutralUnits]);

  useEffect(() => {
    if (!props.neutralRefreshNonce) {
      return;
    }
    void refreshNeutralUnits();
    // 전투가 끝난 뒤에도 이 논스로 부르므로 부대(부상·경험치)도 함께 갱신한다.
    void refreshUnits();
    // 논스 변화에만 반응한다 (refreshNeutralUnits 변경은 위 폴링 effect가 처리).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.neutralRefreshNonce]);

  useEffect(() => {
    if (movingUnitIds.length === 0) {
      return;
    }
    const timerId = window.setInterval(() => {
      noteMapTravel();
      setMoveNow(Date.now());
    }, 500);
    return () => window.clearInterval(timerId);
  }, [movingUnitIds]);

  useEffect(() => {
    if (!hasUnitTraining || !cityOpen) {
      return;
    }
    const timerId = window.setInterval(() => {
      setTrainingNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [hasUnitTraining, cityOpen]);

  // 이동 버튼을 누른 시점에만 목적지 주변 이동가능영역을 표시한다 (재병합 1회).
  // 다이얼로그가 닫히면 표시를 해제한다.
  useEffect(() => {
    if (sheet !== "move") {
      onMoveTargetCenter(null);
    }
  }, [sheet, onMoveTargetCenter]);

  // 내 부대 부상이 풀리는 시각에 마커를 다시 내보내 부상 모습을 해제한다.
  const [injuryTick, setInjuryTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    let earliest: number | null = null;
    for (const unit of units) {
      if (typeof unit.injuredUntil === "number" && unit.injuredUntil > now) {
        earliest = earliest === null ? unit.injuredUntil : Math.min(earliest, unit.injuredUntil);
      }
    }
    if (earliest === null) {
      return;
    }
    const id = window.setTimeout(() => setInjuryTick((n) => n + 1), earliest - now + 500);
    return () => window.clearTimeout(id);
  }, [units, injuryTick]);

  // 이동 애니메이션 중 60fps setUnits가 지도 마커 전체를 매 프레임 재설정하면
  // 깜빡임이 생기므로 마커 전달은 200ms로 스로틀한다.
  const lastMarksEmitRef = useRef(0);
  const pendingMarksEmitRef = useRef<number | null>(null);
  useEffect(() => {
    const emit = (): void => {
      pendingMarksEmitRef.current = null;
      lastMarksEmitRef.current = Date.now();
      onUnitMarks([
        ...units
          .filter((s) => s.state === "field")
          .map((s) => ({
            id: s.id,
            name: s.name,
            lat: s.lat,
            lon: s.lon,
            mine: true as const,
            moving: movingUnitIds.includes(s.id),
            selected: s.id === selectedUnit && sheet === "move",
            injured: typeof s.injuredUntil === "number" && s.injuredUntil > Date.now(),
            ship: !!s.ship,
            moveTarget: movingUnitIds.includes(s.id) ? activeUnitRoutes.current.get(s.id) ?? null : null,
          })),
        ...otherUnitMarks,
        ...toNeutralMarks(neutralUnitsRef.current),
      ]);
    };
    const elapsed = Date.now() - lastMarksEmitRef.current;
    if (elapsed >= 200) {
      if (pendingMarksEmitRef.current !== null) {
        window.clearTimeout(pendingMarksEmitRef.current);
        pendingMarksEmitRef.current = null;
      }
      emit();
      return;
    }
    if (pendingMarksEmitRef.current !== null) {
      window.clearTimeout(pendingMarksEmitRef.current);
    }
    pendingMarksEmitRef.current = window.setTimeout(emit, 200 - elapsed);
    return () => {
      if (pendingMarksEmitRef.current !== null) {
        window.clearTimeout(pendingMarksEmitRef.current);
        pendingMarksEmitRef.current = null;
      }
    };
  }, [units, otherUnitMarks, neutralUnits, movingUnitIds, selectedUnit, sheet, onUnitMarks, injuryTick, outlawWinRates]);

  const refreshDetail = useCallback(
    async (key: string) => {
      const request = Symbol();
      detailRequestRef.current = request;
      setDetailLoading(true);
      try {
        const data = await callApi<CastleDetail>(
          `/api/castles?castleKey=${encodeURIComponent(key)}`,
        );
        if (detailRequestRef.current !== request) return;
        setDetail(data);
      } catch (error) {
        if (detailRequestRef.current !== request) return;
        flash(messageOf(error));
        setDetail(null);
      } finally {
        if (detailRequestRef.current === request) setDetailLoading(false);
      }
    },
    [flash],
  );

  const stationedHere = castleKey ? units.filter((unit) => unit.state === "garrisoned" && unit.castleKey === castleKey).length + Number(props.lordGarrisonCastle === castleKey) : 0;
  useEffect(() => {
    if (castleKey) {
      void refreshDetail(castleKey);
    } else {
      setDetail(null);
    }
    return () => { detailRequestRef.current = null; };
  }, [castleKey, stationedHere, refreshDetail]);

  // 전투 종료 후 성 상세 갱신 (게이지·점령 반영).
  const lastCastleRefreshRef = useRef(0);
  useEffect(() => {
    const nonce = props.castleRefreshNonce ?? 0;
    if (castleKey && nonce !== 0 && nonce !== lastCastleRefreshRef.current) {
      lastCastleRefreshRef.current = nonce;
      void refreshDetail(castleKey);
    }
  }, [castleKey, props.castleRefreshNonce, refreshDetail]);

  // 성 다이얼로그가 열리면 지도 중앙을 해당 성으로 이동시킨다 (열릴 때 1회만).
  const pannedCastleKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!castleKey) {
      pannedCastleKeyRef.current = null;
      return;
    }
    if (!cityOpen && detail && pannedCastleKeyRef.current !== castleKey) {
      pannedCastleKeyRef.current = castleKey;
      panToLocation(detail.lat, detail.lon);
    }
  }, [castleKey, cityOpen, detail, panToLocation]);

  const runAction = useCallback(
    async (fn: () => Promise<string | null>) => {
      if (busy) {
        showActionDialog({
          title: "요청을 처리할 수 없습니다",
          message: "잠시 후 다시 시도해 주세요.",
        });
        return;
      }
      setBusy(true);
      try {
        const message = await fn();
        if (message) {
          flash(message);
        }
      } catch (error) {
        showActionDialog({ title: "요청을 처리할 수 없습니다", message: messageOf(error) });
      } finally {
        setBusy(false);
      }
    },
    [busy, flash, showActionDialog],
  );

  const playerLoc = props.getPlayerLocation();
  // 성 다이얼로그 거리 게이트 (서버 규칙과 동일: 입성 100m).
  // 수확/관리는 주인 원격 허용이라 제한 없음.
  const castleDistM =
    playerLoc && detail && Number.isFinite(detail.lat) && Number.isFinite(detail.lon)
      ? haversineM(playerLoc.lat, playerLoc.lon, detail.lat, detail.lon)
      : null;
  const canJoinHere = castleDistM !== null && castleDistM <= 100;
  const showMembershipActions = detail && !detail.myPending && detail.status === "active" && detail.myMemberCastle !== detail.castleKey &&
    showsCastleMembership(detail.kind, detail.owner, detail.isOwner);

  const canServe = showMembershipActions && !detail.ownerIsMyVassal;
  const isKing = props.council.snapshot?.nation?.myRole === "leader";
  const [abdicating, setAbdicating] = useState<string | null>(null);

  const doJoin = (transfer: boolean): Promise<void> =>
    runAction(async () => {
      if (!castleKey || !playerLoc) {
        throw new Error("stale_location");
      }
      const data = (await callApi<{ pending?: unknown }>("/api/castles/join", {
        castleKey,
        lat: playerLoc.lat,
        lon: playerLoc.lon,
        transfer,
        abdicate: isKing && abdicating === castleKey,
      })) as { pending?: unknown };
      setAbdicating(null);
      window.dispatchEvent(new Event("nation-territory-changed"));
      await props.council.refresh();
      await refreshDetail(castleKey);
      await refreshUnits();
      return data.pending === true ? "승인 요청을 보냈습니다." : "이 성의 신하가 되었습니다.";
    });

  const doHarvest = (key?: string): Promise<void> =>
    runAction(async () => {
      const data = await callApi<{
        harvested: { castleKey: string; yield: number }[];
        skipped: string[];
        gained: number;
      }>("/api/territory/harvest", key ? { castleKey: key } : {});
      if (castleKey) {
        await refreshDetail(castleKey);
      }
      await fetchCity();
      return data.harvested.length > 0
        ? data.gained ? `식량 +${fmtNum(data.gained)} (성 ${data.harvested.length}곳)` : "창고가 가득 차 식량을 넣지 못했습니다."
        : key ? "오늘은 이미 수확했습니다." : "수확할 성이 없습니다.";
    });

  const doUnitAct = (
    unitId: string,
    action: "move" | "scout" | "defend" | "join",
    toLat: number,
    toLon: number,
    targetCastleKey: string | null = castleKey,
  ): Promise<void> =>
    runAction(async () => {
      if (action === "move") {
        const now = Date.now();
        if (now - lastMoveRef.current < 3000) {
          return null;
        }
        lastMoveRef.current = now;
      }
      const data = (await callApi<Record<string, unknown>>("/api/units/act", {
        unitId,
        toLat,
        toLon,
        action,
        castleKey: targetCastleKey ?? undefined,
      })) as Record<string, unknown>;
      await refreshUnits();
      if (action === "scout" && Array.isArray(data.castles)) {
        const castles = (data.castles as unknown[]).flatMap((c) => {
          if (typeof c !== "object" || c === null) {
            return [];
          }
          const row = c as Record<string, unknown>;
          if (typeof row.castleKey !== "string" || typeof row.name !== "string") {
            return [];
          }
          return [
            {
              castleKey: row.castleKey,
              name: row.name,
              distance: typeof row.distance === "number" ? row.distance : -1,
              mine: row.mine === true,
            },
          ];
        });
        const unitName = units.find((u) => u.id === unitId)?.name ?? "부대";
        openDialog({ kind: "scout", result: { unitName, castles }, parent: unitList });
        return null;
      }
      if (action === "defend") {
        return "수성 가담 완료 (+10)";
      }
      if (action === "join") {
        return data.pending === true ? "승인 요청을 보냈습니다." : "이 성의 신하가 되었습니다.";
      }
      return null;
    });

  const startUnitTraining = async (targetCastle: string, castleName: string): Promise<void> => {
    setBusy(true);
    try {
      await callApi("/api/units/train", {
        name: unitTrainingName.trim(),
        castleKey: targetCastle,
      });
      setUnitTrainingName("");
      await refreshUnits();
      await fetchCity();
      flash(`${castleName} · 부하 육성 시작! (${trainingLabel})`);
    } catch (error) {
      showActionDialog({ title: "부하 육성을 시작할 수 없습니다", message: messageOf(error) });
    } finally {
      setBusy(false);
    }
  };

  /** 빈 군선은 싸우지 못해 쫓아가지 않고, 만든 항구에만 다시 정박한다. 영주와 배를 탄 부대는 원군이 될 수 없다. 그 밖에는 조준한 자리로 그냥 간다. */
  const aimFor = (unitId: string, lock: TrackTarget | null): TrackTarget | null =>
    isWarshipId(unitId) && (!lock?.castleKey || lock.castleKey !== unitsRef.current.find((unit) => unit.id === unitId)?.ship)
      || lock?.ally && (unitId === LORD_UNIT_ID || unitsRef.current.find((unit) => unit.id === unitId)?.ship) ? null : lock;

  const moveSelectedToCenter = (): void => {
    if (!selectedUnit) {
      return;
    }
    if (isReturning(selectedUnit)) {
      flash(CODE_MESSAGE.defeat_return!);
      return;
    }
    // 조준점이 무법자·남의 부대·영주 위에 있으면 그 대상을 추적한다 (목적지가 대상을 따라간다).
    // 내 성·항구 위에 있으면 그곳으로 가서 주둔한다.
    const lock = aimFor(selectedUnit, props.findTrackTargetAtCenter?.() ?? null);
    const chased = lock?.castleKey ? null : lock;
    if (selectedUnit === LORD_UNIT_ID) {
      startChase(LORD_UNIT_ID, chased);
      void moveLordToCenter(lock ? { dest: { lat: lock.lat, lon: lock.lon }, returnCastleKey: lock.castleKey } : undefined);
      return;
    }
    const center = lock ? { lat: lock.lat, lon: lock.lon } : getMapCenter();
    const unit = units.find((item) => item.id === selectedUnit);
    if (!center || !unit) {
      flash("지도를 움직여 목적지를 가운데에 두세요.");
      return;
    }
    if (movingUnitIdsRef.current.has(selectedUnit)) {
      return;
    }
    if (unit.ship && lock?.castleKey && !HARBOR_BY_KEY.get(lock.castleKey)?.berth) {
      flash("군선은 배를 댈 수 있는 항구에만 주둔할 수 있습니다.");
      return;
    }
    startChase(selectedUnit, chased);
    // 스피너를 먼저 그리고, 무거운 재병합·탐색은 페인트 이후에 시작한다.
    void moveUnitGradually(selectedUnit, unit.lat, unit.lon, center.lat, center.lon, center, false, lock?.castleKey);
  };

  // ── 추적 이동: 목적지를 대상(무법자·남의 부대·영주)의 현재 위치로 계속 갱신한다 ──
  // 대상이 지난 목적지에서 CHASE_REROUTE_M 이상 벗어나면 지금 위치에서 다시 길을 찾는다.
  const CHASE_REROUTE_M = 25;
  // 무법자 공격 버튼은 15m 안에서 나오므로 그보다 가깝게 붙는다.
  const CHASE_NEAR_M = 10;
  const CHASE_SETTLE_M = 6;
  // 창을 다시 켠 직후엔 지도 표시·길찾기 자료가 늦게 따라올 수 있어, 한 번 놓치거나 길찾기에 실패해도
  // 바로 끝내지 않고 몇 번 더 시도한다 (CHASE_GIVE_UP 회 연속이면 끝낸다).
  const CHASE_GIVE_UP = 4;
  const chaseRef = useRef(
    new Map<string, { targetId: string; name: string; destLat: number; destLon: number; misses: number; fails: number }>(),
  );
  const chaseReroutingRef = useRef(new Set<string>());
  const [chaseNames, setChaseNames] = useState<Record<string, string>>({});
  const syncChaseNames = (): void => {
    const next: Record<string, string> = {};
    chaseRef.current.forEach((entry, id) => {
      next[id] = entry.name;
    });
    setChaseNames(next);
  };
  function startChase(commanderId: string, target: TrackTarget | null): void {
    if (!target) {
      if (chaseRef.current.delete(commanderId)) {
        syncChaseNames();
      }
      return;
    }
    chaseRef.current.set(commanderId, {
      targetId: target.id,
      name: target.name,
      destLat: target.lat,
      destLon: target.lon,
      misses: 0,
      fails: 0,
    });
    syncChaseNames();
    flash(`${target.name} 추적을 시작합니다. 목적지가 대상을 따라갑니다.`);
  }
  function endChase(commanderId: string, message?: string): void {
    if (!chaseRef.current.delete(commanderId)) {
      return;
    }
    syncChaseNames();
    if (message) {
      flash(message);
    }
  }
  const chaseTickRef = useRef<() => void>(() => {});
  useEffect(() => {
    chaseTickRef.current = (): void => {
      if (chaseRef.current.size === 0 || !mapPollingActive("travel")) {
        return;
      }
      const getPos = props.getTrackTargetPosition;
      const meters = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number =>
        Math.hypot((b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180), (b.lat - a.lat) * 110540);
      for (const [cid, entry] of [...chaseRef.current]) {
        if (chaseReroutingRef.current.has(cid) || findingPathUnitId === cid) {
          continue;
        }
        if (isAboard(cid)) continue;
        const tpos = getPos?.(entry.targetId) ?? null;
        if (!tpos) {
          entry.misses += 1;
          if (entry.misses >= CHASE_GIVE_UP) {
            endChase(cid, `${entry.name} 놓침`);
          }
          continue;
        }
        entry.misses = 0;
        let cur: { lat: number; lon: number } | null;
        let moving: boolean;
        if (cid === LORD_UNIT_ID) {
          cur = props.getPlayerLocation();
          moving = !!props.lordMoveTarget && props.lordMoveTarget.endsAt > Date.now();
        } else {
          const unit = unitsRef.current.find((u) => u.id === cid);
          if (!unit || unit.state !== "field") {
            endChase(cid);
            continue;
          }
          cur = { lat: unit.lat, lon: unit.lon };
          moving = movingUnitIdsRef.current.has(cid);
        }
        if (!cur) {
          continue;
        }
        // 이미 대상 곁에 있으면 그대로 둔다. 가는 중에는 대상이 목적지에서 크게 벗어날 때만,
        // 멈춘 뒤에는 조금만 벗어나도 다시 쫓아간다.
        const drift = meters({ lat: entry.destLat, lon: entry.destLon }, tpos);
        if (meters(cur, tpos) < CHASE_NEAR_M || drift < (moving ? CHASE_REROUTE_M : CHASE_SETTLE_M)) {
          continue;
        }
        const prevDest = { lat: entry.destLat, lon: entry.destLon };
        entry.destLat = tpos.lat;
        entry.destLon = tpos.lon;
        chaseReroutingRef.current.add(cid);
        const from = cur;
        void (async () => {
          try {
            if (cid === LORD_UNIT_ID) {
              const result = await moveLordToCenter({ dest: tpos, quiet: true });
              if (result === "ok") {
                entry.fails = 0;
              } else {
                // 다음 순번에 다시 시도하도록 목적지를 되돌린다 (기존 이동·경로는 그대로 유지).
                entry.destLat = prevDest.lat;
                entry.destLon = prevDest.lon;
                if (result === "fail") {
                  entry.fails += 1;
                  if (entry.fails >= CHASE_GIVE_UP) {
                    endChase(cid, "길이 막혀 추적을 멈췄습니다.");
                  }
                }
              }
            } else {
              if (movingUnitIdsRef.current.has(cid)) {
                await stopUnitMovement(cid);
                // 이전 이동 애니메이션 루프가 끝날 시간을 준다.
                await new Promise<void>((resolve) => window.setTimeout(resolve, 150));
              }
              if (!chaseRef.current.has(cid)) {
                return;
              }
              const unit = unitsRef.current.find((u) => u.id === cid);
              const start = unit ? { lat: unit.lat, lon: unit.lon } : from;
              // 행군 전체를 기다리지 않는다: 새 경로가 등록되면(경로 캐시) 바로 다음 추적 순번을 받는다.
              routeCacheRef.current.delete(cid);
              let settled = false;
              const marching = moveUnitGradually(cid, start.lat, start.lon, tpos.lat, tpos.lon, undefined, true).finally(() => {
                settled = true;
              });
              const waitUntil = Date.now() + 15_000;
              while (!settled && !routeCacheRef.current.has(cid) && Date.now() < waitUntil) {
                await new Promise<void>((resolve) => window.setTimeout(resolve, 200));
              }
              if (!settled) {
                entry.fails = 0;
                void marching;
                return;
              }
              // 길찾기 실패 등으로 대상 근처에 못 갔으면 다음 순번에 다시 시도한다.
              const after = unitsRef.current.find((u) => u.id === cid);
              if (chaseRef.current.has(cid) && after && meters(after, tpos) > 15) {
                entry.destLat = prevDest.lat;
                entry.destLon = prevDest.lon;
                entry.fails += 1;
                if (entry.fails >= CHASE_GIVE_UP) {
                  endChase(cid, "길이 막혀 추적을 멈췄습니다.");
                }
              } else {
                entry.fails = 0;
              }
            }
          } finally {
            chaseReroutingRef.current.delete(cid);
          }
        })();
      }
    };
  });
  useEffect(() => {
    const id = window.setInterval(() => chaseTickRef.current(), 3000);
    return () => window.clearInterval(id);
  }, []);

  // ── 다가가서 공격: 공격 거리 밖이면 가장 가까운 지휘관이 대상을 추적 이동하고,
  // ATTACK_RANGE_M 안에 들어오면 멈춘 뒤 편성 창을 연다. 추적을 풀거나 이동을 멈추면 취소된다.
  // 서버 판정 여유가 있지만 위치 기록 지연을 고려해 조금 더 안쪽에서 멈춘다.
  const ATTACK_TRIGGER_M = ATTACK_RANGE_M - 4;
  const attackIntentRef = useRef(new Map<string, AttackApproachRequest>());
  const meterDist = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number =>
    Math.hypot((b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180), (b.lat - a.lat) * 110540);
  const commanderPos = (cid: string): { lat: number; lon: number } | null => {
    if (cid === LORD_UNIT_ID) {
      return props.getPlayerLocation();
    }
    const u = unitsRef.current.find((x) => x.id === cid);
    return u ? { lat: u.lat, lon: u.lon } : null;
  };
  const preparation = useRef(0);
  useEffect(() => () => { preparation.current++; }, []);
  const approach = dialog?.kind === "outlawFormation" ? dialog.request : null;
  const hold = approach?.approachHold;
  const heldWildId = approach?.target.type === "outlaw" ? approach.target.wildId : null;
  const refreshAfterRelease = useRef(refreshNeutralUnits);
  useEffect(() => { refreshAfterRelease.current = refreshNeutralUnits; }, [refreshNeutralUnits]);
  useEffect(() => {
    if (!hold || heldWildId === null) return;
    let active = true;
    let expiryTimer: number;
    const expire = (): void => {
      if (!active) return;
      closeDialog("outlawFormation");
      flash(CODE_MESSAGE.approach_expired);
    };
    const scheduleExpiry = (until: number): void => {
      window.clearTimeout(expiryTimer);
      expiryTimer = window.setTimeout(expire, Math.max(0, until - serverNow()));
    };
    scheduleExpiry(hold.until);
    const stop = pollActiveMap(async () => {
      try {
        const data = await callApi<{ until: number }>(approachUrl, { action: "renew", wildId: heldWildId, holdId: hold.id });
        if (active) scheduleExpiry(data.until);
      } catch (err) {
        if (err instanceof Error && (err.message === "approach_expired" || err.message === "outlaw_gone")) expire();
      }
    }, 4 * 60_000, false, "input");
    return () => {
      active = false;
      stop();
      window.clearTimeout(expiryTimer);
      void releaseApproach(heldWildId, hold.id).then(() => refreshAfterRelease.current());
    };
  }, [heldWildId, hold, closeDialog, flash]);
  const readyToAttack = async (cid: string, req: AttackApproachRequest): Promise<void> => {
    if (isAboard(cid)) {
      flash(CODE_MESSAGE.aboard!);
      return;
    }
    const sequence = ++preparation.current;
    attackIntentRef.current.delete(cid);
    endChase(cid);
    if (cid === LORD_UNIT_ID) {
      if (props.lordMoveTarget && props.lordMoveTarget.endsAt > Date.now()) {
        stopLordMovement();
      }
    } else if (movingUnitIdsRef.current.has(cid)) {
      await stopUnitMovement(cid);
    }
    const leadId = cid === LORD_UNIT_ID ? "lord" : cid;
    const target = req.target;
    try {
      const pos = leadId === "lord" ? props.getPlayerLocation() : null;
      if (pos) {
        await callApi("/api/player-location", { lat: pos.lat, lon: pos.lon, source: "gps", accuracy: null });
      }
      if (sequence !== preparation.current) return;
      // 부대가 타지 않은 군선은 싸울 상대가 없어 바로 잡는다
      if (target.type === "unit" && isWarshipId(target.targetId)) {
        const { message } = await callApi<{ message: string }>("/api/units/seize", { unitId: cid, targetOwnerId: target.ownerId, targetId: target.targetId });
        showActionDialog({ title: "빈 군선", message });
        await refreshUnits();
        return;
      }
      let approachHold;
      if (target.type === "outlaw") {
        const id = crypto.randomUUID();
        const held = await callApi<{ lat: number; lon: number; until: number }>(approachUrl, {
          action: "acquire", wildId: target.wildId, holdId: id, leadId,
        });
        if (sequence !== preparation.current) {
          void releaseApproach(target.wildId, id);
          return;
        }
        approachHold = { id, until: held.until };
        // 고정하기 전에 출발한 지도 조회는 옛 이동 경로를 덮어쓸 수 없다.
        neutralAppliedSeqRef.current = ++neutralReqSeqRef.current;
        const rows = neutralUnitsRef.current.map(row => row.id === target.wildId ? {
          ...row, lat: held.lat, lon: held.lon, fromLat: held.lat, fromLon: held.lon,
          destLat: held.lat, destLon: held.lon, endsAt: held.until, moving: false,
        } : row);
        neutralUnitsRef.current = rows;
        setNeutralUnits(rows);
      }
      openDialog({ kind: "outlawFormation", request: {
        target, nonce: Date.now(), leadId, firstSortie: req.firstSortie, approachHold,
      } });
    } catch (err) {
      if (sequence === preparation.current) showActionDialog({ title: "출전 준비", message: messageOf(err) });
    }
  };
  const beginAttackApproach = (req: AttackApproachRequest): void => {
    const tpos = props.getTrackTargetPosition?.(req.trackId) ?? null;
    if (!tpos) {
      flash(`${req.name} 놓침`);
      return;
    }
    const now = Date.now();
    const candidates: Array<{ id: string; pos: { lat: number; lon: number } }> = [];
    const lordPos = props.getPlayerLocation();
    const atSea = req.target.type !== "outlaw" && !!req.target.ship;
    if (!atSea && lordPos && !props.lordGarrisonCastle && !isReturning(LORD_UNIT_ID) && !(lordInjuredUntilRef.current !== null && lordInjuredUntilRef.current > now)) {
      candidates.push({ id: LORD_UNIT_ID, pos: lordPos });
    }
    for (const u of unitsRef.current) {
      // 군선에 탄 부대는 군선끼리만 싸운다
      if (u.state !== "field" || isWarshipId(u.id) || isReturning(u.id) || !!u.ship !== atSea || (typeof u.injuredUntil === "number" && u.injuredUntil > now)) {
        continue;
      }
      candidates.push({ id: u.id, pos: { lat: u.lat, lon: u.lon } });
    }
    if (candidates.length === 0) {
      flash(atSea ? "바다 위의 군선은 군선에 탄 부대만 공격할 수 있습니다." : "출전할 수 있는 지휘관이 없습니다 (모두 귀환·부상·육성·주둔 중).");
      return;
    }
    // 지금 선택한 지휘관이 있으면 그 지휘관, 아니면 가장 가까운 지휘관이 간다.
    if (req.firstSortie && !candidates.some(c => c.id === LORD_UNIT_ID)) { flash("영주가 출전할 수 없습니다."); return; }
    const picked =
      candidates.find(c => req.firstSortie && c.id === LORD_UNIT_ID) ?? candidates.find((c) => c.id === selectedUnitRef.current) ??
      candidates.reduce((best, c) => (meterDist(c.pos, tpos) < meterDist(best.pos, tpos) ? c : best));
    // 같은 지휘관의 이전 공격 요청은 새 요청으로 바꾼다.
    attackIntentRef.current.delete(picked.id);
    if (meterDist(picked.pos, tpos) <= ATTACK_TRIGGER_M) {
      void readyToAttack(picked.id, req);
      return;
    }
    attackIntentRef.current.set(picked.id, req);
    showMovementPanel(picked.id);
    const label = picked.id === LORD_UNIT_ID ? "영주" : (unitsRef.current.find((u) => u.id === picked.id)?.name ?? "부대");
    if (picked.id === LORD_UNIT_ID) {
      void moveLordToCenter({ dest: tpos });
    } else {
      const unitId = picked.id;
      void (async () => {
        // 이미 이동 중이면 멈춘 뒤 새로 출발한다 (이동 중엔 새 이동 지시가 무시된다).
        if (movingUnitIdsRef.current.has(unitId)) {
          await stopUnitMovement(unitId);
          await new Promise<void>((resolve) => window.setTimeout(resolve, 150));
        }
        const from = commanderPos(unitId) ?? picked.pos;
        await moveUnitGradually(unitId, from.lat, from.lon, tpos.lat, tpos.lon);
      })();
    }
    startChase(picked.id, { id: req.trackId, name: req.name, lat: tpos.lat, lon: tpos.lon });
    flash(`${label} → ${req.name} 추적!`);
  };
  const waitingAttack = useRef(new Set<string>());
  const attackCheckRef = useRef<() => void>(() => {});
  useEffect(() => {
    attackCheckRef.current = (): void => {
      for (const [cid, req] of [...attackIntentRef.current]) {
        // 추적이 풀렸으면(이동 중지·추적 해제·대상 놓침) 공격도 취소
        if (!chaseRef.current.has(cid)) {
          attackIntentRef.current.delete(cid);
          continue;
        }
        const tpos = props.getTrackTargetPosition?.(req.trackId) ?? null;
        const cur = commanderPos(cid);
        if (tpos && cur && meterDist(cur, tpos) <= ATTACK_TRIGGER_M) {
          // 다른 창을 보고 있으면 계속 따라가다가 창을 닫을 때 연다
          if (dialog && !(dialog.kind === "sheet" && dialog.sheet === "move")) {
            if (!waitingAttack.current.has(cid)) flash(`${req.name}에 닿았습니다. 창을 닫으면 싸웁니다.`);
            waitingAttack.current.add(cid);
            continue;
          }
          waitingAttack.current.delete(cid);
          void readyToAttack(cid, req);
        }
      }
    };
  });
  useEffect(() => {
    const id = window.setInterval(() => attackCheckRef.current(), 600);
    return () => window.clearInterval(id);
  }, []);
  const attackApproachNonce = props.attackApproach?.nonce ?? null;
  useEffect(() => {
    const req = props.attackApproach;
    if (!req) {
      return;
    }
    props.onAttackApproachHandled?.();
    beginAttackApproach(req);
    // 요청(nonce)마다 한 번만 처리한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attackApproachNonce]);

  // ── 공성 행군: 편성한 지휘관이 모두 성으로 가고, 가장 먼저 도착해 멈춘 지휘관이 전투를 연다.
  // 아직 오는 중인 지휘관은 행군을 이어가고, 도착하는 시각에 전장에 들어온다 (서버가 행군 도착 시각으로 정한다).
  /** 행군 등록 직후 이동 상태가 반영될 때까지는 멈춤으로 보지 않는다 */
  const SIEGE_SETTLE_MS = 3_000;
  /** 성에 도착했다고 보는 거리 (행군 뒤 서버 공성 거리 150m보다 조금 안쪽) */
  const SIEGE_ARRIVE_M = 140;
  /** 공성 행군 한 건: 편성한 지휘관 모두가 성으로 간다. routing은 길찾기가 아직 안 끝난 지휘관 */
  interface SiegeMarch {
    req: SiegeMarchRequest;
    pos: { lat: number; lon: number };
    members: string[];
    lead: string;
    routing: Set<string>;
    issuedAt: number;
    /** 전투를 열 지휘관. 정해지면 「전투 시작」 버튼이 뜬다 */
    ready?: string | null;
  }
  const siegeIntentRef = useRef(new Map<number, SiegeMarch>());
  const [readySieges, setReadySieges] = useState<{ nonce: number; name: string }[]>([]);
  const siegeStorageKey = "tribes:siege-marches:" + props.guideKey;
  /** 창을 닫았다 열어도 공성을 잇도록 행군 명단을 남긴다. */
  const saveSieges = (): void => {
    const rows = [...siegeIntentRef.current.values()].map(({ req, pos, members, lead }) => ({ req, pos, members, lead }));
    try {
      if (rows.length) localStorage.setItem(siegeStorageKey, JSON.stringify(rows));
      else localStorage.removeItem(siegeStorageKey);
    } catch { /* 저장소가 막혀 있어도 이번 행군은 그대로 간다 */ }
  };
  useEffect(() => {
    if (!unitsLoaded) return;
    try {
      const rows = JSON.parse(localStorage.getItem(siegeStorageKey) ?? "[]") as Pick<SiegeMarch, "req" | "pos" | "members" | "lead">[];
      // 하루가 지난 행군은 잊는다
      for (const row of rows) if (row.req.nonce > Date.now() - 86_400_000 && !siegeIntentRef.current.has(row.req.nonce)) siegeIntentRef.current.set(row.req.nonce, { ...row, routing: new Set(), issuedAt: Date.now() });
    } catch { /* 못 읽으면 이어 갈 행군이 없다 */ }
  }, [unitsLoaded, siegeStorageKey]);
  const commanderMoving = (cid: string): boolean =>
    cid === LORD_UNIT_ID
      ? !!props.lordMoveTarget && props.lordMoveTarget.endsAt > Date.now()
      : movingUnitIdsRef.current.has(cid) || (unitsRef.current.find((unit) => unit.id === cid)?.moveTarget?.endsAt ?? 0) > Date.now();
  const dropSiege = (nonce: number): void => {
    siegeIntentRef.current.delete(nonce);
    setReadySieges((rows) => rows.filter((row) => row.nonce !== nonce));
    saveSieges();
  };
  const launchSiege = async (march: SiegeMarch, first: string): Promise<void> => {
    dropSiege(march.req.nonce);
    // 선두(먼저 도착한 지휘관)만 자리를 확정하고, 나머지는 행군을 멈추지 않는다
    let lordArrivesAt: number | undefined;
    for (const cid of march.members) {
      if (cid !== first) {
        if (cid === LORD_UNIT_ID && props.lordMoveTarget && props.lordMoveTarget.endsAt > Date.now()) lordArrivesAt = props.lordMoveTarget.endsAt;
        continue;
      }
      if (cid === LORD_UNIT_ID) {
        if (props.lordMoveTarget && props.lordMoveTarget.endsAt > Date.now()) stopLordMovement();
        const pos = props.getPlayerLocation();
        if (pos) {
          try {
            await callApi("/api/player-location", { lat: pos.lat, lon: pos.lon, source: "gps", accuracy: null });
          } catch {
            // 위치 기록 실패는 서버 거리 판정이 알려 준다
          }
        }
      } else if (movingUnitIdsRef.current.has(cid)) {
        await stopUnitMovement(cid);
      }
    }
    const req = march.req;
    // 서버는 첫 칸을 선두로 본다: 먼저 도착한 지휘관을 맨 앞에 둔다
    const leadSlot = first === LORD_UNIT_ID ? "lord" : first;
    const slots = [leadSlot, ...req.slots.filter((id): id is string => !!id && id !== leadSlot && march.members.includes(id === "lord" ? LORD_UNIT_ID : id))];
    const res = await startFieldBattle({
      slots,
      target: { type: "castle", castleKey: req.castleKey },
      requestId: crypto.randomUUID(),
      marched: true,
      ...(lordArrivesAt ? { lordArrivesAt } : {}),
    });
    if (res.ok && res.battleId) {
      window.location.assign(`/battle/${encodeURIComponent(res.battleId)}`);
      return;
    }
    showActionDialog({
      title: `${req.name} 공성`,
      message: res.code === "too_far" ? `성에 닿지 못했습니다. ${res.message}` : res.message,
    });
  };
  const marchCommander = (march: SiegeMarch, cid: string): void => {
    const pos = march.pos;
    if (cid === LORD_UNIT_ID) {
      march.routing.add(cid);
      void moveLordToCenter({ dest: pos, quiet: true }).then((result) => {
        march.routing.delete(cid);
        if (result !== "ok") {
          // 영주가 못 가면 나머지만 간다. 선두가 영주였다면 도착 후 서버가 거리를 알려 준다.
          march.members = march.members.filter((m) => m !== cid);
          if (result === "fail") flash(`${march.req.name}까지 길이 없습니다.`);
        }
        march.issuedAt = Math.max(march.issuedAt, Date.now());
      });
      return;
    }
    march.routing.add(cid);
    void (async () => {
      // 이미 이동 중이면 멈춘 뒤 새로 출발한다 (이동 중엔 새 이동 지시가 무시된다).
      if (movingUnitIdsRef.current.has(cid)) {
        await stopUnitMovement(cid);
        await new Promise<void>((resolve) => window.setTimeout(resolve, 150));
      }
      const from = commanderPos(cid);
      if (!from) {
        march.routing.delete(cid);
        return;
      }
      // moveUnitGradually는 첫 await 전에 이동 중 표시를 하므로, 호출 직후 routing에서 뺀다.
      const moving = moveUnitGradually(cid, from.lat, from.lon, pos.lat, pos.lon, undefined, true);
      march.routing.delete(cid);
      march.issuedAt = Math.max(march.issuedAt, Date.now());
      await moving;
    })();
  };
  const beginSiegeMarch = async (req: SiegeMarchRequest): Promise<void> => {
    const castle = props.castlePoints.find((c) => c.eventKey === req.castleKey);
    if (!castle) {
      flash(`${req.name}의 위치를 찾을 수 없습니다.`);
      return;
    }
    const toCid = (id: string): string => (id === "lord" ? LORD_UNIT_ID : id);
    // 출전하려고 방금 주둔을 푼 지휘관: 성 앞 위치·출성 상태를 먼저 받아 온다
    const released = new Set((req.released ?? []).map(toCid));
    if (released.size) {
      if (released.has(LORD_UNIT_ID) && req.lordBase) props.onLordSetBase?.(req.lordBase);
      await refreshUnits();
    }
    const lead = toCid(req.leadId);
    const chosen = [...new Set(req.slots.filter((id): id is string => !!id).map(toCid))];
    const skipped: string[] = [];
    const members = chosen.filter((cid) => {
      if (cid === LORD_UNIT_ID) {
        if ((props.lordGarrisonCastle && !released.has(cid)) || isReturning(cid)) {
          skipped.push("영주");
          return false;
        }
        return true;
      }
      const unit = unitsRef.current.find((u) => u.id === cid);
      if (!unit || (unit.state !== "field" && !released.has(cid)) || isReturning(cid)) {
        skipped.push(unit?.name ?? "부대");
        return false;
      }
      return true;
    });
    if (!members.includes(lead)) {
      flash("선두 지휘관이 행군할 수 없는 상태입니다.");
      return;
    }
    // 같은 지휘관이 들어 있던 이전 공격·공성 지시는 새 지시로 바꾼다.
    for (const [nonce, old] of [...siegeIntentRef.current]) {
      if (old.members.some((m) => members.includes(m))) dropSiege(nonce);
    }
    for (const cid of members) {
      attackIntentRef.current.delete(cid);
      endChase(cid);
    }
    const march: SiegeMarch = {
      req,
      pos: { lat: castle.lat, lon: castle.lon },
      members,
      lead,
      routing: new Set(),
      issuedAt: Date.now(),
    };
    siegeIntentRef.current.set(req.nonce, march);
    saveSieges();
    showMovementPanel(lead);
    for (const cid of members) marchCommander(march, cid);
    const names = members.map((cid) =>
      cid === LORD_UNIT_ID ? "영주" : (unitsRef.current.find((u) => u.id === cid)?.name ?? "부대"),
    );
    flash(
      `${names.join(", ")} → ${req.name} 행군!` +
        (skipped.length ? ` (${skipped.join(", ")}: 행군 불가)` : ""),
    );
  };
  const siegeCheckRef = useRef<() => void>(() => {});
  useEffect(() => {
    siegeCheckRef.current = (): void => {
      const now = Date.now();
      for (const march of [...siegeIntentRef.current.values()]) {
        if (march.routing.size > 0 || now - march.issuedAt <= SIEGE_SETTLE_MS) continue;
        // 그 사이 져서 돌아가거나 성에 들어간 지휘관은 뺀다
        march.members = march.members.filter((cid) => cid === LORD_UNIT_ID ? !props.lordGarrisonCastle && !isReturning(cid)
          : unitsRef.current.find((unit) => unit.id === cid)?.state === "field" && !isReturning(cid));
        if (!march.members.length) {
          dropSiege(march.req.nonce);
          continue;
        }
        const stillMoving = march.members.some(commanderMoving);
        // 성 앞에 도착해 멈춘 지휘관이 전투를 연다. 모여서 공격이면 모두 도착할 때까지 기다린다.
        const arrived = march.members.filter((cid) => {
          if (commanderMoving(cid)) return false;
          const at = commanderPos(cid);
          const berth = unitsRef.current.find((unit) => unit.id === cid)?.ship ? HARBOR_BY_KEY.get(march.req.castleKey)?.berth : null;
          return !!at && meterDist(at, berth ?? march.pos) <= SIEGE_ARRIVE_M;
        });
        if (arrived.length) {
          const first = march.req.together && stillMoving ? null : arrived.includes(march.lead) ? march.lead : arrived[0]!;
          // 하던 일을 끊지 않게 바로 전장으로 옮기지 않고 버튼으로 알린다
          if (!!first !== !!march.ready) setReadySieges((rows) => [...rows.filter((row) => row.nonce !== march.req.nonce), ...(first ? [{ nonce: march.req.nonce, name: march.req.name }] : [])]);
          march.ready = first;
          continue;
        }
        // 아무도 성 앞에 닿지 못하고 모두 멈췄으면 선두로 시도한다 (서버가 거리를 알려 준다)
        if (stillMoving) continue;
        void launchSiege(march, march.lead);
      }
    };
  });
  useEffect(() => {
    const id = window.setInterval(() => siegeCheckRef.current(), 800);
    return () => window.clearInterval(id);
  }, []);

  const siegeMarchNonce = props.siegeMarch?.nonce ?? null;
  useEffect(() => {
    const req = props.siegeMarch;
    if (!req) return;
    props.onSiegeMarchHandled?.();
    void beginSiegeMarch(req);
    // 요청(nonce)마다 한 번만 처리한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siegeMarchNonce]);

  const isLordSelected = selectedUnit === LORD_UNIT_ID;

  // useCallback이 아닌 일반 함수로 둔다 (호출 시점의 최신 props를 읽기 위해).
  const showMovementPanel = (unitId: string, parent?: MapDialog): void => {
    setSelectedUnit(unitId);
    openDialog({ kind: "sheet", sheet: "move", parent });
  };

  const openLordMovement = (parent?: MapDialog): void => {
    if (props.lordGarrisonCastle) return;
    // 부대와 달리 플레이어는 위치가 없을 수 있다. 없으면 지도 중앙을 기점으로 삼는다.
    const playerPos = props.getPlayerLocation() ?? getMapCenter();
    if (!playerPos) {
      flash("플레이어 위치를 확인할 수 없습니다.");
      return;
    }
    props.onLordSetBase?.({ lat: playerPos.lat, lon: playerPos.lon });
    panToLocation(playerPos.lat, playerPos.lon);
    showMovementPanel(LORD_UNIT_ID, parent);
  };

  const stopLordMovement = (): void => {
    if (isReturning(LORD_UNIT_ID) && props.lordMoveTarget?.defeated) {
      flash(CODE_MESSAGE.defeat_return!);
      return;
    }
    if (isAboard(LORD_UNIT_ID)) {
      flash(CODE_MESSAGE.aboard!);
      return;
    }
    endChase(LORD_UNIT_ID);
    if (props.lordMoveTarget?.buildHome) flash("성 짓기를 멈췄습니다.");
    refundLordFare();
    clearRoute(LORD_UNIT_ID);
    props.onLordMoveStop?.();
  };

  // 영주 이동 주문 (부대와 동일한 방식: 목적지 스냅 → 경로 → 소요시간 → 주문 등록).
  // 서버 주문 없이 클라이언트 권위로 즉시 이동한다.
  // useCallback이 아닌 일반 함수로 둔다 (호출 시점의 최신 props를 읽기 위해).
  // 경로의 불필요한 왕복(루프)을 잘라낸다: 이전 점을 15m 안으로 되밟으면 그 구간을 제거한다.
  const removePathLoops = (pts: Array<{ lat: number; lon: number }>): Array<{ lat: number; lon: number }> => {
    const kxOf = (lat: number): number => 111320 * Math.cos((lat * Math.PI) / 180);
    const out: Array<{ lat: number; lon: number }> = [];
    for (const p of pts) {
      const last = out[out.length - 1];
      if (last) {
        const kx = kxOf(p.lat);
        if (Math.hypot((p.lon - last.lon) * kx, (p.lat - last.lat) * 110540) < 1) {
          continue;
        }
      }
      let cut = -1;
      for (let k = 0; k < out.length - 1; k += 1) {
        const q = out[k];
        if (!q) {
          continue;
        }
        const kx = kxOf(p.lat);
        if (Math.hypot((p.lon - q.lon) * kx, (p.lat - q.lat) * 110540) < 15) {
          cut = k;
          break;
        }
      }
      if (cut >= 0) {
        out.length = cut + 1;
      } else {
        out.push(p);
      }
    }
    // 가까운 목적지를 루프의 일부로 잘랐다면 원래 경로로 이동한다.
    return out.length >= 2 && out.at(-1) === pts.at(-1) ? out : pts;
  };
  /** 길찾기 실패 안내. 다른 나라 성이 있으면 막혔을 가능성도 알린다. */
  const blockedMessage = (blocks: readonly CastleBlock[]): string =>
    blocks.length > 0 ? "길이 없거나 다른 나라 성이 막고 있습니다." : "길이 막혔습니다. 다른 곳을 골라 주세요.";
  /** "ok" 새 이동 등록, "fail" 길찾기 실패, "skip" 다른 작업 중이라 건너뜀 */
  const moveLordToCenter = async (
    opts?: { dest?: { lat: number; lon: number }; quiet?: boolean; returnCastleKey?: string; defeated?: boolean; buildHome?: HomeSite },
  ): Promise<"ok" | "fail" | "skip"> => {
    if (props.lordGarrisonCastle || (isReturning(LORD_UNIT_ID) && !opts?.defeated)) return "skip";
    const quiet = opts?.quiet === true;
    if (isAboard(LORD_UNIT_ID) && !opts?.defeated) {
      if (!quiet) flash(CODE_MESSAGE.aboard!);
      return "skip";
    }
    const routeStartedAt = Date.now();
    const center = opts?.dest ?? getMapCenter();
    const from = props.getPlayerLocation() ?? getMapCenter();
    if (!center || !from) {
      if (!quiet) {
        flash("지도를 움직여 목적지를 가운데에 두세요.");
      }
      return "skip";
    }
    if (busy) {
      return "skip";
    }
    if (opts?.buildHome) endChase(LORD_UNIT_ID);
    setBusy(true);
    setFindingPathUnitId(LORD_UNIT_ID);
    // 추적 재계산(quiet)은 새 경로를 찾을 때까지 지금 경로를 그대로 보여 준다.
    if (!quiet) {
      onMovePath(null);
      onMoveDestination(center);
    }
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    try {
      ensureWalkableData(center.lat, center.lon);
      ensureWalkableData(from.lat, from.lon);
      // 출발지도 도로 위로 스냅한다 (GPS 오차·지도 중앙 지정 대비).
      const snappedFrom =
        (await snapToNearestWalkableLocation(from.lat, from.lon, 200)) ?? null;
      const startLat = snappedFrom?.lat ?? from.lat;
      const startLon = snappedFrom?.lon ?? from.lon;
      const snapped =
        (await snapToNearestWalkableLocation(center.lat, center.lon, 500)) ??
        (await snapToNearestWalkableLocation(center.lat, center.lon, 3000));
      if (!quiet && snapped && (Math.abs(snapped.lat - center.lat) > 1e-9 || Math.abs(snapped.lon - center.lon) > 1e-9)) {
        const km = snapped.distanceM >= 1000
          ? `${(snapped.distanceM / 1000).toFixed(1)}km`
          : `${Math.round(snapped.distanceM)}m`;
        flash(`가까운 길로 맞췄습니다 (${km})`);
      }
      const toLat = snapped?.lat ?? center.lat;
      const toLon = snapped?.lon ?? center.lon;
      const kx = 111320 * Math.cos((startLat * Math.PI) / 180);
      const distM = Math.hypot((toLon - startLon) * kx, (toLat - startLat) * 110540);
      if (distM < 1) {
        orderLord({
          returnCastleKey: opts?.returnCastleKey,
          buildHome: opts?.buildHome,
          ...(opts?.defeated ? { defeated: true as const } : {}),
          fromLat: startLat,
          fromLon: startLon,
          lat: toLat,
          lon: toLon,
          startedAt: Date.now(),
          endsAt: Date.now(),
          via: null,
          path: null,
        });
        return "ok";
      }
      // 같은 국가·동맹이 아닌 성은 돌아가고, 그 성이 목적지면 앞에서 멈춘다.
      const lordFrom = { lat: startLat, lon: startLon };
      const blocks = routeBlocks(props.castleBlocks, lordFrom, { lat: toLat, lon: toLon });
      const gate = castleAtDestination(props.castleBlocks, lordFrom, { lat: toLat, lon: toLon });
      const untangle = (pts: Array<{ lat: number; lon: number }>): Array<{ lat: number; lon: number }> => {
        const out = removePathLoops(pts);
        return out.some((p, i) => i > 0 && segmentBlocked(blocks, out[i - 1]!, p)) ? pts : out;
      };
      const lordTo = { lat: toLat, lon: toLon };
      const { sea, voyage } = await findSeaRoute(lordFrom, lordTo, spendable(props.lordMoveTarget));
      // 진 영주는 배나 역마차를 기다리지 않는다 (길이 없으면 곧장 돌아온다)
      if (sea && opts?.defeated) return "fail";
      const sailing = voyage && !opts?.defeated ? await payLordFare(voyage) : null;
      let path: Array<{ lat: number; lon: number }> | null = sailing?.path ?? null;
      if (!path && distM > 20000) {
        const routed = await requestRoute<{ path?: Array<{ lat: number; lon: number }> }>(lordFrom, lordTo);
        const trimmed = untangle(routed?.path ?? []);
        if (trimmed.length >= 2) path = trimmed;
      }
      if (!path) {
        // 부대와 동일한 클라이언트 길찾기 (이동가능영역 그래프).
        try {
          const deadlineMs = Math.min(Date.now() + 8000, routeStartedAt + ROUTE_TOTAL_MS);
          const found = await findWalkablePathRecursive(startLat, startLon, toLat, toLon, 8000, deadlineMs, blocks);
          if (found && found.length >= 2) {
            const smoothed = smoothPathLatLon(found, blocks);
            const trimmed = untangle(smoothed.length >= 2 ? smoothed : found);
            if (trimmed.length >= 2) {
              path = trimmed;
            }
          }
        } catch {
          path = null;
        }
      }
      if (!path) {
        if (quiet) {
          return "fail";
        }
        showActionDialog({
          title: "영주를 이동할 수 없습니다",
          message: sea ? NO_FERRY_MESSAGE : blockedMessage(blocks),
        });
        return "fail";
      }
      if (sailing && !quiet) flash(departLabel(sailing.rides));
      if (gate && !sailing) {
        path = stopAtCastle([lordFrom, ...path, { lat: toLat, lon: toLon }], gate);
        if (!quiet) flash(`${gate.name} 앞에서 멈춥니다`);
      }
      const end = (gate || sailing ? path.at(-1) : null) ?? { lat: toLat, lon: toLon };
      const startedAt = Date.now();
      const order: UnitMoveTarget = {
        returnCastleKey: opts?.returnCastleKey,
        buildHome: opts?.buildHome,
        ...(opts?.defeated ? { defeated: true as const } : {}),
        fromLat: startLat,
        fromLon: startLon,
        lat: end.lat,
        lon: end.lon,
        startedAt,
        endsAt: startedAt,
        via: null,
        path,
        ...(sailing ? { rides: sailing.rides } : {}),
      };
      const line = movePolyline(order);
      let totalLen = 0;
      for (let i = 1; i < line.length; i += 1) {
        const a = line[i - 1];
        const b = line[i];
        if (!a || !b) {
          continue;
        }
        const segKx = 111320 * Math.cos((a.lat * Math.PI) / 180);
        totalLen += Math.hypot((b.lon - a.lon) * segKx, (b.lat - a.lat) * 110540);
      }
      const durationMs = unitTravelMs(totalLen, opts?.defeated);
      order.endsAt = sailing ? sailing.endsAt : startedAt + durationMs;
      orderLord(order);
      publishRouteLive(LORD_UNIT_ID, line, end, true);
      setMoveNow(Date.now());
      return "ok";
    } catch (error) {
      if (!quiet) {
        showActionDialog({ title: "영주 이동을 시작할 수 없습니다", message: messageOf(error) });
      }
      return "fail";
    } finally {
      setBusy(false);
      setFindingPathUnitId((current) => (current === LORD_UNIT_ID ? null : current));
    }
  };
  // 성 자리를 고르는 동안 위치·성 목록이 바뀌므로 누른 순간의 최신 함수를 부른다
  const moveLordRef = useRef(moveLordToCenter);
  useEffect(() => {
    moveLordRef.current = moveLordToCenter;
  });

  // 다구간 이동 체인: 구간별로 경로를 풀면서 이동한다 (초장거리 대응).
  // 단일 구간이면 길 없을 때 차단하고, 다구간이면 데이터 없는 구간은 직선으로 메운다.
  const runMoveChain = async (args: {
    returnCastleKey?: string;
    unitId: string;
    fromLat: number;
    fromLon: number;
    destLat: number;
    destLon: number;
    via: Array<{ lat: number; lon: number }>;
    tripStartedAt: number;
    register: boolean;
    // 체인 중간 청크용: 부분 행군이어도 실제 도착점을 반환해 다음 청크가 이어간다.
    // strictEnd면 중간 부분행군 안내 다이얼로그를 억제한다 (마지막 청크만 표시).
    strictEnd?: boolean;
    // 장거리 청크 행군 표시용: 빨간 마커·진행 문구에 쓰는 최종 목적지와 구간 라벨.
    displayDest?: { lat: number; lon: number };
    legLabel?: string;
    // 길찾기 예산 오버라이드 (없으면 ROUTE_BUDGET_MS).
    budgetMs?: number;
    // 서버 통합 그래프 경로 (있으면 클라이언트 라우팅 1~2단계를 스킵한다).
    presetPath?: Array<{ lat: number; lon: number }>;
    // 배를 타는 이동. 서버가 시간표로 시각을 정해 돌려준다.
    voyage?: FerryVoyage;
  }): Promise<{ ok: boolean; endLat: number; endLon: number; partial: boolean }> => {
    const { unitId, fromLat, fromLon, destLat, destLon, via, tripStartedAt, register, strictEnd = false, displayDest, legLabel, budgetMs, presetPath, voyage } = args;
    const routeBudgetMs = budgetMs ?? ROUTE_BUDGET_MS;
    const tripFrom = { lat: fromLat, lon: fromLon };
    // 군선은 서버가 찾은 바닷길을 그대로 가고, 성에 막히지 않는다
    const sailing = !!unitsRef.current.find((unit) => unit.id === unitId)?.ship;
    const blocks = sailing ? [] : routeBlocks(props.castleBlocks, tripFrom, { lat: destLat, lon: destLon });
    const gate = sailing ? null : castleAtDestination(props.castleBlocks, tripFrom, { lat: destLat, lon: destLon });
    const fail = { ok: false, endLat: fromLat, endLon: fromLon, partial: false };
    // 서버 주문 시각 (등록 후 서버 응답으로 확정 — 애니메이션·진행률 기준).
    let orderStartedAt = tripStartedAt;
    let orderEndsAt = tripStartedAt;
    let rides: FerryRide[] | undefined;
    const kx = 111320 * Math.cos((fromLat * Math.PI) / 180);
    const straightOf = (aLat: number, aLon: number, bLat: number, bLon: number): number =>
      Math.hypot((bLon - aLon) * kx, (bLat - aLat) * 110540);
    // 이미 지난 경유지는 잘라낸다 (재개 시 출발점 방향 역행 방지).
    // via는 출발지→목적지 직선 위 점들이므로, 현재 위치 투영보다
    // 100m 이상 뒤에 있는 앞부분은 이미 지난 것으로 간주한다.
    // 신규 주문이면 아무것도 잘리지 않는다 (전부 앞에 있음).
    let chainVia = via;
    {
      const dx = destLon - fromLon;
      const dy = destLat - fromLat;
      const len2 = dx * dx + dy * dy;
      if (len2 > 0 && via.length > 0) {
        const axisM = Math.hypot(dx * kx, dy * 110540) || 1;
        const eps = 100 / axisM;
        let cut = 0;
        while (cut < via.length) {
          const v = via[cut];
          if (!v) {
            break;
          }
          const t = ((v.lon - fromLon) * dx + (v.lat - fromLat) * dy) / len2;
          if (t >= -eps) {
            break;
          }
          cut += 1;
        }
        if (cut > 0) {
          chainVia = via.slice(cut);
        }
      }
    }
    const joints: Array<{ lat: number; lon: number }> = [
      { lat: fromLat, lon: fromLon },
      ...chainVia,
      { lat: destLat, lon: destLon },
    ];
    const usePreset = !!presetPath && presetPath.length >= 2;
    let marchSegs: Array<Array<{ lat: number; lon: number }>> | null = null;
    let partial = false;
    let totalEst = 0;
    if (usePreset) {
      // 서버 경로: 그대로 단일 구간으로 쓴다.
      marchSegs = [presetPath as Array<{ lat: number; lon: number }>];
      setFindingPathUnitId((current) => (current === unitId ? null : current));
      setFindingProgress(null);
    } else {
    totalEst = unitTravelMs(straightOf(fromLat, fromLon, destLat, destLon));
    setMoveProgressMap((prev) => ({ ...prev, [unitId]: { startedAt: tripStartedAt, durationMs: totalEst, destLat, destLon } }));
    setMoveNow(Date.now());
    // 서버 권위: 경로는 먼저 계산하고 주문서는 확정 경로와 함께 1회만 등록한다.
    // (등록 후 재계산·재동기화 없음 — 리로드 후 A* 재실행의 원인이었음)
      // 1단계: 경유지 스냅 + 무도로(void) 경유지 제거. 스냅 반경은 좁게 잡는다.
      // (넓게 잡으면 물 위 경유지가 수 km 밖 해안으로 끌려가 강제 왕복·대우회를 만든다.
      //  실제 46km 주문에서 5곳의 막다른 왕복이 이 때문이었음)
      // 스냅 실패한 내부 경유지는 빼고 양옆을 잇는다 (재귀 분할이 긴 다리를 처리).
      // 스냅 거리도 기록한다 (실패 다리 병합 시 멀리 끌려간 쪽을 먼저 버린다).
      const snappedJoints = await Promise.all(
        joints.map(async (joint, ji) => {
          if (!joint || ji === 0 || ji === joints.length - 1) {
            return joint ? { ...joint, snapM: 0 } : null;
          }
          const snapped = await snapToNearestWalkableLocation(joint.lat, joint.lon, 300, true);
          if (!snapped || segmentBlocked(blocks, snapped, snapped)) {
            return null;
          }
          return { lat: snapped.lat, lon: snapped.lon, snapM: snapped.distanceM };
        }),
      );
      if (!movingUnitIdsRef.current.has(unitId)) {
        return fail;
      }
      const keptJoints = snappedJoints.filter(
        (joint): joint is { lat: number; lon: number; snapM: number } => joint !== null,
      );
      // 2단계: 다리 단위 탐색. 경유지가 고정되어 있어 다리끼리 독립적이다.
      // (기존 전경/백그라운드 공유 캐시는 시작점 불일치로 어긋난 경로를 재사용해서 제거)
      // 실패한 다리는 이웃과 합쳐 더 긴 다리로 재시도한다 (최대 4회).
      // 나쁜 경유지(고립 조각 등)를 건너뛰면 뚫리는 경우가 많다.
      // 40개 넘는 다리를 Promise.all 한 번에 묶으면 첫 라운드 하나가 수 분 걸리므로
      // 4개씩 배치로 끊고 배치마다 예산을 확인한다 (초장거리 무응답 방지).
      const LEG_BATCH = 8;
      const routeSpan = async (
        a: { lat: number; lon: number },
        b: { lat: number; lon: number },
        deadlineMs: number,
      ): Promise<Array<{ lat: number; lon: number }> | null> => {
        if (!movingUnitIdsRef.current.has(unitId)) {
          return null;
        }
        const seg = await findWalkablePathRecursive(a.lat, a.lon, b.lat, b.lon, 8000, deadlineMs, blocks);
        if (!seg || seg.length === 0) {
          return null;
        }
        if (!movingUnitIdsRef.current.has(unitId)) {
          return null;
        }
        return seg;
      };
      let spanJoints = [...keptJoints];
      const spanCache = new Map<string, Array<{ lat: number; lon: number }>>();
      const spanKey = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): string =>
        `${a.lat.toFixed(6)},${a.lon.toFixed(6)}-${b.lat.toFixed(6)},${b.lon.toFixed(6)}`;
      let spanPaths: Array<Array<{ lat: number; lon: number }> | null> | null = null;
      const routeStart = Date.now();
      let budgetHit = false;
      for (let round = 0; round < 5; round += 1) {
        // 시간 예산 초과 시 새 라운드를 열지 않고 풀린 앞부분까지만 쓴다 (부분 행군).
        if (round > 0 && Date.now() - routeStart > routeBudgetMs) {
          budgetHit = true;
          break;
        }
        const legCount = spanJoints.length - 1;
        const results: Array<Array<{ lat: number; lon: number }> | null> = new Array(legCount).fill(null);
        const deadlineMs = routeStart + routeBudgetMs;
        for (let bi = 0; bi < legCount; bi += LEG_BATCH) {
          // 배치마다 예산 확인 — 초과 시 지금까지 풀린 앞부분으로 부분 행군한다.
          if (Date.now() > deadlineMs) {
            budgetHit = true;
            break;
          }
          const batchEnd = Math.min(legCount, bi + LEG_BATCH);
          const batchOutcomes = await Promise.all(
            spanJoints.slice(bi + 1, batchEnd + 1).map(async (rawEnd, offset) => {
              const index = bi + offset;
              const a = spanJoints[index];
              if (!rawEnd || !a) {
                return null;
              }
              const cached = spanCache.get(spanKey(a, rawEnd));
              if (cached) {
                return cached;
              }
              const seg = await routeSpan(a, rawEnd, deadlineMs);
              if (seg && seg.length > 0) {
                spanCache.set(spanKey(a, rawEnd), seg);
              }
              return seg;
            }),
          );
          batchOutcomes.forEach((seg, offset) => {
            results[bi + offset] = seg;
          });
          setFindingProgress({
            done: results.filter((seg) => seg && seg.length > 0).length,
            total: results.length,
          });
          if (!movingUnitIdsRef.current.has(unitId)) {
            break;
          }
        }
        if (results.every((seg) => seg && seg.length > 0)) {
          spanPaths = results as Array<Array<{ lat: number; lon: number }>>;
          break;
        }
        // 예산 소진(배치 도중 중단)이면 병합 라운드를 열지 않고 풀린 앞부분으로 간다.
        if (budgetHit || !movingUnitIdsRef.current.has(unitId)) {
          break;
        }
        if (spanJoints.length <= 2 || !movingUnitIdsRef.current.has(unitId)) {
          break;
        }
        // 실패 다리의 양쪽 끝 중 스냅이 멀리 끌려간 쪽(고립 가능성)을 버리고 이웃과 합친다.
        // 첫 다리는 끝점을, 마지막 다리는 시작점을, 나머지는 스냅이 먼 쪽을 버린다.
        const failed = new Set<number>();
        results.forEach((seg, i) => {
          if (!seg || seg.length === 0) {
            failed.add(i + 1);
          }
        });
        const drop = new Set<number>();
        failed.forEach((li) => {
          const a = spanJoints[li - 1];
          const b = spanJoints[li];
          if (!a || !b) {
            return false;
          }
          if (li <= 1) {
            drop.add(li);
          } else if (li >= spanJoints.length - 1) {
            drop.add(li - 1);
          } else if ((a.snapM ?? 0) >= (b.snapM ?? 0)) {
            drop.add(li - 1);
          } else {
            drop.add(li);
          }
        });
        const next: Array<{ lat: number; lon: number; snapM: number }> = [];
        spanJoints.forEach((joint, ji) => {
          if (ji === 0 || ji === spanJoints.length - 1 || !drop.has(ji)) {
            if (joint) {
              next.push(joint);
            }
          }
        });
        if (next.length >= spanJoints.length) {
          break;
        }
        spanJoints = next;
      }
      const legPaths = spanPaths;
      setFindingPathUnitId((current) => (current === unitId ? null : current));
      setFindingProgress(null);
      // 전부 풀리면 그대로, 아니면 시작부터 연속으로 풀린 다리까지만 부분 행군한다.
      // (직선 폴백 없음. 부분 행군도 실제 길만 걷는다)
      marchSegs =
        legPaths && legPaths.every((seg) => seg && seg.length > 0)
          ? (legPaths as Array<Array<{ lat: number; lon: number }>>)
          : null;
      if (!marchSegs && movingUnitIdsRef.current.has(unitId)) {
        const prefix: Array<Array<{ lat: number; lon: number }>> = [];
        for (let li = 1; li < keptJoints.length; li += 1) {
          const a = keptJoints[li - 1];
          const b = keptJoints[li];
          if (!a || !b) {
            break;
          }
          const seg = spanCache.get(spanKey(a, b));
          if (!seg || seg.length === 0) {
            break;
          }
          prefix.push(seg);
        }
        if (prefix.length > 0) {
          marchSegs = prefix;
          partial = true;
        }
      }
      if (!marchSegs || !movingUnitIdsRef.current.has(unitId)) {
        // 사용자 중지가 아니면(예외·예상 밖 중단 포함) 반드시 사유를 알린다.
        if (movingUnitIdsRef.current.has(unitId) || !stopRequestedRef.current.has(unitId)) {
          showActionDialog(
            budgetHit
              ? {
                  title: "길찾기가 시간 안에 끝나지 않았습니다",
                  message:
                    "길이 멉니다. 잠시 후 다시 눌러 주세요.",
                }
              : {
                  title: "부대를 이동할 수 없습니다",
                  message: blockedMessage(blocks),
                },
          );
        }
        return fail;
      }
      if (partial && !strictEnd) {
        showActionDialog({
          title: "갈 수 있는 곳까지만 이동합니다",
          message: "길이 끊겨 갈 수 있는 곳까지만 갑니다.",
        });
      }
    }
    // 2단계: 연결 + 전체 스무딩. 다리 고정 경유지가 강제하는 우회·왕복을 여기서 제거한다.
    const full: Array<{ lat: number; lon: number }> = [];
    for (const seg of marchSegs) {
      for (const point of seg as Array<{ lat: number; lon: number }>) {
        const last = full[full.length - 1];
        if (!last || last.lat !== point.lat || last.lon !== point.lon) {
          full.push(point);
        }
      }
    }
    // 서버 경로도 스무딩으로 막다른·우회를 제거한다.
    // lineOpen은 격자 true 구간만 단축하므로 미로드 구간은 원본 유지(안전)한다.
    const smoothed = voyage || sailing ? full : smoothPathLatLon(full, blocks);
    if (smoothed.length === 0 || !movingUnitIdsRef.current.has(unitId)) {
      if (movingUnitIdsRef.current.has(unitId) || !stopRequestedRef.current.has(unitId)) {
        showActionDialog({
          title: "부대를 이동할 수 없습니다",
          message: "길이 막혔습니다. 다른 곳을 골라 주세요.",
        });
      }
      return fail;
    }
    // 검증-복원-세분화: 저장·표시되는 모든 현(hypotenuse)을 격자로 보증한다.
    // 스무딩 점프·솎아내기로 생긴 미검증 현은 원본(full) 점으로 되돌리고,
    // 그래프 곡선 구간의 짧은 이탈은 walkable 중간점으로 쪼갠다.
    // 되돌릴 길도 쪼갤 길도 없으면 그 지점에서 잘라 부분 행군한다 (직선 현 저장 금지).
    // 격자 판정: 확정 비도로(false)는 탈락, 미로드(null)는 서버 경로일 때만 통과.
    // 서버 경로는 도로 그래프 검증済み이라 미로드 구간도 실제 길이다.
    // 클라이언트 자체 라우팅은 검증 전 격자를 로드하므로 null이 거의 없어 동작 변화 없음.
    const gridOk = (lat: number, lon: number): boolean => {
      const v = isWalkableGridSync(lat, lon);
      if (v === false) {
        return false;
      }
      if (v === true) {
        return true;
      }
      return usePreset;
    };
    const chordWalkable = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): boolean => {
      if (segmentBlocked(blocks, a, b)) return false;
      const ckx = 111320 * Math.cos((a.lat * Math.PI) / 180);
      const total = Math.hypot((b.lon - a.lon) * ckx, (b.lat - a.lat) * 110540);
      const steps = Math.max(1, Math.ceil(total / 5));
      for (let s = 0; s <= steps; s += 1) {
        const lat = a.lat + ((b.lat - a.lat) * s) / steps;
        const lon = a.lon + ((b.lon - a.lon) * s) / steps;
        if (!gridOk(lat, lon)) {
          return false;
        }
      }
      return true;
    };
    const subdivideChord = (
      a: { lat: number; lon: number },
      b: { lat: number; lon: number },
      depth: number,
    ): Array<{ lat: number; lon: number }> => {
      if (chordWalkable(a, b)) {
        return [b];
      }
      if (depth <= 0) {
        return [];
      }
      const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
      if (!gridOk(mid.lat, mid.lon)) {
        return [];
      }
      return [...subdivideChord(a, mid, depth - 1), ...subdivideChord(mid, b, depth - 1)];
    };
    let finalPath: Array<{ lat: number; lon: number }> = [];
    let truncated = false;
    if (usePreset && presetPath) {
      // 서버 검증 경로 + 스무딩 결과를 그대로 쓴다 (격자 재검증 스킵).
      // 스무딩된 현은 lineOpen(격자 true)을 통과한 것만이라 저장 안전하다.
      finalPath.push(...smoothed);
    } else {
      {
        let cursor = 0;
        const indexInFull: number[] = [];
        for (const p of smoothed) {
          const at = full.indexOf(p, cursor);
          indexInFull.push(at);
          if (at !== -1) {
            cursor = at + 1;
          }
        }
        for (let k = 0; k < smoothed.length && !truncated; k += 1) {
          const p = smoothed[k];
          if (!p) {
            continue;
          }
          if (k > 0) {
            const a = smoothed[k - 1];
            const ia = indexInFull[k - 1] ?? -1;
            const ib = indexInFull[k] ?? -1;
            if (a && ia !== -1 && ib !== -1 && ib > ia && !chordWalkable(a, p)) {
              // 원본 중간점을 되돌리고, 그래도 벗어나면 중간점으로 쪼갠다.
              // 한 구간이라도 복원 불가면 거기서 잘라 부분 행군한다.
              let prev: { lat: number; lon: number } = a;
              for (let m = ia + 1; m <= ib; m += 1) {
                const mid = m === ib ? p : full[m];
                if (!mid) {
                  continue;
                }
                const qs = subdivideChord(prev, mid, 3);
                if (qs.length === 0) {
                  truncated = true;
                  break;
                }
                for (const q of qs) {
                  finalPath.push(q);
                }
                prev = mid;
              }
              continue;
            }
            if (!a) {
              truncated = true;
              continue;
            }
            const directQs = subdivideChord(a, p, 3);
            if (directQs.length === 0) {
              truncated = true;
              continue;
            }
            for (const q of directQs) {
              finalPath.push(q);
            }
            continue;
          }
          finalPath.push(p);
        }
      }
      if (truncated) {
        partial = true;
      }
    }
    // 막힌 성이 목적지면 성 앞에서 멈춘다.
    const shownDest = gate ? undefined : displayDest;
    if (gate && voyage) {
      // 서버가 이미 성 앞에서 끊었다
      partial = true;
    } else if (gate) {
      finalPath = stopAtCastle([tripFrom, ...finalPath, ...(partial ? [] : [{ lat: destLat, lon: destLon }])], gate);
      partial = true;
      // 이미 성 앞이면 움직일 것이 없다.
      if (finalPath.length < 2) return fail;
    }
    // 부분 행군이면 실제 도착점(마지막 지점)을 목적지로 삼는다.
    const marchEnd = finalPath[finalPath.length - 1] ?? smoothed[smoothed.length - 1];
    const marchDestLat = partial && marchEnd ? marchEnd.lat : destLat;
    const marchDestLon = partial && marchEnd ? marchEnd.lon : destLon;
    // 3단계: 실제 길이로 소요시간 확정 (직선 추정치 대체).
    const totalLen = finalPath.reduce((sum, p, i) => {
      const prev = i === 0 ? { lat: fromLat, lon: fromLon } : finalPath[i - 1];
      if (!prev) {
        return sum;
      }
      return sum + straightOf(prev.lat, prev.lon, p.lat, p.lon);
    }, 0);
    console.debug("[walkable] final pts", finalPath.length, "truncated", truncated, "partial", partial, "usePreset", usePreset);
    {
      const kx = 111320 * Math.cos((fromLat * Math.PI) / 180);
      const longs: string[] = [];
      const waters: string[] = [];
      for (let i = 1; i < finalPath.length; i += 1) {
        const a = finalPath[i - 1] as { lat: number; lon: number };
        const b = finalPath[i] as { lat: number; lon: number };
        const m = Math.hypot((b.lon - a.lon) * kx, (b.lat - a.lat) * 110540);
        if (m > 150) {
          longs.push(`#${i}:${m.toFixed(0)}m(${a.lat.toFixed(4)},${a.lon.toFixed(4)}-${b.lat.toFixed(4)},${b.lon.toFixed(4)})`);
        }
      }
      // 표시 경로의 물 횡단 구간 (격자 false) — 위치 특정용.
      for (let i = 1; i < finalPath.length && waters.length < 10; i += 1) {
        const a = finalPath[i - 1] as { lat: number; lon: number };
        const b = finalPath[i] as { lat: number; lon: number };
        const total = Math.hypot((b.lon - a.lon) * kx, (b.lat - a.lat) * 110540);
        const steps = Math.max(1, Math.ceil(total / 25));
        for (let s = 0; s <= steps; s += 1) {
          const lat = a.lat + ((b.lat - a.lat) * s) / steps;
          const lon = a.lon + ((b.lon - a.lon) * s) / steps;
          if (isWalkableGridSync(lat, lon) === false) {
            waters.push(`#${i}:${lat.toFixed(4)},${lon.toFixed(4)}`);
            break;
          }
        }
      }
      if (longs.length > 0) {
        console.debug("[walkable] long chords", longs.slice(0, 20).join(" "));
      }
      if (waters.length > 0) {
        console.debug("[walkable] water chords", waters.join(" "));
      }
    }
    totalEst = unitTravelMs(totalLen, false, sailing) * (sailing ? voyageTimeFactor(await fetchSeaWeather(), finalPath) : 1);
    setMoveProgressMap((prev) => ({
      ...prev,
      [unitId]: {
        startedAt: tripStartedAt,
        durationMs: totalEst,
        destLat: marchDestLat,
        destLon: marchDestLon,
        ...(legLabel ? { legLabel } : null),
        ...(shownDest ? { finalLat: shownDest.lat, finalLon: shownDest.lon } : null),
      },
    }));
    setMoveNow(Date.now());
    // 확정 경로와 함께 주문서 1회 등록 (서버가 경로 길이로 소요시간 검증).
    // finalPath의 모든 현은 격자 검증済み — 인덱스 솎아내기(미검증 현 생성) 금지.
    // 상한 2000 초과 시 검증 기반 RDP 솎음: chordWalkable 통과 현만 건너뛴다.
    // 서버 경로는 이미 도로 추종이므로 기하 오차만 작게 잡아 솎음을 최소화한다.
    let orderPath = finalPath;
    if (finalPath.length > 5000) {
      const rdpEpsM = usePreset ? 5 : 15;
      const rdpKx = 111320 * Math.cos((fromLat * Math.PI) / 180);
      const perpM = (
        p: { lat: number; lon: number },
        a: { lat: number; lon: number },
        b: { lat: number; lon: number },
      ): number => {
        const ax = 0;
        const ay = 0;
        const bx = (b.lon - a.lon) * rdpKx;
        const by = (b.lat - a.lat) * 110540;
        const px = (p.lon - a.lon) * rdpKx;
        const py = (p.lat - a.lat) * 110540;
        const len2 = bx * bx + by * by;
        if (len2 === 0) {
          return Math.hypot(px - ax, py - ay);
        }
        const t = Math.max(0, Math.min(1, (px * bx + py * by) / len2));
        return Math.hypot(px - bx * t, py - by * t);
      };
      const keep = new Set<number>([0, finalPath.length - 1]);
      const stack: Array<[number, number]> = [[0, finalPath.length - 1]];
      while (stack.length > 0) {
        const [s, e] = stack.pop() as [number, number];
        const a = finalPath[s];
        const b = finalPath[e];
        if (!a || !b) {
          continue;
        }
        let dmax = 0;
        let imax = -1;
        for (let i = s + 1; i < e; i += 1) {
          const p = finalPath[i];
          if (!p) {
            continue;
          }
          const d = perpM(p, a, b);
          if (d > dmax) {
            dmax = d;
            imax = i;
          }
        }
        // 직선 구간 + 현 검증 통과 시에만 중간점을 버린다.
        // preset은 기하 기준으로만 솎는다 (서버 검증 경로라 격자 재검증 불필요).
      if (imax !== -1 && (dmax > rdpEpsM || (!usePreset && !chordWalkable(a, b)))) {
          keep.add(imax);
          stack.push([s, imax], [imax, e]);
        }
      }
      orderPath = finalPath.filter((_, i) => keep.has(i));
      // 그래도 초과면 검증 기반 솎음: chord 실패 현은 중간점을 유지한다.
      // 균등 솎음은 물·비도로를 가로지르는 미검증 현을 만들 수 있어 금지한다.
      if (orderPath.length > 5000) {
        const step = Math.ceil(orderPath.length / 5000);
        const thin: Array<{ lat: number; lon: number }> = [orderPath[0] as { lat: number; lon: number }];
        let i = 0;
        while (i < orderPath.length - 1) {
          let j = Math.min(orderPath.length - 1, i + step);
          // chord 실패 시 한 점씩 좁혀 물 횡단을 방지한다.
          while (j > i + 1) {
            const a = thin[thin.length - 1] as { lat: number; lon: number };
            const b = orderPath[j] as { lat: number; lon: number };
            if (chordWalkable(a, b)) {
              break;
            }
            j -= 1;
          }
          thin.push(orderPath[j] as { lat: number; lon: number });
          i = j;
        }
        if (thin.length >= 2) {
          orderPath = thin;
        }
      }
    }
    if (register) {
      try {
        // orderStartedAt은 등록 시점 기준이다. 길찾기 시작(tripStartedAt)을 쓰면
        // 장거리 라우팅 중에 lastMoveAt가 바뀌어 stale_order로 오인 거부된다.
        const registered = (await callApi<Record<string, unknown>>("/api/units/act", {
          unitId,
          toLat: fromLat,
          toLon: fromLon,
          destLat: marchDestLat,
          destLon: marchDestLon,
          ...(voyage ? { voyage } : { path: orderPath }),
          returnCastleKey: partial ? undefined : args.returnCastleKey,
          durationMs: totalEst,
          orderStartedAt: Date.now(),
          reorder: true,
          action: "move",
        })) as Record<string, unknown>;
        // 서버가 무효 동기화로 판단하면 ok:true + stale로 응답한다 (moveTarget 없음).
        // 이를 order_failed로 뭉뚱그리지 않고 사유 코드 그대로 전달한다.
        if (registered.stale === true) {
          throw new Error(typeof registered.code === "string" ? registered.code : "stale_order");
        }
        const target = registered.moveTarget as
          | { startedAt?: unknown; endsAt?: unknown; path?: Array<{ lat: number; lon: number }> | null; rides?: FerryRide[] }
          | null
          | undefined;
        if (
          !target ||
          typeof target.startedAt !== "number" ||
          typeof target.endsAt !== "number"
        ) {
          // 서버가 도착 확정했으면(moveTarget null) 이동 완료로 취급한다.
          // 유닛이 이미 목적지 300m 안에 있을 때 등록 요청이 arrived로 처리되는 경우다.
          const rlat = registered.lat;
          const rlon = registered.lon;
          if (typeof rlat === "number" && typeof rlon === "number") {
            const gapKx = 111320 * Math.cos((marchDestLat * Math.PI) / 180);
            const gapM = Math.hypot((rlon - marchDestLon) * gapKx, (rlat - marchDestLat) * 110540);
            if (gapM <= 300) {
              if (!partial && args.returnCastleKey) await stationUnit(unitId, args.returnCastleKey);
              await refreshUnits();
              clearRoute(unitId);
              return { ok: true, endLat: rlat, endLon: rlon, partial };
            }
          }
          throw new Error("order_failed");
        }
        // 서버 주문 시각을 기준으로 진행률·애니메이션을 맞춘다 (서버 권위와 일치).
        orderStartedAt = target.startedAt;
        orderEndsAt = target.endsAt;
        if (target.rides && target.path) {
          rides = target.rides;
          finalPath = target.path;
          flash(departLabel(rides));
          void fetchCity();
        }
      } catch (error) {
        await refreshUnits();
        showActionDialog({ title: "부대 이동을 시작할 수 없습니다", message: messageOf(error) });
        return fail;
      }
    }
    // 빨간 목적지 마커는 최종 목적지에 고정한다 (청크 끝이 아님).
    publishRouteLive(unitId, finalPath, shownDest ? { ...shownDest } : { lat: marchDestLat, lon: marchDestLon }, register);
    // 4단계: 다듬어진 전체 경로를 단일 애니메이션으로 행군한다.
    // (서버 권위 위치와 동일한 수식으로 렌더링만 한다 — 중간 동기화 POST 없음)
    const lastPos = await animateUnitAlongPath(
      unitId,
      fromLat,
      fromLon,
      finalPath,
      orderEndsAt - orderStartedAt,
      orderStartedAt,
      orderEndsAt - orderStartedAt,
      marchDestLat,
      marchDestLon,
      true,
      partial ? undefined : args.returnCastleKey,
      rides,
    );
    if (!movingUnitIdsRef.current.has(unitId)) {
      return fail;
    }
    clearRoute(unitId);
    // 실제 도착점을 반환한다 — 체인 모드는 다음 청크가 여기서 이어간다 (부분 행군 포함).
    return { ok: true, endLat: lastPos.lat, endLon: lastPos.lon, partial };
  };

  const moveUnitGradually = async (
    unitId: string,
    fromLat: number,
    fromLon: number,
    rawToLat: number,
    rawToLon: number,
    moveCenter?: { lat: number; lon: number },
    quiet = false,
    returnCastleKey?: string,
  ): Promise<void> => {
    if (moveTasks.current.has(unitId) || isReturning(unitId)) {
      return;
    }
    const routeStartedAt = Date.now();
    const finishMovement = addMovingUnit(unitId);
    stopRequestedRef.current.delete(unitId);
    setFindingPathUnitId(unitId);
    // 길 찾는 동안 경로는 숨기고, 목적지 마커는 클릭 시점 중앙에 고정한다.
    onMovePath(null);
    onMoveDestination(moveCenter ? { lat: moveCenter.lat, lon: moveCenter.lon } : null);
    // 스피너가 확실히 그려진 뒤에 무거운 재병합·탐색을 시작한다.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    if (!movingUnitIdsRef.current.has(unitId)) {
      setFindingPathUnitId((current) => (current === unitId ? null : current));
    setFindingProgress(null);
      finishMovement();
      return;
    }
    if (moveCenter) {
      // 이동 버튼 클릭 시점에만 목적지 주변 이동가능영역을 표시한다.
      onMoveTargetCenter(moveCenter);
    }
    try {
      if (unitsRef.current.find((unit) => unit.id === unitId)?.ship) {
        // 항구를 목적지로 고르면 그 앞바다의 배 대는 곳으로 간다
        const target = { lat: rawToLat, lon: rawToLon };
        const dest = HARBORS.find((harbor) => harbor.berth && meterDist(harbor, target) <= 150)?.berth ?? target;
        const from = { lat: fromLat, lon: fromLon };
        const path = meterDist(from, dest) < 1 ? null : (await requestRoute<{ path: Array<{ lat: number; lon: number }> }>(from, dest, "sea"))?.path;
        const end = path?.[path.length - 1];
        if (!path || !end) {
          if (returnCastleKey && meterDist(from, dest) < 1) await stationUnit(unitId, returnCastleKey);
          else if (!quiet) showActionDialog({ title: "군선을 이동할 수 없습니다", message: CODE_MESSAGE.no_sea! });
          return;
        }
        await runMoveChain({
          returnCastleKey, unitId, fromLat, fromLon, destLat: end.lat, destLon: end.lon, via: [], tripStartedAt: Date.now(),
          register: true, displayDest: end, presetPath: path,
        });
        return;
      }
      ensureWalkableData(rawToLat, rawToLon);
      ensureWalkableData(fromLat, fromLon);
      // 목적지 보정: 오지여도 가장 가까운 이동가능영역 위로 끌어당긴다.
      // 500m를 먼저 시도하고(일반 케이스), 실패 시 3km까지 확대한다.
      // 그래프 스냅 반경(최대 3km) 안에 들어오므로 그래프 단계에서 끝난다.
      const snapped =
        (await snapToNearestWalkableLocation(rawToLat, rawToLon, 500)) ??
        (await snapToNearestWalkableLocation(rawToLat, rawToLon, 3000));
      if (
        !quiet &&
        snapped &&
        (Math.abs(snapped.lat - rawToLat) > 1e-9 || Math.abs(snapped.lon - rawToLon) > 1e-9)
      ) {
        const km = snapped.distanceM >= 1000
          ? `${(snapped.distanceM / 1000).toFixed(1)}km`
          : `${Math.round(snapped.distanceM)}m`;
        flash(`가까운 길로 맞췄습니다 (${km})`);
      }
      const toLat = snapped?.lat ?? rawToLat;
      const toLon = snapped?.lon ?? rawToLon;
      const kx = 111320 * Math.cos((fromLat * Math.PI) / 180);
      const distM = Math.hypot((toLon - fromLon) * kx, (toLat - fromLat) * 110540);
      if (distM < 1) {
        if (returnCastleKey) await stationUnit(unitId, returnCastleKey);
        else await doUnitAct(unitId, "move", toLat, toLon);
        return;
      }
      const gate = castleAtDestination(props.castleBlocks, { lat: fromLat, lon: fromLon }, { lat: toLat, lon: toLon });
      if (gate && !quiet) flash(`${gate.name} 앞에서 멈춥니다`);
      // 3km 초과는 다구간 체인으로 구간별 풀이한다 (구간당 2.5km).
      const via: Array<{ lat: number; lon: number }> = [];
      if (distM > 3000) {
        const legCount = Math.min(200, Math.max(2, Math.ceil(distM / CHAIN_LEG_M)));
        for (let i = 1; i < legCount; i += 1) {
          via.push({
            lat: fromLat + ((toLat - fromLat) * i) / legCount,
            lon: fromLon + ((toLon - fromLon) * i) / legCount,
          });
        }
      }
      // 장거리(20km 초과)는 서버 통합 그래프를 먼저 시도한다.
      // 성공하면 클라이언트 라우팅을 스킵하고 바로 주문·출발한다.
      // 실패하면 기존 클라이언트 라우팅으로 폴백한다.
      let presetPath: Array<{ lat: number; lon: number }> | undefined;
      const unitFrom = { lat: fromLat, lon: fromLon };
      const unitTo = { lat: toLat, lon: toLon };
      const { sea, voyage } = await findSeaRoute(unitFrom, unitTo, spendable(activeUnitRoutes.current.get(unitId)));
      if (sea && !voyage) {
        if (!quiet) showActionDialog({ title: "부대를 이동할 수 없습니다", message: NO_FERRY_MESSAGE });
        return;
      }
      if (voyage) {
        presetPath = voyage.walks.flat();
      } else if (distM > 20000) {
        const routed = await requestRoute<{ path?: Array<{ lat: number; lon: number }> }>(unitFrom, unitTo);
        if (routed?.path && routed.path.length >= 2) presetPath = routed.path;
      }
      // 전 구간을 한 번에 풀어 단일 주문으로 출발한다 (이전 방식).
      // 부분 행군이면 실제 도착점에서 멈추고 안내한다.
      await runMoveChain({
        returnCastleKey,
        unitId,
        fromLat,
        fromLon,
        destLat: toLat,
        destLon: toLon,
        via,
        tripStartedAt: Date.now(),
        register: true,
        displayDest: { lat: toLat, lon: toLon },
        ...(presetPath ? { presetPath } : null),
        ...(voyage ? { voyage } : null),
        budgetMs: Math.max(3000, routeStartedAt + ROUTE_TOTAL_MS - Date.now()),
      });
    } catch (error) {
      // runMoveChain 내 예상 밖 예외는 finally로 조용히 사라지므로 여기서 반드시 알린다.
      if (!stopRequestedRef.current.has(unitId)) {
        showActionDialog({ title: "부대 이동 중 오류가 발생했습니다", message: messageOf(error) });
      }
    } finally {
      setFindingPathUnitId((current) => (current === unitId ? null : current));
    setFindingProgress(null);
      clearRoute(unitId);
      setMoveProgressMap((prev) => {
        const next = { ...prev };
        delete next[unitId];
        return next;
      });
      finishMovement();
    }
  };

  const animateUnitAlongPath = async (
    unitId: string,
    fromLat: number,
    fromLon: number,
    path: Array<{ lat: number; lon: number }>,
    durationMs: number,
    progressStartedAt: number,
    progressDurationMs: number,
    destLat: number,
    destLon: number,
    finalize: boolean,
    returnCastleKey?: string,
    rides?: FerryRide[],
  ): Promise<{ lat: number; lon: number }> => {
    // 서버 권위 위치와 동일한 수식으로 렌더링만 한다 (위치 전진 POST 없음).
    const orderLike = {
      returnCastleKey,
      fromLat,
      fromLon,
      lat: destLat,
      lon: destLon,
      startedAt: progressStartedAt,
      endsAt: progressStartedAt + progressDurationMs,
      via: null,
      path,
      ...(rides ? { rides } : {}),
    };
    activeUnitRoutes.current.set(unitId, orderLike);
    setMoveProgressMap((prev) => ({
      ...prev,
      [unitId]: {
        startedAt: progressStartedAt,
        durationMs: progressDurationMs,
        destLat,
        destLon,
        ...(rides ? { rides } : null),
        ...(prev[unitId]?.legLabel ? { legLabel: prev[unitId]?.legLabel } : null),
        ...(prev[unitId]?.finalLat !== undefined
          ? { finalLat: prev[unitId]?.finalLat, finalLon: prev[unitId]?.finalLon }
          : null),
      },
    }));
    setMoveNow(Date.now());
    void durationMs;
    let lastPos = { lat: fromLat, lon: fromLon };
    // 실시간 위치는 프레임마다 계산하되, 상태 커밋은 지도 마커 전달 스로틀(200ms)에
    // 맞춰 200ms 간격 + 도착/중지 시 1회만 한다 (매 프레임 setUnits 재렌더 방지).
    let lastCommitAt = 0;
    let committedPos: { lat: number; lon: number } | null = null;
    const commitPos = (pos: { lat: number; lon: number }): void => {
      lastCommitAt = Date.now();
      committedPos = pos;
      setUnits((prev) =>
        prev.map((u) => (u.id === unitId ? { ...u, lat: pos.lat, lon: pos.lon } : u)),
      );
    };
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        // 이동 중지되면 애니메이션을 즉시 중단한다.
        if (!movingUnitIdsRef.current.has(unitId)) {
          // 마지막 계산 위치가 아직 커밋되지 않았다면 반영한다.
          // 단, 그 사이 다른 경로(서버 동기화 등)로 위치가 바뀌었으면 덮어쓰지 않는다.
          const pending = lastPos;
          const prevCommitted = committedPos;
          // (첫 프레임은 항상 커밋되므로 커밋 이력이 없으면 계산된 위치도 없다.)
          if (
            prevCommitted !== null &&
            (prevCommitted.lat !== pending.lat || prevCommitted.lon !== pending.lon)
          ) {
            setUnits((prev) =>
              prev.map((u) =>
                u.id === unitId && u.lat === prevCommitted.lat && u.lon === prevCommitted.lon
                  ? { ...u, lat: pending.lat, lon: pending.lon }
                  : u,
              ),
            );
          }
          resolve();
          return;
        }
        const now = Date.now();
        const pos = positionAtMoveTarget(orderLike, now);
        lastPos = { lat: pos.lat, lon: pos.lon };
        if (pos.arrived || now - lastCommitAt >= 200) {
          commitPos(lastPos);
        }
        if (!pos.arrived) {
          requestAnimationFrame(tick);
        } else {
          resolve();
        }
      };
      requestAnimationFrame(tick);
    });
    if (activeUnitRoutes.current.get(unitId) === orderLike) activeUnitRoutes.current.delete(unitId);
    const arrived = path[path.length - 1] ?? { lat: destLat, lon: destLon };
    if (finalize && movingUnitIdsRef.current.has(unitId)) {
      // 도착 확정은 runAction busy 게이트를 타지 않고 직접 기록한다 (동시 이동 허용).
      // 서버도 다음 조회 때 lazy 정산하므로 실패해도 어긋나지 않는다.
      try {
        if (returnCastleKey) {
          await stationUnit(unitId, returnCastleKey);
          return lastPos;
        }
        await callApi("/api/units/act", {
          unitId,
          toLat: arrived.lat,
          toLon: arrived.lon,
          destLat: arrived.lat,
          destLon: arrived.lon,
          action: "move",
        });
        await refreshUnits();
      } catch {
        // 실패 시 다음 폴링에서 서버 상태로 동기화된다.
      }
    }
    return lastPos;
  };

  const stopUnitMovement = async (unitId: string): Promise<boolean> => {
    if (!movingUnitIdsRef.current.has(unitId)) {
      return true;
    }
    if (isReturning(unitId) || isAboard(unitId)) {
      flash(isReturning(unitId) ? CODE_MESSAGE.defeat_return! : CODE_MESSAGE.aboard!);
      return false;
    }
    const unit = unitsRef.current.find((item) => item.id === unitId);
    if (!unit) {
      return false;
    }
    // 현재 위치에서 이동을 멈춘다 (목적지=현재 위치로 확정).
    try {
      await callApi("/api/units/act", {
        unitId,
        toLat: unit.lat,
        toLon: unit.lon,
        destLat: unit.lat,
        destLon: unit.lon,
        action: "move",
      });
      if (unusedFare(activeUnitRoutes.current.get(unitId)?.rides, Date.now()) > 0) void fetchCity();
    } catch (error) {
      showActionDialog({ title: "이동 중지를 실패했습니다", message: messageOf(error) });
      return false;
    }
    clearRoute(unitId);
    setMoveProgressMap((prev) => {
      const next = { ...prev };
      delete next[unitId];
      return next;
    });
    stopRequestedRef.current.add(unitId);
    movingUnitIdsRef.current.delete(unitId);
    await moveTasks.current.get(unitId);
    resumedMoveIdsRef.current.delete(unitId);
    await refreshUnits();
    return true;
  };

  const resumeUnitMovement = async (unit: UnitInfo): Promise<void> => {
    const target = unit.moveTarget;
    if (
      !target ||
      moveTasks.current.has(unit.id) ||
      resumedMoveIdsRef.current.has(unit.id)
    ) {
      return;
    }
    const finishMovement = addMovingUnit(unit.id);
    try {
      if (target.endsAt <= Date.now()) {
        await refreshUnits();
        return;
      }
      // 서버 권위: 주문서에 확정 경로가 있으므로 재탐색 없이 그대로 렌더링한다.
      // 리로드 후 A* 재실행(프리징 원인)이 여기서 사라진다.
      const fromLat = target.fromLat ?? unit.lat;
      const fromLon = target.fromLon ?? unit.lon;
      const storedPath = target.path && target.path.length > 0 ? target.path : [];
      // 경로 없는 구 주문서는 경유점 직선이라도 표시한다 (선택 시 빈 화면 방지).
      const displayLine =
        storedPath.length > 0
          ? storedPath
          : [...(target.via ?? []), { lat: target.lat, lon: target.lon }];
      const durationMs = Math.max(1, target.endsAt - target.startedAt);
      setMoveProgressMap((prev) => ({
        ...prev,
        [unit.id]: { startedAt: target.startedAt, durationMs, destLat: target.lat, destLon: target.lon },
      }));
      setMoveNow(Date.now());
      publishRouteLive(
        unit.id,
        [{ lat: fromLat, lon: fromLon }, ...displayLine],
        { lat: target.lat, lon: target.lon },
        true,
      );
      await animateUnitAlongPath(
        unit.id,
        fromLat,
        fromLon,
        storedPath,
        durationMs,
        target.startedAt,
        durationMs,
        target.lat,
        target.lon,
        true,
        target.returnCastleKey,
        target.rides,
      );
      resumedMoveIdsRef.current.delete(unit.id);
    } finally {
      setFindingPathUnitId((current) => (current === unit.id ? null : current));
      setFindingProgress(null);
      clearRoute(unit.id);
      setMoveProgressMap((prev) => {
        const next = { ...prev };
        delete next[unit.id];
        return next;
      });
      finishMovement();
    }
  };

  useEffect(() => {
    resumeUnitMovementRef.current = resumeUnitMovement;
  });

  // useCallback이 아닌 일반 함수로 둔다 (openLordMovement와 동일하게 최신 컨텍스트를 참조하기 위해).
  const openUnitMovement = (unitId: string, parent?: MapDialog): void => {
    if (unitId === LORD_UNIT_ID) {
      openLordMovement(parent);
      return;
    }
    const unit = units.find((item) => item.id === unitId);
    if (!unit || unit.state !== "field") {
      showActionDialog({
        title: "부대를 이동할 수 없습니다",
        message: unit?.state === "garrisoned" ? "먼저 출성시켜 주세요." : "지금은 움직일 수 없습니다.",
      });
      return;
    }
    showMovementPanel(unitId, parent);
  };

  useEffect(() => {
    if (!unitMarkerSelection) {
      return;
    }
    openUnitMovement(unitMarkerSelection.id);
    onUnitMarkerSelectionHandled();
  }, [unitMarkerSelection, onUnitMarkerSelectionHandled, openUnitMovement]);

  // 이동 중인 부대를 선택하면 그 부대의 경로·목적지를 표시한다.
  useEffect(() => {
    if (selectedUnit && movingUnitIds.includes(selectedUnit)) {
      publishRoute(selectedUnit);
    }
  }, [selectedUnit, movingUnitIds, publishRoute]);

  const stationUnit = async (unitId: string, key: string, mode: "in" | "out" | "board" | "land" | "launch" = "in", shipId?: string): Promise<string | null> => {
    const isLord = unitId === LORD_UNIT_ID;
    let launched: string | null = null;
    try {
      const result = await callApi<{ lat: number; lon: number; lordGarrisonCastle: string | null; shipId?: string; reinforcement?: boolean }>("/api/units/garrison", {
        castleKey: key, unitId: isLord ? "lord" : unitId, mode, shipId,
        ...(isLord && mode === "in" ? props.getPlayerLocation() : {}),
      });
      if (isLord) {
        props.onLordSetBase?.({ lat: result.lat, lon: result.lon });
        onLordGarrisonChange(result.lordGarrisonCastle);
      }
      launched = result.shipId ?? null;
      flash(result.reinforcement ? mode === "in" ? "동맹국 성에 원군으로 들어갔습니다." : "원군을 성 밖으로 불러냈습니다." : mode === "launch" ? "빈 군선이 앞바다로 나왔습니다." : isWarshipId(unitId) ? "군선이 항구에 정박했습니다." : mode === "in" ? `${key && townOf(key) ? TOWN_LABEL[townOf(key)!] : "성"}에 도착해 주둔합니다.` : mode === "board" ? "군선에 탔습니다." : mode === "land" ? `${key ? "항구" : "바닷가 도로"}에 내렸습니다.` : "성 밖으로 출성했습니다.");
    } catch (error) {
      flash(messageOf(error));
    } finally {
      await refreshUnits();
    }
    return launched;
  };

  /** 원군으로 보낼 수 있는 부대: 성 밖에 멈춰 있고 배를 타지 않은 부대 */
  // 내 성으로 오고 있는 남의 부대. shortcut: 화면 둘레 200부대 안에서만 알고 걸어오는 영주는 모른다, 서버 알림이 생기면 바꾼다.
  const incoming = props.territories.flatMap((own) => {
    const at = props.castlePoints.find((c) => c.eventKey === own.castleKey);
    return !at ? [] : otherUnitMarks.flatMap(({ id, name, ownerId, ownerName, moveTarget: to }) =>
      to && to.endsAt > Date.now() && props.playerSides[ownerId ?? ""] !== "friend" && meterDist(to, at) <= 150
        ? [{ id, castleKey: own.castleKey, who: `${ownerName || "상대"}의 ${name}`, endsAt: to.endsAt }] : []);
  }).sort((a, b) => a.endsAt - b.endsAt);
  const buildingHome = props.lordMoveTarget?.buildHome && props.lordMoveTarget.endsAt > Date.now() ? props.lordMoveTarget : null;
  const inviteOwner = async (key: string): Promise<void> => {
    const res = await fetch("/api/nations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "invite", castleKey: key }) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
    flash(data?.ok ? "초대를 보냈습니다. 상대가 받아들이면 우리 나라 사람이 됩니다." : data?.message ?? "초대하지 못했습니다. 다시 시도하세요.");
  };
  const lendable = units.filter((unit) => unit.state === "field" && !isWarshipId(unit.id) && !unit.ship && !movingUnitIds.includes(unit.id) && !returningIn(units, unit.id));
  const sendReinforcement = (unit: UnitInfo): void => {
    if (!detail) return;
    if (meterDist(unit, detail) <= 100) {
      void runAction(async () => { await stationUnit(unit.id, detail.castleKey); return null; });
      return;
    }
    closeDialog("castle");
    setSelectedUnit(unit.id);
    startChase(unit.id, null);
    void moveUnitGradually(unit.id, unit.lat, unit.lon, detail.lat, detail.lon, { lat: detail.lat, lon: detail.lon }, false, detail.castleKey);
  };

  /** 군선에 타고 내릴 수 있는 항구 */
  const nearHarbor = (unit: UnitInfo): HarborSite | undefined =>
    HARBORS.find((harbor) => harbor.berth && meterDist(unit, unit.ship ? harbor.berth : harbor) <= BOARD_REACH_M);

  const crewAt = (key: string): CityCrewUnit[] =>
    units.filter((unit) => !isWarshipId(unit.id) && ((unit.state === "field" && !movingUnitIds.includes(unit.id)) || unit.state === "garrisoned" || unit.ship)).map((unit) => ({
      id: unit.id, name: unit.name, ship: unit.ship ?? null,
      ready: unit.state === "garrisoned" ? unit.castleKey === key : !movingUnitIds.includes(unit.id) && nearHarbor(unit)?.key === key,
    }));

  /** 이 부대가 지금 탈 수 있는 군선: 가까이(또는 옆 항구의 선착장에) 세워 둔 빈 군선, 없으면 옆에 있는 내 항구에 정박한 군선 */
  const shipFor = (unit: UnitInfo): { key: string; id?: string } | null => {
    if (unit.state !== "field" || unit.ship || movingUnitIds.includes(unit.id)) return null;
    const port = nearHarbor(unit);
    const waiting = units.filter((ship) => isWarshipId(ship.id) && !movingUnitIds.includes(ship.id) &&
      (meterDist(ship, unit) <= BOARD_REACH_M || (!!port?.berth && meterDist(ship, port.berth) <= BOARD_REACH_M)))
      .sort((a, b) => meterDist(a, unit) - meterDist(b, unit))[0];
    if (waiting) return { key: waiting.ship ?? "", id: waiting.id };
    return port && (fleets.find((fleet) => fleet.castleKey === port.key)?.docked.war ?? 0) > 0 ? { key: port.key } : null;
  };
  /** 태우고 나서 바로 목적지를 고르게 한다 */
  const boardShip = (unitId: string, ship: { key: string; id?: string }): void => void runAction(async () => {
    await stationUnit(unitId, ship.key, "board", ship.id);
    if (unitsRef.current.find((unit) => unit.id === unitId)?.ship) showMovementPanel(unitId);
    return null;
  });

  /** 성으로 귀환. 지금은 명령할 수 없어 나중에 다시 해야 하면 false. defeated(영주만)면 길이 없어도 곧장 돌아온다. */
  const returnToCastle = async (unitId: string, defeated = false): Promise<boolean> => {
    if (!cityHome || busy) return false;
    const isLord = unitId === LORD_UNIT_ID;
    // 군선은 떠나온 항구로 돌아간다
    const port = HARBOR_BY_KEY.get(unitsRef.current.find((unit) => unit.id === unitId)?.ship ?? "");
    const base = port?.berth ? { ...port.berth, castleKey: port.key } : cityHome;
    if (!isLord && unitsRef.current.find((unit) => unit.id === unitId)?.state !== "field") return true;
    const activeRoute = isLord ? props.lordMoveTarget : activeUnitRoutes.current.get(unitId);
    if (!isLord && moveTasks.current.has(unitId) && !activeRoute) {
      flash("길을 찾는 중입니다.");
      return false;
    }
    endChase(unitId);
    attackIntentRef.current.delete(unitId);
    const pos = commanderPos(unitId);
    if (!pos) {
      flash("현재 위치를 확인할 수 없습니다.");
      return false;
    }
    if (activeRoute?.returnCastleKey === base.castleKey && activeRoute.endsAt > Date.now()) {
      if (!defeated) flash(`이미 ${port ? "항구" : "영주성"}로 이동 중입니다.`);
      // 스스로 돌아가던 길에 졌으면 같은 행군을 지금 위치부터 패배 귀환 속도로 이어 가고, 다른 명령을 막는다
      else if (isLord && props.lordMoveTarget) {
        const { startedAt, endsAt, defeated: already } = props.lordMoveTarget;
        const now = Date.now();
        const rate = already ? 1 : DEFEAT_RETURN_SPEED_MULTIPLIER;
        orderLord({ ...props.lordMoveTarget, defeated: true, startedAt: now - (now - startedAt) / rate, endsAt: now + (endsAt - now) / rate });
      }
      return true;
    }
    if (!activeRoute && meterDist(pos, base) < 1) {
      await stationUnit(unitId, base.castleKey);
      return true;
    }
    if (unitList) showMovementPanel(unitId, unitList);
    if (isLord) {
      if (activeRoute) stopLordMovement();
      const result = await moveLordToCenter({ dest: cityHome, returnCastleKey: cityHome.castleKey, quiet: defeated, defeated });
      if (defeated && result === "fail") {
        // 길이 없거나 포위됐으면 직선으로 돌아온다 (서버가 보내는 귀환과 같은 규칙)
        const startedAt = Date.now();
        const order: UnitMoveTarget = {
          returnCastleKey: cityHome.castleKey, defeated: true, fromLat: pos.lat, fromLon: pos.lon, lat: cityHome.lat, lon: cityHome.lon,
          startedAt, endsAt: startedAt + unitTravelMs(meterDist(pos, cityHome), true), via: null, path: null,
        };
        orderLord(order);
        publishRouteLive(LORD_UNIT_ID, movePolyline(order), cityHome, true);
      }
      return result !== "skip" || !!props.lordGarrisonCastle;
    }
    if (movingUnitIdsRef.current.has(unitId)) {
      setBusy(true);
      try {
        if (!(await stopUnitMovement(unitId))) return false;
      } finally {
        setBusy(false);
      }
    }
    const from = commanderPos(unitId);
    if (!from) return false;
    await moveUnitGradually(unitId, from.lat, from.lon, base.lat, base.lon, base, false, base.castleKey);
    return true;
  };

  /** 전투에서 진 지휘관을 성으로 보낸다. 부하는 서버가, 영주는 지도가 행군을 건다. 나중에 다시 해야 하면 false. (id는 서버 이름) */
  const sendDefeatedHome = async (id: string): Promise<boolean> => {
    if (returningRef.current.has(id)) return true;
    returningRef.current.add(id);
    const cid = id === "lord" ? LORD_UNIT_ID : id;
    endChase(cid);
    attackIntentRef.current.delete(cid);
    try {
      let lordMs: number | undefined;
      if (id === "lord" && cityHome) {
        lordOrderRef.current = null;
        if (!(await returnToCastle(LORD_UNIT_ID, true))) return false;
        // 도착할 때까지 서버도 영주의 다른 명령을 막는다
        const order = lordOrderRef.current as UnitMoveTarget | null;
        lordMs = order ? Math.max(0, order.endsAt - Date.now()) : 0;
      }
      await callApi("/api/units/returns", { ids: [id], lordMs });
      await refreshUnits();
      return true;
    } catch {
      return false;
    } finally {
      returningRef.current.delete(id);
    }
  };
  const sendDefeatedHomeRef = useRef(sendDefeatedHome);
  useEffect(() => {
    sendDefeatedHomeRef.current = sendDefeatedHome;
  });
  // 지도에 돌아왔을 때 아직 행군을 걸지 않은 패배 부대가 있으면 바로 성으로 보낸다
  const lordMarching = !!props.lordMoveTarget?.returnCastleKey;
  useEffect(() => {
    if (!cityLoaded || busy) return;
    const ids = new Set(pendingReturns);
    // 다른 기기에서 열었거나 저장된 주문이 사라졌으면 영주의 귀환을 다시 잇는다 (막 도착한 때는 빼고)
    if (!props.lordGarrisonCastle && !lordMarching && lordReturnUntil > Date.now() + 5000) ids.add("lord");
    const waiting = [...ids].filter((id) => !returningRef.current.has(id));
    if (!waiting.length) return;
    if (cityHome) flash("전투에서 진 부대가 성으로 귀환합니다.");
    for (const id of waiting) {
      void sendDefeatedHomeRef.current(id).then((done) => {
        // 실패하면 잠시 뒤 다시 시도한다
        if (!done) window.setTimeout(() => setPendingReturns((cur) => [...cur]), 15_000);
      });
    }
  }, [pendingReturns, lordReturnUntil, lordMarching, props.lordGarrisonCastle, cityLoaded, cityHome, busy, flash]);

  /** 져서 돌아가는 지휘관에게 정지·이동 대신 보여 주는 표시 */
  const returningBadge = (
    <span className="gx-pill shrink-0 pl-2" title={CODE_MESSAGE.defeat_return}><House aria-hidden="true" size={20} />귀환 중</span>
  );
  const returnButton = (unitId: string, iconOnly = false): React.ReactNode => cityHome && (
    <button
      type="button"
      disabled={busy || findingPathUnitId === unitId}
      onClick={() => void returnToCastle(unitId)}
      aria-label="성으로 귀환"
      title="성으로 귀환"
      className={iconOnly ? "gx-round" : `${buttonGhost} shrink-0`}
    >
      <House aria-hidden="true" size={iconOnly ? 26 : 22} />{iconOnly ? null : "귀환"}
    </button>
  );
  /** 동맹국 성에 원군으로 가 있는 부대 */
  const isLent = (unit: UnitInfo): boolean =>
    unit.state === "garrisoned" && !!unit.castleKey && !ownedKeys.includes(unit.castleKey) && cityHome?.castleKey !== unit.castleKey;
  const sortieButton = (id: string, key: string): React.ReactNode => (
    <button type="button" disabled={busy} onClick={() => void stationUnit(id, key, "out")} className={`${buttonPrimary} shrink-0`}><DoorOpen aria-hidden="true" size={22} />출성</button>
  );
  const selectedGarrison = selectedUnit === LORD_UNIT_ID ? props.lordGarrisonCastle : units.find((unit) => unit.id === selectedUnit && unit.state === "garrisoned")?.castleKey;
  useEffect(() => {
    if (sheet === "move" && selectedGarrison) openSheet("units");
  }, [sheet, selectedGarrison, openSheet]);
  const showUnitList = true;
  const trainingRemainingMs =
    trainingUnit?.trainingCompleteAt !== undefined && trainingUnit.trainingCompleteAt !== null && trainingNow !== null
      ? Math.max(0, trainingUnit.trainingCompleteAt - trainingNow)
      : null;
  const trainingProgress =
    trainingRemainingMs === null
      ? 0
      : Math.min(100, Math.max(0, (1 - trainingRemainingMs / trainingMs) * 100));
  const trainingSecondsRemaining =
    trainingRemainingMs === null ? null : Math.ceil(trainingRemainingMs / 1000);
  const trainingCountdownLabel =
    trainingSecondsRemaining === null
      ? "남은 시간 확인 중"
      : trainingSecondsRemaining === 0
        ? "완료 처리 중"
        : `${fmtRemain(trainingSecondsRemaining * 1000)} 남음`;

  // 선택된 부대의 이동 진행률 (동시 이동 가능하므로 부대별 map에서 조회).
  const selectedMoveProgress =
    selectedUnit !== null ? moveProgressMap[selectedUnit] : undefined;
  // 유효 분모: 저장된 추정치와 (경과 + 현 위치→목적지 직선 잔여) 중 큰 값.
  // 직선 잔여가 0이 되기 전에는 100%가 될 수 없어, 도착 전 100% 고착이 생기지 않는다.
  const effectiveMoveDurationMs = (
    unitId: string,
    progress: { startedAt: number; durationMs: number; destLat: number; destLon: number; rides?: FerryRide[] },
    nowMs: number,
  ): number => {
    if (progress.rides) return progress.durationMs;
    const elapsed = Math.max(0, nowMs - progress.startedAt);
    const unit = unitsRef.current.find((item) => item.id === unitId);
    if (!unit) {
      return progress.durationMs;
    }
    const kx = 111320 * Math.cos((unit.lat * Math.PI) / 180);
    const straightRemainMs = unitTravelMs(
      Math.hypot((progress.destLon - unit.lon) * kx, (progress.destLat - unit.lat) * 110540),
      unit.moveTarget?.defeated === true,
      !!unit.ship,
    ) / (unit.ship ? FASTEST_SAIL : 1);
    return Math.max(progress.durationMs, elapsed + straightRemainMs);
  };
  const moveElapsedMs =
    selectedMoveProgress && moveNow !== null
      ? Math.max(0, moveNow - selectedMoveProgress.startedAt)
      : null;
  const selectedEffDurationMs =
    selectedMoveProgress && moveNow !== null && selectedUnit !== null
      ? effectiveMoveDurationMs(selectedUnit, selectedMoveProgress, moveNow)
      : null;
  const moveRemainingMs =
    moveElapsedMs === null || selectedEffDurationMs === null
      ? null
      : Math.max(0, selectedEffDurationMs - moveElapsedMs);
  const moveProgressPct =
    moveRemainingMs === null || selectedEffDurationMs === null || selectedEffDurationMs <= 0
      ? 0
      : Math.min(100, Math.max(0, ((selectedEffDurationMs - moveRemainingMs) / selectedEffDurationMs) * 100));
  // 영주 이동 종료(도착/중지) 시 경로 표시를 지운다.
  useEffect(() => {
    if (!props.lordMoveTarget) {
      clearRoute(LORD_UNIT_ID);
    }
  }, [props.lordMoveTarget, clearRoute]);
  const lordTarget = props.lordMoveTarget ?? null;
  const [, setLordTick] = useState(0);
  useEffect(() => {
    if (!lordTarget || Date.now() >= lordTarget.endsAt) {
      return;
    }
    const id = window.setInterval(() => {
      setLordTick((t) => t + 1);
      setMoveNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [lordTarget]);
  const lordActive = lordTarget !== null && Date.now() < lordTarget.endsAt;
  // 영주를 선택하면 이동 주문(새로고침 후 복원된 것 포함)에서 경로·목적지를 다시 그린다.
  // (경로 표시는 이동 지시 때만 하던 것이라, 새로고침하면 영주를 선택해도 보이지 않았다)
  const lordRouteKey = lordTarget ? `${lordTarget.startedAt}:${lordTarget.endsAt}:${lordTarget.lat}:${lordTarget.lon}` : null;
  useEffect(() => {
    if (sheet !== "move" || selectedUnit !== LORD_UNIT_ID || !lordTarget || Date.now() >= lordTarget.endsAt) {
      return;
    }
    const line = movePolyline(lordTarget);
    if (line.length >= 2) {
      publishRouteLive(LORD_UNIT_ID, line, { lat: lordTarget.lat, lon: lordTarget.lon }, true);
    }
    // lordTarget 객체는 같은 주문이어도 새로 올 수 있어 내용 키로만 반응한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, selectedUnit, lordRouteKey, publishRouteLive]);
  const lordProgressPct = (() => {
    if (!lordTarget) {
      return 0;
    }
    const total = Math.max(1, lordTarget.endsAt - lordTarget.startedAt);
    const elapsed = Math.max(0, Math.min(total, Date.now() - lordTarget.startedAt));
    return Math.min(100, (elapsed / total) * 100);
  })();
  const lordCountdownLabel = (() => {
    if (!lordTarget) {
      return "";
    }
    return `${fmtRemain(lordTarget.endsAt - Date.now())} 남음`;
  })();
  // 이동 목표 지정 중 지도 중앙까지의 거리를 마커 아래에 표시한다.
  const [targetCenter, setTargetCenter] = useState<{ lat: number; lon: number } | null>(null);
  // 조준점 위의 추적 대상 (있으면 목적지가 그 대상을 따라간다).
  const [aimLock, setAimLock] = useState<TrackTarget | null>(null);
  const { findTrackTargetAtCenter } = props;
  const aimForRef = useRef(aimFor);
  useEffect(() => {
    aimForRef.current = aimFor;
  });
  useEffect(() => {
    if (sheet !== "move" || selectedUnit === null) {
      setTargetCenter(null);
      setAimLock(null);
      return;
    }
    const update = (): void => {
      const center = getMapCenter();
      if (!center) {
        return;
      }
      const lock = aimForRef.current(selectedUnit, findTrackTargetAtCenter?.() ?? null);
      setAimLock((prev) => {
        if (!lock) {
          return null;
        }
        if (prev && prev.id === lock.id && Math.abs(prev.lat - lock.lat) < 1e-5 && Math.abs(prev.lon - lock.lon) < 1e-5) {
          return prev;
        }
        return lock;
      });
      setTargetCenter((prev) => {
        if (prev) {
          const kx = 111320 * Math.cos((prev.lat * Math.PI) / 180);
          const moved = Math.hypot((center.lon - prev.lon) * kx, (center.lat - prev.lat) * 110540);
          if (moved < 1) {
            return prev;
          }
        }
        return center;
      });
    };
    update();
    const timerId = window.setInterval(update, 500);
    return () => window.clearInterval(timerId);
  }, [sheet, selectedUnit, getMapCenter, findTrackTargetAtCenter]);
  const formatTargetDistance = (meters: number): string => {
    if (meters < 100) {
      return `${meters.toFixed(1)}m`;
    }
    if (meters < 1000) {
      return `${Math.round(meters)}m`;
    }
    if (meters < 10000) {
      return `${(meters / 1000).toFixed(2)}km`;
    }
    return `${(meters / 1000).toFixed(1)}km`;
  };
  // 목적지 지정의 출발점: 영주는 플레이어 위치, 부대는 부대 위치.
  const aimOrigin = (() => {
    if (sheet !== "move" || !selectedUnit) {
      return null;
    }
    if (selectedUnit === LORD_UNIT_ID) {
      void targetCenter; // 지도 이동(0.5초 주기) 때마다 영주 위치도 다시 읽는다
      return props.getPlayerLocation();
    }
    const unit = units.find((item) => item.id === selectedUnit);
    return unit ? { lat: unit.lat, lon: unit.lon } : null;
  })();
  // 역삼각형 핀과 같은 조건 (이동 중·길 찾는 중에는 점선도 숨긴다)
  const aimPicking =
    sheet === "move" &&
    selectedUnit !== null &&
    !returningIn(units, selectedUnit) &&
    !movingUnitIds.includes(selectedUnit) &&
    findingPathUnitId !== selectedUnit &&
    !(selectedUnit === LORD_UNIT_ID && lordActive);
  const aimOriginLat = aimPicking ? (aimOrigin?.lat ?? null) : null;
  const aimOriginLon = aimPicking ? (aimOrigin?.lon ?? null) : null;
  // 떠나기 전에 도착 시각과 운임을 어림해 보여 준다. 군선은 바닷길이라 빼고, 지도가 멈춘 뒤에 한 번만 센다.
  const tripTo = aimPicking && !isWarshipId(selectedUnit) && !units.find((unit) => unit.id === selectedUnit)?.ship ? aimLock ?? targetCenter : null;
  const tripKey = tripTo && aimOriginLat !== null && aimOriginLon !== null
    ? [aimOriginLat, aimOriginLon, tripTo.lat, tripTo.lon].map((n) => n.toFixed(4)).join() : null;
  const [trip, setTrip] = useState<{ key: string; label: string } | null>(null);
  const tripGold = props.workerCity?.gold ?? 0;
  useEffect(() => {
    if (!tripKey) return;
    let alive = true;
    const [fromLat, fromLon, toLat, toLon] = tripKey.split(",").map(Number);
    const timer = window.setTimeout(() => {
      loadFerryNetwork().then((net) => {
        if (!alive) return;
        const now = Date.now();
        const found = estimateTrip(net, { lat: fromLat, lon: fromLon }, { lat: toLat, lon: toLon }, now, tripGold);
        setTrip({ key: tripKey, label: !found ? "그곳까지 가는 배가 없습니다"
          : `약 ${whenLabel(found.arriveAt, now)} 도착${found.fare ? ` · 운임 ${fmtNum(found.fare)}금` : ""}` });
      }).catch((error: unknown) => console.error("[ferries] 이동 시간을 어림하지 못했습니다", error));
    }, 400);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [tripKey, tripGold]);
  const { onMoveAimOrigin } = props;
  useEffect(() => {
    onMoveAimOrigin?.(aimOriginLat !== null && aimOriginLon !== null ? { lat: aimOriginLat, lon: aimOriginLon } : null);
  }, [aimOriginLat, aimOriginLon, onMoveAimOrigin]);
  useEffect(() => () => onMoveAimOrigin?.(null), [onMoveAimOrigin]);
  // 이동 중인 영주·부대가 이동 창에 가려지면 지도를 옮긴다. 목적지를 고르는 동안은 지도 중심이 목적지라 건드리지 않는다.
  const movePanelRef = useRef<HTMLDivElement>(null);
  const followMove = sheet === "move" && selectedUnit !== null && !aimPicking && findingPathUnitId !== selectedUnit;
  const [followView, setFollowView] = useState(false);
  const { getPlayerLocation, onMapDrag } = props;
  // 따라가는 중에 지도를 직접 끌면 다른 곳을 보려는 것이므로 끈다
  useEffect(() => (followMove && followView ? onMapDrag(() => setFollowView(false)) : undefined), [followMove, followView, onMapDrag]);
  useEffect(() => {
    if (!followMove || !movePanelRef.current) return;
    const pos = selectedUnit === LORD_UNIT_ID ? getPlayerLocation() : unitsRef.current.find((item) => item.id === selectedUnit);
    if (pos) revealAbovePanel(pos.lat, pos.lon, movePanelRef.current.getBoundingClientRect(), followView);
  }, [followMove, followView, selectedUnit, unitOffscreenTick, getPlayerLocation, revealAbovePanel]);
  const targetDistanceLabel = (() => {
    const aimAt = aimLock ?? targetCenter;
    if (!aimAt || !aimOrigin) {
      return null;
    }
    const kx = 111320 * Math.cos((aimOrigin.lat * Math.PI) / 180);
    const distM = Math.hypot(
      (aimAt.lon - aimOrigin.lon) * kx,
      (aimAt.lat - aimOrigin.lat) * 110540,
    );
    return aimLock ? `${aimLock.name} ${aimLock.ally ? "원군" : aimLock.castleKey ? "주둔" : "추적"} · 직선 ${formatTargetDistance(distM)}` : `직선 ${formatTargetDistance(distM)}`;
  })();
  const moveCountdownLabelFor = (unitId: string): string => {
    const progress = moveProgressMap[unitId];
    if (!progress || moveNow === null) {
      return "도착 시간 확인 중";
    }
    const effDuration = effectiveMoveDurationMs(unitId, progress, moveNow);
    const remaining = Math.max(0, effDuration - Math.max(0, moveNow - progress.startedAt));
    return remaining === 0 ? "도착 처리 중" : `${fmtRemain(remaining)} 남음`;
  };
  const moveProgressPctFor = (unitId: string): number => {
    const progress = moveProgressMap[unitId];
    if (!progress || moveNow === null) {
      return 0;
    }
    const effDuration = effectiveMoveDurationMs(unitId, progress, moveNow);
    if (effDuration <= 0) {
      return 0;
    }
    const elapsed = Math.max(0, moveNow - progress.startedAt);
    return Math.min(100, Math.max(0, (elapsed / effDuration) * 100));
  };
  const moveCountdownLabel = moveCountdownLabelFor(selectedUnit ?? "");
  const isSelectedUnitMoving = selectedUnit !== null && movingUnitIds.includes(selectedUnit);
  const isFindingPath = findingPathUnitId !== null && findingPathUnitId === selectedUnit;

  const subjects = detail?.members.filter((member) => !member.isOwner && member.userId !== detail.owner) ?? [];
  const castleSelector = (
    // 요새 정보가 오면 영주성 건물 설명보다 그 요새의 상태가 먼저 보이게 한다
    <label ref={detail?.castleKey === castleKey && castleKey !== cityHome?.castleKey ? scrollToTop : undefined}
      className={ownedKeys.length > 1 || !ownedKeys.length ? "my-2 flex items-center gap-2" : "sr-only"}>
      <Castle aria-hidden="true" size={28} className="shrink-0 text-[#8a5a1c]" />
      <select aria-label="보유 성 선택" value={castleKey ?? ""} disabled={busy || !ownedKeys.length}
        className={inputStyle} onChange={e => {
          if (dialog?.kind === "city") openDialog({ ...dialog, castleKey: e.target.value });
        }}>
        {ownedKeys.map(key => <option key={key} value={key}>{props.castleNames?.[key] || key}</option>)}
        {!ownedKeys.length && <option value="">보유한 성 없음</option>}
      </select>
    </label>
  );

  // 지도 또는 전투 화면이 현재 창을 그리는 동안에도 부대 이동과 폴링은 계속 처리한다.
  // 첫 채집 뒤에 이어서 알려 줄 일. 공사 중에는 다음 공사를 권하지 않는다.
  const growing = props.workerCity?.state;
  const growthStep = !cityHome || !growing?.gatheredBefore ? null
    : !growing.build && growing.buildings.keep < 2 ? "keep"
    : !growing.build && growing.buildings.barracks < 1 ? "barracks"
    : props.army?.unitsAlive === 0 && !hasUnitTraining ? "gyeongdang" : null;
  const noticeBox = notice ? (
    <div className="pointer-events-none fixed inset-x-4 top-36 z-[1300] grid place-items-center">
      <div role="status" className="gx-toast">{notice}</div>
    </div>
  ) : null;
  // 자원지·사냥감 창의 버튼은 안 되는 까닭을 이 안내로 알린다
  if (dialog?.kind === "marker") return noticeBox;
  if (props.choosingStart || dialog?.kind === "worker" || dialog?.kind === "settings" || dialog?.kind === "start" ||
      dialog?.kind === "outlawFormation" || dialog?.kind === "castleFormation" || dialog?.kind === "battle") {
    return null;
  }

  return (
    <>
      {!dialog && recap.length ? <p role="status" className="gx-panel-dark pointer-events-none fixed top-56 left-3 z-[1250] flex max-w-[min(17rem,70vw)] items-center gap-1.5 px-2 py-1 text-sm">
        <DashboardIcon kind="scroll" size={26} />
        <span className="line-clamp-2">{recap.at(-1)}</span>
        {recap.length > 1 ? <span className="shrink-0">외 {recap.length - 1}건</span> : null}
      </p> : null}
      {readySieges.length ? (
        <div className="fixed inset-x-4 top-36 z-[3850] mx-auto grid max-w-sm grid-cols-1 gap-2">
          {readySieges.map(({ nonce, name }) => (
            <div key={nonce} role="status" className="gx-panel flex items-center gap-2 p-2">
              <p className="min-w-0 flex-1 truncate text-base">{name} 앞 도착</p>
              <GameButton tone="red" shine onClick={() => {
                const march = siegeIntentRef.current.get(nonce);
                if (march?.ready) void launchSiege(march, march.ready);
              }}><Swords aria-hidden="true" size={22} />전투 시작</GameButton>
              <CloseButton label="공격 취소" className="ml-0" onClick={() => dropSiege(nonce)} />
            </div>
          ))}
        </div>
      ) : null}
      {!dialog && buildingHome ? (
        <aside className="gx-panel fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+7.6rem)] z-[1100] mr-[4.6rem] ml-0 flex max-w-sm items-center gap-2 p-2">
          <UnitImage kind="builder" size={52} className="gx-bob" />
          <p role="status" className="min-w-0 flex-1 text-base">성 지으러 가는 중<span className="block text-sm text-[#7a5a34]">{lordCountdownLabel} · 도착하면 바로 섭니다</span></p>
          <GameButton size="sm" onClick={() => {
            const at = props.getPlayerLocation();
            if (at) panToLocation(at.lat, at.lon);
          }}>영주 보기</GameButton>
        </aside>
      ) : null}
      {!dialog && !buildingHome && !props.placingCastle && cityLoaded && props.workerCity && (cityHome || props.firstLord !== null) && (enrolled || nextOrder === "gather" || (!cityHome && !props.firstLord)) &&
        (!cityHome || growthStep || (!props.workerCity.state.gatheredBefore && availableGatherWorkers(props.workerCity.state, serverNow()).length > 0)) && (
        <FirstOrders key={cityHome ? growthStep ?? "gather" : props.firstLord ? "sortie" : "castle"} scope={props.guideKey}
          onGrow={(step) => openCity(step)}
          stage={cityHome ? growthStep ?? "gather" : props.firstLord && (props.workerCity.state.assigned.lord?.infantry ?? 0) > 0 && !props.lordGarrisonCastle && (lordInjuredUntilRef.current ?? 0) <= Date.now() ? "sortie" : "castle"}
          stock={(kind) => kind === "gold" ? props.workerCity?.gold ?? 0 : props.workerCity?.state.res[kind] ?? 0}
          requested={nextOrder === "gather"} troops={props.workerCity.state.assigned.lord?.infantry ?? 0}
          origin={cityHome ? () => cityHome : props.getPlayerLocation}
          boars={neutralUnits.filter(u => outlawTierForId(u.id) === 1)}
          used={props.workerCity.state.nodeUsed} occupied={props.workerCity.state.gathers.map(g => g.nodeId)}
          onCastle={openHomePrompt}
          onHunt={id => {
            const pos = props.getTrackTargetPosition?.(`neutral-${id}`);
            if (pos) panToLocation(pos.lat, pos.lon);
            beginAttackApproach({ target: { type: "outlaw", wildId: id }, trackId: `neutral-${id}`, name: OUTLAW_TIER_LABEL[1], nonce: Date.now(), firstSortie: true });
          }}
          onGather={node => {
            setNextOrder("");
            panToLocation(node.lat, node.lon);
            openDialog({ kind: "marker", panel: { title: `${RESOURCE_LABEL[node.kind]} 자원지`, lat: node.lat, lon: node.lon,
resourceNodeId: node.id, lines: [], resource: { kind: node.kind, total: node.amount, left: node.mine?.available ?? Math.max(0, node.amount - (props.workerCity?.state.nodeUsed[node.id] ?? 0)) } } });
          }} />
      )}
      {!dialog && !props.placingCastle && (
        <div className="fixed bottom-32 left-3 z-[1101] grid gap-2">
          {incoming.length ? (
            <RoundButton label="적 접근" tone="red" className="gx-alert" onClick={() => openSheet("lands")}><Swords aria-hidden="true" size={30} /></RoundButton>
          ) : null}
          {props.council.snapshot?.invites.length ? (
            <RoundButton label="나라 초대" className="gx-alert" onClick={() => openCity("keep")}><DashboardIcon kind="king" size={34} /></RoundButton>
          ) : null}
          {props.joinRequestCastle ? (
            <RoundButton label="신하 신청" className="gx-alert" onClick={() => openCity("keep", props.joinRequestCastle!)}><DashboardIcon kind="vassal" size={34} /></RoundButton>
          ) : null}
          {props.council.snapshot?.proposals ? (
            <RoundButton label="외교 제안" className="gx-alert" onClick={() => openCity("keep")}><Handshake aria-hidden="true" size={34} /></RoundButton>
          ) : null}
        </div>
      )}
      {noticeBox}

      {actionDialog ? (
        <div className={modalStyle}>
          <section role="alertdialog" aria-modal="true" aria-labelledby="territory-action-dialog-title" aria-describedby="territory-action-dialog-message"
            className="gx-panel grid w-full max-w-sm justify-items-center gap-2 p-4 text-center">
            <UnitImage kind="scholar" size={104} className="-mt-16" />
            <h2 id="territory-action-dialog-title" className="text-xl text-[#5a3110]">{actionDialog.title}</h2>
            <p id="territory-action-dialog-message" className="text-base">{actionDialog.message}</p>
            <GameButton size="lg" autoFocus onClick={() => closeDialog("action")} className="mt-1 w-full">확인</GameButton>
          </section>
        </div>
      ) : null}

      {scoutResult ? (
        <div className={modalStyle}>
          <section role="alertdialog" aria-modal="true" aria-labelledby="territory-scout-dialog-title" className="gx-panel w-full max-w-sm p-4">
            <header className="gx-title">
              <Telescope aria-hidden="true" size={32} />
              <h2 id="territory-scout-dialog-title">{scoutResult.unitName} 정찰</h2>
              <CloseButton onClick={() => closeDialog("scout")} />
            </header>
            {scoutResult.castles.length === 0 ? (
              <p className="py-3 text-center text-base">500m 안에 성이 없습니다.</p>
            ) : (
              <ul className="gx-stagger flex max-h-64 flex-col gap-1.5 overflow-y-auto">
                {scoutResult.castles.map((c) => (
                  <li key={c.castleKey} className="gx-card flex items-center gap-2 px-3 py-2 text-base">
                    <Castle aria-hidden="true" size={24} className={c.mine ? "text-[#4d9d27]" : "text-[#c53a28]"} />
                    <span className="min-w-0 flex-1 truncate">{c.name}{c.mine ? " (내 성)" : ""}</span>
                    <span className="shrink-0 tabular-nums text-[#7a5a34]">{c.distance >= 0 ? `${c.distance}m` : c.castleKey}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}

      {sheet === "move" && selectedUnit ? (
        <>
          {!returningIn(units, selectedUnit) && !isSelectedUnitMoving && !isFindingPath && !(isLordSelected && lordActive) ? (
            <div className="pointer-events-none fixed left-1/2 top-1/2 z-[1300] -translate-x-1/2 -translate-y-1/2" aria-hidden="true">
              <div className="unit-target-center-pin" />
              {targetDistanceLabel ? (
                <div className={`gx-pill absolute bottom-full left-1/2 mb-2 -translate-x-1/2 px-3 ${aimLock ? "text-[#ffd166]" : ""}`}>
                  {targetDistanceLabel}
                </div>
              ) : null}
            </div>
          ) : null}
          <div ref={movePanelRef} className={sheetStyle} role="dialog" aria-modal="false" aria-labelledby="unit-movement-title">
            <header className="gx-title">
              <h2 id="unit-movement-title">{isLordSelected ? "영주 이동" : units.find((unit) => unit.id === selectedUnit)?.ship ? "군선 이동" : "부대 이동"}</h2>
              {!returningIn(units, selectedUnit) && !isSelectedUnitMoving && !isFindingPath && !(isLordSelected && lordActive) ? (
                <HelpTip>지도를 움직여 화면 가운데에 목적지를 맞추고 「이동」을 누르세요. 동물·상대 부대·영주에 맞추면 따라가고, 내 성·항구에 맞추면 가서 주둔하고, 동맹국 성에 맞추면 원군으로 들어갑니다.</HelpTip>
              ) : null}
              {(() => {
                void unitOffscreenTick;
                const pos = isLordSelected ? props.getPlayerLocation() : units.find((item) => item.id === selectedUnit);
                if (!pos || isLocationVisible(pos.lat, pos.lon)) return null;
                return (
                  <button type="button" aria-label={isLordSelected ? "내 위치로" : "부대 위치로"} onClick={() => panToLocation(pos.lat, pos.lon)} className="gx-round size-11">
                    <LocateFixed aria-hidden="true" size={26} />
                  </button>
                );
              })()}
              <CloseButton onClick={() => closeDialog("sheet")} />
            </header>
            {isWarshipId(selectedUnit) ? <p className="gx-card mb-2 p-2.5 text-base text-[#7a5a34]">부대가 타지 않은 군선입니다. 움직일 수 있지만 싸우지 못하고, 다른 영주의 군선이 다가오면 빼앗기거나 가라앉습니다. 항구에 대 놓으면 안전합니다.</p> : <CommanderInfoCard
              key={selectedUnit}
              commanderId={isLordSelected ? "lord" : selectedUnit}
              lordCharacter={props.selectedCharacter}
              lordClass={props.council.title}
              moving={isLordSelected ? lordActive : isSelectedUnitMoving}
              refreshKey={(props.neutralRefreshNonce ?? 0) + commandersNonce * 100000}
            />}
            {chaseNames[selectedUnit] ? (
              <p className="mb-2 flex items-center gap-1.5 text-base text-[#a1520a]">
                <Crosshair aria-hidden="true" size={22} className="shrink-0" /><span className="truncate">{chaseNames[selectedUnit]} 추적 중</span>
                {!isSelectedUnitMoving && !(isLordSelected && lordActive) ? (
                  <GameButton size="sm" tone="paper" className="ml-auto" onClick={() => endChase(selectedUnit)}>해제</GameButton>
                ) : null}
              </p>
            ) : null}
            <button type="button" role="switch" aria-checked={followView} onClick={() => setFollowView((on) => !on)}
              className="mb-2 flex min-h-11 w-full items-center gap-2 text-left text-base">
              <LocateFixed aria-hidden="true" size={24} className="shrink-0 text-[#8a5a1c]" />
              <span className="flex-1">시점 따라가기</span>
              <SwitchMark on={followView} />
            </button>
            {isLordSelected && lordActive && lordTarget ? (
              <MoveSchedule endsAt={lordTarget.endsAt} rides={lordTarget.rides} now={moveNow ?? lordTarget.startedAt} />
            ) : !isLordSelected && isSelectedUnitMoving && !isFindingPath && selectedMoveProgress && moveNow !== null ? (
              <MoveSchedule endsAt={moveNow + (moveRemainingMs ?? 0)} rides={selectedMoveProgress.rides} now={moveNow} />
            ) : null}
            {isLordSelected && lordActive ? (
              <div aria-live="polite" className="flex items-center gap-2">
                <GameBar value={lordProgressPct} label="영주 이동 진행도" busy className="h-7 flex-1">{lordCountdownLabel}</GameBar>
                {returningIn(units, LORD_UNIT_ID) ? returningBadge : <GameButton tone="red" onClick={() => stopLordMovement()}><Octagon aria-hidden="true" size={20} />정지</GameButton>}
              </div>
            ) : isFindingPath ? (
              <div aria-live="polite" className="flex items-center justify-center gap-2 py-2 text-lg">
                <Footprints aria-hidden="true" size={30} className="gx-bob text-[#8a5a1c]" />
                <p>길 찾는 중{findingProgress ? ` ${findingProgress.done}/${findingProgress.total}` : ""}…</p>
              </div>
            ) : isSelectedUnitMoving ? (
              <div aria-live="polite" className="flex items-center gap-2">
                <GameBar value={moveProgressPct} label="부대 이동 진행도" busy className="h-7 flex-1">
                  {selectedMoveProgress?.legLabel ? `${selectedMoveProgress.legLabel} · ` : ""}{moveCountdownLabel}
                </GameBar>
                {returningIn(units, selectedUnit) ? returningBadge : <GameButton tone="red" onClick={() => { endChase(selectedUnit); void stopUnitMovement(selectedUnit); }}><Octagon aria-hidden="true" size={20} />정지</GameButton>}
              </div>
            ) : returningIn(units, selectedUnit) ? (
              <p aria-live="polite" className="flex items-center justify-center gap-2 py-2 text-lg"><House aria-hidden="true" size={28} className="text-[#8a5a1c]" />성으로 귀환 중</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {trip && trip.key === tripKey ? <p role="status" className="w-full text-center text-base text-[#7a5a34]">{trip.label}</p> : null}
                <GameButton size="lg" shine disabled={busy} onClick={moveSelectedToCenter} className="flex-1">
                  {aimLock?.castleKey ? <><Castle aria-hidden="true" size={26} />{isWarshipId(selectedUnit) ? "정박" : aimLock.ally ? "원군" : "주둔"}</> : aimLock ? <><Crosshair aria-hidden="true" size={26} />추적</> : <><Footprints aria-hidden="true" size={26} />이동</>}
                </GameButton>
                {(() => {
                  const unit = units.find((item) => item.id === selectedUnit);
                  if (unit && isWarshipId(unit.id)) {
                    return units.filter((crew) => shipFor(crew)?.id === unit.id).map((crew) => (
                      <GameButton key={crew.id} tone="blue" disabled={busy} onClick={() => boardShip(crew.id, { key: unit.ship ?? "", id: unit.id })}>
                        <Sailboat aria-hidden="true" size={22} />{crew.name} 태우기
                      </GameButton>
                    ));
                  }
                  const ride = unit ? shipFor(unit) : null;
                  if (ride) {
                    return <GameButton tone="blue" disabled={busy} onClick={() => boardShip(selectedUnit, ride)}><Sailboat aria-hidden="true" size={22} />군선 타기</GameButton>;
                  }
                  const port = unit?.ship ? nearHarbor(unit) : null;
                  return unit?.ship ? (
                    <GameButton tone="blue" disabled={busy} onClick={() => void runAction(async () => { await stationUnit(selectedUnit, port?.key ?? "", "land"); return null; })}>
                      <DoorOpen aria-hidden="true" size={22} />{port ? `${port.name}에 내리기` : "내리기"}
                    </GameButton>
                  ) : null;
                })()}
                {returnButton(selectedUnit)}
              </div>
            )}
            {!returningIn(units, selectedUnit) && (isSelectedUnitMoving || isFindingPath || (isLordSelected && lordActive)) ? <div className="mt-2 grid">{returnButton(selectedUnit)}</div> : null}
          </div>
        </>
      ) : sheet !== null || castleKey || dialog?.kind === "dock" || props.placingCastle ? null : (
        <nav aria-label="영토 메뉴" className="gx-dock fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+1.1rem)] z-[1100] mx-auto max-w-md">
          <button type="button" onClick={() => openCity()}><UiImage src="/markers/castle-t3.webp" />내 성</button>
          <button type="button" disabled={!cityLoaded} onClick={() => cityHome ? openSheet("build") : openHomePrompt()}><UnitImage kind="builder" size={60} />축성</button>
          <button type="button" onClick={() => { void refreshUnits(); openSheet("units"); }}><UnitImage kind="soldier" size={60} />부대</button>
          <button type="button" onClick={() => { setRankScope("land"); void refreshRank("land"); openSheet("rank"); }}>
            <span aria-hidden="true" className="-mt-[10px] grid h-[52px] place-items-center"><Trophy size={44} strokeWidth={1.8} className="fill-[#ffcb45] text-[#7a4706] drop-shadow-[0_4px_3px_#0007]" /></span>랭킹
          </button>
        </nav>
      )}

      {!dialog && !props.placingCastle ? (
        <div className="fixed bottom-[calc(env(safe-area-inset-bottom)+7.6rem)] right-2 z-[1100] flex flex-col gap-2.5 [@media(max-height:740px)]:grid [@media(max-height:740px)]:grid-cols-2">
          <RoundButton label={healingLord ? "치료 중" : "치료"} tone="green" disabled={healingLord} onClick={() => void healLord()}><HeartPulse aria-hidden="true" size={28} /></RoundButton>
          {props.territories.length || shipLosses.length ? <RoundButton label="내 영토" onClick={() => openSheet("lands")}><Castle aria-hidden="true" size={26} /></RoundButton> : null}
          <RoundButton label="계급도" onClick={() => openSheet("court")}><DashboardIcon kind="king" size={30} /></RoundButton>
          <RoundButton label={unreadChat ? "새 대화" : "대화"} tone={unreadChat ? "blue" : undefined} onClick={() => openSheet("chat")}><MessageCircle aria-hidden="true" size={26} /></RoundButton>
          {props.territoryStart ? (
            <RoundButton label="시작점" onClick={() => {
              if (props.territoryStart) panToLocation(props.territoryStart.lat, props.territoryStart.lon);
            }}><Flag aria-hidden="true" size={26} /></RoundButton>
          ) : null}
          <RoundButton label="나가기" tone="red" onClick={() => void props.onExit()}><LogOut aria-hidden="true" size={25} /></RoundButton>
        </div>
      ) : null}

      {dialog?.kind === "city" && (
        <CityView open townKey={castleKey && townOf(castleKey) ? castleKey : undefined} patrol={patrol} initialOffice={dialog.office} notice={notice}
          onClose={() => closeDialog("city")} onReinforce={props.onReinforce}
          crew={castleKey ? crewAt(castleKey) : []}
          onCrew={(unitId, mode) => void runAction(async () => { if (castleKey) await stationUnit(unitId, castleKey, mode); return null; })}
          recruitMs={trainingMs}
          recruitEndsAt={trainingUnit?.trainingCompleteAt ?? null}
          recruits={units.flatMap((unit) => unit.state === "training" && typeof unit.trainingCompleteAt === "number"
            ? [{ id: unit.id, name: unit.name, endsAt: unit.trainingCompleteAt }] : [])}
          onRecruitFinished={refreshUnits}
          keepFooter={<NationCouncil key={castleKey} council={props.council} onAllyCastle={props.onAllyCastle}
            castleKey={detail?.castleKey === castleKey && detail?.isOwner && detail.status === "active" ? detail.castleKey : null} />}
          offices={{
            wall: <>
              {castleSelector}
              {detail?.isOwner && castleKey && <section className="grid gap-2" aria-label="성벽 부대 배치">
                <h3 className="flex flex-wrap items-center gap-2 text-lg">
                  주둔 부대
                  <span className="gx-pill pl-2"><House aria-label="주둔" size={18} />{patrol.length}/{UNIT_GARRISON_CAP_PER_CASTLE}</span>
                  <span className="gx-pill pl-2"><Shield aria-label="방어" size={18} />{detail.defenderCount}/{CASTLE_DEFENDER_CAP}</span>
                  <HelpTip>성에서 100m 안에 멈춰 있는 부대가 주둔할 수 있습니다. 방패를 켜면 성벽을 지킵니다.</HelpTip>
                </h3>
                {patrol.map(member => {
                  const id = member.id === "lord" ? LORD_UNIT_ID : member.id;
                  return <div key={id} data-on={member.defending} className="gx-card flex items-center gap-2 p-2">
                    <CommanderPortrait compact seed={member.id} lordCharacter={member.id === "lord" ? props.selectedCharacter : undefined} />
                    <p className="min-w-0 flex-1 truncate text-base">{member.name}<span className="block text-sm text-[#7a5a34]">{member.allied ? "동맹 원군" : member.defending ? "수비 중" : "대기"}</span></p>
                    {!member.allied && <>
                    <button type="button" aria-label={member.defending ? "방어 해제" : "방어 배치"} aria-pressed={member.defending} className="gx-round"
                      disabled={busy || detailLoading || (!member.defending && patrol.filter(unit => unit.defending && !unit.allied).length >= CASTLE_DEFENDER_CAP)}
                      onClick={() => void runAction(async () => {
                        await callApi("/api/units/garrison", { castleKey, unitId: member.id, mode: member.defending ? "reserve" : "defend" });
                        await refreshDetail(castleKey);
                        return null;
                      })}><Shield aria-hidden="true" size={28} /></button>
                    <button type="button" aria-label="출성" className="gx-round" disabled={busy || detailLoading}
                      onClick={() => void runAction(async () => { await stationUnit(id, castleKey, "out"); return null; })}><DoorOpen aria-hidden="true" size={28} /></button>
                    </>}
                  </div>;
                })}
                {!patrol.length && <p className="text-base text-[#7a5a34]">비어 있음</p>}
                {[
                  ...(!props.lordGarrisonCastle ? [{ id: LORD_UNIT_ID, name: props.playerNickname || "영주", pos: playerLoc, moving: !!props.lordMoveTarget && props.lordMoveTarget.endsAt > Date.now() }] : []),
                  ...units.filter(u => u.state === "field" && !isWarshipId(u.id)).map(u => ({ id: u.id, name: u.name, pos: u, moving: movingUnitIds.includes(u.id) || !!u.moveTarget && u.moveTarget.endsAt > Date.now() })),
                ].map(unit => {
                  const berth = units.find((item) => item.id === unit.id)?.ship ? HARBOR_BY_KEY.get(castleKey)?.berth : null;
                  const near = unit.pos && meterDist(unit.pos, berth ?? detail) <= 100;
                  return <div key={unit.id} className="gx-card flex items-center gap-2 p-2">
                    <CommanderPortrait compact seed={unit.id} lordCharacter={unit.id === LORD_UNIT_ID ? props.selectedCharacter : undefined} />
                    <p className="min-w-0 flex-1 truncate text-base">{unit.name}<span className="block text-sm text-[#7a5a34]">{returningIn(units, unit.id) ? "귀환 중" : unit.moving ? "이동 중" : near ? "성 근처" : "성 밖"}</span></p>
                    <GameButton size="sm" disabled={busy || detailLoading || !near || unit.moving || returningIn(units, unit.id) || patrol.length >= UNIT_GARRISON_CAP_PER_CASTLE}
                      onClick={() => void runAction(async () => { await stationUnit(unit.id, castleKey); return null; })}><House aria-hidden="true" size={20} />주둔</GameButton>
                  </div>;
                })}
              </section>}
            </>,
            keep: <>
              {castleSelector}
              {detail?.isOwner && castleKey && <>
                <CastleStatus detail={detail} subjectCount={subjects.length} />
                {renderMembers(detail, subjects)}
                {detail.capacity > 0 ? <ManagePanels
                  key={castleKey}
                  castleKey={castleKey}
                  runAction={runAction}
                  busy={busy || detailLoading}
                  joinMode={detail.joinMode}
                  onJoinModeSaved={(joinMode) => setDetail(current =>
                    current?.castleKey === castleKey ? { ...current, joinMode } : current
                  )}
                  refreshDetail={refreshDetail}
                /> : null}
              </>}
            </>,
            storehouse: <>
              {castleSelector}
              <div className="flex gap-2">
                <GameButton tone="gold" disabled={busy || !detail?.isOwner} className="flex-1" onClick={() => castleKey && void doHarvest(castleKey)}><Wheat aria-hidden="true" size={22} />수확</GameButton>
                {ownedKeys.length > 1 ? <GameButton tone="paper" disabled={busy} className="flex-1" onClick={() => void doHarvest()}>모두 수확</GameButton> : null}
              </div>
            </>,
            gyeongdang: <>
              {castleSelector}
              {detail?.isOwner && detail.status === "active" && castleKey ? (
                <div className="gx-card p-2.5">
                  {hasUnitTraining ? (
                    <div aria-live="polite" className="flex items-center gap-3">
                      <CommanderPortrait compact seed={trainingUnit?.id ?? "training"} name={trainingUnit?.name} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-base">{trainingUnit?.name ?? "부하"}</p>
                        <GameBar value={trainingProgress} label="부하 육성 진행도" tone="blue" busy>{trainingCountdownLabel}</GameBar>
                      </div>
                    </div>
                  ) : (
                    <>
                      <input value={unitTrainingName} onChange={(event) => setUnitTrainingName(event.target.value.slice(0, 12))} maxLength={12}
                        placeholder="부하 이름 (비워도 됨)" aria-label="육성할 부하 이름" className={`${inputStyle} mb-2`} />
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-base"><span className="flex items-center"><ResourceIcon kind="gold" size={28} />50</span><span className="flex items-center gap-1 text-[#7a5a34]"><Clock aria-hidden="true" size={18} />{trainingLabel}</span></span>
                        <GameButton onClick={() => void startUnitTraining(castleKey, detail.name)} disabled={busy} aria-label={`부하 육성 시작, 금 50, 육성 시간 ${trainingLabel}`}>
                          <GraduationCap aria-hidden="true" size={24} />육성
                        </GameButton>
                      </div>
                    </>
                  )}
                </div>
              ) : <p className="mt-2 text-base">{detailLoading ? "불러오는 중…" : "내 성이 있어야 합니다."}</p>}
            </>,
          }}
        />
      )}
      {sheet === "build" && props.workerCity ? (
        <FortressSheet className={sheetStyle} view={props.workerCity} nickname={props.playerNickname} owned={props.fortressCount}
          onClose={() => closeDialog("sheet")}
          onOpenKeep={() => openCity("keep")}
          onStart={(name) => {
            props.onStartPlacement({ name });
            closeDialog("sheet");
          }} />
      ) : null}
      {dialog?.kind === "homePrompt" && !cityHome ? (
        <div className="fixed inset-0 z-[3700] flex items-end justify-center bg-black/55 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:items-center">
          <div role="dialog" aria-labelledby="home-prompt-title" className="gx-panel w-full max-w-md p-4">
            <div className="relative mx-auto -mt-2 w-fit"><UiImage src="/markers/castle-t4.webp" size={150} className="gx-bob" /></div>
            <header className="gx-title justify-center">
              <h2 id="home-prompt-title">내 성을 세우세요!</h2>
              <HelpTip>영주성은 본거지입니다. 한 사람에 하나, 무료이고 바로 섭니다. 지금 있는 동네의 길가에 세웁니다. 4km 안에 자원지가 많은 곳이 좋습니다.</HelpTip>
            </header>
            <input value={homeName} onChange={(e) => setHomeName(e.target.value)} maxLength={30} placeholder="성 이름" aria-label="성 이름" className={inputStyle} />
            <div className="mt-3 flex gap-2">
              <GameButton tone="paper" onClick={() => closeDialog("homePrompt")}>나중에</GameButton>
              <GameButton size="lg" shine onClick={startHomePlacement} className="flex-1"><MapPin aria-hidden="true" size={26} />자리 고르기</GameButton>
            </div>
          </div>
        </div>
      ) : null}

      {sheet === "chat" ? <ChatSheet className={sheetStyle} onClose={() => closeDialog("sheet")} /> : null}
      {sheet === "court" ? <CourtSheet className={sheetStyle} onClose={() => closeDialog("sheet")} /> : null}
      {sheet === "lands" ? (
        <div className={sheetStyle} role="dialog" aria-labelledby="lands-title">
          <header className="gx-title">
            <Castle aria-hidden="true" size={34} className="text-[#8a5a1c]" /><h2 id="lands-title">내 영토</h2>
            <span className="gx-pill px-2.5">{props.territories.length}곳</span>
            <CloseButton onClick={() => closeDialog("sheet")} />
          </header>
          <div className="mb-2"><AlertSwitch /></div>
          <ul className="grid gap-1.5">
            {props.territories.map((own) => {
              const threats = incoming.filter((row) => row.castleKey === own.castleKey);
              return (
                <li key={own.castleKey}>
                  <button type="button" className="gx-card flex w-full items-center gap-2 p-2 text-left" onClick={() => {
                    const at = props.castlePoints.find((c) => c.eventKey === own.castleKey);
                    if (at) panToLocation(at.lat, at.lon);
                    openDialog({ kind: "castle", castleKey: own.castleKey, parent: dialog ?? undefined });
                  }}>
                    <UiImage src={castleSheetImage(townOf(own.castleKey) ?? own.kind)} size={52} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base">{own.name}</span>
                      <span className={cn("flex items-center gap-1 text-sm", own.garrison || own.building ? "text-[#7a5a34]" : "gx-lack")}><House aria-hidden="true" size={16} />{own.building ? "짓는 중" : own.garrison ? `주둔 ${own.garrison}부대` : "지키는 부대 없음"}</span>
                      {own.siegeGauge > 0 ? <GameBar value={own.siegeGauge} label="공성 게이지" tone="red" className="mt-1">공성 {Math.min(100, own.siegeGauge)}%</GameBar> : null}
                      {threats.map((row) => <span key={row.id} className="block text-sm text-[#b3401f]">{row.who} · {fmtRemain(Math.max(0, row.endsAt - Date.now()))} 뒤 도착</span>)}
                    </span>
                    <ChevronRight aria-hidden="true" size={22} />
                  </button>
                </li>
              );
            })}
          </ul>
          {shipLosses.length ? <section className="mt-3">
            <h3 className="text-lg">지난 소식</h3>
            <ul className="grid gap-1 text-base">
              {[...shipLosses].reverse().map((loss) => <li key={`${loss.at}-${loss.message}`}><span className="mr-1.5 text-sm text-[#7a5a34]">{whenLabel(loss.at, Date.now())}</span>{loss.message}</li>)}
            </ul>
          </section> : null}
        </div>
      ) : null}
      {sheet === "rank" ? (
        <div className={sheetStyle}>
          <header className="gx-title">
            <Trophy aria-hidden="true" size={34} className="fill-[#ffcb45] text-[#a86a10]" /><h2>랭킹</h2>
            <HelpTip>영토는 지금 가진 성·요새·항구·역참이 많은 순서입니다. 전적과 국가는 승리가 많은 순서이고, 같으면 점령(깃발)이 많은 순서입니다. 색 띠는 지도의 영토 색입니다.</HelpTip>
            <CloseButton onClick={() => closeDialog("sheet")} />
          </header>
          <div className="mb-2 grid grid-cols-3 gap-2">
            {(["land", "user", "nation"] as const).map((s) => (
              <button key={s} type="button" aria-pressed={rankScope === s} className="gx-card flex items-center justify-center gap-1.5 py-1.5 text-base"
                onClick={() => {
                  setRankScope(s);
                  void refreshRank(s);
                }}>
                <DashboardIcon kind={s === "land" ? "gate" : s === "user" ? "chief" : "king"} size={30} />{RANK_LABEL[s]}
              </button>
            ))}
          </div>
          {rankLoading && !rankRows ? (
            <p className="py-3 text-center text-base">불러오는 중…</p>
          ) : (
            (() => {
              const isUser = rankScope !== "nation";
              const list: RankEntry[] = isUser
                ? (rankRows?.users ?? []).map((r) => ({
                    key: r.userId,
                    name: r.nickname || "무명",
                    sub: r.nationName ?? null,
                    colorKey: r.nationId ?? r.userId,
                    wins: r.wins,
                    losses: r.losses,
                    conquests: r.conquests,
                    castles: r.castles,
                    outlawWins: r.outlawWins,
                    mine: r.userId === rankRows?.myUserId,
                  }))
                : (rankRows?.nations ?? []).map((r) => ({
                    key: r.nationId,
                    name: r.nationName,
                    sub: `${r.memberCount}명`,
                    colorKey: r.nationId,
                    wins: r.wins,
                    losses: r.losses,
                    conquests: r.conquests,
                    castles: r.castles,
                    outlawWins: r.outlawWins,
                    mine: r.nationId === rankRows?.myNationId,
                  }));
              const meRaw = isUser ? rankRows?.meUser : rankRows?.meNation;
              const meInList = list.some((e) => e.mine);
              const meEntry: RankEntry | null =
                meRaw && !meInList
                  ? isUser
                    ? (() => {
                        const r = meRaw.row as RankUserRow;
                        return {
                          key: r.userId,
                          name: r.nickname || "나",
                          sub: r.nationName ?? null,
                          colorKey: r.nationId ?? r.userId,
                          wins: r.wins,
                          losses: r.losses,
                          conquests: r.conquests,
                    castles: r.castles,
                          outlawWins: r.outlawWins,
                          mine: true,
                        };
                      })()
                    : (() => {
                        const r = meRaw.row as RankNationRow;
                        return {
                          key: r.nationId,
                          name: r.nationName,
                          sub: `${r.memberCount}명`,
                          colorKey: r.nationId,
                          wins: r.wins,
                          losses: r.losses,
                          conquests: r.conquests,
                    castles: r.castles,
                          outlawWins: r.outlawWins,
                          mine: true,
                        };
                      })()
                  : null;
              if (list.length === 0) {
                return (
                  <p className="grid justify-items-center py-3 text-base"><UnitImage kind="soldier" size={88} className="gx-bob" />첫 승리를 노려 보세요!</p>
                );
              }
              return (
                <>
                  <ul className={`flex max-h-[46vh] flex-col gap-1.5 overflow-y-auto ${rankLoading ? "opacity-60" : ""}`}>
                    {list.map((e, i) => (
                      <RankRow key={e.key} entry={e} rank={i + 1} showOutlaw={isUser} land={rankScope === "land"} />
                    ))}
                  </ul>
                  {meEntry && meRaw ? (
                    <div className="mt-1.5 border-t border-dashed border-[#8e7954]/50 pt-1.5">
                      <ul>
                        <RankRow entry={meEntry} rank={meRaw.rank} showOutlaw={isUser} land={rankScope === "land"} />
                      </ul>
                    </div>
                  ) : null}
                </>
              );
            })()
          )}
        </div>
      ) : null}

      {unitList ? (
        <div className={sheetStyle}
          ref={restoreRosterScroll}
          onScroll={(event) => rosterScroll.current.set(unitList, event.currentTarget.scrollTop)}
        >
          <header className="gx-title">
            <UnitImage kind="soldier" size={44} /><h2>부대</h2>
            <span className="gx-pill px-2.5">{props.army ? `${props.army.unitsAlive}/${props.army.unitCap}` : "…"}</span>
            <CloseButton onClick={() => closeDialog("sheet")} />
          </header>
          {showUnitList ? (
            <>
              <div className="gx-card mb-2 p-2" data-lord-row="1">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const loc = props.getPlayerLocation();
                      if (loc) {
                        props.panToLocation(loc.lat, loc.lon);
                      }
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <CommanderPortrait compact lordCharacter={props.selectedCharacter} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base">
                        {props.council.title}{props.lordGarrisonCastle ? <span className="ml-1 text-sm text-[#7a5a34]">주둔</span> : null}
                        {(lordInjuredUntilRef.current ?? 0) > Date.now() ? <span className="ml-1 text-sm text-[#c0301d]">부상 {Math.max(1, Math.ceil((lordInjuredUntilRef.current! - Date.now()) / 60_000))}분</span> : null}
                      </span>
                      <RosterTroops troops={props.workerCity ? props.workerCity.state.assigned.lord : null} />
                    </span>
                  </button>
                  {props.lordGarrisonCastle ? sortieButton(LORD_UNIT_ID, props.lordGarrisonCastle) : returningIn(units, LORD_UNIT_ID) ? returningBadge : lordActive ? (
                    <GameButton tone="red" onClick={() => stopLordMovement()} disabled={busy}>정지</GameButton>
                  ) : (
                    <button type="button" aria-label="이동" data-tone="green" className="gx-round" onClick={() => openLordMovement(unitList)} disabled={busy}><Footprints aria-hidden="true" size={27} /></button>
                  )}
                  {!props.lordGarrisonCastle && !returningIn(units, LORD_UNIT_ID) && returnButton(LORD_UNIT_ID, true)}
                </div>
                {lordActive ? (
                  <GameBar value={lordProgressPct} label="영주 이동 진행도" busy className="mt-1.5">{lordCountdownLabel}</GameBar>
                ) : null}
              </div>
              {units.length === 0 ? (
              <p className="py-2 text-center text-base text-[#7a5a34]">경당에서 부하를 길러 보세요.</p>
            ) : (
              <ul className="gx-stagger flex flex-col gap-2">
              {units.map((s) => (
                <li key={s.id} data-on={selectedUnit === s.id} className="gx-card p-2">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUnit(selectedUnit === s.id ? null : s.id);
                        props.panToLocation(s.lat, s.lon);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      {isWarshipId(s.id) ? <UiImage src={SHIP_IMAGE.war} size={48} /> : <CommanderPortrait compact seed={s.id} name={s.name} />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base">
                          {s.name} {s.state === "field" ? null : <span className="text-sm text-[#7a5a34]">{s.state === "training" ? "육성 중" : s.state === "garrisoned" ? isLent(s) ? `원군 · ${props.castleNames?.[s.castleKey!] ?? "동맹국 성"}` : "주둔" : "사망"}</span>}
                          {(s.injuredUntil ?? 0) > Date.now() ? <span className="ml-1 text-sm text-[#c0301d]">부상 {Math.max(1, Math.ceil((s.injuredUntil! - Date.now()) / 60_000))}분</span> : null}
                        </span>
                        {isWarshipId(s.id) ? <span className="block text-sm text-[#7a5a34]">빈 배 · {HARBOR_BY_KEY.get(s.ship ?? "")?.name}</span> : <RosterTroops troops={props.workerCity ? props.workerCity.state.assigned[s.id] : null} />}
                      </span>
                    </button>
                    {returningIn(units, s.id) ? returningBadge : s.state === "field" ? (
                      <>
                        {movingUnitIds.includes(s.id) ? (
                          <GameButton tone="red" onClick={() => { endChase(s.id); void stopUnitMovement(s.id); }}>정지</GameButton>
                        ) : (
                          <button type="button" aria-label="이동" data-tone="green" className="gx-round" onClick={() => openUnitMovement(s.id, unitList)} disabled={busy}><Footprints aria-hidden="true" size={27} /></button>
                        )}
                        {returnButton(s.id, true)}
                      </>
                    ) : s.state === "garrisoned" && s.castleKey ? sortieButton(s.id, s.castleKey) : null}
                  </div>
                  {s.state === "field" && movingUnitIds.includes(s.id) ? (
                    <GameBar value={moveProgressPctFor(s.id)} label="부대 이동 진행도" busy className="mt-1.5">{moveCountdownLabelFor(s.id)}</GameBar>
                  ) : selectedUnit === s.id && !isWarshipId(s.id) && s.state === "field" && !returningIn(units, s.id) ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void doUnitAct(s.id, "scout", s.lat, s.lon)}
                        disabled={busy || movingUnitIds.includes(s.id)}
                        className={buttonGhost}
                      >
                        <Telescope aria-hidden="true" size={20} />정찰
                      </button>
                      {(() => {
                        const owned = new Set(props.ownedCastleKeys ?? []);
                        const nearby = props.castlePoints.filter(c => haversineM(s.lat, s.lon, c.lat, c.lon) <= 100);
                        const joinable = nearby.filter(c => props.joinableCastleKeys.has(c.eventKey));
                        const off = busy || movingUnitIds.includes(s.id);
                        const needCastle = (fn: () => void) => () => {
                          if (!castleKey) {
                            flash("성을 먼저 여세요.");
                            return;
                          }
                          void fn();
                        };
                        return (
                          <>
                            {nearby.some(c => owned.has(c.eventKey)) ? (
                              <button
                                type="button"
                                onClick={needCastle(() => doUnitAct(s.id, "defend", s.lat, s.lon))}
                                disabled={off}
                                className={buttonGhost}
                              >
                                <Shield aria-hidden="true" size={20} />수성
                              </button>
                            ) : null}
                            {joinable.map(c => (
                              <button key={c.eventKey} type="button" disabled={off} className={buttonGhost}
                                onClick={() => void doUnitAct(s.id, "join", s.lat, s.lon, c.eventKey)}>
                                {c.label} 신하되기
                              </button>
                            ))}
                          </>
                        );
                      })()}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
              {fleets.some(({ voyages, docked }) => voyages.length + docked.trade + docked.fishing > 0) ? (
                <section className="mt-3 grid gap-1.5" aria-label="무역선과 어선 목록">
                  {fleets.flatMap(({ castleKey: harborKey, voyages, docked }) => {
                    const now = serverNow();
                    const harbor = HARBOR_BY_KEY.get(harborKey);
                    return (["trade", "fishing"] as const).flatMap((ship) => [
                      // 항구에서 다음 일을 기다리는 배는 정박한 배로 센다
                      ...voyages.filter((v) => v.ship === ship && !v.waitUntil).map((v) => {
                        const at = gatherPhase(v, now);
                        return (
                          <button key={v.id} type="button" className="worker-roster-row" onClick={() => panToLocation(at.lat, at.lon)}>
                            <UiImage src={SHIP_IMAGE[ship]} size={48} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-base">{SHIP_LABEL[ship]} <span className="text-sm text-[#7a5a34]">{harbor?.name}</span></span>
                              <span className="block text-sm text-[#7a5a34]">{RESOURCE_LABEL[v.kind]} {fmtNum(v.amount)} · {fmtRemain(Math.max(0, v.returnAt - now))} 뒤 귀항</span>
                            </span>
                            <span className="ml-auto shrink-0 text-base text-[#7a5a34]">{VOYAGE_PHASE_LABEL[ship][at.phase]}</span>
                          </button>
                        );
                      }),
                      ...(docked[ship] > 0 ? [
                        <button key={`${harborKey}-${ship}`} type="button" className="worker-roster-row" onClick={() => {
                          if (harbor) panToLocation(harbor.lat, harbor.lon);
                          openDialog({ kind: "dock", castleKey: harborKey, ship, count: docked[ship], parent: unitList });
                        }}>
                          <UiImage src={SHIP_IMAGE[ship]} size={48} />
                          <span className="min-w-0 flex-1 truncate text-base">{SHIP_LABEL[ship]} {docked[ship]}척 <span className="text-sm text-[#7a5a34]">{harbor?.name}</span></span>
                          <span className="ml-auto shrink-0 text-base text-[#7a5a34]">정박 중</span>
                          <ChevronRight aria-hidden="true" size={22} />
                        </button>,
                      ] : []),
                    ]);
                  })}
                </section>
              ) : null}
              {props.workerCity?.home && <section className="mt-3 grid gap-1.5" aria-label="일꾼 부대 목록">
                {Array.from({ length: gatherParties(props.workerCity.state.buildings.camp) }, (_, slot) => {
                  const now = serverNow();
                  const job = props.workerCity?.state.gathers.find(g => g.slot === slot && g.returnAt > now);
                  const pos = job ? gatherPhase(job, now) : props.workerCity?.home;
                  return <button key={slot} type="button" className="worker-roster-row" onClick={() => {
                    if (pos) panToLocation(pos.lat, pos.lon);
                    openDialog({ kind: "worker", selection: { slot }, parent: unitList });
                  }}>
                    <span className="worker-portrait" aria-hidden="true" />
                    <span className="text-base">일꾼 {slot + 1}</span>
                    <span className="ml-auto text-base text-[#7a5a34]">{job ? WORKER_PHASE_LABEL[gatherPhase(job, now).phase] : "성내 대기"}</span>
                    <ChevronRight aria-hidden="true" size={22} />
                  </button>;
                })}
              </section>}
          </>
          ) : null}
        </div>
      ) : null}



      {dialog?.kind === "dock" ? (
        <section className={sheetStyle} aria-labelledby="dock-title">
          <header className="gx-title">
            <UiImage src={SHIP_IMAGE[dialog.ship]} size={64} className="-my-2" />
            <h2 id="dock-title" className="min-w-0 flex-1 truncate">{SHIP_LABEL[dialog.ship]} {dialog.count}척</h2>
            <CloseButton onClick={() => closeDialog("dock")} />
          </header>
          <p className="mb-2 text-base text-[#7a5a34]">
            {HARBOR_BY_KEY.get(dialog.castleKey)?.name}에 정박 중 · {dialog.ship === "war" ? "부대를 태우면 바로 바다로 움직일 수 있습니다." : `항구에서 ${dialog.ship === "fishing" ? "채집" : "무역"}을 보냅니다.`}
          </p>
          {dialog.ship === "war" ? (
            <Warships crew={crewAt(dialog.castleKey)} harborKey={dialog.castleKey} docked={dialog.count} busy={busy}
              onCrew={(unitId, mode) => void runAction(async () => {
                await stationUnit(unitId, dialog.castleKey, mode);
                // 태웠으면 바로 목적지를 고르게 한다
                if (mode === "land") closeDialog("dock");
                else if (unitsRef.current.find((unit) => unit.id === unitId)?.ship) showMovementPanel(unitId);
                return null;
              })} />
          ) : null}
          {dialog.ship === "war" ? (
            <GameButton tone="blue" disabled={busy} className="mb-2 w-full" onClick={() => void runAction(async () => {
              const id = await stationUnit("", dialog.castleKey, "launch");
              if (id) showMovementPanel(id);
              return null;
            })}><Sailboat aria-hidden="true" size={22} />빈 배로 출항</GameButton>
          ) : null}
          <GameButton tone="paper" className="w-full" onClick={() => openCity(`ship-${dialog.ship}`, dialog.castleKey)}><Castle aria-hidden="true" size={22} />항구 안으로</GameButton>
        </section>
      ) : null}

      {dialog?.kind === "castle" && castleKey && sheet === null ? (
        <section className={sheetStyle} aria-labelledby="castle-info-title">
          <header className="gx-title">
            <UiImage src={castleSheetImage(townOf(castleKey) ?? (detail?.castleKey === castleKey ? detail.kind : undefined))} size={76} className="-my-2" />
            <h2 id="castle-info-title" className="min-w-0 flex-1 truncate" title={detail?.name}>
              {detail?.castleKey === castleKey ? detail.name : detailLoading ? "불러오는 중…" : castleKey}
            </h2>
            <CloseButton onClick={() => closeDialog("castle")} />
          </header>
          {detail ? (
            <div className="flex flex-col gap-2">
              <CastleStatus detail={detail} subjectCount={subjects.length} />
              {detail.status !== "active" && detail.readyAt !== null ? (
                <FortressProgress startedAt={detail.createdAt} readyAt={detail.readyAt} onDone={() => void refreshDetail(detail.castleKey)} />
              ) : null}
              {detail.siegeGauge > 0 ? <GameBar value={detail.siegeGauge} label="공성 게이지" tone="red">공성 {detail.siegeGauge}%</GameBar> : null}
              {detail.attackWait ? <p className="flex items-center gap-1.5 text-base text-[#b3401f]"><Shield aria-hidden="true" size={22} className="shrink-0" />{detail.attackWait.reason === "shield" ? "새로 지은 요새라" : "방금 공성을 치러"} 약 {Math.max(1, Math.ceil(detail.attackWait.ms / 60_000))}분 동안 공격할 수 없습니다.</p> : null}
              {!detail.owner ? <p className="text-base text-[#7a5a34]">{townOf(detail.castleKey) ? `주인 없는 ${TOWN_LABEL[townOf(detail.castleKey)!]} · 한 번 이기면 점령합니다` : "주인 없는 성"}</p> : null}
              {detail.defenderTroops && detail.status === "active" ? <p className="flex items-center gap-1 text-base"><UnitImage kind="soldier" size={30} />지키는 병력 약 {fmtNum(detail.defenderTroops)}명</p> : null}
              {detail.garrisonTroops && detail.status === "active" ? <div className="gx-card flex flex-wrap items-center gap-2 p-2 text-base"><RosterTroops troops={detail.garrisonTroops} /><span className="ml-auto flex items-center"><ResourceIcon kind="gold" size={26} />점령 보상 {fmtNum(detail.captureGold)}</span></div> : null}
              {townOf(detail.castleKey) === "station" ? <TrainBoard castleKey={detail.castleKey} /> : null}
              {townOf(detail.castleKey) ? (
                <div className="flex items-center gap-2">
                  <p className="flex-1 text-sm text-[#7a5a34]">부대의 목적지를 멀리 정하면, 걷는 것보다 빠를 때 저절로 {townOf(detail.castleKey) === "station" ? "역마차를" : "여객선을"} 탑니다.</p>
                  <GameButton size="sm" tone="paper" onClick={() => { void refreshUnits(); openSheet("units"); }}>부대 고르기</GameButton>
                </div>
              ) : null}
              {detail.myMemberCastle === detail.castleKey ? (
                <p className="flex items-center gap-1.5 text-base"><DashboardIcon kind="vassal" size={30} />내가 신하로 섬기는 성</p>
              ) : null}
              {canServe && !detail.needsTransfer ? <>
                {isKing && abdicating === detail.castleKey ? <p role="alert" className="text-base text-[#b3401f]">신하가 되면 내 나라({props.council.snapshot?.nation?.name})는 사라집니다. 내 신하들은 그대로 내 신하로 남아 함께 새 주군을 따릅니다.{detail.joinMode === "manual" ? " 성주가 받아 주는 순간 바뀝니다." : ""}</p> : null}
                <CastleActionButton
                  icon="vassal"
                  disabled={busy || !canJoinHere}
                  onClick={() => isKing && abdicating !== detail.castleKey ? setAbdicating(detail.castleKey) : void doJoin(false)}
                >
                  {isKing && abdicating === detail.castleKey ? "나라를 버리고 신하되기" : "신하되기"}
                </CastleActionButton>
              </> : null}
              {!detail.isOwner && !detail.reinforce && !detail.sameHousehold && detail.status === "active" && detail.myMemberCastle !== detail.castleKey ? (
                <CastleActionButton
                  icon="soldier"
                  disabled={busy}
                  onClick={() => {
                    if (castleKey) props.onCastleBattle?.(castleKey, detail.name, detail.defenderTroops);
                  }}
                >
                  공격
                </CastleActionButton>
              ) : null}
              {detail.canInvite ? <GameButton tone="gold" disabled={busy} onClick={() => void inviteOwner(detail.castleKey)}><DashboardIcon kind="king" size={28} />우리 나라로 초대</GameButton> : null}
              {canServe && !detail.needsTransfer && castleDistM !== null && !canJoinHere ? (
                <p className="flex items-center gap-1 text-base text-[#7a5a34]">
                  <MapPin aria-hidden="true" size={20} />100m 안으로 오면 신하가 될 수 있어요 ({castleDistM >= 1000 ? `${(castleDistM / 1000).toFixed(1)}km` : `${Math.round(castleDistM)}m`})
                </p>
              ) : null}
              {canServe && detail.needsTransfer && detail.joinMode === "manual" ? (
                <p className="text-base text-[#7a5a34]">이적을 신청하면 지금 든 성에서 나오고, 성주가 받아 주면 주군이 바뀝니다.</p>
              ) : null}
              {canServe && detail.needsTransfer ? (
                <CastleActionButton
                  icon="vassal"
                  disabled={busy}
                  onClick={() => void doJoin(true)}
                >
                  이적 (금 100 · 월 1회)
                </CastleActionButton>
              ) : null}
              {detail.myPending ? (
                <p className="text-base text-[#7a5a34]">승인 대기 중</p>
              ) : null}
              {detail.isOwner && detail.status === "active" && (
                <div className="flex items-center gap-2">
                  <GameButton tone="gold" size="lg" disabled={busy} onClick={() => void doHarvest(detail.castleKey)}><Wheat aria-hidden="true" size={24} />수확</GameButton>
                  <CastleActionButton icon="gate" onClick={() => openCity("keep", detail.castleKey)}>
                    {detail.castleKey === cityHome?.castleKey ? "들어가기" : "관리"}
                  </CastleActionButton>
                </div>
              )}
              {detail.reinforce ? (
                <section className="grid gap-2" aria-label="원군">
                  <h3 className="flex items-center gap-2 text-lg">
                    원군
                    <HelpTip>동맹국 성을 함께 지킬 부대를 보냅니다. 성까지 걸어가서 들어가고, 출성하면 언제든 나옵니다. 성마다 1부대, 한 동맹에 3부대까지입니다.</HelpTip>
                  </h3>
                  {units.filter((unit) => unit.state === "garrisoned" && unit.castleKey === detail.castleKey).map((unit) => (
                    <div key={unit.id} data-on className="gx-card flex items-center gap-2 p-2">
                      <CommanderPortrait compact seed={unit.id} name={unit.name} />
                      <p className="min-w-0 flex-1 truncate text-base">{unit.name}<span className="block text-sm text-[#7a5a34]">지키는 중</span></p>
                      {sortieButton(unit.id, detail.castleKey)}
                    </div>
                  ))}
                  {detail.reinforce.problem ? (
                    detail.reinforce.problem === "ally_slot" && units.some((unit) => unit.castleKey === detail.castleKey) ? null
                      : <p className="text-base text-[#7a5a34]">{detail.reinforce.problem === "garrison_full" ? "주둔 정원이 가득 찼습니다." : CODE_MESSAGE[detail.reinforce.problem]}</p>
                  ) : lendable.length ? lendable.map((unit) => (
                    <div key={unit.id} className="gx-card flex items-center gap-2 p-2">
                      <CommanderPortrait compact seed={unit.id} name={unit.name} />
                      <div className="min-w-0 flex-1 text-base"><p className="truncate">{unit.name} <span className="text-sm text-[#7a5a34]">{formatTargetDistance(meterDist(unit, detail))}</span></p><RosterTroops troops={props.workerCity ? props.workerCity.state.assigned[unit.id] : null} /></div>
                      <GameButton size="sm" disabled={busy || !troopTotal(props.workerCity?.state.assigned[unit.id])} onClick={() => sendReinforcement(unit)}><Shield aria-hidden="true" size={20} />원군 보내기</GameButton>
                    </div>
                  )) : <p className="text-base text-[#7a5a34]">보낼 수 있는 부대가 없습니다. 성 밖에 멈춰 있는 부대만 보낼 수 있습니다.</p>}
                </section>
              ) : null}
              {!detail.isOwner && renderMembers(detail, subjects)}
            </div>
          ) : detailLoading ? null : (
            <p className="py-4 text-center text-base">불러오지 못했습니다.</p>
          )}
        </section>
      ) : null}


    </>
  );
}

const scrollToTop = (element: HTMLElement | null): void => element?.scrollIntoView({ block: "start" });

function CastleActionButton({ icon, children, onClick, disabled }: {
  icon: "gate" | "soldier" | "vassal";
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}): React.ReactElement {
  return (
    <button type="button" disabled={disabled} onClick={onClick} data-emblem={icon} className="castle-info-command">
      <DashboardIcon kind={icon} size={32} />
      {children}
    </button>
  );
}

function CastleStatus({ detail, subjectCount }: { detail: CastleDetail; subjectCount: number }): React.ReactElement {
  const stats = [
    { label: "성 체력", icon: "heart", value: detail.hp, max: detail.maxHp, tone: "red" },
    ...(detail.capacity > 0 ? [{ label: "신하", icon: "vassal", value: subjectCount, max: detail.capacity, tone: "green" } as const] : []),
    { label: "주둔 부대", icon: "soldier", value: detail.garrison, max: UNIT_GARRISON_CAP_PER_CASTLE, tone: "blue" },
  ] as const;
  return (
    <div className="gx-card grid auto-cols-fr grid-flow-col gap-2 px-3 py-2">
      {stats.map(({ label, icon, value, max, tone }) => (
        <div key={label} className="grid min-w-0 justify-items-center" title={icon === "soldier" ? `방어 ${detail.defenderCount}/${CASTLE_DEFENDER_CAP}부대 · +${detail.defenderCount * UNIT_GARRISON_DEFENSE_EACH}` : label}>
          <DashboardIcon kind={icon} size={34} />
          <GameBar value={max > 0 ? value / max * 100 : 0} label={label} tone={tone} className="-mt-1 w-full">{value}/{max}</GameBar>
          <span aria-hidden="true" className="mt-0.5 text-sm text-[#7a5a34]">{label}</span>
        </div>
      ))}
    </div>
  );
}

function renderMembers(detail: CastleDetail, subjects: CastleMember[]) {
  const owner = detail.members.find((member) => member.isOwner || member.userId === detail.owner);
  if (!owner && !subjects.length) return null;
  return (
    <ul aria-label="성 사람들" className="flex flex-wrap gap-1.5 py-1">
      {owner ? <li className="gx-pill"><Crown aria-label="성주" size={22} className="ml-1 fill-[#ffcb45] text-[#ffcb45]" />{owner.nickname}</li> : null}
      {subjects.slice(0, 8).map((m) => (
        <li key={m.userId} title={m.title ?? "부족장"} className="gx-pill"><DashboardIcon kind="vassal" size={26} />{m.nickname}</li>
      ))}
      {subjects.length > 8 ? <li className="gx-pill px-2.5">+{subjects.length - 8}</li> : null}
    </ul>
  );
}

function ManagePanels(props: {
  castleKey: string;
  joinMode: "auto" | "manual";
  onJoinModeSaved: (mode: CastleDetail["joinMode"]) => void;
  runAction: (fn: () => Promise<string | null>) => Promise<void>;
  busy: boolean;
  refreshDetail: (key: string) => Promise<void>;
}) {
  const {
    castleKey,
    joinMode,
    onJoinModeSaved,
    runAction,
    busy,
    refreshDetail,
  } = props;

  const [savingMode, setSavingMode] = useState<CastleDetail["joinMode"] | null>(null);
  const automatic = (savingMode ?? joinMode) === "auto";
  const toggleApproval = (): void => {
    if (busy || savingMode !== null) return;
    const nextMode = automatic ? "manual" : "auto";
    void runAction(async () => {
      setSavingMode(nextMode);
      try {
        const saved = await callApi<{ joinMode: CastleDetail["joinMode"] }>("/api/castles/manage", {
          castleKey, joinMode: nextMode,
        });
        onJoinModeSaved(saved.joinMode);
        return null;
      } finally {
        setSavingMode(null);
      }
    });
  };
  const [pendingList, setPendingList] = useState<{ userId: string; nickname: string; requestedAt: number }[]>([]);

  useEffect(() => {
    let cancelled = false;
    void callApi<{ pending: { userId: string; nickname: string; requestedAt: number }[] }>(
      `/api/castles/approve?castleKey=${encodeURIComponent(castleKey)}`,
    )
      .then((data) => {
        if (!cancelled) {
          setPendingList(Array.isArray(data.pending) ? data.pending : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPendingList([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [castleKey, setPendingList]);

  return (
    <div className="flex flex-col gap-2">
      {pendingList.length ? (
        <ul aria-label="승인 대기" className="flex flex-col gap-1.5">
          {pendingList.map((p) => (
            <li key={p.userId} className="gx-card flex items-center gap-2 px-2 py-1.5">
              <DashboardIcon kind="vassal" size={34} />
              <span className="min-w-0 flex-1 truncate text-base">{p.nickname}</span>
              {(["approve", "reject"] as const).map((action) => (
                <button key={action} type="button" disabled={busy} aria-label={`${p.nickname} ${action === "approve" ? "승인" : "거절"}`} data-tone={action === "approve" ? "green" : "red"} className="gx-round"
                  onClick={() =>
                    runAction(async () => {
                      const { approved } = await callApi<{ approved: boolean }>("/api/castles/approve", { castleKey, targetUserId: p.userId, action });
                      setPendingList(pendingList.filter((x) => x.userId !== p.userId));
                      window.dispatchEvent(new Event("nation-territory-changed"));
                      if (approved) await refreshDetail(castleKey);
                      return approved ? "승인했습니다." : action === "approve" ? "신청한 지 오래되어 취소된 요청입니다." : "거절했습니다.";
                    })
                  }>
                  {action === "approve" ? <Check aria-hidden="true" size={28} strokeWidth={4} /> : <X aria-hidden="true" size={28} strokeWidth={4} />}
                </button>
              ))}
            </li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        role="switch"
        aria-label="신하 자동 승인"
        aria-checked={automatic}
        aria-describedby="castle-join-mode-description"
        disabled={busy || savingMode !== null}
        onClick={toggleApproval}
        className="gx-card flex min-h-14 w-full items-center justify-between gap-3 px-3 py-2 text-left disabled:cursor-wait"
      >
        <span className="text-base">신하 자동 승인</span>
        <span id="castle-join-mode-description" className="sr-only">{automatic ? "신청하면 바로 신하가 됩니다." : "성주가 승인하면 신하가 됩니다."}</span>
        <SwitchMark on={automatic} />
      </button>
    </div>
  );
}
