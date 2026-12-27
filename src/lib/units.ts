import { MAP_MOVEMENT_SPEED_MULTIPLIER, UNIT_SPEED_MPS } from "@/lib/map-movement";
import { createRouteSampler } from "@/lib/route-sampler";

import type { CastleClass } from "@/lib/territory";

/** units 전용 하버사인 (territory.ts와 순환 import 방지). */
function distM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

// ---------------------------------------------------------------------------
// 부대 (MissionUser.data.units JSON; legacy data.servants is still supported)
// ---------------------------------------------------------------------------

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type UnitState = "training" | "field" | "garrisoned" | "dead";

export interface UnitHQ {
  lat: number;
  lon: number;
}

export interface HomeSite {
  name: string;
  dong: string;
  lat: number;
  lon: number;
}

/** 이동 중에 배나 역마차를 타는 구간. 거리는 출발지부터 이동 경로를 따라 잰 값(m), 시각은 ms. */
export interface FerryRide {
  ship: string;
  from: string;
  to: string;
  startM: number;
  endM: number;
  /** 항구에 닿는 시각. 여기서 departAt까지 배를 기다린다. */
  dockAt: number;
  departAt: number;
  arriveAt: number;
  /** 역마차면 지나는 역마다 [거리, 시각]. 배에는 없다. */
  stops?: Array<[m: number, at: number]>;
  /** 이 편을 타려고 낸 운임 (금). 떠날 때 모두 내고, 타기 전에 그만두면 돌려받는다. */
  fare?: number;
}

/** 낸 운임의 합 */
export const totalFare = (rides: readonly Pick<FerryRide, "fare">[] | undefined): number => (rides ?? []).reduce((sum, ride) => sum + (ride.fare ?? 0), 0);
/** 아직 타지 않은 편에 낸 운임. 이동을 그만두거나 바꾸면 돌려준다. */
export const unusedFare = (rides: readonly Pick<FerryRide, "fare" | "departAt">[] | undefined, now: number): number => totalFare(rides?.filter((ride) => ride.departAt > now));

/** 진행 중인 이동 지시 (서버 저장, 새로고침·타인 화면에서도 이어진다).
 *  path: 목적지 설정 시 확정된 전체 행군 경로. 서버는 위치를 틱으로 전진시키지 않고
 *  positionAtMoveTarget()으로 시각 기준 결정적 위치를 계산한다 (서버 권위).
 *  구 주문서(path 없음)는 via 경유점 직선 보간으로 fallback한다. */
export interface UnitMoveTarget {
  returnCastleKey?: string;
  /** 전투에서 져서 돌아가는 행군. 도착할 때까지 다른 명령을 받지 않는다. */
  defeated?: true;
  /** 영주 전용(화면에서만 쓴다): 도착하면 이 자리에 본거지 영주성을 세운다. */
  buildHome?: HomeSite;
  fromLat: number;
  fromLon: number;
  lat: number;
  lon: number;
  startedAt: number;
  endsAt: number;
  via: Array<{ lat: number; lon: number }> | null;
  path: Array<{ lat: number; lon: number }> | null;
  rides?: FerryRide[];
}

export interface Unit {
  id: string;
  name: string;
  lat: number;
  lon: number;
  state: UnitState;
  hq: UnitHQ;
  castleKey: string | null;
  reviveAt: number | null;
  lastMoveAt: number;
  trainingCompleteAt?: number | null;
  moveTarget: UnitMoveTarget | null;
  /** 전투 패배 부상 해제 시각(ms). 이 시각 전에는 전투 지휘관으로 나설 수 없다. */
  injuredUntil?: number | null;
  /** 군선에 타고 있으면 그 배를 만든 항구 */
  ship?: string | null;
}

interface UnitRecord {
  id: unknown;
  name: unknown;
  lat: unknown;
  lon: unknown;
  state: unknown;
  hq: unknown;
  castleKey: unknown;
  reviveAt: unknown;
  lastMoveAt: unknown;
  trainingCompleteAt: unknown;
  moveTarget: unknown;
  injuredUntil?: unknown;
  ship?: unknown;
}

export const UNIT_RECALL_RADIUS_M = 3000;
export { UNIT_SPEED_MPS };
export const UNIT_IDLE_STOP_MIN = 10;

export const UNIT_CAP_BY_CLASS: Record<CastleClass, number> = {
  slave: 0,
  commoner: 1,
  knight: 2,
  noble: 3,
  lord: 5,
};

