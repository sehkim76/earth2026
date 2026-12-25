/** 여객선 뱃길과 시간표. 배 위치는 시각만으로 정해져서 누구에게나 같은 곳에 보인다. */

import { UNIT_SPEED_MPS, movePathLengthM, type FerryRide } from "@/lib/units";

type Point = { lat: number; lon: number };
type LatLon = [lat: number, lon: number];
type FerryPath = { from: string; to: string; points: LatLon[]; /** 출발점부터 각 점까지 거리(m) */ at: number[]; /** 서는 항구와 뱃길 점 번호 */ halts: { port: number; point: number }[] };
type FerryTrip = { depart: number; minutes: number; path: FerryPath };
export type FerryShip = { name: string; trips: FerryTrip[] };
export type FerryPosition = { sailing: boolean; lat: number; lon: number; /** 북쪽에서 시계 방향 각도 */ course: number; path: FerryPath };

const DAY_MINUTES = 1440;
const KST_OFFSET_MINUTES = 540;

const distanceM = (a: LatLon, b: LatLon): number =>
  Math.hypot((b[0] - a[0]) * 110_540, (b[1] - a[1]) * 111_320 * Math.cos((a[0] * Math.PI) / 180));

/** 서버에서는 사이트 주소(origin)를 넣어 부른다. */
const loadOnce = <T>(url: string, parse: (data: unknown) => T): ((origin?: string) => Promise<T>) => {
  let promise: Promise<T> | null = null;
  return (origin = "") => (promise ??= fetch(`${origin}${url}`).then(async (response) => {
    if (!response.ok) throw new Error(`${url} ${response.status}`);
    return parse(await response.json());
  }).catch((error: unknown) => {
    promise = null;
    throw error;
  }));
};

export const loadFerryLines = loadOnce("/map-assets/ferries.json", (data) => (data as { lines: LatLon[][] }).lines);

const loadSchedule = loadOnce("/map-assets/ferry-schedule.json", (data): { ports: [string, number, number][]; ships: FerryShip[] } => {
  const raw = data as { ports: [string, number, number][]; paths: [string, string, LatLon[], number[]][]; ships: [string, [number, number, number][]][] };
  const paths = raw.paths.map(([from, to, points, stops]): FerryPath => {
    const at = [0];
    for (let i = 1; i < points.length; i += 1) at.push(at[i - 1] + distanceM(points[i - 1], points[i]));
    const halts = Array.from({ length: stops.length / 2 }, (_, i) => ({ port: stops[i * 2], point: stops[i * 2 + 1] }));
    return { from, to, points, at, halts };
  });
  return {
    ports: raw.ports,
    ships: raw.ships.map(([name, trips]) => ({
      name,
      trips: trips.map(([depart, minutes, path]) => ({ depart, minutes, path: paths[path] })),
    })),
  };
});

export const loadFerryShips = async (): Promise<FerryShip[]> => (await loadSchedule()).ships;

const pointAt = (path: FerryPath, meters: number): LatLon => {
  const { points, at } = path;
  let i = 1;
  while (i < at.length - 1 && at[i] < meters) i += 1;
  const t = Math.min(1, Math.max(0, (meters - at[i - 1]) / (at[i] - at[i - 1] || 1)));
  return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t];
};

/** 지금 배가 있는 곳. 가장 최근에 떠난 편을 따라가고, 다 갔으면 그 항구에 머문다. 머무는 배는 들어온 뱃길을 따라 berthM만큼 물러나 바다에 선다. */
export const ferryPosition = (ship: FerryShip, nowMs: number, berthM = 0): FerryPosition => {
  const minute = (nowMs / 60_000 + KST_OFFSET_MINUTES) % DAY_MINUTES;
  const elapsed = (trip: FerryTrip): number => (minute - trip.depart + DAY_MINUTES) % DAY_MINUTES;
  const trip = ship.trips.reduce((a, b) => (elapsed(b) < elapsed(a) ? b : a));
  const total = trip.path.at[trip.path.at.length - 1];
  const sailing = elapsed(trip) < trip.minutes;
  const meters = sailing ? (elapsed(trip) / trip.minutes) * total : total - Math.min(berthM, total / 2);
  const [lat, lon] = pointAt(trip.path, meters);
  // 짧은 꺾임에 뱃머리가 흔들리지 않게 앞뒤 200m를 이은 방향을 본다
  const back = pointAt(trip.path, meters - 200), ahead = pointAt(trip.path, meters + 200);
  const course = (Math.atan2((ahead[1] - back[1]) * Math.cos((lat * Math.PI) / 180), ahead[0] - back[0]) * 180) / Math.PI;
  return { sailing, lat, lon, course, path: trip.path };
};

