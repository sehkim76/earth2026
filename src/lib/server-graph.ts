/**
 * 서버 통합 그래프 라우팅 (2계층).
 * L1: index bbox + adjacency로 경로 주변 동 집합 선정.
 * L2: 해당 동 그래프만 HTTP 로드 후 기존 searchGraphs로 스티칭 + A*.
 * fs 직접 참조 금지 (public 전체가 람다에 포함되면 262MB 제한 초과) — HTTP + 메모리 캐시.
 */

import { gunzipSync } from "zlib";

import { Prisma } from "@/generated/prisma/client";
import { castleOnPath, pointBlocked, routeBlocks, type CastleBlock } from "@/lib/castle-blocks";
import { ensureDongRaster, isWalkableServer } from "@/lib/server-walkable";
import { clearStitchedCache, parseGraphData, searchGraphs, type GraphData } from "@/lib/walkable-graph";
import prisma from "@/lib/prismadb";

let graphBaseUrl = "";
const graphMemCache = new Map<string, GraphData | null>();
const GRAPH_MEM_LIMIT = 800;

let indexCache: Record<string, [number, number, number, number]> | null = null;
/** 전국 길목 [lat, lon, [이웃 번호, 도로 거리(m), …]] (scripts/bake-route-hubs.mjs) */
type RouteHub = [lat: number, lon: number, links: number[]];
let hubCache: RouteHub[] | null = null;
/** 0.1도 칸 → 그 칸에 걸친 동. 경로 점마다 전국 3,500개 동을 훑지 않게 한다. */
const dongCells = new Map<number, Array<[dong: string, minLon: number, minLat: number, maxLon: number, maxLat: number]>>();
const cellOf = (deg: number): number => Math.floor(deg * 10);

const distM = (aLat: number, aLon: number, bLat: number, bLon: number): number => {
  const kx = 111320 * Math.cos((((aLat + bLat) / 2) * Math.PI) / 180);
  return Math.hypot((bLon - aLon) * kx, (bLat - aLat) * 110540);
};

/** 사각형과 겹치는 동 id 목록. */
const dongsInBbox = (minLat: number, minLon: number, maxLat: number, maxLon: number): string[] => {
  const out = new Set<string>();
  for (let y = cellOf(minLat); y <= cellOf(maxLat); y += 1) {
    for (let x = cellOf(minLon); x <= cellOf(maxLon); x += 1) {
      for (const [dong, dMinLon, dMinLat, dMaxLon, dMaxLat] of dongCells.get(y * 10_000 + x) ?? []) {
        if (dMaxLon >= minLon && dMinLon <= maxLon && dMaxLat >= minLat && dMinLat <= maxLat) out.add(dong);
      }
    }
  }
  return [...out];
};

/** 곧은 구간의 가운데 점을 뺀다. 도로는 양옆 15m까지 지나갈 수 있어 epsM가 그보다 작으면 길을 벗어나지 않는다. */
const thinPath = (points: Array<{ lat: number; lon: number }>, epsM: number): Array<{ lat: number; lon: number }> => {
  const keep = new Set<number>([0, points.length - 1]);
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [s, e] = stack.pop() as [number, number];
    const a = points[s] as { lat: number; lon: number };
    const b = points[e] as { lat: number; lon: number };
    const kx = 111320 * Math.cos((a.lat * Math.PI) / 180);
    const bx = (b.lon - a.lon) * kx;
    const by = (b.lat - a.lat) * 110540;
    const len2 = bx * bx + by * by;
    let dmax = 0;
    let imax = -1;
    for (let i = s + 1; i < e; i += 1) {
      const p = points[i] as { lat: number; lon: number };
      const px = (p.lon - a.lon) * kx;
      const py = (p.lat - a.lat) * 110540;
      const t = len2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
      const d = Math.hypot(px - bx * t, py - by * t);
      if (d > dmax) {
        dmax = d;
        imax = i;
      }
    }
    if (dmax > epsM) {
      keep.add(imax);
      stack.push([s, imax], [imax, e]);
    }
  }
  return points.filter((_, i) => keep.has(i));
};

