"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { FirstOrders } from "@/components/territory/first-orders";
import { availableGatherWorkers, RESOURCE_LABEL, gatherParties, gatherPhase, WORKER_PHASE_LABEL, type VisibleWorker, type LordReinforcement, type TroopCounts } from "@/lib/city";
import type { LordId } from "@/lib/lord-roster";
import { noteServerTime, serverNow } from "@/lib/server-clock";
import { NationCouncil, type NationCouncilState } from "@/components/territory/nation-council";
import { territoryOwnerColor } from "@/lib/territory-colors";
import { mapPollingActive, noteMapTravel, pollActiveMap } from "@/lib/map-polling";
import { CITY_EVENT, fetchCity, type CityHome, type CityViewData } from "@/components/city/city-client";
import { CityView, type CityOffice } from "@/components/city/CityView";
import type { BattleTargetRequest } from "@/components/territory/map-dialog";
import type { SiegeMarchRequest } from "@/components/battle/AutoBattleHost";
import { startFieldBattle } from "@/components/battle/auto-battle-api";
import { ATTACK_RANGE_M, OUTLAW_AUTO_LEVEL } from "@/lib/auto-battle";
import { estimateWinRate, recommendFormation, type EstimateCommander } from "@/lib/auto-battle-estimate";
import { OUTLAW_TIER_LABEL, outlawTierForId } from "@/lib/battle/outlaw";
import { unitTravelMs } from "@/lib/map-movement";
import { castleDefenderIds, CASTLE_DEFENDER_CAP, UNIT_GARRISON_CAP_PER_CASTLE, UNIT_GARRISON_DEFENSE_EACH, UNIT_TRAINING_DURATION_MS, UNIT_SPEED_MPS, activeUnits, armyCount, movePolyline, positionAtMoveTarget } from "@/lib/units";
import type { ArmyCount, UnitMoveTarget } from "@/lib/units";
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
}

interface TerritoryUIProps {
  guideKey: string;
  firstLord: boolean | null;
  selectedCharacter: LordId;
  playerNickname: string;
  castleKey: string | null;
  dialog: MapDialog | null;
  openDialog: (dialog: MapDialog, onlyIfIdle?: boolean) => void;
  closeDialog: (kind: MapDialog["kind"]) => void;
  castlePoints: TerritoryCastlePoint[];
  myLocation: { lat: number; lon: number; accuracy?: number } | null;
  getMapCenter: () => { lat: number; lon: number } | null;
  panToLocation: (lat: number, lon: number) => void;
  getPlayerLocation: () => { lat: number; lon: number } | null;
  isLocationVisible: (lat: number, lon: number) => boolean;
  workerCity: CityViewData | null;
  joinableCastleKeys: ReadonlySet<string>;
  onReinforce: (march: LordReinforcement) => void;
  army: ArmyCount | null;
  onArmyChange: (army: ArmyCount) => void;
  onVisibleWorkers: (workers: VisibleWorker[]) => void;
  onUnitMarks: (marks: { id: string; name: string; lat: number; lon: number; mine: boolean; moving: boolean; selected: boolean; injured?: boolean; ownerId?: string; ownerName?: string; outlawTier?: 1 | 2 | 3; outlawWinRate?: number | null; moveTarget: { fromLat: number; fromLon: number; lat: number; lon: number; startedAt: number; endsAt: number; via: Array<{ lat: number; lon: number }> | null } | null }[]) => void;
  unitMarkerSelection: { id: string; nonce: number } | null;
  onUnitMarkerSelectionHandled: () => void;
  targetMarkerUrl: string | null;
  onMovePath: (path: Array<{ lat: number; lon: number }> | null) => void;
  onMoveDestination: (dest: { lat: number; lon: number } | null) => void;
  /** 이동 목표 지정 중 지도 중앙 좌표 (이동가능영역 표시용). */
  onMoveTargetCenter: (center: { lat: number; lon: number } | null) => void;
  /** 목적지 지정 중 출발점 (지도에 출발점→화면 중앙 점선 표시용). 지정 중이 아니면 null. */
  onMoveAimOrigin?: (origin: { lat: number; lon: number } | null) => void;
  /** 화면 중앙(조준점) 위의 추적 대상 (무법자·남의 부대·남의 영주). 없으면 null. */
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
  council: NationCouncilState;
  /** 성 키 → 이름 (목록 표시용). */
  castleNames?: Record<string, string>;
  choosingStart: boolean;
  /** 영주 선택 상태 변경 알림 (플레이어 마커 선택 테두리용). */
  onLordSelectedChange?: (selected: boolean) => void;
  /** 성 공성 전투 진입 (오토배틀). */
  onCastleBattle?: (castleKey: string, name: string) => void;
  /** 값이 바뀌면 열린 성 상세 정보를 다시 조회한다 (전투 결과 반영용). */
  castleRefreshNonce?: number;
}

interface UnitInfo {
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
    lat: number;
    lon: number;
    startedAt: number;
    endsAt: number;
    fromLat?: number;
    fromLon?: number;
    via?: Array<{ lat: number; lon: number }> | null;
    path?: Array<{ lat: number; lon: number }> | null;
  } | null;
}

interface CastleMember {
  title?: string;
  userId: string;
  nickname: string;
  classId: string | null;
  isOwner: boolean;
}

export interface CastleBuildDraft {
  name: string;
  kind: "lord" | "noble";
  hp: number;
  dong: string;
  /** 본거지(첫 영주성) 세우기 — 계급·승수 조건 없음 */
  home?: boolean;
}

interface CastleDetail {
  castleKey: string;
  name: string;
  lat: number;
  lon: number;
  kind: "lord" | "noble";
  hp: number;
  maxHp: number;
  owner: string | null;
  status: string;
  garrison: number;
  defenderIds?: string[];
  defenderCount: number;
  alliedUnits?: { id: string; name: string }[];
  joinMode: "auto" | "manual";
  members: CastleMember[];
  capacity: number;
  isOwner: boolean;
  myMemberCastle: string | null;
  myPending: boolean;
  myClass: string;
  cooldownSec: number;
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
}

interface RankNationRow {
  nationId: string;
  nationName: string;
  memberCount: number;
  wins: number;
  losses: number;
  outlawWins: number;
  conquests: number;
}

