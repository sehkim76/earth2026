// 영주성 내정 서버 연결부. 서버 전용.
// 잠금: city:<userId> (성 상태만 다룬다). 다른 사용자 잠금과 함께 잡을 땐 사용자 잠금 → city 순서.

import { acquirePgLock } from "@/lib/pg-advisory-lock";
import { Prisma } from "@/generated/prisma/client";
import prisma from "@/lib/prismadb";
import { availableGold, finishGoldReservation, bankNodeById, loadBankStock, lockBankMine, releaseGold, reserveGold, saveBankStock } from "@/lib/bank-mines";
import { cityTestTasks, type CityTestAction } from "@/lib/city-test-tasks";
import { nodeById } from "@/lib/resource-nodes";
import { castleAtDestination, stopAtCastle } from "@/lib/castle-blocks";
import { isForeignLand, loadCastleBlocks } from "@/lib/castle-blocks-server";
import { HARBOR_BY_KEY } from "@/lib/harbors";
import { townOf } from "@/lib/towns";
import { SHIP_SPEED_MPS } from "@/lib/map-movement";
import { findFishingSpot, findSeaPath } from "@/lib/sea-route";
import { voyageTimeFactor } from "@/lib/sea-weather";
import { loadSeaWeather } from "@/lib/sea-weather-server";
import { findServerRoute } from "@/lib/server-graph";
import { confirmDong } from "@/lib/server-walkable";
import { listCommanders, readCommanders, toJsonObject } from "@/lib/battle-server";
import { levelFromXp, type CommanderListItem } from "@/lib/battle";
import { placeAt, type BattlePlace } from "@/lib/mass-battle/terrain";
import { loadUnits, positionAtMoveTarget } from "@/lib/units";
import {
  buildingDef,
  MAX_BUILDING_LEVEL,
  MAX_TECH_LEVEL,
  TECH_BY_KEY,
  TROOP_COST,
  TROOP_KINDS,
  TROOP_LABEL,
  buildingsOf,
  canPayNonGold,
  castleSiteProblem,
  fortressCost,
  fortressLimitProblem,
  fortressMs,
  GATHER_MAX_DISTANCE_M,
  isBuildingFortress,
  chiCost,
  chiLimit,
  chiMs,
  repairCost,
  wallDamagePct,
  type CastleDamage,
  commanderTroopCap,
  STORED_KINDS,
  RESOURCE_LABEL,
  tradeLoad,
  departVoyage,
  type ResourceKind,
  distanceM,
  emptyTroops,
  availableGatherWorkers,
  type GatherWorker,
  workerInventory,
  workerPath,
  gatherLoad,
  gatherPhase,
  type GatherJob,
  workerCargo,
  gatherParties,
  gatherRatePerSec,
  multiplyCost,
  newCityState,
  type ResourceNode,
  nodeEpoch,
  parseCityState,
  parseTownCity,
  serializeTownCity,
  pathLengthM,
  truncatePath,
  payNonGold,
  researchCost,
  researchMs,
  storageCap,
  settleCity,
  trainBatchMax,
  armyStats,
  LORD_TROOPS_PER_LEVEL,
  troopTotal,
  troopMultipliers,
  troopTrainMs,
  upgradeCost,
  upgradeMs,
  workerSpeedMps,
  type BuildingKey,
  type CitySiege,
  type CityState,
  SHIP_LABEL,
  shipCost,
  shipLimit,
  shipMs,
  type ShipKind,
  type LordReinforcement,
  type Cost,
  type TechKey,
  type TroopCounts,
  type TroopKind,
  type TroopMultipliers,
} from "@/lib/city";
import {
  clearSiegeGauges,
  createCastle,
  getInfluence,
  loadCastle,
  lockCastleSites,
  parseCastleMeta,
  serializeCastleMeta,
  parseLatLon,
  spendInfluence,
  withNamedLock,
  type Tx,
} from "@/lib/territory";

/** 도로로 잰 최대 편도 거리 */
const GATHER_MAX_ROAD_M = 7000;
/** 도로 경로 양끝이 영주성·자원지에서 벗어나도 되는 거리 (도로 스냅 반경) */
const ROUTE_END_TOLERANCE_M = 500;

/** 경로 솎음 (일직선 위 점 제거, 최대 MAX_ROUTE_POINTS점) — 성 데이터 크기를 줄인다. */
const MAX_ROUTE_POINTS = 300;
function thinRoute(points: ReadonlyArray<{ lat: number; lon: number }>): Array<[number, number]> {
  const pts = points.map((p): [number, number] => [Math.round(p.lat * 1e6) / 1e6, Math.round(p.lon * 1e6) / 1e6]);
  if (pts.length <= 2) return pts;
  const kx = 111320 * Math.cos(((pts[0] as [number, number])[0] * Math.PI) / 180);
  const perp = (p: [number, number], a: [number, number], b: [number, number]): number => {
    const bx = (b[1] - a[1]) * kx;
    const by = (b[0] - a[0]) * 110540;
    const px = (p[1] - a[1]) * kx;
    const py = (p[0] - a[0]) * 110540;
    const len2 = bx * bx + by * by;
    const t = len2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
    return Math.hypot(px - bx * t, py - by * t);
  };
  for (const eps of [2, 5, 10, 20, 40]) {
    const keep = new Set<number>([0, pts.length - 1]);
    const stack: Array<[number, number]> = [[0, pts.length - 1]];
    while (stack.length > 0) {
      const [s, e] = stack.pop() as [number, number];
      let dmax = 0;
      let imax = -1;
      for (let i = s + 1; i < e; i++) {
        const d = perp(pts[i] as [number, number], pts[s] as [number, number], pts[e] as [number, number]);
        if (d > dmax) {
          dmax = d;
          imax = i;
        }
      }
      if (imax !== -1 && dmax > eps) {
        keep.add(imax);
        stack.push([s, imax], [imax, e]);
      }
    }
    const out = pts.filter((_, i) => keep.has(i));
    if (out.length <= MAX_ROUTE_POINTS) return out;
  }
  const step = Math.ceil(pts.length / MAX_ROUTE_POINTS);
  return pts.filter((_, i) => i === 0 || i === pts.length - 1 || i % step === 0);
}

/**
 * 일꾼 파견 전 도로 경로 찾기 (잠금 밖, 수 초 걸릴 수 있다).
 * 무법자·부대와 같은 서버 도로 그래프를 쓴다. 호출 전 setGraphBaseUrl·setRasterBaseUrl 주입 필요.
 */
interface GatherRoute {
  worker: GatherWorker;
  startedAt: number | null;
  homeKey: string;
  path: Array<[number, number]>;
}