export interface ArmyCount {
  unitsAlive: number;
  unitCap: number;
}

/** 영주는 항상 한 부대를 지휘한다. 계급별 훈련 한도는 추가 부하에게 적용한다. */
export function armyCount(servantsAlive: number, servantCap: number): ArmyCount {
  return {
    unitsAlive: 1 + servantsAlive,
    unitCap: 1 + servantCap,
  };
}

/** 본체 최근 7일 최고점 대비 부대 전투력 비율 */
export const UNIT_POWER_BY_CLASS: Record<CastleClass, number> = {
  slave: 0,
  commoner: 0.3,
  knight: 0.4,
  noble: 0.5,
  lord: 0.5,
};

export const UNIT_GARRISON_CAP_PER_CASTLE = 6;
export const CASTLE_DEFENDER_CAP = 3;
export const UNIT_GARRISON_DEFENSE_EACH = 2;
export const UNIT_REVIVE_HOURS = 24;
export const UNIT_REVIVE_PAID_COST = 100;
export const UNIT_TRAINING_DURATION_MS = 30 * 60 * 1000;

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function normalizeMoveTarget(v: unknown): UnitMoveTarget | null {
  if (typeof v !== "object" || v === null) {
    return null;
  }
  const r = v as Record<string, unknown>;
  if (
    !isFiniteNumber(r.fromLat) ||
    !isFiniteNumber(r.fromLon) ||
    !isFiniteNumber(r.lat) ||
    !isFiniteNumber(r.lon) ||
    !isFiniteNumber(r.startedAt) ||
    !isFiniteNumber(r.endsAt)
  ) {
    return null;
  }
  const via = Array.isArray(r.via)
    ? r.via
        .filter(
          (point: unknown): point is { lat: number; lon: number } =>
            typeof point === "object" &&
            point !== null &&
            isFiniteNumber((point as { lat?: unknown }).lat) &&
            isFiniteNumber((point as { lon?: unknown }).lon),
        )
        .slice(0, 200)
        .map((point) => ({ lat: point.lat, lon: point.lon }))
    : null;
  // 확정 행군 경로 (신 주문서). 점 개수 상한은 등록할 때와 같은 5000.
  const path = Array.isArray(r.path)
    ? r.path
        .filter(
          (point: unknown): point is { lat: number; lon: number } =>
            typeof point === "object" &&
            point !== null &&
            isFiniteNumber((point as { lat?: unknown }).lat) &&
            isFiniteNumber((point as { lon?: unknown }).lon),
        )
        .slice(0, 5000)
        .map((point) => ({ lat: point.lat, lon: point.lon }))
    : null;
  return {
    ...(typeof r.returnCastleKey === "string" ? { returnCastleKey: r.returnCastleKey } : {}),
    ...(r.defeated === true ? { defeated: true as const } : {}),
    fromLat: r.fromLat,
    fromLon: r.fromLon,
    lat: r.lat,
    lon: r.lon,
    startedAt: r.startedAt,
    endsAt: r.endsAt,
    via,
    path: path && path.length > 0 ? path : null,
    ...(Array.isArray(r.rides) && r.rides.length > 0 && r.rides.every(isFerryRide) ? { rides: r.rides } : {}),
  };
}

export function isFerryRide(v: unknown): v is FerryRide {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return [r.ship, r.from, r.to].every((name) => typeof name === "string") &&
    [r.startM, r.endM, r.dockAt, r.departAt, r.arriveAt].every(isFiniteNumber) &&
    (r.fare === undefined || isFiniteNumber(r.fare)) &&
    (r.stops === undefined || (Array.isArray(r.stops) && r.stops.every((stop) => Array.isArray(stop) && stop.length === 2 && stop.every(isFiniteNumber))));
}

function isValidUnit(v: unknown): v is UnitRecord {
  if (typeof v !== "object" || v === null) {
    return false;
  }
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.name === "string" &&
    isFiniteNumber(r.lat) &&
    isFiniteNumber(r.lon) &&
    (r.state === "training" || r.state === "field" || r.state === "garrisoned" || r.state === "dead") &&
    typeof r.hq === "object" &&
    r.hq !== null &&
    isFiniteNumber((r.hq as Record<string, unknown>).lat) &&
    isFiniteNumber((r.hq as Record<string, unknown>).lon) &&
    isFiniteNumber(r.lastMoveAt)
  );
}