// ---------------------------------------------------------------------------
// 부대가 배를 타고 바다를 건너는 이동 (지도·서버 공용 순수 계산)
// ---------------------------------------------------------------------------

/** 항구에서 배까지 옮겨 타는 데 드는 시간 */
const BOARDING_MS = 60_000;
const DAY_MS = DAY_MINUTES * 60_000;

type FerryPort = Point & { name: string; /** 항구에서 가장 가까운 길. 길이 없는 섬에는 내리지 않는다. */ road: Point | null; /** 그 길에서 부두까지 따라갈 도로 조각의 점들 */ via: Point[]; land: number };
type Crossing = { ship: string; path: FerryPath; board: number; alight: number; /** 하루 가운데 이 항구를 떠나는 시각(ms) */ departMs: number; durationMs: number };
export type FerryNetwork = { ports: FerryPort[]; landCells: Map<number, number>; cellDeg: number; crossings: Map<number, Map<number, Crossing[]>> };
/** 화면이 서버에 내는 배 이동: 걷는 길들과 그 사이에 타는 배의 [타는 항구, 내리는 항구]. 시각은 받는 쪽이 시간표로 계산한다. */
export type FerryVoyage = { walks: Point[][]; rides: [from: number, to: number][] };

const loadLands = loadOnce("/map-assets/ferry-lands.json", (data) => data as { cellDeg: number; roads: ([lat: number, lon: number, land: number, via?: [number, number][]] | null)[]; lands: number[][] });

export const loadFerryNetwork = async (origin?: string): Promise<FerryNetwork> => {
  const [{ ports, ships }, { cellDeg, roads, lands }] = await Promise.all([loadSchedule(origin), loadLands(origin)]);
  if (ports.length !== roads.length) throw new Error("ferry-lands.json을 다시 구워야 합니다");
  const landCells = new Map<number, number>();
  lands.forEach((deltas, land) => {
    let cell = 0;
    for (const delta of deltas) landCells.set((cell += delta), land);
  });
  const crossings: FerryNetwork["crossings"] = new Map();
  for (const { name, trips } of ships) for (const { depart, minutes, path } of trips) {
    const total = path.at[path.at.length - 1];
    path.halts.forEach((from, i) => path.halts.slice(i + 1).forEach((to) => {
      if (from.port === to.port || !roads[from.port] || !roads[to.port]) return;
      const share = (point: number): number => (path.at[point] / total) * minutes * 60_000;
      const byPort = crossings.get(from.port) ?? new Map<number, Crossing[]>();
      crossings.set(from.port, byPort);
      const list = byPort.get(to.port) ?? [];
      byPort.set(to.port, list);
      list.push({ ship: name, path, board: from.point, alight: to.point, departMs: depart * 60_000 + share(from.point), durationMs: share(to.point) - share(from.point) });
    }));
  }
  return {
    ports: ports.map(([name, lat, lon], i) => {
      const road = roads[i];
      return { name, lat, lon, road: road && { lat: road[0], lon: road[1] }, via: (road?.[3] ?? []).map(([lat, lon]) => ({ lat, lon })), land: road ? road[2] : -1 };
    }),
    landCells, cellDeg, crossings,
  };
};

/** 이 자리의 땅 번호. 0은 본토(또는 배가 닿지 않는 곳)다. */
const landAt = (net: FerryNetwork, p: Point): number =>
  net.landCells.get(Math.floor(p.lat / net.cellDeg) * 100_000 + Math.floor(p.lon / net.cellDeg)) ?? 0;

export const needsFerry = (net: FerryNetwork, from: Point, to: Point): boolean => landAt(net, from) !== landAt(net, to);

const metresBetween = (a: Point, b: Point): number => distanceM([a.lat, a.lon], [b.lat, b.lon]);

