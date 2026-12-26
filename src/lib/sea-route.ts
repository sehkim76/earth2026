// 배가 다니는 뱃길 찾기 (서버 전용). 바다 칸은 scripts/bake-sea.py가 굽는다.

type Point = { lat: number; lon: number };

const LAND = 2;
/** 해안 가까운 칸을 지나는 값. 바다가 넓으면 해안에서 떨어져 다닌다. */
const COAST_COST = 4;
/** 육지를 누르면 이만큼(칸, 약 170m) 안의 바다로 맞춘다 */
const SNAP_CELLS = 12;

interface Sea {
  south: number;
  west: number;
  dLat: number;
  dLon: number;
  rows: number;
  cols: number;
  /** 0 바다, 1 해안 가까이, 2 육지 */
  cells: Uint8Array;
}

let loading: Promise<Sea> | null = null;
export const loadSea = (): Promise<Sea> =>
  (loading ??= import("../../public/map-assets/sea.json").then(({ default: raw }) => {
    const runs = raw.rows.map((row) => [...row.matchAll(/([~c#])(\d+)/g)].map(([, kind, n]) => ["~c#".indexOf(kind!), Number(n)] as const));
    const cols = runs[0]!.reduce((sum, [, n]) => sum + n, 0);
    const cells = new Uint8Array(runs.length * cols);
    runs.forEach((row, r) => {
      let at = r * cols;
      for (const [kind, n] of row) cells.fill(kind, at, (at += n));
    });
    return { south: raw.south, west: raw.west, dLat: raw.dLat, dLon: raw.dLon, rows: runs.length, cols, cells };
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  }));

const cellAt = (sea: Sea, p: Point): number => {
  const r = Math.floor((p.lat - sea.south) / sea.dLat), c = Math.floor((p.lon - sea.west) / sea.dLon);
  return r >= 0 && r < sea.rows && c >= 0 && c < sea.cols ? r * sea.cols + c : -1;
};
const kindOf = (sea: Sea, p: Point): number => sea.cells[cellAt(sea, p)] ?? LAND;
const centre = (sea: Sea, cell: number): Point => ({
  lat: sea.south + (Math.floor(cell / sea.cols) + 0.5) * sea.dLat,
  lon: sea.west + ((cell % sea.cols) + 0.5) * sea.dLon,
});

/** a에서 b까지 곧게 갈 때의 값. 육지를 지나면 Infinity. */
function lineCost(sea: Sea, a: Point, b: Point): number {
  const span = Math.hypot((b.lat - a.lat) / sea.dLat, (b.lon - a.lon) / sea.dLon);
  const steps = Math.max(1, Math.ceil(span * 3));
  let coast = 0;
  for (let i = 0; i <= steps; i += 1) {
    const kind = kindOf(sea, { lat: a.lat + ((b.lat - a.lat) * i) / steps, lon: a.lon + ((b.lon - a.lon) * i) / steps });
    if (kind === LAND) return Infinity;
    coast += kind;
  }
  return span * (1 + ((COAST_COST - 1) * coast) / (steps + 1));
}

/** 모든 구간이 바다 위인지 (화면이 보낸 뱃길 확인용) */
export async function isSeaPath(points: readonly Point[]): Promise<boolean> {
  const sea = await loadSea();
  return points.every((p, i) => i === 0 || lineCost(sea, points[i - 1]!, p) < Infinity);
}

/** 가까운 바다 칸. 이미 바다면 그 자리 그대로. */
function snap(sea: Sea, p: Point): Point | null {
  if (kindOf(sea, p) < LAND) return p;
  const r0 = Math.floor((p.lat - sea.south) / sea.dLat), c0 = Math.floor((p.lon - sea.west) / sea.dLon);
  let best = -1, bestD = Infinity;
  for (let r = Math.max(0, r0 - SNAP_CELLS); r <= Math.min(sea.rows - 1, r0 + SNAP_CELLS); r += 1) {
    for (let c = Math.max(0, c0 - SNAP_CELLS); c <= Math.min(sea.cols - 1, c0 + SNAP_CELLS); c += 1) {
      const d = Math.hypot(r - r0, c - c0);
      if (d < bestD && sea.cells[r * sea.cols + c]! < LAND) {
        best = r * sea.cols + c;
        bestD = d;
      }
    }
  }
  return best < 0 ? null : centre(sea, best);
}

/** 두 칸을 잇는 길 (A*). 두 칸을 감싸고 margin칸 넓힌 네모 안에서만 찾는다. */
function search(sea: Sea, from: number, to: number, margin: number): number[] | null {
  const { cols, rows, cells } = sea;
  const [r1, c1, r2, c2] = [Math.floor(from / cols), from % cols, Math.floor(to / cols), to % cols];
  const top = Math.max(0, Math.min(r1, r2) - margin), bottom = Math.min(rows - 1, Math.max(r1, r2) + margin);
  const left = Math.max(0, Math.min(c1, c2) - margin), right = Math.min(cols - 1, Math.max(c1, c2) + margin);
  const w = right - left + 1, size = w * (bottom - top + 1);
  const cost = new Float32Array(size).fill(Infinity), came = new Int32Array(size).fill(-1), done = new Uint8Array(size);
  const start = (r1 - top) * w + c1 - left, goal = (r2 - top) * w + c2 - left;
  const goalR = r2 - top, goalC = c2 - left;
  const heapKey: number[] = [], heapAt: number[] = [];
  const push = (key: number, at: number): void => {
    let i = heapKey.length;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (heapKey[up]! <= key) break;
      heapKey[i] = heapKey[up]!;
      heapAt[i] = heapAt[up]!;
      i = up;
    }
    heapKey[i] = key;
    heapAt[i] = at;
  };
  const pop = (): number => {
    const out = heapAt[0]!, key = heapKey.pop()!, at = heapAt.pop()!, n = heapKey.length;
    if (n) {
      let i = 0;
      for (let kid = 1; kid < n; kid = i * 2 + 1) {
        if (kid + 1 < n && heapKey[kid + 1]! < heapKey[kid]!) kid += 1;
        if (heapKey[kid]! >= key) break;
        heapKey[i] = heapKey[kid]!;
        heapAt[i] = heapAt[kid]!;
        i = kid;
      }
      heapKey[i] = key;
      heapAt[i] = at;
    }
    return out;
  };
  cost[start] = 0;
  push(0, start);
  while (heapKey.length) {
    const at = pop();
    if (at === goal) break;
    if (done[at]) continue;
    done[at] = 1;
    const r = Math.floor(at / w), c = at % w;
    const open = (rr: number, cc: number): number =>
      rr < 0 || cc < 0 || cc >= w || rr > bottom - top ? LAND : cells[(rr + top) * cols + cc + left]!;
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        const kind = open(r + dr, c + dc);
        if (kind === LAND || (!dr && !dc)) continue;
        // 육지 모서리를 비스듬히 스치지 않는다
        if (dr && dc && (open(r + dr, c) === LAND || open(r, c + dc) === LAND)) continue;
        const next = at + dr * w + dc;
        const total = cost[at]! + (dr && dc ? Math.SQRT2 : 1) * (kind ? COAST_COST : 1);
        if (total < cost[next]!) {
          cost[next] = total;
          came[next] = at;
          const far = Math.abs(r + dr - goalR), wide = Math.abs(c + dc - goalC);
          push(total + Math.max(far, wide) + (Math.SQRT2 - 1) * Math.min(far, wide), next);
        }
      }
    }
  }
  if (cost[goal] === Infinity) return null;
  const path: number[] = [];
  for (let at = goal; at >= 0; at = came[at]!) path.push((Math.floor(at / w) + top) * cols + (at % w) + left);
  return path.reverse();
}

/** 바다로만 가는 길. 도착점이 육지면 가까운 바다에서 끝난다. 갈 수 없으면 null. */
export async function findSeaPath(from: Point, to: Point): Promise<Point[] | null> {
  const sea = await loadSea();
  const a = snap(sea, from), b = snap(sea, to);
  if (!a || !b) return null;
  if (lineCost(sea, a, b) < Infinity) return [a, b];
  const cells = search(sea, cellAt(sea, a), cellAt(sea, b), 120) ?? search(sea, cellAt(sea, a), cellAt(sea, b), sea.rows + sea.cols);
  if (!cells) return null;
  const points = [a, ...cells.map((cell) => centre(sea, cell)), b];
  // 계단 모양을 곧게 편다. 곧게 가도 해안에 더 붙지 않을 때만 건너뛴다.
  const walked = [0];
  for (let i = 1; i < points.length; i += 1) walked.push(walked[i - 1]! + lineCost(sea, points[i - 1]!, points[i]!));
  const path = [a];
  for (let i = 0; i < points.length - 1;) {
    let next = i + 1;
    for (let jump = 2; i + jump < points.length; jump *= 2) {
      let far = Math.min(points.length - 1, i + jump);
      while (far > next && lineCost(sea, points[i]!, points[far]!) > (walked[far]! - walked[i]!) * 1.001 + 1e-6) far -= Math.max(1, Math.floor((far - next) / 4));
      if (far <= next) break;
      next = far;
    }
    i = next;
    path.push(points[i]!);
  }
  return path;
}

/** at 둘레 1.5~4km 바다에서 고기잡이할 자리와 거기까지의 뱃길 */
export async function findFishingSpot(at: Point): Promise<Point[] | null> {
  const sea = await loadSea();
  let coastal: Point[] | null = null;
  for (let tries = 0; tries < 24; tries += 1) {
    const angle = Math.random() * 2 * Math.PI, r = 1500 + Math.random() * 2500;
    const spot = {
      lat: at.lat + (Math.sin(angle) * r) / 110540,
      lon: at.lon + (Math.cos(angle) * r) / (111320 * Math.cos((at.lat * Math.PI) / 180)),
    };
    const kind = kindOf(sea, spot);
    if (kind === LAND || (kind && coastal)) continue;
    const path = await findSeaPath(at, spot);
    // 만을 빙 돌아 나가야 하는 먼 자리는 고르지 않는다
    if (!path || path.length > 40) continue;
    if (!kind) return path;
    coastal = path;
  }
  return coastal;
}