export function loadUnits(data: unknown): Unit[] {
  if (typeof data !== "object" || data === null) {
    return [];
  }
  const dataRecord = data as Record<string, unknown>;
  return readUnits(Array.isArray(dataRecord.units) ? dataRecord.units : dataRecord.servants);
}

// 부대가 타지 않은 채 바다에 나와 있는 군선 (MissionUser.data.warships). 모양과 이동은 부대와 같지만
// 정원·전투·주둔에 섞이지 않게 따로 둔다. ship은 배를 만든 항구, 부대가 타면 여기서 빠지고 부대의 ship이 된다.
const WARSHIP_ID_PREFIX = "ship-";
export const isWarshipId = (id: string | null): boolean => id?.startsWith(WARSHIP_ID_PREFIX) ?? false;

export const makeWarship = (harborKey: string, at: UnitHQ, now: number): Unit => ({
  id: makeUnitId().replace("s-", WARSHIP_ID_PREFIX), name: "군선", lat: at.lat, lon: at.lon, state: "field", hq: { lat: at.lat, lon: at.lon },
  castleKey: null, reviveAt: null, lastMoveAt: now, moveTarget: null, ship: harborKey,
});

/** 이동이 끝난 배는 도착한 자리에 세우고, 떠나온 항구로 귀환한 배는 항구에 정박한 것이라 뺀다. */
export function loadWarships(data: unknown, now: number): Unit[] {
  const raw = data && typeof data === "object" && "warships" in data ? data.warships : null;
  return readUnits(raw).flatMap((ship) => {
    const order = ship.moveTarget;
    if (!order || order.endsAt > now) return [ship];
    return order.returnCastleKey === ship.ship ? [] : [{ ...ship, lat: order.lat, lon: order.lon, lastMoveAt: order.endsAt, moveTarget: null }];
  });
}

export const withWarships = (data: unknown, warships: Unit[]): { [key: string]: JsonValue } =>
  ({ ...(data as { [key: string]: JsonValue }), warships: warships as unknown as JsonValue });

/** 접속하지 않은 사이 군선을 잃은 소식 (MissionUser.data.shipLosses). 최근 10건만 둔다. */
export interface ShipLoss { at: number; message: string }

export function loadShipLosses(data: unknown): ShipLoss[] {
  const raw = data && typeof data === "object" && "shipLosses" in data ? data.shipLosses : null;
  return Array.isArray(raw) ? raw.filter((loss): loss is ShipLoss => isFiniteNumber(loss?.at) && typeof loss.message === "string") : [];
}

export const withShipLosses = (data: unknown, losses: ShipLoss[]): { [key: string]: JsonValue } =>
  ({ ...(data as { [key: string]: JsonValue }), shipLosses: [...loadShipLosses(data), ...losses].slice(-10) as unknown as JsonValue });

function readUnits(raw: unknown): Unit[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(isValidUnit).map((s): Unit => {
    return {
      id: s.id as string,
      name: s.name as string,
      lat: s.lat as number,
      lon: s.lon as number,
      state: s.state as Unit["state"],
      hq: s.hq as UnitHQ,
      castleKey: typeof s.castleKey === "string" ? s.castleKey : null,
      reviveAt: isFiniteNumber(s.reviveAt) ? s.reviveAt : null,
      lastMoveAt: s.lastMoveAt as number,
      trainingCompleteAt: isFiniteNumber(s.trainingCompleteAt) ? s.trainingCompleteAt : null,
      moveTarget: normalizeMoveTarget(s.moveTarget),
      injuredUntil: isFiniteNumber(s.injuredUntil) ? s.injuredUntil : null,
      ship: typeof s.ship === "string" ? s.ship : null,
    };
  });
}

/** 전투 패배로 부상 중인지 (injuredUntil 이 지나면 자동 회복). */
export function isUnitInjured(unit: Pick<Unit, "injuredUntil">, now: number): boolean {
  return typeof unit.injuredUntil === "number" && unit.injuredUntil > now;
}

export function lordGarrisonCastle(data: unknown): string | null {
  const key = data && typeof data === "object" && "lordGarrisonCastle" in data && data.lordGarrisonCastle;
  return typeof key === "string" && key.length > 0 ? key : null;
}

export function stationedCommanderIds(units: Pick<Unit, "id" | "state" | "castleKey">[], lordCastle: string | null, castleKey: string): string[] {
  const officers = units.filter(unit => unit.state === "garrisoned" && unit.castleKey === castleKey).map(unit => unit.id);
  return lordCastle === castleKey ? ["lord", ...officers] : officers;
}

