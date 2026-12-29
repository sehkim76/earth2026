/** 여객선 뱃길·역마차(KTX) 철로와 시간표. 위치는 시각만으로 정해져서 누구에게나 같은 곳에 보인다. */

import { isHoliday } from "@/lib/holidays";
import { STATIONS, TOWNS } from "@/lib/towns";
import { UNIT_SPEED_MPS, movePathLengthM, type FerryRide } from "@/lib/units";

type Point = { lat: number; lon: number };
type LatLon = [lat: number, lon: number];
type FerryPath = { from: string; to: string; points: LatLon[]; /** 출발점부터 각 점까지 거리(m) */ at: number[]; /** 서는 항구와 뱃길 점 번호 */ halts: { port: number; point: number }[] };
type FerryTrip = { depart: number; minutes: number; path: FerryPath };
export type FerryShip = { name: string; trips: FerryTrip[] };
export type FerryPosition = { sailing: boolean; lat: number; lon: number; /** 북쪽에서 시계 방향 각도 */ course: number; path: FerryPath };

const DAY_MINUTES = 1440;
const KST_OFFSET_MINUTES = 540;
/** 밤에는 실제 편이 없어, 낮 편을 12시간 뒤에 한 번 더 보낸다 */
const NIGHT_SHIFT_MINUTES = 720;

/** 배가 하루 일을 마친 뒤부터 다음 날 첫 편 전까지 들어가는 밤 편 */
const nightTrips = (trips: readonly FerryTrip[]): FerryTrip[] => {
  const first = Math.min(...trips.map((trip) => trip.depart)), last = Math.max(...trips.map((trip) => trip.depart + trip.minutes));
  return trips.map((trip) => ({ ...trip, depart: trip.depart + NIGHT_SHIFT_MINUTES }))
    .filter((trip) => trip.depart >= last && trip.depart + trip.minutes <= first + DAY_MINUTES)
    .map((trip) => ({ ...trip, depart: trip.depart % DAY_MINUTES }));
};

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

/** 점마다 출발점부터의 거리(m) */
const metersAlong = (points: readonly LatLon[]): number[] => {
  const at = [0];
  for (let i = 1; i < points.length; i += 1) at.push(at[i - 1] + distanceM(points[i - 1], points[i]));
  return at;
};