interface RankEntry {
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

/** 랭킹 한 줄: 순위 메달, 영토 색, 이름·소속, 승수, 승률 막대, 점령·토벌 */
function RankRow({ entry, rank, showOutlaw }: { entry: RankEntry; rank: number; showOutlaw: boolean }) {
  const games = entry.wins + entry.losses;
  const rate = games > 0 ? Math.round((entry.wins / games) * 100) : 0;
  return (
    <li
      className={`flex list-none items-center gap-2 rounded-xl border px-2 py-1.5 ${
        entry.mine ? "border-[#c9852a] bg-[#fff1cf] shadow-[0_0_0_1px_#e7c26a]" : "border-[#8e7954]/35 bg-[#fffaf0]"
      }`}
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-black tabular-nums ${
          RANK_MEDAL[rank] ?? "bg-[#e5dac3] text-[#26352d]"
        }`}
      >
        {rank}
      </span>
      <span
        aria-hidden="true"
        className="h-7 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: territoryOwnerColor(entry.colorKey) }}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          <span className="truncate text-sm font-black text-slate-900">{entry.name}</span>
          {entry.mine ? <span className="shrink-0 rounded bg-[#263b31] px-1 text-[9px] font-black text-[#fff4d8]">나</span> : null}
          {entry.sub ? <span className="shrink-0 truncate text-[11px] font-bold text-slate-500">{entry.sub}</span> : null}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5">
          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#d1c5aa]" title={`승률 ${rate}%`}>
            <span className="block h-full rounded-full bg-[linear-gradient(90deg,#4f7a4a,#8fbf6a)]" style={{ width: `${rate}%` }} />
          </span>
          <span className="shrink-0 text-[10px] font-bold tabular-nums text-slate-500">
            {entry.wins}승 {entry.losses}패{games > 0 ? ` · ${rate}%` : ""}
          </span>
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end leading-tight">
        <span className="text-[11px] font-black text-[#7a5a1e]">점령 {entry.conquests}</span>
        {showOutlaw ? <span className="text-[10px] font-bold text-slate-500">토벌 {entry.outlawWins}</span> : null}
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
  stale_location: "최근 GPS 기록이 없습니다. 위치를 켜고 잠시 걸어주세요.",
  training_active: "이미 부하를 육성 중입니다.",
  training_failed: "부하 육성을 시작하지 못했습니다.",
  training_castle_required: "육성할 보유 성을 선택해 주세요.",
  training_castle_not_owned: "직접 보유한 성에서만 부하를 육성할 수 있습니다.",
  training_castle_unavailable: "현재 부하를 육성할 수 없는 성입니다. 활성화된 보유 성을 선택해 주세요.",
  funds: "금이 부족합니다.",
  limit: "축성 상한을 초과했습니다.",
  distance: "성과의 간격 조건을 만족하지 않습니다.",
  no_lord: "영주성이 없어 귀족성을 지을 수 없습니다.",
  class_ineligible: "평민 이상부터 부하를 육성할 수 있습니다.",
  capacity: "정원이 가득 찼습니다.",
  defense_full: "성벽 수비대가 가득 찼습니다. 다른 부대의 방어를 먼저 해제하세요.",
  not_garrisoned: "이 성에 주둔 중인 부대만 배치할 수 있습니다.",
  garrison_full: "주둔 정원이 가득 차 성 앞에서 대기합니다.",
  still_moving: "아직 성에 도착하지 않았습니다.",
  outlaw_busy: "다른 토벌에서 이 동물을 상대하고 있습니다.",
  outlaw_gone: "대상이 지도에서 사라졌습니다.",
  approach_expired: "토벌 대기가 끝났습니다. 대상을 다시 추적해 주세요.",
  location_stale: "영주의 현재 위치를 확인할 수 없습니다.",
  out_of_range: "너무 멉니다. 가까이 이동하세요.",
  stale_order: "이동 중 상태가 바뀌었습니다. 다시 시도하세요.",
  order_failed: "주문 등록에 실패했습니다. 다시 시도하세요.",
  already_member: "이미 소속된 성이 있습니다.",
  join_pending: "승인 대기 중입니다.",
  transfer_cooldown: "이적 쿨다운 중입니다.",
  cooldown: "공성 쿨다운 중입니다.",
  daily_cap: "오늘의 공성 상한을 썼습니다.",
  recall: "파견 반경을 벗어났습니다. 자동 귀환했습니다.",
  recall_dest: "목적지가 파견 반경(3km)을 벗어났습니다. 가까운 목적지를 선택해 주세요.",
  too_fast: "너무 빠릅니다. 천천히 이동하세요.",
  unit_full: "현재 계급에서 거느릴 수 있는 부하 수에 도달했습니다.",
  unit_dead: "사망한 부대입니다.",
  unit_garrisoned: "주둔 중입니다. 해제 후 조작하세요.",
  castle_not_found: "성을 찾을 수 없습니다.",
  castle_pending: "승인 대기 중인 성입니다.",
  own_castle_membership: "내 소유의 성에는 신하로 가입할 수 없습니다.",
  own_castle: "자기 성은 공격할 수 없습니다.",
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
  "joseon-sheet fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-[1200] mx-auto max-h-[min(64dvh,620px)] w-auto max-w-xl overflow-y-auto rounded-[20px] border border-[#a77b35]/75 bg-[#f2ead8] p-2 text-[#202821]";

const buttonPrimary =
  "joseon-command min-h-[33px] rounded-xl bg-[#263b31] px-4 py-1 text-sm font-black tracking-wide text-[#fff4d8] active:translate-y-0.5 active:bg-[#344a3d] disabled:opacity-40";
const buttonGhost =
  "joseon-button min-h-[33px] rounded-xl border border-[#8e7954]/55 bg-[#e5dac3] px-3 py-1 text-sm font-black tracking-wide text-[#26352d] active:translate-y-0.5 active:bg-[#d9c9a8] disabled:opacity-40";
const buttonOriginal =
  "joseon-tab min-h-[33px] rounded-[16px] border border-slate-300 bg-white px-4 py-1 text-sm font-black tracking-wide text-slate-700 active:translate-y-0.5 disabled:opacity-40";
const inputStyle =
  "min-h-[33px] w-full rounded-xl border border-[#8e7954]/50 bg-[#fffaf0] px-3 py-1 text-sm font-bold text-[#202821] outline-none focus:border-[#a77b35]";

type TerritoryActionIconName = "castle" | "unit" | "build" | "harvest";

function TerritoryActionIcon({ name }: { name: TerritoryActionIconName }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5 shrink-0"
    >
      {name === "castle" ? (
        <>
          <path d="M3 21h18M5 21V8h4V5h3v5h3V7h4v14" />
          <path d="M8 13h1m3 0h1m3 0h1M8 17h1m3 0h1m3 0h1M10 5V3h4v2" />
        </>
      ) : name === "unit" ? (
        <>
          <path d="M12 3 20 6v5c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6l8-3Z" />
          <circle cx="12" cy="9" r="2" />
          <path d="M8.5 16c.6-1.8 1.8-2.7 3.5-2.7s2.9.9 3.5 2.7" />
        </>
      ) : name === "build" ? (
        <>
          <path d="m14 6 4 4M4 20l9.5-9.5M11 5l2-2 6 6-2 2M3 21h8" />
          <path d="M15 13v8m-4-4h8" />
        </>
      ) : (
        <>
          <path d="M12 21V4m0 4c-3 0-5-1.5-5-4 3 0 5 1.5 5 4Zm0 4c3 0 5-1.5 5-4-3 0-5 1.5-5 4Zm0 4c-3 0-5-1.5-5-4 3 0 5 1.5 5 4Zm0 4c3 0 5-1.5 5-4-3 0-5 1.5-5 4Z" />
        </>
      )}
    </svg>
  );
}

export default function TerritoryUI(props: TerritoryUIProps) {
  const {
    dialog,
    openDialog,
    closeDialog,
    onUnitMarks,
    onArmyChange,
    onLordGarrisonChange,
    onVisibleWorkers,
    unitMarkerSelection,
    onUnitMarkerSelectionHandled,
    getMapCenter,
    onMoveTargetCenter,
    onMovePath,
    onMoveDestination,
    panToLocation,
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
  const sheet = dialog?.kind === "sheet" ? dialog.sheet : null;
  const openSheet = useCallback((sheet: TerritorySheet): void => openDialog({ kind: "sheet", sheet }), [openDialog]);
  const unitList = dialog?.kind === "sheet" && dialog.sheet === "units" ? dialog : undefined;
  const rosterScroll = useRef(new WeakMap<MapDialog, number>());
  const restoreRosterScroll = useCallback((node: HTMLDivElement | null): void => {
    if (node && unitList) node.scrollTop = rosterScroll.current.get(unitList) ?? 0;
  }, [unitList]);
  const [rankScope, setRankScope] = useState<"user" | "nation">("user");
  const [rankRows, setRankRows] = useState<{
    users: RankUserRow[];
    nations: RankNationRow[];
    meUser: { rank: number; row: RankUserRow } | null;
    meNation: { rank: number; row: RankNationRow } | null;
    myUserId: string | null;
    myNationId: string | null;
    seasonId: number | null;
  } | null>(null);
  const [rankLoading, setRankLoading] = useState(false);

  const refreshRank = useCallback(async (scope: "user" | "nation") => {
    setRankLoading(true);
    try {
      const data = await callApi<{
        rows: unknown[];
        seasonId?: number;
        myUserId?: string;
        myNationId?: string | null;
        me?: { rank: number; row: unknown } | null;
      }>(`/api/rankings?scope=${scope}&limit=20`);
      setRankRows((prev) => ({
        users: scope === "user" ? (data.rows as RankUserRow[]) : (prev?.users ?? []),
        nations: scope === "nation" ? (data.rows as RankNationRow[]) : (prev?.nations ?? []),
        meUser: scope === "user" ? ((data.me as { rank: number; row: RankUserRow } | null | undefined) ?? null) : (prev?.meUser ?? null),
        meNation:
          scope === "nation" ? ((data.me as { rank: number; row: RankNationRow } | null | undefined) ?? null) : (prev?.meNation ?? null),
        myUserId: data.myUserId ?? prev?.myUserId ?? null,
        myNationId: data.myNationId !== undefined ? data.myNationId : (prev?.myNationId ?? null),
        seasonId: data.seasonId ?? prev?.seasonId ?? null,
      }));
    } catch {
      setRankRows(
        (prev) =>
          prev ?? { users: [], nations: [], meUser: null, meNation: null, myUserId: null, myNationId: null, seasonId: null },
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
    Array<{ id: string; name: string; lat: number; lon: number; mine: false; moving: boolean; selected: false; moveTarget: { fromLat: number; fromLon: number; lat: number; lon: number; startedAt: number; endsAt: number; via: Array<{ lat: number; lon: number }> | null } | null }>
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
      }
    >
  >({});
  const [findingPathUnitId, setFindingPathUnitId] = useState<string | null>(null);
  // 길찾기 진행률 (다리 단위 — 장거리에서 멈춘 것처럼 보이지 않게).
  const [findingProgress, setFindingProgress] = useState<{ done: number; total: number } | null>(null);
  // 사용자가 이동중지를 눌렀는지 (조용한 중단 vs 오류 메시지 구분용).
  const stopRequestedRef = useRef<Set<string>>(new Set());
  // 길찾기 전체 시간 예산 (초과 시 풀린 앞부분까지만 부분 행군한다).
  const ROUTE_BUDGET_MS = 25000;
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
  const returningRef = useRef(false);
  const [buildName, setBuildName] = useState("");
  const [buildKind, setBuildKind] = useState<"lord" | "noble">("noble");
  const [buildHp, setBuildHp] = useState(2);
  const [myClass, setMyClass] = useState<string | null>(null);
  const lastMoveRef = useRef(0);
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
    try {
      const [own, others] = await Promise.all([
        callApi<{ cap: number; units: UnitInfo[]; lordGarrisonCastle: string | null; pendingReturns?: unknown }>("/api/units"),
        callApi<{ units?: unknown; workers?: VisibleWorker[]; serverNow?: number }>("/api/units/visible")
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
      const pending = Array.isArray(data.pendingReturns) ? data.pendingReturns.filter((id): id is string => typeof id === "string") : [];
      setPendingReturns((cur) => (cur.join(",") === pending.join(",") ? cur : pending));
      const nextUnits = Array.isArray(data.units) ? (data.units as UnitInfo[]) : [];
      if (typeof data.cap === "number") onArmyChange(armyCount(activeUnits(nextUnits).length, data.cap));
      const movingIds = movingUnitIdsRef.current;
      // 이동 애니메이션 중인 부대는 서버 스냅샷으로 로컬 위치를 덮어쓰지 않는다.
      if (movingIds.size === 0) {
        setUnits(nextUnits);
        unitsRef.current = nextUnits;
      } else {
        const serverById = new Map(nextUnits.map((unit) => [unit.id, unit]));
        const merged = unitsRef.current.map((unit) =>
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
      if (movingUnitIdsRef.current.size === 0) {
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
              ).slice(0, 2000)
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
          moveTarget: movingIds.has(unit.id) ? activeUnitRoutes.current.get(unit.id) ?? null : null,
        }));
      onUnitMarks([...ownMarks, ...otherMarks, ...toNeutralMarks(neutralUnitsRef.current)]);
    } catch {
      // 조회 실패 시 기존 목록 유지
    }
  }, [isDialogSelected, onArmyChange, onLordGarrisonChange, onUnitMarks, onVisibleWorkers]);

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
        flash(body?.message ?? "영주를 치료하지 못했습니다.");
        return;
      }
      flash(body.healed ? "영주의 부상을 치료했습니다. 다시 출전할 수 있습니다." : "영주는 부상 중이 아닙니다.");
      setCommandersNonce((n) => n + 1);
    } catch {
      flash("영주를 치료하지 못했습니다.");
    } finally {
      setHealingLord(false);
    }
  };
  const lordInjuredUntilRef = useRef<number | null>(null);
  // ── 영주성 내정: 상태 폴링(상황판·지도도 같은 값을 받음), 성 안 화면, 첫 영주성 세우기 안내 ──
  const [cityLoaded, setCityLoaded] = useState(false);
  const [nextOrder, setNextOrder] = useState("");
  const [enrolled, setEnrolled] = useState(false);
  const [recap, setRecap] = useState("");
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
      setRecap(receipt.messages.join(" · "));
      localStorage.setItem(key, String(receipt.at));
    } catch {}
  }, [receipt, props.guideKey]);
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
  const openCity = (office?: CityOffice, targetCastle?: string): void => {
    if (!office && cityLoaded && !cityHome && !ownedKeys.length && !props.council.snapshot?.nation) openDialog({ kind: "homePrompt" });
    else openDialog({ kind: "city", office, castleKey: targetCastle });
  };
  const firstCastleBuild = sheet === "build" && cityLoaded && !cityHome;
  const closeHomePrompt = (): void => closeDialog(firstCastleBuild ? "sheet" : "homePrompt");
  const startHomePlacement = (): void => {
    const name = homeName.trim() || defaultHomeName;
    props.onStartPlacement({
      name,
      kind: "lord",
      hp: 5,
      dong: (props.playerDongCode ?? props.dongCode ?? "").trim(),
      home: true,
    });
    closeHomePrompt();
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
        const kinds: readonly string[] = ["lord", "infantry", "archer", "cavalry", "mage"];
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

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/territory/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (cancelled || !data || typeof data !== "object") {
          return;
        }
        const klass = (data as { class?: unknown }).class;
        if (typeof klass === "string") {
          setMyClass(klass);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      workerRequestRef.current = null;
    };
  }, []);

  // 부대 조회는 이동 중이면 입력이 없어도 계속한다 (다른 조회는 2분 입력이 없으면 멈춘다).
  useEffect(() => pollActiveMap(refreshUnits, 15_000, true, "travel"), [refreshUnits]);

  // 훈련 중이면 별도 폴링 대신 가장 이른 훈련 완료 시각에 맞춰 1회 갱신한다.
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
        timerId = null;
        if (mapPollingActive("travel")) void refreshUnits();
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

  const CLASS_ORDER: Record<string, number> = {
    slave: 0,
    commoner: 1,
    knight: 2,
    noble: 3,
    lord: 4,
  };
  // 서버 규칙과 동일: 귀족성은 귀족 이상, 영주성은 평민 이상(창시 가능).
  // 계급 미확인(로딩 중) 상태에서는 막지 않고 서버가 최종 검증한다.
  const canBuildNoble = myClass === null || myClass === "noble" || myClass === "lord";
  const canBuildLord = myClass === null || (CLASS_ORDER[myClass] ?? -1) >= 1;

  useEffect(() => {
    if (myClass === null) {
      return;
    }
    if (buildKind === "noble" && !canBuildNoble && canBuildLord) {
      setBuildKind("lord");
    } else if (buildKind === "lord" && !canBuildLord && canBuildNoble) {
      setBuildKind("noble");
    }
  }, [myClass, buildKind, canBuildNoble, canBuildLord]);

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
          message: "다른 작업을 처리 중입니다. 잠시 후 다시 시도해 주세요.",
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
      ? (() => {
          const rad = Math.PI / 180;
          const dLat = (detail.lat - playerLoc.lat) * rad;
          const dLon = (detail.lon - playerLoc.lon) * rad;
          const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(playerLoc.lat * rad) *
              Math.cos(detail.lat * rad) *
              Math.sin(dLon / 2) *
              Math.sin(dLon / 2);
          return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
        })()
      : null;
  const canJoinHere = castleDistM !== null && castleDistM <= 100;
  const showMembershipActions = detail && !detail.myPending && showsCastleMembership(detail.kind, detail.owner, detail.isOwner);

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
      })) as { pending?: unknown };
      await refreshDetail(castleKey);
      await refreshUnits();
      return data.pending === true ? "승인 요청을 보냈습니다." : "이 성의 신하가 되었습니다.";
    });

  const doHarvest = (key?: string): Promise<void> =>
    runAction(async () => {
      const data = (await callApi<{
        harvested: { castleKey: string; yield: number }[];
        skipped: string[];
      }>("/api/territory/harvest", key ? { castleKey: key } : {})) as {
        harvested: { castleKey: string; yield: number }[];
      };
      const total = data.harvested.reduce((sum, h) => sum + h.yield, 0);
      if (castleKey) {
        await refreshDetail(castleKey);
      }
      await fetchCity();
      return data.harvested.length > 0
        ? `수확 +${total} (성 ${data.harvested.length}곳)`
        : "수확할 성이 없습니다.";
    });

  const doUnitAct = (
    unitId: string,
    action: "move" | "scout" | "siege" | "defend" | "join",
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
      if (action === "siege" && typeof data.hp === "number") {
        if (castleKey) {
          await refreshDetail(castleKey);
        }
        return data.razed === true
          ? "함락! 영주성이 무너졌습니다."
          : data.conquered === true
          ? "함락! 성을 차지했습니다."
          : `적중! HP ${String(data.hp)}`;
      }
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
      flash(`${castleName}에서 부하 육성을 시작했습니다. 30분 후 이 성에서 부대를 지휘합니다.`);
    } catch (error) {
      showActionDialog({ title: "부하 육성을 시작할 수 없습니다", message: messageOf(error) });
    } finally {
      setBusy(false);
    }
  };

  const moveSelectedToCenter = (): void => {
    if (!selectedUnit) {
      return;
    }
    // 조준점이 무법자·남의 부대·영주 위에 있으면 그 대상을 추적한다 (목적지가 대상을 따라간다).
    const lock = props.findTrackTargetAtCenter?.() ?? null;
    if (selectedUnit === LORD_UNIT_ID) {
      startChase(LORD_UNIT_ID, lock);
      void moveLordToCenter(lock ? { dest: { lat: lock.lat, lon: lock.lon } } : undefined);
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
    startChase(selectedUnit, lock);
    // 스피너를 먼저 그리고, 무거운 재병합·탐색은 페인트 이후에 시작한다.
    void moveUnitGradually(selectedUnit, unit.lat, unit.lon, center.lat, center.lon, center);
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
        const tpos = getPos?.(entry.targetId) ?? null;
        if (!tpos) {
          entry.misses += 1;
          if (entry.misses >= CHASE_GIVE_UP) {
            endChase(cid, `${entry.name}이(가) 보이지 않아 추적을 끝냈습니다.`);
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
      flash(`${req.name}을(를) 찾을 수 없습니다.`);
      return;
    }
    const now = Date.now();
    const candidates: Array<{ id: string; pos: { lat: number; lon: number } }> = [];
    const lordPos = props.getPlayerLocation();
    if (lordPos && !props.lordGarrisonCastle && !(lordInjuredUntilRef.current !== null && lordInjuredUntilRef.current > now)) {
      candidates.push({ id: LORD_UNIT_ID, pos: lordPos });
    }
    for (const u of unitsRef.current) {
      if (u.state !== "field" || (typeof u.injuredUntil === "number" && u.injuredUntil > now)) {
        continue;
      }
      candidates.push({ id: u.id, pos: { lat: u.lat, lon: u.lon } });
    }
    if (candidates.length === 0) {
      flash("출전할 수 있는 지휘관이 없습니다 (모두 부상·육성·주둔 중).");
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
    flash(`${label}이(가) ${req.name}에게 다가갑니다. ${ATTACK_RANGE_M}m 안에 들어가면 전투를 시작합니다.`);
  };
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
  /** 성에 도착했다고 보는 거리 (서버 공성 거리 150m보다 조금 안쪽) */
  const SIEGE_ARRIVE_M = 140;
  /** 공성 행군 한 건: 편성한 지휘관 모두가 성으로 간다. routing은 길찾기가 아직 안 끝난 지휘관 */
  interface SiegeMarch {
    req: SiegeMarchRequest;
    pos: { lat: number; lon: number };
    members: string[];
    lead: string;
    routing: Set<string>;
    issuedAt: number;
  }
  const siegeIntentRef = useRef(new Map<number, SiegeMarch>());
  const commanderMoving = (cid: string): boolean =>
    cid === LORD_UNIT_ID
      ? !!props.lordMoveTarget && props.lordMoveTarget.endsAt > Date.now()
      : movingUnitIdsRef.current.has(cid);
  const launchSiege = async (march: SiegeMarch, first: string): Promise<void> => {
    siegeIntentRef.current.delete(march.req.nonce);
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
    const slots = [leadSlot, ...req.slots.filter((id): id is string => !!id && id !== leadSlot)];
    const res = await startFieldBattle({
      slots,
      target: { type: "castle", castleKey: req.castleKey },
      requestId: crypto.randomUUID(),
      ...(lordArrivesAt ? { lordArrivesAt } : {}),
    });
    if (res.ok && res.battleId) {
      window.location.assign(`/battle/${encodeURIComponent(res.battleId)}`);
      return;
    }
    showActionDialog({
      title: `${req.name} 공성`,
      message: res.code === "too_far" ? `성 가까이 가지 못해 공성을 시작하지 못했습니다. ${res.message}` : res.message,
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
          if (result === "fail") flash(`영주가 ${march.req.name}까지 가는 길을 찾지 못했습니다.`);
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
        if (props.lordGarrisonCastle && !released.has(cid)) {
          skipped.push("영주");
          return false;
        }
        return true;
      }
      const unit = unitsRef.current.find((u) => u.id === cid);
      if (!unit || (unit.state !== "field" && !released.has(cid))) {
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
      if (old.members.some((m) => members.includes(m))) siegeIntentRef.current.delete(nonce);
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
    showMovementPanel(lead);
    for (const cid of members) marchCommander(march, cid);
    const names = members.map((cid) =>
      cid === LORD_UNIT_ID ? "영주" : (unitsRef.current.find((u) => u.id === cid)?.name ?? "부대"),
    );
    flash(
      `${names.join(", ")}이(가) ${req.name}(으)로 행군합니다. 먼저 도착한 부대가 공성전을 시작하고, 뒤따르는 부대는 도착하는 대로 전장에 합류합니다.` +
        (skipped.length ? ` (${skipped.join(", ")}: 행군 불가)` : ""),
    );
  };
  const siegeCheckRef = useRef<() => void>(() => {});
  useEffect(() => {
    siegeCheckRef.current = (): void => {
      const now = Date.now();
      for (const march of [...siegeIntentRef.current.values()]) {
        if (march.routing.size > 0 || now - march.issuedAt <= SIEGE_SETTLE_MS) continue;
        // 성 앞에 도착해 멈춘 지휘관이 있으면 그 지휘관이 바로 전투를 연다
        const arrived = march.members.filter((cid) => {
          if (commanderMoving(cid)) return false;
          const at = commanderPos(cid);
          return !!at && meterDist(at, march.pos) <= SIEGE_ARRIVE_M;
        });
        if (arrived.length) {
          void launchSiege(march, arrived.includes(march.lead) ? march.lead : arrived[0]!);
          continue;
        }
        // 아무도 성 앞에 닿지 못하고 모두 멈췄으면 선두로 시도한다 (서버가 거리를 알려 준다)
        if (march.members.some((cid) => commanderMoving(cid))) continue;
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
  /** "ok" 새 이동 등록, "fail" 길찾기 실패, "skip" 다른 작업 중이라 건너뜀 */
  const moveLordToCenter = async (
    opts?: { dest?: { lat: number; lon: number }; quiet?: boolean; returnCastleKey?: string },
  ): Promise<"ok" | "fail" | "skip"> => {
    if (props.lordGarrisonCastle) return "skip";
    const quiet = opts?.quiet === true;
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
        flash(`목적지가 길에서 벗어나 가장 가까운 길로 보정했습니다 (${km})`);
      }
      const toLat = snapped?.lat ?? center.lat;
      const toLon = snapped?.lon ?? center.lon;
      const kx = 111320 * Math.cos((startLat * Math.PI) / 180);
      const distM = Math.hypot((toLon - startLon) * kx, (toLat - startLat) * 110540);
      if (distM < 1) {
        props.onLordMoveOrder?.({
          returnCastleKey: opts?.returnCastleKey,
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
      // 부대와 동일한 클라이언트 길찾기 (이동가능영역 그래프).
      let path: Array<{ lat: number; lon: number }> | null = null;
      try {
        const deadlineMs = Date.now() + Math.min(ROUTE_BUDGET_MS, 8000);
        const found = await findWalkablePathRecursive(startLat, startLon, toLat, toLon, 8000, deadlineMs);
        if (found && found.length >= 2) {
          const smoothed = smoothPathLatLon(found);
          const trimmed = removePathLoops(smoothed.length >= 2 ? smoothed : found);
          if (trimmed.length >= 2) {
            path = trimmed;
          }
        }
      } catch {
        path = null;
      }
      if (!path && distM > 20000) {
        try {
          const routed = (await callApi<{
            path?: Array<{ lat?: unknown; lon?: unknown }>;
            reason?: unknown;
            totalMs?: unknown;
          }>("/api/route", {
            fromLat: startLat,
            fromLon: startLon,
            toLat,
            toLon,
          })) as { path?: Array<{ lat?: unknown; lon?: unknown }> };
          if (Array.isArray(routed.path)) {
            const pts = routed.path.flatMap((p) => {
              const plat = typeof p?.lat === "number" ? p.lat : Number(p?.lat);
              const plon = typeof p?.lon === "number" ? p.lon : Number(p?.lon);
              return Number.isFinite(plat) && Number.isFinite(plon) ? [{ lat: plat, lon: plon }] : [];
            });
            const trimmed = removePathLoops(pts);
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
          message: "길이 막혔습니다. 이동가능 영역으로 연결된 목적지를 선택해 주세요.",
        });
        return "fail";
      }
      const startedAt = Date.now();
      const order: UnitMoveTarget = {
        returnCastleKey: opts?.returnCastleKey,
        fromLat: startLat,
        fromLon: startLon,
        lat: toLat,
        lon: toLon,
        startedAt,
        endsAt: startedAt,
        via: null,
        path,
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
      const durationMs = unitTravelMs(totalLen);
      order.endsAt = startedAt + durationMs;
      props.onLordMoveOrder?.(order);
      publishRouteLive(LORD_UNIT_ID, line, { lat: toLat, lon: toLon }, true);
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
  }): Promise<{ ok: boolean; endLat: number; endLon: number; partial: boolean }> => {
    const { unitId, fromLat, fromLon, destLat, destLon, via, tripStartedAt, register, strictEnd = false, displayDest, legLabel, budgetMs, presetPath } = args;
    const routeBudgetMs = budgetMs ?? ROUTE_BUDGET_MS;
    const fail = { ok: false, endLat: fromLat, endLon: fromLon, partial: false };
    // 서버 주문 시각 (등록 후 서버 응답으로 확정 — 애니메이션·진행률 기준).
    let orderStartedAt = tripStartedAt;
    let orderEndsAt = tripStartedAt;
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
          if (!snapped) {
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
        const seg = await findWalkablePathRecursive(a.lat, a.lon, b.lat, b.lon, 8000, deadlineMs);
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
                    "장거리라 경로 계산이 길어지고 있습니다. 이동가능영역 데이터는 저장되어 다음 시도가 빨라지니 잠시 후 다시 시도해 주세요.",
                }
              : {
                  title: "부대를 이동할 수 없습니다",
                  message: "길이 막혔습니다. 이동가능 영역으로 연결된 목적지를 선택해 주세요.",
                },
          );
        }
        return fail;
      }
      if (partial && !strictEnd) {
        showActionDialog({
          title: "갈 수 있는 곳까지만 이동합니다",
          message: "목적지까지 연결된 길이 없어 이동가능한 마지막 지점에서 멈춥니다.",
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
    const smoothed = smoothPathLatLon(full);
    if (smoothed.length === 0 || !movingUnitIdsRef.current.has(unitId)) {
      if (movingUnitIdsRef.current.has(unitId) || !stopRequestedRef.current.has(unitId)) {
        showActionDialog({
          title: "부대를 이동할 수 없습니다",
          message: "길이 막혔습니다. 이동가능 영역으로 연결된 목적지를 선택해 주세요.",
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
    const finalPath: Array<{ lat: number; lon: number }> = [];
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
    totalEst = unitTravelMs(totalLen);
    setMoveProgressMap((prev) => ({
      ...prev,
      [unitId]: {
        startedAt: tripStartedAt,
        durationMs: totalEst,
        destLat: marchDestLat,
        destLon: marchDestLon,
        ...(legLabel ? { legLabel } : null),
        ...(displayDest ? { finalLat: displayDest.lat, finalLon: displayDest.lon } : null),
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
          path: orderPath,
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
          | { startedAt?: unknown; endsAt?: unknown }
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
      } catch (error) {
        await refreshUnits();
        showActionDialog({ title: "부대 이동을 시작할 수 없습니다", message: messageOf(error) });
        return fail;
      }
    }
    // 빨간 목적지 마커는 최종 목적지에 고정한다 (청크 끝이 아님).
    publishRouteLive(unitId, finalPath, displayDest ? { ...displayDest } : { lat: marchDestLat, lon: marchDestLon }, register);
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
    if (moveTasks.current.has(unitId)) {
      return;
    }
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
        flash(`목적지가 길에서 벗어나 가장 가까운 길로 보정했습니다 (${km})`);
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
      if (distM > 20000) {
        try {
          const routed = (await callApi<{
            path?: Array<{ lat?: unknown; lon?: unknown }>;
            reason?: unknown;
            totalMs?: unknown;
          }>("/api/route", {
            fromLat,
            fromLon,
            toLat,
            toLon,
          })) as {
            path?: Array<{ lat?: unknown; lon?: unknown }>;
            reason?: unknown;
            totalMs?: unknown;
          };
          console.debug(
            "[walkable] server route",
            typeof routed.reason === "string" ? routed.reason : "ok",
            typeof routed.totalMs === "number" ? `${routed.totalMs}ms` : "",
          );
          const pts = Array.isArray(routed.path)
            ? routed.path.filter(
              (pt): pt is { lat: number; lon: number } =>
                !!pt &&
                typeof pt.lat === "number" &&
                typeof pt.lon === "number" &&
                Number.isFinite(pt.lat) &&
                Number.isFinite(pt.lon),
            )
            : [];
          if (pts.length >= 2) {
            presetPath = pts;
            console.debug("[walkable] preset pts", pts.length);
          }
        } catch {
          presetPath = undefined;
        }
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
    };
    activeUnitRoutes.current.set(unitId, orderLike);
    setMoveProgressMap((prev) => ({
      ...prev,
      [unitId]: {
        startedAt: progressStartedAt,
        durationMs: progressDurationMs,
        destLat,
        destLon,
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
        message: unit?.state === "garrisoned" ? "주둔 중인 부대는 먼저 주둔을 해제해야 이동할 수 있습니다." : "현재 이동 가능한 부대가 아닙니다.",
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

  const stationUnit = async (unitId: string, key: string, mode: "in" | "out" = "in"): Promise<void> => {
    const isLord = unitId === LORD_UNIT_ID;
    try {
      const result = await callApi<{ lat: number; lon: number; lordGarrisonCastle: string | null }>("/api/units/garrison", {
        castleKey: key, unitId: isLord ? "lord" : unitId, mode,
        ...(isLord && mode === "in" ? props.getPlayerLocation() : {}),
      });
      if (isLord) {
        props.onLordSetBase?.({ lat: result.lat, lon: result.lon });
        onLordGarrisonChange(result.lordGarrisonCastle);
      }
      flash(mode === "in" ? "영주성에 도착해 주둔합니다." : "성 밖으로 출성했습니다.");
    } catch (error) {
      flash(messageOf(error));
    } finally {
      await refreshUnits();
    }
  };

  const returnToCastle = async (unitId: string): Promise<void> => {
    if (!cityHome || busy) return;
    const isLord = unitId === LORD_UNIT_ID;
    if (!isLord && unitsRef.current.find((unit) => unit.id === unitId)?.state !== "field") return;
    const activeRoute = isLord ? props.lordMoveTarget : activeUnitRoutes.current.get(unitId);
    if (!isLord && moveTasks.current.has(unitId) && !activeRoute) {
      flash("이동 경로를 확인 중입니다. 잠시 후 다시 시도해 주세요.");
      return;
    }
    endChase(unitId);
    attackIntentRef.current.delete(unitId);
    const pos = commanderPos(unitId);
    if (!pos) {
      flash("현재 위치를 확인할 수 없습니다.");
      return;
    }
    if (activeRoute?.returnCastleKey === cityHome.castleKey && activeRoute.endsAt > Date.now()) {
      flash("이미 영주성으로 이동 중입니다.");
      return;
    }
    if (!activeRoute && meterDist(pos, cityHome) < 1) {
      await stationUnit(unitId, cityHome.castleKey);
      return;
    }
    if (unitList) showMovementPanel(unitId, unitList);
    if (isLord) {
      if (activeRoute) stopLordMovement();
      await moveLordToCenter({ dest: cityHome, returnCastleKey: cityHome.castleKey });
      return;
    }
    if (movingUnitIdsRef.current.has(unitId)) {
      setBusy(true);
      try {
        if (!(await stopUnitMovement(unitId))) return;
      } finally {
        setBusy(false);
      }
    }
    const from = commanderPos(unitId);
    if (!from) return;
    await moveUnitGradually(unitId, from.lat, from.lon, cityHome.lat, cityHome.lon, cityHome, false, cityHome.castleKey);
  };

  // 전투에서 진 지휘관은 지도에 돌아오면 자동으로 영주성까지 귀환 행군한다
  const returnToCastleRef = useRef(returnToCastle);
  useEffect(() => {
    returnToCastleRef.current = returnToCastle;
  });
  useEffect(() => {
    if (!pendingReturns.length || !cityHome || busy || returningRef.current) return;
    returningRef.current = true;
    const ids = pendingReturns;
    void (async () => {
      try {
        flash("전투에서 진 부대가 성으로 귀환합니다.");
        for (const id of ids) {
          await returnToCastleRef.current(id);
        }
        await callApi("/api/units/returns", { ids });
        setPendingReturns((cur) => cur.filter((id) => !ids.includes(id)));
      } catch {
        // 다음 부대 목록 갱신 때 다시 시도한다
      } finally {
        returningRef.current = false;
      }
    })();
  }, [pendingReturns, cityHome, busy, flash]);

  const returnButton = (unitId: string): React.ReactNode => cityHome && (
    <button
      type="button"
      disabled={busy || findingPathUnitId === unitId}
      onClick={() => void returnToCastle(unitId)}
      className={`${buttonGhost} shrink-0`}
    >
      성으로 귀환
    </button>
  );
  const sortieButton = (id: string, key: string): React.ReactNode => (
    <button type="button" disabled={busy} onClick={() => void stationUnit(id, key, "out")} className={buttonPrimary}>출성</button>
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
      : Math.min(100, Math.max(0, (1 - trainingRemainingMs / UNIT_TRAINING_DURATION_MS) * 100));
  const trainingSecondsRemaining =
    trainingRemainingMs === null ? null : Math.ceil(trainingRemainingMs / 1000);
  const trainingCountdownLabel =
    trainingSecondsRemaining === null
      ? "남은 시간 확인 중"
      : trainingSecondsRemaining === 0
        ? "완료 처리 중"
        : `${Math.floor(trainingSecondsRemaining / 60)}:${String(trainingSecondsRemaining % 60).padStart(2, "0")} 남음`;

  // 선택된 부대의 이동 진행률 (동시 이동 가능하므로 부대별 map에서 조회).
  const selectedMoveProgress =
    selectedUnit !== null ? moveProgressMap[selectedUnit] : undefined;
  const movingUnitName = selectedMoveProgress
    ? units.find((unit) => unit.id === selectedUnit)?.name ?? "부대"
    : null;
  // 유효 분모: 저장된 추정치와 (경과 + 현 위치→목적지 직선 잔여) 중 큰 값.
  // 직선 잔여가 0이 되기 전에는 100%가 될 수 없어, 도착 전 100% 고착이 생기지 않는다.
  const effectiveMoveDurationMs = (
    unitId: string,
    progress: { startedAt: number; durationMs: number; destLat: number; destLon: number },
    nowMs: number,
  ): number => {
    const elapsed = Math.max(0, nowMs - progress.startedAt);
    const unit = unitsRef.current.find((item) => item.id === unitId);
    if (!unit) {
      return progress.durationMs;
    }
    const kx = 111320 * Math.cos((unit.lat * Math.PI) / 180);
    const straightRemainMs =
      (Math.hypot(
        (progress.destLon - unit.lon) * kx,
        (progress.destLat - unit.lat) * 110540,
      ) / UNIT_SPEED_MPS) * 1000;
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
    const remainSec = Math.max(0, Math.ceil((lordTarget.endsAt - Date.now()) / 1000));
    return `${Math.floor(remainSec / 60)}:${String(remainSec % 60).padStart(2, "0")}`;
  })();
  // 이동 목표 지정 중 지도 중앙까지의 거리를 마커 아래에 표시한다.
  const [targetCenter, setTargetCenter] = useState<{ lat: number; lon: number } | null>(null);
  // 조준점 위의 추적 대상 (있으면 목적지가 그 대상을 따라간다).
  const [aimLock, setAimLock] = useState<TrackTarget | null>(null);
  const { findTrackTargetAtCenter } = props;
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
      const lock = findTrackTargetAtCenter?.() ?? null;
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
    !movingUnitIds.includes(selectedUnit) &&
    findingPathUnitId !== selectedUnit &&
    !(selectedUnit === LORD_UNIT_ID && lordActive);
  const aimOriginLat = aimPicking ? (aimOrigin?.lat ?? null) : null;
  const aimOriginLon = aimPicking ? (aimOrigin?.lon ?? null) : null;
  const { onMoveAimOrigin } = props;
  useEffect(() => {
    onMoveAimOrigin?.(aimOriginLat !== null && aimOriginLon !== null ? { lat: aimOriginLat, lon: aimOriginLon } : null);
  }, [aimOriginLat, aimOriginLon, onMoveAimOrigin]);
  useEffect(() => () => onMoveAimOrigin?.(null), [onMoveAimOrigin]);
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
    return aimLock ? `${aimLock.name} 추적 · 직선 ${formatTargetDistance(distM)}` : `직선 ${formatTargetDistance(distM)}`;
  })();
  const moveCountdownLabelFor = (unitId: string): string => {
    const progress = moveProgressMap[unitId];
    if (!progress || moveNow === null) {
      return "도착 시간 확인 중";
    }
    const effDuration = effectiveMoveDurationMs(unitId, progress, moveNow);
    const remaining = Math.max(0, effDuration - Math.max(0, moveNow - progress.startedAt));
    const seconds = Math.ceil(remaining / 1000);
    if (seconds === 0) {
      return "도착 처리 중";
    }
    if (seconds >= 3600) {
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      return `${hours}시간 ${minutes}분 후 도착`;
    }
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} 후 도착`;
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
    <label className="my-2 flex items-center gap-2 text-sm font-bold">보유 성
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
  if (props.choosingStart || dialog?.kind === "worker" || dialog?.kind === "marker" || dialog?.kind === "settings" || dialog?.kind === "start" ||
      dialog?.kind === "outlawFormation" || dialog?.kind === "castleFormation" || dialog?.kind === "battle") {
    return null;
  }

  return (
    <>
      {!dialog && recap && <aside role="status" className="joseon-sheet fixed right-3 top-24 z-[1100] max-w-xs p-2 text-sm">
        <strong>영지 소식</strong><p>{recap}</p><button type="button" className="underline" onClick={() => setRecap("")}>확인</button>
      </aside>}
      {!dialog && !props.placingCastle && cityLoaded && props.workerCity && (cityHome || props.firstLord !== null) && (enrolled || nextOrder === "gather" || (!cityHome && !props.firstLord)) &&
        (!cityHome || (!props.workerCity.state.gatheredBefore && availableGatherWorkers(props.workerCity.state, serverNow()).length > 0)) && (
        <FirstOrders key={cityHome ? "gather" : props.firstLord ? "sortie" : "castle"} scope={props.guideKey}
          stage={cityHome ? "gather" : props.firstLord && (props.workerCity.state.assigned.lord?.infantry ?? 0) > 0 && !props.lordGarrisonCastle && (lordInjuredUntilRef.current ?? 0) <= Date.now() ? "sortie" : "castle"}
          requested={nextOrder === "gather"} troops={props.workerCity.state.assigned.lord?.infantry ?? 0}
          origin={cityHome ? () => cityHome : props.getPlayerLocation}
          boars={neutralUnits.filter(u => outlawTierForId(u.id) === 1)}
          used={props.workerCity.state.nodeUsed} occupied={props.workerCity.state.gathers.map(g => g.nodeId)}
          onCastle={() => openDialog({ kind: "homePrompt" })}
          onHunt={id => {
            const pos = props.getTrackTargetPosition?.(`neutral-${id}`);
            if (pos) panToLocation(pos.lat, pos.lon);
            beginAttackApproach({ target: { type: "outlaw", wildId: id }, trackId: `neutral-${id}`, name: OUTLAW_TIER_LABEL[1], nonce: Date.now(), firstSortie: true });
          }}
          onGather={node => {
            setNextOrder("");
            panToLocation(node.lat, node.lon);
            openDialog({ kind: "marker", panel: { title: `${RESOURCE_LABEL[node.kind]} 자원지`, lat: node.lat, lon: node.lon,
              resourceNodeId: node.id, lines: [`채집 가능 · ${node.mine?.available ?? Math.max(0,node.amount - (props.workerCity?.state.nodeUsed[node.id] ?? 0))}`] } });
          }} />
      )}
      {!dialog && props.council.snapshot?.declarations.some(d => d.status === "pending" && d.consent === null) && (
        <button type="button" className={`${buttonPrimary} fixed bottom-28 left-3 z-[1101] border border-[#bc9957]`} onClick={() => openCity("keep")}>
          국가 선포 동의 요청
        </button>
      )}
      {notice ? (
        <div className="fixed left-1/2 top-4 z-[1300] w-max max-w-[90vw] -translate-x-1/2 rounded-[16px] bg-slate-900/95 px-4 py-1.5 text-center text-sm font-black text-white">
          {notice}
        </div>
      ) : null}

      {actionDialog ? (
        <div className="fixed inset-0 z-[1400] flex items-center justify-center bg-[#101713]/70 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="territory-action-dialog-title"
            aria-describedby="territory-action-dialog-message"
            className="joseon-sheet w-full max-w-sm rounded-2xl border border-[#a77b35] bg-[#f2ead8] p-4 text-[#202821]"
          >
            <h2 id="territory-action-dialog-title" className="text-base font-black">
              {actionDialog.title}
            </h2>
            <p id="territory-action-dialog-message" className="mt-1.5 text-sm leading-6 text-[#4c554d]">
              {actionDialog.message}
            </p>
            <button
              type="button"
              autoFocus
              onClick={() => closeDialog("action")}
              className={`${buttonPrimary} mt-3 w-full`}
            >
              확인
            </button>
          </section>
        </div>
      ) : null}

      {scoutResult ? (
        <div className="fixed inset-0 z-[1400] flex items-center justify-center bg-[#101713]/70 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="territory-scout-dialog-title"
            className="joseon-sheet w-full max-w-sm rounded-2xl border border-[#a77b35] bg-[#f2ead8] p-4 text-[#202821]"
          >
            <h2 id="territory-scout-dialog-title" className="text-base font-black">
              {scoutResult.unitName} 정찰 결과
            </h2>
            {scoutResult.castles.length === 0 ? (
              <p className="mt-1.5 text-sm leading-6 text-[#4c554d]">
                500m 안에 성이 없습니다.
              </p>
            ) : (
              <ul className="mt-1.5 flex max-h-64 flex-col gap-1.5 overflow-y-auto">
                {scoutResult.castles.map((c) => (
                  <li
                    key={c.castleKey}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[#8e7954]/35 bg-[#fffaf0] px-3 py-1.5"
                  >
                    <span className="truncate text-sm font-black text-slate-900">
                      {c.name}
                      {c.mine ? <span className="ml-1 text-xs font-bold text-[#526c49]">(내 성)</span> : null}
                    </span>
                    <span className="shrink-0 text-xs font-bold tabular-nums text-slate-500">
                      {c.distance >= 0 ? `${c.distance}m` : c.castleKey}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <button
              type="button"
              autoFocus
              onClick={() => closeDialog("scout")}
              className={`${buttonPrimary} mt-3 w-full`}
            >
              확인
            </button>
          </section>
        </div>
      ) : null}

      {sheet === "move" && selectedUnit ? (
        <>
          {!isSelectedUnitMoving && !isFindingPath && !(isLordSelected && lordActive) ? (
            <div className="pointer-events-none fixed left-1/2 top-1/2 z-[1300] -translate-x-1/2 -translate-y-1/2" aria-hidden="true">
              <div className="unit-target-center-pin" />
              {targetDistanceLabel ? (
                <div className={`absolute bottom-full left-1/2 mb-2 -translate-x-1/2 whitespace-nowrap rounded-lg border bg-slate-900/85 px-2 py-0.5 text-xs font-bold tabular-nums shadow-[0_2px_6px_rgba(0,0,0,0.45)] ${aimLock ? "border-yellow-300 text-yellow-200" : "border-red-400/70 text-white"}`}>
                  {targetDistanceLabel}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="joseon-sheet fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-[1200] mx-auto w-auto max-w-xl rounded-[20px] border border-[#a77b35]/75 bg-[#f2ead8] p-2 text-[#202821]" role="dialog" aria-modal="false" aria-labelledby="unit-movement-title">
            <div className="mb-1 flex items-center justify-between gap-2">
              <div>
                <p id="unit-movement-title" className="text-base font-black text-slate-900">{isLordSelected ? `${props.council.title} 이동` : "부대 이동"}</p>
                {!isSelectedUnitMoving && !isLordSelected ? (
                  <p className="text-xs font-bold text-slate-600">{isLordSelected ? `${props.council.title} (나)` : units.find((unit) => unit.id === selectedUnit)?.name ?? "부대"}</p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {isLordSelected
                  ? (() => {
                    const loc = props.getPlayerLocation();
                    if (!loc || isLocationVisible(loc.lat, loc.lon)) {
                      return null;
                    }
                    return (
                      <button
                        type="button"
                        onClick={() => panToLocation(loc.lat, loc.lon)}
                        className={buttonGhost}
                      >
                        내 위치로
                      </button>
                    );
                  })()
                  : null}
                {(() => {
                  void unitOffscreenTick;
                  const unit = units.find((item) => item.id === selectedUnit);
                  if (!unit || isLocationVisible(unit.lat, unit.lon)) {
                    return null;
                  }
                  return (
                    <button
                      type="button"
                      onClick={() => panToLocation(unit.lat, unit.lon)}
                      className={buttonGhost}
                    >
                      부대 위치로
                    </button>
                  );
                })()}
                <button type="button" onClick={() => closeDialog("sheet")} className={buttonGhost}>닫기</button>
              </div>
            </div>
            {selectedUnit ? (
              <CommanderInfoCard
                key={selectedUnit}
                commanderId={isLordSelected ? "lord" : selectedUnit}
                lordCharacter={props.selectedCharacter}
                lordClass={props.council.title}
                moving={isLordSelected ? lordActive : isSelectedUnitMoving}
                refreshKey={(props.neutralRefreshNonce ?? 0) + commandersNonce * 100000}
              />
            ) : null}
            {isLordSelected && lordActive ? (
              <div aria-live="polite" className="text-xs font-bold text-[#354b3c]">
                <p className="mb-1 truncate">
                  {chaseNames[LORD_UNIT_ID] ? `${chaseNames[LORD_UNIT_ID]} 추적 중` : "영주 이동 중"} ·{" "}
                  <span className="tabular-nums">{lordCountdownLabel}</span>
                </p>
                <div
                  role="progressbar"
                  aria-label="영주 이동 진행도"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(lordProgressPct)}
                  className="relative h-5 overflow-hidden rounded-full bg-[#d1c5aa]"
                >
                  <div
                    className="h-full rounded-full bg-[#526c49] transition-[width] duration-500 ease-linear"
                    style={{ width: `${lordProgressPct}%` }}
                  />
                  <span className="absolute inset-0 flex items-center justify-center text-[11px] font-black tabular-nums text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.65)]">
                    {Math.floor(lordProgressPct)}%
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    endChase(LORD_UNIT_ID);
                    stopLordMovement();
                  }}
                  className={`${buttonGhost} mt-1 w-full`}
                >
                  이동 중지
                </button>
              </div>
            ) : isFindingPath ? (
              <div aria-live="polite" className="flex items-center justify-center gap-2 py-1 text-sm font-bold text-[#354b3c]">
                <span
                  aria-hidden="true"
                  className="inline-block h-5 w-5 animate-spin rounded-full border-[3px] border-[#526c49]/30 border-t-[#526c49]"
                />
                <p>길 찾는 중{findingProgress ? ` (다리 ${findingProgress.done}/${findingProgress.total})` : ""}…</p>
              </div>
            ) : isSelectedUnitMoving ? (
              <div aria-live="polite" className="text-xs font-bold text-[#354b3c]">
                <p className="mb-1 truncate">
                  {movingUnitName ?? "부대"} {selectedUnit && chaseNames[selectedUnit] ? `${chaseNames[selectedUnit]} 추적 중` : "이동 중"}{selectedMoveProgress?.legLabel ? ` · ${selectedMoveProgress.legLabel}` : ""} ·{" "}
                  <span className="tabular-nums">{moveCountdownLabel}</span>
                </p>
                <div
                  role="progressbar"
                  aria-label="부대 이동 진행도"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(moveProgressPct)}
                  className="relative h-5 overflow-hidden rounded-full bg-[#d1c5aa]"
                >
                  <div
                    className="h-full rounded-full bg-[#526c49] transition-[width] duration-500 ease-linear"
                    style={{ width: `${moveProgressPct}%` }}
                  />
                  <span className="absolute inset-0 flex items-center justify-center text-[11px] font-black tabular-nums text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.65)]">
                    {Math.floor(moveProgressPct)}%
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedUnit) {
                      endChase(selectedUnit);
                      void stopUnitMovement(selectedUnit);
                    }
                  }}
                  className={`${buttonGhost} mt-1 w-full`}
                >
                  이동 중지
                </button>
              </div>
            ) : (
              <>
                {selectedUnit && chaseNames[selectedUnit] ? (
                  <div className="mb-1.5 flex items-center justify-between gap-2 rounded-lg bg-yellow-100 px-2 py-1 text-xs font-bold text-yellow-900">
                    <span className="truncate">{chaseNames[selectedUnit]} 곁에서 추적 중 (대상이 움직이면 따라갑니다)</span>
                    <button type="button" onClick={() => endChase(selectedUnit)} className="shrink-0 underline">
                      추적 해제
                    </button>
                  </div>
                ) : null}
                <p className="mb-1.5 text-sm text-slate-700">
                  {aimLock
                    ? `${aimLock.name}에 조준했습니다. 이동하면 목적지가 대상을 따라갑니다.`
                    : "지도를 움직여 화면 중앙에 목적지를 맞춘 뒤 이동을 누르세요. 무법자·상대 부대·영주에 맞추면 추적합니다."}
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={moveSelectedToCenter}
                    disabled={busy}
                    className={buttonPrimary}
                  >
                    {aimLock ? "추적 이동" : "여기로 이동"}
                  </button>
                  <button type="button" onClick={() => closeDialog("sheet")} className={buttonGhost}>
                    취소
                  </button>
                </div>
              </>
            )}
            {selectedUnit && <div className="mt-1.5 grid">{returnButton(selectedUnit)}</div>}
          </div>
        </>
      ) : sheet !== null || castleKey || props.placingCastle ? null : (
        <div className="joseon-dock fixed bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] left-3 right-20 z-[1100] mx-auto grid w-auto max-w-md grid-cols-4 gap-1 whitespace-nowrap rounded-2xl [&>button]:px-0.5 max-sm:[&>button]:gap-0.5 max-sm:[&_svg]:size-4 border border-[#b9995d]/75 bg-[#14201f]/95 p-1.5">
          <button type="button" onClick={() => openCity()} className={`${buttonOriginal} flex items-center justify-center gap-2`}>
            <TerritoryActionIcon name="castle" /> 내 성
          </button>
          <button type="button" aria-label="새 성 축성" title="새 성 축성"
            onClick={() => openSheet("build")} className={`${buttonOriginal} flex items-center justify-center gap-2`}>
            <TerritoryActionIcon name="build" /> 축성
          </button>
          <button
            type="button"
            onClick={() => {
              void refreshUnits();
              openSheet("units");
            }}
            className={`${buttonOriginal} flex items-center justify-center gap-2`}
          >
            <TerritoryActionIcon name="unit" />
            부대
          </button>
          <button
            type="button"
            onClick={() => {
              setRankScope("user");
              void refreshRank("user");
              openSheet("rank");
            }}
            className={`${buttonOriginal} flex items-center justify-center gap-2`}
          >
            랭킹
          </button>
        </div>
      )}

      <div className="joseon-side-actions fixed bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] right-3 z-[1100] flex w-[4.25rem] flex-col gap-1.5">
        <button
          type="button"
          disabled={healingLord}
          onClick={() => void healLord()}
          title="영주 부상을 바로 치료합니다"
          className={`${buttonGhost} w-full px-1 text-xs leading-tight disabled:opacity-50`}
        >
          {healingLord ? "치료 중…" : "영주 치료"}
        </button>
        {props.territoryStart ? (
          <button
            type="button"
            onClick={() => {
              if (props.territoryStart) {
                panToLocation(props.territoryStart.lat, props.territoryStart.lon);
              }
            }}
            title={`${props.territoryStart.sido} ${props.territoryStart.sigungu} ${props.territoryStart.dong}`}
            className={`${buttonGhost} w-full px-1 text-xs`}
          >
            시작지점
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void props.onExit()}
          className="min-h-[33px] w-full rounded-xl bg-[#7a342b] px-1 py-1 text-xs font-black tracking-wide text-[#fff4d8] active:translate-y-0.5 active:bg-[#8c4034]"
        >
          나가기
        </button>
      </div>

      {dialog?.kind === "city" && (
        <CityView open patrol={patrol} initialOffice={dialog.office} notice={notice}
          onClose={() => closeDialog("city")} onReinforce={props.onReinforce}
          recruitEndsAt={trainingUnit?.trainingCompleteAt ?? null}
          recruits={units.flatMap((unit) => unit.state === "training" && typeof unit.trainingCompleteAt === "number"
            ? [{ id: unit.id, name: unit.name, endsAt: unit.trainingCompleteAt }] : [])}
          onRecruitFinished={refreshUnits}
          keepFooter={<NationCouncil key={castleKey} council={props.council}
            castleKey={detail?.castleKey === castleKey && detail?.isOwner && detail.status === "active" ? detail.castleKey : null} />}
          offices={{
            wall: <>
              {castleSelector}
              {detail?.isOwner && castleKey && <section className="my-3 space-y-2" aria-label="성벽 부대 배치">
                <h3 className="font-bold">주둔 {patrol.length}/{UNIT_GARRISON_CAP_PER_CASTLE}부대 · 방어 {detail.defenderCount}/{CASTLE_DEFENDER_CAP}부대</h3>
                {patrol.map(member => {
                  const id = member.id === "lord" ? LORD_UNIT_ID : member.id;
                  return <div key={id} data-city-surface="row" className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs">
                    <CommanderPortrait compact seed={member.id} lordCharacter={member.id === "lord" ? props.selectedCharacter : undefined} />
                    <div className="min-w-0 flex-1"><strong>{member.name}</strong><p>{member.allied ? "동맹 원군 · " : ""}{member.defending ? "성벽 수비" : "성내 대기"}</p></div>
                    {!member.allied && <>
                    <button type="button" className={buttonPrimary}
                      disabled={busy || detailLoading || (!member.defending && patrol.filter(unit => unit.defending && !unit.allied).length >= CASTLE_DEFENDER_CAP)}
                      onClick={() => void runAction(async () => {
                        await callApi("/api/units/garrison", { castleKey, unitId: member.id, mode: member.defending ? "reserve" : "defend" });
                        await refreshDetail(castleKey);
                        return null;
                      })}>{member.defending ? "방어 해제" : "방어 배치"}</button>
                    <button type="button" className={buttonGhost} disabled={busy || detailLoading}
                      onClick={() => void runAction(async () => { await stationUnit(id, castleKey, "out"); return null; })}>출성</button>
                    </>}
                  </div>;
                })}
                {!patrol.length && <p className="text-sm">주둔 중인 부대가 없습니다.</p>}
                <h4 className="pt-1 text-sm font-bold">성 밖의 부대</h4>
                <p className="text-xs">성에서 100m 안에 멈춰 있는 부대가 주둔할 수 있습니다.</p>
                {[
                  ...(!props.lordGarrisonCastle ? [{ id: LORD_UNIT_ID, name: props.playerNickname || "영주", pos: playerLoc, moving: !!props.lordMoveTarget && props.lordMoveTarget.endsAt > Date.now() }] : []),
                  ...units.filter(u => u.state === "field").map(u => ({ id: u.id, name: u.name, pos: u, moving: movingUnitIds.includes(u.id) || !!u.moveTarget && u.moveTarget.endsAt > Date.now() })),
                ].map(unit => {
                  const near = unit.pos && meterDist(unit.pos, detail) <= 100;
                  return <div key={unit.id} className="flex items-center gap-2 text-xs">
                    <strong className="flex-1">{unit.name}</strong>
                    <span>{unit.moving ? "이동 중" : near ? "성 근처" : "성 밖"}</span>
                    <button type="button" className={buttonGhost} disabled={busy || detailLoading || !near || unit.moving || patrol.length >= UNIT_GARRISON_CAP_PER_CASTLE}
                      onClick={() => void runAction(async () => { await stationUnit(unit.id, castleKey); return null; })}>주둔</button>
                  </div>;
                })}
              </section>}
            </>,
            keep: <>
              {castleSelector}
              {castleKey && <button type="button" className={buttonGhost} disabled={busy || detailLoading}
                onClick={() => void refreshDetail(castleKey)}>성 정보 새로고침</button>}
              {detail?.isOwner && castleKey && <>
                <p className="my-2 text-sm font-bold">성 관리 · {detail.name}</p>
                <CastleStatus detail={detail} subjectCount={subjects.length} />
                {renderMembers(detail, subjects)}
                <ManagePanels
                  key={castleKey}
                  castleKey={castleKey}
                  members={detail.members}
                  runAction={runAction}
                  busy={busy || detailLoading}
                  joinMode={detail.joinMode}
                  onJoinModeSaved={(joinMode) => setDetail(current =>
                    current?.castleKey === castleKey ? { ...current, joinMode } : current
                  )}
                  refreshDetail={refreshDetail}
                />
              </>}
            </>,
            storehouse: <>
              {castleSelector}
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={busy || !detail?.isOwner} className={`${buttonPrimary} inline-flex items-center gap-1`}
                  onClick={() => castleKey && void doHarvest(castleKey)}><TerritoryActionIcon name="harvest" />선택한 성 수확</button>
                <button type="button" disabled={busy || !ownedKeys.length} className={buttonGhost}
                  onClick={() => void doHarvest()}>전체 수확</button>
              </div>
            </>,
            gyeongdang: <>
              {castleSelector}
              {detail?.isOwner && detail.status === "active" && castleKey ? (
                <div className="mt-1 rounded-xl border border-[#a77b35]/60 bg-[#e7ddc6] p-1.5">
                  <p className="mb-1 text-sm font-black text-slate-900">부하 육성</p>
                  {hasUnitTraining ? (
                    <div aria-live="polite" className="text-xs font-bold text-[#354b3c]">
                      <p className="mb-1 truncate">
                        {trainingUnit?.name ?? "부하"} · 육성 중 ·{" "}
                        {trainingUnit?.castleKey && props.castleNames?.[trainingUnit.castleKey] && `${props.castleNames[trainingUnit.castleKey]} · `}
                        <span className="tabular-nums">{trainingCountdownLabel}</span>
                      </p>
                      <div
                        role="progressbar"
                        aria-label="부하 육성 진행도"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(trainingProgress)}
                        className="relative h-4 overflow-hidden rounded-full bg-[#d1c5aa]"
                      >
                        <div
                          className="h-full rounded-full bg-[#526c49] transition-[width] duration-1000 ease-linear"
                          style={{ width: `${trainingProgress}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <>
                      <input
                        value={unitTrainingName}
                        onChange={(event) => setUnitTrainingName(event.target.value.slice(0, 12))}
                        maxLength={12}
                        placeholder="부하 이름 (비우면 역사 인물 이름)"
                        aria-label="육성할 부하 이름"
                        className={`${inputStyle} mb-1.5`}
                      />
                      <button
                        type="button"
                        onClick={() => void startUnitTraining(castleKey, detail.name)}
                        disabled={busy}
                        aria-label="부하 육성 시작, 금 50, 육성 시간 30분"
                        className={buttonPrimary}
                      >
                        육성 시작 · 금 50 · 30분
                      </button>
                    </>
                  )}
                </div>
              ) : <p className="mt-2 text-sm">{detailLoading ? "성 정보를 불러오는 중…" : "활성화된 보유 성이 필요합니다."}</p>}
            </>,
          }}
        />
      )}
      {sheet === "build" && !firstCastleBuild ? (
        <section className={sheetStyle} role="dialog" aria-labelledby="castle-build-title">
          <div className="mb-2 flex items-center justify-between">
            <h2 id="castle-build-title" className="inline-flex items-center gap-1 text-base font-black">
              <TerritoryActionIcon name="build" /> 새 성 축성
            </h2>
            <button type="button" onClick={() => closeDialog("sheet")} className={buttonGhost}>닫기</button>
          </div>
          <div className="flex flex-col gap-1.5">
            <input
              value={buildName}
              onChange={(e) => setBuildName(e.target.value)}
              aria-label="성 이름"
              placeholder="성 이름 (30자)"
              maxLength={30}
              className={inputStyle}
            />
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                aria-pressed={buildKind === "noble"}
                onClick={() => setBuildKind("noble")}
                disabled={!canBuildNoble}
                title={canBuildNoble ? "" : "귀족 이상만 축성 가능"}
                className={`${buildKind === "noble" ? buttonPrimary : buttonGhost} disabled:cursor-not-allowed disabled:opacity-40`}
              >
                귀족성
              </button>
              <button
                type="button"
                aria-pressed={buildKind === "lord"}
                onClick={() => setBuildKind("lord")}
                disabled={!canBuildLord}
                title={canBuildLord ? "" : "평민 이상만 창시 가능"}
                className={`${buildKind === "lord" ? buttonPrimary : buttonGhost} disabled:cursor-not-allowed disabled:opacity-40`}
              >
                영주성
              </button>
            </div>
            {!canBuildNoble && buildKind === "noble" ? (
              <p className="text-xs text-amber-600">귀족 이상만 귀족성을 축성할 수 있습니다.</p>
            ) : null}
            {!canBuildLord && buildKind === "lord" ? (
              <p className="text-xs text-amber-600">평민 이상만 영주성을 창시할 수 있습니다.</p>
            ) : null}
            {buildKind === "noble" ? (
              <label className="flex items-center gap-2 text-sm font-bold text-slate-700">
                HP
                <input
                  type="number"
                  min={2}
                  max={3}
                  value={buildHp}
                  onChange={(e) => setBuildHp(Number(e.target.value))}
                  className={inputStyle}
                />
              </label>
            ) : null}
            <p className="text-xs text-slate-500">
              지도에서 위치를 정해 세웁니다. 동(위치에서 자동 판별)·거리·잔액을 서버가 검증합니다.
            </p>
            {!buildName.trim() ? (
              <p className="text-xs text-slate-500">
                성 이름을 입력하면 위치를 정할 수 있습니다.
              </p>
            ) : null}
            <button
              type="button"
              disabled={
                busy ||
                !buildName.trim() ||
                (buildKind === "noble" ? !canBuildNoble : !canBuildLord)
              }
              onClick={() => {
                if (!buildName.trim()) {
                  return;
                }
                props.onStartPlacement({
                  name: buildName.trim(),
                  kind: buildKind,
                  hp: buildHp,
                  dong: (props.dongCode ?? "").trim(),
                });
                closeDialog("sheet");
              }}
              className={buttonPrimary}
            >
              성 위치 정하기
            </button>
          </div>
        </section>
      ) : null}
      {(dialog?.kind === "homePrompt" || firstCastleBuild) && !cityHome ? (
        <div className="fixed inset-0 z-[3700] flex items-end justify-center bg-black/55 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:items-center">
          <div className="w-full max-w-md rounded-2xl border-2 border-[#8e7954] bg-[#f3ead6] p-4 shadow-[0_20px_50px_rgba(0,0,0,0.6)]">
            <p className="text-lg font-black text-slate-900">영주성을 세울 곳을 정하세요</p>
            <p className="mt-1 text-sm text-slate-700">
              영주성은 당신의 본거지입니다. 성 안에서 건물을 짓고, 자원을 모으고, 병력을 훈련합니다. 첫 영주성은 계급·비용 없이 세울
              수 있습니다.
            </p>
            <ul className="mt-2 list-disc pl-5 text-xs text-slate-600">
              <li>영주가 있는 동 안에서 위치를 정하세요. 다른 성이 있는 곳에도 세울 수 있습니다.</li>
              <li>주변 4km 안의 자원지에 일꾼을 보낼 수 있으니 자원지가 많은 곳이 좋습니다.</li>
            </ul>
            <input
              value={homeName}
              onChange={(e) => setHomeName(e.target.value)}
              maxLength={30}
              placeholder="성 이름"
              className={`${inputStyle} mt-3 w-full`}
            />
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={closeHomePrompt} className={buttonGhost}>
                나중에
              </button>
              <button type="button" onClick={startHomePlacement} className={buttonPrimary}>
                위치 정하기
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {sheet === "rank" ? (
        <div className={sheetStyle}>
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-base font-black text-slate-900">시즌 랭킹</p>
            <button type="button" onClick={() => closeDialog("sheet")} className={buttonGhost}>
              닫기
            </button>
          </div>
          <div className="mb-1.5 flex gap-1">
            {(["user", "nation"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  setRankScope(s);
                  void refreshRank(s);
                }}
                className={`flex-1 rounded-xl px-3 py-1 text-sm font-black ${rankScope === s ? "bg-[#263b31] text-[#fff4d8]" : "border border-[#8e7954]/55 bg-[#e5dac3] text-[#26352d]"}`}
              >
                {s === "user" ? "개인" : "국가"}
              </button>
            ))}
          </div>
          {rankLoading && !rankRows ? (
            <p className="py-3 text-center text-sm text-slate-500">불러오는 중…</p>
          ) : (
            (() => {
              const isUser = rankScope === "user";
              const list: RankEntry[] = isUser
                ? (rankRows?.users ?? []).map((r) => ({
                    key: r.userId,
                    name: r.nickname || "무명",
                    sub: r.nationName ?? null,
                    colorKey: r.nationId ?? r.userId,
                    wins: r.wins,
                    losses: r.losses,
                    conquests: r.conquests,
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
                          outlawWins: r.outlawWins,
                          mine: true,
                        };
                      })()
                  : null;
              if (list.length === 0) {
                return (
                  <p className="py-3 text-center text-sm text-slate-500">
                    아직 전적이 없습니다. 무법자 토벌이나 공성으로 첫 승리를 노리세요.
                  </p>
                );
              }
              return (
                <>
                  {rankRows?.seasonId ? (
                    <p className="mb-1 text-center text-[11px] font-bold text-slate-500">
                      시즌 {rankRows.seasonId} · 승리 순, 같으면 점령 순 · 색은 지도 영토 색
                    </p>
                  ) : null}
                  <ul className={`flex max-h-[46vh] flex-col gap-1 overflow-y-auto ${rankLoading ? "opacity-60" : ""}`}>
                    {list.map((e, i) => (
                      <RankRow key={e.key} entry={e} rank={i + 1} showOutlaw={isUser} />
                    ))}
                  </ul>
                  {meEntry && meRaw ? (
                    <div className="mt-1.5 border-t border-dashed border-[#8e7954]/50 pt-1.5">
                      <ul>
                        <RankRow entry={meEntry} rank={meRaw.rank} showOutlaw={isUser} />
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
          <div className="mb-1 flex items-center justify-between">
            <p className="text-base font-black text-slate-900">
              부대 {props.army ? `${props.army.unitsAlive}/${props.army.unitCap}` : "…"}
            </p>
            <button type="button" onClick={() => closeDialog("sheet")} className={buttonGhost}>
              닫기
            </button>
          </div>
          {showUnitList ? (
            <>
              <div className="mb-1 rounded-xl border border-[#8e7954]/35 bg-[#fffaf0] p-1.5" data-lord-row="1">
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
                      <span className="block truncate text-sm font-black text-slate-900">
                        {props.council.title} (나){props.lordGarrisonCastle ? " (주둔)" : lordActive ? " (이동 중)" : ""}
                      </span>
                      <RosterTroops troops={props.workerCity ? props.workerCity.state.assigned.lord : null} />
                    </span>
                  </button>
                  {props.lordGarrisonCastle ? sortieButton(LORD_UNIT_ID, props.lordGarrisonCastle) : lordActive ? (
                    <button
                      type="button"
                      onClick={() => stopLordMovement()}
                      disabled={busy}
                      className={buttonPrimary}
                    >
                      이동 중지
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openLordMovement(unitList)}
                      disabled={busy}
                      className={buttonPrimary}
                    >
                      이동
                    </button>
                  )}
                  {!props.lordGarrisonCastle && returnButton(LORD_UNIT_ID)}
                </div>
                {lordActive ? (
                  <div aria-live="polite" className="mt-1 text-xs font-bold text-[#354b3c]">
                    <p className="mb-1 truncate">
                      목적으로 이동 중 · <span className="tabular-nums">{lordCountdownLabel}</span>
                    </p>
                    <div
                      role="progressbar"
                      aria-label="영주 이동 진행도"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(lordProgressPct)}
                      className="relative h-4 overflow-hidden rounded-full bg-[#d1c5aa]"
                    >
                      <div
                        className="h-full rounded-full bg-[#526c49] transition-[width] duration-500 ease-linear"
                        style={{ width: `${lordProgressPct}%` }}
                      />
                      <span className="absolute inset-0 flex items-center justify-center text-[10px] font-black tabular-nums text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.65)]">
                        {Math.floor(lordProgressPct)}%
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
              {units.length === 0 ? (
              <p className="py-3 text-center text-sm text-slate-500">파견된 전투 부대가 없습니다.</p>
            ) : (
              <ul className="flex flex-col gap-1">
              {units.map((s) => (
                <li key={s.id} className="rounded-xl border border-[#8e7954]/35 bg-[#fffaf0] p-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUnit(selectedUnit === s.id ? null : s.id);
                        props.panToLocation(s.lat, s.lon);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <CommanderPortrait compact seed={s.id} name={s.name} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-black text-slate-900">
                          {s.name} {s.state === "training" ? "(육성 중)" : s.state === "garrisoned" ? "(주둔)" : s.state === "dead" ? "(사망)" : ""}
                        </span>
                        <RosterTroops troops={props.workerCity ? props.workerCity.state.assigned[s.id] : null} />
                      </span>
                    </button>
                    {s.state === "field" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            openUnitMovement(s.id, unitList);
                          }}
                          disabled={busy || movingUnitIds.includes(s.id)}
                          className={buttonPrimary}
                        >
                          {movingUnitIds.includes(s.id) ? "이동 중" : "이동"}
                        </button>
                        {returnButton(s.id)}
                      </>
                    ) : s.state === "garrisoned" && s.castleKey && (ownedKeys.includes(s.castleKey) || cityHome?.castleKey === s.castleKey) ? sortieButton(s.id, s.castleKey) : null}
                  </div>
                  {s.state === "field" && movingUnitIds.includes(s.id) ? (
                    <div aria-live="polite" className="mt-1 text-xs font-bold text-[#354b3c]">
                      <p className="mb-1 truncate">
                        목적으로 이동 중 · <span className="tabular-nums">{moveCountdownLabelFor(s.id)}</span>
                      </p>
                      <div
                        role="progressbar"
                        aria-label="부대 이동 진행도"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(moveProgressPctFor(s.id))}
                        className="relative h-4 overflow-hidden rounded-full bg-[#d1c5aa]"
                      >
                        <div
                          className="h-full rounded-full bg-[#526c49] transition-[width] duration-500 ease-linear"
                          style={{ width: `${moveProgressPctFor(s.id)}%` }}
                        />
                        <span className="absolute inset-0 flex items-center justify-center text-[10px] font-black tabular-nums text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.65)]">
                          {Math.floor(moveProgressPctFor(s.id))}%
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void stopUnitMovement(s.id)}
                        className={`${buttonGhost} mt-1 w-full`}
                      >
                        이동 중지
                      </button>
                    </div>
                  ) : selectedUnit === s.id && s.state === "field" ? (
                    <div className="mt-1 grid grid-cols-4 gap-1">
                      <button
                        type="button"
                        onClick={() => void doUnitAct(s.id, "scout", s.lat, s.lon)}
                        disabled={busy || movingUnitIds.includes(s.id)}
                        className={buttonGhost}
                      >
                        정찰
                      </button>
                      {(() => {
                        const owned = new Set(props.ownedCastleKeys ?? []);
                        const nearby = props.castlePoints.filter(c => {
                          const rad = Math.PI / 180;
                          const a = Math.sin((c.lat - s.lat) * rad / 2) ** 2 +
                            Math.cos(s.lat * rad) * Math.cos(c.lat * rad) * Math.sin((c.lon - s.lon) * rad / 2) ** 2;
                          return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a))) <= 100;
                        });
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
                            {nearby.some(c => !owned.has(c.eventKey)) ? (
                              <button
                                type="button"
                                onClick={needCastle(() => doUnitAct(s.id, "siege", s.lat, s.lon))}
                                disabled={off}
                                className={buttonGhost}
                              >
                                공성
                              </button>
                            ) : null}
                            {nearby.some(c => owned.has(c.eventKey)) ? (
                              <button
                                type="button"
                                onClick={needCastle(() => doUnitAct(s.id, "defend", s.lat, s.lon))}
                                disabled={off}
                                className={buttonGhost}
                              >
                                수성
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
              {props.workerCity?.home && <section className="mt-3 grid gap-1 border-t border-[#bc9e72] pt-2" aria-label="일꾼 부대 목록">
                <h3 className="mb-1 text-sm font-black text-[#354b3c]">일꾼 부대</h3>
                {Array.from({ length: gatherParties(props.workerCity.state.buildings.camp) }, (_, slot) => {
                  const now = serverNow();
                  const job = props.workerCity?.state.gathers.find(g => g.slot === slot && g.returnAt > now);
                  const pos = job ? gatherPhase(job, now) : props.workerCity?.home;
                  return <button key={slot} type="button" className="worker-roster-row" onClick={() => {
                    if (pos) panToLocation(pos.lat, pos.lon);
                    openDialog({ kind: "worker", selection: { slot }, parent: unitList });
                  }}>
                    <span className="worker-portrait" aria-hidden="true" />
                    <strong>일꾼 {slot + 1}부대</strong>
                    <span className="ml-auto text-xs">{job ? WORKER_PHASE_LABEL[gatherPhase(job, now).phase] : "성내 대기"}</span>
                    <span aria-hidden="true">›</span>
                  </button>;
                })}
              </section>}
          </>
          ) : null}
        </div>
      ) : null}



      {dialog?.kind === "castle" && castleKey && sheet === null ? (
        <section className={`${sheetStyle} castle-info`} aria-labelledby="castle-info-title">
          <header className="castle-info-heading">
            {detail?.castleKey === castleKey && <span className="castle-info-kind">{detail.kind === "lord" ? "영주성" : "귀족성"}</span>}
            <h2 id="castle-info-title" className="min-w-0 flex-1 truncate text-[15px] font-black leading-tight" title={detail?.name}>
              {detail?.castleKey === castleKey ? detail.name : detailLoading ? "불러오는 중…" : castleKey}
            </h2>
            <button type="button" aria-label="닫기" title="닫기" onClick={() => closeDialog("castle")} className="castle-info-close">
              <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                <path d="m4.5 4.5 7 7m0-7-7 7" />
              </svg>
            </button>
          </header>
          {detail ? (
            <div className="flex flex-col gap-2">
              <CastleStatus detail={detail} subjectCount={subjects.length} />
              {detail.status !== "active" ? (
                <p className="text-xs text-amber-600">승인 대기 중인 성입니다.</p>
              ) : null}
              {detail.cooldownSec > 0 ? (
                <p className="text-xs text-slate-500">
                  공성 쿨다운 {Math.ceil(detail.cooldownSec / 60)}분 남음
                </p>
              ) : null}
              {showMembershipActions && !detail.myMemberCastle ? (
                <CastleActionButton
                  icon="vassal"
                  disabled={busy || !canJoinHere}
                  onClick={() => void doJoin(false)}
                >
                  신하되기
                </CastleActionButton>
              ) : null}
              {!detail.isOwner && detail.status === "active" ? (
                <CastleActionButton
                  icon="soldier"
                  disabled={busy}
                  onClick={() => {
                    if (castleKey) props.onCastleBattle?.(castleKey, detail.name);
                  }}
                >
                  공성전 시작
                </CastleActionButton>
              ) : null}
              {showMembershipActions && !detail.myMemberCastle && castleDistM !== null && !canJoinHere ? (
                <p className="text-xs text-slate-500">
                  신하가 되려면 성에서 100m 이내로 이동하세요 (현재{" "}
                  {castleDistM >= 1000
                    ? `${(castleDistM / 1000).toFixed(1)}km`
                    : `${Math.round(castleDistM)}m`}
                  ).
                </p>
              ) : null}
              {showMembershipActions && detail.myMemberCastle ? (
                <CastleActionButton
                  icon="vassal"
                  disabled={busy}
                  onClick={() => void doJoin(true)}
                >
                  이적하기 (100, 월 1회)
                </CastleActionButton>
              ) : null}
              {detail.myPending ? (
                <p className="text-xs text-slate-500">승인 대기 중입니다.</p>
              ) : null}
              {detail.isOwner && (
                <CastleActionButton icon="gate" onClick={() => openCity("keep", detail.castleKey)}>
                  {detail.castleKey === cityHome?.castleKey ? "성 안으로 들어가기" : "본관에서 관리"}
                </CastleActionButton>
              )}
              {!detail.isOwner && renderMembers(detail, subjects)}
            </div>
          ) : detailLoading ? null : (
            <p className="py-4 text-center text-sm text-slate-500">불러오지 못했습니다.</p>
          )}
        </section>
      ) : null}


    </>
  );
}

function CastleActionButton({ icon, children, onClick, disabled }: {
  icon: "gate" | "soldier" | "vassal";
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}): React.ReactElement {
  return (
    <button type="button" disabled={disabled} onClick={onClick} data-emblem={icon} className="castle-info-command">
      <span aria-hidden="true" className="castle-command-emblem"><DashboardIcon kind={icon} size={23} /></span>
      <span>{children}</span>
      <svg aria-hidden="true" viewBox="0 0 12 14" width="12" height="14" className="castle-command-arrow">
        <path d="m3 2 6 5-6 5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

function CastleStatus({ detail, subjectCount }: { detail: CastleDetail; subjectCount: number }): React.ReactElement {
  const stats = [
    { label: "성 체력", icon: "heart", value: detail.hp, max: detail.maxHp, unit: "", color: "bg-[#a94e42]" },
    { label: "신하", icon: "vassal", value: subjectCount, max: detail.capacity, unit: "명", color: "bg-[#417761]" },
    { label: "주둔", icon: "soldier", value: detail.garrison, max: UNIT_GARRISON_CAP_PER_CASTLE, unit: "부대", color: "bg-[#90703b]" },
  ] as const;
  return (
    <div className="grid gap-x-4 gap-y-2 rounded-md border border-[#ba9c68]/60 bg-[#fff8e7] px-3 py-2 sm:grid-cols-3">
      {stats.map(({ label, icon, value, max, unit, color }) => {
        const amount = `${value}/${max}${unit}`;
        const defense = icon === "soldier" ? `방어 ${detail.defenderCount}/${CASTLE_DEFENDER_CAP}부대 · +${detail.defenderCount * UNIT_GARRISON_DEFENSE_EACH}` : "";
        return (
          <div key={label} className="min-w-0">
            <div className="mb-1 flex items-center gap-1 text-xs font-bold text-[#463924]">
              <DashboardIcon kind={icon} size={18} />
              <span>{label}</span>
              <span className="ml-auto whitespace-nowrap tabular-nums">{amount}</span>
            </div>
            <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max}
              aria-valuenow={value} aria-valuetext={defense ? `${amount}, ${defense}` : amount}
              className="h-1.5 overflow-hidden rounded-full bg-[#dfd1b6]">
              <div className={`h-full rounded-full ${color}`} style={{ width: `${max > 0 ? Math.min(100, value / max * 100) : 0}%` }} />
            </div>
            {defense && <p className="mt-0.5 text-right text-[11px] text-[#67553a]">{defense}</p>}
          </div>
        );
      })}
    </div>
  );
}

function renderMembers(detail: CastleDetail, subjects: CastleMember[]) {
  const owner = detail.members.find((member) => member.isOwner || member.userId === detail.owner);
  return (
    <div className="mt-1">
      {owner && <p className="mb-2 text-xs font-bold text-slate-700">성주 · {owner.nickname}</p>}
      <p className="mb-1 text-xs font-black tracking-widest text-slate-500">신하</p>
      {subjects.length === 0 ? (
        <p className="text-xs text-slate-500">없음</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {subjects.slice(0, 8).map((m) => (
            <li key={m.userId} className="text-xs text-slate-700">
              {m.nickname} · {m.title ?? "부족장"}
            </li>
          ))}
          {subjects.length > 8 ? (
            <li className="text-xs text-slate-500">+{subjects.length - 8}명</li>
          ) : null}
        </ul>
      )}
    </div>
  );
}

function ManagePanels(props: {
  castleKey: string;
  members: CastleMember[];
  joinMode: "auto" | "manual";
  onJoinModeSaved: (mode: CastleDetail["joinMode"]) => void;
  runAction: (fn: () => Promise<string | null>) => Promise<void>;
  busy: boolean;
  refreshDetail: (key: string) => Promise<void>;
}) {
  const {
    castleKey,
    members,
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
  const [appointTarget, setAppointTarget] = useState("");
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
      <button
        type="button"
        role="switch"
        aria-label="신하 자동 승인"
        aria-checked={automatic}
        aria-describedby="castle-join-mode-description"
        disabled={busy || savingMode !== null}
        onClick={toggleApproval}
        className="flex min-h-12 w-full items-center justify-between gap-3 rounded-lg border border-[#ae956f] bg-[#fff3d8] px-3 py-2 text-left disabled:cursor-wait"
      >
        <span className="min-w-0">
          <span className="block text-sm font-black text-[#382c20]">신하 자동 승인</span>
          <span id="castle-join-mode-description" className="block text-xs text-[#64513c]">
            {automatic ? "신청하면 바로 신하가 됩니다." : "성주가 승인하면 신하가 됩니다."}
          </span>
        </span>
        <span aria-hidden="true" className={`relative h-7 w-16 shrink-0 rounded-full border border-[#886f48] shadow-inner transition-colors motion-reduce:transition-none ${automatic ? "bg-[#305947]" : "bg-[#605448]"}`}>
          <span className={`absolute inset-y-0 flex items-center text-[10px] font-black text-[#fff4da] ${automatic ? "left-2" : "right-2"}`}>
            {automatic ? "ON" : "OFF"}
          </span>
          <span className={`absolute left-0.5 top-0.5 size-[22px] rounded-full border border-[#b89554] bg-[#fce9b7] shadow-sm transition-transform motion-reduce:transition-none ${automatic ? "translate-x-9" : "translate-x-0"}`} />
        </span>
      </button>
      <div>
        <p className="mb-1 text-xs font-black tracking-widest text-slate-500">
          승인 대기 ({pendingList.length})
        </p>
        {pendingList.length === 0 ? (
          <p className="text-xs text-slate-500">없음</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {pendingList.map((p) => (
              <li key={p.userId} className="flex items-center gap-2">
                <span className="flex-1 text-xs font-bold text-slate-700">{p.nickname}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runAction(async () => {
                      await callApi("/api/castles/approve", {
                        castleKey,
                        targetUserId: p.userId,
                        action: "approve",
                      });
                      setPendingList(pendingList.filter((x) => x.userId !== p.userId));
                      await refreshDetail(castleKey);
                      return "승인했습니다.";
                    })
                  }
                  className={buttonPrimary}
                >
                  승인
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runAction(async () => {
                      await callApi("/api/castles/approve", {
                        castleKey,
                        targetUserId: p.userId,
                        action: "reject",
                      });
                      setPendingList(pendingList.filter((x) => x.userId !== p.userId));
                      return "거절했습니다.";
                    })
                  }
                  className={buttonGhost}
                >
                  거절
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <p className="mb-1 text-xs font-black tracking-widest text-slate-500">귀족 임면 (영주성)</p>
        <div className="flex gap-1.5">
          <select
            value={appointTarget}
            onChange={(e) => setAppointTarget(e.target.value)}
            className={inputStyle}
          >
            <option value="">대상 선택</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.nickname} · {m.title ?? "부족장"}
              </option>
            ))}
          </select>
        </div>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={busy || !appointTarget}
            onClick={() =>
              runAction(async () => {
                await callApi("/api/castles/appoint", {
                  castleKey,
                  targetUserId: appointTarget,
                  action: "appoint",
                });
                await refreshDetail(castleKey);
                return "임명했습니다.";
              })
            }
            className={buttonGhost}
          >
            임명
          </button>
          <button
            type="button"
            disabled={busy || !appointTarget}
            onClick={() =>
              runAction(async () => {
                await callApi("/api/castles/appoint", {
                  castleKey,
                  targetUserId: appointTarget,
                  action: "dismiss",
                });
                await refreshDetail(castleKey);
                return "해임했습니다.";
              })
            }
            className={buttonGhost}
          >
            해임
          </button>
        </div>
      </div>
    </div>
  );
}
