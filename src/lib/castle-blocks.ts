// 같은 국가·동맹이 아닌 성은 길을 막는다 (부대·일꾼·영주 공용, 서버·지도 공용 순수 계산).

export interface RoutePoint {
  lat: number;
  lon: number;
}

/** 지나갈 수 없는 성 */
export interface CastleBlock extends RoutePoint {
  name: string;
}

/** 이번 이동에 적용하는 막힌 원 */
export interface RouteBlock extends CastleBlock {
  radiusM: number;
}

/** 성이 길을 막는 반경 (m). 이동가능 영역 폭(도로 양옆 15m)을 다 덮는다. */
export const CASTLE_BLOCK_M = 30;
/** 막힌 성으로 가면 멈추는 거리 (m). 공성(150m)·주둔(100m) 거리 안이다. */
const CASTLE_STOP_M = 32;
/** 이 안에서 출발하면 이미 성 안에 있던 것으로 보고 나가게 해 준다 (m). 서버 검사도 이 여유를 둔다. */
const CASTLE_INSIDE_M = 24;

const KY = 110540;

/** 성에서 선분 a–b까지의 최단 거리 (m). */
function segmentDistanceM(p: RoutePoint, a: RoutePoint, b: RoutePoint): number {
  const kx = 111320 * Math.cos((p.lat * Math.PI) / 180);
  const ax = (a.lon - p.lon) * kx;
  const ay = (a.lat - p.lat) * KY;
  const dx = (b.lon - a.lon) * kx;
  const dy = (b.lat - a.lat) * KY;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + dx * t, ay + dy * t);
}

const distanceM = (p: RoutePoint, q: RoutePoint): number => segmentDistanceM(p, q, q);

/** 출발지를 품은 성은 빼고, 원 가장자리에 서 있으면 그만큼 반경을 줄인다 (나갈 길은 남긴다). */
function fromOutside(blocks: readonly CastleBlock[], from: RoutePoint, radiusM: number): RouteBlock[] {
  return blocks.flatMap((c) => {
    const d = distanceM(c, from);
    return d < CASTLE_INSIDE_M ? [] : [{ ...c, radiusM: Math.min(radiusM, d - 1) }];
  });
}

/** 길찾기에 쓸 막힌 원. 목적지를 품은 성은 다가갈 수 있게 뺀다 (stopAtCastle이 앞에서 멈춘다). */
export function routeBlocks(blocks: readonly CastleBlock[], from: RoutePoint, to: RoutePoint): RouteBlock[] {
  return fromOutside(blocks, from, CASTLE_BLOCK_M).filter((c) => distanceM(c, to) >= CASTLE_BLOCK_M);
}

export const segmentBlocked = (blocks: readonly RouteBlock[], a: RoutePoint, b: RoutePoint): boolean =>
  blocks.some((c) => segmentDistanceM(c, a, b) < c.radiusM);

export const pointBlocked = (blocks: readonly RouteBlock[], p: RoutePoint): boolean => segmentBlocked(blocks, p, p);

/** 목적지를 품은 막힌 성 (출발지도 그 안이면 없음). */
export function castleAtDestination(blocks: readonly CastleBlock[], from: RoutePoint, to: RoutePoint): CastleBlock | null {
  return blocks.find((c) => distanceM(c, to) < CASTLE_BLOCK_M && distanceM(c, from) >= CASTLE_INSIDE_M) ?? null;
}

/** 경로가 성 앞(CASTLE_STOP_M)에 닿는 곳에서 자른다. 닿지 않으면 그대로. */
export function stopAtCastle(path: readonly RoutePoint[], castle: RoutePoint): RoutePoint[] {
  const out: RoutePoint[] = [];
  for (const p of path) {
    const prev = out[out.length - 1];
    if (!prev) {
      out.push(p);
      if (distanceM(castle, p) <= CASTLE_STOP_M) break;
      continue;
    }
    if (segmentDistanceM(castle, prev, p) >= CASTLE_STOP_M) {
      out.push(p);
      continue;
    }
    // prev는 밖이고 이 선분이 원에 닿는다: 처음 닿는 점을 이분 탐색으로 찾는다.
    let lo = 0;
    let hi = 1;
    const at = (t: number): RoutePoint => ({ lat: prev.lat + (p.lat - prev.lat) * t, lon: prev.lon + (p.lon - prev.lon) * t });
    for (let i = 0; i < 24; i += 1) {
      const mid = (lo + hi) / 2;
      if (segmentDistanceM(castle, prev, at(mid)) < CASTLE_STOP_M) hi = mid;
      else lo = mid;
    }
    out.push(at(lo));
    break;
  }
  return out;
}

/** 서버 최종 검사: 경로가 막힌 성을 지나면 그 성을 돌려준다 (좌표 반올림·솎기 여유를 둔다). */
export function castleOnPath(path: readonly RoutePoint[], blocks: readonly CastleBlock[]): CastleBlock | null {
  const from = path[0];
  if (!from) return null;
  return fromOutside(blocks, from, CASTLE_INSIDE_M - 2).find((c) =>
    path.some((p, i) => i > 0 && segmentBlocked([c], path[i - 1]!, p))) ?? null;
}