export function castleDefenderIds(stationed: string[], assigned?: string[] | null): string[] {
  // 기존 성은 이미 주둔한 지휘관을 수비대로 승계한다. 빈 명단은 명시적인 전원 대기다.
  return [...new Set((assigned ?? stationed).filter(id => stationed.includes(id)))].slice(0, CASTLE_DEFENDER_CAP);
}

export function withUnits(
  data: unknown,
  units: Unit[],
): { [key: string]: JsonValue } {
  const base: { [key: string]: JsonValue } =
    typeof data === "object" && data !== null && !Array.isArray(data)
      ? { ...(data as { [key: string]: JsonValue }) }
      : {};
  base.units = units as unknown as JsonValue;
  base.servants = units as unknown as JsonValue;
  return base;
}

/** 전투에서 져서 성으로 돌아가야 하는 지휘관 ("lord" 또는 부하 id). 지도가 이 목록을 받아 귀환 행군을 건다. */
export function readPendingReturns(data: unknown): string[] {
  const raw = data && typeof data === "object" && "pendingReturns" in data ? data.pendingReturns : null;
  return Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0))].slice(0, 16) : [];
}

export function withPendingReturns(data: unknown, ids: string[]): { [key: string]: JsonValue } {
  const base: { [key: string]: JsonValue } =
    typeof data === "object" && data !== null && !Array.isArray(data)
      ? { ...(data as { [key: string]: JsonValue }) }
      : {};
  const list = [...new Set(ids)].slice(0, 16);
  if (list.length) base.pendingReturns = list;
  else delete base.pendingReturns;
  return base;
}

/** 진 영주가 성에 도착할 시각(ms). 영주 행군은 지도가 들고 있어, 서버에는 이 시각만 남긴다. */
export function readLordReturnUntil(data: unknown): number | null {
  const until = data && typeof data === "object" && "lordReturnUntil" in data ? data.lordReturnUntil : null;
  return isFiniteNumber(until) ? until : null;
}

/** 영주가 운임을 내고 떠난 이동 전체. 배나 역마차에 탄 영주의 위치를 서버가 확인할 때 쓴다. */
export function readLordVoyage(data: unknown): UnitMoveTarget | null {
  return data && typeof data === "object" && "lordVoyage" in data ? normalizeMoveTarget(data.lordVoyage) : null;
}

/** 전투에서 져서 성으로 돌아가는 중인지 ("lord" 또는 부하 id). 이때는 귀환 말고 다른 명령을 받지 않는다. */
export function isDefeatReturning(data: unknown, commanderId: string, now: number): boolean {
  const pending = readPendingReturns(data).includes(commanderId);
  if (commanderId === "lord") {
    return !lordGarrisonCastle(data) && (pending || (readLordReturnUntil(data) ?? 0) > now);
  }
  const unit = loadUnits(data).find((item) => item.id === commanderId);
  return unit?.state === "field" && (pending || unit.moveTarget?.defeated === true);
}

export function makeUnitId(): string {
  const timePart = Date.now().toString(36);
  const randomPart = Math.floor(Math.random() * 36 ** 6).toString(36);
  return `s-${timePart}${randomPart}`.slice(0, 24);
}

export function activeUnits<T extends Pick<Unit, "state">>(units: readonly T[]): T[] {
  return units.filter((s) => s.state !== "dead");
}

// ---------------------------------------------------------------------------
// 서버 권위 위치 계산: 주문 + 시각 → 결정적 위치 (DB 전진 쓰기 불필요)
// ---------------------------------------------------------------------------

/** 주문의 이동 폴리선 (path 우선, 없으면 via 경유점, 그것도 없으면 직선). */
export function movePolyline(target: UnitMoveTarget): Array<{ lat: number; lon: number }> {
  const line: Array<{ lat: number; lon: number }> = [{ lat: target.fromLat, lon: target.fromLon }];
  const mid = target.path && target.path.length > 0 ? target.path : (target.via ?? []);
  for (const p of mid) {
    const last = line[line.length - 1];
    if (last && Math.abs(last.lat - p.lat) < 1e-9 && Math.abs(last.lon - p.lon) < 1e-9) {
      continue;
    }
    line.push({ lat: p.lat, lon: p.lon });
  }
  const last = line[line.length - 1];
  if (!last || Math.abs(last.lat - target.lat) >= 1e-9 || Math.abs(last.lon - target.lon) >= 1e-9) {
    line.push({ lat: target.lat, lon: target.lon });
  }
  return line;
}

