// 배가 다니는 뱃길 찾기. 지도는 정박한 배를 그릴 때만 내려받는다. 바다 칸은 scripts/bake-sea.py가 굽는다.

type Point = { lat: number; lon: number };

const LAND = 2;
/** 바다와 육지가 섞인 칸. 조각마다 따로 본다. */
const MIXED = 3;
/** 해안 가까운 칸을 지나는 값. 바다가 넓으면 해안에서 떨어져 다닌다. */
const COAST_COST = 4;
/** 육지를 누르면 이만큼(칸, 약 170m) 안의 바다로 맞춘다 */
const SNAP_CELLS = 12;

export interface Sea {
  south: number;
  west: number;
  dLat: number;
  dLon: number;
  rows: number;
  cols: number;
  /** 섞인 칸을 가로세로 몇 조각으로 나눴나 */
  sub: number;
  /** 0 바다, 1 해안 가까이, 2 육지, 3 섞인 칸 */
  cells: Uint8Array;
  /** 섞인 칸 번호 → masks 순서 */
  mixed: Map<number, number>;
  mixedCells: number[];
  /** 섞인 칸의 육지 조각 비트 (남쪽 줄 서쪽 조각부터) */
  masks: number[];
}

let loading: Promise<Sea> | null = null;
export const loadSea = (): Promise<Sea> =>
  (loading ??= import("../../public/map-assets/sea.json").then(({ default: raw }) => {
    const rows = raw.rows.map((row) => [...row.matchAll(/([~c#])(\d+)|m([0-9a-v]{5})/g)]);
    const cols = rows[0]!.reduce((sum, [, , n]) => sum + (n ? Number(n) : 1), 0);
    const cells = new Uint8Array(rows.length * cols), mixed = new Map<number, number>(), mixedCells: number[] = [], masks: number[] = [];
    rows.forEach((row, r) => {
      let at = r * cols;
      for (const [, kind, n, mask] of row) {
        if (kind) {
          cells.fill("~c#".indexOf(kind), at, (at += Number(n)));
          continue;
        }
        mixed.set(at, masks.length);
        mixedCells.push(at);
        masks.push(parseInt(mask!, 32));
        cells[at++] = MIXED;
      }
    });
    return { south: raw.south, west: raw.west, dLat: raw.dLat, dLon: raw.dLon, rows: rows.length, cols, sub: raw.sub, cells, mixed, mixedCells, masks };
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  }));

/** 배가 서는 자리. 온전한 바다 칸은 칸 전체(sub -1), 섞인 칸은 조각 하나. */
type Spot = { cell: number; sub: number };
const cellAt = (sea: Sea, p: Point): number => {
  const r = Math.floor((p.lat - sea.south) / sea.dLat), c = Math.floor((p.lon - sea.west) / sea.dLon);
  return r >= 0 && r < sea.rows && c >= 0 && c < sea.cols ? r * sea.cols + c : -1;
};
const spotAt = (sea: Sea, p: Point): Spot => {
  const cell = cellAt(sea, p);
  if (sea.cells[cell] !== MIXED) return { cell, sub: -1 };
  const part = (at: number): number => Math.min(sea.sub - 1, Math.floor((at - Math.floor(at)) * sea.sub));
  return { cell, sub: part((p.lat - sea.south) / sea.dLat) * sea.sub + part((p.lon - sea.west) / sea.dLon) };
};
const landBit = (sea: Sea, cell: number, sub: number): boolean => ((sea.masks[sea.mixed.get(cell)!]! >> sub) & 1) === 1;
const kindOf = (sea: Sea, p: Point): number => {
  const { cell, sub } = spotAt(sea, p);
  return sub < 0 ? sea.cells[cell] ?? LAND : landBit(sea, cell, sub) ? LAND : 1;
};
const centre = (sea: Sea, { cell, sub }: Spot): Point => {
  const [r, c] = sub < 0 ? [0.5, 0.5] : [(Math.floor(sub / sea.sub) + 0.5) / sea.sub, ((sub % sea.sub) + 0.5) / sea.sub];
  return { lat: sea.south + (Math.floor(cell / sea.cols) + r) * sea.dLat, lon: sea.west + ((cell % sea.cols) + c) * sea.dLon };
};

/** a에서 b까지 곧게 갈 때의 값. 육지를 지나면 Infinity. */
function lineCost(sea: Sea, a: Point, b: Point): number {
  const span = Math.hypot((b.lat - a.lat) / sea.dLat, (b.lon - a.lon) / sea.dLon);
  let cost = 0;
  for (let done = 0; ;) {
    const t = span ? done / span : 1;
    const kind = kindOf(sea, { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
    if (kind === LAND) return Infinity;
    if (done >= span) return cost;
    // 넓은 바다에서는 두 칸 안에 육지가 없으니 성큼 뛰고, 해안에서는 조각보다 촘촘히 본다
    const step = Math.min(kind ? 1 / (sea.sub * 4) : 1, span - done);
    cost += step * (kind ? COAST_COST : 1);
    done += step;
    if (span - done < 1e-9) done = span;
  }
}

/** 모든 구간이 바다 위인지 (화면이 보낸 뱃길 확인용) */
export async function isSeaPath(points: readonly Point[]): Promise<boolean> {
  const sea = await loadSea();
  // 자료가 자세해져 배가 떠 있던 자리가 육지가 됐으면 가까운 바다부터 본다 (갇히지 않게)
  const line = points.map((p, i) => (i === 0 ? snap(sea, p) ?? p : p));
  return line.every((p, i) => i === 0 || lineCost(sea, line[i - 1]!, p) < Infinity);
}

/** 바다 위인지 (바다 지도를 이미 받아 둔 화면에서 쓴다) */
export const seaAt = (sea: Sea, p: Point): boolean => kindOf(sea, p) !== LAND;

/** 해안에서 떨어진 바다 위인지 (바다를 건너는 다리를 걸러낼 때) */
export const isOpenSea = async (p: Point): Promise<boolean> => kindOf(await loadSea(), p) === 0;

/** 가까운 바다 칸. 이미 바다면 그 자리 그대로. */
function snap(sea: Sea, p: Point): Point | null {
  if (kindOf(sea, p) < LAND) return p;
  const r0 = Math.floor((p.lat - sea.south) / sea.dLat), c0 = Math.floor((p.lon - sea.west) / sea.dLon);
  let best: Point | null = null, bestD = Infinity;
  for (let r = Math.max(0, r0 - SNAP_CELLS); r <= Math.min(sea.rows - 1, r0 + SNAP_CELLS); r += 1) {
    for (let c = Math.max(0, c0 - SNAP_CELLS); c <= Math.min(sea.cols - 1, c0 + SNAP_CELLS); c += 1) {
      const cell = r * sea.cols + c, kind = sea.cells[cell]!;
      if (kind === LAND) continue;
      for (let sub = kind === MIXED ? 0 : -1; sub < (kind === MIXED ? sea.sub ** 2 : 0); sub += 1) {
        if (sub >= 0 && landBit(sea, cell, sub)) continue;
        const at = centre(sea, { cell, sub }), d = Math.hypot((at.lat - p.lat) / sea.dLat, (at.lon - p.lon) / sea.dLon);
        if (d < bestD) [best, bestD] = [at, d];
      }
    }
  }
  return best;
}

/** 두 자리를 잇는 길 (A*). 두 칸을 감싸고 margin칸 넓힌 네모 안에서만 찾는다. */
function search(sea: Sea, from: Spot, to: Spot, margin: number): Spot[] | null {
  const { cols, rows, cells, sub: n } = sea;
  const [r1, c1, r2, c2] = [Math.floor(from.cell / cols), from.cell % cols, Math.floor(to.cell / cols), to.cell % cols];
  const top = Math.max(0, Math.min(r1, r2) - margin), bottom = Math.min(rows - 1, Math.max(r1, r2) + margin);
  const left = Math.max(0, Math.min(c1, c2) - margin), right = Math.min(cols - 1, Math.max(c1, c2) + margin);
  const w = right - left + 1, h = bottom - top + 1, whole = w * h, parts = n * n;
  // 앞쪽은 온전한 바다 칸, 그 뒤는 섞인 칸의 조각
  const size = whole + sea.masks.length * parts;
  const cost = new Float32Array(size).fill(Infinity), came = new Int32Array(size).fill(-1), done = new Uint8Array(size);
  const nodeOf = ({ cell, sub }: Spot): number =>
    sub < 0 ? (Math.floor(cell / cols) - top) * w + (cell % cols) - left : whole + sea.mixed.get(cell)! * parts + sub;
  const spotOf = (node: number): Spot => node < whole
    ? { cell: (Math.floor(node / w) + top) * cols + (node % w) + left, sub: -1 }
    : { cell: sea.mixedCells[Math.floor((node - whole) / parts)]!, sub: (node - whole) % parts };
  const start = nodeOf(from), goal = nodeOf(to);
  const mid = (sub: number): [number, number] => (sub < 0 ? [0.5, 0.5] : [(Math.floor(sub / n) + 0.5) / n, ((sub % n) + 0.5) / n]);
  const [goalR, goalC] = [r2 - top + mid(to.sub)[0], c2 - left + mid(to.sub)[1]];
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
  let at = start, y = 0, x = 0;
  const open = (r: number, c: number): number => (r < 0 || c < 0 || c >= w || r >= h ? LAND : cells[(r + top) * cols + c + left]!);
  /** 칸(r, c)의 조각이나 칸 전체로 옮겨 본다 */
  const step = (r: number, c: number, sub: number, kind: number): void => {
    const node = sub < 0 ? r * w + c : whole + sea.mixed.get((r + top) * cols + c + left)! * parts + sub;
    const [my, mx] = mid(sub), ny = r + my, nx = c + mx;
    const total = cost[at]! + Math.hypot(ny - y, nx - x) * (kind ? COAST_COST : 1);
    if (total >= cost[node]!) return;
    cost[node] = total;
    came[node] = at;
    const far = Math.abs(ny - goalR), wide = Math.abs(nx - goalC);
    push(total + Math.max(far, wide) + (Math.SQRT2 - 1) * Math.min(far, wide), node);
  };
  while (heapKey.length) {
    at = pop();
    if (at === goal) break;
    if (done[at]) continue;
    done[at] = 1;
    const { cell, sub } = spotOf(at);
    const r = Math.floor(cell / cols) - top, c = (cell % cols) - left;
    const [my, mx] = mid(sub);
    y = r + my;
    x = c + mx;
    // 육지 모서리를 비스듬히 스치지 않도록, 비스듬히 갈 때는 양옆도 바다여야 한다
    if (sub < 0) {
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          const kind = open(r + dr, c + dc);
          if (kind === LAND || (!dr && !dc)) continue;
          if (kind < LAND) {
            if (!dr || !dc || (open(r + dr, c) < LAND && open(r, c + dc) < LAND)) step(r + dr, c + dc, -1, kind);
          } else if (!dr || !dc) {
            const next = (r + dr + top) * cols + c + dc + left;
            for (let i = 0; i < n; i += 1) {
              const part = dr ? (dr > 0 ? 0 : n - 1) * n + i : i * n + (dc > 0 ? 0 : n - 1);
              if (!landBit(sea, next, part)) step(r + dr, c + dc, part, 1);
            }
          }
        }
      }
      continue;
    }
    const wet = (fr: number, fc: number): boolean => {
      const rr = Math.floor(fr / n), cc = Math.floor(fc / n), kind = open(rr, cc);
      return kind < LAND || (kind === MIXED && !landBit(sea, (rr + top) * cols + cc + left, (fr - rr * n) * n + fc - cc * n));
    };
    const fr = r * n + Math.floor(sub / n), fc = c * n + (sub % n);
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        const nr = fr + dr, nc = fc + dc;
        if ((!dr && !dc) || !wet(nr, nc) || (dr && dc && !(wet(nr, fc) && wet(fr, nc)))) continue;
        const rr = Math.floor(nr / n), cc = Math.floor(nc / n), kind = open(rr, cc);
        step(rr, cc, kind === MIXED ? (nr - rr * n) * n + nc - cc * n : -1, kind);
      }
    }
  }
  if (cost[goal] === Infinity) return null;
  const path: Spot[] = [];
  for (let node = goal; node >= 0; node = came[node]!) path.push(spotOf(node));
  return path.reverse();
}

/** 바다로만 가는 길. 도착점이 육지면 가까운 바다에서 끝난다. 갈 수 없으면 null. */
export async function findSeaPath(from: Point, to: Point): Promise<Point[] | null> {
  const sea = await loadSea();
  const a = snap(sea, from), b = snap(sea, to);
  if (!a || !b) return null;
  if (lineCost(sea, a, b) < Infinity) return [a, b];
  const spots = search(sea, spotAt(sea, a), spotAt(sea, b), 120) ?? search(sea, spotAt(sea, a), spotAt(sea, b), sea.rows + sea.cols);
  if (!spots) return null;
  const points = [a, ...spots.map((spot) => centre(sea, spot)), b];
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
