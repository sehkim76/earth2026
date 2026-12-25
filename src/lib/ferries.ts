/** 여객선 뱃길과 시간표. 배 위치는 시각만으로 정해져서 누구에게나 같은 곳에 보인다. */

type LatLon = [lat: number, lon: number];
type FerryPath = { from: string; to: string; points: LatLon[]; /** 출발점부터 각 점까지 거리(m) */ at: number[] };
type FerryTrip = { depart: number; minutes: number; path: FerryPath };
export type FerryShip = { name: string; trips: FerryTrip[] };
export type FerryPosition = { sailing: boolean; lat: number; lon: number; /** 북쪽에서 시계 방향 각도 */ course: number; path: FerryPath };

const DAY_MINUTES = 1440;
const KST_OFFSET_MINUTES = 540;

const distanceM = (a: LatLon, b: LatLon): number =>
  Math.hypot((b[0] - a[0]) * 110_540, (b[1] - a[1]) * 111_320 * Math.cos((a[0] * Math.PI) / 180));

const loadOnce = <T>(url: string, parse: (data: unknown) => T): (() => Promise<T>) => {
  let promise: Promise<T> | null = null;
  return () => (promise ??= fetch(url).then(async (response) => {
    if (!response.ok) throw new Error(`${url} ${response.status}`);
    return parse(await response.json());
  }).catch((error: unknown) => {
    promise = null;
    throw error;
  }));
};

export const loadFerryLines = loadOnce("/map-assets/ferries.json", (data) => (data as { lines: LatLon[][] }).lines);

export const loadFerryShips = loadOnce("/map-assets/ferry-schedule.json", (data): FerryShip[] => {
  const raw = data as { paths: [string, string, LatLon[]][]; ships: [string, [number, number, number][]][] };
  const paths = raw.paths.map(([from, to, points]): FerryPath => {
    const at = [0];
    for (let i = 1; i < points.length; i += 1) at.push(at[i - 1] + distanceM(points[i - 1], points[i]));
    return { from, to, points, at };
  });
  return raw.ships.map(([name, trips]) => ({
    name,
    trips: trips.map(([depart, minutes, path]) => ({ depart, minutes, path: paths[path] })),
  }));
});

const pointAt = (path: FerryPath, meters: number): LatLon => {
  const { points, at } = path;
  let i = 1;
  while (i < at.length - 1 && at[i] < meters) i += 1;
  const t = Math.min(1, Math.max(0, (meters - at[i - 1]) / (at[i] - at[i - 1] || 1)));
  return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t];
};

/** 지금 배가 있는 곳. 가장 최근에 떠난 편을 따라가고, 다 갔으면 그 항구에 머문다. */
export const ferryPosition = (ship: FerryShip, nowMs: number): FerryPosition => {
  const minute = (nowMs / 60_000 + KST_OFFSET_MINUTES) % DAY_MINUTES;
  const elapsed = (trip: FerryTrip): number => (minute - trip.depart + DAY_MINUTES) % DAY_MINUTES;
  const trip = ship.trips.reduce((a, b) => (elapsed(b) < elapsed(a) ? b : a));
  const total = trip.path.at[trip.path.at.length - 1];
  const meters = Math.min(1, elapsed(trip) / trip.minutes) * total;
  const [lat, lon] = pointAt(trip.path, meters);
  // 짧은 꺾임에 뱃머리가 흔들리지 않게 앞뒤 200m를 이은 방향을 본다
  const back = pointAt(trip.path, meters - 200), ahead = pointAt(trip.path, meters + 200);
  const course = (Math.atan2((ahead[1] - back[1]) * Math.cos((lat * Math.PI) / 180), ahead[0] - back[0]) * 180) / Math.PI;
  return { sailing: meters < total, lat, lon, course, path: trip.path };
};
