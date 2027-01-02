/** 한국 읍면동(동네) 경계. 받은 피처의 properties에 `_normCode`(shapeID)와 `_displayName`(한글 이름)을 붙인다. */

/** 지도에 그릴 동네 경계선: 고른 동네는 빨갛고 굵게, 가리킨 동네는 조금 굵게. */
export const dongStroke = (isSelected: boolean, isHovered: boolean): { color: string; weight: number } =>
  isSelected ? { color: "#ff0000", weight: 2.8 } : { color: "#ffffff", weight: isHovered ? 1.8 : 1.2 };

/** 한글 이름. 키는 shapeID. 출처: vuski/admdongkor(통계청 SGIS 기반, CC BY 4.0). */
let dongNames: Record<string, string> = {};

const nameDong = (feature: GeoJSON.Feature): void => {
  const code = String(feature.properties?.shapeID ?? "");
  feature.properties = {
    ...feature.properties,
    _normCode: code,
    _displayName: dongNames[code] ?? feature.properties?.shapeName ?? code,
  };
};

const topologyToGeoJson = (topo: unknown): GeoJSON.FeatureCollection | null => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const topoClient = require("topojson-client") as {
      feature: (topo: unknown, obj: unknown) => GeoJSON.FeatureCollection;
    };
    const objects = (topo as { objects: Record<string, unknown> }).objects;
    const firstKey = Object.keys(objects)[0];
    if (!firstKey) return null;
    const fc = topoClient.feature(topo, objects[firstKey]);
    if (fc.type === "FeatureCollection" && Array.isArray(fc.features)) return fc;
    return null;
  } catch {
    return null;
  }
};

const fetchJson = async (url: string): Promise<unknown> => {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
};

const DONG_RETRY_MS = 10_000;
const fetchDongs = async (): Promise<GeoJSON.FeatureCollection> => {
  for (;;) {
    try {
      const [topo, names] = await Promise.all([
        fetchJson("/boundaries/kor_dong.topojson"),
        fetchJson("/boundaries/kor_name_ko.json") as Promise<{ dong: Record<string, string> }>,
      ]);
      const dongs = topologyToGeoJson(topo);
      if (!dongs) throw new Error("kor_dong.topojson: 읽을 수 없는 자료");
      dongNames = names.dong;
      dongs.features.forEach(nameDong);
      return dongs;
    } catch (error) {
      console.warn("[admin-boundaries] 동네 경계를 받지 못해 다시 받습니다:", error);
    }
    await new Promise((resolve) => setTimeout(resolve, DONG_RETRY_MS));
  }
};

let dongsPromise: Promise<GeoJSON.FeatureCollection> | null = null;
/** 전국 동네 경계(단순화본). 받을 때까지 다시 시도한다. */
export const loadDongs = (): Promise<GeoJSON.FeatureCollection> => (dongsPromise ??= fetchDongs());

// ---- 한국 읍면동 고해상도 타일 (scripts/build-dong-boundaries-hd.mjs) ----
// 전국 단순화본(kor_dong.topojson) 위에, 확대 시 화면 근처 타일의 고해상도 기하로
// 같은 shapeID 피처를 교체한다. 타일 = 0.2° 그리드, 동은 bbox 중심 타일 하나에만 속한다.

/** 고해상도 타일을 적용하기 시작하는 지도 줌 레벨. */
export const DONG_HD_MIN_ZOOM = 12;

/** 한 번에 불러올 타일 상한 (모바일 메모리·네트워크 보호). */
const DONG_HD_MAX_TILES_PER_REQUEST = 16;

const DONG_HD_BASE_URL = "/boundaries/kor_dong_hd";

interface DongHdIndex {
  v: number;
  tileDeg: number;
  tiles: Record<string, { b: [number, number, number, number]; n: number }>;
}

let dongHdIndexPromise: Promise<DongHdIndex | null> | null = null;
const dongHdTileCache: Map<string, Promise<GeoJSON.Feature[]>> = new Map();

function loadDongHdIndex(): Promise<DongHdIndex | null> {
  return (dongHdIndexPromise ??= (fetchJson(`${DONG_HD_BASE_URL}/index.json`) as Promise<DongHdIndex>).catch(() => {
    // 실패하면 다음 요청에서 다시 받는다.
    dongHdIndexPromise = null;
    return null;
  }));
}

/** 고해상도 타일 하나의 동네들. 이름을 붙이므로 loadDongs가 끝난 뒤에 부른다. */
export function fetchDongHdTile(id: string): Promise<GeoJSON.Feature[]> {
  const cached = dongHdTileCache.get(id);
  if (cached) {
    return cached;
  }
  const promise = fetchJson(`${DONG_HD_BASE_URL}/${encodeURIComponent(id)}.topojson`)
    .then((json): GeoJSON.Feature[] => {
      const features = topologyToGeoJson(json)?.features ?? [];
      features.forEach(nameDong);
      return features;
    })
    .catch((): GeoJSON.Feature[] => {
      // 실패한 타일은 다음 요청에서 재시도한다.
      dongHdTileCache.delete(id);
      return [];
    });
  dongHdTileCache.set(id, promise);
  return promise;
}

/** 경위도 사각형(들)과 겹치는 고해상도 타일 id 목록 (가까운 순, 상한 적용). */
export async function findDongHdTiles(
  boxes: ReadonlyArray<{ west: number; south: number; east: number; north: number }>,
): Promise<string[]> {
  const index = await loadDongHdIndex();
  if (!index || boxes.length === 0) {
    return [];
  }
  const hits: Array<{ id: string; d: number }> = [];
  for (const [id, tile] of Object.entries(index.tiles)) {
    const [w, s, e, n] = tile.b;
    let best = Infinity;
    for (const box of boxes) {
      if (e < box.west || w > box.east || n < box.south || s > box.north) {
        continue;
      }
      const d =
        Math.abs((w + e) / 2 - (box.west + box.east) / 2) + Math.abs((s + n) / 2 - (box.south + box.north) / 2);
      best = Math.min(best, d);
    }
    if (Number.isFinite(best)) {
      hits.push({ id, d: best });
    }
  }
  hits.sort((a, b) => a.d - b.d);
  return hits.slice(0, DONG_HD_MAX_TILES_PER_REQUEST).map((h) => h.id);
}