/** 길목을 찍으러 들어갔다 되돌아 나온 구간을 잘라낸다. 15m는 길찾기가 끊긴 도로를 잇는 거리와 같다. */
const cutBacktracks = (points: Array<{ lat: number; lon: number }>): Array<{ lat: number; lon: number }> => {
  const JOIN_M = 15;
  const MIN_LOOP_M = 60;
  const kx = 111320 * Math.cos(((points[0]?.lat ?? 0) * Math.PI) / 180);
  const dense = points.slice(0, 1);
  const walked = [0];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as { lat: number; lon: number };
    const b = points[i] as { lat: number; lon: number };
    const m = distM(a.lat, a.lon, b.lat, b.lon);
    const n = Math.max(1, Math.ceil(m / 10));
    const base = walked[walked.length - 1] as number;
    for (let k = 1; k <= n; k += 1) {
      dense.push(k === n ? b : { lat: a.lat + ((b.lat - a.lat) * k) / n, lon: a.lon + ((b.lon - a.lon) * k) / n });
      walked.push(base + (m * k) / n);
    }
  }
  const cellKey = (p: { lat: number; lon: number }, dy: number, dx: number): number =>
    (Math.floor((p.lat * 110540) / JOIN_M) + dy) * 10_000_000 + Math.floor((p.lon * kx) / JOIN_M) + dx;
  const cells = new Map<number, number[]>();
  dense.forEach((p, i) => {
    const key = cellKey(p, 0, 0);
    const cell = cells.get(key);
    if (cell) cell.push(i);
    else cells.set(key, [i]);
  });
  const out: Array<{ lat: number; lon: number }> = [];
  for (let i = 0; i < dense.length; i += 1) {
    const p = dense[i] as { lat: number; lon: number };
    out.push(p);
    let back = i;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        for (const j of cells.get(cellKey(p, dy, dx)) ?? []) {
          const q = dense[j] as { lat: number; lon: number };
          if (j > back && (walked[j] as number) - (walked[i] as number) > MIN_LOOP_M && distM(p.lat, p.lon, q.lat, q.lon) < JOIN_M) back = j;
        }
      }
    }
    if (back > i) i = back - 1;
  }
  return out;
};

/** 라우트 핸들러에서 origin을 주입한다. */
export const setGraphBaseUrl = (origin: string): void => {
  graphBaseUrl = origin.replace(/\/$/, "");
};

const fetchJson = async (url: string): Promise<unknown | null> => {
  try {
    const res = await fetch(url, { cache: "force-cache" });
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as unknown;
  } catch {
    return null;
  }
};

const ensureIndex = async (): Promise<boolean> => {
  if (indexCache && hubCache) {
    return true;
  }
  if (!graphBaseUrl) {
    return false;
  }
  const [indexData, hubData] = await Promise.all([
    fetchJson(`${graphBaseUrl}/walkable/index.json`),
    fetchJson(`${graphBaseUrl}/walkable/hubs.json`),
  ]);
  if (!indexData || typeof indexData !== "object" || !Array.isArray(hubData)) {
    return false;
  }
  indexCache = indexData as Record<string, [number, number, number, number]>;
  hubCache = hubData as RouteHub[];
  dongCells.clear();
  for (const [dong, bbox] of Object.entries(indexCache)) {
    if (!Array.isArray(bbox) || bbox.length !== 4) continue;
    const [minLon, minLat, maxLon, maxLat] = bbox;
    for (let y = cellOf(minLat); y <= cellOf(maxLat); y += 1) {
      for (let x = cellOf(minLon); x <= cellOf(maxLon); x += 1) {
        const key = y * 10_000 + x;
        const cell = dongCells.get(key);
        if (cell) cell.push([dong, minLon, minLat, maxLon, maxLat]);
        else dongCells.set(key, [[dong, minLon, minLat, maxLon, maxLat]]);
      }
    }
  }
  return true;
};

