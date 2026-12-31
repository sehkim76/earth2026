"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, Clock, Flag, Footprints, Hammer, House, LocateFixed, Minus, Plus, Settings, Swords } from "lucide-react";
import { milestone, watchFirstPlay } from "@/lib/first-play";
import { useRouter } from "next/navigation";
import { signOut } from "next-auth/react";
import type { LayerGroup, Map as LeafletMap, MapOptions, Marker, Point, TileErrorEvent, TileEvent } from "leaflet";
import type * as ThreeTypes from "three";

import { adminFeaturesInBounds, getAdminFeatureBbox } from "@/lib/admin-feature-index";
import { addSeaWeather } from "@/components/territory/sea-weather-layer";
import { bufferLeafletRenderer } from "@/lib/leaflet-buffered-renderer";
import { fillFromWiderTile } from "@/lib/map-tile-fallback";

// three.js는 나침반 아이콘 1회 렌더에만 쓰므로 필요할 때 동적으로 불러온다 (초기 번들 축소).
let threeModulePromise: Promise<typeof import("three")> | null = null;
const loadThree = (): Promise<typeof import("three")> => {
  if (!threeModulePromise) {
    threeModulePromise = import("three").catch((error: unknown) => {
      threeModulePromise = null;
      throw error;
    });
  }
  return threeModulePromise;
};

import { territoryOwnerColor } from "@/lib/territory-colors";
import {
  CASTLE_SPACING_M,
  GATHER_MAX_DISTANCE_M,
  RESOURCE_LABEL,
  castleSiteProblem,
  fortressMs,
  distanceM as cityDistanceM,
  gatherLoad,
  gatherPhase,
  gatherRatePerSec,
  type ResourceNode,
  workerSpeedMps,
  workerPath,
  type GatherMovement,
  type GatherPhaseKind,
  type GatherWorker,
  type ResourceKind,
  type LordReinforcement,
  SHIP_KINDS,
  SHIP_LABEL,
  VOYAGE_PHASE_LABEL,
  type ShipKind,
  type VisibleWorker,
  type Voyage,
} from "@/lib/city";
import { CITY_EVENT, cityAction, fetchCity, fmtRemain, lastCityView, whenLabel, type CityViewData } from "@/components/city/city-client";
import { OUTLAW_AUTO_ADVICE, OUTLAW_AUTO_LEVEL } from "@/lib/auto-battle";
import { difficultyOf } from "@/lib/auto-battle-estimate";
import { isFerryRide, isWarshipId, positionAtMoveTarget, type ArmyCount, type UnitMoveTarget } from "@/lib/units";
import { neutralLegSubpath } from "@/lib/neutral-leg";
import { OUTLAW_TIER_LABEL, OUTLAW_TIER_STARS, outlawTierForId } from "@/lib/battle/outlaw";
import { GameResultPanel } from "@/components/game-result-panel";
import { AutoBattleHost, type SiegeMarchRequest } from "@/components/battle/AutoBattleHost";
import { ReinforcementMarch } from "@/components/territory/reinforcement-march";
import { GatherDispatch, WorkerPanel } from "@/components/territory/worker-panel";
import { showsCastleMembership, type MapDialog, type MarkerPanel } from "@/components/territory/map-dialog";
import { ferryPosition, loadFerryLines, loadFerryPiers, loadFerryShips, loadRails, nextFerries, trainPosition } from "@/lib/ferries";
import { TOWNS, townOf, type TownSite } from "@/lib/towns";
import { serverNow } from "@/lib/server-clock";
import {
  ADMIN_LEVEL_LABEL,
  DONG_HD_MIN_ZOOM,
  SUPPORTED_COUNTRIES,
  detectCountryByLatLon,
  fetchBoundary,
  fetchDongHdFeatures,
  findDongHdTiles,
  getBoundaryStyle,
  getDisplayName,
  normalizeProperties,
  type AdminLevel,
} from "@/lib/admin-boundaries";
import {
  DEFAULT_MAP_USER_SETTINGS,
  parsePlayerCharacter,
  type MapUserSettings,
  type PlayerCharacter,
} from "@/lib/map-settings";
import { LORDS, lordDesign, lordImage } from "@/lib/lord-roster";
import { cn } from "@/lib/utils";
import TerritoryUI, { LORD_UNIT_ID } from "@/components/territory/TerritoryUI";
import { castleSheetImage, FORTRESS_IMAGE } from "@/components/territory/fortress-sheet";

import type { CastleBlock } from "@/lib/castle-blocks";
import { haversineM } from "@/lib/geo";
import { BOARD_REACH_M, HARBOR_BY_KEY } from "@/lib/harbors";
import { addCastleFire, castleBurn, markCastleSide, markUnitSide, type CastleBurn, type CastleSide } from "@/lib/castle-side";
import { clampWalkableMove, snapToNearestWalkableLocation } from "@/lib/walkable-client";
import {
  ensureWalkableData,
  ensureWalkableIndex,
  ensureWalkableLocation,
  ensureWalkableSelectedDong,
  getAdjacentDongIds,
  getWalkableDongIdsAt,
  ensureWalkableRaster,
  getWalkableOverlayTilesBestEffort,
  getWalkablePendingDongs,
  prefetchWalkableRasters,
  subscribeWalkableData,
  wlog,
  type GridFull,
} from "@/lib/walkable-client";
import {
  createRoadRenderer,
  loadWalkableSurface,
  WALKABLE_FILL_COLOR,
  WALKABLE_BORDER_COLOR,
  WALKABLE_BORDER_WIDTH_PX,
} from "@/lib/walkable-overlay";
import type { WalkableSurface } from "@/lib/walkable-surface";
import { mapPollingActive, noteMapTravel, pollActiveMap } from "@/lib/map-polling";
import { nodesInBounds } from "@/lib/resource-nodes";
import { AccountDeletion } from "@/components/account-deletion";
import { useNationCouncil } from "@/components/territory/nation-council";
import { ResourceIcon, UiImage, UnitImage } from "@/components/city/CityIcons";
import { CloseButton, GameBar, GameButton } from "@/components/ui/game-ui";
import { RoadLegend } from "@/components/territory/road-legend";
import TerritoryDash from "@/components/territory/TerritoryDash";
import { AlertSwitch } from "@/components/territory/alert-switch";
import TerritoryStartPicker, { type TerritoryStart } from "@/components/TerritoryStartPicker";
import type { AttackApproachRequest, CastleBuildDraft, HarborFleet, TrackTarget } from "@/components/territory/TerritoryUI";

/** 메모리에 유지할 고해상도 동 타일 상한 (초과 시 오래된 타일부터 단순화본으로 복귀). */
const DONG_HD_TILE_LIMIT = 32;
/** 영주·부대 마커는 성·건물 마커보다 위에 둔다 (겹쳐 있을 때 성만 눌리는 문제). */
const UNIT_MARKER_Z = 1000;

/** 행정경계 전용 Leaflet pane (canvas 렌더러, overlayPane(400) 위·markerPane(600) 아래). */
const ADMIN_LEAFLET_PANE = "adminBoundaryPane";

type NearbyPlayer = {
  title?: string;
  userId: string;
  nickname: string;
  lat: number;
  lon: number;
  updatedAt: string;
  selectedCharacter: PlayerCharacter;
  /** 전투 패배 부상 해제 시각 (서버 시각, 부상 아니면 null) */
  injuredUntil?: number | null;
};

type NearbyPlayerMarkerEntry = {
  latest: { lat: number; lon: number };
  marker: Marker;
  dispose: () => void;
  selectedCharacter: PlayerCharacter;
};

interface UnitMoveTargetMark {
  via?: Array<{ lat: number; lon: number }> | null;
  fromLat: number;
  fromLon: number;
  lat: number;
  lon: number;
  startedAt: number;
  endsAt: number;
  path?: Array<{ lat: number; lon: number }> | null;
  /** 무법자: 현재 다리 목적지가 놓인 경로 구간의 끝 정점 인덱스 (서버 진행 인덱스). */
  pathIdx?: number | null;
  rides?: UnitMoveTarget["rides"];
}

// 저장 경로에서 표시용 점 목록 추출.
const wildPathPoints = (t: UnitMoveTargetMark | null | undefined): Array<{ lat: number; lon: number }> | null => {
  const stored = t?.path;
  if (Array.isArray(stored) && stored.length >= 2) {
    const pts: Array<{ lat: number; lon: number }> = [];
    for (const pt of stored) {
      if (
        typeof pt === "object" &&
        pt !== null &&
        Number.isFinite((pt as { lat?: unknown }).lat) &&
        Number.isFinite((pt as { lon?: unknown }).lon)
      ) {
        pts.push({
          lat: (pt as { lat: number }).lat,
          lon: (pt as { lon: number }).lon,
        });
      }
    }
    return pts.length >= 2 ? pts : null;
  }
  if (
    t &&
    Number.isFinite(t.fromLat) &&
    Number.isFinite(t.fromLon) &&
    Number.isFinite(t.lat) &&
    Number.isFinite(t.lon)
  ) {
    return [
      { lat: t.fromLat, lon: t.fromLon },
      { lat: t.lat, lon: t.lon },
    ];
  }
  return null;
};

type MapPoint = {
  id: number;
  lat: number;
  lon: number;
  label?: string;
  eventType?: string;
  eventKey?: string;
};

type CurrentLocationMapProps = {
  locationCacheKey: string;
  /** 설정에 보이는 로그인 계정 */
  accountLabel: string;
  className?: string;
  points?: MapPoint[];
  playerNickname?: string;
  initialSettings?: MapUserSettings;
  territoryEnabled?: boolean;
  missionKey?: string;
};

/** Leaflet 지도가 중심·줌을 받아 좌표 변환을 할 수 있는 상태인가 (_loaded 는 setView 후 true). */
const isLeafletMapLoaded = (map: unknown): boolean =>
  !!map && (map as { _loaded?: unknown })._loaded === true;

const PLAYER_WALK_CYCLE_MS = 960;

// 병사(대기·걷기)·무법자 8프레임 스프라이트 시트 (프레임당 156px, 표시 52px).
// 프레임 전환은 globals.css의 CSS 애니메이션(steps(8), 120ms/프레임)이 담당한다.
const TERRITORY_SPRITE_SHEET_URLS = [
  "/markers/joseon-officer-idle.webp",
  "/markers/joseon-officer-walk.webp",
  "/markers/soldier_idle_sheet.png",
  "/markers/soldier_walk_sheet.png",
  "/markers/boar-piglet-walk.webp",
  "/markers/bear-cub-walk.webp",
  "/markers/tiger-cub-walk.webp",
];
const TERRITORY_SPRITE_CYCLE_MS = 960;
const territorySpriteSheetImages: HTMLImageElement[] = [];
// 걷기 시트로 처음 전환될 때 빈 프레임이 보이지 않도록 시트를 미리 받아 둔다.
const ensureTerritorySpriteSheetsPreloaded = (): void => {
  if (typeof window === "undefined" || territorySpriteSheetImages.length > 0) {
    return;
  }
  for (const url of TERRITORY_SPRITE_SHEET_URLS) {
    const image = new Image();
    image.src = url;
    territorySpriteSheetImages.push(image);
  }
};
// 모든 스프라이트가 같은 프레임을 보이도록 문서 타임라인 기준 위상을 맞춘다.
const territorySpritePhaseDelay = (): string => {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  return `-${Math.floor(now % TERRITORY_SPRITE_CYCLE_MS)}ms`;
};
/** 배 그림: 16방향을 가로로 이은 시트 (scripts/bake-ship-markers.mjs). 뱃머리 방향은 turnShip이 맞춘다. */
const shipSprite = (kind: ShipKind, size: number): string =>
  `<span class="map-ship" aria-hidden="true" style="display:block;width:${size}px;height:${size}px;background:url(/markers/ship-${kind}.webp) 26.6667% 0/1600% 100%;filter:drop-shadow(0 2px 3px rgba(0,0,0,0.55))"></span>`;
/** 조업하는 모습: 고물에 선 어부가 그물을 던지고 끌어 올린다. 배 시트의 옆모습 칸(144px)에 맞춘 좌표이고, 움직임은 globals.css의 .map-fishing. */
const FISHING_COURSE = 90;
const FISHING_SCENE = `<svg class="map-fishing" viewBox="0 0 144 144" aria-hidden="true">
  <g fill="none" stroke="#e8fbff" stroke-width="2.5"><ellipse class="ripple" cx="-14" cy="112" rx="30" ry="13"/><ellipse class="ripple" cx="-14" cy="112" rx="30" ry="13"/></g>
  <path class="rope" d="M24 56Q2 70-14 108" pathLength="1" fill="none" stroke="#f3dfae" stroke-width="2.2"/>
  <g class="net" stroke="#d6fff0" stroke-width="1.6"><ellipse cx="0" cy="0" rx="28" ry="12" fill="#35c795" fill-opacity=".6" stroke-width="2.6"/><path fill="none" d="M-28 0H28M0-12V12M-15-10Q-20 0-15 10M15-10Q20 0 15 10M-24-6Q0-2 24-6M-24 6Q0 2 24 6"/></g>
  <g class="catch" fill="#cfe6ee" stroke="#33505c" stroke-width="1.6"><path d="M-9 0Q0-7 9 0L15-5V5L9 0Q0 7-9 0Z"/></g>
  <g class="catch" fill="#ffd38a" stroke="#7a4a1c" stroke-width="1.6"><path d="M-9 0Q0-7 9 0L15-5V5L9 0Q0 7-9 0Z"/></g>
  <g class="fisher" stroke="#35200f" stroke-width="2" stroke-linejoin="round"><path d="M30 82V66H44V82H38V74H36V82Z" fill="#8a6a45"/><path d="M28 70Q28 50 37 50T46 70Z" fill="#fff6e2"/><path class="arms" d="M38 55L23 52M40 58L24 57" fill="none" stroke="#f0bf92" stroke-width="5" stroke-linecap="round"/><circle cx="36" cy="43" r="7.5" fill="#f0bf92"/><path d="M22 42Q36 24 50 42Q36 47 22 42Z" fill="#e8bd62"/></g>
</svg>`;
/** course: 북쪽에서 시계 방향 각도 */
const turnShip = (root: HTMLElement | null | undefined, course: number): void => {
  const image = root?.querySelector<HTMLElement>(".map-ship");
  if (image) image.style.backgroundPositionX = `${((((Math.round(course / 22.5) % 16) + 16) % 16) * 100) / 15}%`;
};
/** 부대가 지금 타고 있는 역마차의 이름 (여객선에는 stops가 없다) */
const ridingWagon = (mark: { moveTarget: UnitMoveTargetMark | null }, now: number): string | undefined =>
  mark.moveTarget?.rides?.find((ride) => ride.stops && now >= ride.departAt && now < ride.arriveAt)?.ship;
const courseOf = (from: { lat: number; lon: number }, to: { lat: number; lon: number }): number =>
  (Math.atan2((to.lon - from.lon) * Math.cos((to.lat * Math.PI) / 180), to.lat - from.lat) * 180) / Math.PI;

const TERRITORY_SPRITE_SELECTOR = ".territory-soldier-idle, .territory-outlaw";

// 새로 붙은 스프라이트의 애니메이션 위상을 전역 위상에 다시 맞춘다 (레이아웃 조회 없음).
const registerTerritorySoldierAnimation = (root: ParentNode | null): void => {
  if (typeof window === "undefined" || !root) return;
  ensureTerritorySpriteSheetsPreloaded();
  const delay = territorySpritePhaseDelay();
  if (root instanceof HTMLElement && root.matches(TERRITORY_SPRITE_SELECTOR)) {
    root.style.animationDelay = delay;
  }
  root.querySelectorAll<HTMLElement>(TERRITORY_SPRITE_SELECTOR).forEach((element) => {
    element.style.animationDelay = delay;
  });
};

const territorySoldierAnimationMarkup = (): string => {
  ensureTerritorySpriteSheetsPreloaded();
  return `<span class="territory-soldier-idle" aria-hidden="true" style="animation-delay:${territorySpritePhaseDelay()}"></span>`;
};

const territoryOutlawAnimationMarkup = (tier: 1 | 2 | 3): string => {
  ensureTerritorySpriteSheetsPreloaded();
  return `<span class="territory-outlaw outlaw-animal-sprite" data-outlaw-tier="${tier}" aria-hidden="true" style="animation-delay:${territorySpritePhaseDelay()}"></span>`;
};

type PlayerMarkerVisual = {
  element: HTMLDivElement;
  dispose: () => void;
  iconSize: [number, number];
  iconAnchor: [number, number];
  applyFacingDirection: (facingLeft: boolean) => void;
};

type ClusterUnit = {
  id: string;
  lat: number;
  lon: number;
  count: number;
};

type EdgeIndicator = {
  id: string;
  left: number;
  top: number;
  angle: number;
  count: number;
  nearestDistanceMeters: number | null;
};

type RotatableLeafletMap = LeafletMap & {
  setBearing: (theta: number) => void;
  getBearing: () => number;
};

type RotatableMapOptions = MapOptions & {
  rotate?: boolean;
  bearing?: number;
};

const EDGE_INDICATOR_MERGE_DISTANCE_RATIO = 0.1;

const mergeOverlappingIndicators = (
  indicators: EdgeIndicator[],
  browserWidthPx: number
): EdgeIndicator[] => {
  if (indicators.length === 0) {
    return [];
  }

  const mergeDistancePx = Math.max(0, browserWidthPx * EDGE_INDICATOR_MERGE_DISTANCE_RATIO);

  const result: EdgeIndicator[] = [];
  const used = new Set<string>();

  for (let i = 0; i < indicators.length; i++) {
    if (used.has(indicators[i].id)) {
      continue;
    }

    const merged: EdgeIndicator = { ...indicators[i] };
    let mergedCount = merged.count;
    let mergedLeft = merged.left * merged.count;
    let mergedTop = merged.top * merged.count;
    let mergedAngle = merged.angle * merged.count;
    let mergedNearestDistance = merged.nearestDistanceMeters;
    let totalWeight = merged.count;

    for (let j = i + 1; j < indicators.length; j++) {
      if (used.has(indicators[j].id)) {
        continue;
      }

      const other = indicators[j];
      const dx = merged.left - other.left;
      const dy = merged.top - other.top;
      const distance = Math.hypot(dx, dy);

      if (distance <= mergeDistancePx) {
        mergedLeft += other.left * other.count;
        mergedTop += other.top * other.count;
        mergedAngle += other.angle * other.count;
        totalWeight += other.count;
        mergedCount += other.count;
        if (other.nearestDistanceMeters !== null) {
          mergedNearestDistance =
            mergedNearestDistance === null
              ? other.nearestDistanceMeters
              : Math.min(mergedNearestDistance, other.nearestDistanceMeters);
        }
        used.add(other.id);
      }
    }

    result.push({
      id: merged.id,
      left: mergedLeft / totalWeight,
      top: mergedTop / totalWeight,
      angle: mergedAngle / totalWeight,
      count: mergedCount,
      nearestDistanceMeters: mergedNearestDistance,
    });
    used.add(merged.id);
  }

  return result;
};

const MIN_ZOOM_LEVEL = 3;
const MAX_ZOOM_LEVEL = 19;
/** 방금 누른 것이 지도 끌기였는지 (타입에는 없는 Leaflet 기능) */
const justDragged = (map: LeafletMap): boolean => (map.dragging as unknown as { moved(): boolean }).moved();
const DEFAULT_ZOOM_LEVEL = 19;

const getSavedZoom = (cacheKey: string): number | null => {
  try {
    if (typeof window === "undefined" || typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(`map-zoom:${cacheKey}`);
    if (!raw) return null;
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return null;
    return Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, parsed));
  } catch {
    return null;
  }
};

/** 새로고침하기 전에 보던 지도 중심 (탭마다 따로 기억한다) */
const getSavedCenter = (cacheKey: string): [number, number] | null => {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(`map-center:${cacheKey}`) ?? "null");
    return Array.isArray(saved) && saved.length === 2 && saved.every(Number.isFinite) ? [saved[0], saved[1]] : null;
  } catch {
    return null;
  }
};

function moveLeafletSprite(map: LeafletMap, marker: Marker, lat: number, lon: number, projected = map.project([lat, lon])): void {
  marker.setLatLng([lat, lon]);
  const el = marker.getElement();
  if (!el) return;
  // Leaflet rounds markers to whole pixels. Preserve the subpixel offset even on a rotated map.
  const dx = projected.x - Math.round(projected.x);
  const dy = projected.y - Math.round(projected.y);
  const angle = (map.getBearing?.() || 0) * Math.PI / 180;
  const x = Math.round((dx * Math.cos(angle) - dy * Math.sin(angle)) * 8) / 8;
  const y = Math.round((dx * Math.sin(angle) + dy * Math.cos(angle)) * 8) / 8;
  const translate = `${x}px ${y}px`;
  if (el.style.translate !== translate) el.style.translate = translate;
}

type FarmerMode = "walk_pick" | "walk_axe" | "mine" | "chop" | "carry_ore" | "carry_wood";
const farmerMode = ({ kind, order }: Pick<GatherMovement, "kind" | "order">, phase: GatherPhaseKind): FarmerMode => {
  const wood = kind === "wood";
  if (phase === "gathering" || phase === "building") return wood ? "chop" : "mine";
  if (phase === "returning" && order !== "build") return wood ? "carry_wood" : "carry_ore";
  return wood ? "walk_axe" : "walk_pick";
};

type TerritoryRelation = "mine" | "alliance" | "nap" | "war" | "none";
const isTerritoryRelation = (v: unknown): v is TerritoryRelation =>
  v === "mine" || v === "alliance" || v === "nap" || v === "war" || v === "none";
interface TerritoryDongOwner {
  /** 승인된 국가 ID */
  colorKey: string;
  /** 선포한 국호 */
  label: string;
  relation: TerritoryRelation;
}
/** 관계별 테두리 색 (없음/중립은 기본 경계선) */
const TERRITORY_RELATION_STROKE: Readonly<Record<TerritoryRelation, string | null>> = {
  mine: "#fde047",
  alliance: "#60a5fa",
  nap: "#a7f3d0",
  war: "#ef4444",
  none: null,
};
const TERRITORY_RELATION_LABEL: Readonly<Record<TerritoryRelation, string | null>> = {
  mine: "우리",
  alliance: "동맹",
  nap: "불가침",
  war: "전쟁",
  none: null,
};
/** 영토 동 채우기: 국가 색 + 관계 테두리 (전쟁은 점선) */
const territoryFillStyle = (
  own: TerritoryDongOwner,
  strokeColor: string,
  strokeWeight: number,
): import("leaflet").PathOptions => {
  const relStroke = TERRITORY_RELATION_STROKE[own.relation];
  return {
    color: relStroke ?? strokeColor,
    weight: relStroke ? Math.max(strokeWeight, 2.5) : strokeWeight,
    dashArray: own.relation === "war" ? "6 4" : undefined,
    fillColor: territoryOwnerColor(own.colorKey),
    fillOpacity: own.relation === "mine" ? 0.42 : 0.35,
  };
};
const CLUSTER_DISTANCE_PX = 80;
/** 이름표를 캐릭터·마커 아래 끝에서 얼마나 띄울지 (px) */
const NAME_LABEL_BELOW_Y = 2;
const NEARBY_PLAYERS_POLL_INTERVAL_MS = 5_000;
const NEARBY_PLAYERS_SINCE_SEC = 35;
const NEARBY_PLAYERS_LIMIT = 80;
const NEARBY_PLAYERS_BOUNDS_PAD_RATIO = 0.15;
const PLAYER_LOCATION_MIN_MOVE_METERS = 2;
/** 제자리여도 위치를 다시 기록하는 주기 (NEARBY_PLAYERS_SINCE_SEC보다 충분히 짧게). */
const PLAYER_LOCATION_HEARTBEAT_MS = 15_000;
const MAP_ROTATION_STATE_COMMIT_INTERVAL_MS = 50;
const MAP_ROTATION_MIN_DEG_TO_COMMIT = 0.5;
const SPRITE_DIRECTION_LON_THRESHOLD = 0.000001;
const EDGE_INDICATOR_BOTTOM_SAFE_GAP = 8;
const EDGE_INDICATOR_FALLBACK_TOOLBAR_HEIGHT = 104;
const EMPTY_POINTS: MapPoint[] = [];

const normalizeHeadingDeg = (headingDeg: number): number => {
  let normalized = headingDeg % 360;
  if (normalized > 180) {
    normalized -= 360;
  }
  if (normalized <= -180) {
    normalized += 360;
  }
  return normalized;
};

/** 무법자 패널의 등급·권장 전력·예상 승률 줄 (서버와 같은 등급 계산). */
const outlawTierLines = (wildId: number, winRate: number | null | undefined): string[] => {
  const tier = outlawTierForId(wildId);
  const diff = difficultyOf(winRate ?? null);
  return [
    `난이도: ${OUTLAW_TIER_STARS[tier]}`,
    `추천: ${OUTLAW_AUTO_ADVICE[tier]}`,
    ...(typeof winRate === "number" ? [`예상 승률: ${winRate}% (${diff === "easy" ? "쉬움" : diff === "even" ? "보통" : "어려움"})`] : []),
  ];
};
/** 무법자 이름표 난이도 클래스 */
const outlawDiffClass = (winRate: number | null | undefined): string => {
  const d = difficultyOf(winRate ?? null);
  return d ? `unit-pin-outlaw-${d}` : "";
};

/** 코드 생성 중립성 마커 prefix (DB Row 없이 사용). */
const NEUTRAL_EVENT_PREFIX = "neutral-";

const isNeutralEventKey = (eventKey?: string | null): boolean =>
  (eventKey ?? "").trim().startsWith(NEUTRAL_EVENT_PREFIX);

const buildNeutralPanel = (label?: string, eventKey?: string, lat?: number, lon?: number): MarkerPanel => ({
  title: "산적 산채",
  lines: [],
  eventKey: eventKey?.trim() || undefined,
  lat: Number.isFinite(lat) ? lat : undefined,
  lon: Number.isFinite(lon) ? lon : undefined,
});

/** 중립성 인식 범위 반경 (m). */
const NEUTRAL_RANGE_RADIUS_M = 15;

/** 영토전 도보 가능 영역 오버레이 (도로 버퍼 래스터, 겹쳐도 단일 알파). */
const WALKABLE_GRID_OPACITY = 0.5;
const WALKABLE_BORDER_OPACITY = 0.9;

/** 지도 마커와 축성 미리보기가 공유하는 외관. */
const CASTLE_IMAGE_BY_KIND: Record<"lord" | "noble", string> = {
  lord: "/markers/castle-t1.webp",
  noble: FORTRESS_IMAGE,
};

const BANDIT_STOCKADE_IMAGE = "/markers/bandit-stockade.webp?v=2";
// 영주성·요새 마커는 성 안 장면의 본관·성벽·망루 모델을 그대로 렌더한 그림이다.
// 단계는 본관 레벨 기준으로 성 안과 같게 나눈다: 1~3 목책, 4~6 토성, 7~9 석성, 10 대성.
const castleTier = (level: number): number => (level >= 10 ? 4 : level >= 7 ? 3 : level >= 4 ? 2 : 1);
function buildingMarkerImage(neutral: boolean, kind: string | null, damaged: boolean, tier = 1): string | null {
  if (neutral) return BANDIT_STOCKADE_IMAGE;
  if (kind === "lord") return `/markers/castle-t${Math.min(4, Math.max(1, tier))}${damaged ? "-damaged" : ""}.webp`;
  if (kind === "noble") return damaged ? FORTRESS_IMAGE.replace(".webp", "-damaged.webp") : FORTRESS_IMAGE;
  return null;
}

/** 지도 건물 마커 크기 (px). 영주성은 성곽 전체를 담은 그림이라 더 크게 그린다. */
const BUILDING_MARKER_PX = 54;
const buildingMarkerPx = (kind: string | null): number => (kind === "lord" ? 80 : kind === "noble" ? 72 : BUILDING_MARKER_PX);

const appendBuildingMarkerImage = (element: HTMLElement, src: string, size = BUILDING_MARKER_PX): void => {
  const image = document.createElement("img");
  image.src = src;
  image.alt = "";
  image.style.width = `${size}px`;
  image.style.height = `${size}px`;
  image.style.filter = "drop-shadow(0 2px 3px rgba(0,0,0,0.55))";
  element.appendChild(image);
};

/** 축성 자리 고르기. site는 누른 곳에서 가장 가까운 길가, problem은 거기에 세울 수 없는 까닭이다 (빈 글이면 살피는 중). */
type CastlePlacement = CastleBuildDraft & {
  site: { lat: number; lon: number; dong: string } | null;
  problem: string | null;
};
/** 누른 곳에서 이만큼 안에 길이 있어야 성을 세운다 (m). */
const CASTLE_ROAD_SNAP_M = 200;

/** 마우스 커서를 따라다니는 축성 고스트 (자체 리렌더로 격리). */
function CastlePlacementGhost({ src, size = BUILDING_MARKER_PX }: { src: string; size?: number }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      setPos({ x: e.clientX, y: e.clientY });
    };
    window.addEventListener("mousemove", onMove, { passive: true });
    return () => {
      window.removeEventListener("mousemove", onMove);
    };
  }, []);
  if (!pos) {
    return null;
  }
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed left-0 top-0 z-[1150]"
      style={{ transform: `translate(${pos.x - size / 2}px, ${pos.y - size / 2}px)` }}
    >
      <img
        src={src}
        alt=""
        style={{ width: size, height: size, opacity: 0.85, filter: "drop-shadow(0 2px 3px rgba(0,0,0,0.55))" }}
      />
    </div>
  );
}

/** 행정구역 GeoJSON에서 좌표를 포함하는 피처의 정규 코드를 찾는다. */
const findAdminCodeAt = (
  collection: GeoJSON.FeatureCollection | null,
  lon: number,
  lat: number
): string | null => {
  if (!collection || !Array.isArray(collection.features)) {
    return null;
  }
  const inRing = (ring: number[][], x: number, y: number): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const xi = ring[i][0];
      const yi = ring[i][1];
      const xj = ring[j][0];
      const yj = ring[j][1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
  for (const feature of collection.features) {
    const geometry = feature.geometry as
      | { type?: unknown; coordinates?: unknown }
      | null;
    if (!geometry || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) {
      continue;
    }
    const polys = (
      geometry.type === "Polygon"
        ? [geometry.coordinates]
        : geometry.coordinates
    ) as number[][][][];
    let inside = false;
    for (const poly of polys) {
      if (Array.isArray(poly) && poly.length > 0 && inRing(poly[0] as number[][], lon, lat)) {
        inside = !inside;
      }
    }
    if (!inside) {
      continue;
    }
    const props = feature.properties as Record<string, unknown> | null;
    const raw = props?.["_normCode"] ?? props?.["code"];
    if (typeof raw === "string" && raw) {
      return raw;
    }
  }
  return null;
};

/** 플레이어 중심 중립성 로딩 반경/갱신 간격 (m). */
const NEUTRAL_OFFICE_RADIUS_M = 20000;
const NEUTRAL_OFFICE_REFRESH_M = 500;

type NeutralOfficeRow = {
  key: string;
  name: string;
  lat: number;
  lon: number;
  dong: string;
};

let neutralOfficeCache: Promise<NeutralOfficeRow[]> | null = null;

const loadNeutralOffices = (): Promise<NeutralOfficeRow[]> => {
  if (!neutralOfficeCache) {
    neutralOfficeCache = fetch("/boundaries/kor_offices.json", { credentials: "omit" })
      .then((res) => (res.ok ? res.json() : []))
      .then((json: unknown) => {
        if (!Array.isArray(json)) {
          return [];
        }
        return (json as unknown[]).filter(
          (row): row is NeutralOfficeRow =>
            typeof row === "object" &&
            row !== null &&
            typeof (row as NeutralOfficeRow).key === "string" &&
            typeof (row as NeutralOfficeRow).name === "string" &&
            Number.isFinite((row as NeutralOfficeRow).lat) &&
            Number.isFinite((row as NeutralOfficeRow).lon)
        );
      })
      .catch(() => []);
  }
  return neutralOfficeCache;
};

const formatEdgeIndicatorDistance = (distanceMeters: number): string => {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    return "-";
  }

  if (distanceMeters < 100) {
    return `${distanceMeters.toFixed(1)}m`;
  }

  if (distanceMeters < 1000) {
    return `${Math.round(distanceMeters)}m`;
  }

  const distanceKm = distanceMeters / 1000;
  if (distanceKm < 10) {
    return `${distanceKm.toFixed(2)}km`;
  }

  if (distanceKm < 100) {
    return `${distanceKm.toFixed(1)}km`;
  }

  const roundedKm = Math.round(distanceKm);
  if (roundedKm > 999) {
    return "999km+";
  }

  return `${roundedKm}km`;
};

const projectToEdge = (
  width: number,
  height: number,
  pointX: number,
  pointY: number,
  padding: number,
  bounds?: {
    minX?: number;
    maxX?: number;
    minY?: number;
    maxY?: number;
  }
): { left: number; top: number; angle: number } | null => {
  const centerX = width / 2;
  const centerY = height / 2;
  const deltaX = pointX - centerX;
  const deltaY = pointY - centerY;

  if (deltaX === 0 && deltaY === 0) {
    return null;
  }

  const minX = bounds?.minX ?? padding;
  const maxX = bounds?.maxX ?? width - padding;
  const minY = bounds?.minY ?? padding;
  const maxY = bounds?.maxY ?? height - padding;

  const scaleCandidates: number[] = [];
  if (deltaX > 0) {
    scaleCandidates.push((maxX - centerX) / deltaX);
  } else if (deltaX < 0) {
    scaleCandidates.push((minX - centerX) / deltaX);
  }

  if (deltaY > 0) {
    scaleCandidates.push((maxY - centerY) / deltaY);
  } else if (deltaY < 0) {
    scaleCandidates.push((minY - centerY) / deltaY);
  }

  const scale = scaleCandidates
    .filter((candidate) => Number.isFinite(candidate) && candidate > 0)
    .sort((a, b) => a - b)[0];

  if (scale === undefined) {
    return null;
  }

  const left = Math.min(maxX, Math.max(minX, centerX + deltaX * scale));
  const top = Math.min(maxY, Math.max(minY, centerY + deltaY * scale));
  const angle = (Math.atan2(deltaY, deltaX) * 180) / Math.PI + 90;

  return { left, top, angle };
};


/** 영토전 시작 위치 스토어 (시-도/군-구/동-읍 선택). 타입은 피커 참고. */

const getTerritoryStartStorageKey = (cacheKey: string): string =>
  `territory-start:${cacheKey}`;

export const readTerritoryStart = (cacheKey: string): TerritoryStart | null => {
  try {
    const raw = window.localStorage.getItem(getTerritoryStartStorageKey(cacheKey));
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as {
      lat?: unknown;
      lon?: unknown;
      sido?: unknown;
      sigungu?: unknown;
      dong?: unknown;
    };
    if (
      typeof parsed.lat !== "number" ||
      typeof parsed.lon !== "number" ||
      typeof parsed.sido !== "string" ||
      typeof parsed.sigungu !== "string" ||
      typeof parsed.dong !== "string" ||
      !Number.isFinite(parsed.lat) ||
      !Number.isFinite(parsed.lon) ||
      Math.abs(parsed.lat) > 90 ||
      Math.abs(parsed.lon) > 180
    ) {
      return null;
    }
    return {
      lat: parsed.lat,
      lon: parsed.lon,
      sido: parsed.sido,
      sigungu: parsed.sigungu,
      dong: parsed.dong,
    };
  } catch {
    return null;
  }
};

export const writeTerritoryStart = (cacheKey: string, start: TerritoryStart): void => {
  try {
    window.localStorage.setItem(getTerritoryStartStorageKey(cacheKey), JSON.stringify(start));
  } catch {
  }
};