const loadSchedule = loadOnce("/map-assets/ferry-schedule.json", (data): { ports: [string, number, number][]; ships: FerryShip[] } => {
  const raw = data as { ports: [string, number, number][]; paths: [string, string, LatLon[], number[]][]; ships: [string, [number, number, number][]][] };
  const paths = raw.paths.map(([from, to, points, stops]): FerryPath => {
    const at = metersAlong(points);
    const halts = Array.from({ length: stops.length / 2 }, (_, i) => ({ port: stops[i * 2], point: stops[i * 2 + 1] }));
    return { from, to, points, at, halts };
  });
  return {
    ports: raw.ports,
    ships: raw.ships.map(([name, rows]) => {
      const trips = rows.map(([depart, minutes, path]) => ({ depart, minutes, path: paths[path] }));
      return { name, trips: [...trips, ...nightTrips(trips)] };
    }),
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

/** 그 자리와 나아가는 방향. 짧은 꺾임에 머리가 흔들리지 않게 앞뒤 200m를 이은 방향을 본다. */
const poseAt = (path: FerryPath, meters: number): { lat: number; lon: number; course: number } => {
  const [lat, lon] = pointAt(path, meters);
  const back = pointAt(path, meters - 200), ahead = pointAt(path, meters + 200);
  return { lat, lon, course: (Math.atan2((ahead[1] - back[1]) * Math.cos((lat * Math.PI) / 180), ahead[0] - back[0]) * 180) / Math.PI };
};

/** 지금 배가 있는 곳. 가장 최근에 떠난 편을 따라가고, 다 갔으면 그 항구에 머문다. 머무는 배는 들어온 뱃길을 따라 berthM만큼 물러나 바다에 선다. */
export const ferryPosition = (ship: FerryShip, nowMs: number, berthM = 0): FerryPosition => {
  const minute = (nowMs / 60_000 + KST_OFFSET_MINUTES) % DAY_MINUTES;
  const elapsed = (trip: FerryTrip): number => (minute - trip.depart + DAY_MINUTES) % DAY_MINUTES;
  const trip = ship.trips.reduce((a, b) => (elapsed(b) < elapsed(a) ? b : a));
  const total = trip.path.at[trip.path.at.length - 1];
  const sailing = elapsed(trip) < trip.minutes;
  const meters = sailing ? (elapsed(trip) / trip.minutes) * total : total - Math.min(berthM, total / 2);
  return { sailing, ...poseAt(trip.path, meters), path: trip.path };
};

/** 배가 그 뱃길 점을 지나는 시각 (떠난 날 0시부터 ms) */
const passMs = ({ depart, minutes, path }: FerryTrip, point: number): number => (depart + (path.at[point] / path.at[path.at.length - 1]) * minutes) * 60_000;

export type HarborFerries = { /** 이 항구에 오는 여객선 */ ships: number; /** 지금 머무는 여객선 */ docked: number; next: { name: string; /** 그 뒤에 서는 항구들 */ stops: string[]; departAt: number }[] };

/** 이 항구에 서는 여객선. 여객선이 다니지 않는 항구면 null. */
export const harborFerries = async (site: Point, nowMs: number, count: number): Promise<HarborFerries | null> => {
  const { ports, ships } = await loadSchedule();
  // 시간표의 항구는 전국 항구와 같은 자리다. 없는 항구는 가장 가까운 것도 500m 넘게 떨어져 있다
  const port = ports.findIndex(([, lat, lon]) => distanceM([site.lat, site.lon], [lat, lon]) < 300);
  const next = ships.flatMap(({ name, trips }) => trips.flatMap((trip) => trip.path.halts.slice(0, -1).flatMap((halt, i) => halt.port !== port ? [] : [{
    name, departAt: nextDeparture(nowMs, passMs(trip, halt.point), 127),
    stops: [...new Set(trip.path.halts.slice(i + 1).filter((stop) => stop.port !== port).map((stop) => ports[stop.port][0]))],
  }]))).sort((a, b) => a.departAt - b.departAt);
  if (!next.length) return null;
  return {
    ships: new Set(next.map(({ name }) => name)).size,
    docked: ships.filter((ship) => {
      const { sailing, path } = ferryPosition(ship, nowMs);
      return !sailing && path.halts[path.halts.length - 1].port === port;
    }).length,
    next: next.slice(0, count),
  };
};

/** 역마차 한 편. days는 첫 역을 떠나는 요일(월=1 … 일=64), minutes는 path.halts의 역마다 지나는 분(떠난 날 0시부터). */
export type Train = { name: string; days: number; path: FerryPath; minutes: number[] };

export const loadRails = loadOnce("/map-assets/rails.json", (data): { lines: LatLon[][]; trains: Train[] } => {
  const raw = data as { lines: LatLon[][]; tracks: [number, number, LatLon[]][]; trains: [string, number, number[]][] };
  const tracks = new Map<string, LatLon[]>();
  for (const [a, b, points] of raw.tracks) {
    tracks.set(`${a}-${b}`, points);
    tracks.set(`${b}-${a}`, points.toReversed());
  }
  const paths = new Map<string, FerryPath>();
  const pathOf = (stops: readonly number[]): FerryPath => {
    const points: LatLon[] = [], halts = [{ port: stops[0], point: 0 }];
    for (let i = 1; i < stops.length; i += 1) {
      const track = tracks.get(`${stops[i - 1]}-${stops[i]}`);
      if (!track) throw new Error("rails.json을 다시 구워야 합니다");
      points.push(...(i > 1 ? track.slice(1) : track));
      halts.push({ port: stops[i], point: points.length - 1 });
    }
    return { from: STATIONS[stops[0]].name, to: STATIONS[stops[stops.length - 1]].name, points, at: metersAlong(points), halts };
  };
  const trains = raw.trains.map(([name, days, times]) => {
    const stops = times.filter((_, i) => i % 2 === 0), key = stops.join();
    const path = paths.get(key) ?? pathOf(stops);
    paths.set(key, path);
    return { name: `역마차 ${name}`, days, path, minutes: times.filter((_, i) => i % 2 === 1) };
  });
  // 밤 11시부터 새벽 5시 사이에 떠나는 밤 편
  const night = trains.filter(({ minutes: [start] }) => start >= 11 * 60 && start < 17 * 60)
    .map((train) => ({ ...train, name: `${train.name} 밤편`, minutes: train.minutes.map((minute) => minute + NIGHT_SHIFT_MINUTES) }));
  return { lines: raw.lines, trains: [...trains, ...night] };
});

/** 역마차가 따르는 요일 (월 0 … 일 6, 한국 시각). 1970년 1월 1일은 목요일이다. 시간표에 공휴일 운행이 따로 없어 일요일로 본다. */
const serviceDayOf = (ms: number): number => {
  const day = Math.floor((ms / 60_000 + KST_OFFSET_MINUTES) / DAY_MINUTES);
  return isHoliday(day) ? 6 : (day + 3) % 7;
};

/** 지금 달리는 역마차의 자리. 달리지 않으면 null. */
export const trainPosition = ({ days, path, minutes }: Train, nowMs: number): { lat: number; lon: number; course: number } | null => {
  const minute = (nowMs / 60_000 + KST_OFFSET_MINUTES) % DAY_MINUTES;
  // 자정을 넘겨 달리는 어제 편도 본다
  for (const back of [0, 1]) {
    const at = minute + back * DAY_MINUTES;
    if (at < minutes[0] || at >= minutes[minutes.length - 1] || !((days >> serviceDayOf(nowMs - back * DAY_MS)) & 1)) continue;
    const i = minutes.findIndex((m) => m > at);
    const [a, b] = [path.at[path.halts[i - 1].point], path.at[path.halts[i].point]];
    return poseAt(path, a + ((b - a) * (at - minutes[i - 1])) / (minutes[i] - minutes[i - 1]));
  }
  return null;
};

/** 이 역참을 다음에 떠나는 역마차들 */
export const nextTrains = (trains: readonly Train[], station: number, nowMs: number, count: number): { name: string; to: string; departAt: number }[] =>
  trains.flatMap((train) => train.path.halts.slice(0, -1).flatMap(({ port }, i) =>
    port === station ? [{ name: train.name, to: train.path.to, departAt: nextDeparture(nowMs, train.minutes[i] * 60_000, train.days) }] : []))
    .sort((a, b) => a.departAt - b.departAt).slice(0, count);

// ---------------------------------------------------------------------------
// 부대가 배와 역마차를 타는 이동 (지도·서버 공용 순수 계산)
// ---------------------------------------------------------------------------

/** 항구·역에서 배나 역마차에 옮겨 타는 데 드는 시간 */
const BOARDING_MS = 60_000;
const DAY_MS = DAY_MINUTES * 60_000;

/** readyAt 뒤로 가장 먼저 떠나는 시각. departMs는 운행하는 날 0시부터의 시간이라 하루를 넘을 수 있다. */
const nextDeparture = (readyAt: number, departMs: number, days: number): number => {
  const late = Math.floor(departMs / DAY_MS);
  const clock = (readyAt + KST_OFFSET_MINUTES * 60_000) % DAY_MS;
  let departAt = readyAt + ((departMs - clock) % DAY_MS + DAY_MS) % DAY_MS;
  while (!((days >> serviceDayOf(departAt - late * DAY_MS)) & 1)) departAt += DAY_MS;
  return departAt;
};

type FerryPort = Point & { name: string; /** 항구에서 가장 가까운 길. 길이 없는 섬에는 내리지 않는다. */ road: Point | null; /** 그 길에서 부두까지 따라갈 도로 조각의 점들 */ via: Point[]; land: number };
type Crossing = { ship: string; path: FerryPath; board: number; alight: number; /** 떠난 날 0시부터 이 항구를 떠나는 시각(ms) */ departMs: number; durationMs: number; days: number; /** 역마차가 지나는 역: 뱃길 점 번호와 떠난 뒤의 시간(ms) */ stops?: [point: number, ms: number][] };
export type FerryNetwork = { ports: FerryPort[]; landCells: Map<number, number>; cellDeg: number; crossings: Map<number, Map<number, Crossing[]>> };
/** 화면이 서버에 내는 이동: 걷는 길들과 그 사이에 타는 배·역마차의 [타는 곳, 내리는 곳]. 시각은 받는 쪽이 시간표로 계산한다. */
export type FerryVoyage = { walks: Point[][]; rides: [from: number, to: number][] };

const loadLands = loadOnce("/map-assets/ferry-lands.json", (data) => data as { cellDeg: number; roads: ([lat: number, lon: number, land: number, via?: [number, number][]] | null)[]; lands: number[][] });

export const loadFerryNetwork = async (origin?: string): Promise<FerryNetwork> => {
  const [{ ports, ships }, { cellDeg, roads, lands }, { trains }] = await Promise.all([loadSchedule(origin), loadLands(origin), loadRails(origin)]);
  if (ports.length !== roads.length) throw new Error("ferry-lands.json을 다시 구워야 합니다");
  const landCells = new Map<number, number>();
  lands.forEach((deltas, land) => {
    let cell = 0;
    for (const delta of deltas) landCells.set((cell += delta), land);
  });
  const crossings: FerryNetwork["crossings"] = new Map();
  const addCrossing = (from: number, to: number, crossing: Crossing): void => {
    const byPort = crossings.get(from) ?? new Map<number, Crossing[]>();
    crossings.set(from, byPort);
    const list = byPort.get(to) ?? [];
    byPort.set(to, list);
    list.push(crossing);
  };
  for (const { name, trips } of ships) for (const trip of trips) {
    const { path } = trip;
    path.halts.forEach((from, i) => path.halts.slice(i + 1).forEach((to) => {
      if (from.port === to.port || !roads[from.port] || !roads[to.port]) return;
      addCrossing(from.port, to.port, { ship: name, path, board: from.point, alight: to.point, departMs: passMs(trip, from.point), durationMs: passMs(trip, to.point) - passMs(trip, from.point), days: 127 });
    }));
  }
  // 역은 항구 뒤에 이어 번호를 매긴다. 역참은 길가에 있어 바로 걸어 닿는다
  for (const { name, days, path, minutes } of trains) path.halts.forEach((from, i) => path.halts.slice(i + 1).forEach((to, k) => {
    const since = (halt: number): number => (minutes[halt] - minutes[i]) * 60_000;
    addCrossing(ports.length + from.port, ports.length + to.port, {
      ship: name, path, board: from.point, alight: to.point, departMs: minutes[i] * 60_000, durationMs: since(i + 1 + k), days,
      stops: path.halts.slice(i + 1, i + 1 + k).map(({ point }, n) => [point, since(i + 1 + n)]),
    });
  }));
  const net: FerryNetwork = {
    ports: ports.map(([name, lat, lon], i) => {
      const road = roads[i];
      return { name: `${name}항`, lat, lon, road: road && { lat: road[0], lon: road[1] }, via: (road?.[3] ?? []).map(([lat, lon]) => ({ lat, lon })), land: road ? road[2] : -1 };
    }),
    landCells, cellDeg, crossings,
  };
  net.ports.push(...STATIONS.map(({ name, lat, lon }) => ({ name, lat, lon, road: { lat, lon }, via: [], land: landAt(net, { lat, lon }) })));
  return net;
};

/** 이 자리의 땅 번호. 0은 본토(또는 배가 닿지 않는 곳)다. */
const landAt = (net: FerryNetwork, p: Point): number =>
  net.landCells.get(Math.floor(p.lat / net.cellDeg) * 100_000 + Math.floor(p.lon / net.cellDeg)) ?? 0;

export const needsFerry = (net: FerryNetwork, from: Point, to: Point): boolean => landAt(net, from) !== landAt(net, to);

const metresBetween = (a: Point, b: Point): number => distanceM([a.lat, a.lon], [b.lat, b.lon]);

/** 배나 역마차를 한 번 타는 운임 (금): 5금에 10km마다 1금을 더한다. 부산~서울이 47금쯤이다. */
export const rideFare = (metres: number): number => 5 + Math.round(metres / 10_000);

/** 역마차 한 편에 함께 탈 수 있는 부대 수 */
export const TRAIN_UNIT_CAP = 50;

/** 이 구간을 타고 가는 동안 한순간이라도 자리가 모두 차는가. riders는 다른 부대들이 타는 구간이다. */
export const isTrainFull = (riders: readonly FerryRide[], ship: string, departAt: number, arriveAt: number): boolean => {
  // 같은 이름의 편은 하루에 한 번 다녀서 시간이 겹치면 같은 역마차다
  const aboard = riders.filter((ride) => ride.ship === ship && ride.departAt < arriveAt && ride.arriveAt > departAt);
  return [departAt, ...aboard.map((ride) => ride.departAt)].some((at) =>
    at >= departAt && aboard.filter((ride) => ride.departAt <= at && ride.arriveAt > at).length >= TRAIN_UNIT_CAP);
};

/** 항구나 역에 닿은 뒤 가장 먼저 저쪽에 내려 주는 편. 자리가 찬 역마차는 건너뛴다. */
const nextCrossing = (list: readonly Crossing[], readyAt: number, riders: readonly FerryRide[] = []): Crossing & { departAt: number; arriveAt: number } => {
  const boardAt = readyAt + BOARDING_MS;
  return list.map((c) => {
    let departAt = nextDeparture(boardAt, c.departMs, c.days);
    while (c.stops && isTrainFull(riders, c.ship, departAt, departAt + c.durationMs)) departAt = nextDeparture(departAt + 1, c.departMs, c.days);
    return { ...c, departAt, arriveAt: departAt + c.durationMs };
  }).reduce((a, b) => (b.arriveAt < a.arriveAt ? b : a));
};

export type FerryPier = Point & { name: string; /** 갈 수 있는 항구마다 다니는 배편 */ lines: { to: string; list: Crossing[] }[] };

/** 부대가 여객선을 탈 수 있지만 항구 표시가 없는 선착장 */
export const loadFerryPiers = async (): Promise<FerryPier[]> => {
  const { ports, crossings } = await loadFerryNetwork();
  return [...crossings].map(([i, byPort]) => ({
    name: `${ports[i].name.replace(/항$/, "")} 나루터`, lat: ports[i].lat, lon: ports[i].lon,
    lines: [...byPort].map(([to, list]) => ({ to: ports[to].name, list })),
  })).filter((pier) => !TOWNS.some((town) => metresBetween(town, pier) < 300));
};

/** 이 나루터에서 지금 탈 수 있는 다음 배편. 먼저 떠나는 차례로 준다. */
export const nextFerries = (pier: FerryPier, nowMs: number): { to: string; departAt: number; minutes: number; fare: number }[] =>
  pier.lines.map(({ to, list }) => {
    const { departAt, durationMs, path, board, alight } = nextCrossing(list, nowMs);
    return { to, departAt, minutes: Math.round(durationMs / 60_000), fare: rideFare(path.at[alight] - path.at[board]) };
  }).sort((a, b) => a.departAt - b.departAt);

/** 가장 일찍 도착하는 배편과 역마차 편들. 갈 수 없거나 걷는 편이 빠르면 null. 걷는 길이는 직선 거리로 어림한다. riders는 역마차에 자리를 잡은 부대들로, 자리가 찬 편 대신 다른 역이나 갈아타는 길도 찾는다. */
export const planFerry = (net: FerryNetwork, from: Point, to: Point, now: number, banned: ReadonlySet<number> = new Set(), riders: readonly FerryRide[] = []): FerryVoyage["rides"] | null => {
  const walkMs = (a: Point, b: Point): number => (metresBetween(a, b) * 1.4 / UNIT_SPEED_MPS) * 1000;
  const fromLand = landAt(net, from), toLand = landAt(net, to);
  const at = net.ports.map((port, i) => (port.land === fromLand && !banned.has(i) ? now + walkMs(from, port) : Infinity));
  const came = new Map<number, { port: number; ride: boolean }>();
  const open = new Set(net.ports.keys());
  let best = { port: -1, at: fromLand === toLand ? now + walkMs(from, to) : Infinity };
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
    net.crossings.get(port)?.forEach((list, next) => relax(next, nextCrossing(list, at[port], riders).arriveAt, true));
    net.ports.forEach((other, next) => { if (other.land === here.land) relax(next, at[port] + walkMs(here, other), false); });
  }
  if (best.port < 0) return null;
  const rides: FerryVoyage["rides"] = [];
  for (let port = best.port, step = came.get(port); step; port = step.port, step = came.get(port)) if (step.ride) rides.unshift([step.port, port]);
  return rides.length ? rides : null;
};

/** 떠나기 전에 보여 주는 어림: 도착 시각과 운임. 걷는 길이는 planFerry처럼 직선 거리로 어림한다. 갈 수 없으면 null. */
export const estimateTrip = (net: FerryNetwork, from: Point, to: Point, now: number, gold: number): { arriveAt: number; fare: number } | null => {
  const walkMs = (a: Point, b: Point): number => (metresBetween(a, b) * 1.4 / UNIT_SPEED_MPS) * 1000;
  const sea = needsFerry(net, from, to);
  const rides = planFerry(net, from, to, now);
  const walk = sea ? null : { arriveAt: now + walkMs(from, to), fare: 0 };
  if (!rides) return walk;
  let at = now, fare = 0, here = from;
  for (const [board, alight] of rides) {
    const ride = nextCrossing(net.crossings.get(board)!.get(alight)!, at + walkMs(here, net.ports[board]));
    at = ride.arriveAt;
    fare += rideFare(ride.path.at[ride.alight] - ride.path.at[ride.board]);
    here = net.ports[alight];
  }
  // 금이 모자라면 뭍에서는 걸어간다
  return !sea && fare > gold ? walk : { arriveAt: at + walkMs(here, to), fare };
};

/** 걷는 길과 배편·역마차 편을 이어 이동 주문의 경로와 시각을 만든다. 걷는 길이 항구에 닿지 않거나 없는 배편이면 null. riders는 역마차에 자리를 잡은 다른 부대들이다. */
export const scheduleVoyage = (net: FerryNetwork, voyage: FerryVoyage, startedAt: number, riders: readonly FerryRide[] = []): { path: Point[]; rides: FerryRide[]; endsAt: number } | null => {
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
    const ship = nextCrossing(list, now, riders);
    path.push(...ship.path.points.slice(ship.board, ship.alight + 1).map(([lat, lon]) => ({ lat, lon })));
    metres = lengthM();
    const along = (point: number): number => walkedM + ((metres - walkedM) * (ship.path.at[point] - ship.path.at[ship.board])) / (ship.path.at[ship.alight] - ship.path.at[ship.board]);
    out.push({ ship: ship.ship, from: net.ports[next[0]].name, to: net.ports[next[1]].name, startM: walkedM, endM: metres, dockAt: now, departAt: ship.departAt, arriveAt: ship.arriveAt, fare: rideFare(metres - walkedM), ...(ship.stops ? { stops: ship.stops.map(([point, ms]) => [along(point), ship.departAt + ms]) } : {}) });
    now = ship.arriveAt;
  }
  return { path, rides: out, endsAt: now };
};
