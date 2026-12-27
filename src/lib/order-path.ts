import type { FerryVoyage } from "@/lib/ferries";

/** 주문서 검증된 경로 파싱 (path 우선, 없으면 via). 상한 5000점. */
export function parseOrderPath(via: unknown, path: unknown): Array<{ lat: number; lon: number }> | null {
  const pick = (v: unknown): Array<{ lat: number; lon: number }> | null => {
    if (!Array.isArray(v)) {
      return null;
    }
    const pts = v
      .filter(
        (point): point is { lat: number; lon: number } =>
          typeof point === "object" &&
          point !== null &&
          Number.isFinite((point as { lat?: unknown }).lat) &&
          Number.isFinite((point as { lon?: unknown }).lon),
      )
      .slice(0, 5000)
      .map((point) => ({ lat: point.lat, lon: point.lon }));
    return pts.length > 0 ? pts : null;
  };
  return pick(path) ?? pick(via);
}

/** 배를 타는 이동 파싱. 점은 모두 합쳐 4000개, 배는 8번까지만 받는다 (뱃길 점까지 더해 경로 상한 5000). */
export function parseVoyage(value: unknown): FerryVoyage | null {
  if (typeof value !== "object" || value === null) return null;
  const { walks, rides } = value as Record<string, unknown>;
  if (!Array.isArray(walks) || !Array.isArray(rides) || rides.length === 0 || rides.length > 8 || walks.length !== rides.length + 1) return null;
  if (!rides.every((ride): ride is [number, number] => Array.isArray(ride) && ride.length === 2 && ride.every(Number.isInteger))) return null;
  const parsed = walks.map((walk) => parseOrderPath(null, walk) ?? []);
  if (parsed.some((walk) => walk.length === 0) || parsed.reduce((sum, walk) => sum + walk.length, 0) > 4000) return null;
  return { walks: parsed, rides };
}