/** 항구에 닿은 뒤 가장 먼저 건너편에 내려 주는 배 */
const nextCrossing = (list: readonly Crossing[], readyAt: number): Crossing & { departAt: number; arriveAt: number } => {
  const boardAt = readyAt + BOARDING_MS;
  const ready = (boardAt + KST_OFFSET_MINUTES * 60_000) % DAY_MS;
  return list.map((c) => {
    const departAt = boardAt + ((c.departMs - ready) % DAY_MS + DAY_MS) % DAY_MS;
    return { ...c, departAt, arriveAt: departAt + c.durationMs };
  }).reduce((a, b) => (b.arriveAt < a.arriveAt ? b : a));
};

/** 가장 일찍 도착하는 배편들. 갈 수 없으면 null. 걷는 길이는 직선 거리로 어림한다. */
export const planFerry = (net: FerryNetwork, from: Point, to: Point, now: number, banned: ReadonlySet<number> = new Set()): FerryVoyage["rides"] | null => {
  const walkMs = (a: Point, b: Point): number => (metresBetween(a, b) * 1.4 / UNIT_SPEED_MPS) * 1000;
  const fromLand = landAt(net, from), toLand = landAt(net, to);
  const at = net.ports.map((port, i) => (port.land === fromLand && !banned.has(i) ? now + walkMs(from, port) : Infinity));
  const came = new Map<number, { port: number; ride: boolean }>();
  const open = new Set(net.ports.keys());
  let best = { port: -1, at: Infinity };
  for (;;) {
    let port = -1;
    for (const i of open) if (at[i] < (at[port] ?? Infinity)) port = i;
    if (port < 0 || at[port] >= best.at) break;
    open.delete(port);
    const here = net.ports[port];
    const relax = (next: number, arriveAt: number, ride: boolean): void => {
      if (banned.has(next) || arriveAt >= at[next]) return;
      at[next] = arriveAt;
      came.set(next, { port, ride });
    };
    if (here.land === toLand && came.has(port)) {
      const arriveAt = at[port] + walkMs(here, to);
      if (arriveAt < best.at) best = { port, at: arriveAt };
    }
    net.crossings.get(port)?.forEach((list, next) => relax(next, nextCrossing(list, at[port]).arriveAt, true));
    net.ports.forEach((other, next) => { if (other.land === here.land) relax(next, at[port] + walkMs(here, other), false); });
  }
  if (best.port < 0) return null;
  const rides: FerryVoyage["rides"] = [];
  for (let port = best.port, step = came.get(port); step; port = step.port, step = came.get(port)) if (step.ride) rides.unshift([step.port, port]);
  return rides;
};

/** 걷는 길과 배편을 이어 이동 주문의 경로와 시각을 만든다. 걷는 길이 항구에 닿지 않거나 없는 배편이면 null. */
export const scheduleVoyage = (net: FerryNetwork, voyage: FerryVoyage, startedAt: number): { path: Point[]; rides: FerryRide[]; endsAt: number } | null => {
  const { walks, rides } = voyage;
  const start = walks[0]?.[0];
  if (!start || rides.length === 0 || walks.length !== rides.length + 1 || walks.some((walk) => walk.length === 0)) return null;
  const path: Point[] = [];
  const lengthM = (): number => {
    const end = path[path.length - 1];
    return movePathLengthM({ fromLat: start.lat, fromLon: start.lon, lat: end.lat, lon: end.lon, via: null, path });
  };
  const out: FerryRide[] = [];
  let now = startedAt, metres = 0;
  for (const [i, walk] of walks.entries()) {
    const landed = rides[i - 1], next = rides[i];
    if (landed && metresBetween(net.ports[landed[1]], walk[0]) > 100) return null;
    path.push(...walk);
    const walkedM = lengthM();
    now += ((walkedM - metres) / UNIT_SPEED_MPS) * 1000;
    metres = walkedM;
    if (!next) break;
    const list = net.crossings.get(next[0])?.get(next[1]);
    if (!list || metresBetween(net.ports[next[0]], walk[walk.length - 1]) > 100) return null;
    const ship = nextCrossing(list, now);
    path.push(...ship.path.points.slice(ship.board, ship.alight + 1).map(([lat, lon]) => ({ lat, lon })));
    metres = lengthM();
    out.push({ ship: ship.ship, from: net.ports[next[0]].name, to: net.ports[next[1]].name, startM: walkedM, endM: metres, dockAt: now, departAt: ship.departAt, arriveAt: ship.arriveAt });
    now = ship.arriveAt;
  }
  return { path, rides: out, endsAt: now };
};