/** 배나 역마차를 타고 있는지. 내릴 때까지 멈추거나 다른 명령을 받을 수 없다. */
export const isAboardFerry = (target: Pick<UnitMoveTarget, "rides"> | null | undefined, now: number): boolean =>
  target?.rides?.some((ride) => now >= ride.departAt && now < ride.arriveAt) ?? false;

/** 지금까지 간 비율 (0~1). 걷기·배 기다리기·배 타기마다 빠르기가 다르다. */
function travelledFraction(target: UnitMoveTarget, total: number, now: number): number {
  if (!target.rides?.length) return (now - target.startedAt) / (target.endsAt - target.startedAt);
  const knots = [[target.startedAt, 0], ...target.rides.flatMap((ride) =>
    [[ride.dockAt, ride.startM], [ride.departAt, ride.startM], ...(ride.stops ?? []).map(([m, at]) => [at, m]), [ride.arriveAt, ride.endM]]), [target.endsAt, total]] as Array<[at: number, m: number]>;
  const next = Math.max(1, knots.findIndex(([at]) => at > now));
  const [fromAt, fromM] = knots[next - 1]!;
  const [toAt, toM] = knots[next]!;
  return (fromM + ((toM - fromM) * (now - fromAt)) / Math.max(1, toAt - fromAt)) / Math.max(1, total);
}

const motionSamplers = new WeakMap<UnitMoveTarget, { sample: ReturnType<typeof createRouteSampler>; total: number }>();

/** 주문 시각 기준 위치. now >= endsAt면 목적지. 이동 중이면 {lat, lon, arrived:false}. */
export function positionAtMoveTarget(
  target: UnitMoveTarget,
  now: number,
): { lat: number; lon: number; arrived: boolean } {
  if (now >= target.endsAt) {
    return { lat: target.lat, lon: target.lon, arrived: true };
  }
  if (now <= target.startedAt) {
    return { lat: target.fromLat, lon: target.fromLon, arrived: false };
  }
  let motion = motionSamplers.get(target);
  if (!motion) {
    const line = movePolyline(target);
    if (line.length < 2) return { lat: target.lat, lon: target.lon, arrived: true };
    motion = { sample: createRouteSampler(line, (a, b) => distM(a.lat, a.lon, b.lat, b.lon)), total: movePathLengthM(target) };
    motionSamplers.set(target, motion);
  }
  const pos = motion.sample(travelledFraction(target, motion.total, now));
  return { lat: pos.lat, lon: pos.lon, arrived: false };
}

/** 만료 주문서 정산 (서버 권위). null = 정산 불필요.
 *  path 주문서는 정확히 도착, 구 주문서는 500m 규칙(연장)으로 하위호환. */
export function settleExpiredMoveTarget(
  target: UnitMoveTarget,
  storedLat: number,
  storedLon: number,
  now: number,
): { lat: number; lon: number; lastMoveAt: number; moveTarget: UnitMoveTarget | null } | null {
  if (!target || now < target.endsAt) {
    return null;
  }
  // 길이 없어 직선으로 돌아온 패배 부대도 제시간에 도착한다 (연장하면 끝없이 되풀이된다)
  if (target.defeated || (target.path && target.path.length > 0)) {
    return { lat: target.lat, lon: target.lon, lastMoveAt: now, moveTarget: null };
  }
  const remaining = distM(storedLat, storedLon, target.lat, target.lon);
  if (remaining < 500) {
    return { lat: target.lat, lon: target.lon, lastMoveAt: now, moveTarget: null };
  }
  return {
    lat: storedLat,
    lon: storedLon,
    lastMoveAt: now,
    moveTarget: {
      ...target,
      endsAt: now + Math.max(60_000 / MAP_MOVEMENT_SPEED_MULTIPLIER, (remaining / UNIT_SPEED_MPS) * 1000),
    },
  };
}
/** 경로 길이(m). 주문 검증용 (소요시간 하한 산정). */
export function movePathLengthM(target: Pick<UnitMoveTarget, "fromLat" | "fromLon" | "lat" | "lon" | "via" | "path">): number {
  const line = movePolyline(target as UnitMoveTarget);
  let total = 0;
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1];
    const b = line[i];
    if (!a || !b) continue;
    total += distM(a.lat, a.lon, b.lat, b.lon);
  }
  return total;
}