// 동시 라우팅(무법자 계획 병렬화)에서 같은 동 그래프를 중복 조회하지 않도록 진행 중 로드를 공유한다.
const graphInflight = new Map<string, Promise<Map<string, GraphData | null>>>();

/** DB 베이크 우선, 실패 시 HTTP 폴백 (일괄 조회 1회). */
const loadServerGraphMany = async (dongIds: string[]): Promise<Map<string, GraphData | null>> => {
  const out = new Map<string, GraphData | null>();
  const missing = dongIds.filter((id) => {
    const hit = graphMemCache.get(id);
    if (hit !== undefined) {
      out.set(id, hit);
      return false;
    }
    return true;
  });
  if (missing.length === 0) {
    return out;
  }
  const waiting = missing.filter((id) => graphInflight.has(id));
  const toLoad = missing.filter((id) => !graphInflight.has(id));
  if (toLoad.length > 0) {
    const job = fetchServerGraphBatch(toLoad);
    for (const id of toLoad) {
      graphInflight.set(id, job);
    }
    try {
      const loaded = await job;
      for (const [id, g] of loaded) {
        out.set(id, g);
      }
    } finally {
      for (const id of toLoad) {
        if (graphInflight.get(id) === job) {
          graphInflight.delete(id);
        }
      }
    }
  }
  await Promise.all(
    waiting.map(async (id) => {
      const job = graphInflight.get(id);
      const loaded = job ? await job : null;
      out.set(id, loaded?.get(id) ?? graphMemCache.get(id) ?? null);
    }),
  );
  return out;
};

/** 동을 고를 때 두는 여유 (m) */
const DONG_MARGIN_M = 2000;

/** at에서 maxM 안의 도로 위 자리를 가까운 순서로 돌려준다 (도로 조각마다 하나). setGraphBaseUrl을 먼저 부른다. */
export const roadsNear = async (at: { lat: number; lon: number }, maxM: number): Promise<Array<{ lat: number; lon: number }>> => {
  if (!(await ensureIndex())) throw new Error("index_load_failed");
  const ky = 110540, kx = 111320 * Math.cos((at.lat * Math.PI) / 180);
  // 도로는 색인에 적힌 동 네모 밖까지 뻗어 있어 길찾기와 같은 여유를 두고 동을 고른다
  const graphs = await loadServerGraphMany(corridorDongs(at.lat, at.lon, at.lat, at.lon, DONG_MARGIN_M));
  const found: Array<{ lat: number; lon: number; d: number }> = [];
  for (const graph of graphs.values()) {
    for (const chain of graph?.chains ?? []) {
      for (let i = 1; i < chain.length; i += 1) {
        const [ax, ay, bx, by] = [chain[i - 1]!, chain[i]!].flatMap((id) => [(graph!.nodes[id * 2]! - at.lon) * kx, (graph!.nodes[id * 2 + 1]! - at.lat) * ky]) as [number, number, number, number];
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
        const x = ax + dx * t, y = ay + dy * t, d = Math.hypot(x, y);
        if (d <= maxM) found.push({ lat: at.lat + y / ky, lon: at.lon + x / kx, d });
      }
    }
  }
  return found.sort((a, b) => a.d - b.d).map(({ lat, lon }) => ({ lat, lon }));
};

/** 이 자리가 길 위인지. 지도 파일을 읽지 못했으면 null. */
const onRoad = async ({ lat, lon }: { lat: number; lon: number }): Promise<boolean | null> => {
  const dongs = dongsInBbox(lat, lon, lat, lon);
  await Promise.all(dongs.map(ensureDongRaster));
  const seen = dongs.map((dong) => isWalkableServer(dong, lat, lon));
  return seen.includes(true) ? true : seen.includes(false) || !dongs.length ? false : null;
};

/** 길 밖(성·항구)에서 길로 나가는 이만큼은 보지 않는다. 길찾기가 길로 맞추는 거리와 같다. */
const OFF_ROAD_M = 500;
const ROAD_SAMPLES = 24;
/** 진짜 길은 24곳 가운데 한 곳도 잘 벗어나지 않고, 곧은 선은 도시에서도 열 곳쯤 벗어난다. */
const ROAD_MISSES = 5;