async function planGatherRoute(userId: string, missionKey: string, node: ResourceNode, requested?: GatherWorker): Promise<GatherRoute> {
  const now = Date.now();
  const home = await findHomeCastle(prisma, userId, missionKey);
  if (!home) throw new CityError("no_home", 409, "먼저 영주성을 세우세요.");
  const row = await prisma.territoryCity.findUnique({ where: { userId }, select: { data: true } });
  const state = parseCityState(row?.data, now);
  const candidates = availableGatherWorkers(state, now);
  const choices = candidates.map(worker => {
    const job = state.gathers.find(g => g.id === worker.gatherId);
    const from = job ?? home;
    return { worker, job, from, distance: distanceM(from, node) };
  });
  const choice = requested
    ? choices.find(c => c.worker.slot === requested.slot && c.worker.gatherId === requested.gatherId)
    : choices.sort((a, b) => a.distance - b.distance)[0];
  if (!choice) {
    if (requested) throw new CityError("changed", 409, "선택한 일꾼은 현재 채집을 떠날 수 없습니다.");
    throw new CityError("parties", 409, "채집을 보낼 수 있는 대기 일꾼이 없습니다.");
  }
  const dist = distanceM(home, node);
  if (dist > GATHER_MAX_DISTANCE_M) {
    throw new CityError("too_far", 400, `영주성에서 너무 멉니다 (${(dist / 1000).toFixed(1)}km, 최대 ${GATHER_MAX_DISTANCE_M / 1000}km).`);
  }
  const origin = { worker: choice.worker, startedAt: choice.job?.startedAt ?? null, homeKey: home.castleKey };
  // 자원지 바로 옆 도로에서 대기 중이면 같은 도로 정점으로 길을 다시 찾을 필요가 없다.
  if (choice.job && choice.distance <= 25) {
    const at: [number, number] = [choice.from.lat, choice.from.lon];
    return { ...origin, path: [at, at] };
  }
  // 다른 나라 성 바로 옆 자원지는 캐러 들어갈 수 있다 (돌아올 때도 같은 길).
  const result = await findServerRoute(choice.from.lat, choice.from.lon, node.lat, node.lon, await loadCastleBlocks(userId, missionKey));
  if (!result.ok || result.path.length < 2) {
    throw new CityError("no_road", 409, "길이 없거나 다른 나라 성이 막고 있습니다.");
  }
  return { ...origin, path: thinRoute(result.path) };
}

export class CityError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface HomeCastle {
  castleKey: string;
  name: string;
  lat: number;
  lon: number;
}