export default function CurrentLocationMap({
  locationCacheKey,
  accountLabel,
  className,
  points: initialPoints = EMPTY_POINTS,
  playerNickname,
  initialSettings = DEFAULT_MAP_USER_SETTINGS,
  territoryEnabled = false,
  missionKey,
}: CurrentLocationMapProps) {
  const router = useRouter();
  useEffect(() => territoryEnabled ? watchFirstPlay(JSON.stringify([missionKey, locationCacheKey]), false, missionKey) : undefined, [territoryEnabled, missionKey, locationCacheKey]);
  const council = useNationCouncil(territoryEnabled);
  const [tileError, setTileError] = useState<string | null>(null);
  const [isMapReady, setIsMapReady] = useState(false);
  const [dialog, setDialog] = useState<MapDialog | null>(null);
  const openDialog = useCallback((next: MapDialog, onlyIfIdle = false): void => {
    setDialog((current) => {
      if (current?.kind === "battle" || (onlyIfIdle && current !== null)) return current;
      // 비동기 응답이 이미 닫은 목록 위에 상세 화면을 다시 열지 않게 한다.
      if (next.parent && next.parent !== current) return current;
      if (next.kind === "action" && current?.kind === "sheet") return { ...next, parent: current };
      return next;
    });
  }, []);
  const closeDialog = useCallback((kind: MapDialog["kind"]): void => {
    setDialog((current) => current?.kind === kind ? current.parent ?? null : current);
  }, []);
  const markerPanel = dialog?.kind === "marker" ? dialog.panel : null;
  const [showPanelEventKey, setShowPanelEventKey] = useState(false);
  const [zoomLevel, setZoomLevel] = useState<number>(() => {
    return DEFAULT_ZOOM_LEVEL;
  });
  const [castlePlacement, setCastlePlacement] = useState<CastlePlacement | null>(null);
  // 성 자리를 고를 때는 확대해도 다른 나라 땅이 보여야 한다
  const showNationColors = zoomLevel >= 1 && (zoomLevel < 15 || castlePlacement !== null);

  const [isHeadingUpMode, setIsHeadingUpMode] = useState(false);
  const [mapRotationDeg, setMapRotationDeg] = useState(0);
  const [compassIconDataUrl, setCompassIconDataUrl] = useState<string | null>(null);
  const [edgeIndicatorIconDataUrl, setEdgeIndicatorIconDataUrl] = useState<string | null>(null);
  // 영토전 시작 위치 (GPS 미사용 모드). 없으면 선택 모달이 뜬다.
  const [territoryStart, setTerritoryStart] = useState<TerritoryStart | null>(null);
  const [startRestored, setStartRestored] = useState(false);
  const startPickerOpen = dialog?.kind === "start";
  useEffect(() => {
    try {
      setTerritoryStart(readTerritoryStart(locationCacheKey));
    } catch {
      setTerritoryStart(null);
    }
    setStartRestored(true);
    setDialog(null);
  }, [locationCacheKey]);
  // 영주(플레이어) 이동 주문 (부대와 동일한 이동 지시 방식, 클라이언트 권위).
  // 주문 종료(도착/중지) 후에는 그 자리 정착 지점에서 머문다. 정착지와 진행 중
  // 주문은 localStorage에 저장해 창을 닫았다 열어도 이어받는다.
  const LORD_BASE_STORAGE_KEY = `lord-move-base:${locationCacheKey}`;
  const LORD_ORDER_STORAGE_KEY = `lord-move-order:${locationCacheKey}`;
  const readStoredLordBase = (): { lat: number; lon: number } | null => {
    try {
      const raw = window.localStorage.getItem(LORD_BASE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { lat?: unknown; lon?: unknown };
      if (typeof parsed.lat !== "number" || typeof parsed.lon !== "number") return null;
      if (!Number.isFinite(parsed.lat) || !Number.isFinite(parsed.lon)) return null;
      return { lat: parsed.lat, lon: parsed.lon };
    } catch {
      return null;
    }
  };
  const readStoredLordOrder = (): UnitMoveTarget | null => {
    try {
      const raw = window.localStorage.getItem(LORD_ORDER_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<UnitMoveTarget>;
      if (
        typeof parsed.fromLat !== "number" || typeof parsed.fromLon !== "number" ||
        typeof parsed.lat !== "number" || typeof parsed.lon !== "number" ||
        typeof parsed.startedAt !== "number" || typeof parsed.endsAt !== "number"
      ) {
        return null;
      }
      const build = parsed.buildHome;
      const buildHome = build && typeof build.name === "string" && typeof build.dong === "string" &&
        typeof build.lat === "number" && typeof build.lon === "number" ? build : undefined;
      // 화면을 닫은 사이 끝난 이동도 돌려준다. 받는 쪽이 바로 도착 처리해 목적지에 선다.
      return {
        fromLat: parsed.fromLat, fromLon: parsed.fromLon,
        lat: parsed.lat, lon: parsed.lon,
        startedAt: parsed.startedAt, endsAt: parsed.endsAt,
        returnCastleKey: typeof parsed.returnCastleKey === "string" ? parsed.returnCastleKey : undefined,
        buildHome,
        ...(parsed.defeated === true ? { defeated: true as const } : {}),
        via: null,
        path: Array.isArray(parsed.path) ? parsed.path : null,
        ...(Array.isArray(parsed.rides) && parsed.rides.every(isFerryRide) ? { rides: parsed.rides } : {}),
      };
    } catch {
      return null;
    }
  };
  const [lordGarrisonCastle, setLordGarrisonCastle] = useState<string | null>(null);
  const [playerMoveTarget, setPlayerMoveTarget] = useState<UnitMoveTarget | null>(null);
  const [playerManualBase, setPlayerManualBase] = useState<{ lat: number; lon: number } | null>(null);
  useEffect(() => {
    try {
      const savedOrder = readStoredLordOrder();
      if (savedOrder) {
        setPlayerMoveTarget(savedOrder);
      } else {
        const savedBase = readStoredLordBase();
        if (savedBase) {
          setPlayerManualBase(savedBase);
        }
      }
    } catch {
      // 무시
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [playerMoveTick, setPlayerMoveTick] = useState(0);
  useEffect(() => {
    if (!playerMoveTarget) {
      return;
    }
    let cancelled = false;
    let timer: number;
    const settle = async (): Promise<void> => {
      let base = { lat: playerMoveTarget.lat, lon: playerMoveTarget.lon };
      if (playerMoveTarget.returnCastleKey) {
        try {
          const response = await fetch("/api/units/garrison", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ unitId: "lord", castleKey: playerMoveTarget.returnCastleKey, mode: "in", ...base }),
          });
          if (cancelled) return;
          if (response.status >= 500) throw new Error("retry");
          const result = await response.json();
          if (cancelled) return;
          if (response.ok && result.ok) {
            setLordGarrisonCastle(result.lordGarrisonCastle);
            base = { lat: result.lat, lon: result.lon };
            setPlacementNotice({ id: Date.now(), message: "영주가 성에 도착해 주둔합니다." });
          } else {
            setPlacementNotice({ id: Date.now(), message: result.code === "garrison_full"
              ? "주둔이 가득 차 성 앞에서 기다립니다." : "성 밖에서 기다립니다." });
          }
        } catch {
          if (!cancelled) timer = window.setTimeout(() => void settle(), 15000);
          return;
        }
      }
      if (playerMoveTarget.buildHome) {
        const { name, dong, lat, lon } = playerMoveTarget.buildHome;
        try {
          const response = await fetch("/api/castles", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dongCode: dong, name, lat, lon }),
          });
          if (response.status >= 500) throw new Error("retry");
          const result = (await response.json()) as { ok: boolean; message: string };
          // 성이 섰으면 그 사이 이동을 바꿨더라도 알린다
          if (result.ok) {
            window.dispatchEvent(new Event("nation-territory-changed"));
            milestone("castle");
            setFoundedHome(name);
            void fetchCity();
          }
          if (cancelled) return;
          if (!result.ok) setPlacementNotice({ id: Date.now(), message: result.message });
        } catch {
          if (!cancelled) timer = window.setTimeout(() => void settle(), 15000);
          return;
        }
      }
      try {
        window.localStorage.setItem(LORD_BASE_STORAGE_KEY, JSON.stringify(base));
        window.localStorage.removeItem(LORD_ORDER_STORAGE_KEY);
      } catch { /* 저장소가 비활성화되어도 현재 위치는 유지한다. */ }
      setPlayerManualBase(base);
      setPlayerMoveTarget(null);
    };
    const tick = (): void => {
      if (Date.now() >= playerMoveTarget.endsAt) {
        void settle();
        return;
      }
      noteMapTravel();
      setPlayerMoveTick((t) => t + 1);
      timer = window.setTimeout(tick, Math.min(500, playerMoveTarget.endsAt - Date.now()));
    };
    tick();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [playerMoveTarget, LORD_BASE_STORAGE_KEY, LORD_ORDER_STORAGE_KEY]);
  // 플레이어 위치 단일 진실 공급원.
  // - 영주 이동 주문이 있으면 주문 경로를 따라 이동 (부대와 동일한 보간).
  // - 영토전이면 저장된 시작 위치.
  const playerLocation = useMemo(() => {
    if (playerMoveTarget) {
      const pos = positionAtMoveTarget(playerMoveTarget, Date.now());
      if (Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
        return { lat: pos.lat, lon: pos.lon };
      }
    }
    if (playerManualBase && Number.isFinite(playerManualBase.lat) && Number.isFinite(playerManualBase.lon)) {
      return { lat: playerManualBase.lat, lon: playerManualBase.lon };
    }
    if (territoryEnabled) {
      if (
        territoryStart &&
        Number.isFinite(territoryStart.lat) &&
        Number.isFinite(territoryStart.lon)
      ) {
        return { lat: territoryStart.lat, lon: territoryStart.lon };
      }
      return null;
    }
    return null;
  }, [playerMoveTarget, playerManualBase, territoryEnabled, territoryStart, playerMoveTick]);
  // 최신 플레이어 위치 ref (영주 이동 중 500ms마다 바뀌는 객체를 이펙트 의존성 없이 읽기 위함).
  const playerLocationRef = useRef(playerLocation);
  useLayoutEffect(() => {
    playerLocationRef.current = playerLocation;
  }, [playerLocation]);
  // 주변 플레이어 폴링이 최신 영토전 상태를 읽기 위한 ref.
  const territoryEnabledRef = useRef(territoryEnabled);
  const territoryStartRef = useRef(territoryStart);
  useLayoutEffect(() => {
    territoryEnabledRef.current = territoryEnabled;
    territoryStartRef.current = territoryStart;
  }, [territoryEnabled, territoryStart]);
  // 약 100m 격자 좌표 (위치 변화에 둔감해도 되는 이펙트의 의존성용).
  const playerGridLat = playerLocation ? Math.round(playerLocation.lat * 1000) : null;
  const playerGridLon = playerLocation ? Math.round(playerLocation.lon * 1000) : null;
  // ?vdebug=1 뷰포트 진단 오버레이 (아이폰 UI 잘림 원인 특정용).
  const [viewportDebugLines, setViewportDebugLines] = useState<string[]>([]);
  useEffect(() => {
    if (!isViewportDebugEnabled()) {
      return;
    }
    const measure = (): void => {
      try {
        const vv = window.visualViewport;
        const de = document.documentElement;
        const lines = [
          `inner ${window.innerWidth}x${window.innerHeight}`,
          `visual ${Math.round(vv?.width ?? -1)}x${Math.round(vv?.height ?? -1)} scale=${(vv?.scale ?? -1).toFixed(2)} left=${Math.round(vv?.offsetLeft ?? 0)} top=${Math.round(vv?.offsetTop ?? 0)}`,
          `de client ${de.clientWidth} scroll ${de.scrollWidth}x${de.scrollHeight}`,
          `body scroll ${document.body.scrollWidth}`,
        ];
        const over: Array<{ tag: string; cls: string; right: number; bottom: number }> = [];
        const all = document.querySelectorAll("*");
        for (let i = 0; i < all.length; i += 1) {
          const el = all[i] as HTMLElement;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) {
            continue;
          }
          if (r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1) {
            over.push({
              tag: el.tagName.toLowerCase(),
              cls: (el.className && typeof el.className === "string" ? el.className : "").split(" ").slice(0, 3).join("."),
              right: Math.round(r.right),
              bottom: Math.round(r.bottom),
            });
            if (over.length >= 200) {
              break;
            }
          }
        }
        over.sort((a, b) => Math.max(b.right - window.innerWidth, b.bottom - window.innerHeight) - Math.max(a.right - window.innerWidth, a.bottom - window.innerHeight));
        for (const o of over.slice(0, 6)) {
          lines.push(`OVER ${o.tag}.${o.cls} r=${o.right} b=${o.bottom}`);
        }
        setViewportDebugLines(lines);
      } catch {
        // 진단 실패 무시
      }
    };
    measure();
    const t = window.setInterval(measure, 2000);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, []);
  const [clusterUnits, setClusterUnits] = useState<ClusterUnit[]>([]);
  const territoryCastleKey = dialog?.kind === "castle" ? dialog.castleKey : null;
  const castleAtRef = useRef<(point: { x: number; y: number }, rival?: { lat: number; lng: number }) => string | null>(() => null);
  const openCastle = useCallback((castleKey: string): void => openDialog({ kind: "castle", castleKey }), [openDialog]);

  // 영토 색칠용 성 소유 현황 (동 → 소유자). 30초 폴링.
  interface TerritoryOwnedCastle {
    castleKey: string;
    kind: string;
    lat: number | null;
    lon: number | null;
    name: string;
    owner: string | null;
    ownerNickname: string;
    dong: string;
    mine: boolean;
    /** 짓고 있는 요새 */
    building: boolean;
    /** 성 주인의 국가 (없으면 null) */
    nationId: string | null;
    nationName: string | null;
    nationSolo: boolean;
    /** 나와의 관계 */
    relation: TerritoryRelation;
    /** 이 성에 쌓인 공성 게이지 최대값 / 우리 국가 게이지 */
    siegeGauge: number;
    mySiegeGauge: number;
    /** 주둔 부대 수 (내 성만) */
    garrison: number;
  }
  const [regions, setRegions] = useState<Array<{ dong: string; id: string; name: string; relation: TerritoryRelation; foreign: boolean }>>([]);
  const [joinRequestCastle, setJoinRequestCastle] = useState<string | null>(null);
  const [territoryCastles, setTerritoryCastles] = useState<TerritoryOwnedCastle[]>([]);
  // 성은 접속한 뒤에도 생기고 무너지므로, 첫 화면의 지점 대신 성 목록의 자리를 그린다.
  const [listedPoints, setListedPoints] = useState<MapPoint[] | null>(null);
  const points = listedPoints ?? initialPoints;
  const [castleBlocks, setCastleBlocks] = useState<CastleBlock[]>([]);
  // 다른 사람의 편. 목록에 없으면 그 외 세력(foe)이다.
  const [playerSides, setPlayerSides] = useState<Readonly<Record<string, CastleSide>>>({});
  const playerSidesRef = useRef(playerSides);
  useLayoutEffect(() => {
    playerSidesRef.current = playerSides;
  }, [playerSides]);
  // 성 종류표 (지도 마커 아이콘 구분용: 영주성/요새). 같은 /api/castles/list 폴링에서 파생한다.
  const [castleKindMap, setCastleKindMap] = useState<Map<string, { kind: string; tier: number; side: CastleSide; burn: CastleBurn; building: boolean }>>(new Map());
  // 내구도가 깎인 성 키 (hp < maxHp). 영주성 손상 이미지 표시용. 같은 폴링에서 파생한다.
  const [castleDamagedKeys, setCastleDamagedKeys] = useState<Set<string>>(() => new Set());
  const castleDamagedSigRef = useRef<string | null>(null);
  // 폴링 결과가 같으면 setState를 생략해 영토 색칠 레이어 재스타일을 막는다.
  const territoryCastlesSigRef = useRef<string | null>(null);
  const castleKindSigRef = useRef<string | null>(null);
  // 성 종류표 첫 로드 완료 여부. false인 동안에는 성 마커를 만들지 않는다
  // (종류를 몰라 구 병사 스프라이트가 잠깐 보이는 깜빡임을 막기 위함).
  const castleKindsLoadedRef = useRef(false);
  useEffect(() => {
    if (!territoryEnabled) {
      territoryCastlesSigRef.current = null;
      castleKindsLoadedRef.current = false;
      setTerritoryCastles([]);
      setRegions([]);
      return;
    }
    let cancelled = false;
    let completion = 0;
    const sides = new Map<string, CastleSide>();
    const load = async (): Promise<void> => {
      try {
        const res = await fetch("/api/castles/list", { credentials: "include" });
        const data = (await res.json()) as {
          ok?: unknown;
          now?: number;
          castles?: unknown;
          joinRequestCastle?: string | null;
          blocks?: CastleBlock[] | null;
          playerSides?: Record<string, "friend" | "war"> | null;
          regions?: typeof regions;
        };
        if (cancelled || data?.ok !== true || !Array.isArray(data.castles)) {
          return;
        }
        const approved = Array.isArray(data.regions) ? data.regions : [];
        setRegions(prev => JSON.stringify(prev) === JSON.stringify(approved) ? prev : approved);
        const blocks = data.blocks;
        if (Array.isArray(blocks)) setCastleBlocks(prev => JSON.stringify(prev) === JSON.stringify(blocks) ? prev : blocks);
        const people = data.playerSides;
        if (people) setPlayerSides(prev => JSON.stringify(prev) === JSON.stringify(people) ? prev : people);
        setJoinRequestCastle(data.joinRequestCastle ?? null);
        const next: TerritoryOwnedCastle[] = [];
        const nextPoints: MapPoint[] = [];
        const nextKinds: typeof castleKindMap = new Map();
        const nextDamaged = new Set<string>();
        // 공사가 끝나는 순간 완성된 모습으로 바꾼다.
        window.clearTimeout(completion);
        const wait = Math.min(...(data.castles as { readyAt?: number | null }[]).map((c) => c.readyAt ?? Infinity)) - Number(data.now);
        if (wait < 2 ** 31) completion = window.setTimeout(onChange, Math.max(0, wait) + 300);
        for (const row of data.castles as Record<string, unknown>[]) {
          if (typeof row.castleKey === "string" && typeof row.kind === "string") {
            const key = row.castleKey.trim();
            // 국가 조회가 실패한 회차(friendly가 null)에는 이전 표시를 유지한다.
            const side: CastleSide = row.mine === true ? "mine"
              : typeof row.friendly !== "boolean" ? sides.get(key) ?? "foe"
              : row.friendly ? "friend" : row.relation === "war" ? "war" : "foe";
            sides.set(key, side);
            // 항구와 역참은 전국 고정 자리라 아래 마커가 따로 그린다
            if (!townOf(key) && typeof row.id === "number" && typeof row.lat === "number" && typeof row.lon === "number") {
              nextPoints.push({ id: row.id, lat: row.lat, lon: row.lon, label: typeof row.name === "string" ? row.name : undefined, eventType: "castle", eventKey: key });
            }
            nextKinds.set(key, { kind: row.kind, tier: castleTier(Number(row.keepLevel)), side, building: typeof row.readyAt === "number",
              // 전투는 내구도가 아니라 공성 게이지를 올리므로 게이지로 불길을 정한다.
              burn: castleBurn(Number(row.siegeGauge) || 0, Number(row.hp) < Number(row.maxHp)) });
          }
          if (
            typeof row.castleKey === "string" &&
            typeof row.hp === "number" &&
            typeof row.maxHp === "number" &&
            row.hp < row.maxHp
          ) {
            nextDamaged.add(row.castleKey.trim());
          }
          if (
            typeof row.castleKey !== "string" ||
            typeof row.dong !== "string" ||
            (row.owner !== null && typeof row.owner !== "string")
          ) {
            continue;
          }
          next.push({
            castleKey: row.castleKey,
            kind: typeof row.kind === "string" ? row.kind : "",
            lat: typeof row.lat === "number" ? row.lat : null,
            lon: typeof row.lon === "number" ? row.lon : null,
            name: typeof row.name === "string" ? row.name : row.castleKey,
            owner: (row.owner as string | null) ?? null,
            ownerNickname: typeof row.ownerNickname === "string" ? row.ownerNickname : "",
            dong: row.dong,
            mine: row.mine === true,
            building: typeof row.readyAt === "number",
            nationId: typeof row.nationId === "string" ? row.nationId : null,
            nationName: typeof row.nationName === "string" ? row.nationName : null,
            nationSolo: row.nationSolo !== false,
            relation: isTerritoryRelation(row.relation) ? row.relation : row.mine === true ? "mine" : "none",
            siegeGauge: typeof row.siegeGauge === "number" ? row.siegeGauge : 0,
            mySiegeGauge: typeof row.mySiegeGauge === "number" ? row.mySiegeGauge : 0,
            garrison: typeof row.garrison === "number" ? row.garrison : 0,
          });
        }
        if (cancelled) {
          return;
        }
        castleKindsLoadedRef.current = true;
        setListedPoints((prev) => JSON.stringify(prev) === JSON.stringify(nextPoints) ? prev : nextPoints);
        const sig = JSON.stringify(
          next.map((c) => [
            c.castleKey, c.kind, c.name, c.owner, c.ownerNickname, c.dong, c.mine, c.building,
            c.nationId, c.nationName, c.relation, c.siegeGauge, c.mySiegeGauge, c.garrison,
          ]),
        );
        if (sig !== territoryCastlesSigRef.current) {
          territoryCastlesSigRef.current = sig;
          setTerritoryCastles(next);
        }
        const kindSig = JSON.stringify([...nextKinds.entries()]);
        if (kindSig !== castleKindSigRef.current) {
          castleKindSigRef.current = kindSig;
          setCastleKindMap(nextKinds);
        }
        const damagedSig = JSON.stringify([...nextDamaged].sort());
        if (damagedSig !== castleDamagedSigRef.current) {
          castleDamagedSigRef.current = damagedSig;
          setCastleDamagedKeys(nextDamaged);
        }
      } catch {
        // 조회 실패 시 기존 색 유지
      }
    };
    // 성 화면이 지도를 가린 동안 바뀐 것도 닫자마자 보이도록 가려져 있어도 불러온다
    const onChange = (): void => void load();
    const stopPolling = pollActiveMap(load, 30_000);
    window.addEventListener("nation-territory-changed", onChange);
    return () => {
      window.removeEventListener("nation-territory-changed", onChange);
      window.clearTimeout(completion);
      cancelled = true;
      stopPolling();
    };
  }, [territoryEnabled]);

  const ownedDongMap = useMemo(() => new Map<string, TerritoryDongOwner>(
    showNationColors ? regions.map(r => [r.dong, { colorKey: r.id, label: r.name, relation: r.relation }]) : [],
  ), [regions, showNationColors]);
  // 행정경계 레이어 생성 시 최신 소유 현황을 읽기 위한 ref (소유 변경은 setStyle 이펙트가 반영).
  const ownedDongMapRef = useRef(ownedDongMap);
  useLayoutEffect(() => {
    ownedDongMapRef.current = ownedDongMap;
  }, [ownedDongMap]);
  const joinableCastleKeys = useMemo(() => new Set(territoryCastles
    .filter(c => !c.building && showsCastleMembership(c.kind, c.owner, c.mine))
    .map(c => c.castleKey)), [territoryCastles]);
  // 내 요새 수 (다음 요새의 비용·시간·한도 기준). 짓고 있는 곳과 빼앗은 곳도 센다.
  const fortressCount = territoryCastles.filter((c) => c.mine && c.kind === "noble").length;
  const ownTerritories = useMemo(() => territoryCastles.filter((c) => c.mine), [territoryCastles]);
  const finishedCastleKeys = territoryCastles.filter((c) => c.mine && !c.building).map((c) => c.castleKey);
  // 내가 주인인 성 키 (성 메뉴 "나의 성" 목록용).
  const ownedCastleKeys = useMemo(
    () => territoryCastles.filter((c) => c.mine).map((c) => c.castleKey),
    [territoryCastles],
  );
  // 성 키 → 이름 (성 메뉴 표시용).
  const castleNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const c of territoryCastles) {
      if (c.name) {
        map[c.castleKey] = c.name;
      }
    }
    return map;
  }, [territoryCastles]);
  const territoryLegend = useMemo(() => {
    const byKey = new Map<string, { label: string; relation: TerritoryRelation; dongs: Set<string> }>();
    ownedDongMap.forEach(({ colorKey, label, relation }, dong) => {
      let entry = byKey.get(colorKey);
      if (!entry) {
        entry = { label, relation, dongs: new Set<string>() };
        byKey.set(colorKey, entry);
      }
      entry.dongs.add(dong);
    });
    return [...byKey.entries()]
      .map(([colorKey, entry]) => ({ colorKey, label: entry.label, relation: entry.relation, count: entry.dongs.size }))
      .sort((a, b) => (a.relation === "mine" ? -1 : b.relation === "mine" ? 1 : b.count - a.count));
  }, [ownedDongMap]);
  // 공성 게이지가 쌓인 성 (지도 게이지 표시용)
  const siegeCastles = useMemo(
    () =>
      territoryCastles
        .filter((c) => c.siegeGauge > 0)
        .map((c) => ({ castleKey: c.castleKey.trim(), gauge: c.siegeGauge, mine: c.mySiegeGauge })),
    [territoryCastles],
  );
  const [foundedHome, setFoundedHome] = useState<string | null>(null);
  const [placementBusy, setPlacementBusy] = useState(false);
  const [placementNotice, setPlacementNotice] = useState<{ id: number; message: string } | null>(null);
  const [battleWins, setBattleWins] = useState<number | null>(null);
  const [lordInjuredUntil, setLordInjuredUntil] = useState<number | null>(null);
  const [walkableTick, setWalkableTick] = useState(0);
  const prefetchedWalkableIds = useRef<string[] | null>(null);
  const [surfaceTiles, setSurfaceTiles] = useState<GridFull[]>([]);
  const [walkableSurface, setWalkableSurface] = useState<WalkableSurface | null>(null);
  const [walkableLoading, setWalkableLoading] = useState(false);
  const walkableLoadingRef = useRef(false);
  const walkableLoadStartRef = useRef(0);
  // 대기 중인 동 수 (스피너 표시용).
  const [walkablePending, setWalkablePending] = useState<{ done: number; total: number } | null>(null);
  const walkablePendingRef = useRef("");
  const setWalkablePendingOnce = (done: number, total: number): void => {
    const sig = `${done}/${total}`;
    if (walkablePendingRef.current !== sig) {
      walkablePendingRef.current = sig;
      setWalkablePending({ done, total });
    }
  };
  // 오버레이 동 집합은 GPS 좌표가 아니라 '동' 단위로만 바뀐다.
  // 같은 동 안에 있으면 GPS가 흔들려도 재계산하지 않고,
  // 플레이어가 다른 동으로 넘어가거나 사용자가 다른 동을 클릭했을 때만 갱신한다.
  const overlayIdsRef = useRef<string[] | null>(null);
  const overlayDongKeyRef = useRef("");
  const getStableOverlayIds = (base: { lat: number; lon: number }): string[] => {
    const baseDongIds = getWalkableDongIdsAt(base.lat, base.lon).slice().sort();
    const forceKey = `${moveTargetCenter?.lat ?? ""},${moveTargetCenter?.lon ?? ""}|${selectedAdminCode ?? ""}|${routeDongKey}`;
    let overlayIds = overlayIdsRef.current;
    if (baseDongIds.length === 0 && overlayIds) {
      // 데이터 공백 지대에서는 이전 집합을 유지한다 (후보 찜찜 방지).
      return overlayIds;
    }
    const key = `${baseDongIds.join(",")}|${forceKey}`;
    if (!overlayIds || overlayDongKeyRef.current !== key) {
      overlayIds = getWalkableOverlayDongIds(base);
      overlayIdsRef.current = overlayIds;
      overlayDongKeyRef.current = key;
      wlog("overlay recalc", `dongs:${baseDongIds.join(",") || "(none)"}`, `total:${overlayIds.length}`);
    }
    return overlayIds;
  };
  const setWalkableLoadingOnce = (value: boolean): void => {
    if (walkableLoadingRef.current !== value) {
      walkableLoadingRef.current = value;
      setWalkableLoading(value);
    }
    if (!value) {
      walkableLoadStartRef.current = 0;
    }
  };
  /** 로딩이 25초를 넘기면 스피너를 강제로 내린다 (데이터 교착 시 UI 고착 방지). */
  const markWalkableWaiting = (): void => {
    const now = Date.now();
    if (walkableLoadStartRef.current === 0) {
      walkableLoadStartRef.current = now;
    }
    if (now - walkableLoadStartRef.current > 25000) {
      setWalkableLoadingOnce(false);
    } else {
      setWalkableLoadingOnce(true);
    }
  };
  const placementRef = useRef<CastlePlacement | null>(null);
  const adminGeoJsonRef = useRef<GeoJSON.FeatureCollection | null>(null);
  useEffect(() => {
    placementRef.current = castlePlacement;
  }, [castlePlacement]);

  // 내 전투 승리 수 (첫 명령 안내용)와 영주 부상.
  useEffect(() => {
    if (!territoryEnabled) {
      return;
    }
    let cancelled = false;
    void fetch("/api/territory/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (cancelled || !data || typeof data !== "object") {
          return;
        }
        const payload = data as { wins?: unknown; lordInjuredUntil?: unknown; serverNow?: unknown };
        if (typeof payload.wins === "number") setBattleWins(payload.wins);
        // 영주 부상 해제 시각 (서버 시각 → 내 기기 시각으로 보정).
        const skew = typeof payload.serverNow === "number" ? Date.now() - payload.serverNow : 0;
        setLordInjuredUntil(
          typeof payload.lordInjuredUntil === "number" ? payload.lordInjuredUntil + skew : null,
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [territoryEnabled]);

  // 영주 부상 표시: 부상 중이면 body에 lord-injured를 달아 CSS가 내 영주 마커에 부상 애니메이션을 입힌다.
  // 해제 시각이 지나면 자동으로 뗀다.
  useEffect(() => {
    const now = Date.now();
    const injured = lordInjuredUntil !== null && lordInjuredUntil > now;
    document.body.classList.toggle("lord-injured", injured);
    if (!injured) {
      return () => document.body.classList.remove("lord-injured");
    }
    const id = window.setTimeout(() => setLordInjuredUntil(null), (lordInjuredUntil as number) - now + 300);
    return () => {
      window.clearTimeout(id);
      document.body.classList.remove("lord-injured");
    };
  }, [lordInjuredUntil]);

  const [lordSelected, setLordSelected] = useState(false);
  const [army, setArmy] = useState<ArmyCount | null>(null);
  const [unitMarks, setUnitMarks] = useState<
    { id: string; name: string; lat: number; lon: number; mine: boolean; moving: boolean; selected: boolean; injured?: boolean; ship?: boolean; ownerId?: string; ownerName?: string; outlawTier?: 1 | 2 | 3; outlawWinRate?: number | null; moveTarget: UnitMoveTargetMark | null }[]
  >([]);
  const unitMarksRef = useRef<typeof unitMarks>([]);
  useEffect(() => {
    unitMarksRef.current = unitMarks;
  }, [unitMarks]);
  const wakeUnitMotion = useRef<(() => void) | null>(null);
  const unitMoveAnimationsRef = useRef(new Map<string, UnitMoveAnimation>());
  const otherUnitMoveLoopRef = useRef<number | null>(null);
  const [unitMarkerSelection, setUnitMarkerSelection] = useState<{ id: string; nonce: number } | null>(null);

  const [territoryTargetMarkerUrl, setTerritoryTargetMarkerUrl] = useState<string | null>(null);
  const unitMarkerSelectionNonceRef = useRef(0);
  const handleUnitMarkerClick = useCallback((unitId: string): void => {
    unitMarkerSelectionNonceRef.current += 1;
    setUnitMarkerSelection({ id: unitId, nonce: unitMarkerSelectionNonceRef.current });
  }, []);
  const clearUnitMarkerSelection = useCallback((): void => {
    setUnitMarkerSelection(null);
  }, []);


interface PoiMarkerEntry {
  marker: Marker;
  layers: import("leaflet").Layer[];
  /** poiMarkerByKeyRef 키 (단일 마커 eventKey). */
  eventKey: string | null;
}

interface UnitMoveAnimation {
  key: string;
  target: UnitMoveTarget;
  done: boolean;
  lastLon: number;
  /** 마지막으로 뱃머리를 돌린 자리 */
  at: { lat: number; lon: number };
  img: HTMLElement | null;
  painted?: { marker: Marker; point: Point; time: number };
}
  const unitLayerRef = useRef<LayerGroup | null>(null);
  const unitMarkerMapRef = useRef<Map<string, Marker>>(new Map());
  // 위성 마커 전체 재빌드 중복 실행 방지용 서명.
  const markerBuildSigRef = useRef<string | null>(null);
  // 비동기 청크 빌드 실행 id (구 실행 취소용).
  const markerBuildRunRef = useRef(0);
  // 위성 POI 마커 레지스트리 (클러스터/단일 마커 키 → 레이어). 줌만 바뀌면 바뀐 마커만 교체한다.
  const poiMarkerEntriesRef = useRef<Map<string, PoiMarkerEntry>>(new Map());
  // 레지스트리가 만들어진 기준 (줌 제외 서명 + 레이어 그룹). 다르면 전체 재빌드한다.
  const poiMarkerBaseSigRef = useRef<string | null>(null);
  const poiMarkerEntriesLayerRef = useRef<LayerGroup | null>(null);
  const unitFacingRef = useRef<Map<string, { lon: number; left: boolean }>>(new Map());
  const [unitMovePath, setUnitMovePath] = useState<Array<{ lat: number; lon: number }> | null>(null);
  // 무법자 이동경로 (클릭 시 빨간 점선).
  const wildRouteId = markerPanel?.wildId;
  const wildRoutePath = useMemo(() => {
    if (wildRouteId === undefined) return null;
    const mark = unitMarks.find((unit) => unit.id === `neutral-${wildRouteId}`);
    return wildPathPoints(mark?.moveTarget ?? null);
  }, [wildRouteId, unitMarks]);

  const wildRouteLayerRef = useRef<LayerGroup | null>(null);
  const unitMovePathLayerRef = useRef<LayerGroup | null>(null);
  const voyageRouteLayerRef = useRef<LayerGroup | null>(null);
  const selectedVoyageRef = useRef<Voyage | undefined>(undefined);
  // 경로 화살표 재배치용 imperative redraw (줌·이동 시 setState 없이 갱신해 전체 리렌더 방지).
  const redrawPathsRef = useRef<() => void>(() => {});
  /** 이동경로 폴리선 + 진행방향 꺽쇄. 화면에 보이는 구간 길이 기준: 화면 세로 1/2 이상이면 2개, 미만이면 1개. */
  const drawDirectedPath = (
    layer: LayerGroup,
    L: typeof import("leaflet"),
    map: LeafletMap,
    pts: Array<{ lat: number; lon: number }>,
    color: string,
  ): void => {
    layer.clearLayers();
    if (pts.length < 2) {
      return;
    }
    L.polyline(
      pts.map((p) => [p.lat, p.lon]),
      { color: "#ffffff", weight: 7, opacity: 0.9, interactive: false },
    ).addTo(layer);
    L.polyline(
      pts.map((p) => [p.lat, p.lon]),
      { color, weight: 3, opacity: 0.95, dashArray: "6 8", interactive: false },
    ).addTo(layer);
    try {
      const size = map.getSize();
      // 화면 밖으로 긴 경로는 보이는 구간에만 화살표를 둔다 (Cohen-Sutherland 클리핑).
      const pad = 24;
      const rect = { minX: -pad, minY: -pad, maxX: size.x + pad, maxY: size.y + pad };
      const codeOf = (x: number, y: number): number =>
        (x < rect.minX ? 1 : 0) | (x > rect.maxX ? 2 : 0) | (y < rect.minY ? 4 : 0) | (y > rect.maxY ? 8 : 0);
      const cpts = pts.map((p) => map.latLngToContainerPoint([p.lat, p.lon]));
      const pieces: Array<{ ax: number; ay: number; bx: number; by: number; len: number }> = [];
      for (let i = 1; i < cpts.length; i += 1) {
        const a = cpts[i - 1];
        const b = cpts[i];
        if (!a || !b) {
          continue;
        }
        let ax = a.x;
        let ay = a.y;
        let bx = b.x;
        let by = b.y;
        let ca = codeOf(ax, ay);
        let cb = codeOf(bx, by);
        let visible = true;
        for (let guard = 0; guard < 8; guard += 1) {
          if ((ca | cb) === 0) {
            break;
          }
          if ((ca & cb) !== 0) {
            visible = false;
            break;
          }
          const c = ca !== 0 ? ca : cb;
          let x = 0;
          let y = 0;
          if ((c & 8) !== 0) {
            x = ax + ((bx - ax) * (rect.maxY - ay)) / (by - ay);
            y = rect.maxY;
          } else if ((c & 4) !== 0) {
            x = ax + ((bx - ax) * (rect.minY - ay)) / (by - ay);
            y = rect.minY;
          } else if ((c & 2) !== 0) {
            y = ay + ((by - ay) * (rect.maxX - ax)) / (bx - ax);
            x = rect.maxX;
          } else {
            y = ay + ((by - ay) * (rect.minX - ax)) / (bx - ax);
            x = rect.minX;
          }
          if (c === ca) {
            ax = x;
            ay = y;
            ca = codeOf(ax, ay);
          } else {
            bx = x;
            by = y;
            cb = codeOf(bx, by);
          }
        }
        if (!visible) {
          continue;
        }
        const len = Math.hypot(bx - ax, by - ay);
        if (len > 0) {
          pieces.push({ ax, ay, bx, by, len });
        }
      }
      const total = pieces.reduce((s, p) => s + p.len, 0);
      if (total <= 0) {
        return;
      }
      const fracs = total >= size.y / 2 ? [1 / 3, 2 / 3] : [1 / 2];
      for (const f of fracs) {
        const target = total * f;
        let acc = 0;
        let piece = pieces[pieces.length - 1];
        for (const p of pieces) {
          if (acc + p.len >= target) {
            piece = p;
            break;
          }
          acc += p.len;
        }
        if (!piece) {
          continue;
        }
        const t = Math.max(0, Math.min(1, (target - acc) / piece.len));
        const ll = map.containerPointToLatLng([
          piece.ax + (piece.bx - piece.ax) * t,
          piece.ay + (piece.by - piece.ay) * t,
        ]);
        const ang = (Math.atan2(piece.by - piece.ay, piece.bx - piece.ax) * 180) / Math.PI;
        L.marker([ll.lat, ll.lng], {
          interactive: false,
          keyboard: false,
          icon: L.divIcon({
            className: "",
            html: `<svg width="22" height="22" viewBox="0 0 22 22" style="transform:rotate(${ang.toFixed(1)}deg);display:block;"><path d="M6 3 L15 11 L6 19" stroke="#ffffff" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 3 L15 11 L6 19" stroke="${color}" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11],
          }),
        }).addTo(layer);
      }
    } catch {
      // 화살표 실패해도 폴리선은 유지한다.
    }
  };
  // 렌더마다 최신 경로로 갱신 (줌·이동 핸들러가 setState 없이 호출).
  redrawPathsRef.current = () => {
    const mm = mapInstanceRef.current;
    const LL = leafletRef.current;
    if (!mm || !LL) {
      return;
    }
    if (unitMovePathLayerRef.current) {
      drawDirectedPath(unitMovePathLayerRef.current, LL, mm, unitMovePath ?? [], "#22c55e");
    }
    if (voyageRouteLayerRef.current) {
      const v = selectedVoyageRef.current, now = serverNow();
      const line = !v || v.returnAt <= now ? [] : workerPath(v, false).map(([lat, lon]) => ({ lat, lon }));
      drawDirectedPath(voyageRouteLayerRef.current, LL, mm, v && now >= v.arriveAt ? line.reverse() : line, "#22c55e");
    }
    if (wildRouteLayerRef.current) {
      if (mm.getZoom() < 15) {
        wildRouteLayerRef.current.clearLayers();
      } else {
        drawDirectedPath(wildRouteLayerRef.current, LL, mm, wildRoutePath ?? [], "#ef4444");
      }
    }
  };
  const [unitMoveDestination, setUnitMoveDestination] = useState<{ lat: number; lon: number } | null>(null);
  const unitMoveDestinationLayerRef = useRef<LayerGroup | null>(null);
  // 목적지 지정 중 출발점 → 화면 중앙(역삼각형) 빨간 점선
  // 지도 load 전에 마커 묶기를 건너뛰었으면 load 후 다시 실행하기 위한 값
  const [poiLoadRetry, setPoiLoadRetry] = useState(0);
  const [moveAimOrigin, setMoveAimOrigin] = useState<{ lat: number; lon: number } | null>(null);
  const [moveTargetCenter, setMoveTargetCenter] = useState<{ lat: number; lon: number } | null>(null);

  const [edgeIndicators, setEdgeIndicators] = useState<EdgeIndicator[]>([]);
  const showSettingsModal = dialog?.kind === "settings";
  const [selectedCharacter, setSelectedCharacter] = useState<PlayerCharacter>(initialSettings.selectedCharacter);
  const [showAdminBoundaries, setShowAdminBoundaries] = useState(false);
  // 영토전 모드에서는 행정구역 표시를 무조건 켠다.
  useEffect(() => {
    if (territoryEnabled) {
      setShowAdminBoundaries(true);
    }
  }, [territoryEnabled]);
  const [adminCountry, setAdminCountry] = useState<string>("KOR");
  const [adminAutoCountry, setAdminAutoCountry] = useState(true);
  const [adminViewport, setAdminViewport] = useState<{ lat: number; lon: number } | null>(null);
  const [adminLevel, setAdminLevel] = useState<AdminLevel>("dong");
  // 전국 단순화본 (줌 아웃·원거리 동). 고해상도 타일이 있는 동은 adminGeoJson에서 교체된다.
  const [adminBaseGeoJson, setAdminBaseGeoJson] = useState<GeoJSON.FeatureCollection | null>(null);
  // 고해상도 동 타일 (tileId → 정규화된 피처). 삽입 순서 = 최근 사용 순.
  const [dongHdTiles, setDongHdTiles] = useState<Map<string, GeoJSON.Feature[]>>(() => new Map());
  const dongHdTilesRef = useRef<Map<string, GeoJSON.Feature[]>>(dongHdTiles);
  dongHdTilesRef.current = dongHdTiles;
  const useDongHd = adminCountry === "KOR" && adminLevel === "dong";
  const adminGeoJson = useMemo<GeoJSON.FeatureCollection | null>(() => {
    if (!adminBaseGeoJson || !useDongHd || dongHdTiles.size === 0) {
      return adminBaseGeoJson;
    }
    const replacements = new Map<string, GeoJSON.Feature[]>();
    dongHdTiles.forEach((features) => {
      for (const feature of features) {
        const code = (feature.properties as Record<string, unknown> | null)?.["_normCode"];
        if (typeof code !== "string" || code === "") {
          continue;
        }
        const list = replacements.get(code);
        if (list) {
          list.push(feature);
        } else {
          replacements.set(code, [feature]);
        }
      }
    });
    const features: GeoJSON.Feature[] = [];
    for (const feature of adminBaseGeoJson.features) {
      const code = (feature.properties as Record<string, unknown> | null)?.["_normCode"];
      const hd = typeof code === "string" ? replacements.get(code) : undefined;
      if (hd) {
        features.push(...hd);
        replacements.delete(code as string);
      } else {
        features.push(feature);
      }
    }
    return { type: "FeatureCollection", features };
  }, [adminBaseGeoJson, useDongHd, dongHdTiles]);
  const [adminLoading, setAdminLoading] = useState(false);
  // 플레이어가 위치한 동 코드 (중립 부대 스폰·조회 기준 — 선택 동과 무관하게 고정).
  const playerDongCode = useMemo(() => {
    if (!playerLocation || !adminGeoJson || !Array.isArray(adminGeoJson.features)) {
      return null;
    }
    const lat = playerLocation.lat;
    const lon = playerLocation.lon;
    const inRing = (ring: number[][], x: number, y: number): boolean => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
        const xi = ring[i][0];
        const yi = ring[i][1];
        const xj = ring[j][0];
        const yj = ring[j][1];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      return inside;
    };
    let best: string | null = null;
    for (const feature of adminFeaturesInBounds(adminGeoJson, { minLat: lat, maxLat: lat, minLon: lon, maxLon: lon })) {
      const geometry = feature.geometry as { type?: unknown; coordinates?: unknown } | null;
      if (!geometry || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) {
        continue;
      }
      const polys = (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) as number[][][][];
      let inside = false;
      for (const poly of polys) {
        if (Array.isArray(poly) && poly.length > 0 && inRing(poly[0] as number[][], lon, lat)) {
          inside = !inside;
        }
      }
      if (!inside) {
        continue;
      }
      const props = feature.properties as Record<string, unknown> | null;
      const raw = props?.["_normCode"] ?? props?.["code"];
      if (typeof raw === "string" && raw && (!best || raw.length > best.length)) {
        best = raw;
      }
    }
    return best;
  }, [
    // 100m 그리드로 반올림해 이동 시에만 재계산한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    playerLocation ? Math.round(playerLocation.lat * 1000) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    playerLocation ? Math.round(playerLocation.lon * 1000) : null,
    adminGeoJson,
  ]);
  const [selectedAdminCode, setSelectedAdminCode] = useState<string | null>(null);
  const [selectedAdminName, setSelectedAdminName] = useState<string | null>(null);
  const [hoveredAdminCode, setHoveredAdminCode] = useState<string | null>(null);

  // 화면에 보이는 동들의 중립 부대 시드 (동 코드 + 대표 좌표, 12개 상한).
  // 중립성과 동일 조건: 플레이어 20km 이내 동 또는 선택 동만.
  const [wildSeeds, setWildSeeds] = useState<Array<{ dong: string; lat: number; lon: number }>>([]);
  const outlawBattleRequest = dialog?.kind === "outlawFormation" ? dialog.request : null;
  const clearOutlawBattleRequest = useCallback(() => closeDialog("outlawFormation"), [closeDialog]);
  // 「토벌」·「공격」: 공격 거리 밖이면 지휘관이 먼저 다가간다 (TerritoryUI가 도착 후 편성 창을 연다).
  const [attackApproach, setAttackApproach] = useState<AttackApproachRequest | null>(null);
  const clearAttackApproach = useCallback(() => setAttackApproach(null), []);
  const [siegeMarch, setSiegeMarch] = useState<SiegeMarchRequest | null>(null);
  const clearSiegeMarch = useCallback(() => setSiegeMarch(null), []);
  // 성 공성(오토배틀) 요청 + 전투 후 성 상세 갱신.
  const castleBattleRequest = dialog?.kind === "castleFormation" ? dialog.request : null;
  const clearCastleBattleRequest = useCallback(() => closeDialog("castleFormation"), [closeDialog]);
  useEffect(() => {
    if (!territoryEnabled || !isMapReady || !adminGeoJson || !Array.isArray(adminGeoJson.features) || !playerLocationRef.current) {
      return;
    }
    const compute = (): void => {
      const map = mapInstanceRef.current;
      // 계산 시점의 최신 플레이어 위치를 쓴다 (이펙트는 약 100m 이동 시에만 다시 구독).
      const playerNow = playerLocationRef.current;
      if (!map || !playerNow) {
        return;
      }
      const playerSeedLat = playerNow.lat;
      const playerSeedLon = playerNow.lon;
      let bounds: { getNorth: () => number; getSouth: () => number; getWest: () => number; getEast: () => number } | null = null;
      let centerLat = 0;
      let centerLon = 0;
      try {
        bounds = map.getBounds();
        const center = map.getCenter();
        centerLat = center.lat;
        centerLon = center.lng;
      } catch {
        return;
      }
      if (!bounds) {
        return;
      }
      const north = bounds.getNorth();
      const south = bounds.getSouth();
      const west = bounds.getWest();
      const east = bounds.getEast();
      const seen = new Set<string>();
      const list: Array<{ dong: string; lat: number; lon: number; d: number }> = [];
      for (const feature of adminFeaturesInBounds(adminGeoJson, { minLat: south, maxLat: north, minLon: west, maxLon: east })) {
        const props = feature.properties as Record<string, unknown> | null;
        const raw = props?.["_normCode"] ?? props?.["code"];
        if (typeof raw !== "string" || !raw || seen.has(raw)) {
          continue;
        }
        const bbox = getAdminFeatureBbox(feature);
        if (!bbox) {
          continue;
        }
        const { minLon, maxLon, minLat, maxLat } = bbox;
        // 중립성 반경(20km) 밖이고 선택 동도 아니면 제외한다.
        const seedLat = (minLat + maxLat) / 2;
        const seedLon = (minLon + maxLon) / 2;
        if (raw !== selectedAdminCode && haversineM(playerSeedLat, playerSeedLon, seedLat, seedLon) > 20000) {
          continue;
        }
        seen.add(raw);
        const cLat = (minLat + maxLat) / 2;
        const cLon = (minLon + maxLon) / 2;
        const d = Math.abs(cLat - centerLat) + Math.abs(cLon - centerLon);
        list.push({ dong: raw, lat: cLat, lon: cLon, d });
      }
      list.sort((a, b) => a.d - b.d);
      const next = list.slice(0, 12).map(({ dong, lat, lon }) => ({ dong, lat, lon }));
      setWildSeeds((prev) => {
        if (prev.length === next.length && prev.every((v, i) => v.dong === next[i].dong)) {
          return prev;
        }
        return next;
      });
    };
    compute();
    const map = mapInstanceRef.current;
    try {
      map?.on("moveend", compute);
    } catch {}
    const timer = window.setInterval(compute, 15_000);
    return () => {
      window.clearInterval(timer);
      try {
        map?.off("moveend", compute);
      } catch {}
    };
  }, [territoryEnabled, isMapReady, adminGeoJson, playerGridLat, playerGridLon, selectedAdminCode]);

  useEffect(() => {
    adminGeoJsonRef.current = adminGeoJson;
  }, [adminGeoJson]);

  useEffect(() => {
    try {
      const zoomKey = `map-zoom:${locationCacheKey}`;
      const existing = sessionStorage.getItem(zoomKey);
      if (!hasRestoredZoomRef.current && existing !== null && existing !== String(zoomLevel)) {
        return;
      }
      sessionStorage.setItem(zoomKey, String(zoomLevel));
    } catch {}
  }, [zoomLevel, locationCacheKey]);
  useEffect(() => {
    if (!showAdminBoundaries) {
      setAdminBaseGeoJson(null);
      setSelectedAdminCode(null);
      setSelectedAdminName(null);
      return;
    }
    let cancelled = false;
    setAdminLoading(true);
    fetchBoundary(adminCountry, adminLevel)
      .then((fc) => {
        if (cancelled) {
          return;
        }
        for (const feat of fc.features) {
          const rawProps: unknown = (feat as unknown as { properties: unknown }).properties;
          const norm = normalizeProperties(rawProps, adminCountry, adminLevel);
          (feat as unknown as { properties: Record<string, unknown> }).properties = {
            ...((rawProps as Record<string, unknown> | null) ?? {}),
            _normName: norm.name,
            _normCode: norm.code,
            _displayName: getDisplayName(norm),
          };
        }
        setAdminBaseGeoJson(fc as unknown as GeoJSON.FeatureCollection);
        setAdminLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setAdminLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [showAdminBoundaries, adminCountry, adminLevel]);
  useEffect(() => {
    adminSelectedRef.current = selectedAdminCode;
  }, [selectedAdminCode]);

  // 선택 이름은 클릭 시점 저장값에 의존하지 않고 경계 데이터에서 직접 찾는다.
  // (이름이 비어 들어오는 경로가 있어도 패널에 동 이름이 표시되도록)
  const selectedAdminDisplayName: string | null = (() => {
    if (selectedAdminName) {
      return selectedAdminName;
    }
    if (!selectedAdminCode || !adminGeoJson) {
      return selectedAdminCode;
    }
    const features = (adminGeoJson as unknown as { features?: unknown }).features;
    if (!Array.isArray(features)) {
      return selectedAdminCode;
    }
    for (const feat of features) {
      const props = (feat as { properties?: unknown } | null)?.properties as Record<
        string,
        unknown
      > | null;
      if (!props) {
        continue;
      }
      const code = props["_normCode"] ?? props["code"];
      if (code !== selectedAdminCode) {
        continue;
      }
      const name = props["_displayName"] ?? props["_normName"];
      return typeof name === "string" && name !== "" ? name : selectedAdminCode;
    }
    return selectedAdminCode;
  })();

  // 고해상도 동 경계 타일 로딩: 플레이어 주변은 항상, 화면 영역은 DONG_HD_MIN_ZOOM 이상에서.
  useEffect(() => {
    if (!showAdminBoundaries || !useDongHd) {
      return;
    }
    const boxes: Array<{ west: number; south: number; east: number; north: number }> = [];
    if (playerLocation && Number.isFinite(playerLocation.lat) && Number.isFinite(playerLocation.lon)) {
      boxes.push({
        west: playerLocation.lon - 0.005,
        east: playerLocation.lon + 0.005,
        south: playerLocation.lat - 0.005,
        north: playerLocation.lat + 0.005,
      });
    }
    if (adminViewport && zoomLevel >= DONG_HD_MIN_ZOOM) {
      // 회전 지도를 고려해 화면 긴 변 기준 정사각형 + 20% 여유.
      const screenPx = Math.max(window.innerWidth || 0, window.innerHeight || 0, 800);
      const halfLon = ((0.5 * screenPx * 360) / (256 * 2 ** zoomLevel)) * 1.2;
      const halfLat = halfLon * Math.cos((adminViewport.lat * Math.PI) / 180);
      boxes.push({
        west: adminViewport.lon - halfLon,
        east: adminViewport.lon + halfLon,
        south: adminViewport.lat - halfLat,
        north: adminViewport.lat + halfLat,
      });
    }
    if (boxes.length === 0) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const wanted = await findDongHdTiles(boxes);
      const missing = wanted.filter((id) => !dongHdTilesRef.current.has(id));
      if (cancelled || missing.length === 0) {
        return;
      }
      const loaded = await Promise.all(
        missing.map(async (id) => {
          const features = await fetchDongHdFeatures([id]);
          for (const feat of features) {
            const rawProps: unknown = feat.properties;
            const norm = normalizeProperties(rawProps, "KOR", "dong");
            feat.properties = {
              ...((rawProps as Record<string, unknown> | null) ?? {}),
              _normName: norm.name,
              _normCode: norm.code,
              _displayName: getDisplayName(norm),
            };
          }
          return [id, features] as const;
        })
      );
      if (cancelled) {
        return;
      }
      setDongHdTiles((prev) => {
        const next = new Map(prev);
        // 이번 요청 타일을 최근 사용으로 갱신.
        for (const id of wanted) {
          const existing = next.get(id);
          if (existing) {
            next.delete(id);
            next.set(id, existing);
          }
        }
        for (const [id, features] of loaded) {
          if (features.length > 0) {
            next.set(id, features);
          }
        }
        // 오래 안 쓴 타일부터 정리해 렌더 대상 꼭짓점 수를 제한한다 (현재 요청 타일은 유지).
        const keep = new Set(wanted);
        for (const id of next.keys()) {
          if (next.size <= DONG_HD_TILE_LIMIT) {
            break;
          }
          if (!keep.has(id)) {
            next.delete(id);
          }
        }
        return next;
      });
    })();
    return () => {
      cancelled = true;
    };
    // 플레이어 좌표는 약 100m 단위로만 반영한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    showAdminBoundaries,
    useDongHd,
    adminViewport,
    zoomLevel,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    playerLocation ? Math.round(playerLocation.lat * 1000) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    playerLocation ? Math.round(playerLocation.lon * 1000) : null,
  ]);

  const updateAdminViewport = useCallback((lat: number, lon: number) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return;
    }
    setAdminViewport((prev) => {
      if (prev && Math.abs(prev.lat - lat) < 0.01 && Math.abs(prev.lon - lon) < 0.01) {
        return prev;
      }
      return { lat, lon };
    });
  }, []);

  useEffect(() => {
    if (showAdminBoundaries && !adminViewport && playerLocation) {
      updateAdminViewport(playerLocation.lat, playerLocation.lon);
    }
  }, [showAdminBoundaries, adminViewport, playerLocation, updateAdminViewport]);

  useEffect(() => {
    if (!showAdminBoundaries || !adminAutoCountry || !adminViewport) {
      return;
    }
    const detected = detectCountryByLatLon(adminViewport.lat, adminViewport.lon);
    if (detected && detected !== adminCountry) {
      setAdminCountry(detected);
      setSelectedAdminCode(null);
      setSelectedAdminName(null);
    }
  }, [adminViewport, showAdminBoundaries, adminAutoCountry, adminCountry]);

  useEffect(() => {
    const style = document.createElement("style");
    style.setAttribute("data-admin-focus-fix", "true");
    style.textContent = [
      ".leaflet-interactive:focus{outline:none!important;box-shadow:none!important}",
      ".leaflet-container:focus{outline:none!important}",
    ].join("\n");
    document.head.appendChild(style);
    return () => {
      try {
        document.head.removeChild(style);
      } catch {}
    };
  }, []);

  const hasSyncedSettingsRef = useRef(false);
  const hasRestoredZoomRef = useRef(false);
  const mapRotationDegRef = useRef(0);
  const updateEdgeIndicatorsRef = useRef<(() => void) | null>(null);
  const lastMapRotationCommitTimeRef = useRef<number | null>(null);
  const [neutralPoints, setNeutralPoints] = useState<MapPoint[]>([]);
  const satelliteFollowPositionRef = useRef<{ map: LeafletMap; lat: number; lon: number; ordered: boolean } | null>(null);
  const [selectedNeutralPoints, setSelectedNeutralPoints] = useState<MapPoint[]>([]);
  const neutralCenterRef = useRef<{ lat: number; lon: number } | null>(null);

  // 성 종류표(castleKindMap)는 위 /api/castles/list 폴링에서 함께 갱신한다.
  const castleKindOf = (eventKey?: string | null): string | null => {
    const key = (eventKey ?? "").trim();
    if (!key.startsWith("castle-")) {
      return null;
    }
    return castleKindMap.get(key)?.kind ?? null;
  };
  const castleSideOf = (eventKey?: string | null): CastleSide | null =>
    castleKindMap.get((eventKey ?? "").trim())?.side ?? null;
  /** 내구도가 깎인 성인지 (castle list의 hp/maxHp 기준). */
  const isCastleDamaged = (eventKey?: string | null): boolean =>
    castleDamagedKeys.has((eventKey ?? "").trim());
  /** 성 종류표가 아직 도착하지 않아 모양을 정할 수 없는 성이면 true (마커 생성 연기용). */
  const isCastleKindPending = (eventKey?: string | null): boolean =>
    territoryEnabled &&
    !castleKindsLoadedRef.current &&
    (eventKey ?? "").trim().startsWith("castle-");

  // 영토전 중립성: 플레이어 20km 내 사무소 로딩 (500m 이상 이동 시 갱신).
  // 기준은 플레이어 위치 (조이스틱 기점 포함) — 직접 GPS 금지.
  useEffect(() => {
    if (!territoryEnabled || !playerLocation) {
      return;
    }
    const center = neutralCenterRef.current;
    if (
      center &&
      haversineM(center.lat, center.lon, playerLocation.lat, playerLocation.lon) <
        NEUTRAL_OFFICE_REFRESH_M
    ) {
      return;
    }
    let cancelled = false;
    void loadNeutralOffices().then((offices) => {
      if (cancelled) {
        return;
      }
      const nearby: MapPoint[] = [];
      offices.forEach((office, index) => {
        if (
          haversineM(playerLocation.lat, playerLocation.lon, office.lat, office.lon) <=
          NEUTRAL_OFFICE_RADIUS_M
        ) {
          nearby.push({
            id: -(index + 1),
            lat: office.lat,
            lon: office.lon,
            label: office.name,
            eventType: "NeutralType",
            eventKey: office.key,
          });
        }
      });
      if (!cancelled) {
        neutralCenterRef.current = { lat: playerLocation.lat, lon: playerLocation.lon };
        setNeutralPoints(nearby);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [territoryEnabled, playerLocation]);

  // 선택 지역의 중립성은 플레이어와의 거리와 관계없이 표시한다.
  useEffect(() => {
    if (!territoryEnabled || !selectedAdminCode || !adminGeoJson) {
      setSelectedNeutralPoints([]);
      return;
    }
    const selectedRegion: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: adminGeoJson.features.filter((feature) => {
        const properties = feature.properties as Record<string, unknown> | null;
        return (properties?.["_normCode"] ?? properties?.["code"]) === selectedAdminCode;
      }),
    };
    let cancelled = false;
    setSelectedNeutralPoints([]);
    void loadNeutralOffices().then((offices) => {
      if (cancelled) return;
      const selected: MapPoint[] = [];
      offices.forEach((office, index) => {
        if (
          office.key !== `neutral-${selectedAdminCode}` &&
          findAdminCodeAt(selectedRegion, office.lon, office.lat) !== selectedAdminCode
        ) return;
        selected.push({
          id: -(index + 1),
          lat: office.lat,
          lon: office.lon,
          label: office.name,
          eventType: "NeutralType",
          eventKey: office.key,
        });
      });
      setSelectedNeutralPoints(selected);
    });
    return () => {
      cancelled = true;
    };
  }, [territoryEnabled, selectedAdminCode, adminGeoJson]);

  const renderablePoiPoints = useMemo(() => {
    // 서버 지점은 성(castle- 키)만 그린다. EventType(옛 quiztype/URLType, 새 castle)과 무관.
    const base = points.filter((point) => (point.eventKey ?? "").trim().startsWith("castle-"));
    if (!territoryEnabled) {
      return base;
    }
    const neutralById = new Map(
      [...neutralPoints, ...selectedNeutralPoints].map((point) => [point.id, point]),
    );
    return base.concat([...neutralById.values()]);
  }, [points, territoryEnabled, neutralPoints, selectedNeutralPoints]);

  /** 마커 표시용: 줌 15 미만에서는 중립성·성을 숨긴다 (이동가능영역과 동일 조건).
   *  근접 판정·개수·패널 로직은 renderablePoiPoints를 그대로 쓴다. */
  const markerPoiPoints = useMemo(
    () =>
      zoomLevel < 15
        ? renderablePoiPoints.filter(
            (point) =>
              !isNeutralEventKey(point.eventKey) &&
              !(point.eventKey ?? "").trim().startsWith("castle-"),
          )
        : renderablePoiPoints,
    [renderablePoiPoints, zoomLevel],
  );

  useEffect(() => {
    if (!hasSyncedSettingsRef.current) {
      hasSyncedSettingsRef.current = true;
      return;
    }

    const controller = new AbortController();

    const saveSettings = async () => {
      try {
        await fetch("/api/map-settings", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          credentials: "include",
          body: JSON.stringify({
            selectedCharacter,
          }),
          signal: controller.signal,
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }

        console.error("[map-settings] failed to save", error);
      }
    };

    void saveSettings();

    return () => {
      controller.abort();
    };
  }, [selectedCharacter]);

  const viewHeadingDegRef = useRef(0);
  const commitMapRotation = useCallback((nextRotationDeg: number, timestamp: number) => {
    mapRotationDegRef.current = nextRotationDeg;

    const lastCommitTime = lastMapRotationCommitTimeRef.current;
    if (
      lastCommitTime !== null &&
      timestamp - lastCommitTime < MAP_ROTATION_STATE_COMMIT_INTERVAL_MS
    ) {
      return;
    }

    lastMapRotationCommitTimeRef.current = timestamp;
    setMapRotationDeg((previous) => {
      if (Math.abs(previous - nextRotationDeg) < MAP_ROTATION_MIN_DEG_TO_COMMIT) {
        return previous;
      }

      return nextRotationDeg;
    });
  }, []);


  useEffect(() => {
    viewHeadingDegRef.current = normalizeHeadingDeg(-mapRotationDeg);
  }, [mapRotationDeg]);

  useEffect(() => {
    if (!isHeadingUpMode) {
      return;
    }
    const handleOrientation = (event: DeviceOrientationEvent): void => {
      const withCompass = event as DeviceOrientationEvent & { webkitCompassHeading?: unknown };
      let heading: number | null = null;
      if (
        typeof withCompass.webkitCompassHeading === "number" &&
        Number.isFinite(withCompass.webkitCompassHeading)
      ) {
        heading = withCompass.webkitCompassHeading;
      } else if (
        event.absolute === true &&
        typeof event.alpha === "number" &&
        Number.isFinite(event.alpha)
      ) {
        heading = (360 - event.alpha) % 360;
      }
      if (heading === null) {
        return;
      }
      commitMapRotation(-normalizeHeadingDeg(heading), performance.now());
    };
    window.addEventListener("deviceorientation", handleOrientation);
    return () => window.removeEventListener("deviceorientation", handleOrientation);
  }, [isHeadingUpMode, commitMapRotation]);

  const enableHeadingUpMode = useCallback(() => {
    setIsHeadingUpMode(true);
    const orientationEvent = window.DeviceOrientationEvent as unknown as
      | { requestPermission?: () => Promise<string> }
      | undefined;
    if (typeof orientationEvent?.requestPermission === "function") {
      void orientationEvent.requestPermission().catch(() => undefined);
    }
  }, []);


  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<RotatableLeafletMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  // 기반 타일 레이어 (팬 방향 프리페치용).
  const imageryLayerRef = useRef<import("leaflet").TileLayer | null>(null);
  const pointsLayerRef = useRef<LayerGroup | null>(null);
  const nearbyPlayersLayerRef = useRef<LayerGroup | null>(null);
  const nearbyPlayerMarkerMapRef = useRef<Map<string, NearbyPlayerMarkerEntry>>(new Map());
  const bottomToolbarRef = useRef<HTMLDivElement | null>(null);
  const leafletRef = useRef<typeof import("leaflet") | null>(null);
  const leafletRotateLoadedRef = useRef(false);
  const adminSelectedRef = useRef<string | null>(null);
  const adminHoverRef = useRef<string | null>(null);
  const syncAdminFeaturesRef = useRef<(() => void) | null>(null);
  const restyleAdminRef = useRef<((codes: Set<string | null>) => void) | null>(null);
  const playerMarkerDisposeRef = useRef<(() => void) | null>(null);
  const playerMarkerCharacterRef = useRef<PlayerCharacter | null>(null);
  const playerMarkerApplyFacingRef = useRef<((facingLeft: boolean) => void) | null>(null);
  const playerMarkerLastLonRef = useRef<number | null>(null);
  const playerMarkerFacingLeftRef = useRef(false);
  const poiIconRef = useRef<Marker["options"]["icon"] | undefined>(undefined);
  const castleIcons = useRef(new Map<string, import("leaflet").DivIcon>());
  const poiNeutralIconRef = useRef<Marker["options"]["icon"] | undefined>(undefined);
  // 패널 선택 개체 적색 테두리용: eventKey → 단일 마커.
  const poiMarkerByKeyRef = useRef<Map<string, Marker>>(new Map());
  const hostileSelectedElsRef = useRef<Set<Element>>(new Set());
  // 탭 즉시 테두리를 붙인다 (리액트 재렌더 왕복을 기다리지 않는다 — 해제·정합은 아래 effect가 담당).
  // 클릭 시점의 마커 객체가 재빌드로 교체됐으면 ID로 마커맵에서 다시 찾는다.
  const applyHostileInstant = useCallback(
    (marker: Marker | null | undefined, markerId?: string): void => {
      let el: Element | null | undefined = marker?.getElement() ?? undefined;
      if (!el && markerId) {
        el =
          unitMarkerMapRef.current.get(markerId)?.getElement() ??
          poiMarkerByKeyRef.current.get(markerId)?.getElement() ??
          undefined;
      }
      if (!el) {
        console.debug("[hostile] instant miss", markerId ?? "(no id)");
        return;
      }
      console.debug("[hostile] instant hit", markerId ?? "(no id)");
    hostileSelectedElsRef.current.forEach((prev) => {
      try {
        prev.classList.remove("hostile-selected");
      } catch {}
    });
    hostileSelectedElsRef.current.clear();
    el.classList.add("hostile-selected");
    hostileSelectedElsRef.current.add(el);
  }, []);
  const lastLocationWriteRef = useRef<{ lat: number; lon: number } | null>(null);
  useEffect(() => {
    try {
      document.querySelectorAll(".three-player-marker").forEach((el) => {
        el.classList.toggle("lord-selected", lordSelected);
      });
    } catch {}
  }, [lordSelected, selectedCharacter]);

  const createThreePoiMarkerDataUrl = useCallback((scheme: "unvisited" | "visited" = "unvisited"): string | null => {
    if (typeof document === "undefined") {
      return null;
    }

    const colors = scheme === "visited"
      ? { base: "#00ff00", dark: "#00b300", light: "#a0ffa0" }
      : { base: "#ff0000", dark: "#b30000", light: "#ff8080" };

    const size = 56;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }

    ctx.clearRect(0, 0, size, size);

    const cx = 28;
    const topY = 12;
    const tipY = 52;
    const halfW = 15;

    const leftFacet = new Path2D();
    leftFacet.moveTo(cx - halfW, topY);
    leftFacet.lineTo(cx, topY);
    leftFacet.lineTo(cx, tipY);
    leftFacet.closePath();

    const rightFacet = new Path2D();
    rightFacet.moveTo(cx, topY);
    rightFacet.lineTo(cx + halfW, topY);
    rightFacet.lineTo(cx, tipY);
    rightFacet.closePath();

    const leftGradient = ctx.createLinearGradient(0, topY, 0, tipY);
    leftGradient.addColorStop(0, colors.light);
    leftGradient.addColorStop(1, colors.base);
    ctx.fillStyle = leftGradient;
    ctx.fill(leftFacet);

    const rightGradient = ctx.createLinearGradient(0, topY, 0, tipY);
    rightGradient.addColorStop(0, colors.base);
    rightGradient.addColorStop(1, colors.dark);
    ctx.fillStyle = rightGradient;
    ctx.fill(rightFacet);

    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(22.5, 17.5, 2.8, 4.2, -0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const body = new Path2D();
    body.moveTo(cx - halfW, topY);
    body.lineTo(cx + halfW, topY);
    body.lineTo(cx, tipY);
    body.closePath();

    ctx.lineJoin = "round";
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "#000000";
    ctx.stroke(body);

    return canvas.toDataURL("image/png");
  }, []);

  useEffect(() => {
    if (!territoryEnabled) {
      return;
    }
    const frameId = window.requestAnimationFrame(() => {
      setTerritoryTargetMarkerUrl(createThreePoiMarkerDataUrl("unvisited"));
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [territoryEnabled, createThreePoiMarkerDataUrl]);

  const createThreeCompassDataUrl = useCallback(async (): Promise<string | null> => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return null;
    }
    let THREE: typeof import("three");
    try {
      THREE = await loadThree();
    } catch {
      return null;
    }

    const size = 96;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;

    let renderer: ThreeTypes.WebGLRenderer | null = null;
    let ringGeometry: ThreeTypes.TorusGeometry | null = null;
    let coreGeometry: ThreeTypes.CylinderGeometry | null = null;
    let needleGeometry: ThreeTypes.CylinderGeometry | null = null;
    let northGeometry: ThreeTypes.ConeGeometry | null = null;
    let southGeometry: ThreeTypes.ConeGeometry | null = null;

    const scene = new THREE.Scene();

    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
      });
      renderer.setPixelRatio(1);
      renderer.setSize(size, size, false);

      const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
      camera.position.set(0, 0, 4.6);

      const group = new THREE.Group();

      ringGeometry = new THREE.TorusGeometry(1.08, 0.13, 24, 64);
      const ringMaterial = new THREE.MeshStandardMaterial({
        color: 0x7dd3fc,
        emissive: 0x0f172a,
        emissiveIntensity: 0.4,
        roughness: 0.35,
        metalness: 0.55,
      });
      const ring = new THREE.Mesh(ringGeometry, ringMaterial);
      group.add(ring);

      coreGeometry = new THREE.CylinderGeometry(0.9, 0.9, 0.08, 40);
      const coreMaterial = new THREE.MeshStandardMaterial({
        color: 0x0b1220,
        roughness: 0.5,
        metalness: 0.2,
      });
      const core = new THREE.Mesh(coreGeometry, coreMaterial);
      core.position.z = -0.02;
      group.add(core);

      needleGeometry = new THREE.CylinderGeometry(0.08, 0.08, 1.55, 20);
      const needleMaterial = new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.25,
        metalness: 0.65,
      });
      const needle = new THREE.Mesh(needleGeometry, needleMaterial);
      needle.position.z = 0.06;
      group.add(needle);

      northGeometry = new THREE.ConeGeometry(0.32, 0.7, 28);
      const northMaterial = new THREE.MeshStandardMaterial({
        color: 0xf43f5e,
        emissive: 0x7f1d1d,
        emissiveIntensity: 0.35,
        roughness: 0.22,
        metalness: 0.42,
      });
      const north = new THREE.Mesh(northGeometry, northMaterial);
      north.position.set(0, 0.77, 0.09);
      group.add(north);

      southGeometry = new THREE.ConeGeometry(0.24, 0.52, 28);
      const southMaterial = new THREE.MeshStandardMaterial({
        color: 0x2563eb,
        emissive: 0x1e3a8a,
        emissiveIntensity: 0.28,
        roughness: 0.25,
        metalness: 0.4,
      });
      const south = new THREE.Mesh(southGeometry, southMaterial);
      south.rotation.z = Math.PI;
      south.position.set(0, -0.66, 0.09);
      group.add(south);

      scene.add(group);

      const ambient = new THREE.AmbientLight(0xffffff, 0.7);
      const key = new THREE.DirectionalLight(0xffffff, 0.95);
      key.position.set(2.4, 2.2, 2.6);
      const rim = new THREE.DirectionalLight(0x38bdf8, 0.55);
      rim.position.set(-2.1, 1.3, 1.8);
      scene.add(ambient, key, rim);

      renderer.render(scene, camera);
      return canvas.toDataURL("image/png");
    } catch {
      return null;
    } finally {
      ringGeometry?.dispose();
      coreGeometry?.dispose();
      needleGeometry?.dispose();
      northGeometry?.dispose();
      southGeometry?.dispose();
      scene.traverse((node) => {
        const mesh = node as ThreeTypes.Mesh;
        if (!mesh.material) {
          return;
        }
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((material) => {
            material.dispose();
          });
        } else {
          mesh.material.dispose();
        }
      });
      renderer?.dispose();
      scene.clear();
    }
  }, []);

  const createThreeEdgeIndicatorDataUrl = useCallback((): string | null => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return null;
    }

    const size = 96;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }

    const traceArrowPath = (expand: number) => {
      const tipY = -34 - expand;
      const headBaseY = -8 + expand * 0.2;
      const shaftBottomY = 18 + expand * 0.4;
      const headHalf = 36 + expand * 2.1;
      const shaftHalf = 8.8 + expand * 0.62;

      ctx.beginPath();
      ctx.moveTo(0, tipY);
      ctx.lineTo(headHalf, headBaseY);
      ctx.lineTo(shaftHalf, headBaseY);
      ctx.lineTo(shaftHalf, shaftBottomY);
      ctx.lineTo(-shaftHalf, shaftBottomY);
      ctx.lineTo(-shaftHalf, headBaseY);
      ctx.lineTo(-headHalf, headBaseY);
      ctx.closePath();
    };

    const traceTetraPath = (expand: number) => {
      const topY = 14 - expand * 0.3;
      const sideY = 24 + expand * 0.2;
      const bottomY = 34 + expand;
      const sideX = 13 + expand * 0.82;

      ctx.beginPath();
      ctx.moveTo(0, topY);
      ctx.lineTo(sideX, sideY);
      ctx.lineTo(0, bottomY);
      ctx.lineTo(-sideX, sideY);
      ctx.closePath();
    };

    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.translate(size / 2, size / 2);

    traceArrowPath(2.8);
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.fill();

    traceArrowPath(0);
    const arrowGradient = ctx.createLinearGradient(0, -34, 0, 18);
    arrowGradient.addColorStop(0, "#ffffff");
    arrowGradient.addColorStop(1, "#e2e8f0");
    ctx.fillStyle = arrowGradient;
    ctx.fill();

    traceTetraPath(2.1);
    ctx.fillStyle = "rgba(15, 23, 42, 0.66)";
    ctx.fill();

    traceTetraPath(0);
    const tetraGradient = ctx.createLinearGradient(0, 14, 0, 34);
    tetraGradient.addColorStop(0, "#f8fafc");
    tetraGradient.addColorStop(1, "#cbd5e1");
    ctx.fillStyle = tetraGradient;
    ctx.fill();

    ctx.restore();
    return canvas.toDataURL("image/png");
  }, []);

  const createPlayerMarkerElement = useCallback(
    (character: PlayerCharacter): PlayerMarkerVisual => {
      // 걷기 시트(정사각 프레임)를 가로로 넓게 펴서 SD 비율로 보이게 한다.
      const width = 76;
      const height = 62;
      const root = document.createElement("div");
      // 부상 표시 CSS가 영주 마커 상자를 찾는 데 쓴다 (.player-injured / .lord-injured).
      root.className = "player-marker-root";
      root.style.width = `${width}px`;
      root.style.height = `${height}px`;
      root.style.pointerEvents = "auto";
      root.style.cursor = "pointer";

      const sprite = document.createElement("div");
      sprite.className = "player-walk-sprite";
      sprite.setAttribute("role", "img");
      sprite.setAttribute("aria-label", lordDesign(character).name);
      // 그림자는 기존 img와 같이 인라인으로 둔다 (선택 시 .lord-selected filter보다 우선하던 동작 유지).
      sprite.style.filter = "drop-shadow(0 6px 10px rgba(2, 6, 23, 0.35))";
      sprite.style.transformOrigin = "center";
      sprite.style.transform = "scaleX(1)";
      sprite.style.backgroundImage = `url("${lordImage(character, true)}")`;
      sprite.style.animationDelay = `-${Math.round(performance.now() % PLAYER_WALK_CYCLE_MS)}ms`;
      root.appendChild(sprite);

      return {
        element: root,
        dispose: () => {},
        iconSize: [width, height],
        iconAnchor: [width / 2, height - 1],
        applyFacingDirection: (facingLeft: boolean) => {
          sprite.style.transform = facingLeft ? "scaleX(-1)" : "scaleX(1)";
        },
      };
    },
    [],
  );

  const showMarkerPanel = useCallback((panel: MarkerPanel) => {
    setShowPanelEventKey(false);
    openDialog({ kind: "marker", panel });
  }, [openDialog]);

  const closeMarkerPanel = useCallback((): void => closeDialog("marker"), [closeDialog]);

  // 패널이 열린 비소유 개체(무법자·중립성·적성) 마커에 적색 테두리를 표시한다.
  // 소유 개체(아군 부대·아성)는 기존 선택 표시를 그대로 둔다.
  useEffect(() => {
    const prev = hostileSelectedElsRef.current;
    prev.forEach((el) => {
      try {
        el.classList.remove("hostile-selected");
      } catch {}
    });
    prev.clear();
    if (!territoryEnabled) {
      return;
    }
    const targets: Marker[] = [];
    const wildId = markerPanel?.wildId;
    if (wildId !== undefined) {
      const m = unitMarkerMapRef.current.get(`neutral-${wildId}`);
      if (m) {
        targets.push(m);
      }
    }
    const panelKey = markerPanel?.eventKey;
    if (panelKey && isNeutralEventKey(panelKey)) {
      const m = poiMarkerByKeyRef.current.get(panelKey);
      if (m) {
        targets.push(m);
      }
    }
    if (territoryCastleKey && !ownedCastleKeys.includes(territoryCastleKey)) {
      const m = poiMarkerByKeyRef.current.get(territoryCastleKey);
      if (m) {
        targets.push(m);
      }
    }
    for (const m of targets) {
      const el = m.getElement() as HTMLElement | null;
      if (el) {
        el.classList.add("hostile-selected");
        prev.add(el);
      }
    }
  }, [territoryEnabled, markerPanel, territoryCastleKey, ownedCastleKeys, unitMarks]);


  const playerLabel = useMemo(() => {
    const trimmed = playerNickname?.trim();
    if (trimmed && trimmed.length > 0) {
      return trimmed;
    }

    return "PLAYER";
  }, [playerNickname]);

  const playerMapLabel = territoryEnabled ? `${council.title} ${playerLabel}` : playerLabel;

  const applyZoomLevel = useCallback(
    (targetZoom: number) => {
      const map = mapInstanceRef.current;
      if (!map) {
        return;
      }
      const clampedZoom = Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, Math.round(targetZoom)));
      map.setZoom(clampedZoom);
      setZoomLevel(clampedZoom);
    },
    []
  );

  useEffect(() => {
    if (!isMapReady) {
      return;
    }
    let didAttempt = false;
    try {
      const saved = sessionStorage.getItem(`map-zoom:${locationCacheKey}`);
      didAttempt = true;
      if (!saved) {
        return;
      }
      const parsed = parseInt(saved, 10);
      if (!Number.isFinite(parsed)) {
        return;
      }
      const clamped = Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, parsed));
      if (clamped === zoomLevel) {
        return;
      }
      const t = window.setTimeout(() => applyZoomLevel(clamped), 120);
      return () => window.clearTimeout(t);
    } catch {}
    finally {
      if (didAttempt) {
        hasRestoredZoomRef.current = true;
      }
    }
  }, [isMapReady, locationCacheKey, zoomLevel, applyZoomLevel]);

  const handleZoomIn = useCallback(() => {
    const map = mapInstanceRef.current;
    if (map) applyZoomLevel(map.getZoom() + 1);
  }, [applyZoomLevel]);

  const handleZoomOut = useCallback(() => {
    const map = mapInstanceRef.current;
    if (map) applyZoomLevel(map.getZoom() - 1);
  }, [applyZoomLevel]);

  const ensureNearbyPlayerLayer = useCallback(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!map || !L) {
      return null;
    }

    if (!nearbyPlayersLayerRef.current) {
      nearbyPlayersLayerRef.current = L.layerGroup().addTo(map);
    }

    return nearbyPlayersLayerRef.current;
  }, []);

  const createNearbyPlayerMarkerVisual = useCallback((character: PlayerCharacter) => {
    const L = leafletRef.current;
    if (!L) {
      return null;
    }

    const markerVisual = createPlayerMarkerElement(character);
    // 주변 플레이어는 지금까지처럼 첫 프레임 정지 그림으로 표시한다 (스냅샷 전에 애니메이션을 끈다).
    markerVisual.element.querySelectorAll<HTMLElement>(".player-walk-sprite").forEach((sprite) => {
      sprite.style.animation = "none";
    });
    const html = `<div class="map-rotation-upright">${markerVisual.element.outerHTML}</div>`;
    markerVisual.dispose();
    const icon = L.divIcon({
      className: "map-nearby-player-marker",
      html,
      iconSize: markerVisual.iconSize,
      iconAnchor: markerVisual.iconAnchor,
    });

    return {
      icon,
      dispose: (): void => {},
    };
  }, [createPlayerMarkerElement]);

  useEffect(() => {
    const container = mapContainerRef.current;
    // 시작 위치(플레이어 위치) 기준으로 초기화한다.
    const baseLoc = playerLocation;
    if (!baseLoc || !container) {
      return;
    }

    let isCancelled = false;

    void (async () => {
      if (!leafletRef.current) {
        leafletRef.current = await import("leaflet");
      }

      if (!leafletRotateLoadedRef.current) {
        const windowWithLeaflet = window as Window & { L?: unknown };
        windowWithLeaflet.L = leafletRef.current;
        await import("leaflet-rotate");
        // 지도를 미는 동안 소수점 픽셀에 서면 타일 사이에 가는 줄이 깜빡인다. 항상 정수 픽셀로 옮긴다.
        const pan = leafletRef.current.PosAnimation as unknown as { prototype: { _runFrame: (progress: number, round?: boolean) => void }; include: (methods: object) => void };
        const runFrame = pan.prototype._runFrame;
        pan.include({ _runFrame(this: object, progress: number) { runFrame.call(this, progress, true); } });
        leafletRotateLoadedRef.current = true;
      }

      const L = leafletRef.current;
      if (isCancelled) {
        return;
      }

      if (!mapInstanceRef.current) {
        const mapOptions: RotatableMapOptions = {
          zoomControl: false,
          attributionControl: false,
          minZoom: MIN_ZOOM_LEVEL,
          maxZoom: MAX_ZOOM_LEVEL,
          rotate: true,
          bearing: 0,
        };

        mapInstanceRef.current = L.map(container, mapOptions) as RotatableLeafletMap;
      }

      const map = mapInstanceRef.current;
      if (!map) {
        return;
      }

      map.invalidateSize();

      if (!isMapReady) {
        // blankTile=false: 자료가 없는 곳에 "Map data not yet available" 그림 대신 404를 받는다.
        const satelliteUrl = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false";
        const satelliteTileLayer = L.tileLayer(
          satelliteUrl,
          {
            maxZoom: MAX_ZOOM_LEVEL,
            // 버퍼는 2링으로 줄인다 (4링은 타일 수백 장을 한 번에 물어
            // 디코드·대역폭을 막고 회색 셀을 늘렸다).
            keepBuffer: 2,
          }
        );

        const labelTileLayer = L.tileLayer(
          "https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}?blankTile=false",
          {
            maxZoom: MAX_ZOOM_LEVEL,
            opacity: 1,
            keepBuffer: 2,
          }
        );

        const handleTileError = async ({ tile, coords }: TileErrorEvent): Promise<void> => {
          const filled = await fillFromWiderTile(tile as HTMLImageElement, coords, (x, y, z) =>
            L.Util.template(satelliteUrl, { x: ((x % 2 ** z) + 2 ** z) % 2 ** z, y, z })
          );
          if (!filled) setTileError("지도 타일을 불러오지 못했습니다.");
        };

        // Tiles stay fixed within a zoom level. Composite the level as a whole when panning.
        const placeTile = ({ tile }: TileEvent): void => {
          const pos = L.DomUtil.getPosition(tile);
          tile.style.left = `${pos.x}px`;
          tile.style.top = `${pos.y}px`;
          tile.style.transform = "none";
        };
        const tilePane = map.getPane("tilePane");
        const updateTileBlend = (): void => {
          tilePane?.classList.toggle("satellite-aligned-tiles", !map.getBearing() && Number.isInteger(window.devicePixelRatio));
        };
        updateTileBlend();
        map.on("zoomstart", () => tilePane?.classList.remove("satellite-aligned-tiles"));
        map.on("rotate zoomend resize", updateTileBlend);
        satelliteTileLayer.on("tileloadstart", placeTile);
        labelTileLayer.on("tileloadstart", placeTile);
        satelliteTileLayer.on("tileerror", handleTileError);
        satelliteTileLayer.on("tileload", () => setTileError(null));

        satelliteTileLayer.addTo(map);
        labelTileLayer.addTo(map);
        imageryLayerRef.current = satelliteTileLayer;
      }

      if (!isMapReady) {
        // console.log("[CurrentLocationMap] map initialized");
        setIsMapReady(true);
      }

      const nextZoomLevel = (() => {
        const saved = getSavedZoom(locationCacheKey);
        if (saved !== null) return saved;
        return markerRef.current ? map.getZoom() : DEFAULT_ZOOM_LEVEL;
      })();
      
      const centerLat = baseLoc.lat;
      const centerLon = baseLoc.lon;
      
      const previousFollow = satelliteFollowPositionRef.current;
      const isNewMap = previousFollow?.map !== map;
      const playerMoved = previousFollow?.lat !== centerLat || previousFollow?.lon !== centerLon;
      // 영주 이동 중에는, 그리고 멈추거나 도착한 순간에도 자동 추적을 하지 않는다 (보던 곳을 빼앗지 않게).
      // 진행률은 부대 메뉴에서 확인하고, 지도는 사용자가 자유롭게 본다.
      const lordMovingNow = playerMoveTarget !== null && Date.now() < playerMoveTarget.endsAt;
      const lordOrdered = playerMoveTarget !== null || previousFollow?.ordered === true;
      // POI 목록 변경은 현재 뷰를 유지하고, 플레이어 이동은 지역 선택 여부와 무관하게 따라간다.
      // 단, 아직 중심·줌을 한 번도 받지 못한 지도(새 지도)는 영주 이동 중이어도 반드시 위치를 정한다.
      // (건너뛰면 지도가 '로드 전' 상태로 남아 드래그 끝·좌표 변환마다 "Set map center and zoom first" 예외가 난다)
      const mapUnloaded = !isLeafletMapLoaded(map);
      if (mapUnloaded || ((isNewMap || playerMoved) && !lordOrdered)) {
        map.setView((mapUnloaded && getSavedCenter(locationCacheKey)) || [centerLat, centerLon], nextZoomLevel);
        setZoomLevel(nextZoomLevel);
      }
      satelliteFollowPositionRef.current = { map, lat: centerLat, lon: centerLon, ordered: playerMoveTarget !== null };

      const markerLat = baseLoc.lat;
      const markerLon = baseLoc.lon;

      const syncPlayerMarkerFacingDirection = (nextLon: number) => {
        const previousLon = playerMarkerLastLonRef.current;

        if (previousLon !== null) {
          const deltaLon = nextLon - previousLon;
          if (Math.abs(deltaLon) > SPRITE_DIRECTION_LON_THRESHOLD) {
            playerMarkerFacingLeftRef.current = deltaLon < 0;
          }
        }

        playerMarkerLastLonRef.current = nextLon;
        playerMarkerApplyFacingRef.current?.(playerMarkerFacingLeftRef.current);
      };

      if (lordGarrisonCastle) {
        markerRef.current?.remove();
        markerRef.current = null;
        playerMarkerDisposeRef.current?.();
        playerMarkerDisposeRef.current = null;
        playerMarkerApplyFacingRef.current = null;
      } else if (!markerRef.current) {
        const playerMarker = createPlayerMarkerElement(selectedCharacter);
        playerMarkerDisposeRef.current = playerMarker.dispose;
        playerMarkerCharacterRef.current = selectedCharacter;
        playerMarkerApplyFacingRef.current = playerMarker.applyFacingDirection;

        const icon = L.divIcon({
          className: "three-player-marker",
          html: playerMarker.element,
          iconSize: playerMarker.iconSize,
          iconAnchor: playerMarker.iconAnchor,
        });

        // 성 마커와 같은 자리에 서도 영주를 고를 수 있게 성보다 위에 그린다.
        markerRef.current = L.marker([markerLat, markerLon], {
          icon,
          interactive: true,
          zIndexOffset: UNIT_MARKER_Z,
        }).addTo(map);
        markerRef.current.on("click", () => handleUnitMarkerClick(LORD_UNIT_ID));

        syncPlayerMarkerFacingDirection(markerLon);
      } else if (markerRef.current) {
        if (playerMarkerCharacterRef.current !== selectedCharacter) {
          playerMarkerDisposeRef.current?.();

          const playerMarker = createPlayerMarkerElement(selectedCharacter);
          playerMarkerDisposeRef.current = playerMarker.dispose;
          playerMarkerCharacterRef.current = selectedCharacter;
          playerMarkerApplyFacingRef.current = playerMarker.applyFacingDirection;

          const icon = L.divIcon({
            className: "three-player-marker",
            html: playerMarker.element,
            iconSize: playerMarker.iconSize,
            iconAnchor: playerMarker.iconAnchor,
          });

          markerRef.current.setIcon(icon);
        }

        syncPlayerMarkerFacingDirection(markerLon);
        if (!lordMovingNow) markerRef.current.setLatLng([markerLat, markerLon]);
      }

      if (markerRef.current) {
        if (!markerRef.current.getTooltip()) {
          // 이름표는 캐릭터 발아래 (머리 위 부상 배지 등 상태 표시를 가리지 않게)
          markerRef.current.bindTooltip(playerMapLabel, {
            permanent: true,
            direction: "bottom",
            offset: [0, NAME_LABEL_BELOW_Y],
            className: territoryEnabled ? "map-player-label map-player-label--mine" : "map-player-label",
          });
        } else {
          markerRef.current.setTooltipContent(playerMapLabel);
        }

        markerRef.current.off("click");
      }

    })();

    return () => {
      isCancelled = true;
    };
  }, [selectedCharacter, createPlayerMarkerElement, isMapReady, mapRotationDeg, isHeadingUpMode, playerMapLabel, lordGarrisonCastle, renderablePoiPoints, showMarkerPanel, territoryEnabled, playerLocation, playerMoveTarget]);

  // 지도 위치만 매 프레임 보간한다. UI·서버 위치 갱신 주기는 독립적이다.
  useEffect(() => {
    if (!playerMoveTarget) return;
    let frame = 0;
    let stopped = false;
    const draw = (): void => {
      if (stopped) return;
      const p = positionAtMoveTarget(playerMoveTarget, Date.now());
      const map = mapInstanceRef.current;
      if (map && markerRef.current) moveLeafletSprite(map, markerRef.current, p.lat, p.lon);
      if (!p.arrived) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => { stopped = true; cancelAnimationFrame(frame); };
  }, [playerMoveTarget, isMapReady]);

  const nearbyNeutralCastleKeysRef = useRef(new Set<string>());

  useEffect(() => {
    if (!playerLocation || !isMapReady) {
      return;
    }

    // 축성 위치 지정 중에는 근접 패널을 열지 않는다.
    if (placementRef.current || (territoryEnabled && !territoryStart)) {
      return;
    }

    const playerLat = playerLocation.lat;
    const playerLon = playerLocation.lon;

    const nearby = new Set<string>();
    let entered: MarkerPanel | undefined;
    // 산적 산채에 접근했을 때만 자동으로 정보를 연다.
    for (const point of renderablePoiPoints) {
      const key = point.eventKey;
      if (!key || !isNeutralEventKey(key)) {
        continue;
      }
      const distance = haversineM(playerLat, playerLon, point.lat, point.lon);
      if (distance <= NEUTRAL_RANGE_RADIUS_M) {
        nearby.add(key);
        if (entered || nearbyNeutralCastleKeysRef.current.has(key)) continue;
        entered = {
          ...buildNeutralPanel(point.label, point.eventKey, point.lat, point.lon),
          isProximity: true,
        };
      }
    }

    nearbyNeutralCastleKeysRef.current = nearby;
    if (entered) {
      showMarkerPanel(entered);
    } else if (markerPanel?.isProximity && !nearby.has(markerPanel.eventKey ?? "")) {
      setDialog((current) => current?.kind === "marker" && current.panel === markerPanel ? null : current);
    }
  }, [isMapReady, renderablePoiPoints, playerLocation, markerPanel, showMarkerPanel, territoryEnabled, territoryStart]);

  // ---- 영토전 도보 가능 영역: 현재 동 + 인접 동 + 선택 동 로드 ----
  useEffect(() => {
    if (!territoryEnabled) {
      return;
    }
    const base = playerLocation;
    if (base) {
      // 위치를 도로 인덱스 ID로 변환해 현재 동과 인접 동을 로드한다.
      ensureWalkableData(base.lat, base.lon);
      ensureWalkableLocation(base.lat, base.lon);
    }
    if (selectedAdminCode) {
      // 한국 동 경계의 shapeID는 도로 격자 ID와 동일하다.
      ensureWalkableSelectedDong(selectedAdminCode);
    }
  }, [territoryEnabled, playerLocation, selectedAdminCode, adminGeoJson]);

  // 표시 중인 이동 경로가 화면 근처에서 지나는 동 (100m마다 확인).
  const routeDongKey = useMemo((): string => {
    if (!unitMovePath || !adminViewport || zoomLevel < 15) return "";
    const NEAR_DEG = 0.04;
    const ids = new Set<string>();
    unitMovePath.forEach((b, i) => {
      const a = unitMovePath[i - 1] ?? b;
      if (Math.max(a.lat, b.lat) < adminViewport.lat - NEAR_DEG || Math.min(a.lat, b.lat) > adminViewport.lat + NEAR_DEG ||
          Math.max(a.lon, b.lon) < adminViewport.lon - NEAR_DEG || Math.min(a.lon, b.lon) > adminViewport.lon + NEAR_DEG) return;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b.lat - a.lat), Math.abs(b.lon - a.lon)) / 0.001));
      for (let k = 1; k <= steps; k += 1) {
        const lat = a.lat + ((b.lat - a.lat) * k) / steps;
        const lon = a.lon + ((b.lon - a.lon) * k) / steps;
        if (Math.abs(lat - adminViewport.lat) > NEAR_DEG || Math.abs(lon - adminViewport.lon) > NEAR_DEG) continue;
        for (const id of getWalkableDongIdsAt(lat, lon)) ids.add(id);
      }
    });
    return [...ids].sort().join(",");
    // walkableTick: 도로망 인덱스가 로드된 뒤 다시 계산한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitMovePath, adminViewport, zoomLevel, walkableTick]);

  const getWalkableOverlayDongIds = (base: { lat: number; lon: number }): string[] => {
    const ids = new Set<string>();
    getWalkableDongIdsAt(base.lat, base.lon).forEach((id) => {
      ids.add(id);
      getAdjacentDongIds(id).forEach((adjacentId) => ids.add(adjacentId));
    });
    // 부대 이동 목표 지정 중에는 역삼각형 위치(지도 중앙) 주변도 표시한다.
    if (moveTargetCenter) {
      getWalkableDongIdsAt(moveTargetCenter.lat, moveTargetCenter.lon).forEach((id) => {
        ids.add(id);
        getAdjacentDongIds(id).forEach((adjacentId) => ids.add(adjacentId));
      });
    }
    if (selectedAdminCode) {
      ids.add(selectedAdminCode);
    }
    // 이동 경로가 지나는 옆 동의 길도 칠한다 (안 칠하면 길 밖으로 가는 것처럼 보인다).
    if (routeDongKey) routeDongKey.split(",").forEach((id) => ids.add(id));
    return [...ids];
  };

  // ---- 영토전 도로 오버레이: 로드 완료 시 다시 그리기 ----
  useEffect(() => {
    if (!territoryEnabled) {
      return;
    }
    // 로드 완료 알림이 폭주하면 리렌더 폭주로 이어지므로 300ms로 합친다.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeWalkableData(() => {
      if (timer !== null) {
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        setWalkableTick((tick) => tick + 1);
      }, 300);
    });
    return () => {
      if (timer !== null) {
        clearTimeout(timer);
      }
      unsubscribe();
    };
  }, [territoryEnabled]);

  // 도보 오버레이는 플레이어 좌표 자체가 아니라 플레이어가 속한 도로망 동 집합에만 의존한다.
  // 영주 이동 중 500ms마다 오버레이 이펙트가 다시 돌지 않도록 동 집합 키로 의존성을 좁힌다.
  // (동을 판정할 수 없으면 기존처럼 좌표 키를 써서 매 위치 변화마다 다시 시도한다.)
  const playerWalkableDongKey = useMemo((): string | null => {
    if (!playerLocation) {
      return null;
    }
    let ids: string[] = [];
    try {
      ids = getWalkableDongIdsAt(playerLocation.lat, playerLocation.lon).slice().sort();
    } catch {
      ids = [];
    }
    return ids.length > 0 ? `d:${ids.join(",")}` : `p:${playerLocation.lat},${playerLocation.lon}`;
    // walkableTick: 도로망 인덱스·데이터 로드 후 동 판정을 다시 한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerLocation, walkableTick]);

  const showWalkable = territoryEnabled && Boolean(playerLocation) && zoomLevel >= 15;
  useEffect(() => {
    const base = playerLocationRef.current;
    if (!showWalkable || !base) {
      setWalkableLoadingOnce(false);
      return;
    }
    if (isWalkableDisabled()) {
      setSurfaceTiles(previous => previous.length ? [] : previous);
      setWalkableSurface(null);
      setWalkableLoadingOnce(false);
      return;
    }
    ensureWalkableIndex();
    const ids = getStableOverlayIds(base);
    for (const id of ids) ensureWalkableRaster(id);
    const { tiles, pending } = getWalkableOverlayTilesBestEffort(ids);
    setWalkablePendingOnce(ids.length - pending.length, ids.length);
    if (tiles.length === 0 && pending.length > 0) {
      markWalkableWaiting();
      return;
    }
    setWalkableLoadingOnce(false);
    setSurfaceTiles(previous => previous.length === tiles.length &&
      previous.every((grid, i) => grid.key === tiles[i].key) ? previous : tiles);
    if (pending.length === 0 && prefetchedWalkableIds.current !== ids) {
      prefetchedWalkableIds.current = ids;
      const ring = new Set(ids);
      for (const id of ids) {
        for (const neighbor of getAdjacentDongIds(id)) ring.add(neighbor);
      }
      prefetchWalkableRasters([...ring]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWalkable, walkableTick, playerWalkableDongKey, selectedAdminCode, adminGeoJson, moveTargetCenter, routeDongKey]);

  useEffect(() => {
    if (!surfaceTiles.length) {
      setWalkableSurface(null);
      return;
    }
    const controller = new AbortController();
    void loadWalkableSurface(surfaceTiles, controller.signal).then(surface => {
      if (surface && !controller.signal.aborted) setWalkableSurface(surface);
    }).catch(() => wlog("overlay", "도로 면 생성 실패"));
    return () => controller.abort();
  }, [surfaceTiles]);

  useEffect(() => {
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!showWalkable || !walkableSurface || !isMapReady || !L || !map) return;
    const renderer = createRoadRenderer(L, map);
    const roads = L.geoJSON(walkableSurface, {
      interactive: false,
      style: {
        renderer, className: "walkable-road-outline", fill: true, fillColor: WALKABLE_FILL_COLOR,
        fillOpacity: WALKABLE_GRID_OPACITY, color: WALKABLE_BORDER_COLOR,
        weight: WALKABLE_BORDER_WIDTH_PX, opacity: WALKABLE_BORDER_OPACITY,
      },
    }).addTo(map);
    return () => {
      roads.remove();
      renderer.remove();
    };
  }, [showWalkable, walkableSurface, isMapReady]);

  // Warm the immediately adjacent imagery only after the viewport settles.
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!isMapReady || !map) return;
    const warmed = new Set<string>();
    let timer = 0;
    let idle = 0;
    let pending: string[] = [];
    const cancel = (): void => {
      window.clearTimeout(timer);
      if (idle) window.cancelIdleCallback(idle);
      idle = 0;
      pending = [];
    };
    const warmBatch = (): void => {
      idle = 0;
      if (document.hidden) return;
      for (const url of pending.splice(0, 4)) {
        const image = new Image();
        image.decoding = "async";
        image.fetchPriority = "low";
        image.src = url;
        warmed.add(url);
      }
      if (warmed.size > 256) {
        for (const url of warmed) {
          warmed.delete(url);
          if (warmed.size <= 192) break;
        }
      }
      if (pending.length) timer = window.setTimeout(queueIdle, 150);
    };
    const queueIdle = (): void => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(warmBatch);
      else warmBatch();
    };
    const schedule = (): void => {
      cancel();
      timer = window.setTimeout(() => {
        const imagery = imageryLayerRef.current;
        const L = leafletRef.current;
        if (!L || !imagery || document.hidden || !isLeafletMapLoaded(map)) return;
        const bounds = map.getPixelBounds();
        if (!bounds.min || !bounds.max) return;
        const z = map.getZoom();
        const limit = 2 ** z;
        const left = Math.floor(bounds.min.x / 256) - 1;
        const right = Math.floor(bounds.max.x / 256) + 1;
        const top = Math.floor(bounds.min.y / 256) - 1;
        const bottom = Math.floor(bounds.max.y / 256) + 1;
        for (let x = left; x <= right; x++) {
          for (let y = Math.max(0, top); y <= Math.min(limit - 1, bottom); y++) {
            if (x !== left && x !== right && y !== top && y !== bottom) continue;
            const coords = L.point(((x % limit) + limit) % limit, y);
            const url = imagery.getTileUrl(Object.assign(coords, { z }));
            if (!warmed.has(url)) pending.push(url);
          }
        }
        if (pending.length) queueIdle();
      }, 650);
    };
    map.on("movestart zoomstart", cancel);
    map.on("moveend", schedule);
    schedule();
    return () => {
      cancel();
      map.off("movestart zoomstart", cancel);
      map.off("moveend", schedule);
    };
  }, [isMapReady]);

  useEffect(() => {
    if (!isMapReady || !mapInstanceRef.current) {
      return;
    }

    const map = mapInstanceRef.current;
    const syncZoomLevel = () => {
      setZoomLevel(map.getZoom());
    };
    const syncAdminViewport = () => {
      try {
        const c = map.getCenter();
        if (c && Number.isFinite(c.lat) && Number.isFinite(c.lng)) {
          updateAdminViewport(c.lat, c.lng);
          sessionStorage.setItem(`map-center:${locationCacheKey}`, JSON.stringify([c.lat, c.lng]));
        }
      } catch {}
    };

    syncZoomLevel();
    syncAdminViewport();
    map.on("zoomend", syncZoomLevel);
    map.on("moveend", syncZoomLevel);
    map.on("moveend", syncAdminViewport);

    return () => {
      map.off("zoomend", syncZoomLevel);
      map.off("moveend", syncZoomLevel);
      map.off("moveend", syncAdminViewport);
    };
  }, [isMapReady, updateAdminViewport, locationCacheKey]);

  useEffect(() => {
    if (!isMapReady || !mapInstanceRef.current || clusterUnits.length === 0) {
      setEdgeIndicators((previousIndicators) => (previousIndicators.length === 0 ? previousIndicators : []));
      return;
    }

    const map = mapInstanceRef.current;
    const pointById = new Map<number, MapPoint>();
    for (const point of renderablePoiPoints) {
      pointById.set(point.id, point);
    }

    const edgeClusters = clusterUnits.flatMap(cluster => {
      const candidates = cluster.id.split("-").flatMap(id => {
        const poi = pointById.get(Number.parseInt(id, 10));
        return poi ? [poi] : [];
      });
      if (!candidates.length) return [];
      let lat = 0;
      let lon = 0;
      let nearest = Infinity;
      for (const point of candidates) {
        lat += point.lat;
        lon += point.lon;
        if (playerLocation) nearest = Math.min(nearest, haversineM(playerLocation.lat, playerLocation.lon, point.lat, point.lon));
      }
      return [{
        lat: lat / candidates.length, lon: lon / candidates.length, count: candidates.length,
        id: candidates.map(point => point.id).sort((a, b) => a - b).join("-"),
        nearestDistanceMeters: Number.isFinite(nearest) ? nearest : null,
      }];
    });

    const updateEdgeIndicators = () => {
      // 지도 중심·줌이 정해지기 전에는 좌표 변환이 예외를 던진다 ("Set map center and zoom first").
      if (!isLeafletMapLoaded(map)) {
        return;
      }
      const size = map.getSize();
      const width = size.x;
      const height = size.y;
      const padding = 52;
      const toolbarHeight = bottomToolbarRef.current?.offsetHeight ?? EDGE_INDICATOR_FALLBACK_TOOLBAR_HEIGHT;
      const bottomReserved = Math.max(0, toolbarHeight + EDGE_INDICATOR_BOTTOM_SAFE_GAP);
      // 글자가 잘리지 않고, 영토전에서는 왼쪽 위 상황판과 오른쪽 단추에 가리지 않는 자리
      const minX = 72;
      const maxX = Math.max(minX + 1, width - (territoryEnabled ? 132 : 72));
      const minY = territoryEnabled ? 236 : padding;
      const maxY = Math.max(minY + 1, height - padding - bottomReserved);

      const nextIndicators: EdgeIndicator[] = [];
      for (const cluster of edgeClusters) {
        const point = map.latLngToContainerPoint([cluster.lat, cluster.lon]);
        const isInside = point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height;
        if (isInside) {
          continue;
        }

        const projected = projectToEdge(width, height, point.x, point.y, padding, {
          minX,
          maxX,
          minY,
          maxY,
        });
        if (!projected) {
          continue;
        }

        nextIndicators.push({
          id: cluster.id,
          left: projected.left,
          top: projected.top,
          angle: projected.angle,
          count: cluster.count,
          nearestDistanceMeters: cluster.nearestDistanceMeters,
        });
      }

      const browserWidth =
        typeof window !== "undefined" && Number.isFinite(window.innerWidth) && window.innerWidth > 0
          ? window.innerWidth
          : width;
      const mergedIndicators = mergeOverlappingIndicators(nextIndicators, browserWidth);
      setEdgeIndicators((previousIndicators) => {
        if (previousIndicators.length !== mergedIndicators.length) {
          return mergedIndicators;
        }

        const hasDifference = previousIndicators.some((indicator, index) => {
          const next = mergedIndicators[index];
          return (
            indicator.id !== next.id ||
            indicator.count !== next.count ||
            Math.abs(indicator.left - next.left) > 0.01 ||
            Math.abs(indicator.top - next.top) > 0.01 ||
            Math.abs(indicator.angle - next.angle) > 0.01 ||
            Math.abs((indicator.nearestDistanceMeters ?? -1) - (next.nearestDistanceMeters ?? -1)) > 0.1
          );
        });

        return hasDifference ? mergedIndicators : previousIndicators;
      });
    };

    let rafId = 0;
    let trailingId = 0;
    let lastRun = 0;
    // 드래그 중 매 프레임 setState하면 지도 전체가 리렌더돼 버벅인다.
    // 이동 중에는 trailing 250ms로 묶고, 이동 종료 시점에 즉시 갱신한다.
    const EDGE_UPDATE_MIN_INTERVAL = 250;
    const runUpdate = (): void => {
      lastRun = typeof performance !== "undefined" ? performance.now() : Date.now();
      cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(updateEdgeIndicators);
    };
    const scheduleUpdate = () => {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (now - lastRun >= EDGE_UPDATE_MIN_INTERVAL) {
        lastRun = now;
        window.clearTimeout(trailingId);
        cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(updateEdgeIndicators);
        return;
      }
      window.clearTimeout(trailingId);
      trailingId = window.setTimeout(runUpdate, EDGE_UPDATE_MIN_INTERVAL - (now - lastRun));
    };
    const scheduleImmediate = (): void => {
      window.clearTimeout(trailingId);
      runUpdate();
    };

    updateEdgeIndicatorsRef.current = scheduleUpdate;

    updateEdgeIndicators();
    map.on("move", scheduleUpdate);
    map.on("zoom", scheduleUpdate);
    map.on("moveend", scheduleImmediate);
    map.on("rotate", scheduleUpdate);
    map.on("rotateend", scheduleImmediate);
    map.on("resize", scheduleImmediate);

    return () => {
      window.clearTimeout(trailingId);
      cancelAnimationFrame(rafId);
      updateEdgeIndicatorsRef.current = null;
      map.off("move", scheduleUpdate);
      map.off("zoom", scheduleUpdate);
      map.off("moveend", scheduleImmediate);
      map.off("rotate", scheduleUpdate);
      map.off("rotateend", scheduleImmediate);
      map.off("resize", scheduleImmediate);
    };
  }, [clusterUnits, isMapReady, playerLocation, renderablePoiPoints]);

  useEffect(() => {
    if (!isMapReady || clusterUnits.length === 0) {
      return;
    }

    const rotationTick = isHeadingUpMode ? mapRotationDeg : 0;
    if (!Number.isFinite(rotationTick)) {
      return;
    }

    updateEdgeIndicatorsRef.current?.();
  }, [isHeadingUpMode, mapRotationDeg, isMapReady, clusterUnits.length]);

  useEffect(() => {
    let cancelled = false;
    void createThreeCompassDataUrl().then((url) => {
      if (!cancelled) {
        setCompassIconDataUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [createThreeCompassDataUrl]);

  useEffect(() => {
    setEdgeIndicatorIconDataUrl(createThreeEdgeIndicatorDataUrl());
  }, [createThreeEdgeIndicatorDataUrl]);

  const mapVisualRotationDeg = isHeadingUpMode ? mapRotationDeg : 0;

  const resolveIndicatorEdge = useCallback((indicator: EdgeIndicator): "left" | "right" | "top" | "bottom" => {
    const container = mapContainerRef.current;
    const width = container?.clientWidth ?? (typeof window !== "undefined" ? window.innerWidth : 0);
    const height = container?.clientHeight ?? (typeof window !== "undefined" ? window.innerHeight : 0);

    const distLeft = indicator.left;
    const distRight = Math.max(0, width - indicator.left);
    const distTop = indicator.top;
    const distBottom = Math.max(0, height - indicator.top);

    let edge: "left" | "right" | "top" | "bottom" = "left";
    let best = distLeft;

    if (distRight < best) {
      edge = "right";
      best = distRight;
    }

    if (distTop < best) {
      edge = "top";
      best = distTop;
    }

    if (distBottom < best) {
      edge = "bottom";
    }

    return edge;
  }, []);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!isMapReady || !map) {
      return;
    }

    map.setBearing(isHeadingUpMode ? mapRotationDeg : 0);
  }, [isHeadingUpMode, isMapReady, mapRotationDeg]);

  useEffect(() => {
    if (!isMapReady) {
      return;
    }

    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!map || !L) {
      return;
    }

    const layer = ensureNearbyPlayerLayer();
    if (!layer) {
      return;
    }

    const markerMap = nearbyPlayerMarkerMapRef.current;
    const samples = new Map<Marker, { from: { lat: number; lng: number }; to: [number, number]; start: number }>();
    let frame = 0;
    const draw = (time: number): void => {
      for (const [marker, sample] of samples) {
        if (!marker.getElement()) { samples.delete(marker); continue; }
        const t = Math.min(1, Math.max(0, time - sample.start) / NEARBY_PLAYERS_POLL_INTERVAL_MS);
        moveLeafletSprite(map, marker, sample.from.lat + (sample.to[0] - sample.from.lat) * t, sample.from.lng + (sample.to[1] - sample.from.lng) * t);
        if (t >= 1) samples.delete(marker);
      }
      frame = samples.size ? requestAnimationFrame(draw) : 0;
    };
    let cancelled = false;
    let lastWriteAt = 0;

    const syncNearbyPlayers = async () => {
      if (cancelled) {
        return;
      }

      // 이펙트가 처음 실행된 시점의 값이 아니라 최신 값을 ref로 읽는다
      // (영토전 시작 위치가 지도 준비 후에 정해져도 기록·조회가 멈추지 않게).
      const isTerritory = territoryEnabledRef.current;
      const start = territoryStartRef.current;
      const startLocation =
        isTerritory && start
          ? { lat: start.lat, lon: start.lon }
          : null;
      // 현재 영주 위치(이동 중 위치·수동 위치·시작 위치 순)를 기록한다.
      // 상대방 지도에는 이 위치에 영주 캐릭터가 표시된다.
      const lordLocation = isTerritory ? playerLocationRef.current : null;
      const baseLocation = lordLocation ?? startLocation;

      const previousWriteLocation = lastLocationWriteRef.current;
      const movedDistance =
        previousWriteLocation && baseLocation
          ? haversineM(
              previousWriteLocation.lat,
              previousWriteLocation.lon,
              baseLocation.lat,
              baseLocation.lon
            )
          : Number.POSITIVE_INFINITY;
      // 제자리여도 주기적으로 다시 기록한다: 주변 플레이어 조회는 최근 NEARBY_PLAYERS_SINCE_SEC초 안에
      // 기록된 사용자만 돌려주므로, 움직이지 않는 영주는 그 뒤로 상대방 지도에서 사라졌다.
      const shouldWriteLocation =
        baseLocation !== null &&
        (movedDistance >= PLAYER_LOCATION_MIN_MOVE_METERS ||
          Date.now() - lastWriteAt >= PLAYER_LOCATION_HEARTBEAT_MS);

      if (shouldWriteLocation && baseLocation) {
        try {
          const response = await fetch("/api/player-location", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            // 제자리면 좌표를 빼서, 다른 창에서 옮긴 영주를 되돌리지 않는다
            body: JSON.stringify(movedDistance >= PLAYER_LOCATION_MIN_MOVE_METERS ? { lat: baseLocation.lat, lon: baseLocation.lon } : {}),
          });

          if (response.status === 409) {
            // 서버가 아는 위치와 맞지 않으면 서버가 알려 준 이동을 따른다
            const { order } = (await response.json()) as { order?: UnitMoveTarget };
            if (order && !cancelled) {
              try {
                window.localStorage.setItem(LORD_ORDER_STORAGE_KEY, JSON.stringify(order));
              } catch { /* 저장소가 비활성화되어도 이동은 따른다. */ }
              setPlayerMoveTarget(order);
            }
          }
          if (response.ok) {
            lastWriteAt = Date.now();
            lastLocationWriteRef.current = {
              lat: baseLocation.lat,
              lon: baseLocation.lon,
            };
          }
        } catch {
        }
      }

      if (cancelled || !mapPollingActive("travel")) {
        return;
      }

      let bounds: ReturnType<typeof map.getBounds>;
      try {
        bounds = map.getBounds();
      } catch {
        // 언마운트(페이지 이동) 후 해제된 지도 접근은 무시한다.
        return;
      }
      if (typeof (bounds as unknown as { pad?: (ratio: number) => typeof bounds }).pad === "function") {
        bounds = (bounds as unknown as { pad: (ratio: number) => typeof bounds }).pad(
          NEARBY_PLAYERS_BOUNDS_PAD_RATIO
        );
      }

      const query = new URLSearchParams({
        north: bounds.getNorth().toString(),
        south: bounds.getSouth().toString(),
        east: bounds.getEast().toString(),
        west: bounds.getWest().toString(),
        sinceSec: NEARBY_PLAYERS_SINCE_SEC.toString(),
        limit: NEARBY_PLAYERS_LIMIT.toString(),
      });

      try {
        const response = await fetch(`/api/nearby-players?${query.toString()}`);
        if (!response.ok) {
          return;
        }

        const payload = (await response.json()) as { players?: NearbyPlayer[]; serverNow?: number };
        if (cancelled) return;
        const players = Array.isArray(payload.players) ? payload.players : [];
        // 다른 영주의 부상 표시 (마커 상자에 player-injured, 이름표에 "· 부상").
        const applyNearbyInjury = (marker: Marker, player: NearbyPlayer): void => {
          const injured = typeof player.injuredUntil === "number" && player.injuredUntil > Date.now();
          marker.getElement()?.querySelector(".player-marker-root")?.classList.toggle("player-injured", injured);
          const label = `${territoryEnabledRef.current ? (player.title ?? "부족장") + " " : ""}${player.nickname || "PLAYER"}${injured ? " · 부상" : ""}`;
          marker.setTooltipContent(label);
          if (territoryEnabledRef.current) {
            const side = playerSidesRef.current[player.userId] ?? "foe";
            const body = marker.getElement()?.querySelector<HTMLElement>(".map-rotation-upright");
            if (body) markUnitSide(body, side);
            const name = marker.getTooltip()?.getElement();
            if (name) name.dataset.side = side;
          }
        };
        const nextIds = new Set(players.map((player) => player.userId));

        markerMap.forEach((entry, id) => {
          if (!nextIds.has(id)) {
            entry.marker.remove();
            entry.dispose();
            markerMap.delete(id);
          }
        });

        players.forEach((player) => {
          if (!Number.isFinite(player.lat) || !Number.isFinite(player.lon)) {
            return;
          }

          const position: [number, number] = [player.lat, player.lon];
          const selectedCharacter = parsePlayerCharacter(player.selectedCharacter);
          const existing = markerMap.get(player.userId);
          if (existing && existing.selectedCharacter !== selectedCharacter) {
            existing.marker.remove();
            existing.dispose();
            markerMap.delete(player.userId);
          }

          const currentEntry = markerMap.get(player.userId);
          if (!currentEntry) {
            const markerVisual = createNearbyPlayerMarkerVisual(selectedCharacter);
            if (!markerVisual) {
              return;
            }

            const marker = L.marker(position, { icon: markerVisual.icon, zIndexOffset: UNIT_MARKER_Z }).addTo(layer);
            if (territoryEnabledRef.current) {
              // 영토전: 다른 영주를 탭하면 정보 패널 + 공격 버튼.
              const ownerId = player.userId;
              marker.on("click", () => {
                const latest = markerMap.get(ownerId)?.latest ?? player;
                const raw = marker.getTooltip()?.getContent();
                const label = typeof raw === "string" ? raw : player.nickname || "영주";
                const injured = label.endsWith(" · 부상");
                const name = label.replace(/ · 부상$/, "");
                const me = getPlayerLocation();
                const dist = me ? Math.round(haversineM(me.lat, me.lon, latest.lat, latest.lon)) : null;
                showMarkerPanel({
                  title: name,
                  lines: [
                    `상태: ${injured ? "부상 중" : "활동 중"}`,
                    ...(dist !== null ? [`거리: ${dist}m`] : []),
                  ],
                  pvpTarget: { type: "lord", ownerId, targetId: "lord", name },
                  lat: latest.lat,
                  lon: latest.lon,
                });
              });
            }
            marker.bindTooltip(player.nickname || "PLAYER", {
              permanent: true,
              direction: "bottom",
              offset: [0, NAME_LABEL_BELOW_Y],
              className: "map-player-label",
            });

            markerMap.set(player.userId, {
              marker,
              dispose: markerVisual.dispose,
              selectedCharacter, latest: { lat: player.lat, lon: player.lon },
            });
            applyNearbyInjury(marker, player);
            return;
          }

          currentEntry.latest = { lat: player.lat, lon: player.lon };
          const from = currentEntry.marker.getLatLng();
          const prior = samples.get(currentEntry.marker);
          if ((from.lat !== position[0] || from.lng !== position[1]) && !(prior?.to[0] === position[0] && prior.to[1] === position[1])) {
            samples.set(currentEntry.marker, { from, to: position, start: performance.now() });
            if (!frame) frame = requestAnimationFrame(draw);
          }
          applyNearbyInjury(currentEntry.marker, player);
        });
      } catch {
      }
    };

    // 영주가 이동 중이면 입력이 없어도 위치를 계속 알린다 (상대 지도에서 이동이 보이도록).
    const stopPolling = pollActiveMap(syncNearbyPlayers, NEARBY_PLAYERS_POLL_INTERVAL_MS, true, "travel");
    return () => {
      cancelled = true;
      stopPolling();
      cancelAnimationFrame(frame);
      samples.clear();
      markerMap.forEach((entry) => {
        entry.marker.remove();
        entry.dispose();
      });
      markerMap.clear();
    };
  }, [createNearbyPlayerMarkerVisual, ensureNearbyPlayerLayer, isMapReady, LORD_ORDER_STORAGE_KEY]);

  const getTerritoryCenter = useCallback((): { lat: number; lon: number } | null => {
    try {
      const map = mapInstanceRef.current as unknown as {
        getCenter?: () => { lat?: unknown; lng?: unknown } | null;
      } | null;
      const center = map?.getCenter?.() ?? null;
      if (!center) {
        return null;
      }
      const lat = typeof center.lat === "number" ? center.lat : Number(center.lat);
      const lon = typeof center.lng === "number" ? center.lng : Number(center.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return null;
      }
      return { lat, lon };
    } catch {
      return null;
    }
  }, []);

  // 플레이어 위치 (조이스틱 기점 우선). 게임 로직은 이 getter만 쓴다.
  // identity가 바뀌지 않도록 ref에서 최신 위치를 읽는다 (영주 이동 중 하위 이펙트 재실행 방지).
  const getPlayerLocation = useCallback((): { lat: number; lon: number } | null => {
    const current = playerLocationRef.current;
    if (!current) {
      return null;
    }
    return { lat: current.lat, lon: current.lon };
  }, []);
  // 추적 대상(무법자·남의 부대·남의 영주)의 현재 위치. 이동 중이면 애니메이션과 같은 수식으로 계산한다
  // (화면 밖 마커는 위치 갱신을 건너뛰므로 마커 좌표만 믿지 않는다).
  const getTrackTargetPosition = useCallback((targetId: string): { lat: number; lon: number } | null => {
    if (targetId.startsWith("player:")) {
      const entry = nearbyPlayerMarkerMapRef.current.get(targetId.slice("player:".length));
      if (!entry) {
        return null;
      }
      return entry.latest;
    }
    const mark = unitMarksRef.current.find((m) => m.id === targetId && !m.mine);
    if (!mark) {
      return null;
    }
    const anim = unitMoveAnimationsRef.current.get(targetId);
    if (anim && !anim.done) {
      const pos = positionAtMoveTarget(
        anim.target,
        targetId.startsWith("neutral-") ? serverNow() : Date.now(),
      );
      if (Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
        return { lat: pos.lat, lon: pos.lon };
      }
    }
    const marker = unitMarkerMapRef.current.get(targetId);
    if (marker) {
      const ll = marker.getLatLng();
      return { lat: ll.lat, lon: ll.lng };
    }
    return { lat: mark.lat, lon: mark.lon };
  }, []);

  // 화면 중앙(목적지 조준점) 가까이에 있는 추적 대상이나 내 성·항구(주둔할 곳), 동맹국 성(원군을 보낼 곳)을 찾는다. 화면 픽셀 기준 반경 안의 가장 가까운 것.
  const findTrackTargetAtCenter = useCallback((): TrackTarget | null => {
    const map = mapInstanceRef.current;
    if (!map) {
      return null;
    }
    let size: { x: number; y: number };
    try {
      size = map.getSize();
    } catch {
      return null;
    }
    if (!isLeafletMapLoaded(map)) {
      return null;
    }
    const cx = size.x / 2;
    const cy = size.y / 2;
    const LOCK_RADIUS_PX = 34;
    let best: (TrackTarget & { d: number }) | null = null;
    const consider = (id: string, name: string, castle?: { lat: number; lon: number; ally: boolean }): void => {
      const pos = castle ?? getTrackTargetPosition(id);
      if (!pos) {
        return;
      }
      let pt: { x: number; y: number };
      try {
        pt = map.latLngToContainerPoint([pos.lat, pos.lon]);
      } catch {
        return;
      }
      // 마커 기준점(캐릭터 몸통 가운데)과 조준점(역삼각형 가운데) 사이 화면 거리.
      const d = Math.hypot(pt.x - cx, pt.y - cy);
      if (d <= LOCK_RADIUS_PX && (!best || d < best.d)) {
        best = { id, name, lat: pos.lat, lon: pos.lon, d, ...(castle ? { castleKey: id, ally: castle.ally } : {}) };
      }
    };
    // 멀리서 보면 짐승은 지도에 그리지 않으므로 목적지로도 잡지 않는다
    const wildHidden = map.getZoom() < 15;
    for (const mark of unitMarksRef.current) {
      if (!mark.mine && !(wildHidden && mark.id.startsWith("neutral-"))) {
        consider(mark.id, mark.name);
      }
    }
    nearbyPlayerMarkerMapRef.current.forEach((entry, userId) => {
      const content = entry.marker.getTooltip()?.getContent();
      const raw = typeof content === "string" ? content.replace(/ · 부상$/, "") : "";
      consider(`player:${userId}`, raw ? `영주 ${raw}` : "영주");
    });
    for (const { castleKey, name, mine, relation, building, lat, lon } of territoryCastles) {
      const ally = !mine && relation === "alliance";
      if ((mine || ally) && !building && lat !== null && lon !== null) consider(castleKey, name, { lat, lon, ally });
    }
    return best;
  }, [getTrackTargetPosition, territoryCastles]);

  const isTerritoryVisible = useCallback(
    (lat: number, lon: number): boolean => {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return true;
      }
      try {
        const map = mapInstanceRef.current as unknown as {
          getBounds?: () => { contains?: (p: [number, number]) => unknown } | null;
        } | null;
        const bounds = map?.getBounds?.();
        const contains = bounds?.contains?.([lat, lon]);
        return typeof contains === "boolean" ? contains : true;
      } catch {
        return true;
      }
    },
    [],
  );

  const panTerritoryTo = useCallback(
    (lat: number, lon: number): void => {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return;
      }
      const map = mapInstanceRef.current;
      if (map) {
        try {
          map.panTo([lat, lon], { animate: true });
        } catch {
          try {
            map.setView([lat, lon], map.getZoom());
          } catch {
            // ignore
          }
        }
      }
    },
    [],
  );

  const revealAbovePanel = useCallback((lat: number, lon: number, panel: DOMRect, follow: boolean): void => {
    const map = mapInstanceRef.current;
    // 손가락으로 끌고 있는 지도를 빼앗지 않는다.
    if (!map || !isLeafletMapLoaded(map) || document.body.classList.contains("leaflet-dragging")) return;
    const box = map.getContainer().getBoundingClientRect();
    const point = map.latLngToContainerPoint([lat, lon]);
    const x = point.x + box.left;
    const y = point.y + box.top;
    // 캐릭터 폭과 발밑 이름표까지 포함한 여유. 화면 밖으로 치워 둔 캐릭터는 따라가지 않는다.
    if (!follow && (x < panel.left - 40 || x > panel.right + 40 || y < panel.top - 56 || y > panel.bottom)) return;
    const size = map.getSize();
    const center = map.containerPointToLatLng([
      size.x / 2 + x - (panel.left + panel.right) / 2,
      size.y / 2 + y - panel.top * 0.6,
    ]);
    if (!follow) {
      panTerritoryTo(center.lat, center.lng);
      return;
    }
    // 두 손가락 확대·확대 애니메이션 도중에는 옮기지 않는다 (확대가 끊긴다)
    const zooming = map as unknown as { _animatingZoom?: boolean; touchZoom?: { _zooming?: boolean } };
    if (zooming._animatingZoom || zooming.touchZoom?._zooming) return;
    // 1초마다 불리므로 1초 동안 고르게 옮겨 끊기지 않게 한다. 화면보다 멀면 바로 옮긴다.
    map.panTo(center, { duration: 1, easeLinearity: 1 });
  }, [panTerritoryTo]);

  const onMapDrag = useCallback((listener: () => void): (() => void) => {
    const map = mapInstanceRef.current;
    map?.on("dragstart", listener);
    return () => void map?.off("dragstart", listener);
  }, []);

  const castlePoints = useMemo(
    () => [
      ...(points ?? [])
        .filter((p) => (p.eventKey ?? "").trim().startsWith("castle-"))
        .map((p) => ({
          eventKey: (p.eventKey ?? "").trim(),
          lat: p.lat,
          lon: p.lon,
          label: p.label ?? "",
        })),
      ...TOWNS.map(({ key, lat, lon, name }) => ({ eventKey: key, lat, lon, label: name })),
    ],
    [points]
  );

  // 영토전: 부대 마커 레이어 (이동 중 깜빡임 방지: 마커 재사용 + 위치만 갱신)
  useEffect(() => {
    if (!territoryEnabled || !isMapReady) {
      return;
    }
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!map || !L) {
      return;
    }
    if (!unitLayerRef.current) {
      unitLayerRef.current = L.layerGroup().addTo(map);
    }
    const seen = new Set<string>();
    const esc = (value: string): string =>
      value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    for (const mark of unitMarks) {
      if (!Number.isFinite(mark.lat) || !Number.isFinite(mark.lon)) {
        continue;
      }
      // 줌 15 미만에서는 무법자를 숨긴다 (중립성·성과 동일 조건).
      if (zoomLevel < 15 && mark.id.startsWith("neutral-")) {
        continue;
      }
      seen.add(mark.id);
      const unitSide: CastleSide = mark.mine ? "mine" : playerSides[mark.ownerId ?? ""] ?? "foe";
      let existing = unitMarkerMapRef.current.get(mark.id);
      // 군선에 타고 내리면 그림이 바뀌므로 표식을 새로 만든다
      if (existing && !!existing.getElement()?.querySelector(".map-ship") !== !!mark.ship) {
        unitLayerRef.current.removeLayer(existing);
        unitMarkerMapRef.current.delete(mark.id);
        existing = undefined;
      }
      // 플레이어 캐릭터처럼 이동 방향(경도 증감)에 따라 좌우 반전한다.
      const prevFacing = unitFacingRef.current.get(mark.id);
      let facingLeft = prevFacing?.left ?? false;
      if (prevFacing && Math.abs(mark.lon - prevFacing.lon) > 1e-7) {
        facingLeft = mark.lon < prevFacing.lon;
      }
      unitFacingRef.current.set(mark.id, { lon: mark.lon, left: facingLeft });
      const applyUnitFacing = (marker: Marker): void => {
        const img = marker.getElement()?.querySelector<HTMLElement>(TERRITORY_SPRITE_SELECTOR);
        if (img) {
          // 병사 스프라이트 기본 방향이 왼쪽이므로 플레이어와 반대로 뒤집는다.
          // 무법자는 기본 방향이 오른쪽이라 플레이어와 동일하게 뒤집는다.
          const isOutlaw = img.classList.contains("territory-outlaw");
          const next = facingLeft
            ? isOutlaw
              ? "scaleX(-1)"
              : "scaleX(1)"
            : isOutlaw
              ? "scaleX(1)"
              : "scaleX(-1)";
          if (img.style.transform !== next) {
            img.style.transform = next;
          }
        }
      };
      const applyUnitWalk = (marker: Marker): void => {
        const img = marker.getElement()?.querySelector<HTMLElement>(TERRITORY_SPRITE_SELECTOR);
        if (img) {
          const next = mark.moving ? "1" : "0";
          if (img.dataset.walk !== next) {
            img.dataset.walk = next;
          }
        }
      };
      if (existing) {
        // 지도가 직접 애니메이션 중인 타인 부대는 서버 스냅샷으로 위치를 덮어쓰지 않는다.
        const mapAnimHold = !!mark.moveTarget;
        if (!mapAnimHold) {
          const cur = existing.getLatLng();
          if (Math.abs(cur.lat - mark.lat) > 1e-7 || Math.abs(cur.lng - mark.lon) > 1e-7) {
            existing.setLatLng([mark.lat, mark.lon]);
          }
        }
        applyUnitFacing(existing);
        applyUnitWalk(existing);
        const el = existing.getElement()?.querySelector(".unit-pin-label");
        if (el && el.textContent !== mark.name) {
          el.textContent = mark.name;
        }
        const pin = existing.getElement()?.querySelector<HTMLElement>(".unit-pin");
        if (pin) {
          if (!mark.id.startsWith("neutral-")) markUnitSide(pin, unitSide);
          pin.classList.toggle("unit-pin-selected", mark.selected);
          pin.classList.toggle("unit-injured", mark.injured === true);
          if (mark.id.startsWith("neutral-")) {
            const want = outlawDiffClass(mark.outlawWinRate);
            for (const c of ["unit-pin-outlaw-easy", "unit-pin-outlaw-even", "unit-pin-outlaw-hard"]) {
              pin.classList.toggle(c, c === want);
            }
          }
        }
        continue;
      }
      const isNeutralMark = mark.id.startsWith("neutral-");
      const sprite = isNeutralMark
        ? territoryOutlawAnimationMarkup(mark.outlawTier ?? outlawTierForId(Number(mark.id.slice("neutral-".length))))
        : !mark.ship ? territorySoldierAnimationMarkup()
          // 부대가 탄 군선은 갑판에 장수가 서 있다
          : `${shipSprite("war", 72)}${isWarshipId(mark.id) ? "" : `<span class="ship-crew">${territorySoldierAnimationMarkup()}</span>`}`;
      const icon = L.divIcon({
        className: "map-unit-marker",
        html: `<div class="unit-pin${isNeutralMark ? " unit-pin-enemy" : ""}${mark.selected ? " unit-pin-selected" : ""}${mark.injured ? " unit-injured" : ""}${isNeutralMark && outlawDiffClass(mark.outlawWinRate) ? ` ${outlawDiffClass(mark.outlawWinRate)}` : ""} map-rotation-upright">${sprite}<span class="unit-pin-label">${esc(mark.name)}</span></div>`,
        iconSize: [72, 68],
        iconAnchor: [36, 26],
      });
      // 무법자: 탭하면 정보 패널 (15m 인접 시 공격 버튼).
      const isEnemyUnitMark = !mark.mine && !isNeutralMark && !!mark.ownerId;
      const marker = L.marker([mark.lat, mark.lon], {
        icon, interactive: mark.mine || isNeutralMark || isEnemyUnitMark, zIndexOffset: UNIT_MARKER_Z,
      }).addTo(unitLayerRef.current);
      const newPin = marker.getElement()?.querySelector<HTMLElement>(".unit-pin");
      if (newPin && !isNeutralMark) markUnitSide(newPin, unitSide);
      if (mark.mine) {
        marker.on("click", () => handleUnitMarkerClick(mark.id));
        if (mark.ship) {
          // 타고 내릴 수 있는 범위. 배를 따라다니고 배와 함께 사라진다.
          const reach = L.circle(marker.getLatLng(), {
            radius: BOARD_REACH_M, color: "#ffd166", weight: 3, dashArray: "8 6", fillColor: "#ffd166", fillOpacity: 0.18, interactive: false,
          }).addTo(map);
          marker.on("move", () => reach.setLatLng(marker.getLatLng()));
          marker.on("remove", () => reach.remove());
        }
      } else if (isEnemyUnitMark) {
        // 다른 영주의 부대: 탭하면 정보 패널 + 공격 버튼.
        marker.on("click", () => {
          const fresh = unitMarksRef.current.find((m) => m.id === mark.id) ?? mark;
          const ownerId = fresh.ownerId;
          if (!ownerId) {
            return;
          }
          applyHostileInstant(marker, mark.id);
          const pos = getTrackTargetPosition(mark.id) ?? { lat: fresh.lat, lon: fresh.lon };
          const me = getPlayerLocation();
          const dist = me ? Math.round(haversineM(me.lat, me.lon, pos.lat, pos.lon)) : null;
          showMarkerPanel({
            title: `${fresh.ownerName ? `${fresh.ownerName}의 ` : ""}${fresh.ship ? "군선" : fresh.name}`,
            lines: [
              ...(fresh.ship && !isWarshipId(mark.id) ? [`탄 부대: ${fresh.name}`] : []),
              `상태: ${fresh.injured ? "부상 중" : fresh.moving ? "이동 중" : "대기 중"}`,
              ...(isWarshipId(mark.id) ? ["부대가 타지 않은 빈 배입니다."] : []),
              ...(dist !== null ? [`거리: ${dist}m`] : []),
            ],
            pvpTarget: { type: "unit", ownerId, targetId: mark.id, name: fresh.name, ship: fresh.ship },
            lat: pos.lat,
            lon: pos.lon,
          });
        });
      } else if (isNeutralMark) {
        marker.on("click", (event) => {
          const castle = castleAtRef.current(event.containerPoint, marker.getLatLng());
          if (castle) {
            openCastle(castle);
            return;
          }
          const wildId = Number.parseInt(mark.id.slice("neutral-".length), 10);
          if (!Number.isFinite(wildId)) {
            return;
          }
          // 마커는 폴링과 무관하게 재사용되므로 클로저 mark는 오래된 데이터일 수 있다.
          // 탭 시점의 최신 스냅샷으로 경로·위치를 조회한다.
          const freshMark = unitMarksRef.current.find((m) => m.id === mark.id) ?? mark;
          applyHostileInstant(marker, mark.id);
          // 패널 좌표는 폴링 시점 좌표가 아닌 현재 보간 위치를 사용한다
          // (그렇지 않으면 출발 지점으로 화면이 이동하고 버튼이 잘못 표시된다).
          // 마커 애니메이션과 같은 저장 경로 구간을 따라 보간해 표시 위치와 일치시킨다.
          let liveLat = freshMark.lat;
          let liveLon = freshMark.lon;
          try {
            const t = freshMark.moveTarget;
            if (t && Number.isFinite(t.lat) && Number.isFinite(t.lon) && serverNow() < t.endsAt) {
              const sub = neutralLegSubpath(t.fromLat, t.fromLon, t.lat, t.lon, t.path ?? null, t.pathIdx ?? null);
              const pos = positionAtMoveTarget(
                {
                  fromLat: t.fromLat,
                  fromLon: t.fromLon,
                  lat: t.lat,
                  lon: t.lon,
                  startedAt: t.startedAt,
                  endsAt: t.endsAt,
                  via: null,
                  path: sub,
                },
                serverNow(),
              );
              if (Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
                liveLat = pos.lat;
                liveLon = pos.lon;
              }
            }
          } catch {
            // 폴백: 폴링 좌표 유지
          }
          const tapLoc = getPlayerLocation();
          const tapDist =
            tapLoc && Number.isFinite(tapLoc.lat) && Number.isFinite(tapLoc.lon)
              ? Math.max(0, Math.round(haversineM(tapLoc.lat, tapLoc.lon, liveLat, liveLon)))
              : null;
          const name = `${OUTLAW_TIER_LABEL[outlawTierForId(wildId)]} Lv.${OUTLAW_AUTO_LEVEL[outlawTierForId(wildId)]}`;
          showMarkerPanel({
            title: name,
            lines: [
              ...outlawTierLines(wildId, freshMark.outlawWinRate),
              ...(tapDist !== null ? [`거리: ${tapDist}m`] : []),
            ],
            wildId,
            lat: liveLat,
            lon: liveLon,
          });
        });
      }
      registerTerritorySoldierAnimation(marker.getElement() ?? null);
      applyUnitFacing(marker);
      applyUnitWalk(marker);
      unitMarkerMapRef.current.set(mark.id, marker);
    }
    const removedOutlaws: string[] = [];
    for (const [id, marker] of [...unitMarkerMapRef.current]) {
      if (!seen.has(id)) {
        if (id.startsWith("neutral-")) {
          removedOutlaws.push(id);
        }
        unitLayerRef.current.removeLayer(marker);
        unitMarkerMapRef.current.delete(id);
        unitFacingRef.current.delete(id);
      }
    }
    wakeUnitMotion.current?.();
    if (removedOutlaws.length > 0 && isMapPerfEnabled()) {
      console.log(
        `[perf] outlaw removed=${removedOutlaws.length} marks=${unitMarks.length} zoom=${zoomLevel} ids=${removedOutlaws.slice(0, 5).join(",")}`,
      );
    }
  }, [territoryEnabled, isMapReady, unitMarks, playerSides, zoomLevel, handleUnitMarkerClick, showMarkerPanel, applyHostileInstant, getPlayerLocation, getTrackTargetPosition]);

  // 영토전: 타인 부대 이동을 서버 주문서 기준으로 직접 애니메이션한다.
  // 서버 권위: 주문서에 확정 경로(path)가 들어있어 보는 쪽 재계산이 필요 없다.
  // (리로드 후 전체경로 A*가 여기서 돌아 프리징의 원인이었음)
  useEffect(() => {
    if (!territoryEnabled || !isMapReady) {
      return;
    }
    const anims = unitMoveAnimationsRef.current;
    const seen = new Set<string>();
    for (const mark of unitMarks) {
      if (!mark.moveTarget) {
        continue;
      }
      const target = mark.moveTarget;
      const coords = [target.fromLat, target.fromLon, target.lat, target.lon, target.startedAt, target.endsAt];
      if (!coords.every(Number.isFinite)) {
        continue;
      }
      seen.add(mark.id);
      const key = `${target.startedAt}:${target.endsAt}:${target.lat},${target.lon}`;
      const prev = anims.get(mark.id);
      if (prev && prev.key === key) {
        continue;
      }
      const storedPath = (() => {
        const raw: Array<{ lat: number; lon: number }> | null =
          Array.isArray(target.path) && target.path.length > 0
            ? target.path.filter(
                (p): p is { lat: number; lon: number } =>
                  !!p && Number.isFinite(p.lat) && Number.isFinite(p.lon),
              )
            : null;
        if (!mark.id.startsWith("neutral-")) {
          return raw && raw.length > 0 ? raw : target.via?.length ? target.via : [{ lat: target.lat, lon: target.lon }];
        }
        // 무법자: 그려지는 경로 위를 이동한다. 저장 경로 중 현재 다리 구간만
        // 잘라내어 애니메이션한다.
        if (!raw || raw.length === 0) {
          return [{ lat: target.lat, lon: target.lon }];
        }
        // 무효 점이 걸러졌으면 인덱스가 어긋나므로 서버 진행 인덱스를 쓰지 않는다.
        const idx = Array.isArray(target.path) && raw.length === target.path.length ? target.pathIdx ?? null : null;
        return neutralLegSubpath(target.fromLat, target.fromLon, target.lat, target.lon, raw, idx);
      })();
      anims.set(mark.id, {
        key,
        target: { ...target, via: target.via ?? null, path: storedPath },
        done: false,
        lastLon: target.fromLon,
        at: { lat: target.fromLat, lon: target.fromLon },
        img: null,
      });
    }
    for (const id of [...anims.keys()]) {
      if (!seen.has(id)) {
        anims.delete(id);
      }
    }
    wakeUnitMotion.current?.();
  }, [territoryEnabled, isMapReady, unitMarks]);

  useEffect(() => {
    if (!territoryEnabled || !isMapReady) {
      return;
    }
    const map = mapInstanceRef.current;
    if (!map) return;
    let running = true;
    let raf = 0;
    let panning = false;
    let lastTick = -Infinity;
    const onDrag = (): void => { panning = true; };
    const onMoveEnd = (): void => { panning = false; };
    map.on("dragstart", onDrag);
    map.on("moveend", onMoveEnd);
    const start = (): void => {
      if (running && !raf) raf = window.requestAnimationFrame(tick);
    };
    const tick = (time: number): void => {
      raf = 0;
      if (!running || !isLeafletMapLoaded(map)) return;
      if (panning && time - lastTick < 1000 / 30 - 1) {
        start();
        return;
      }
      lastTick = time;
      let hasWork = false;
      const viewport = map.getBounds().pad(0.15);
      const now = Date.now();
      const neutralNow = serverNow();
      for (const [id, anim] of unitMoveAnimationsRef.current) {
        if (anim.done) continue;
        const marker = unitMarkerMapRef.current.get(id);
        if (!marker) continue;
        const pos = positionAtMoveTarget(anim.target, id.startsWith("neutral-") ? neutralNow : now);
        hasWork ||= !pos.arrived;
        // Share the geographic viewport across the batch. Move stale markers out of view too.
        if (!pos.arrived && !viewport.contains([pos.lat, pos.lon]) && !viewport.contains(marker.getLatLng())) continue;
        const point = map.project([pos.lat, pos.lon]);
        const prev = anim.painted;
        if (pos.arrived || !prev || prev.marker !== marker || time - prev.time >= 200 ||
          Math.abs(point.x - prev.point.x) >= 0.25 || Math.abs(point.y - prev.point.y) >= 0.25) {
          moveLeafletSprite(map, marker, pos.lat, pos.lon, point);
          anim.painted = { marker, point, time };
        }
        // 군선은 나아가는 쪽으로 뱃머리를 돌린다
        if (Math.abs(pos.lat - anim.at.lat) + Math.abs(pos.lon - anim.at.lon) > 1e-6) {
          turnShip(marker.getElement(), courseOf(anim.at, pos) + (map.getBearing?.() ?? 0));
          anim.at = { lat: pos.lat, lon: pos.lon };
        }
        // 마커 엘리먼트는 재생성 전까지 동일하므로 스프라이트를 캐시해 매 프레임 querySelector를 피한다.
        let img = anim.img;
        if (!img || !img.isConnected) {
          img = marker.getElement()?.querySelector<HTMLElement>(TERRITORY_SPRITE_SELECTOR) ?? null;
          anim.img = img;
        }
        if (img) {
          if (img.dataset.walk !== "1") {
            img.dataset.walk = "1";
          }
          if (Math.abs(pos.lon - anim.lastLon) > 1e-9) {
            // 무법자는 기본 방향이 오른쪽이라 플레이어와 동일하게 뒤집는다.
            const toLeft = pos.lon < anim.lastLon;
            const isOutlaw = img.classList.contains("territory-outlaw");
            const nextTransform = toLeft
              ? isOutlaw
                ? "scaleX(-1)"
                : "scaleX(1)"
              : isOutlaw
                ? "scaleX(1)"
                : "scaleX(-1)";
            if (img.style.transform !== nextTransform) {
              img.style.transform = nextTransform;
            }
            anim.lastLon = pos.lon;
          }
        }
        if (pos.arrived) {
          anim.done = true;
          if (img && img.dataset.walk !== "0") {
            img.dataset.walk = "0";
          }
        }
      }
      if (hasWork) start();
    };
    wakeUnitMotion.current = start;
    map.on("load", start);
    start();
    return () => {
      running = false;
      map.off("load", start);
      map.off("dragstart", onDrag);
      map.off("moveend", onMoveEnd);
      window.cancelAnimationFrame(raf);
      wakeUnitMotion.current = null;
    };
  }, [territoryEnabled, isMapReady]);

  // 줌·이동이 끝나면 경로 화살표 개수를 다시 판정한다 (리렌더 없이 레이어만 갱신).
  // (스프라이트 프레임은 CSS 애니메이션이라 드래그·줌 중 일시정지가 필요 없다.)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!territoryEnabled || !isMapReady || !map) {
      return;
    }
    const redraw = (): void => {
      try {
        redrawPathsRef.current();
      } catch {}
    };
    map.on("moveend", redraw);
    map.on("zoomend", redraw);
    return () => {
      map.off("moveend", redraw);
      map.off("zoomend", redraw);
    };
  }, [territoryEnabled, isMapReady]);

  // 영토전: 부대 이동 경로 녹색 점선
  useEffect(() => {
    if (!territoryEnabled || !isMapReady) {
      return;
    }
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!map || !L) {
      return;
    }
    if (!unitMovePathLayerRef.current) {
      unitMovePathLayerRef.current = L.layerGroup().addTo(map);
    }
    drawDirectedPath(unitMovePathLayerRef.current, L, map, unitMovePath ?? [], "#22c55e");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [territoryEnabled, isMapReady, unitMovePath]);

  // 무법자 이동경로 빨간 점선 (줌 15 미만에서는 무법자 마커와 동일하게 숨긴다).
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!map || !L) {
      return;
    }
    if (!wildRouteLayerRef.current) {
      wildRouteLayerRef.current = L.layerGroup().addTo(map);
    }
    if (zoomLevel < 15) {
      wildRouteLayerRef.current.clearLayers();
      return;
    }
    drawDirectedPath(wildRouteLayerRef.current, L, map, wildRoutePath ?? [], "#ef4444");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [territoryEnabled, isMapReady, wildRoutePath, zoomLevel]);

// ?nowalk=1 이동가능영역 오버레이 kill 스위치 (성능 A/B용 — URL 바뀌어도 유지).
const isWalkableDisabled = (): boolean => {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    // ?walk=1 강제 표시 (킬 스위치 해제).
    if (window.location.search.includes("walk=1")) {
      window.sessionStorage.removeItem("map-nowalk");
      return false;
    }
    if (window.location.search.includes("nowalk=1")) {
      window.sessionStorage.setItem("map-nowalk", "1");
      return true;
    }
    return window.sessionStorage.getItem("map-nowalk") === "1";
  } catch {
    return false;
  }
};

// ?vdebug=1 플래그는 URL이 바뀌어도(sessionStorage) 유지된다.
const isViewportDebugEnabled = (): boolean => {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    if (window.location.search.includes("vdebug=1")) {
      window.sessionStorage.setItem("map-vdebug-enabled", "1");
      return true;
    }
    return window.sessionStorage.getItem("map-vdebug-enabled") === "1";
  } catch {
    return false;
  }
};
// ?perf=1 플래그는 URL이 바뀌어도(sessionStorage) 유지된다 — 점수 애니메이션 등이 router.replace("/map")으로 쿼리를 지우기 때문.
const isMapPerfEnabled = (): boolean => {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    if (window.location.search.includes("perf=1")) {
      window.sessionStorage.setItem("map-perf-enabled", "1");
      return true;
    }
    return window.sessionStorage.getItem("map-perf-enabled") === "1";
  } catch {
    return false;
  }
};

  // ?perf=1 일시 롱태스크 귀속 기록 (리로드 직후 프리징 원인 특정용 — 평소엔 미동작).
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    if (!isMapPerfEnabled()) {
      return;
    }
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const detail = entry as PerformanceEntry & {
            attribution?: Array<{ name?: string; containerType?: string; containerName?: string }>;
          };
          const attr = (detail.attribution ?? [])
            .map((a) => `${a.containerType ?? ""}:${a.containerName ?? a.name ?? ""}`)
            .join(",");
          console.log(`[perf] longtask ${Math.round(entry.duration)}ms ${entry.name} ${attr}`);
        }
      });
      observer.observe({ entryTypes: ["longtask"] });
      return () => observer.disconnect();
    } catch {
      return;
    }
  }, []);

  // ?perf=1 드래그 잰크 계측 (movestart→moveend 프레임 간격 기록 — 평소엔 미동작).
  useEffect(() => {
    if (!isMapReady || typeof window === "undefined") {
      return;
    }
    if (!isMapPerfEnabled()) {
      return;
    }
    const map = mapInstanceRef.current;
    if (!map) {
      return;
    }
    let dragging = false;
    let rafId = 0;
    let frames = 0;
    let jankFrames = 0;
    let worstGap = 0;
    let lastT = 0;
    let startT = 0;
    const loop = (t: number): void => {
      if (!dragging) {
        return;
      }
      frames += 1;
      if (lastT > 0) {
        const gap = t - lastT;
        if (gap > worstGap) {
          worstGap = gap;
        }
        if (gap > 50) {
          jankFrames += 1;
        }
      }
      lastT = t;
      rafId = window.requestAnimationFrame(loop);
    };
    const onStart = (): void => {
      dragging = true;
      frames = 0;
      jankFrames = 0;
      worstGap = 0;
      lastT = 0;
      startT = performance.now();
      rafId = window.requestAnimationFrame(loop);
    };
    const onEnd = (): void => {
      if (!dragging) {
        return;
      }
      dragging = false;
      window.cancelAnimationFrame(rafId);
      const duration = performance.now() - startT;
      console.log(
        `[perf] drag ${Math.round(duration)}ms frames=${frames} jank(>50ms)=${jankFrames} worst=${Math.round(worstGap)}ms fps=${(frames / (duration / 1000)).toFixed(1)}`,
      );
    };
    map.on("movestart", onStart);
    map.on("moveend", onEnd);
    return () => {
      dragging = false;
      window.cancelAnimationFrame(rafId);
      map.off("movestart", onStart);
      map.off("moveend", onEnd);
    };
  }, [isMapReady]);

  // 영토전: 목적지 지정 중 출발점(영주·부대) → 지도 중앙 빨간 점선. 지도를 움직일 때마다 끝점을 갱신한다.
  const aimOriginLat = moveAimOrigin?.lat ?? null;
  const aimOriginLon = moveAimOrigin?.lon ?? null;
  useEffect(() => {
    if (!territoryEnabled || !isMapReady || aimOriginLat === null || aimOriginLon === null) {
      return;
    }
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!map || !L) {
      return;
    }
    const origin: [number, number] = [aimOriginLat, aimOriginLon];
    const style = { interactive: false, lineCap: "round" as const };
    // 밝은 지도·위성 모두에서 보이도록 어두운 테두리 위에 빨간 점선을 겹친다.
    const halo = L.polyline([origin, origin], { ...style, color: "#1a0505", weight: 6, opacity: 0.45, dashArray: "10 9" }).addTo(map);
    const line = L.polyline([origin, origin], { ...style, color: "#ef1c1c", weight: 3.5, opacity: 0.95, dashArray: "10 9" }).addTo(map);
    // 조준점이 무법자·남의 부대·영주 위에 있으면 그 대상에 고정(추적)된다: 노란 원과 함께 선 끝을 대상에 붙인다.
    const lockRing = L.circleMarker(origin, {
      interactive: false,
      radius: 24,
      color: "#facc15",
      weight: 3,
      opacity: 0,
      fillColor: "#facc15",
      fillOpacity: 0,
      dashArray: "6 5",
    }).addTo(map);
    const update = (): void => {
      if (!isLeafletMapLoaded(map)) {
        return;
      }
      const c = map.getCenter();
      const lock = findTrackTargetAtCenter();
      const end: [number, number] = lock ? [lock.lat, lock.lon] : [c.lat, c.lng];
      const pts: [number, number][] = [origin, end];
      halo.setLatLngs(pts);
      line.setLatLngs(pts);
      if (lock) {
        lockRing.setLatLng(end);
        lockRing.setStyle({ opacity: 1, fillOpacity: 0.18 });
      } else {
        lockRing.setStyle({ opacity: 0, fillOpacity: 0 });
      }
    };
    update();
    map.on("move", update);
    map.on("zoom", update);
    // 지도를 가만히 둬도 대상은 움직이므로 주기적으로 다시 맞춘다.
    const timerId = window.setInterval(update, 400);
    return () => {
      window.clearInterval(timerId);
      map.off("move", update);
      map.off("zoom", update);
      halo.remove();
      line.remove();
      lockRing.remove();
    };
  }, [territoryEnabled, isMapReady, aimOriginLat, aimOriginLon, findTrackTargetAtCenter]);

  // ── 영주성 내정: 자원지 마커 + 일꾼 부대 ──
  const [marches, setMarches] = useState<Array<LordReinforcement & { id: number }>>([]);
  const marchSequence = useRef(0);
  const getMarchTarget = useCallback(() => playerMoveTarget
    ? positionAtMoveTarget(playerMoveTarget, Date.now())
    : getPlayerLocation(), [playerMoveTarget, getPlayerLocation]);
  const projectMarch = useCallback(({ lat, lon }: LordReinforcement["origin"]) => {
    return mapInstanceRef.current?.latLngToContainerPoint([lat, lon]) ?? null;
  }, []);
  const startReinforcement = (receipt: LordReinforcement): void => {
    const march = { ...receipt, id: ++marchSequence.current };
    setMarches(active => [...active, march]);
    const lord = getMarchTarget();
    const home = march.origin;
    if (!lord || (isTerritoryVisible(home.lat, home.lon) && isTerritoryVisible(lord.lat, lord.lon))) return;
    if (cityDistanceM(home, lord) < 20) {
      panTerritoryTo(lord.lat, lord.lon);
      return;
    }
    const map = mapInstanceRef.current;
    map?.fitBounds([[home.lat, home.lon], [lord.lat, lord.lon]], { padding: [55, 65], maxZoom: map.getZoom() });
  };
  const finishReinforcement = useCallback((id: number): void => {
    setMarches(active => active.filter(march => march.id !== id));
  }, []);

  const [cityForMap, setCityForMap] = useState<CityViewData | null>(null);
  const cityForMapRef = useRef<CityViewData | null>(null);
  useEffect(() => {
    const apply = (v: CityViewData | null): void => {
      cityForMapRef.current = v;
      setCityForMap(v);
      const key = v?.home?.castleKey;
      if (key && v?.state.buildings.keep) {
        const tier = castleTier(v.state.buildings.keep);
        setCastleKindMap(current => {
          const entry = current.get(key);
          return entry && entry.tier !== tier ? new Map(current).set(key, { ...entry, tier }) : current;
        });
      }
    };
    const first = window.setTimeout(() => apply(lastCityView()), 0);
    const on = (e: Event): void => apply((e as CustomEvent<CityViewData>).detail);
    window.addEventListener(CITY_EVENT, on);
    return () => {
      window.clearTimeout(first);
      window.removeEventListener(CITY_EVENT, on);
    };
  }, []);
  const showResourceNodes = territoryEnabled && zoomLevel >= 15;
  const heldTowns = useMemo(() => new Set(territoryCastles.filter((c) => townOf(c.castleKey) && c.owner).map((c) => c.castleKey)), [territoryCastles]);
  // 눌린 자리에 그려진 성·항구·역참. 이름표를 눌러도, 앞을 지나는 짐승과 겹쳐도 성이 열리게 한다.
  useEffect(() => {
    castleAtRef.current = (point, rival) => {
      const map = mapInstanceRef.current;
      if (!territoryEnabled || !map || !isLeafletMapLoaded(map) || map.getZoom() < 12) return null;
      const awayFrom = (lat: number, lon: number): { x: number; y: number; d: number } => {
        const at = map.latLngToContainerPoint([lat, lon]);
        return { x: point.x - at.x, y: point.y - at.y, d: Math.hypot(point.x - at.x, point.y - at.y) };
      };
      let best: string | null = null;
      let limit = rival ? awayFrom(rival.lat, rival.lng).d : Infinity;
      for (const { key, lat, lon } of [...territoryCastles.map((c) => ({ key: c.castleKey, lat: c.lat, lon: c.lon })), ...TOWNS]) {
        if (lat === null || lon === null) continue;
        const { x, y, d } = awayFrom(lat, lon);
        // 그림은 80px, 이름표는 그 아래에 있다
        if (Math.abs(x) <= 40 && y >= -40 && y <= (rival ? 40 : 66) && d < limit) {
          best = key;
          limit = d;
        }
      }
      return best;
    };
  }, [territoryEnabled, territoryCastles]);
  const harborSize = !territoryEnabled || zoomLevel < 8 ? 0 : zoomLevel < 10 ? 26 : zoomLevel < 12 ? 34 : 80;
  // 항구와 역참: 전국 고정 위치의 중립성. 누르면 성 창이 열리고, 주인이 있으면 편 표시가 붙는다.
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!harborSize || !isMapReady || !map || !L) return;
    const markers = new Map<TownSite, L.Marker>();
    const update = (): void => {
      const bounds = map.getBounds().pad(0.2);
      for (const site of TOWNS) {
        const { key, kind, name, lat, lon } = site;
        const marker = markers.get(site);
        if (!bounds.contains([lat, lon])) {
          marker?.remove();
          markers.delete(site);
        } else if (!marker) {
          const shell = document.createElement("div");
          shell.className = "map-harbor map-rotation-upright";
          appendBuildingMarkerImage(shell, `/markers/${kind}.webp`, harborSize);
          if (harborSize === 80) {
            const caption = document.createElement("span");
            caption.className = "map-poi-caption";
            caption.textContent = name;
            shell.append(caption);
          }
          const icon = L.divIcon({ className: "", html: shell, iconSize: [harborSize, harborSize] });
          // 성·부대·자원지보다 아래
          const added = L.marker([lat, lon], { icon, title: name, zIndexOffset: -10_000 }).on("click", () => openCastle(key)).addTo(map);
          const castle = heldTowns.has(key) ? castleKindMap.get(key) : undefined;
          if (castle) {
            addCastleFire(shell, castle.burn);
            markCastleSide(shell, castle.side, name);
          }
          markers.set(site, added);
        }
      }
    };
    update();
    map.on("moveend", update);
    return () => {
      map.off("moveend", update);
      markers.forEach((marker) => marker.remove());
    };
  }, [harborSize, isMapReady, heldTowns, castleKindMap, openCastle]);
  const showFerries = harborSize > 0;
  const railsNear = zoomLevel >= 13;
  // 국내 여객선 뱃길(점선)과 역마차가 다니는 흙길. 보기만 한다
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!showFerries || !isMapReady || !map || !L) return;
    const drawn: L.Polyline[] = [];
    let closed = false;
    loadFerryLines().then((lines) => {
      if (closed) return;
      drawn.push(L.polyline(lines, { color: "#ffffff", weight: 2, opacity: 0.75, dashArray: "5 7", interactive: false }).addTo(map));
    }).catch((error: unknown) => console.error("[ferries] 여객선 노선을 불러오지 못했습니다", error));
    loadRails().then(({ lines }) => {
      if (closed) return;
      // 아래부터 길섶, 흙길, 바큇자국, 바퀴 사이의 흙. 멀리서는 가는 두 겹만 그린다
      const strokes: L.PolylineOptions[] = railsNear
        ? [{ color: "#8a6a3f", weight: 13, opacity: 0.7 }, { color: "#cfb27e", weight: 11 }, { color: "#ab8a57", weight: 7 }, { color: "#cfb27e", weight: 3 }]
        : [{ color: "#8a6a3f", weight: 5, opacity: 0.8 }, { color: "#dcc08c", weight: 3 }];
      for (const stroke of strokes) drawn.push(L.polyline(lines, { ...stroke, interactive: false }).addTo(map));
    }).catch((error: unknown) => console.error("[rails] 역참로를 불러오지 못했습니다", error));
    return () => {
      closed = true;
      for (const line of drawn) line.remove();
    };
  }, [showFerries, railsNear, isMapReady]);
  const pierSize = !showFerries || zoomLevel < 10 ? 0 : zoomLevel < 12 ? 28 : 56;
  // 나루터: 항구 표시가 없어도 부대가 여객선을 탈 수 있는 선착장. 누르면 다음 배편을 보여준다
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!pierSize || !isMapReady || !map || !L) return;
    const drawn: L.Marker[] = [];
    let closed = false;
    loadFerryPiers().then((piers) => {
      if (closed) return;
      for (const pier of piers) {
        const shell = document.createElement("div");
        shell.className = "map-harbor map-rotation-upright";
        appendBuildingMarkerImage(shell, "/markers/pier.webp", pierSize);
        if (pierSize === 56) {
          const caption = document.createElement("span");
          caption.className = "map-poi-caption";
          caption.textContent = pier.name;
          shell.append(caption);
        }
        const icon = L.divIcon({ className: "", html: shell, iconSize: [pierSize, pierSize] });
        // 항구와 같은 높이
        drawn.push(L.marker([pier.lat, pier.lon], { icon, title: pier.name, zIndexOffset: -10_000 }).on("click", () => {
          const now = serverNow();
          const ferries = nextFerries(pier, now);
          showMarkerPanel({
            title: pier.name,
            image: "/markers/pier.webp",
            lines: [
              "부대의 도착지를 배가 닿는 곳으로 정하면 여기서 여객선을 탑니다.",
              ...ferries.slice(0, 6).map(({ to, departAt, minutes, fare }) => `${to}: ${whenLabel(departAt, now)} 출발 · ${minutes}분 · ${fare}금`),
              ...(ferries.length > 6 ? [`그 밖에 ${ferries.length - 6}곳에 갑니다.`] : []),
            ],
          });
        }).addTo(map));
      }
    }).catch((error: unknown) => console.error("[ferries] 나루터를 불러오지 못했습니다", error));
    return () => {
      closed = true;
      for (const marker of drawn) marker.remove();
    };
  }, [pierSize, isMapReady, showMarkerPanel]);
  const shipSize = !showFerries ? 0 : zoomLevel < 10 ? 40 : zoomLevel < 12 ? 56 : 96;
  // 여객선과 역마차: 시간표대로 뱃길과 역참로를 오간다. 가까이에서는 항구에 머무는 배도 항구마다 한 척 보여준다
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!shipSize || !isMapReady || !map || !L) return;
    // berth는 머무는 배가 선 자리의 이름. 달리는 중이면 없고, 보이지 않으면 at이 null이다
    type Ride = { sheet: "ferry" | "wagon"; name: string; at: (now: number, berthM: number) => { lat: number; lon: number; course: number; path: { from: string; to: string }; berth?: string } | null };
    const markers = new Map<Ride, { marker: L.Marker; image: HTMLElement; caption: HTMLElement; crew: HTMLElement }>();
    const rides: Ride[] = [];
    const unitMarkers = unitMarkerMapRef.current;
    const openWagon = (name: string): void => {
      const riders = unitMarksRef.current.filter((mark) => ridingWagon(mark, serverNow()) === name).sort((a, b) => Number(b.mine) - Number(a.mine));
      if (!riders.length) return;
      showMarkerPanel({
        title: name,
        lines: [`탄 부대: ${riders.length}개`],
        riders: riders.map((mark) => ({ id: mark.id, name: mark.ownerName ? `${mark.ownerName}의 ${mark.name}` : mark.name, mine: mark.mine })),
      });
    };
    let closed = false;
    const update = (): void => {
      const bounds = map.getBounds().pad(0.1);
      const now = serverNow();
      const docked = new Set<string>();
      // 역마차마다 지금 타고 있는 부대 (내 부대부터)
      const riding = new Map<string, typeof unitMarksRef.current>();
      for (const mark of [...unitMarksRef.current].sort((a, b) => Number(b.mine) - Number(a.mine))) {
        const wagon = ridingWagon(mark, now);
        if (wagon) riding.set(wagon, [...(riding.get(wagon) ?? []), mark]);
      }
      const drawn = new Set<string>();
      // 머무는 배는 항구 그림을 덮지 않게 화면에서 60px 떨어진 뱃길 위에 댄다
      const berthM = (60 * 40_075_017 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (256 * 2 ** map.getZoom());
      for (const ride of rides) {
        const position = ride.at(now, berthM);
        let entry = markers.get(ride);
        if (!position || !bounds.contains([position.lat, position.lon]) || (position.berth && (shipSize < 96 || docked.has(position.berth)))) {
          entry?.marker.remove();
          markers.delete(ride);
          continue;
        }
        const { lat, lon, path, berth } = position;
        if (berth) docked.add(berth);
        if (!entry) {
          const shell = document.createElement("div");
          shell.className = "map-ferry map-rotation-upright";
          const image = document.createElement("div");
          image.style.cssText = `width:${shipSize}px;height:${shipSize}px;background:url(/markers/${ride.sheet}.webp) 0 0/1600% 100%;filter:drop-shadow(0 2px 3px rgba(0,0,0,0.55))`;
          const caption = document.createElement("span");
          caption.className = "map-poi-caption";
          const crew = document.createElement("button");
          crew.type = "button";
          crew.className = "unit-pin wagon-riders";
          crew.hidden = true;
          crew.innerHTML = `${territorySoldierAnimationMarkup()}<span class="unit-pin-label"></span>`;
          L.DomEvent.disableClickPropagation(crew);
          crew.addEventListener("click", () => openWagon(ride.name));
          shell.append(image, caption, crew);
          const icon = L.divIcon({ className: "", html: shell, iconSize: [shipSize, shipSize] });
          // 항구보다 위, 성·부대보다 아래
          entry = { image, caption, crew, marker: L.marker([lat, lon], { icon, interactive: false, keyboard: false, zIndexOffset: -9_000 }).addTo(map) };
          markers.set(ride, entry);
        }
        entry.marker.setLatLng([lat, lon]);
        const frame = ((Math.round((position.course + (map.getBearing?.() ?? 0)) / 22.5) % 16) + 16) % 16;
        entry.image.style.backgroundPositionX = `${(frame * 100) / 15}%`;
        // 역마차는 많아서 가까이에서만 이름을 단다
        entry.caption.hidden = !!berth || shipSize < 96 || (ride.sheet === "wagon" && !railsNear);
        entry.caption.textContent = `${ride.name} · ${path.from} → ${path.to}`;
        const riders = riding.get(ride.name);
        entry.crew.hidden = !riders;
        // 부대가 탄 역마차는 누를 수 있게 성·부대만큼 위로 올린다
        entry.marker.setZIndexOffset(riders ? UNIT_MARKER_Z : -9_000);
        if (riders) {
          const [first] = riders;
          markUnitSide(entry.crew, first.mine ? "mine" : playerSidesRef.current[first.ownerId ?? ""] ?? "foe");
          entry.crew.querySelector(".unit-pin-label")!.textContent = riders.length > 1 ? `${first.name} 외 ${riders.length - 1}` : first.name;
          entry.crew.ariaLabel = `${ride.name}에 탄 부대 ${riders.length}개 보기`;
          for (const { id } of riders) drawn.add(id);
        }
      }
      // 역마차 위에 함께 보이는 부대는 따로 그리지 않는다
      for (const [id, marker] of unitMarkers) marker.getElement()?.classList.toggle("unit-riding", drawn.has(id));
    };
    const add = (loaded: Ride[]): void => {
      if (closed) return;
      rides.push(...loaded);
      update();
    };
    loadRails().then(({ trains }) => add(trains.map((train) => ({
      sheet: "wagon", name: train.name,
      at: (now) => {
        const position = trainPosition(train, now);
        return position && { ...position, path: train.path };
      },
    })))).catch((error: unknown) => console.error("[rails] 역마차 시간표를 불러오지 못했습니다", error));
    loadFerryShips().then((loaded) => add(loaded.map((ship) => ({
      sheet: "ferry", name: ship.name,
      at: (now, berthM) => {
        const { sailing, path, ...pose } = ferryPosition(ship, now, berthM);
        return { ...pose, path, ...(sailing ? {} : { berth: String(path.points[path.points.length - 1]) }) };
      },
    })))).catch((error: unknown) => console.error("[ferries] 여객선 시간표를 불러오지 못했습니다", error));
    const timer = window.setInterval(update, 1000);
    map.on("moveend", update);
    return () => {
      closed = true;
      window.clearInterval(timer);
      map.off("moveend", update);
      markers.forEach(({ marker }) => marker.remove());
      for (const marker of unitMarkers.values()) marker.getElement()?.classList.remove("unit-riding");
    };
  }, [shipSize, railsNear, isMapReady, showMarkerPanel]);
  // Production ticks change the city snapshot without changing any resource marker.
  const resourceStockKey = JSON.stringify([
    cityForMap?.state.nodeUsed ?? {},
    cityForMap?.state.gathers.map(job => [job.id, job.doneAt, job.recalled]) ?? [],
  ]);
  useEffect(() => {
    if (!showResourceNodes) return;
    const map = isMapReady ? mapInstanceRef.current : null;
    const L = leafletRef.current;
    if (!map || !L) return;
    const markers = new Map<string, { signature: string; remove: () => void }>();
    let revision = 0;
    const clear = (): void => {
      for (const entry of markers.values()) entry.remove();
      markers.clear();
    };
    const resourcePanel = (node: ResourceNode, label: string, remain: number, busy: boolean): MarkerPanel => {
      const c = cityForMapRef.current;
      const lines: string[] = node.mine?.name ? [`은행: ${node.mine.name}`] : [];
      if (c?.home) {
        const dist = cityDistanceM(c.home, node);
        const load = Math.min(gatherLoad(c.state.buildings.camp), node.mine?.available ?? remain);
        const travelMin = dist / workerSpeedMps(c.state) / 60;
        const gatherMin = load / gatherRatePerSec(c.state) / 60;
        lines.push(`거리: ${(dist / 1000).toFixed(1)}km${dist > 4000 ? " (너무 멀어요)" : ""}`);
        lines.push(`한 번에: ${Math.floor(load).toLocaleString("ko-KR")} · 약 ${Math.ceil(travelMin * 2 * 1.3) + Math.ceil(gatherMin)}분`);
      } else {
        lines.push("내 성을 세우면 일꾼을 보낼 수 있어요");
      }
      if (node.mine) {
        if (node.mine.respawnAt) lines.push(`다시 생기기까지: ${Math.max(1, Math.ceil((node.mine.respawnAt - serverNow()) / 1000))}초`);
        else if (!node.mine.available) lines.push("상태: 캐는 중");
      } else lines.push(`남은 시간: ${Math.max(1, Math.ceil((node.expiresAt - serverNow()) / 60_000))}분`);
      return {
        title: node.mine ? "은행 금광" : `${label} 자원지`,
        bankMineId: node.mine ? node.id : undefined,
        resource: { kind: node.kind, left: Math.floor(remain), total: node.amount },
        lines,
        resourceNodeId: (node.mine?.available ?? remain) > 0 && !busy ? node.id : undefined,
        lat: node.lat,
        lon: node.lon,
      };
    };
    let deadlineTimer: number | undefined;
    const render = async (): Promise<void> => {
      if (!mapPollingActive()) return;
      const version = ++revision;
      if (!isLeafletMapLoaded(map)) { clear(); return; }
      const bounds = map.getBounds();
      let nodes: ResourceNode[];
      try {
        const area = { south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast() };
        const params = new URLSearchParams(Object.entries(area).map(([key, value]) => [key, String(value)]));
        const [roadsides, mines] = await Promise.all([
          nodesInBounds(area.south, area.west, area.north, area.east, serverNow(), 300),
          fetch(`/api/city/mines?${params}`, { cache: "no-store" })
            .then(async response => response.ok ? (await response.json()).mines as ResourceNode[] : [])
            .catch((): ResourceNode[] => []),
        ]);
        nodes = roadsides.concat(Array.isArray(mines) ? mines : []);
      } catch {
        return;
      }
      if (version !== revision) return;
      const visibleIds = new Set(nodes.map(node => node.id));
      for (const [id, entry] of markers) {
        if (!visibleIds.has(id)) {
          entry.remove();
          markers.delete(id);
        }
      }
      const city = cityForMapRef.current;
      const used = city?.state.nodeUsed ?? {};
      const working = new Set((city?.state.gathers ?? []).filter(g => !g.nodeId.startsWith("bank:") || (!g.recalled && g.doneAt > serverNow())).map(g => g.nodeId));
      let nextRespawn = Infinity;
      const bankPanels = new Map<string, MarkerPanel>();
      for (const node of nodes) {
        const remain = node.mine?.remaining ?? Math.max(0, node.amount - (used[node.id] ?? 0));
        const busy = working.has(node.id);
        const label = node.mine ? "금광" : `${RESOURCE_LABEL[node.kind]} Lv.${node.level}`;
        if (node.mine?.respawnAt) nextRespawn = Math.min(nextRespawn, node.mine.respawnAt);
        if (node.mine) bankPanels.set(node.id, resourcePanel(node, label, remain, busy));
        const captionText = node.mine?.respawnAt ? `금광 · 재생성 ${Math.max(1, Math.ceil((node.mine.respawnAt - serverNow()) / 60000))}분` : label;
        const signature = JSON.stringify([node, remain, busy, captionText]);
        const previous = markers.get(node.id);
        if (previous?.signature === signature) continue;
        previous?.remove();
        const shell = document.createElement("div");
        shell.className = "resource-site map-rotation-upright";
        const button = document.createElement("button");
        button.type = "button";
        button.className = `res-node res-node--${node.kind}${remain <= 0 ? " res-node--empty" : ""}${busy ? " res-node--busy" : ""}`;
        button.setAttribute("aria-label", label + " 자원지");
        const image = document.createElement("img");
        image.src = `/markers/resource-${node.kind}.webp`;
        image.alt = "";
        image.width = image.height = 60;
        image.draggable = false;
        const caption = document.createElement("span");
        caption.className = "res-node__label";
        caption.textContent = captionText;
        button.append(image, caption);
        button.onclick = (event): void => {
          event.stopPropagation();
          if (event.detail && justDragged(map)) return;
          showMarkerPanel(resourcePanel(node, label, remain, busy));
        };
        shell.append(button);
        const icon = L.divIcon({ className: "map-resource-node", html: shell, iconSize: [76, 56], iconAnchor: [38, 56] });
        const marker = L.marker([node.lat, node.lon], { icon, keyboard: false }).addTo(map);
        markers.set(node.id, { signature, remove: () => marker.remove() });
      }
      setDialog(current => {
        const id = current?.kind === "marker" && current.panel.bankMineId;
        const panel = id ? bankPanels.get(id) : null;
        return panel ? { kind: "marker", panel } : current;
      });
      window.clearTimeout(deadlineTimer);
      if (Number.isFinite(nextRespawn)) deadlineTimer = window.setTimeout(() => void render(), Math.max(250, nextRespawn - serverNow() + 100));
    };
    const update = (): void => { void render(); };
    const stopPolling = pollActiveMap(render, 15_000);
    map.on("moveend", update);
    return () => {
      revision++;
      window.clearTimeout(deadlineTimer);
      map.off("moveend", update);
      stopPolling();
      clear();
    };
  }, [showResourceNodes, isMapReady, resourceStockKey, showMarkerPanel]);
  // 바다에 나간 내 어선·무역선
  const [fleets, setFleets] = useState<HarborFleet[]>([]);
  // 고른 배의 남은 뱃길: 갈 때는 목적지로, 닿은 뒤에는 돌아올 항구로 향한다
  const selectedVoyage = markerPanel?.voyageId ? fleets.flatMap((fleet) => fleet.voyages).find((v) => v.id === markerPanel.voyageId) : undefined;
  selectedVoyageRef.current = selectedVoyage;
  const voyageRouteId = selectedVoyage?.id, voyageTurnAt = selectedVoyage?.arriveAt ?? 0, voyageReturnAt = selectedVoyage?.returnAt ?? 0;
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!voyageRouteId || !isMapReady || !map || !L) return;
    const layer = L.layerGroup().addTo(map);
    voyageRouteLayerRef.current = layer;
    redrawPathsRef.current();
    const timers = [voyageTurnAt, voyageReturnAt].map((at) => at - serverNow()).filter((wait) => wait > 0 && wait < 2 ** 31)
      .map((wait) => window.setTimeout(() => redrawPathsRef.current(), wait + 50));
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      voyageRouteLayerRef.current = null;
      layer.remove();
    };
  }, [voyageRouteId, voyageTurnAt, voyageReturnAt, isMapReady]);
  // 바다의 실제 구름·비·조류
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (territoryEnabled && isMapReady && map) return addSeaWeather(map);
  }, [territoryEnabled, isMapReady]);
  const voyageKey = JSON.stringify(fleets.flatMap((fleet) => fleet.voyages));
  const voyageSize = zoomLevel < 11 ? 0 : zoomLevel < 13 ? 44 : 72;
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!voyageSize || !isMapReady || !map || !L) return;
    const ships = (JSON.parse(voyageKey) as Voyage[]).filter((v) => v.returnAt > serverNow()).map((v) => {
      const icon = L.divIcon({ className: "", html: `<div class="map-rotation-upright">${shipSprite(v.ship, voyageSize)}${v.ship === "fishing" ? FISHING_SCENE : ""}</div>`, iconSize: [voyageSize, voyageSize] });
      const at = gatherPhase(v, serverNow());
      const marker = L.marker([at.lat, at.lon], { icon, title: SHIP_LABEL[v.ship], alt: SHIP_LABEL[v.ship], zIndexOffset: 100 }).addTo(map);
      marker.on("click", () => {
        const now = serverNow();
        const { phase, lat, lon } = gatherPhase(v, now);
        showMarkerPanel({
          voyageId: v.id, title: SHIP_LABEL[v.ship], image: `/ui/units/${v.ship}.webp`, lat, lon,
          lines: [
            `상태: ${VOYAGE_PHASE_LABEL[v.ship][phase]}`,
            ...(v.to && v.sold ? [`내준 자원: ${v.to} · ${RESOURCE_LABEL[v.sold.kind]} ${v.sold.amount.toLocaleString("ko-KR")}`] : []),
            `싣고 올 자원: ${RESOURCE_LABEL[v.kind]} ${v.amount.toLocaleString("ko-KR")}`,
            `돌아올 때까지: ${fmtRemain(v.returnAt - now)}`,
          ],
        });
      });
      return { v, marker };
    });
    const update = (): void => {
      const now = serverNow();
      for (const { v, marker } of ships) {
        if (v.returnAt <= now) {
          marker.remove();
          continue;
        }
        const at = gatherPhase(v, now), before = gatherPhase(v, now - 3000);
        marker.setLatLng([at.lat, at.lon]);
        const fishing = v.ship === "fishing" && at.phase === "gathering";
        marker.getElement()?.toggleAttribute("data-fishing", fishing);
        if (fishing) turnShip(marker.getElement(), FISHING_COURSE);
        else if (at.lat !== before.lat || at.lon !== before.lon) turnShip(marker.getElement(), courseOf(before, at) + (map.getBearing?.() ?? 0));
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => {
      window.clearInterval(timer);
      for (const { marker } of ships) marker.remove();
    };
  }, [voyageKey, voyageSize, isMapReady, showMarkerPanel]);

  // 항구에 대 놓은 내 배. 배를 대는 자리 둘레의 바다에 종류마다 하나씩 그린다.
  const dockKey = JSON.stringify(fleets.map(({ castleKey, docked }) => ({ castleKey, docked })));
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    const docks = (JSON.parse(dockKey) as Pick<HarborFleet, "castleKey" | "docked">[]).filter(({ docked }) => SHIP_KINDS.some((kind) => docked[kind] > 0));
    if (!voyageSize || !isMapReady || !map || !L || !docks.length) return;
    let alive = true;
    const markers: Marker[] = [];
    void import("@/lib/sea-route").then(async ({ isSeaPath }) => {
      for (const { castleKey, docked } of docks) {
        const site = HARBOR_BY_KEY.get(castleKey);
        if (!site?.berth) continue;
        const harbor = map.project([site.lat, site.lon], zoomLevel), berth = map.project([site.berth.lat, site.berth.lon], zoomLevel);
        const seaward = Math.atan2(berth.y - harbor.y, berth.x - harbor.x);
        // 항구 그림과, 부대를 태운 군선이 서는 정박 자리는 비워 둔다
        const taken = [harbor, berth];
        for (const kind of SHIP_KINDS) {
          if (docked[kind] < 1) continue;
          let spot: Point | null = null;
          for (let i = 0; i < 64 && !spot; i += 1) {
            // 바다 쪽부터 좌우로 번갈아 벌려 가며, 자리가 없으면 더 멀리 찾는다
            const angle = seaward + (i % 2 ? 1 : -1) * Math.ceil((i % 16) / 2) * (Math.PI / 8), far = voyageSize * (1.1 + Math.floor(i / 16) * 0.6);
            const at = berth.add([Math.cos(angle) * far, Math.sin(angle) * far]);
            if (taken.some((other) => other.distanceTo(at) < voyageSize)) continue;
            const half = voyageSize / 2;
            const hull = [[-half, 0], [half, 0], [0, half], [0, 0]].map(([x, y]) => map.unproject(at.add([x!, y!]), zoomLevel));
            if (await isSeaPath(hull.map(({ lat, lng }) => ({ lat, lon: lng })))) spot = at;
          }
          if (!alive) return;
          const at = spot ?? berth;
          taken.push(at);
          const name = `${SHIP_LABEL[kind]} ${docked[kind]}척`;
          const icon = L.divIcon({
            className: "map-unit-marker", iconSize: [voyageSize, voyageSize],
            html: `<div class="unit-pin map-rotation-upright">${shipSprite(kind, voyageSize)}<span class="unit-pin-label">${name}</span></div>`,
          });
          markers.push(L.marker(map.unproject(at, zoomLevel), { icon, title: name, alt: name, zIndexOffset: 90 })
            .on("click", () => openDialog({ kind: "dock", castleKey, ship: kind, count: docked[kind] })).addTo(map));
        }
      }
    }).catch((error: unknown) => console.error("[map] 정박한 배를 그리지 못했습니다", error));
    return () => {
      alive = false;
      for (const marker of markers) marker.remove();
    };
  }, [dockKey, voyageSize, zoomLevel, isMapReady, openDialog]);

  // 일꾼 부대: 영주성 ↔ 자원지 점선 + 움직이는 일꾼 표시
  const [visibleWorkers, setVisibleWorkers] = useState<VisibleWorker[]>([]);
  const selectedWorker = dialog?.kind === "worker" ? dialog.selection : null;
  useEffect(() => {
    if (!territoryEnabled) return;
    const map = isMapReady ? mapInstanceRef.current : null;
    const L = leafletRef.current;
    if (!map || !L) return;
    const gathers = [
      ...(cityForMap?.state.gathers ?? []).map((g) => ({ g, owner: null, side: "mine" as CastleSide, selection: { slot: g.slot ?? 0 } })),
      ...visibleWorkers.map((g) => ({ g, owner: g.ownerNickname || "상대", side: playerSides[g.ownerId] ?? "foe", selection: { foreignId: g.id } })),
    ].filter(({ g }) => g.returnAt > serverNow());
    if (gathers.length === 0) {
      return;
    }
    const color: Record<ResourceKind, string> = { gold: "#f1c40f", stone: "#cfd6dc", wood: "#8fbf6a", iron: "#9fb4cc", food: "#e8a15a" };
    const workers = new Set(gathers.map(({ g, owner, side, selection }) => {
      const shell = document.createElement("div");
      shell.className = owner === null ? "map-gather-worker" : "map-gather-worker map-gather-worker--other";
      shell.style.pointerEvents = "none";
      shell.style.setProperty("--worker-color", color[g.kind]);
      const root = document.createElement("button");
      root.type = "button";
      root.style.pointerEvents = "auto";
      root.className = "gather-worker";
      root.setAttribute("aria-label", "slot" in selection ? `일꾼 ${selection.slot + 1}부대 정보` : `${owner}의 일꾼 정보`);
      const selected = selectedWorker && ("slot" in selection
        ? "slot" in selectedWorker && selectedWorker.slot === selection.slot
        : "foreignId" in selectedWorker && selectedWorker.foreignId === selection.foreignId);
      root.setAttribute("aria-pressed", String(!!selected));
      root.onclick = event => {
        event.stopPropagation();
        // 지도를 끌다가 놓은 것은 누른 것이 아니다
        if (event.detail && justDragged(map)) return;
        openDialog({ kind: "worker", selection });
      };
      const sprite = document.createElement("span");
      sprite.className = "farmer-sprite";
      sprite.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "gather-worker__label";
      root.append(sprite, label);
      shell.append(root);
      markUnitSide(shell, side);
      const p = gatherPhase(g, serverNow());
      shell.classList.add("map-rotation-upright");
      const icon = L.divIcon({ className: "map-gather-worker", html: shell, iconSize: [80, 70], iconAnchor: [40, 50] });
      const marker = L.marker([p.lat, p.lon], { icon, interactive: false, keyboard: false, zIndexOffset: 100 }).addTo(map);
      const line = workerPath(g, true);
      const route = owner === null
        ? L.polyline(line, { color: color[g.kind], weight: 2.5, dashArray: "4 6", opacity: 0.85, interactive: false }).addTo(map)
        : null;
      return {
        g, owner, root, label,
        move: (lat: number, lon: number) => moveLeafletSprite(map, marker, lat, lon),
        remove: () => {
          marker.remove();
          route?.remove();
        },
      };
    }));
    // 위치는 1초마다 경로를 따라 옮기고, 걸음·곡괭이질·도끼질·지게 귀환은 스프라이트 시트 애니메이션으로 움직인다
    let moving = false;
    const lastPositions = new WeakMap<HTMLElement, { lat: number; lon: number }>();
    const tick = (): void => {
      const now = serverNow();
      moving = false;
      const groups = new Map<string, HTMLElement[]>();
      for (const worker of workers) {
        const { g, owner, root, label, move } = worker;
        if (now >= g.returnAt) {
          worker.remove();
          workers.delete(worker);
          continue;
        }
        const p = gatherPhase(g, now);
        moving ||= p.phase === "going" || p.phase === "returning";
        const previous = lastPositions.get(root);
        if (!previous || previous.lat !== p.lat || previous.lon !== p.lon) {
          move(p.lat, p.lon);
          lastPositions.set(root, p);
        }
        // 같은 자원지에 도착한 일꾼도 서로 가리지 않도록 실제 좌표는 유지하고 그림만 나란히 놓는다.
        const key = `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
        const group = groups.get(key);
        if (group) group.push(root);
        else groups.set(key, [root]);
        const cls = `gather-worker ${p.phase === "waiting" ? "farmer--idle " : ""}farmer--${farmerMode(g, p.phase)}${p.dir < 0 ? " gather-worker--west" : ""}`;
        if (root.className !== cls) root.className = cls;
        const action = p.phase === "going" ? "일꾼 이동" : p.phase === "waiting" ? "현장 대기" : p.phase === "building" ? "요새 짓는 중" : p.phase === "gathering" ? `${RESOURCE_LABEL[g.kind]} ${g.kind === "wood" ? "벌목" : "채굴"}` : "귀환 중";
        const text = owner === null ? action : `${owner} · ${action}`;
        if (label.textContent !== text) label.textContent = text;
      }
      for (const group of groups.values()) {
        group.forEach((root, i) => {
          root.style.translate = group.length > 1 ? `${(i - (group.length - 1) / 2) * 58}px` : "";
        });
      }
    };
    let frame = 0;
    let timer = 0;
    const animate = (): void => {
      tick();
      if (!workers.size) return;
      if (moving) frame = requestAnimationFrame(animate);
      else timer = window.setTimeout(animate, 500);
    };
    frame = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      workers.forEach((worker) => worker.remove());
    };
  }, [territoryEnabled, isMapReady, cityForMap, visibleWorkers, playerSides, selectedWorker, openDialog]);
  const sendWorkers = useCallback(async (panel: MarkerPanel, worker?: GatherWorker): Promise<void> => {
    const nodeId = panel.resourceNodeId;
    if (!nodeId) return;
    const r = await cityAction({ type: "gather", nodeId, worker });
    setPlacementNotice({ id: Date.now(), message: r.ok ? "일꾼 부대를 보냈습니다." : r.message });
    if (r.ok) {
      milestone("gather");
      setDialog((current) => current?.kind === "marker" && current.panel.resourceNodeId === nodeId ? null : current);
    } else if (r.code === "changed" || r.code === "parties") {
      void fetchCity();
    }
  }, []);

  // 축성 자리 고르기: 누른 곳 곁의 길가를 자리로 잡고 세울 수 있는지 바로 알려 준다. 다시 누르면 자리를 옮긴다.
  const home = cityForMap?.home ?? null;
  const placing = castlePlacement !== null;
  const placementImage = CASTLE_IMAGE_BY_KIND[castlePlacement?.home ? "lord" : "noble"];
  const siteRequestRef = useRef(0);
  const placeCastleAt = useEffectEvent(async (lat: number, lon: number): Promise<void> => {
    if (placementBusy) return;
    const founding = castlePlacement?.home === true;
    const request = ++siteRequestRef.current;
    setCastlePlacement((current) => current && { ...current, site: { lat, lon, dong: "" }, problem: "" });
    const road = await snapToNearestWalkableLocation(lat, lon, CASTLE_ROAD_SNAP_M).catch(() => null);
    if (request !== siteRequestRef.current) return;
    const at = road ?? { lat, lon };
    const dong = findAdminCodeAt(adminGeoJsonRef.current, at.lon, at.lat) ?? "";
    const problem = !road ? "길가에만 지을 수 있습니다."
      : !dong ? "동네를 확인할 수 없는 곳입니다."
        : castleSiteProblem(at, castlePoints, founding ? undefined : home ?? undefined)
          ?? (founding && dong !== playerDongCode ? "지금 있는 동네에만 세울 수 있습니다." : null)
          ?? (!founding && regions.some((r) => r.dong === dong && r.foreign) ? "다른 나라 땅에는 지을 수 없습니다." : null);
    setCastlePlacement((current) => current && { ...current, site: { lat: at.lat, lon: at.lon, dong }, problem });
  });
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!placing || !isMapReady || !map) return;
    const onClick = (e: import("leaflet").LeafletMouseEvent): void => void placeCastleAt(e.latlng.lat, e.latlng.lng);
    // 마커 위를 눌러도 지도가 받게 한다
    map.getContainer().classList.add("castle-placing");
    map.on("click", onClick);
    return () => {
      map.getContainer().classList.remove("castle-placing");
      map.off("click", onClick);
    };
  }, [placing, isMapReady]);
  const confirmCastlePlacement = async (): Promise<void> => {
    if (!castlePlacement?.site || castlePlacement.problem !== null || placementBusy) return;
    const { name, march, site } = castlePlacement;
    setPlacementBusy(true);
    if (march) {
      const moved = await march({ name, ...site });
      setPlacementBusy(false);
      if (moved === "ok") {
        setCastlePlacement(null);
        setPlacementNotice({ id: Date.now(), message: "영주가 성을 지으러 떠났습니다. 도착하면 성이 섭니다." });
      } else if (moved === "skip") {
        setPlacementNotice({ id: Date.now(), message: "영주가 지금은 움직일 수 없습니다. 성 안에 있으면 먼저 밖으로 나와 주세요." });
      }
      return;
    }
    const result = await cityAction({ type: "fortress", name, ...site });
    setPlacementBusy(false);
    if (!result.ok && (result.code === "site" || result.code === "dong")) {
      setCastlePlacement((current) => current && { ...current, problem: result.message });
      return;
    }
    if (!result.ok) {
      setPlacementNotice({ id: Date.now(), message: result.message });
      return;
    }
    setCastlePlacement(null);
    window.dispatchEvent(new Event("nation-territory-changed"));
    setPlacementNotice({ id: Date.now(), message: "일꾼이 요새를 지으러 떠났습니다." });
  };

  // 영토전: 공성 게이지가 쌓인 성 위에 게이지 막대 (성 마커가 보이는 확대 15 이상)
  const siegeGaugeLayerRef = useRef<LayerGroup | null>(null);
  useEffect(() => {
    if (!territoryEnabled || !isMapReady) {
      return;
    }
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!map || !L) {
      return;
    }
    if (!siegeGaugeLayerRef.current) {
      siegeGaugeLayerRef.current = L.layerGroup().addTo(map);
    }
    const layer = siegeGaugeLayerRef.current;
    if (!map.hasLayer(layer)) {
      layer.addTo(map);
    }
    layer.clearLayers();
    if (zoomLevel < 15 || siegeCastles.length === 0) {
      return;
    }
    const posByKey = new Map<string, { lat: number; lon: number }>();
    for (const p of renderablePoiPoints) {
      const key = (p.eventKey ?? "").trim();
      if (key) posByKey.set(key, { lat: p.lat, lon: p.lon });
    }
    for (const sg of siegeCastles) {
      const pos = posByKey.get(sg.castleKey);
      if (!pos) {
        continue;
      }
      const pct = Math.max(0, Math.min(100, Math.round(sg.gauge)));
      const mine = sg.mine > 0;
      const label = mine ? `우리 공성 ${Math.round(sg.mine)}%` : `공성 ${pct}%`;
      const fillPct = mine ? Math.max(0, Math.min(100, Math.round(sg.mine))) : pct;
      const icon = L.divIcon({
        className: "map-siege-gauge",
        html: `<div class="map-rotation-upright"><div class="siege-gauge${mine ? " siege-gauge--mine" : ""}${fillPct >= 75 ? " siege-gauge--hot" : ""}"><div class="siege-gauge__bar"><div class="siege-gauge__fill" style="width:${fillPct}%"></div></div><span class="siege-gauge__text">${label}</span></div></div>`,
        iconSize: [76, 22],
        iconAnchor: [38, 52],
      });
      L.marker([pos.lat, pos.lon], { icon, interactive: false, keyboard: false, zIndexOffset: 500 }).addTo(layer);
    }
  }, [territoryEnabled, isMapReady, zoomLevel, siegeCastles, renderablePoiPoints]);
  useEffect(
    () => () => {
      siegeGaugeLayerRef.current?.remove();
      siegeGaugeLayerRef.current = null;
    },
    [],
  );

  // 영토전: 부대 이동 목적지 역삼각형 마커 (지시 후 유지)
  useEffect(() => {
    if (!territoryEnabled || !isMapReady) {
      return;
    }
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!map || !L) {
      return;
    }
    if (!unitMoveDestinationLayerRef.current) {
      unitMoveDestinationLayerRef.current = L.layerGroup().addTo(map);
    }
    const layer = unitMoveDestinationLayerRef.current;
    layer.clearLayers();
    if (!unitMoveDestination) {
      return;
    }
    const icon = L.divIcon({
      className: "map-unit-destination-marker",
      html: `<div class="map-rotation-upright"><div class="unit-destination-triangle"></div></div>`,
      iconSize: [44, 34],
      iconAnchor: [22, 0],
    });
    L.marker([unitMoveDestination.lat, unitMoveDestination.lon], { icon, interactive: false }).addTo(layer);
  }, [territoryEnabled, isMapReady, unitMoveDestination]);

  const [poiViewport, setPoiViewport] = useState<import("leaflet").LatLngBounds | null>(null);
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !isMapReady) return;
    let margin: import("leaflet").LatLngBounds | undefined;
    let previousZoom = -1;
    const sync = (): void => {
      if (!isLeafletMapLoaded(map)) return;
      const bounds = map.getBounds();
      const zoom = map.getZoom();
      if (previousZoom === zoom && margin?.contains(bounds)) return;
      previousZoom = zoom;
      margin = bounds.pad(0.3);
      setPoiViewport(bounds.pad(0.7));
    };
    sync();
    map.on("move zoomend rotate resize", sync);
    return () => { map.off("move zoomend rotate resize", sync); };
  }, [isMapReady]);

  useEffect(() => {
    // console.log("[CurrentLocationMap] marker effect start", {
    //   isMapReady,
    //   pointsCount: points.length,
    //   hasLeaflet: Boolean(leafletRef.current),
    //   hasMapInstance: Boolean(mapInstanceRef.current),
    //   pointsSample: points.slice(0, 3).map(p => ({ id: p.id, lat: p.lat.toFixed(5), lon: p.lon.toFixed(5) })),
    // });

    if (!isMapReady) {
      // console.warn("[CurrentLocationMap] skip marker render: map not ready yet");
      return;
    }

    if (!leafletRef.current || !mapInstanceRef.current) {
      // console.warn("[CurrentLocationMap] skip marker render: leaflet/map instance missing", {
      //   hasLeaflet: Boolean(leafletRef.current),
      //   hasMapInstance: Boolean(mapInstanceRef.current),
      // });
      return;
    }

    if (!pointsLayerRef.current) {
      // console.log("[CurrentLocationMap] creating points layer group");
      pointsLayerRef.current = leafletRef.current.layerGroup().addTo(mapInstanceRef.current);
    }

    // 같은 입력으로 이펙트가 반복 실행돼도 마커 전체 재빌드는 1회로 제한한다.
    // (콜백 identity 변경 등으로 이펙트가 3연타되던 것을 스킵 — clearLayers+191개 재생성이 블로킹 주범)
    // 줌을 제외한 입력 서명. 이것이 바뀌면 전체 재빌드, 줌만 바뀌면 마커 단위로 비교한다.
    const baseSig = `${territoryEnabled}|${markerPoiPoints.map((p) => `${p.id}:${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join(";")}|d:${[...castleDamagedKeys].sort().join(",")}|c:${[...castleKindMap.entries()].map(([k, v]) => `${k}=${v.kind}.${v.tier}.${v.side}.${v.burn}.${v.building}`).join(",")}`;
    if (!poiViewport) return;
    const buildSig = `${zoomLevel}|${baseSig}|${poiViewport.toBBoxString()}`;
    if (
      markerBuildSigRef.current === buildSig &&
      poiMarkerEntriesLayerRef.current === pointsLayerRef.current
    ) {
      return;
    }
    if (isMapPerfEnabled() && markerBuildSigRef.current !== null) {
      const prevParts = markerBuildSigRef.current.split("|");
      const nextParts = buildSig.split("|");
      const changed: string[] = [];
      const labels = ["zoom", "territory", "points", "damaged", "castleKind"];
      for (let i = 0; i < labels.length; i += 1) {
        if (prevParts[i] !== nextParts[i]) {
          const a = (prevParts[i] ?? "").length;
          const b = (nextParts[i] ?? "").length;
          changed.push(`${labels[i]}(${a}->${b})`);
        }
      }
      console.log(`[perf] marker rebuild reason: ${changed.join(",") || "unknown"}`);
    }
    markerBuildSigRef.current = buildSig;
    markerBuildRunRef.current += 1;
    const buildRunId = markerBuildRunRef.current;

    const poiLayerGroup = pointsLayerRef.current;
    const poiEntries = poiMarkerEntriesRef.current;
    const clearAllPoiMarkers = (): void => {
      poiLayerGroup.clearLayers();
      poiEntries.clear();
      poiMarkerByKeyRef.current.clear();
    };
    // 줌 외 입력이 바뀌었거나 레이어 그룹이 새로 만들어졌으면 기존처럼 전부 지우고 다시 만든다.
    if (poiMarkerBaseSigRef.current !== baseSig || poiMarkerEntriesLayerRef.current !== poiLayerGroup) {
      clearAllPoiMarkers();
      poiMarkerBaseSigRef.current = baseSig;
      poiMarkerEntriesLayerRef.current = poiLayerGroup;
    }

    if (!markerPoiPoints.length) {
      clearAllPoiMarkers();
      setClusterUnits((previousUnits) => (previousUnits.length === 0 ? previousUnits : []));
      // console.warn("[CurrentLocationMap] no GPS points to render - points array is empty");
      return;
    }

    // console.log("[CurrentLocationMap] rendering GPS markers", {
    //   count: points.length,
    //   sample: points.slice(0, 5).map(p => ({ id: p.id, label: p.label, lat: p.lat.toFixed(5), lon: p.lon.toFixed(5) })),
    // });

    const L = leafletRef.current;
    if (!poiIconRef.current) {
      // console.log("[CurrentLocationMap] creating poi icon with Three.js");
      const poiIconDataUrl = createThreePoiMarkerDataUrl("unvisited");
      if (poiIconDataUrl) {
        // console.log("[CurrentLocationMap] poi icon created successfully, generating divIcon");
        poiIconRef.current = L.divIcon({
          className: "three-poi-marker-shell",
          html: `<div class="map-rotation-upright"><div class="three-poi-marker-spin"><img src="${poiIconDataUrl}" alt="" class="three-poi-marker" /></div></div>`,
          iconSize: [30, 30],
          iconAnchor: [15, 29],
        });
      } else {
        // console.warn("[CurrentLocationMap] poi icon dataURL is null, using fallback");
        poiIconRef.current = L.divIcon({
          className: "three-poi-marker-shell",
          html: '<div class="map-rotation-upright"><div class="three-poi-marker-fallback" aria-hidden="true"></div></div>',
          iconSize: [30, 30],
          iconAnchor: [15, 29],
        });
      }

      // console.log("[CurrentLocationMap] poi icon prepared", {
      //   usingThreeIcon: Boolean(poiIconDataUrl),
      //   iconClassName: poiIconRef.current.options?.className,
      // });
    }
    const poiIcon = poiIconRef.current;
    if (!poiIcon) {
      // console.error("[CurrentLocationMap] CRITICAL: poiIcon is still null after creation!");
      return;
    }

    if (!poiNeutralIconRef.current) {
      poiNeutralIconRef.current = L.divIcon({
        className: "neutral-poi-marker-shell",
        html: `<div class="map-rotation-upright"><img src="${BANDIT_STOCKADE_IMAGE}" alt="" style="width:54px;height:54px;filter:drop-shadow(0 2px 3px rgba(0,0,0,0.55))" /></div>`,
        iconSize: [54, 54],
        iconAnchor: [27, 27],
      });
    }
    const poiNeutralIcon = poiNeutralIconRef.current ?? poiIcon;

    const castleIcon = (key: string, damaged: boolean): import("leaflet").DivIcon | null => {
      const castle = castleKindMap.get(key.trim());
      const src = castle ? buildingMarkerImage(false, castle.kind, damaged, castle.tier) : null;
      if (!castle || !src) return null;
      const cacheKey = `${src}|${castle.building}`;
      let icon = castleIcons.current.get(cacheKey);
      if (!icon) {
        const px = buildingMarkerPx(castle.kind);
        const shell = document.createElement("div");
        shell.className = "map-rotation-upright";
        appendBuildingMarkerImage(shell, src, px);
        icon = L.divIcon({
          className: castle.building ? "castle-marker castle-marker--building" : "castle-marker",
          html: shell.outerHTML,
          iconSize: [px, px],
          iconAnchor: [px / 2, px / 2],
        });
        castleIcons.current.set(cacheKey, icon);
      }
      return icon;
    };

    // console.log("[CurrentLocationMap] starting clustering calculation", {
    //   totalPoints: points.length,
    //   clusterDistancePx: CLUSTER_DISTANCE_PX,
    //   currentZoom: mapInstanceRef.current.getZoom(),
    // });

    let addedCount = 0;

    // 클러스터링: 가까운 마커들을 그룹화
    const map = mapInstanceRef.current;
    if (!map) {
      // console.warn("[CurrentLocationMap] skip clustering: map not ready");
      return;
    }
    if (!isLeafletMapLoaded(map)) {
      // 중심·줌이 정해지면(load) 다시 그린다.
      const retry = (): void => setPoiLoadRetry((n) => n + 1);
      map.once("load", retry);
      return () => {
        map.off("load", retry);
      };
    }

    if (!poiIcon) {
      // console.warn("[CurrentLocationMap] skip markers: poiIcon not ready");
      return;
    }

    const clusters: { center: MapPoint; points: MapPoint[] }[] = [];
    const processed = new Set<number>();

    // 전수 비교 O(n²) 대신 공간 그리드 O(n)으로 클러스터링한다.
    // (리로드 직후 수천 개 마커에서 수백 ms 메인스레드 블로킹의 주범이었음.
    //  셀 크기=임계값이므로 임계 내 점은 반드시 3x3 이웃 셀에 있어 결과가 동일하다.)
    const pixelCoords = new Map<number, { x: number; y: number }>();
    const cellOf = (x: number, y: number): string =>
      `${Math.floor(x / CLUSTER_DISTANCE_PX)},${Math.floor(y / CLUSTER_DISTANCE_PX)}`;
    const grid = new Map<string, number[]>();
    for (const point of markerPoiPoints) {
      const px = map.latLngToContainerPoint([point.lat, point.lon]);
      pixelCoords.set(point.id, { x: px.x, y: px.y });
      const key = cellOf(px.x, px.y);
      const bucket = grid.get(key);
      if (bucket) {
        bucket.push(point.id);
      } else {
        grid.set(key, [point.id]);
      }
    }
    const byId = new Map<number, MapPoint>();
    for (const point of markerPoiPoints) {
      byId.set(point.id, point);
    }

    // 클러스터 찾기
    for (const point of markerPoiPoints) {
      if (processed.has(point.id)) continue;

      const clusterPoints: MapPoint[] = [point];
      processed.add(point.id);
      // 성은 묶지 않는다: 지은 요새가 이웃 산적 진지와 함께 숫자 원으로 바뀌어 사라진다
      if (castleKindOf(point.eventKey)) {
        clusters.push({ center: point, points: clusterPoints });
        continue;
      }
      const pointCoords = pixelCoords.get(point.id) ?? { x: 0, y: 0 };
      const cellX = Math.floor(pointCoords.x / CLUSTER_DISTANCE_PX);
      const cellY = Math.floor(pointCoords.y / CLUSTER_DISTANCE_PX);
      for (let gx = cellX - 1; gx <= cellX + 1; gx += 1) {
        for (let gy = cellY - 1; gy <= cellY + 1; gy += 1) {
          const bucket = grid.get(`${gx},${gy}`);
          if (!bucket) continue;
          for (const otherId of bucket) {
            if (processed.has(otherId)) continue;
            const other = byId.get(otherId);
            if (!other || castleKindOf(other.eventKey)) continue;
            const otherCoords = pixelCoords.get(otherId) ?? { x: 0, y: 0 };
            const dx = pointCoords.x - otherCoords.x;
            const dy = pointCoords.y - otherCoords.y;
            const distance = Math.sqrt(dx * dx + dy * dy);

            if (distance < CLUSTER_DISTANCE_PX) {
              clusterPoints.push(other);
              processed.add(otherId);
            }
          }
        }
      }

      clusters.push({ center: point, points: clusterPoints });
    }
    if (isMapPerfEnabled()) {
      console.log(`[perf] satellite cluster n=${markerPoiPoints.length} clusters=${clusters.length}`);
    }

    const nextClusterUnits: ClusterUnit[] = clusters.map((cluster) => ({
      id: cluster.points
        .map((point) => point.id)
        .sort((a, b) => a - b)
        .join("-"),
      lat: cluster.center.lat,
      lon: cluster.center.lon,
      count: cluster.points.length,
    }));
    setClusterUnits((previousUnits) => {
      if (previousUnits.length !== nextClusterUnits.length) {
        return nextClusterUnits;
      }

      const hasDifference = previousUnits.some((unit, index) => {
        const next = nextClusterUnits[index];
        return (
          unit.id !== next.id ||
          unit.count !== next.count ||
          Math.abs(unit.lat - next.lat) > 0.000001 ||
          Math.abs(unit.lon - next.lon) > 0.000001
        );
      });

      return hasDifference ? nextClusterUnits : previousUnits;
    });

    // console.log("[CurrentLocationMap] clustering result", {
    //   totalPoints: points.length,
    //   clusters: clusters.length,
    //   clusterSizes: clusters.map(c => c.points.length),
    //   uniqueMarkers: clusters.filter(c => c.points.length === 1).length,
    //   clusteredMarkers: clusters.filter(c => c.points.length > 1).length,
    // });

    // 단일 마커 아이콘 종류 판정 (마커 키와 생성에 공통 사용).
    const describeSinglePoint = (point: MapPoint): {
      castleDamaged: boolean;
      castleKind: string | null;
    } => ({
      castleDamaged: isCastleDamaged(point.eventKey),
      castleKind: castleKindOf(point.eventKey),
    });
    // 마커 키: 마커의 모양·위치·툴팁·클릭 내용에 쓰이는 값을 모두 담는다.
    const keyOfCluster = (cluster: { center: MapPoint; points: MapPoint[] }): string => {
      if (cluster.points.length === 1) {
        const point = cluster.center;
        const desc = describeSinglePoint(point);
        return JSON.stringify([
          "s",
          point.id,
          point.lat,
          point.lon,
          point.label ?? null,
          point.eventKey ?? null,
          point.eventType ?? null,
          desc.castleDamaged,
          desc.castleKind,
        ]);
      }
      return JSON.stringify([
        "c",
        cluster.center.id,
        cluster.center.lat,
        cluster.center.lon,
        cluster.points
          .map((p) => [p.id, p.label ?? null, p.eventKey ?? null, p.eventType ?? null])
          .sort((a, b) => (a[0] as number) - (b[0] as number)),
      ]);
    };
    // Keep all clusters for edge indicators and proximity, mount only nearby icons and range circles.
    const desiredClusters = clusters.filter(({ center }) =>
      poiViewport.contains([center.lat, center.lon]) ||
      (center.eventKey && poiMarkerByKeyRef.current.get(center.eventKey)?.getElement()?.classList.contains("hostile-selected"))
    ).map((cluster) => ({ cluster, key: keyOfCluster(cluster) }));
    const desiredKeys = new Set(desiredClusters.map((item) => item.key));
    // 더 이상 필요 없는 마커만 제거한다 (레지스트리 정합 유지).
    for (const [key, entry] of [...poiEntries]) {
      if (desiredKeys.has(key)) {
        continue;
      }
      for (const layerToRemove of entry.layers) {
        poiLayerGroup.removeLayer(layerToRemove);
      }
      if (entry.eventKey && poiMarkerByKeyRef.current.get(entry.eventKey) === entry.marker) {
        poiMarkerByKeyRef.current.delete(entry.eventKey);
      }
      poiEntries.delete(key);
    }

    // 마커 추가 (줌 변경 시 191개 동기 생성이 300ms 블로킹이 되므로 32개마다 yield)
    void (async () => {
      let createdCount = 0;
      for (const { cluster, key: entryKey } of desiredClusters) {
        // 이미 같은 마커가 있으면 그대로 둔다.
        if (poiEntries.has(entryKey)) {
          continue;
        }
        if (createdCount % 32 === 0) {
          if (buildRunId !== markerBuildRunRef.current) {
            return;
          }
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (buildRunId !== markerBuildRunRef.current) {
            return;
          }
          // 대기 중 다른 경로로 같은 키가 생성됐으면 건너뛴다.
          if (poiEntries.has(entryKey)) {
            continue;
          }
        }
        createdCount += 1;
      if (cluster.points.length === 1) {
        // 단일 마커
        const point = cluster.center;
        // 성 종류표 도착 전에는 성 마커를 만들지 않는다 (병사 폴백 깜빡임 방지).
        if (isCastleKindPending(point.eventKey)) {
          continue;
        }
        //console.log(`[CurrentLocationMap] adding SINGLE marker ${index}: id=${point.id}, label=${point.label}, lat=${point.lat.toFixed(5)}, lon=${point.lon.toFixed(5)`);
        const { castleDamaged, castleKind } = describeSinglePoint(point);
        const territorySoldierIcon = territoryEnabled && !isNeutralEventKey(point.eventKey) && castleKind === null
          ? L.divIcon({
              className: "three-poi-marker-shell",
              html: `<div class="map-rotation-upright">${territorySoldierAnimationMarkup()}</div>`,
              iconSize: [52, 52],
              iconAnchor: [26, 51],
            })
          : null;
        // 내구도가 깎인 성은 손상 이미지로 표시한다 (castle list hp/maxHp 기준).
        const poiMarkerIcon = castleIcon(point.eventKey ?? "", castleDamaged)
          ?? territorySoldierIcon
          ?? (isNeutralEventKey(point.eventKey) ? poiNeutralIcon : poiIcon);
        // 자원지보다 위, 일꾼(100)보다 아래
        const poiMarker = L.marker([point.lat, point.lon], { icon: poiMarkerIcon, zIndexOffset: castleKind ? 80 : 0 });

        if (point.eventKey) {
          poiMarker.on("click", () => {
            const eventKey = point.eventKey ?? "";
            // 코드 생성 중립성 마커는 전용 패널로 연결한다.
            if (isNeutralEventKey(eventKey)) {
              applyHostileInstant(poiMarker, eventKey);
              showMarkerPanel(buildNeutralPanel(point.label, eventKey, point.lat, point.lon));
              return;
            }
            // 영토 미션의 성 마커는 영토 시트(W2)로 연결한다.
            if (territoryEnabled && eventKey.trim().startsWith("castle-")) {
              if (!ownedCastleKeys.includes(eventKey)) {
                applyHostileInstant(poiMarker, eventKey);
              }
              openCastle(eventKey);
              return;
            }
            showMarkerPanel({
              title: "성",
              lines: [`이름: ${point.label ?? "-"}`],
              eventKey,
            });
          });
        }

        const castle = castleKindMap.get((point.eventKey ?? "").trim());
        const label = castle?.building ? `${point.label ?? "요새"} · 축성 중` : point.label;
        const castleSide = castleSideOf(point.eventKey);
        if (label || castleSide) {
          // Keep the permanent name with the icon, including when Leaflet re-adds the layer.
          poiMarker.on("add", () => {
            const markerEl = poiMarker.getElement();
            if (!markerEl) return;
            if (label) {
              const caption = document.createElement("span");
              caption.className = "map-poi-caption";
              caption.textContent = label;
              markerEl.setAttribute("aria-label", label);
              markerEl.append(caption);
            }
            if (castleSide) {
              const body = markerEl.querySelector<HTMLElement>(".map-rotation-upright") ?? markerEl;
              addCastleFire(body, castle?.burn ?? 0);
              markCastleSide(markerEl, castleSide, label ?? null, body);
            }
          });
        }
        poiLayerGroup.addLayer(poiMarker);
        const entry: PoiMarkerEntry = { marker: poiMarker, layers: [poiMarker], eventKey: null };
        poiEntries.set(entryKey, entry);
        if (point.eventKey) {
          poiMarkerByKeyRef.current.set(point.eventKey, poiMarker);
          entry.eventKey = point.eventKey;
        }
        registerTerritorySoldierAnimation(poiMarker.getElement() ?? null);
        if (isNeutralEventKey(point.eventKey)) {
          const rangeCircle = L.circle([point.lat, point.lon], {
            radius: NEUTRAL_RANGE_RADIUS_M,
            color: "#fbbf24",
            weight: 2,
            opacity: 0.9,
            fillColor: "#fbbf24",
            fillOpacity: 0.12,
            interactive: false,
          });
          poiLayerGroup.addLayer(rangeCircle);
          entry.layers.push(rangeCircle);
        }
        addedCount += 1;
      } else {
        // 클러스터 마커
        const count = cluster.points.length;
        //console.log(`[CurrentLocationMap] adding CLUSTER marker ${index}: count=${count}, lat=${cluster.center.lat.toFixed(5)}, lon=${cluster.center.lon.toFixed(5)}`);
        //console.log(`[CurrentLocationMap] cluster members:`, cluster.points.map(p => ({ id: p.id, label: p.label })));
        const clusterIcon = L.divIcon({
          className: "cluster-marker-shell",
          html: `<div class="cluster-marker map-rotation-upright"><span>${count}</span></div>`,
          iconSize: [56, 56],
          iconAnchor: [28, 28],
        });

        const clusterMarker = L.marker([cluster.center.lat, cluster.center.lon], {
          icon: clusterIcon,
        });

        const labels = cluster.points.map((p) => p.label ?? "-").join(", ");
        clusterMarker.bindTooltip(`(${count}개) ${labels}`, {
          permanent: false,
          direction: "top",
          offset: [0, -30],
          className: "map-cluster-tooltip",
        });

        clusterMarker.on("click", () => {
          const lines = cluster.points.flatMap((p) => [
            `이름: ${p.label ?? "-"}`,
            "---",
          ]);
          const clusterEventKeys = cluster.points
            .map((p) => p.eventKey?.trim() ?? "")
            .filter((key) => key.length > 0);
          showMarkerPanel({
            title: `마커 ${count}개`,
            lines,
            eventKey: clusterEventKeys.length > 0 ? clusterEventKeys.join("\n") : undefined,
          });
        });

        poiLayerGroup.addLayer(clusterMarker);
        poiEntries.set(entryKey, { marker: clusterMarker, layers: [clusterMarker], eventKey: null });
        addedCount += count;
      }
      }
    })();

    // console.log("[CurrentLocationMap] FINAL RESULT - gps markers added", {
    //   requestedCount: points.length,
    //   clustersCount: clusters.length,
    //   addedCount,
    //   layerCount: pointsLayerRef.current?.getLayers().length ?? 0,
    // });
  }, [createThreePoiMarkerDataUrl, isMapReady, markerPoiPoints, showMarkerPanel, zoomLevel, territoryEnabled, castleKindMap, castleDamagedKeys, poiLoadRetry, openCastle, poiViewport]);

  // 영주 캐릭터 탭 폴백: 마커 클릭이 먹지 않는 경우에도 지도 탭으로 선택되게 한다.
  // (마커 자체 클릭이 동작하면 같은 시트를 다시 여는 것이라 무해하다)
  useEffect(() => {
    if (!isMapReady || !mapInstanceRef.current) {
      return;
    }
    const map = mapInstanceRef.current;
    const handleLordTapFallback = (e: unknown): void => {
      try {
        if (castlePlacement || lordGarrisonCastle) {
          return;
        }
        const raw = e as {
          containerPoint?: { x?: unknown; y?: unknown };
          originalEvent?: { target?: unknown } | null;
        } | null;
        const cx = typeof raw?.containerPoint?.x === "number" ? raw.containerPoint.x : NaN;
        const cy = typeof raw?.containerPoint?.y === "number" ? raw.containerPoint.y : NaN;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
          return;
        }
        const target = raw?.originalEvent?.target as Element | null | undefined;
        if (target && typeof target.closest === "function") {
          const iconEl = target.closest(".leaflet-marker-icon");
          // 다른 마커를 탭한 경우는 해당 마커 핸들러에 맡긴다.
          if (iconEl && !iconEl.classList.contains("three-player-marker") && !iconEl.querySelector(".three-player-marker")) {
            return;
          }
        }
        const center = playerLocationRef.current;
        if (!center || !Number.isFinite(center.lat) || !Number.isFinite(center.lon)) {
          return;
        }
        const pp = map.latLngToContainerPoint([center.lat, center.lon]);
        if (Math.hypot(pp.x - cx, pp.y - cy) > 48) {
          return;
        }
        handleUnitMarkerClick(LORD_UNIT_ID);
      } catch {
        // 무시
      }
    };
    map.on("click", handleLordTapFallback);
    return () => {
      try {
        map.off("click", handleLordTapFallback);
      } catch {}
    };
  }, [isMapReady, castlePlacement, lordGarrisonCastle]);

  // 축성 중에는 지을 수 있는 범위와 다른 성의 둘레, 고른 자리를 지도에 보여 준다.
  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = leafletRef.current;
    if (!castlePlacement || !isMapReady || !map || !L) return;
    const layer = L.layerGroup().addTo(map);
    if (!castlePlacement.home && home) {
      L.circle([home.lat, home.lon], { radius: GATHER_MAX_DISTANCE_M, color: "#ffd166", weight: 4, dashArray: "10 10", fill: false, interactive: false }).addTo(layer);
    }
    // 영주성은 지금 있는 동에만 세울 수 있어 그 동을 노랗게 두른다
    const here = castlePlacement.home ? adminGeoJson?.features.find((f) => f.properties?._normCode === playerDongCode) : null;
    if (here) L.geoJSON(here, { interactive: false, style: { color: "#ffd166", weight: 5, fillColor: "#ffd166", fillOpacity: 0.12 } }).addTo(layer);
    for (const c of castlePoints) {
      if (!poiViewport?.contains([c.lat, c.lon])) continue;
      L.circle([c.lat, c.lon], { radius: CASTLE_SPACING_M, color: "#e2503c", weight: 2, fillColor: "#e2503c", fillOpacity: 0.2, interactive: false }).addTo(layer);
    }
    const { site, problem } = castlePlacement;
    if (site) {
      const kind = castlePlacement.home ? "lord" : "noble";
      const px = buildingMarkerPx(kind);
      L.marker([site.lat, site.lon], {
        icon: L.divIcon({
          className: "castle-site-pin",
          html: `<div class="map-rotation-upright" data-ok="${problem === null}"><img src="${CASTLE_IMAGE_BY_KIND[kind]}" alt="" style="width:${px}px;height:${px}px" /></div>`,
          iconSize: [px, px],
          iconAnchor: [px / 2, px / 2],
        }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 1000,
      }).addTo(layer);
    }
    return () => { layer.remove(); };
  }, [castlePlacement, isMapReady, home, castlePoints, poiViewport, adminGeoJson, playerDongCode]);

  // ---- Admin boundary overlays ----
  // Single source of truth: adminGeoJson. Hover/selection restyle without reload.
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!isMapReady || !map || !L) return;
    const readCode = (props: unknown): string | null => {
      if (typeof props !== "object" || props === null) {
        return null;
      }
      const record = props as Record<string, unknown>;
      const normCode = record["_normCode"];
      if (typeof normCode === "string" && normCode !== "") {
        return normCode;
      }
      const code = record["code"];
      return typeof code === "string" ? code : null;
    };
    const readName = (props: unknown): string => {
      if (typeof props !== "object" || props === null) {
        return "unknown";
      }
      const record = props as Record<string, unknown>;
      const display = record["_displayName"];
      if (typeof display === "string" && display !== "") {
        return display;
      }
      const name = record["_normName"];
      return typeof name === "string" && name !== "" ? name : "unknown";
    };
    const styleFor = (feature?: GeoJSON.Feature): import("leaflet").PathOptions => {
      const code = feature ? readCode(feature.properties) : null;
      const isSel = code !== null && code === adminSelectedRef.current;
      const s = getBoundaryStyle(adminLevel, isSel, code !== null && code === adminHoverRef.current);
      // 건국이 성립된 동에만 국가 색을 채운다.
      if (territoryEnabled && adminLevel === "dong" && code) {
        const own = ownedDongMapRef.current.get(code);
        if (own) {
          return territoryFillStyle(own, s.strokeColor, s.strokeWeight);
        }
      }
      return { color: s.strokeColor, weight: s.strokeWeight, dashArray: undefined, fillColor: s.fillColor, fillOpacity: s.fillOpacity };
    };
    // 3,500여 개 동 폴리곤을 SVG DOM 대신 단일 canvas로 그린다 (전용 pane, 오버레이 아래).
    if (!map.getPane(ADMIN_LEAFLET_PANE)) {
      // leaflet-rotate: 기본 pane들은 rotatePane 안에 있다. 커스텀 pane도 그 안에 만들어야
      // 회전·이동이 함께 적용된다 (mapPane에 두면 canvas가 엉뚱한 위치에 그려진다).
      const pane = map.createPane(ADMIN_LEAFLET_PANE, map.getPane("rotatePane") ?? undefined);
      pane.style.zIndex = "450";
    }
    const padding = 0.5;
    const renderer = bufferLeafletRenderer(L.canvas({ padding, pane: ADMIN_LEAFLET_PANE }), map, padding);
    const mounted = new Map<GeoJSON.Feature, import("leaflet").Layer>();
    // GeoJSON 옵션은 하위 Path 생성자에 그대로 전달되므로 renderer도 적용된다 (타입 정의에는 없음).
    const pathRenderOptions = { pane: ADMIN_LEAFLET_PANE, renderer } as import("leaflet").GeoJSONOptions;
    const layer = L.geoJSON(undefined, {
      ...pathRenderOptions,
      style: styleFor,
      onEachFeature: (feature: GeoJSON.Feature, featureLayer: import("leaflet").Layer) => {
        mounted.set(feature, featureLayer);
        const props = feature.properties as Record<string, unknown> | null;
        const code = readCode(props);
        const name = readName(props);
        if (code !== null) {
          featureLayer.on("click", (e: unknown) => {
            if (placementRef.current) {
              return;
            }
            const castle = castleAtRef.current((e as import("leaflet").LeafletMouseEvent).containerPoint);
            if (castle) {
              openCastle(castle);
              return;
            }
            const maybeEvent = e as { originalEvent?: Event };
            if (maybeEvent?.originalEvent?.target instanceof HTMLElement) {
              try {
                (maybeEvent.originalEvent.target as HTMLElement).blur();
              } catch {}
            }
            if (document.activeElement instanceof HTMLElement) {
              try {
                document.activeElement.blur();
              } catch {}
            }
            setSelectedAdminCode(code);
            setSelectedAdminName(name);
          });
          featureLayer.on("mouseover", () => setHoveredAdminCode(code));
          featureLayer.on("mouseout", () => {
            setHoveredAdminCode((prev) => (prev === code ? null : prev));
          });
        }
      },
    });
    layer.addTo(map);
    let covered: import("leaflet").LatLngBounds | null = null;
    let source: GeoJSON.FeatureCollection | null = null;
    let lastZoom = -1;
    const sync = (): void => {
      if (!isLeafletMapLoaded(map)) return;
      const viewport = map.getBounds();
      const data = adminGeoJsonRef.current;
      const zoom = map.getZoom();
      if (source === data && lastZoom === zoom && covered?.contains(viewport)) return;
      covered = viewport.pad(0.5);
      source = data;
      lastZoom = zoom;
      const next = new Set(data ? adminFeaturesInBounds(data, {
        minLon: covered.getWest(), maxLon: covered.getEast(), minLat: covered.getSouth(), maxLat: covered.getNorth(),
      }) : []);
      for (const [feature, path] of mounted) {
        if (!next.has(feature)) {
          layer.removeLayer(path);
          mounted.delete(feature);
        }
      }
      for (const feature of next) {
        if (!mounted.has(feature)) layer.addData(feature);
      }
    };
    syncAdminFeaturesRef.current = sync;
    restyleAdminRef.current = (codes) => {
      for (const [feature, path] of mounted) {
        const code = readCode(feature.properties);
        if (code !== null && codes.has(code)) layer.resetStyle(path);
      }
    };
    sync();
    map.on("move zoomend resize rotate", sync);
    return () => {
      map.off("move zoomend resize rotate", sync);
      syncAdminFeaturesRef.current = null;
      restyleAdminRef.current = null;
      layer.remove();
      renderer.remove();
    };
  }, [adminLevel, isMapReady, territoryEnabled]);

  useEffect(() => { syncAdminFeaturesRef.current?.(); }, [adminGeoJson]);

  const previousAdminStyle = useRef({ selectedAdminCode, hoveredAdminCode, ownedDongMap });
  useEffect(() => {
    adminHoverRef.current = hoveredAdminCode;
    const prev = previousAdminStyle.current;
    const changed = new Set<string | null>();
    if (prev.selectedAdminCode !== selectedAdminCode) {
      changed.add(prev.selectedAdminCode);
      changed.add(selectedAdminCode);
    }
    if (prev.hoveredAdminCode !== hoveredAdminCode) {
      changed.add(prev.hoveredAdminCode);
      changed.add(hoveredAdminCode);
    }
    if (prev.ownedDongMap !== ownedDongMap) {
      for (const code of new Set([...prev.ownedDongMap.keys(), ...ownedDongMap.keys()])) {
        const before = prev.ownedDongMap.get(code);
        const after = ownedDongMap.get(code);
        if (before?.relation !== after?.relation || before?.colorKey !== after?.colorKey) changed.add(code);
      }
    }
    if (changed.size) restyleAdminRef.current?.(changed);
    previousAdminStyle.current = { selectedAdminCode, hoveredAdminCode, ownedDongMap };
  }, [selectedAdminCode, hoveredAdminCode, ownedDongMap]);

  const handleExit = useCallback(async () => {
    await signOut({ redirect: false });
    router.push("/");
  }, [router]);

  return (
    <section
      className={cn("relative isolate flex h-full w-full overflow-hidden", className)}
      data-territory-map={territoryEnabled || undefined}
      data-map-far={zoomLevel < 17 || undefined}
      aria-label="현재 위치 지도"
    >
      {(territoryEnabled || showResourceNodes || harborSize > 0) && (
        <div className="absolute bottom-0 left-1 z-[1000] flex gap-1 rounded bg-black/70 px-1 text-[9px] text-white">
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors · ODbL</a>
          {territoryEnabled && <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">바다 날씨 Open-Meteo · CC BY 4.0</a>}
          <a href="/map-assets/harbors.json" download>항구 좌표</a>
          <a href="/map-assets/ferries.json" download>여객선 노선</a>
          <a href="/map-assets/ferry-schedule.json" download>여객선 시간표</a>
          <a href="/map-assets/stations.json" download>KTX역 좌표</a>
          <a href="/map-assets/rails.json" download>KTX 철로·시간표(한국철도공사)</a>
          <a href="/map-assets/bank-mines.json" download>은행 좌표</a>
          <a href="/map-assets/wooded-roadsides.json" download>수림 도로변 자료</a>
        </div>
      )}
      {viewportDebugLines.length > 0 ? (
        <div className="pointer-events-none fixed left-2 top-24 z-[5000] max-w-[92vw] overflow-hidden rounded-lg bg-black/85 p-2 font-mono text-[10px] leading-tight text-lime-200">
          {viewportDebugLines.map((line, i) => (
            <p key={i} className="whitespace-pre-wrap break-all">{line}</p>
          ))}
        </div>
      ) : null}
      <div
        ref={mapContainerRef}
        className="absolute inset-0 h-full w-full overflow-hidden"
        style={{
          minHeight: "100dvh",
        }}
      />
      {marches.map(march => (
        <ReinforcementMarch key={march.id} march={march}
          active={dialog?.kind !== "city" && Boolean(playerLocation) && isMapReady}
          getLord={getMarchTarget} project={projectMarch} onArrival={finishReinforcement} />
      ))}

      {(startRestored && !territoryStart) || tileError ? (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/60 px-6 text-center text-white">
          <UnitImage kind="farmer" size={110} className="gx-bob" />
          <p className="text-xl">{tileError ?? "시작할 동네를 골라 주세요"}</p>
        </div>
      ) : null}

      {!territoryEnabled && showAdminBoundaries && selectedAdminCode ? (
        <div
          className={cn(
            "pointer-events-auto absolute left-3 z-[1210] flex max-w-[70%] items-center gap-2",
            "top-[3.75rem]",
            "rounded-full border border-amber-200/60 bg-black/60 px-3 py-1.5 backdrop-blur-xl",
            "shadow-[0_10px_24px_rgba(0,0,0,0.34)]"
          )}
          role="status"
          aria-label="선택된 행정구역"
        >
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
          <p className="truncate text-sm text-white">
            {selectedAdminDisplayName ?? selectedAdminCode}
          </p>
          <button
            type="button"
            aria-label="행정구역 선택 해제"
            onClick={() => {
              setSelectedAdminCode(null);
              setSelectedAdminName(null);
            }}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-base leading-none text-white"
          >
            ×
          </button>
        </div>
      ) : null}


      {selectedWorker && <WorkerPanel key={"slot" in selectedWorker ? selectedWorker.slot : selectedWorker.foreignId}
        selection={selectedWorker} view={cityForMap} others={visibleWorkers} center={getTerritoryCenter} onClose={() => closeDialog("worker")} />}
      {markerPanel ? (
        <div
          role="dialog"
          data-map-panel="marker"
          aria-labelledby="map-marker-dialog-title"
          className={cn("gx-panel pointer-events-auto fixed inset-x-2 z-[1200] mx-auto max-w-md p-3",
            territoryEnabled ? "bottom-[calc(env(safe-area-inset-bottom)+0.5rem)]" : "bottom-[calc(env(safe-area-inset-bottom)+7.25rem)]")}
        >
          <div className="flex items-center gap-3">
            <div
              className="gx-slot relative size-20 touch-none select-none"
              style={{ WebkitTouchCallout: "none" }}
              onTouchStart={() => setShowPanelEventKey(true)}
              onTouchEnd={() => setShowPanelEventKey(false)}
              onTouchCancel={() => setShowPanelEventKey(false)}
              onMouseDown={() => setShowPanelEventKey(true)}
              onMouseUp={() => setShowPanelEventKey(false)}
              onMouseLeave={() => setShowPanelEventKey(false)}
              onContextMenu={(e) => e.preventDefault()}
            >
              {markerPanel.wildId !== undefined ? (
                <span aria-hidden="true" className="outlaw-animal-sprite" data-outlaw-tier={outlawTierForId(markerPanel.wildId)} style={{ width: 74, height: 74 }} />
              ) : markerPanel.resource ? <ResourceIcon kind={markerPanel.resource.kind} size={72} /> : markerPanel.image ? <UiImage src={markerPanel.image} size={74} /> :
                markerPanel.pvpTarget || markerPanel.riders ? <UnitImage kind="soldier" size={72} /> : <UiImage src="/markers/castle-t2.webp" size={74} />}
              {markerPanel.eventKey && showPanelEventKey ? (
                <div className="absolute left-full top-1/2 z-10 ml-2 w-max max-w-[13rem] -translate-y-1/2 rounded-lg border border-slate-600/60 bg-slate-900/95 px-2.5 py-1.5 text-left shadow-xl">
                  <p className="break-all text-sm text-white">{markerPanel.eventKey}</p>
                </div>
              ) : null}
            </div>
            <div className="min-w-0 flex-1 self-start">
              <div className="flex items-start gap-2">
                <p id="map-marker-dialog-title" className="min-w-0 flex-1 text-xl leading-tight text-[#5a3110]">{markerPanel.title}</p>
                <CloseButton onClick={closeMarkerPanel} />
              </div>
              {markerPanel.resource ? (
                <GameBar value={markerPanel.resource.left / Math.max(1, markerPanel.resource.total) * 100} label="남은 양" tone="gold" className="mt-1">
                  {markerPanel.resource.left.toLocaleString("ko-KR")}/{markerPanel.resource.total.toLocaleString("ko-KR")}
                </GameBar>
              ) : null}
            </div>
          </div>
          <dl className="mt-2 grid gap-0.5">
            {markerPanel.lines.map((line, index) => {
              const [label, value] = line.split(": ");
              return value === undefined ? <dd key={`${markerPanel.title}-${index}`} className="text-base">{label}</dd> : (
                <div key={`${markerPanel.title}-${index}`} className="flex items-baseline justify-between gap-3 text-base">
                  <dt className="shrink-0 text-[#7a5a34]">{label}</dt>
                  <dd className="min-w-0 text-right">{value}</dd>
                </div>
              );
            })}
          </dl>
          {markerPanel.riders ? (
            <ul aria-label="탄 부대 목록" className="mt-2 grid max-h-56 gap-1.5 overflow-y-auto">
              {markerPanel.riders.map((rider) => (
                <li key={rider.id}>
                  <button type="button" className="gx-card flex min-h-11 w-full items-center gap-2 p-2 text-left text-base"
                    onClick={() => unitMarkerMapRef.current.get(rider.id)?.fire("click")}>
                    <span className="min-w-0 flex-1 truncate">{rider.name}</span>
                    {rider.mine ? <span className="shrink-0 text-sm text-[#2f6b1f]">내 부대</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-2 flex items-center gap-2 empty:hidden [&>*:not(.gx-round)]:flex-1">
            {Number.isFinite(markerPanel.lat) && Number.isFinite(markerPanel.lon)
              ? (() => {
                  // 대상이 이미 지도 화면 안에 있으면 버튼을 숨긴다.
                  const tlat = markerPanel.lat as number;
                  const tlon = markerPanel.lon as number;
                  try {
                    const map = mapInstanceRef.current;
                    const bounds = map?.getBounds?.();
                    if (bounds?.contains?.([tlat, tlon])) {
                      return null;
                    }
                  } catch {
                    // bounds 확인 실패 시 버튼을 표시한다.
                  }
                  return (
                    <button type="button" aria-label="위치로 이동" onClick={() => panTerritoryTo(tlat, tlon)} className="gx-round">
                      <LocateFixed aria-hidden="true" size={28} />
                    </button>
                  );
                })()
              : null}
            {territoryEnabled && markerPanel.resourceNodeId ? (
              <GatherDispatch view={cityForMap} send={(worker) => sendWorkers(markerPanel, worker)} />
            ) : null}
            {territoryEnabled && markerPanel.wildId !== undefined ? (
              <button
                type="button"
                onClick={() => {
                  const wildId = markerPanel.wildId;
                  if (wildId !== undefined) {
                    milestone("sortie");
                    setAttackApproach({
                      target: { type: "outlaw", wildId },
                      trackId: `neutral-${wildId}`,
                      name: OUTLAW_TIER_LABEL[outlawTierForId(wildId)],
                      nonce: Date.now(),
                    });
                  }
                }}
                data-tone="red"
                data-size="lg"
                className="gx-btn gx-shine"
              >
                <Swords aria-hidden="true" size={26} />사냥
              </button>
            ) : null}
            {territoryEnabled && markerPanel.pvpTarget && playerSides[markerPanel.pvpTarget.ownerId] === "friend" ? (
              <p className="w-full text-center text-lg text-[#2f8a1c]">우리 편입니다</p>
            ) : territoryEnabled && markerPanel.pvpTarget ? (
              <button
                type="button"
                onClick={() => {
                  const t = markerPanel.pvpTarget;
                  if (t) {
                    setAttackApproach({
                      target: t,
                      trackId: t.type === "lord" ? `player:${t.ownerId}` : t.targetId,
                      name: t.name,
                      nonce: Date.now(),
                    });
                  }
                }}
                data-tone="red"
                data-size="lg"
                className="gx-btn gx-shine"
              >
                <Swords aria-hidden="true" size={26} />공격
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {edgeIndicators.length > 0 ? (
        <div className="pointer-events-none absolute inset-0 z-[1100]">
          {edgeIndicators.map((indicator) => {
            const edge = resolveIndicatorEdge(indicator);

            const indicatorNode = (
              <span className="inline-flex shrink-0 items-center gap-1 leading-none">
                {edgeIndicatorIconDataUrl ? (
                  <img
                    src={edgeIndicatorIconDataUrl}
                    alt="방향 표시"
                    className="h-4 w-4 object-contain"
                    style={{ transform: `rotate(${indicator.angle}deg)` }}
                  />
                ) : (
                  <span
                    className="inline-block text-sm leading-none"
                    style={{ transform: `rotate(${indicator.angle}deg)` }}
                  >
                    ▲
                  </span>
                )}
                <span className="inline-flex items-center tabular-nums leading-none">{indicator.count}</span>
              </span>
            );

            const distanceNode = indicator.nearestDistanceMeters !== null ? (
              <span className="inline-flex items-center tabular-nums text-sm leading-none text-[#ffd166]">
                {formatEdgeIndicatorDistance(indicator.nearestDistanceMeters)}
              </span>
            ) : null;

            const directionClass =
              edge === "top" || edge === "bottom" ? "flex-col items-center" : "flex-row items-center";
            const rightEdgeWidthClass = edge === "right" ? "min-w-[88px] pr-3" : "";

            return (
              <div
                key={indicator.id}
                className="absolute -translate-x-1/2 -translate-y-1/2"
                style={{ left: `${indicator.left}px`, top: `${indicator.top}px` }}
              >
                <div
                  className={`select-none whitespace-nowrap flex ${directionClass} ${rightEdgeWidthClass} gap-1 rounded-full border-2 border-[#35200f] bg-[#4a2c14e6] px-2.5 py-1 text-base text-[#fff4d8] shadow-[inset_0_0_0_1.5px_#d79b43]`}
                >
                  {edge === "right" ? distanceNode : null}
                  {edge === "bottom" ? distanceNode : null}
                  {indicatorNode}
                  {edge === "left" || edge === "top" ? distanceNode : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* 영토전 좌상단: 상황판 → 선택 동 → 범례를 세로로 쌓아 상황판 높이가 바뀌어도 겹치지 않게 한다 */}
      <div className={`pointer-events-none absolute top-3 z-1200 ${territoryEnabled ? "left-3 right-12 flex flex-col items-start gap-2" : "left-3 flex w-auto max-w-[calc(100%-6rem)] items-center gap-1.5"}`}>
        {territoryEnabled ? (
          <>
            <TerritoryDash title={council.title} castles={listedPoints && finishedCastleKeys.length} army={army} lord={selectedCharacter} />
            {showWalkable && walkableSurface ? <RoadLegend color={WALKABLE_FILL_COLOR} /> : null}
            {showAdminBoundaries && selectedAdminCode ? (
              <div
                className={cn(
                  "pointer-events-auto flex max-w-full items-center gap-2",
                  "rounded-full border border-amber-200/60 bg-black/60 px-3 py-1.5 backdrop-blur-xl",
                  "shadow-[0_10px_24px_rgba(0,0,0,0.34)]"
                )}
                role="status"
                aria-label="선택된 행정구역"
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
                <p className="truncate text-sm text-white">
                  {selectedAdminDisplayName ?? selectedAdminCode}
                </p>
                <button
                  type="button"
                  aria-label="행정구역 선택 해제"
                  onClick={() => {
                    setSelectedAdminCode(null);
                    setSelectedAdminName(null);
                  }}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-base leading-none text-white"
                >
                  ×
                </button>
              </div>
            ) : null}
            {territoryLegend.length > 0 ? (
              <div
                className="pointer-events-auto flex max-h-28 w-48 flex-col gap-0.5 overflow-y-auto rounded-2xl border-2 border-[#35200f] bg-[#3c2411d9] px-2.5 py-1.5"
                aria-label="영토 범례"
              >
                {territoryLegend.map((entry) => (
                  <div key={entry.colorKey} className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-3 w-3 shrink-0 rounded-sm"
                      style={{
                        backgroundColor: territoryOwnerColor(entry.colorKey),
                        boxShadow: TERRITORY_RELATION_STROKE[entry.relation]
                          ? `0 0 0 1.5px ${TERRITORY_RELATION_STROKE[entry.relation]}`
                          : undefined,
                      }}
                    />
                    <span className="min-w-0 truncate text-sm text-[#fff1d0]">{entry.label}</span>
                    {TERRITORY_RELATION_LABEL[entry.relation] ? (
                      <span
                        className="shrink-0 rounded-md px-1 text-[13px] leading-tight text-black"
                        style={{ backgroundColor: TERRITORY_RELATION_STROKE[entry.relation] ?? "#ddd" }}
                      >
                        {TERRITORY_RELATION_LABEL[entry.relation]}
                      </span>
                    ) : null}
                    <span className="ml-auto text-sm tabular-nums text-[#ffd9a0]">
                      {entry.count}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      <div data-map-panel="controls" className="pointer-events-none absolute top-3 right-2 z-[1200]">
        <div className="relative grid gap-2">
          <button
            type="button"
            onClick={() => {
              if (isHeadingUpMode) {
                setIsHeadingUpMode(false);
              } else {
                enableHeadingUpMode();
              }
            }}
className="gx-round pointer-events-auto"
            aria-label={isHeadingUpMode ? "북쪽 고정 모드로 전환" : "진행방향 고정 모드로 전환"}
            title={isHeadingUpMode ? "진행방향 고정 모드: 켜짐" : "북쪽 고정 모드: 켜짐"}
          >
            <span
              className="pointer-events-none absolute text-sm leading-none text-[#ff8f73] [text-shadow:0_1px_2px_#000]"
              style={{ transform: `rotate(${mapVisualRotationDeg.toFixed(2)}deg) translateY(-17px)` }}
            >
              N
            </span>
            {compassIconDataUrl ? (
              <img
                src={compassIconDataUrl}
                alt="나침반"
                className="h-8 w-8 object-contain"
                style={{ transform: `rotate(${mapVisualRotationDeg.toFixed(2)}deg)` }}
              />
            ) : (
              <span className="text-xs font-black leading-none text-emerald-200">◎</span>
            )}
          </button>

          <button type="button" aria-label="지도 확대" onClick={handleZoomIn} className="gx-round pointer-events-auto"><Plus aria-hidden="true" size={30} strokeWidth={3.5} /></button>
          <button type="button" aria-label="지도 축소" onClick={handleZoomOut} className="gx-round pointer-events-auto"><Minus aria-hidden="true" size={30} strokeWidth={3.5} /></button>
          <button type="button" aria-label="설정" onClick={() => openDialog({ kind: "settings" })} className="gx-round pointer-events-auto"><Settings aria-hidden="true" size={28} /></button>
        </div>
      </div>

      {walkableLoading && territoryEnabled ? (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-[1250] -translate-x-1/2 -translate-y-1/2">
          <div className="gx-panel-dark flex items-center gap-2 px-4 py-2 text-base">
            <Footprints aria-hidden="true" size={24} className="gx-bob text-[#ffd166]" />
            길 여는 중{walkablePending ? ` ${walkablePending.done}/${walkablePending.total}` : "…"}
          </div>
        </div>
      ) : null}

      {!territoryEnabled ? (
      <div className="pointer-events-none absolute bottom-0 left-0 right-0 z-[1000]">
        <div
          ref={bottomToolbarRef}
          className="pointer-events-auto relative flex w-full justify-center border-t border-indigo-900/50 px-4 py-1"
        >
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(99,102,241,0.55),rgba(49,46,129,0.85)_80%,rgba(49,46,129,1))]" />
          <div className="relative flex items-center gap-6">
            <button
              type="button"
              onClick={() => {
                void handleExit();
              }}
              className="relative h-14 w-14 shrink-0 rounded-lg border border-white/20 bg-white/10 backdrop-blur-md shadow-lg shadow-indigo-900/30 active:translate-y-0.5"
            >
              <img src="/exit_icon.png" alt="나가기" className="h-full w-full rounded-lg object-contain px-1 pt-[2px] pb-4" />
              <span className="absolute inset-x-0 bottom-1 text-center text-[13px] leading-none text-white drop-shadow-md">나가기</span>
            </button>
          </div>
        </div>
      </div>
      ) : null}

      {showSettingsModal ? (
        <div data-map-panel="settings" className="pointer-events-auto fixed inset-0 z-[2100] bg-white">
          <div className="mx-auto flex h-full w-full max-w-xl flex-col px-4 py-3">
            <header className="gx-title">
              <Settings aria-hidden="true" size={32} /><h2>설정</h2>
              <CloseButton label="설정 닫기" onClick={() => closeDialog("settings")} />
            </header>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pb-10">
              <section>
                <h3 className="mb-2 text-lg">내 영주</h3>
                <div className="grid grid-cols-3 gap-2">
                  {(["고구려", "백제", "신라"] as const).flatMap((kingdom) => LORDS.filter((lord) => lord.kingdom === kingdom)).map((lord) => (
                    <button key={lord.id} type="button" aria-pressed={selectedCharacter === lord.id} onClick={() => setSelectedCharacter(lord.id)}
                      className="gx-card relative grid justify-items-center px-1 pt-1 pb-1.5 text-center">
                      <img src={lordImage(lord.id)} alt="" width={76} height={76} className="size-[76px]" />
                      <span className="text-base leading-tight">{lord.name}</span>
                      <span className="text-[13px] leading-tight text-[#7a5a34]">{lord.kingdom}</span>
                      {selectedCharacter === lord.id && <Check aria-hidden="true" size={24} strokeWidth={4} className="absolute top-1 right-1 text-[#2f8a1c]" />}
                    </button>
                  ))}
                </div>
              </section>

              {territoryEnabled ? <AlertSwitch /> : null}
              {territoryEnabled ? (
                <button type="button" className="gx-card flex w-full items-center gap-3 px-3 py-3 text-left text-base"
                  onClick={() => {
                    if (dialog) openDialog({ kind: "start", parent: dialog });
                  }}>
                  <Flag aria-hidden="true" size={30} className="text-[#c53a28]" />
                  <span className="min-w-0 flex-1">시작 동네<span className="block truncate text-sm text-[#7a5a34]">{territoryStart ? `${territoryStart.sigungu} ${territoryStart.dong}` : "미설정"}</span></span>
                  <ChevronRight aria-hidden="true" size={26} />
                </button>
              ) : null}

              <details className="gx-card px-3 py-2 text-base">
                <summary className="cursor-pointer py-1">행정구역 표시</summary>
                <div className="space-y-3 py-2">
                {territoryEnabled ? null : (
                  <label className="flex items-center justify-between">
                    <span>지도에 보이기</span>
                    <input type="checkbox" checked={showAdminBoundaries} onChange={(e) => setShowAdminBoundaries(e.target.checked)} className="size-6 accent-[#58b02c]" />
                  </label>
                )}
                {territoryEnabled || showAdminBoundaries ? (
                  <>
                    <label className="flex cursor-pointer items-center justify-between">
                      <span>
                        보는 곳에 맞춰 전환{adminAutoCountry && adminCountry ? ` (${adminCountry})` : ""}
                      </span>
                      <input
                        type="checkbox"
                        checked={adminAutoCountry}
                        onChange={(e) => setAdminAutoCountry(e.target.checked)}
                        className="size-6 accent-[#58b02c]"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={adminCountry}
                        disabled={adminAutoCountry}
                        onChange={(e) => {
                          setAdminCountry(e.target.value);
                          setSelectedAdminCode(null);
                          setSelectedAdminName(null);
                        }}
                        className="min-h-11 rounded-xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base disabled:opacity-50"
                      >
                        {SUPPORTED_COUNTRIES.map((iso) => (
                          <option key={iso} value={iso}>
                            {iso}
                          </option>
                        ))}
                      </select>
                      <select
                        value={adminLevel}
                        onChange={(e) => {
                          setAdminLevel(e.target.value as AdminLevel);
                          setSelectedAdminCode(null);
                          setSelectedAdminName(null);
                        }}
                        className="min-h-11 rounded-xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base"
                      >
                        {(["country", "sido", "sigungu", "dong"] as AdminLevel[]).map((lv) => (
                          <option key={lv} value={lv}>
                            {ADMIN_LEVEL_LABEL[lv]}
                          </option>
                        ))}
                      </select>
                    </div>
                    {adminLoading ? <p>불러오는 중…</p> : null}
                    {selectedAdminName ? <p>선택: {selectedAdminName}</p> : null}
                  </>
                ) : null}
                </div>
              </details>

              <details className="gx-card px-3 py-2 text-base">
                <summary className="cursor-pointer py-1">계정 정보</summary>
                <dl className="space-y-1 py-2 text-sm">
                  <div><dt className="text-[#7a5a34]">로그인 계정</dt><dd className="break-all">{accountLabel}</dd></div>
                </dl>
                <AccountDeletion nickname={playerNickname?.trim() ?? ""} />
              </details>
            </div>
          </div>
        </div>
      ) : null}
      {territoryEnabled && startRestored && (!territoryStart || startPickerOpen) ? (
        <TerritoryStartPicker
          required={!territoryStart}
          initial={territoryStart}
          onPick={(start) => {
            milestone("town");
            try {
              writeTerritoryStart(locationCacheKey, start);
            } catch {}
            setTerritoryStart(start);
            setDialog((current) => current?.kind === "start" ? null : current);
          }}
          onClose={() => closeDialog("start")}
        />
      ) : null}
      <AutoBattleHost
        lordId={selectedCharacter}
        enabled={territoryEnabled}
        outlawRequest={outlawBattleRequest}
        onOutlawRequestDone={clearOutlawBattleRequest}
        castleRequest={castleBattleRequest}
        onCastleRequestDone={clearCastleBattleRequest}
        onSiegeMarch={setSiegeMarch}
        onReleased={(ids, lordBase) => {
          // 출전하려고 주둔을 풀었다: 영주는 성 앞에 선다 (부대는 지도 갱신 때 따라온다)
          if (!ids.includes("lord")) return;
          setLordGarrisonCastle(null);
          if (lordBase) {
            try {
              window.localStorage.setItem(LORD_BASE_STORAGE_KEY, JSON.stringify(lordBase));
            } catch {
              // 무시
            }
            setPlayerManualBase(lordBase);
          }
        }}
      />
      {territoryEnabled ? (
        <TerritoryUI
          firstLord={battleWins === null ? null : battleWins === 0}
          guideKey={JSON.stringify([missionKey, locationCacheKey])}
          council={council}
          selectedCharacter={selectedCharacter}
          playerNickname={playerLabel}
          castleKey={territoryCastleKey}
          dialog={dialog}
          openDialog={openDialog}
          closeDialog={closeDialog}
          castlePoints={castlePoints}
          castleBlocks={castleBlocks}
          myLocation={playerLocation}
          getMapCenter={getTerritoryCenter}
          getPlayerLocation={getPlayerLocation}
          isLocationVisible={isTerritoryVisible}
          army={army}
          onArmyChange={setArmy}
          onUnitMarks={setUnitMarks}
          workerCity={cityForMap}
          onReinforce={startReinforcement}
          onVisibleWorkers={setVisibleWorkers}
          onFleets={setFleets}
          panToLocation={panTerritoryTo}
          revealAbovePanel={revealAbovePanel}
          onMapDrag={onMapDrag}
          territoryStart={territoryStart}
          ownedCastleKeys={finishedCastleKeys}
          territories={ownTerritories}
          playerSides={playerSides}
          onAllyCastle={(nationId) => {
            const castle = territoryCastles.find((c) => c.nationId === nationId && !c.building);
            const point = castle && castlePoints.find((p) => p.eventKey === castle.castleKey);
            if (!point) return;
            panTerritoryTo(point.lat, point.lon);
            openCastle(point.eventKey);
          }}
          joinRequestCastle={joinRequestCastle}
          joinableCastleKeys={joinableCastleKeys}
          castleNames={castleNameMap}
          unitMarkerSelection={unitMarkerSelection}
          onUnitMarkerSelectionHandled={clearUnitMarkerSelection}
          targetMarkerUrl={territoryTargetMarkerUrl}
          onMovePath={setUnitMovePath}
          onMoveDestination={setUnitMoveDestination}
          onMoveTargetCenter={setMoveTargetCenter}
          onMoveAimOrigin={setMoveAimOrigin}
          findTrackTargetAtCenter={findTrackTargetAtCenter}
          getTrackTargetPosition={getTrackTargetPosition}
          attackApproach={attackApproach}
          onAttackApproachHandled={clearAttackApproach}
          siegeMarch={siegeMarch}
          onSiegeMarchHandled={clearSiegeMarch}
          onLordSelectedChange={setLordSelected}
          onCastleBattle={(castleKey, name, defenders) =>
            openDialog({ kind: "castleFormation", parent: dialog?.kind === "castle" ? dialog : undefined, request: { target: { type: "castle", castleKey, name, defenders, image: castleSheetImage(townOf(castleKey) ?? castleKindMap.get(castleKey)?.kind), at: castlePoints.find((c) => c.eventKey === castleKey), lordAt: getPlayerLocation() }, nonce: Date.now() } })
          }
          choosingStart={!territoryStart}
          dongCode={selectedAdminCode}
          playerDongCode={playerDongCode}
          wildSeeds={wildSeeds}
          onExit={() => void handleExit()}
          lordGarrisonCastle={lordGarrisonCastle}
          onLordGarrisonChange={setLordGarrisonCastle}
          lordMoveTarget={playerMoveTarget}
          onLordMoveOrder={(target) => {
            try {
              window.localStorage.setItem(LORD_ORDER_STORAGE_KEY, JSON.stringify(target));
            } catch {
              // 무시
            }
            setPlayerManualBase(null);
            setPlayerMoveTarget(target);
          }}
          onLordMoveStop={() => {
            setPlayerMoveTarget((current) => {
              if (current) {
                const pos = positionAtMoveTarget(current, Date.now());
                if (Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
                  try {
                    window.localStorage.setItem(LORD_BASE_STORAGE_KEY, JSON.stringify({ lat: pos.lat, lon: pos.lon }));
                  } catch {
                    // 무시
                  }
                  setPlayerManualBase({ lat: pos.lat, lon: pos.lon });
                }
              }
              try {
                window.localStorage.removeItem(LORD_ORDER_STORAGE_KEY);
              } catch {
                // 무시
              }
              return null;
            });
          }}
          onLordSetBase={(pos) => {
            try {
              window.localStorage.setItem(LORD_BASE_STORAGE_KEY, JSON.stringify({ lat: pos.lat, lon: pos.lon }));
            } catch {
              // 무시
            }
            setPlayerManualBase({ lat: pos.lat, lon: pos.lon });
          }}
          placingCastle={castlePlacement !== null}
          fortressCount={fortressCount}
          onStartPlacement={(draft) => {
            closeMarkerPanel();
            // 자리마다 어느 동인지 확인해야 한다
            setShowAdminBoundaries(true);
            setAdminLevel("dong");
            const map = mapInstanceRef.current;
            const center = getTerritoryCenter();
            if (map && center) {
              const at = !draft.home && home && cityDistanceM(home, center) > GATHER_MAX_DISTANCE_M ? home : center;
              // 확대한 채로는 둘레의 길과 다른 성이 보이지 않는다
              map.setView([at.lat, at.lon], Math.min(map.getZoom(), draft.home ? 16 : 15));
            }
            setCastlePlacement({ ...draft, site: null, problem: null });
          }}
          placementNotice={placementNotice}
        />
      ) : null}
      {castlePlacement && !castlePlacement.site ? (
        <CastlePlacementGhost src={placementImage} size={buildingMarkerPx(castlePlacement.home ? "lord" : "noble")} />
      ) : null}
      {castlePlacement ? (
        <section aria-label={castlePlacement.home ? "성 자리 고르기" : "요새 자리 고르기"} className="gx-panel fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-[1250] mx-auto max-w-md p-3">
          <div className="flex items-center gap-3">
            <UiImage src={placementImage} size={68} className={castlePlacement.site ? "" : "gx-bob"} />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-xl text-[#5a3110]">{castlePlacement.name}</h2>
              {/* 판정이 바뀌어도 창 높이가 그대로여야 누른 자리를 가리지 않는다 */}
              <p role="status" className={cn("flex min-h-12 items-center gap-1 break-keep text-base leading-6", castlePlacement.problem && "text-[#b3401f]")}>
                {!castlePlacement.site ? (castlePlacement.home ? "노란 테두리 동네의 길가를 누르세요" : "길가에 세울 자리를 누르세요")
                  : castlePlacement.problem === "" ? "자리를 살피는 중…"
                  : castlePlacement.problem ?? (castlePlacement.home || !cityForMap?.home ? "영주가 가서 세웁니다" : <>
                    <House aria-label="영주성에서" size={20} />{formatEdgeIndicatorDistance(cityDistanceM(cityForMap.home, castlePlacement.site))}
                    <Clock aria-label="완공까지" size={20} className="ml-2" />약 {Math.ceil(cityDistanceM(cityForMap.home, castlePlacement.site) / workerSpeedMps(cityForMap.state) / 60 * 1.3 + fortressMs(fortressCount) / 60_000)}분
                  </>)}
              </p>
            </div>
            <CloseButton label="취소" onClick={() => setCastlePlacement(null)} disabled={placementBusy} className="self-start" />
          </div>
          <GameButton size="lg" shine className="mt-3 w-full" disabled={!castlePlacement.site || castlePlacement.problem !== null || placementBusy} onClick={() => void confirmCastlePlacement()}>
            {castlePlacement.home ? <Hammer aria-hidden="true" size={26} /> : <Footprints aria-hidden="true" size={26} />}
            {placementBusy ? "명령 중…" : castlePlacement.home ? "여기에 세우기" : "일꾼 보내기"}
          </GameButton>
        </section>
      ) : null}
      {foundedHome !== null && (
        <GameResultPanel outcome="castle" title="성 완성!" subject={foundedHome} image={CASTLE_IMAGE_BY_KIND.lord}
          onDismiss={() => setFoundedHome(null)}
          actions={<button type="button" onClick={() => setFoundedHome(null)}>지도로</button>}>
          <p>성문이 열렸습니다!</p>
        </GameResultPanel>
      )}
    </section>
  );
}