/**
 * 화면이 보낸 걷는 길이 정말 길을 따라가는지. 먼 길을 다 보면 읽을 파일이 너무 많아 아무 데나 몇 곳만 본다.
 * 끝(배나 역마차를 타러 가면 toPort)도 길 곁이어야 한다. 지도 파일을 읽지 못한 곳은 막지 않는다.
 */
export const isRoadWalk = async (walk: ReadonlyArray<{ lat: number; lon: number }>, toPort: boolean): Promise<boolean> => {
  const end = walk[walk.length - 1];
  if (!end || !(await ensureIndex())) return true;
  const upTo = [0];
  for (let i = 1; i < walk.length; i += 1) upTo.push(upTo[i - 1]! + distM(walk[i - 1]!.lat, walk[i - 1]!.lon, walk[i]!.lat, walk[i]!.lon));
  const length = upTo[upTo.length - 1]! - OFF_ROAD_M * (toPort ? 2 : 1);
  const spots = length <= 0 ? [] : Array.from({ length: ROAD_SAMPLES }, () => {
    const at = OFF_ROAD_M + Math.random() * length;
    const i = upTo.findIndex((d) => d >= at);
    const a = walk[i - 1]!, b = walk[i]!, t = (at - upTo[i - 1]!) / (upTo[i]! - upTo[i - 1]!);
    return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
  });
  // 끝에서 동서남북 20m
  const around = toPort ? [] : [[0, 0], [18e-5, 0], [-18e-5, 0], [0, 22e-5], [0, -22e-5]].map(([y, x]) => ({ lat: end.lat + y!, lon: end.lon + x! }));
  const [ends, seen] = await Promise.all([Promise.all(around.map(onRoad)), Promise.all(spots.map(onRoad))]);
  return (toPort || ends.some((ok) => ok !== false)) && seen.filter((ok) => ok === false).length <= ROAD_MISSES;
};

/** 캐시에 없는 동 그래프를 실제로 조회한다 (DB 우선, 실패 시 HTTP). 실패는 null로 채운다. */
const fetchServerGraphBatch = async (missing: string[]): Promise<Map<string, GraphData | null>> => {
  const out = new Map<string, GraphData | null>();
  let dbOk = false;
  try {
    const rows = await prisma.$queryRaw<Array<{ dong: string; data: Uint8Array }>>`
      SELECT dong, data FROM route_dong_graphs WHERE dong IN (${Prisma.join(missing)})`;
    for (const row of rows) {
      try {
        const raw = gunzipSync(Buffer.from(row.data)).toString("utf8");
        graphMemCache.set(row.dong, parseGraphData(JSON.parse(raw) as unknown));
      } catch {
        graphMemCache.set(row.dong, null);
      }
    }
    dbOk = true;
  } catch {
    dbOk = false;
  }
  if (dbOk) {
    for (const id of missing) {
      if (!graphMemCache.has(id)) {
        graphMemCache.set(id, null);
      }
    }
  } else {
    // DB 실패 시 기존 HTTP 방식으로 개별 폴백.
    await Promise.all(
      missing.map(async (id) => {
        let parsed: GraphData | null = null;
        try {
          const res = await fetch(`${graphBaseUrl}/walkable/graph/${encodeURIComponent(id)}.json`, {
            cache: "force-cache",
          });
          if (res.ok) {
            parsed = parseGraphData((await res.json()) as unknown);
          }
        } catch {
          parsed = null;
        }
        graphMemCache.set(id, parsed);
      }),
    );
  }
  while (graphMemCache.size > GRAPH_MEM_LIMIT) {
    const oldest = graphMemCache.keys().next();
    if (oldest.done) {
      break;
    }
    graphMemCache.delete(oldest.value);
  }
  for (const id of missing) {
    out.set(id, graphMemCache.get(id) ?? null);
  }
  return out;
};