/** 현재 소유한 영주성 중 가장 먼저 세운 성. 없으면 null. */
export async function findHomeCastle(db: Tx | typeof prisma, userId: string, missionKey: string): Promise<HomeCastle | null> {
  const client = db as typeof prisma;
  const events = await client.aRMissionEvent.findMany({
    where: { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" }, string_param1: { contains: userId } },
    select: { EventKey: true, string_param1: true },
  });
  const mine = events
    .map((e) => ({ key: e.EventKey ?? "", meta: parseCastleMeta(e.string_param1) }))
    .filter((c) => c.key && c.meta?.kind === "lord" && c.meta.owner === userId)
    .sort((a, b) => String(a.meta?.createdAt ?? "").localeCompare(String(b.meta?.createdAt ?? "")) || a.key.localeCompare(b.key));
  const first = mine[0];
  if (!first) return null;
  const gps = await client.aRMissionGPS.findFirst({
    where: { ARMissionKey: missionKey, EventKey: first.key },
    select: { location: true, locationname: true },
  });
  const pos = parseLatLon(gps?.location ?? "");
  if (!pos) return null;
  return { castleKey: first.key, name: gps?.locationname ?? first.key, lat: pos.lat, lon: pos.lon };
}

function hasStartingArmy(data: unknown): boolean {
  return typeof data === "object" && data !== null && "v" in data && data.v === 2;
}

async function loadCityRow(tx: Tx, userId: string, missionKey: string, now: number): Promise<CityState> {
  const row = await tx.territoryCity.findUnique({ where: { userId }, select: { data: true } });
  if (!row) {
    const state = newCityState(now);
    await tx.territoryCity.create({ data: { userId, missionKey, data: state as unknown as object } });
    return state;
  }
  const state = parseCityState(row.data, now);
  if (!hasStartingArmy(row.data)) {
    const owner = await tx.missionUser.findUniqueOrThrow({ where: { userId }, select: { data: true } });
    const level = levelFromXp(readCommanders(toJsonObject(owner.data)).lord?.xp ?? 0, "lord");
    const troops = state.assigned.lord ?? emptyTroops();
    troops.infantry += Math.max(0, LORD_TROOPS_PER_LEVEL - troopTotal(troops));
    let excess = Math.max(0, troopTotal(troops) - commanderTroopCap(state.buildings.keep, level, "lord"));
    for (const kind of TROOP_KINDS) {
      const transferred = Math.min(troops[kind], excess);
      troops[kind] -= transferred;
      state.reserve[kind] += transferred;
      excess -= transferred;
    }
    state.assigned.lord = troops;
    await saveCityRow(tx, userId, state, now);
  }
  return state;
}

/** 지난 시대 자원지 기록은 지운다 */
function pruneNodeUsed(state: CityState, now: number): void {
  const epoch = nodeEpoch(now);
  for (const id of Object.keys(state.nodeUsed)) {
    if (Number(id.split(":")[2]) !== epoch) delete state.nodeUsed[id];
  }
}

async function saveCityRow(tx: Tx, userId: string, state: CityState, now: number): Promise<void> {
  pruneNodeUsed(state, now);
  // select로 RETURNING을 줄인다 (기본값이면 방금 쓴 성 JSON 전체를 다시 돌려받는다)
  await tx.territoryCity.update({
    where: { userId },
    data: { data: state as unknown as object, updatedAt: new Date(now), ...activeGatherColumns(state) },
    select: { userId: true },
  });
}

/** data.gathers 사본: 다른 플레이어 일꾼 조회(/api/units/visible)는 이 컬럼만 읽는다. */
function activeGatherColumns(state: CityState): { activeGathers: Prisma.InputJsonValue | typeof Prisma.DbNull; gathersUntil: bigint | null } {
  if (!state.gathers.length) return { activeGathers: Prisma.DbNull, gathersUntil: null };
  const until = Math.max(...state.gathers.map(g => g.returnAt));
  return { activeGathers: state.gathers as unknown as Prisma.InputJsonValue, gathersUntil: BigInt(Math.ceil(until)) };
}

/** 생산 누적(자원·금 소수점·정산 시각) 말고 바뀐 것이 있는지. */
function changedBeyondProduction(before: CityState, after: CityState): boolean {
  const shape = (s: CityState): string => JSON.stringify({ ...s, res: null, goldAcc: null, settledAt: null });
  return shape(before) !== shape(after);
}

/**
 * 생산 누적만 저장한다. 금을 지급했을 때만 필요하다: 생산은 정산 구간을 나눠도 결과가 같아서
 * 지급이 없으면 저장을 건너뛰고 다음 정산이 그 구간까지 이어서 계산한다.
 */
async function saveProductionClock(tx: Tx, userId: string, state: CityState): Promise<void> {
  await tx.$executeRaw`
    UPDATE "TerritoryCity"
    SET data = data || jsonb_build_object(
      'res', ${JSON.stringify(state.res)}::jsonb,
      'goldAcc', ${state.goldAcc}::float8,
      'settledAt', ${state.settledAt}::bigint
    )
    WHERE "userId" = ${userId}
  `;
}

/** 창고 한도까지만 적립한다. 이미 한도를 넘긴 금은 줄이지 않는다. */
async function grantGold(tx: Tx, userId: string, amount: number, cap: number): Promise<void> {
  const gain = Math.max(0, Math.trunc(amount));
  if (gain <= 0) return;
  await tx.$executeRaw`
    UPDATE "MissionUser"
    SET score = GREATEST(COALESCE(score, 0), LEAST(${cap}::int, COALESCE(score, 0) + ${gain}::int))
    WHERE "userId" = ${userId}
  `;
}

/** 지휘관 목록 (병력 상한 계산용) */
/** 부하의 병력을 늘릴 수 있는 내 성까지의 거리. 새 부하는 성에서 500m 안의 길에 선다. */
const ASSIGN_REACH_M = 500;

async function commanderList(tx: Tx, userId: string, missionKey: string, now: number): Promise<CommanderListItem[]> {
  const row = await tx.missionUser.findUnique({ where: { userId }, select: { data: true, nickname: true } });
  if (!row) return [];
  const list = listCommanders(toJsonObject(row.data), row.nickname, now);
  const officers = new Map(loadUnits(row.data).map((unit) => [unit.id, unit]));
  if (!officers.size) return list;
  const events = await tx.aRMissionEvent.findMany({
    where: { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" }, string_param1: { contains: userId } },
    select: { EventKey: true, string_param1: true },
  });
  const mine = events.filter((event) => parseCastleMeta(event.string_param1)?.owner === userId).map((event) => event.EventKey ?? "");
  const sites = (await tx.aRMissionGPS.findMany({ where: { ARMissionKey: missionKey, EventKey: { in: mine } }, select: { location: true } }))
    .map((site) => parseLatLon(site.location)).filter((at) => at !== null);
  return list.map((c) => {
    const unit = officers.get(c.id);
    if (!unit) return c;
    const pos = unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : unit;
    return { ...c, far: unit.state === "garrisoned" ? !mine.includes(unit.castleKey ?? "") : !sites.some((at) => distanceM(at, pos) <= ASSIGN_REACH_M) };
  });
}

/** 사라진 지휘관(전사·해산)의 배치 병력은 예비로 돌린다 */
function reconcileAssigned(state: CityState, validIds: Set<string>): void {
  for (const [id, troops] of Object.entries(state.assigned)) {
    if (validIds.has(id)) continue;
    for (const k of TROOP_KINDS) state.reserve[k] += troops[k];
    delete state.assigned[id];
  }
}

/** 본거지 성의 공성 게이지와 내구도 */
async function castleDamage(tx: Tx, missionKey: string, castleKey: string): Promise<CastleDamage> {
  const [castle, siege] = await Promise.all([
    tx.aRMissionEvent.findFirst({ where: { EventKey: castleKey, ARMissionKey: missionKey }, select: { string_param1: true } }),
    tx.territorySiege.aggregate({ where: { missionKey, castleKey }, _max: { gauge: true } }),
  ]);
  const meta = parseCastleMeta(castle?.string_param1);
  return { gauge: siege._max.gauge ?? 0, hp: meta?.hp ?? 1, maxHp: meta?.maxHp ?? 1 };
}

/** 성벽 수리: 모든 공격자의 공성 게이지를 지우고 내구도를 채운다. castle 잠금을 잡은 상태에서 호출. */
async function repairCastle(tx: Tx, missionKey: string, castleKey: string): Promise<void> {
  const castle = await loadCastle(tx, castleKey, missionKey);
  if (!castle) throw new CityError("no_home", 409, "영주성을 찾을 수 없습니다.");
  await clearSiegeGauges(tx, missionKey, castleKey);
  if (castle.meta.hp < castle.meta.maxHp) {
    await tx.aRMissionEvent.updateMany({
      where: { EventKey: castleKey, ARMissionKey: missionKey },
      data: { int_param1: castle.meta.maxHp, string_param1: serializeCastleMeta({ ...castle.meta, hp: castle.meta.maxHp }) },
    });
  }
}

/** 짓고 있는 요새를 바로 완공한다 (테스트 작업용) */
async function finishCastle(tx: Tx, missionKey: string, castleKey: string, now: number): Promise<void> {
  const castle = await loadCastle(tx, castleKey, missionKey);
  if (castle?.meta.status !== "pending") return;
  await tx.aRMissionEvent.updateMany({
    where: { EventKey: castleKey, ARMissionKey: missionKey },
    data: { string_param1: serializeCastleMeta({ ...castle.meta, readyAt: now }) },
  });
}

export interface CityView {
  /** 본거지 성의 피해. 본거지가 없으면 null */
  damage: CastleDamage | null;
  reinforcement?: LordReinforcement;
  now: number;
  home: HomeCastle | null;
  gold: number;
  /** 자원 창고 한도. 항구에서도 영주성 창고를 쓴다. */
  storage: number;
  state: CityState;
  /** 항구 둘레의 실제 지형 */
  place?: BattlePlace;
  commanders: Array<{ id: string; name: string; kind: string; level: number; state: string; /** 내 성에서 멀어 병력을 늘릴 수 없다 */ far: boolean; troops: TroopCounts; cap: number }>;
  events: string[];
}

function view(
  now: number,
  home: HomeCastle | null,
  gold: number,
  state: CityState,
  commanders: CommanderListItem[],
  events: string[],
  damage: CastleDamage | null,
): CityView {
  return {
    damage,
    now,
    home,
    gold,
    storage: storageCap(state.buildings.storehouse),
    state,
    commanders: commanders
      .filter((c) => c.state !== "dead")
      .map((c) => ({
        id: c.id,
        name: c.id === "lord" ? `영주 ${c.name}` : c.name,
        kind: c.kind,
        level: c.level,
        state: c.state,
        far: !!c.far,
        troops: state.assigned[c.id] ?? emptyTroops(),
        cap: commanderTroopCap(state.buildings.keep, c.level, c.id),
      })),
    events,
  };
}

interface WorkerMove {
  type: "workerMove";
  slot: number;
  gatherId: string | null;
  lat: number;
  lon: number;
}
interface WorkerRoute {
  path: Array<[number, number]>;
  startedAt: number | null;
  recalled: boolean;
  homeKey: string;
}

async function planWorkerRoute(userId: string, missionKey: string, action: Pick<WorkerMove, "gatherId" | "lat" | "lon">): Promise<WorkerRoute> {
  const row = await prisma.territoryCity.findUnique({ where: { userId }, select: { data: true } });
  const now = Date.now();
  const job = parseCityState(row?.data, now).gathers.find(g => g.id === action.gatherId && g.returnAt > now);
  if (action.gatherId && !job) throw new CityError("gone", 409, "일꾼이 이미 귀환했습니다.");
  const home = await findHomeCastle(prisma, userId, missionKey);
  if (!home) throw new CityError("no_home", 409, "영주성이 필요합니다.");
  const from = job ? gatherPhase(job, now) : home;
  const to = action;
  if (distanceM(home, to) > GATHER_MAX_DISTANCE_M) throw new CityError("too_far", 400, "영주성에서 4km 안의 길을 선택하세요.");
  const castles = await loadCastleBlocks(userId, missionKey);
  const result = await findServerRoute(from.lat, from.lon, to.lat, to.lon, castles);
  if (!result.ok || result.path.length < 2) throw new CityError("no_road", 409, "길이 없거나 다른 나라 성이 막고 있습니다.");
  const gate = castleAtDestination(castles, from, to);
  const path = thinRoute(gate ? stopAtCastle(result.path, gate) : result.path);
  if (path.length < 2) throw new CityError("no_road", 409, "다른 나라 성이 막고 있습니다.");
  if (distanceM(result.path[0]!, from) > (job ? 100 : ROUTE_END_TOLERANCE_M) ||
      distanceM(result.path[result.path.length - 1]!, to) > 100 ||
      pathLengthM(path) > GATHER_MAX_ROAD_M) throw new CityError("no_road", 409, "가까운 길 위의 목적지를 선택하세요.");
  return { path, startedAt: job?.startedAt ?? null, recalled: !!job?.recalled, homeKey: home.castleKey };
}

interface FortressOrder {
  type: "fortress";
  name: string;
  dong: string;
  lat: number;
  lon: number;
}

/** 요새 자리까지 가는 길. 동·국가 영토도 잠금 밖에서 미리 확인한다. */
async function planFortress(userId: string, missionKey: string, order: FortressOrder): Promise<WorkerRoute> {
  if (!(await confirmDong(order.dong, order.lat, order.lon))) {
    throw new CityError("dong", 400, "이 자리의 동네를 확인하지 못했습니다. 다시 골라 주세요.");
  }
  const [route, foreign] = await Promise.all([
    planWorkerRoute(userId, missionKey, { gatherId: null, lat: order.lat, lon: order.lon }),
    isForeignLand(userId, missionKey, order.dong),
  ]);
  if (foreign) throw new CityError("site", 409, "다른 나라 땅에는 지을 수 없습니다.");
  return route;
}

/** 성에서 쉬는 일꾼 한 부대를 보내 요새를 짓는다. 낼 금을 돌려준다. */
async function buildFortress(
  tx: Tx, userId: string, missionKey: string, state: CityState, order: FortressOrder, route: WorkerRoute, home: HomeCastle, now: number,
): Promise<number> {
  if (route.homeKey !== home.castleKey) throw new CityError("changed", 409, "본거지가 바뀌었습니다. 다시 시도하세요.");
  const worker = availableGatherWorkers(state, now).find((w) => w.gatherId === null);
  if (!worker) throw new CityError("parties", 409, "성에서 쉬는 일꾼이 없습니다. 일꾼이 돌아오면 다시 보내세요.");
  const sites = await lockCastleSites(tx, missionKey);
  const owned = sites.filter(({ meta }) => meta.kind === "noble" && meta.owner === userId).length;
  const problem = fortressLimitProblem(owned, state.buildings.keep) ?? castleSiteProblem(order, sites, home);
  if (problem) throw new CityError("site", 409, problem);
  const path: Array<[number, number]> = [...route.path, [order.lat, order.lon]];
  const travelMs = Math.round((pathLengthM(path) / workerSpeedMps(state)) * 1000);
  const arriveAt = now + travelMs;
  const doneAt = arriveAt + fortressMs(owned);
  const gold = charge(state, fortressCost(owned));
  const castleKey = await createCastle(tx, missionKey, sites, {
    owner: userId, kind: "noble", dong: order.dong, name: order.name, lat: order.lat, lon: order.lon, readyAt: doneAt,
  });
  state.gathers.push({
    slot: worker.slot, id: crypto.randomUUID(), nodeId: "", order: "build", castleKey, kind: "stone", amount: 0,
    fromLat: path[0]![0], fromLon: path[0]![1], lat: order.lat, lon: order.lon, path,
    startedAt: now, arriveAt, doneAt, returnAt: doneAt + travelMs,
  });
  return gold;
}

/** 영주성부터 현재 위치까지 실제로 지나온 길. 새 이동·귀환은 이 지점에서 이어진다. */
function travelledTrail(g: GatherJob, now: number): Array<[number, number]> {
  const returning = now >= g.doneAt;
  const path = workerPath(g, returning);
  const fraction = now < g.arriveAt ? (now - g.startedAt) / Math.max(1, g.arriveAt - g.startedAt) :
    now < g.doneAt ? 1 : (g.returnAt - now) / Math.max(1, g.returnAt - g.doneAt);
  const leg = truncatePath(path, pathLengthM(path) * Math.max(0, Math.min(1, fraction)));
  const points = (returning ? leg : [...(g.homeTrail ?? []), ...leg]).map(([lat, lon]) => ({ lat, lon }));
  return thinRoute(points);
}

type VoyageAction =
  | { type: "voyage"; ship: "fishing" }
  /** resource를 주고 want를 받는다. to: 무역 상대 항구 */
  | { type: "voyage"; ship: "trade"; resource: Exclude<ResourceKind, "gold">; want: ResourceKind; to: string };

export type CityAction =
  | { type: "upgrade"; building: BuildingKey }
  | { type: "chi" }
  | { type: "repair" }
  | { type: "ship"; ship: ShipKind }
  | VoyageAction
  /** 돌아온 배를 다시 내보낼지 */
  | { type: "voyageRepeat"; id: string; on: boolean }
  | { type: "research"; tech: TechKey }
  | { type: "train"; troop: TroopKind; count: number }
  | { type: "assign"; commanderId: string; troops: TroopCounts }
  | { type: "gather"; nodeId: string; worker?: GatherWorker }
  | WorkerMove
  | FortressOrder
  | { type: "recall"; gatherId: string };

type CityDebugAction = Exclude<CityTestAction, { type: "finishRecruit" }>;

/** 항구에서 할 수 있는 일. 연구·병력 배치·일꾼은 영주성에서 한다. */
const HARBOR_ACTIONS: ReadonlySet<string> = new Set(["upgrade", "chi", "repair", "train", "ship", "voyage", "voyageRepeat", "grantResources", "finishTask"]);

/** 뱃길과, 떠날 때의 조류·날씨로 잰 가는 시간과 오는 시간 */
interface VoyagePlan { path: Array<[number, number]>; outMs: number; backMs: number }

/** 어선은 가까운 바다의 어장까지, 무역선은 상대 항구까지 가는 뱃길 */
async function planVoyage(castleKey: string, action: VoyageAction): Promise<VoyagePlan> {
  const from = HARBOR_BY_KEY.get(castleKey)?.berth;
  const to = action.ship === "trade" ? HARBOR_BY_KEY.get(action.to)?.berth : null;
  if (!from || to === undefined || (action.ship === "trade" && action.to === castleKey)) throw new CityError("no_sea", 409, "뱃길이 없는 항구입니다.");
  const path = to ? await findSeaPath(from, to) : await findFishingSpot(from);
  if (!path || path.length < 2) throw new CityError("no_sea", 409, "뱃길을 찾지 못했습니다.");
  const line = path.map((p): [number, number] => [Math.round(p.lat * 1e6) / 1e6, Math.round(p.lon * 1e6) / 1e6]);
  const weather = await loadSeaWeather(), plain = (pathLengthM(line) / SHIP_SPEED_MPS) * 1000;
  return { path: line, outMs: Math.round(plain * voyageTimeFactor(weather, path)), backMs: Math.round(plain * voyageTimeFactor(weather, [...path].reverse())) };
}

/**
 * 점령한 항구·역참의 내정. 쌓인 물자는 들를 때마다 영주성 창고로 옮기고(넘치면 항구에 남는다),
 * 비용은 영주성 창고에서 내며, 훈련을 마친 병력은 영주성 예비 병력이 된다.
 */
export async function runHarbor(userId: string, missionKey: string, castleKey: string, action: CityAction | CityDebugAction | null): Promise<CityView> {
  if (action && !HARBOR_ACTIONS.has(action.type)) throw new CityError("invalid", 400, "영주성에서만 할 수 있습니다.");
  // 뱃길은 잠금 밖에서 먼저 찾는다
  const voyagePlan = action?.type === "voyage" ? await planVoyage(castleKey, action) : null;
  return withNamedLock(`castle:${castleKey}`, async (tx) => {
    const castle = await loadCastle(tx, castleKey, missionKey);
    const town = townOf(castleKey);
    if (!castle || !town || castle.meta.owner !== userId) throw new CityError("not_owner", 403, "내가 점령한 곳이 아닙니다.");
    await acquirePgLock(tx, `city:${userId}`);
    const now = Date.now();
    const loaded = await loadCityRow(tx, userId, missionKey, now);
    const settledHome = settleCity(loaded, now, undefined, await getInfluence(tx, userId));
    const homeState = settledHome.state;
    const cap = storageCap(homeState.buildings.storehouse);

    const stored: CityState = { ...parseTownCity(castle.townCity, now, town), tech: homeState.tech };
    const task = action?.type === "finishTask" ? cityTestTasks(stored, now).find((job) => job.id === action.id) : undefined;
    if (task && task.endsAt > now) task.finish(now);
    const settled = settleCity(stored, now, { res: homeState.res, gold: (await getInfluence(tx, userId)) + settledHome.goldGain, cap });
    const left = settled.state.res;
    for (const kind of STORED_KINDS) {
      const moved = Math.min(left[kind], Math.max(0, cap - homeState.res[kind]));
      homeState.res[kind] += moved;
      left[kind] -= moved;
    }
    for (const kind of TROOP_KINDS) homeState.reserve[kind] += settled.state.reserve[kind];
    await grantGold(tx, userId, settledHome.goldGain + Math.min(settled.goldGain, storageCap(settled.state.buildings.storehouse)), cap);

    // 자원과 예비 병력은 영주성 것을 그대로 가리킨다
    const state: CityState = { ...settled.state, res: homeState.res, reserve: homeState.reserve, assigned: homeState.assigned };
    const home = await findHomeCastle(tx, userId, missionKey);
    const commanders = await commanderList(tx, userId, missionKey, now);
    const events = [...settledHome.events, ...settled.events];
    let damage = await castleDamage(tx, missionKey, castleKey);
    if (action && !home) throw new CityError("no_home", 409, "먼저 영주성을 세우세요.");
    if (action?.type === "grantResources") {
      for (const kind of STORED_KINDS) homeState.res[kind] = Math.max(cap, homeState.res[kind]);
      await grantGold(tx, userId, cap, cap);
      events.push("모든 자원을 창고 한도까지 채웠습니다.");
    } else if (action?.type === "finishTask") {
      if (events.length === 0) events.push(task ? `${task.label} 완료` : "이미 종료되었거나 변경된 작업입니다.");
    } else if (action && action.type !== "fortress") {
      const goldCost = applyAction(state, action, now, home, commanders, events, null, null, null, damage, voyagePlan);
      if (action.type === "repair") {
        await repairCastle(tx, missionKey, castleKey);
        damage = await castleDamage(tx, missionKey, castleKey);
      }
      if (goldCost > 0 && !(await spendInfluence(tx, userId, goldCost))) throw new CityError("funds", 402, "금이 부족합니다.");
    }
    if (action || events.length > 0 || changedBeyondProduction(loaded, homeState)) await saveCityRow(tx, userId, homeState, now);
    else await saveProductionClock(tx, userId, homeState);
    await tx.aRMissionEvent.updateMany({
      where: { EventKey: castleKey, ARMissionKey: missionKey },
      data: { string_param3: serializeTownCity(state, left) },
    });
    const { name, lat, lon } = castle;
    return { ...view(now, { castleKey, name, lat, lon }, await getInfluence(tx, userId), homeState, commanders, events, damage), state, place: placeAt(lat, lon) };
  });
}

/** 잠금 안에서 정산 → (행동) → 저장. 행동이 없으면 조회. */
export async function runCity(userId: string, missionKey: string, action: CityAction | CityDebugAction | null): Promise<CityView> {
  const workerRoute = action?.type === "workerMove" ? await planWorkerRoute(userId, missionKey, action) : null;
  const fortressRoute = action?.type === "fortress" ? await planFortress(userId, missionKey, action) : null;
  const gatherNode = action?.type === "gather" ? (bankNodeById(action.nodeId) ?? await nodeById(action.nodeId, Date.now())) : null;
  if (action?.type === "gather" && !gatherNode) throw new CityError("gone", 404, "자원지가 사라졌습니다.");
  const gatherRoute = action?.type === "gather" && gatherNode ? await planGatherRoute(userId, missionKey, gatherNode, action.worker) : null;
  // 공성 정산은 castle → city 순서로 잠근다. 수리도 같은 순서를 지켜야 서로 막히지 않는다.
  const repairKey = action?.type === "repair" ? (await findHomeCastle(prisma, userId, missionKey))?.castleKey : undefined;
  return withNamedLock(repairKey ? `castle:${repairKey}` : `city:${userId}`, async (tx) => {
    if (repairKey) await acquirePgLock(tx, `city:${userId}`);
    const loaded = await loadCityRow(tx, userId, missionKey, Date.now());
    const debug = action?.type === "grantResources" || action?.type === "finishTask";
    const task = action?.type === "finishTask" ? cityTestTasks(loaded, Date.now()).find((job) => job.id === action.id) : undefined;
    const priorJob = action?.type === "recall" || action?.type === "workerMove"
      ? loaded.gathers.find(job => job.id === action.gatherId) : undefined;
    const mineId = task?.mineId ?? (gatherNode?.mine ? gatherNode.id : priorJob?.nodeId.startsWith("bank:") ? priorJob.nodeId : null);
    if (mineId) await lockBankMine(tx, missionKey, mineId);
    const now = Date.now();
    const stock = mineId ? await loadBankStock(tx, missionKey, mineId, now) : null;
    if (action?.type === "finishTask" && task && task.endsAt > now) {
      task.finish(now);
      if (task.castleKey) await finishCastle(tx, missionKey, task.castleKey, now);
      if (stock && mineId && task.gatherId) {
        finishGoldReservation(stock, task.gatherId, now);
        await saveBankStock(tx, missionKey, mineId, stock);
      }
    }
    const settled = settleCity(loaded, now, undefined, await getInfluence(tx, userId));
    const state = settled.state;
    await grantGold(tx, userId, settled.goldGain, storageCap(state.buildings.storehouse));
    const home = await findHomeCastle(tx, userId, missionKey);
    const commanders = await commanderList(tx, userId, missionKey, now);
    reconcileAssigned(state, new Set(commanders.filter((c) => c.state !== "dead").map((c) => c.id)));
    const events = [...settled.events];
    const previousLordTroops = state.assigned.lord;
    let damage = home ? await castleDamage(tx, missionKey, home.castleKey) : null;

    if (debug && !home) throw new CityError("no_home", 409, "먼저 영주성을 세우세요.");
    if (action?.type === "grantResources") {
      // 이미 한도를 넘게 가진 자원은 깎지 않는다
      const cap = storageCap(state.buildings.storehouse);
      for (const kind of STORED_KINDS) state.res[kind] = Math.max(cap, state.res[kind]);
      await grantGold(tx, userId, cap, cap);
      events.push("모든 자원을 창고 한도까지 채웠습니다.");
    } else if (action?.type === "finishTask") {
      if (events.length === 0) events.push(task ? `${task.label} 완료` : "이미 종료되었거나 변경된 작업입니다.");
    } else if (action) {
      if (!home && action.type !== "assign") {
        throw new CityError("no_home", 409, "먼저 영주성을 세우세요.");
      }
      if (stock && gatherNode?.mine) {
        gatherNode.mine.available = availableGold(stock);
        if (stock.respawnAt !== null) throw new CityError("cooldown", 409, "금광이 고갈됐습니다. 재생성된 뒤 파견하세요.");
        if (!gatherNode.mine.available) throw new CityError("reserved", 409, "남은 금은 다른 일꾼이 채굴 중입니다.");
      }
      const goldCost = action.type === "fortress"
        ? await buildFortress(tx, userId, missionKey, state, action, fortressRoute!, home!, now)
        : applyAction(state, action, now, home, commanders, events, gatherNode, workerRoute, gatherRoute, damage);
      if (action.type === "repair" && home) {
        if (home.castleKey !== repairKey) throw new CityError("changed", 409, "본거지가 바뀌었습니다. 다시 시도하세요.");
        await repairCastle(tx, missionKey, home.castleKey);
        damage = await castleDamage(tx, missionKey, home.castleKey);
      }
      if (stock && mineId) {
        if (action.type === "gather") reserveGold(stock, state.gathers[state.gathers.length - 1]!);
        else if (priorJob) releaseGold(stock, priorJob.id, now);
        await saveBankStock(tx, missionKey, mineId, stock);
      }
      if (goldCost > 0) {
        const ok = await spendInfluence(tx, userId, goldCost);
        // 금이 모자라면 트랜잭션 전체를 되돌린다 (석재 등 차감도 저장 전이라 함께 취소)
        if (!ok) throw new CityError("funds", 402, "금이 부족합니다.");
      }
    }
    pruneNodeUsed(state, now);
    // 조회(GET)는 15초마다 들어오는데, 바뀐 게 없으면 성 JSON 전체를 다시 쓰지 않는다.
    if (action || events.length > 0 || changedBeyondProduction(loaded, state)) {
      await saveCityRow(tx, userId, state, now);
    } else if (settled.goldGain > 0) {
      await saveProductionClock(tx, userId, state);
    }
    const gold = await getInfluence(tx, userId);
    const result = view(now, home, gold, state, commanders, events, damage);
    // 영주가 본거지에 주둔 중이면 성 안에서 바로 합류하므로 지도에 행군을 띄우지 않는다
    const lordHome = home && commanders.some((c) => c.id === "lord" && c.garrisonCastle === home.castleKey);
    if (home && !lordHome && action?.type === "assign" && action.commanderId === "lord") {
      const added = emptyTroops();
      for (const kind of TROOP_KINDS) {
        added[kind] = Math.max(0, (state.assigned.lord?.[kind] ?? 0) - (previousLordTroops?.[kind] ?? 0));
      }
      if (troopTotal(added) > 0) result.reinforcement = { origin: { lat: home.lat, lon: home.lon }, troops: added };
    }
    return result;
  });
}

/** 금 외 자원을 차감하고, 낼 금을 돌려준다 (금은 호출 측이 트랜잭션 안에서 차감). */
function charge(state: CityState, cost: Cost): number {
  if (!canPayNonGold(state, cost)) throw new CityError("funds", 402, "자원이 부족합니다.");
  payNonGold(state, cost);
  return cost.gold ?? 0;
}

function requireFreeWorkerParty(state: CityState): void {
  const limit = gatherParties(state.buildings.camp);
  if (state.gathers.length >= limit) {
    throw new CityError("parties", 409, `일꾼 ${limit}부대가 모두 파견 중입니다. 일꾼이 귀환하면 다시 보내세요.`);
  }
}

/** 다른 건설처럼 요새 공사도 중간에 그만둘 수 없다. */
function requireNotBuilding(g: GatherJob, now: number): void {
  if (isBuildingFortress(g, now)) throw new CityError("building", 409, "요새를 짓는 일꾼입니다. 완공하면 돌아옵니다.");
}

/** 상태 변경 + 검증. 낼 금을 돌려준다. */
function applyAction(
  state: CityState,
  action: Exclude<CityAction, FortressOrder>,
  now: number,
  home: HomeCastle | null,
  commanders: CommanderListItem[],
  events: string[],
  gatherNode: ResourceNode | null,
  workerRoute: WorkerRoute | null,
  gatherRoute: GatherRoute | null,
  damage: CastleDamage | null,
  voyagePlan: VoyagePlan | null = null,
): number {
  switch (action.type) {
    case "upgrade": {
      const def = buildingsOf(state.town).find((b) => b.key === action.building);
      if (!def) throw new CityError("invalid", 400, "이곳에는 없는 건물입니다.");
      if (state.build) throw new CityError("busy", 409, "이미 건설 중인 건물이 있습니다.");
      const lv = state.buildings[action.building];
      if (lv >= MAX_BUILDING_LEVEL) throw new CityError("max", 409, "최고 레벨입니다.");
      if (action.building !== "keep" && lv + 1 > state.buildings.keep) {
        throw new CityError("keep", 409, `${buildingDef("keep", state.town).name} 레벨(${state.buildings.keep})을 넘을 수 없습니다.`);
      }
      const gold = charge(state, upgradeCost(action.building, lv));
      state.build = { key: action.building, toLevel: lv + 1, startedAt: now, endsAt: now + upgradeMs(action.building, lv) };
      events.push(`${def.name} ${lv === 0 ? "건설" : "업그레이드"} 시작`);
      return gold;
    }
    case "chi": {
      if (state.build) throw new CityError("busy", 409, "이미 건설 중인 건물이 있습니다.");
      const limit = chiLimit(state.buildings.wall);
      if (limit === 0) throw new CityError("wall", 409, "성벽이 토성(Lv.4)이 되어야 치를 세울 수 있습니다.");
      if (state.chi >= limit) throw new CityError("max", 409, `지금 성벽에는 치를 ${limit}개까지 세울 수 있습니다.`);
      const gold = charge(state, chiCost(state.chi));
      state.build = { key: "wall", toLevel: state.buildings.wall, chi: state.chi + 1, startedAt: now, endsAt: now + chiMs(state.chi) };
      events.push("치 공사 시작");
      return gold;
    }
    case "repair": {
      const pct = damage ? wallDamagePct(damage) : 0;
      if (pct <= 0) throw new CityError("intact", 409, "성벽이 멀쩡합니다.");
      const gold = charge(state, repairCost(state.buildings.wall, pct));
      if (state.siege) state.siege.repaired = true;
      events.push("성벽 수리 완료");
      return gold;
    }
    case "research": {
      const def = TECH_BY_KEY[action.tech];
      if (state.research) throw new CityError("busy", 409, "이미 진행 중인 연구가 있습니다.");
      const lv = state.tech[action.tech];
      if (lv >= MAX_TECH_LEVEL) throw new CityError("max", 409, "최고 레벨입니다.");
      if (lv + 1 > state.buildings.academy) throw new CityError("academy", 409, `학당 레벨(${state.buildings.academy})까지만 연구할 수 있습니다.`);
      const gold = charge(state, researchCost(action.tech, lv));
      state.research = { key: action.tech, toLevel: lv + 1, startedAt: now, endsAt: now + researchMs(action.tech, lv) };
      events.push(`${def.name} 연구 시작`);
      return gold;
    }
    case "train": {
      const building = buildingsOf(state.town).find((b) => b.trains === action.troop);
      const lv = building ? state.buildings[building.key] : 0;
      if (!building || lv <= 0) throw new CityError("no_building", 409, "훈련 건물이 없습니다.");
      if (state.training[action.troop]) throw new CityError("busy", 409, "이미 훈련 중입니다.");
      const count = Math.floor(action.count);
      if (!(count >= 1 && count <= trainBatchMax(lv))) throw new CityError("invalid", 400, `한 번에 1~${trainBatchMax(lv)}명까지 훈련할 수 있습니다.`);
      const gold = charge(state, multiplyCost(TROOP_COST[action.troop], count));
      state.training[action.troop] = { kind: action.troop, count, startedAt: now, endsAt: now + troopTrainMs(action.troop, lv) * count };
      events.push(`${TROOP_LABEL[action.troop]} ${count}명 훈련 시작`);
      return gold;
    }
    case "ship": {
      if (!state.ships) throw new CityError("invalid", 400, "배는 점령한 항구의 조선소에서 만듭니다.");
      const limit = shipLimit(action.ship, state.buildings.camp);
      if (limit <= 0) throw new CityError("no_building", 409, "먼저 조선소를 지으세요.");
      if (state.shipJob) throw new CityError("busy", 409, "이미 배를 만들고 있습니다.");
      const owned = state.ships[action.ship];
      if (owned >= limit) throw new CityError("max", 409, `지금 조선소로는 ${SHIP_LABEL[action.ship]}을 ${limit}척까지 둘 수 있습니다.`);
      const gold = charge(state, shipCost(action.ship, owned));
      state.shipJob = { kind: action.ship, startedAt: now, endsAt: now + shipMs(action.ship, owned) };
      events.push(`${SHIP_LABEL[action.ship]} 제조 시작`);
      return gold;
    }
    case "voyage": {
      if (!state.ships || !state.voyages || !voyagePlan) throw new CityError("invalid", 400, "배는 점령한 항구에서 보냅니다.");
      const level = state.buildings.camp;
      if (state.voyages.filter((v) => v.ship === action.ship).length >= state.ships[action.ship]) {
        throw new CityError("busy", 409, `항구에 있는 ${SHIP_LABEL[action.ship]}이 없습니다.`);
      }
      const { path: seaPath, outMs, backMs } = voyagePlan;
      const [[fromLat, fromLon], [lat, lon]] = [seaPath[0]!, seaPath[seaPath.length - 1]!];
      const order = { id: crypto.randomUUID(), ship: action.ship, lat, lon, fromLat, fromLon, path: seaPath, outMs, backMs };
      if (action.ship === "fishing") {
        state.voyages.push(departVoyage(state, { ...order, kind: "food" }, now));
      } else {
        const amount = Math.min(tradeLoad(level), Math.floor(state.res[action.resource]));
        if (amount < 1) throw new CityError("funds", 402, `${RESOURCE_LABEL[action.resource]} 재고가 없습니다.`);
        charge(state, { [action.resource]: amount });
        state.voyages.push(departVoyage(state, { ...order, kind: action.want, to: HARBOR_BY_KEY.get(action.to)?.name, sold: { kind: action.resource, amount } }, now));
      }
      events.push(`${SHIP_LABEL[action.ship]} 출항`);
      return 0;
    }
    case "voyageRepeat": {
      const v = state.voyages?.find((item) => item.id === action.id);
      if (!v) throw new CityError("invalid", 404, "이미 항구로 돌아온 배입니다.");
      v.once = action.on ? undefined : true;
      // 항구에서 기다리던 배는 바로 쉰다
      if (v.once && v.waitUntil) state.voyages = state.voyages!.filter((item) => item !== v);
      events.push(`${SHIP_LABEL[v.ship]}: ${action.on ? "돌아오면 다시 나갑니다." : v.waitUntil ? "항구에서 쉽니다." : "돌아오면 쉽니다."}`);
      return 0;
    }
    case "assign": {
      const cmd = commanders.find((c) => c.id === action.commanderId && c.state !== "dead");
      if (!cmd) throw new CityError("invalid", 404, "지휘관을 찾을 수 없습니다.");
      const want = emptyTroops();
      for (const k of TROOP_KINDS) want[k] = Math.max(0, Math.floor(action.troops[k] ?? 0));
      const cap = commanderTroopCap(state.buildings.keep, cmd.level, cmd.id);
      if (troopTotal(want) > cap) throw new CityError("cap", 400, `이 지휘관은 최대 ${cap}명까지 이끌 수 있습니다.`);
      const cur = state.assigned[cmd.id] ?? emptyTroops();
      if (cmd.far && TROOP_KINDS.some((k) => want[k] > cur[k])) throw new CityError("far", 409, `${cmd.name}: 내 성 가까이(${ASSIGN_REACH_M}m)로 돌아와야 병력을 채울 수 있습니다.`);
      for (const k of TROOP_KINDS) {
        const delta = want[k] - cur[k];
        if (delta > state.reserve[k]) throw new CityError("reserve", 400, `예비 ${TROOP_LABEL[k]} 부족`);
      }
      for (const k of TROOP_KINDS) state.reserve[k] -= want[k] - cur[k];
      if (troopTotal(want) === 0) delete state.assigned[cmd.id];
      else state.assigned[cmd.id] = want;
      events.push(`${cmd.id === "lord" ? "영주" : cmd.name} 병력 ${troopTotal(want)}명 배치`);
      return 0;
    }
    case "gather": {
      if (!home) throw new CityError("no_home", 409, "먼저 영주성을 세우세요.");
      const worker = gatherRoute?.worker;
      const previous = state.gathers.find(g => g.slot === worker?.slot);
      if (!gatherRoute || !worker || gatherRoute.homeKey !== home.castleKey ||
          (previous?.startedAt ?? null) !== gatherRoute.startedAt ||
          !availableGatherWorkers(state, now).some(w => w.slot === worker.slot && w.gatherId === worker.gatherId)) {
        throw new CityError("changed", 409, "일꾼 상태가 바뀌었습니다. 다시 선택하세요.");
      }
      const node = gatherNode;
      if (!node || node.expiresAt <= now) throw new CityError("gone", 404, "자원지가 사라졌습니다.");
      if (state.gathers.some((g) => g.nodeId === node.id && (!node.mine || (!g.recalled && g.doneAt > now)))) throw new CityError("busy", 409, "이미 일꾼이 가 있는 자원지입니다.");
      const remain = node.mine?.available ?? (node.amount - (state.nodeUsed[node.id] ?? 0));
      if (remain <= 0) throw new CityError("empty", 409, "다 캐낸 자원지입니다.");
      const dist = distanceM(home, node);
      if (dist > GATHER_MAX_DISTANCE_M) {
        throw new CityError("too_far", 400, `영주성에서 너무 멉니다 (${(dist / 1000).toFixed(1)}km, 최대 ${GATHER_MAX_DISTANCE_M / 1000}km).`);
      }
      const route = gatherRoute.path;
      if (!route || route.length < 2) throw new CityError("no_road", 409, "자원지까지 가는 길을 찾지 못했습니다.");
      const head = route[0] as [number, number];
      const tail = route[route.length - 1] as [number, number];
      if (
        distanceM(previous ?? home, { lat: head[0], lon: head[1] }) > (previous ? 100 : ROUTE_END_TOLERANCE_M) ||
        distanceM(node, { lat: tail[0], lon: tail[1] }) > ROUTE_END_TOLERANCE_M
      ) {
        throw new CityError("no_road", 409, "자원지 근처에 길이 없습니다.");
      }
      const homeTrail = previous ? travelledTrail(previous, now) : [];
      if (previous && (previous.lat !== head[0] || previous.lon !== head[1])) route.unshift([previous.lat, previous.lon]);
      const roadM = pathLengthM(route);
      if (roadM > GATHER_MAX_ROAD_M) {
        throw new CityError("too_far", 400, `길로 ${(roadM / 1000).toFixed(1)}km라 너무 멉니다 (최대 ${GATHER_MAX_ROAD_M / 1000}km).`);
      }
      const travelMs = Math.round((roadM / workerSpeedMps(state)) * 1000);
      const packed = previous ? workerInventory(previous, now) : {};
      const packedAmount = Object.values(packed).reduce((sum, amount) => sum + amount, 0);
      const load = Math.min(gatherLoad(state.buildings.camp) - packedAmount, remain);
      const gatherMs = Math.round((load / gatherRatePerSec(state)) * 1000);
      if (!node.mine) state.nodeUsed[node.id] = (state.nodeUsed[node.id] ?? 0) + load;
      const arriveAt = now + travelMs;
      const doneAt = arriveAt + gatherMs;
      if (previous) state.gathers.splice(state.gathers.indexOf(previous), 1);
      state.gatheredBefore = true;
      state.gathers.push({
        slot: worker.slot,
        id: crypto.randomUUID(),
        homeTrail,
        packed,
        nodeId: node.id,
        kind: node.kind,
        // 채집 지점 = 자원지 옆 도로 끝
        lat: tail[0],
        lon: tail[1],
        fromLat: route[0]![0],
        fromLon: route[0]![1],
        startedAt: now,
        arriveAt,
        doneAt,
        returnAt: doneAt + travelMs + Math.round(pathLengthM(homeTrail) / workerSpeedMps(state) * 1000),
        amount: load,
        path: route,
      });
      events.push("일꾼 부대 출발");
      return 0;
    }
    case "workerMove": {
      const g = state.gathers.find(job => job.slot === action.slot);
      if (action.slot >= gatherParties(state.buildings.camp) || (g?.id ?? null) !== action.gatherId ||
          !workerRoute || workerRoute.homeKey !== home?.castleKey || (g?.startedAt ?? null) !== workerRoute.startedAt ||
          !!g?.recalled !== workerRoute.recalled) throw new CityError("changed", 409, "일꾼 상태가 바뀌었습니다. 다시 선택하세요.");
      if (g) requireNotBuilding(g, now);
      if (!g) requireFreeWorkerParty(state);
      const path = workerRoute.path;
      const head = path[0]!;
      if (g && distanceM(gatherPhase(g, now), { lat: head[0], lon: head[1] }) > 100) throw new CityError("changed", 409, "일꾼의 현재 위치에서 다시 명령하세요.");
      const trail = g ? travelledTrail(g, now) : [];
      const current = trail.at(-1);
      if (current && (current[0] !== head[0] || current[1] !== head[1])) path.unshift(current);
      const tail = path[path.length - 1]!;
      const amount = g ? workerCargo(g, now) : 0;
      if (g?.nodeId && !g.nodeId.startsWith("bank:")) state.nodeUsed[g.nodeId] = Math.max(0, (state.nodeUsed[g.nodeId] ?? 0) - (g.amount - amount));
      const job = {
        id: g?.id ?? crypto.randomUUID(), slot: action.slot, nodeId: "", order: "move" as const,
        homeTrail: trail, kind: g?.kind ?? "wood", fromLat: path[0]![0], fromLon: path[0]![1], lat: tail[0], lon: tail[1],
        startedAt: now, arriveAt: now + Math.round(pathLengthM(path) / workerSpeedMps(state) * 1000),
        // 수동 명령은 귀환 명령까지 현장에 머문다. JSON과 공개 마커 조회에서 동일한 종료 시각을 사용한다.
        doneAt: Number.MAX_SAFE_INTEGER, returnAt: Number.MAX_SAFE_INTEGER, amount, path, recalled: false,
      };
      if (g) Object.assign(g, job);
      else state.gathers.push(job);
      events.push("일꾼이 목적지로 출발했습니다.");
      return 0;
    }
    case "recall": {
      const g = state.gathers.find((x) => x.id === action.gatherId);
      if (!g) throw new CityError("invalid", 404, "일꾼 부대를 찾을 수 없습니다.");
      if (now >= g.doneAt) return 0; // 이미 돌아오는 중
      requireNotBuilding(g, now);
      const path = travelledTrail(g, now);
      const current = path[path.length - 1]!;
      const carried = workerCargo(g, now);
      if (g.nodeId && !g.nodeId.startsWith("bank:")) {
        state.nodeUsed[g.nodeId] = Math.max(0, (state.nodeUsed[g.nodeId] ?? 0) - (g.amount - carried));
      }
      g.path = path;
      g.homeTrail = [];
      [g.fromLat, g.fromLon] = path[0]!;
      [g.lat, g.lon] = current;
      g.amount = carried;
      g.arriveAt = Math.min(g.arriveAt, now);
      g.doneAt = now;
      g.returnAt = now + Math.round(pathLengthM(path) / workerSpeedMps(state) * 1000);
      g.recalled = true;
      events.push("일꾼 부대 귀환 명령");
      return 0;
    }
  }
}

/** Existing armies need only one read. Initialize or migrate under the same lock as assignments. */
export async function readTroopBonuses(
  db: Tx | typeof prisma,
  userId: string,
  missionKey: string,
): Promise<{
  troops: Record<string, TroopCounts>;
  bonus: Record<string, { hp: number; atk: number }>;
  mult: TroopMultipliers;
  wallLevel: number;
  chi: number;
  buildings: CityState["buildings"];
  food: number;
}> {
  const row = await db.territoryCity.findUnique({ where: { userId }, select: { data: true } });
  const now = Date.now();
  let state: CityState;
  if (row && hasStartingArmy(row.data)) {
    state = parseCityState(row.data, now);
  } else if (db === prisma) {
    state = await withNamedLock(`city:${userId}`, (tx) => loadCityRow(tx, userId, missionKey, now));
  } else {
    await acquirePgLock(db, `city:${userId}`);
    state = await loadCityRow(db, userId, missionKey, now);
  }
  const bonus: Record<string, { hp: number; atk: number }> = {};
  for (const [id, t] of Object.entries(state.assigned)) bonus[id] = armyStats(id, t, state.tech, state.buildings);
  return { troops: state.assigned, bonus, mult: troopMultipliers(state.tech, state.buildings), wallLevel: state.buildings.wall, chi: state.chi, buildings: state.buildings, food: Math.floor(state.res.food) };
}

/** 식량을 창고 한도까지 넣고, 실제로 들어간 양을 돌려준다. */
export async function grantFoodInTx(tx: Tx, userId: string, missionKey: string, amount: number): Promise<number> {
  await acquirePgLock(tx, `city:${userId}`);
  const now = Date.now();
  const state = await loadCityRow(tx, userId, missionKey, now);
  const gain = Math.min(amount, Math.max(0, Math.floor(storageCap(state.buildings.storehouse) - state.res.food)));
  if (gain <= 0) return 0;
  state.res.food += gain;
  await saveCityRow(tx, userId, state, now);
  return gain;
}

/** 출전할 때 식량을 낸다. 모자라면 아무것도 바꾸지 않고 CityError. */
export async function spendFoodInTx(tx: Tx, userId: string, missionKey: string, amount: number): Promise<void> {
  await acquirePgLock(tx, `city:${userId}`);
  const now = Date.now();
  const state = await loadCityRow(tx, userId, missionKey, now);
  if (!canPayNonGold(state, { food: amount })) {
    throw new CityError("food", 402, `식량이 모자랍니다 (필요 ${amount.toLocaleString("ko-KR")}, 보유 ${Math.floor(state.res.food).toLocaleString("ko-KR")}). 사냥이나 조업, 수확으로 모으세요.`);
  }
  payNonGold(state, { food: amount });
  await saveCityRow(tx, userId, state, now);
}

/** 전투 손실 반영 (지휘관별 잃은 병력). 지금 배치된 병력에서 뺀다. */
export async function applyTroopLosses(userId: string, missionKey: string, losses: Record<string, TroopCounts>): Promise<void> {
  if (!Object.values(losses).some((troops) => troopTotal(troops) > 0)) return;
  await prisma.$transaction((tx) => applyTroopLossesInTx(tx, userId, missionKey, losses), { maxWait: 10000, timeout: 20000 });
}

export async function applyTroopLossesInTx(tx: Tx, userId: string, missionKey: string, losses: Record<string, TroopCounts>): Promise<void> {
  const ids = Object.keys(losses).filter((id) => troopTotal(losses[id]) > 0);
  if (ids.length === 0) return;
  await acquirePgLock(tx, `city:${userId}`);
  const now = Date.now();
  const state = await loadCityRow(tx, userId, missionKey, now);
  const moved = emptyTroops();
  for (const id of ids) {
    const assigned = state.assigned[id];
    for (const kind of TROOP_KINDS) {
      const lost = losses[id][kind];
      const deployedLoss = Math.min(assigned?.[kind] ?? 0, lost);
      if (assigned) assigned[kind] -= deployedLoss;
      moved[kind] += lost - deployedLoss;
    }
  }
  // Players may have reassigned these same soldiers since the battle started.
  if (troopTotal(moved) > 0) {
    for (const group of [state.reserve, ...Object.values(state.assigned)]) {
      for (const kind of TROOP_KINDS) {
        const loss = Math.min(group[kind], moved[kind]);
        group[kind] -= loss;
        moved[kind] -= loss;
      }
    }
  }
  for (const [id, troops] of Object.entries(state.assigned)) {
    if (troopTotal(troops) === 0) delete state.assigned[id];
  }
  await saveCityRow(tx, userId, state, now);
}

/** 최근 본거지 공격을 전투 정산과 같은 성 잠금 아래 기록한다. */
export async function recordSiegeOnHomeInTx(tx: Tx, userId: string, missionKey: string, siege: CitySiege): Promise<void> {
  await acquirePgLock(tx, `city:${userId}`);
  const now = Date.now();
  const state = await loadCityRow(tx, userId, missionKey, now);
  if (state.siege && state.siege.at > siege.at) return;
  state.siege = siege;
  await saveCityRow(tx, userId, state, now);
}
