type AdminFeatureBbox = { minLon: number; maxLon: number; minLat: number; maxLat: number };
const adminFeatureBboxCache = new WeakMap<object, AdminFeatureBbox | null>();
export const getAdminFeatureBbox = (feature: object): AdminFeatureBbox | null => {
  const cached = adminFeatureBboxCache.get(feature);
  if (cached !== undefined) {
    return cached;
  }
  const geometry = (feature as { geometry?: unknown }).geometry as { type?: unknown; coordinates?: unknown } | null | undefined;
  if (!geometry || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) {
    adminFeatureBboxCache.set(feature, null);
    return null;
  }
  const polys = (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) as number[][][][];
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const poly of polys) {
    if (!Array.isArray(poly)) {
      continue;
    }
    for (const ring of poly) {
      if (!Array.isArray(ring)) {
        continue;
      }
      for (const pt of ring as number[][]) {
        const x = pt[0];
        const y = pt[1];
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          continue;
        }
        if (x < minLon) {
          minLon = x;
        }
        if (x > maxLon) {
          maxLon = x;
        }
        if (y < minLat) {
          minLat = y;
        }
        if (y > maxLat) {
          maxLat = y;
        }
      }
    }
  }
  const bbox = Number.isFinite(minLon) ? { minLon, maxLon, minLat, maxLat } : null;
  adminFeatureBboxCache.set(feature, bbox);
  return bbox;
};

interface IndexedFeature {
  feature: GeoJSON.Feature;
  bounds: AdminFeatureBbox;
  order: number;
}

interface FeatureBlock {
  bounds: AdminFeatureBbox;
  entries: IndexedFeature[];
}

const collections = new WeakMap<GeoJSON.FeatureCollection, FeatureBlock[]>();
const intersects = (a: AdminFeatureBbox, b: AdminFeatureBbox): boolean =>
  a.minLon <= b.maxLon && a.maxLon >= b.minLon && a.minLat <= b.maxLat && a.maxLat >= b.minLat;

function buildIndex(data: GeoJSON.FeatureCollection): FeatureBlock[] {
  const allBounds = { minLon: -Infinity, maxLon: Infinity, minLat: -Infinity, maxLat: Infinity };
  const entries = data.features.map((feature, order) => ({
    feature, order, bounds: getAdminFeatureBbox(feature) ?? allBounds,
  })).sort((a, b) => a.bounds.minLon - b.bounds.minLon);
  const blocks: FeatureBlock[] = [];
  for (let i = 0; i < entries.length; i += 32) {
    const group = entries.slice(i, i + 32);
    const bounds = { ...group[0].bounds };
    for (const entry of group) {
      bounds.maxLon = Math.max(bounds.maxLon, entry.bounds.maxLon);
      bounds.minLat = Math.min(bounds.minLat, entry.bounds.minLat);
      bounds.maxLat = Math.max(bounds.maxLat, entry.bounds.maxLat);
    }
    blocks.push({ bounds, entries: group });
  }
  return blocks;
}

/** Keep source order for overlapping polygons and deterministic spawn selection. */
export function adminFeaturesInBounds(data: GeoJSON.FeatureCollection, area: AdminFeatureBbox): GeoJSON.Feature[] {
  let blocks = collections.get(data);
  if (!blocks) {
    blocks = buildIndex(data);
    collections.set(data, blocks);
  }
  const matches: IndexedFeature[] = [];
  for (const block of blocks) {
    if (block.bounds.minLon > area.maxLon) break;
    if (!intersects(block.bounds, area)) continue;
    for (const entry of block.entries) {
      if (intersects(entry.bounds, area)) matches.push(entry);
    }
  }
  return matches.sort((a, b) => a.order - b.order).map(entry => entry.feature);
}

/** 좌표가 든 행정구역의 코드. 구멍 테두리까지 세어, 다른 동네 안에 든 동네도 가려낸다 (서버의 isInDongServer와 같은 규칙). */
export function findAdminCodeAt(data: GeoJSON.FeatureCollection | null, lon: number, lat: number): string | null {
  if (!data || !Array.isArray(data.features)) return null;
  let best: string | null = null;
  for (const { geometry, properties } of adminFeaturesInBounds(data, { minLon: lon, maxLon: lon, minLat: lat, maxLat: lat })) {
    if (geometry?.type !== "Polygon" && geometry?.type !== "MultiPolygon") continue;
    const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    let inside = false;
    for (const ring of polys.flat()) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    const code: unknown = inside ? properties?._normCode ?? properties?.code : null;
    if (typeof code === "string" && code && (!best || code.length > best.length)) best = code;
  }
  return best;
}