/** 경로 직선 주변(여유 버퍼) bbox와 겹치는 동 id 목록. */
const corridorDongs = (
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  bufferM: number,
): string[] => {
  const meanLat = (fromLat + toLat) / 2;
  const kx = 111320 * Math.cos((meanLat * Math.PI) / 180);
  const bufLon = bufferM / Math.max(1, kx);
  const bufLat = bufferM / 110540;
  const minLon = Math.min(fromLon, toLon) - bufLon;
  const maxLon = Math.max(fromLon, toLon) + bufLon;
  const minLat = Math.min(fromLat, toLat) - bufLat;
  const maxLat = Math.max(fromLat, toLat) + bufLat;
  return dongsInBbox(minLat, minLon, maxLat, maxLon);
};

/** 출발지에서 목적지까지 도로로 이어진 길목들. 이어지지 않으면 null (바다 건너 등). */
const hubsBetween = (from: { lat: number; lon: number }, to: { lat: number; lon: number }): Array<{ lat: number; lon: number }> | null => {
  const hubs = hubCache ?? [];
  // 양 끝에서는 가까운 길목 여럿으로 나갈 수 있다. 도로는 직선보다 돌아가므로 넉넉히 센다.
  const near = (p: { lat: number; lon: number }): Map<number, number> => new Map(hubs
    .map((hub, i): [number, number] => [i, distM(p.lat, p.lon, hub[0], hub[1]) * 1.5])
    .filter(([, d]) => d < 15_000).sort((a, b) => a[1] - b[1]).slice(0, 8));
  const cost = near(from);
  const goals = near(to);
  const came = new Map<number, number>();
  const open = new Set(cost.keys());
  let best = { hub: -1, cost: Number.POSITIVE_INFINITY };
  while (open.size > 0) {
    let current = -1;
    for (const i of open) if (current < 0 || (cost.get(i) as number) < (cost.get(current) as number)) current = i;
    open.delete(current);
    const at = cost.get(current) as number;
    if (at >= best.cost) break;
    const goal = goals.get(current);
    if (goal !== undefined && at + goal < best.cost) best = { hub: current, cost: at + goal };
    const links = hubs[current]?.[2] ?? [];
    for (let k = 0; k < links.length; k += 2) {
      const next = links[k] as number;
      const total = at + (links[k + 1] as number);
      if (total < (cost.get(next) ?? Number.POSITIVE_INFINITY)) {
        cost.set(next, total);
        came.set(next, current);
        open.add(next);
      }
    }
  }
  if (best.hub < 0) return null;
  const out: Array<{ lat: number; lon: number }> = [];
  for (let i: number | undefined = best.hub; i !== undefined; i = came.get(i)) {
    const hub = hubs[i] as RouteHub;
    out.unshift({ lat: hub[0], lon: hub[1] });
  }
  return out;
};

/** 길찾기 전체 제한 시간 (ms). 화면은 이보다 조금 더 기다린다. */
const ROUTE_DEADLINE_MS = 14_000;

export type ServerRouteResult =
  | { ok: true; path: Array<{ lat: number; lon: number }>; dongs: number; legs: LegReport[]; totalMs: number }
  | { ok: false; reason: string; legs: LegReport[]; totalMs: number };

export type LegReport = {
  li: number;
  aLat: number;
  aLon: number;
  bLat: number;
  bLon: number;
  dongs: number;
  ms: number;
  hit: boolean;
};

/**
 * 서버 통합 그래프 라우팅. 성공 시 상세 경로, 실패 시 reason.
 * 버퍼를 넓혀 재시도하는 것은 호출자(클라이언트 폴백)가 담당한다.
 */
export const findServerRoute = async (
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  castles: readonly CastleBlock[] = [],
): Promise<ServerRouteResult> => {
  const blocks = routeBlocks(castles, { lat: fromLat, lon: fromLon }, { lat: toLat, lon: toLon });
  if (!graphBaseUrl) {
    console.error("[server-route] FAIL reason=no_base_url");
    return { ok: false, reason: "no_base_url", legs: [], totalMs: 0 };
  }
  if (!(await ensureIndex())) {
    console.error("[server-route] FAIL reason=index_load_failed");
    return { ok: false, reason: "index_load_failed", legs: [], totalMs: 0 };
  }
  // 다리별 탐색: 전 구간 한 번에 A*를 돌리면 확장 상한(20만)에 걸려 실패한다.
  // 전국 길목으로 나눠 풀고 잇는다. 짧은 길은 바로 푼다.
  const startedAt = Date.now();
  const from = { lat: fromLat, lon: fromLon };
  const to = { lat: toLat, lon: toLon };
  const hubs = distM(fromLat, fromLon, toLat, toLon) > 8000 ? hubsBetween(from, to) : [];
  if (!hubs) {
    return { ok: false, reason: "no_road", legs: [], totalMs: Date.now() - startedAt };
  }
  // 양 끝 길목은 어림 거리로 골라 길에서 비켜나 있을 수 있다. 거치게 하면 들어갔다 되돌아 나온다
  let joints = [from, ...hubs.slice(1, -1).filter((p) => !pointBlocked(blocks, p)), to];
  let full: Array<{ lat: number; lon: number }> = [];
  let dongsUsed = 0;
  const legReports: LegReport[] = [];
  const finishFail = (reason: string): ServerRouteResult => {
    const totalMs = Date.now() - startedAt;
    console.error(
      `[server-route] FAIL reason=${reason} legs=${joints.length - 1} done=${legReports.filter((l) => l.hit).length} totalMs=${totalMs} ` +
        legReports.map((l) => `#${l.li}:${l.hit ? "ok" : "miss"}/${l.dongs}d/${l.ms}ms`).join(" "),
    );
    return { ok: false, reason, legs: legReports, totalMs };
  };
  // 전체 데드라인 — 초과 시 실패로 돌려 클라이언트 폴백으로 넘긴다.
  const deadline = startedAt + ROUTE_DEADLINE_MS;
  const LEG_BATCH = 4;
  // 이웃한 다리는 거의 같은 동을 지난다: 한 묶음이 합친 그래프 하나를 나눠 쓴다.
  const batchDongs: string[][] = [];
  for (let bi = 1; bi < joints.length; bi += LEG_BATCH) {
    const dongs = new Set<string>();
    for (let li = bi; li < Math.min(joints.length, bi + LEG_BATCH); li += 1) {
      const a = joints[li - 1] as { lat: number; lon: number };
      const b = joints[li] as { lat: number; lon: number };
      for (const d of corridorDongs(a.lat, a.lon, b.lat, b.lon, DONG_MARGIN_M)) dongs.add(d);
    }
    batchDongs.push([...dongs]);
  }
  // 전 구간 그래프를 미리 한꺼번에 읽기 시작한다 (묶음마다 DB를 기다리지 않게).
  const allDongs = [...new Set(batchDongs.flat())].slice(0, GRAPH_MEM_LIMIT - 200);
  for (let i = 0; i < allDongs.length; i += 100) void loadServerGraphMany(allDongs.slice(i, i + 100));
  const searchOnce = async (
    a: { lat: number; lon: number },
    b: { lat: number; lon: number },
    steps: string[],
    shared: string[],
    buffers: readonly number[],
  ): Promise<Array<{ lat: number; lon: number }> | null> => {
    for (const bufferM of buffers) {
      if (Date.now() > deadline) {
        break;
      }
      const useShared = shared.length > 0 && shared.length <= 200;
      const candidates = useShared ? shared : corridorDongs(a.lat, a.lon, b.lat, b.lon, bufferM);
      if (candidates.length === 0) {
        steps.push(`${bufferM}:0dong`);
        continue;
      }
      const targets = candidates.slice(0, 200);
      dongsUsed = Math.max(dongsUsed, targets.length);
      const tLoad = Date.now();
      const loaded = await loadServerGraphMany(targets);
      const loadMs = Date.now() - tLoad;
      const tSearch = Date.now();
      const found = searchGraphs(
        targets.map((d) => loaded.get(d) ?? null),
        a.lat,
        a.lon,
        b.lat,
        b.lon,
        500,
        useShared ? targets.join() : undefined,
        undefined,
        blocks,
      );
      const searchMs = Date.now() - tSearch;
      steps.push(`${bufferM}:${targets.length}d/load${loadMs}/search${searchMs}`);
      if (found && found.length >= 2) {
        return found;
      }
    }
    return null;
  };
  const solveLeg = async (
    li: number,
    a: { lat: number; lon: number },
    b: { lat: number; lon: number },
    shared: string[],
    buffers: readonly number[],
  ): Promise<Array<{ lat: number; lon: number }> | null> => {
    const legStart = Date.now();
    const dongs = 0;
    const steps: string[] = [];
    const found = await searchOnce(a, b, steps, shared, buffers);
    if (found && found.length >= 2) {
      legReports.push({ li, aLat: a.lat, aLon: a.lon, bLat: b.lat, bLon: b.lon, dongs, ms: Date.now() - legStart, hit: true });
      return found;
    }
    console.error(`[server-route] leg miss li=${li} a=${a.lat.toFixed(4)},${a.lon.toFixed(4)} b=${b.lat.toFixed(4)},${b.lon.toFixed(4)} ${steps.join(" ")}`);
    legReports.push({ li, aLat: a.lat, aLon: a.lon, bLat: b.lat, bLon: b.lon, dongs, ms: Date.now() - legStart, hit: false });
    return null;
  };
  const segs: Array<Array<{ lat: number; lon: number }> | null> = [];
  for (let bi = 1; bi < joints.length; bi += LEG_BATCH) {
    if (Date.now() > deadline) {
      return finishFail("timeout");
    }
    segs.push(...await Promise.all(
      joints.slice(bi, bi + LEG_BATCH).map((b, offset) =>
        solveLeg(bi + offset, joints[bi - 1 + offset] as { lat: number; lon: number }, b, batchDongs[(bi - 1) / LEG_BATCH] ?? [], [2000])),
    ));
    clearStitchedCache();
  }
  // 막힌 다리는 중간점 하나를 버리고 이웃 다리와 합쳐 다시 푼다.
  for (let li = segs.findIndex((seg) => !seg); li >= 0; li = segs.findIndex((seg) => !seg)) {
    if (joints.length <= 2) return finishFail("no_path_leg");
    if (Date.now() > deadline) return finishFail("timeout");
    const drop = li + 1 < segs.length ? li + 1 : li;
    joints = joints.filter((_, i) => i !== drop);
    const a = joints[drop - 1] as { lat: number; lon: number };
    const b = joints[drop] as { lat: number; lon: number };
    segs.splice(drop - 1, 2, await solveLeg(drop, a, b, [], joints.length > 2 ? [5000] : [5000, 12000]));
    clearStitchedCache();
  }
  for (const seg of segs) {
    for (const pt of seg ?? []) {
      const last = full[full.length - 1];
      if (!last || last.lat !== pt.lat || last.lon !== pt.lon) {
        full.push(pt);
      }
    }
  }
  if (full.length < 2) {
    return finishFail("no_path");
  }
  const direct = cutBacktracks(full);
  if (blocks.length === 0 || !castleOnPath([from, ...direct], blocks)) full = direct;
  full = thinPath(full, 5);
  // 5m로도 남는 점이 많으면 도로 폭 안에서 조금 더 줄인다
  if (full.length > 5000) full = thinPath(full, 12);
  if (blocks.length > 0 && castleOnPath([{ lat: fromLat, lon: fromLon }, ...full], blocks)) return finishFail("castle_blocked");
  const totalMs = Date.now() - startedAt;
  console.log(
    `[server-route] OK legs=${joints.length - 1} pts=${full.length} dongsMax=${dongsUsed} totalMs=${totalMs}`,
  );
  return { ok: true, path: full, dongs: dongsUsed, legs: legReports, totalMs };
};
