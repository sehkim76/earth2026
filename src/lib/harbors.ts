import berthFile from "../../public/map-assets/harbor-berths.json";
import harborFile from "../../public/map-assets/harbors.json";

export interface HarborSite {
  key: string;
  name: string;
  lat: number;
  lon: number;
  dong: string;
  /** 배를 대는 바다 위 자리. 바다와 이어지지 않은 항구에는 없다. */
  berth?: { lat: number; lon: number };
}

/** 군선에 타고 내리는 거리 (m). 지도에서 군선을 둘러싼 원의 반지름이고, 항구와 그 선착장에서도 같다. */
export const BOARD_REACH_M = 100;

export const HARBOR_KEY_PREFIX = "castle-harbor-";
export const isHarborKey = (key: string): boolean => key.startsWith(HARBOR_KEY_PREFIX);

/** 전국 항구. 점령하기 전에는 DB에 줄이 없는 중립성이다. 이름이 같은 항구는 동 번호를 붙여 가른다. */
export const HARBORS: readonly HarborSite[] = (() => {
  const sites = harborFile.sites as unknown as Array<[name: string, grade: string, lat: number, lon: number, dong: string]>;
  const twice = new Set(sites.map(([name]) => name).filter((name, i, all) => all.indexOf(name) !== i));
  const berths = berthFile as unknown as Record<string, [lat: number, lon: number] | undefined>;
  return sites.map(([name, , lat, lon, dong]) => {
    const berth = berths[`${name}-${dong}`];
    return {
      key: `${HARBOR_KEY_PREFIX}${name}${twice.has(name) ? `-${dong}` : ""}`, name, lat, lon, dong,
      ...(berth ? { berth: { lat: berth[0], lon: berth[1] } } : {}),
    };
  });
})();
export const HARBOR_BY_KEY: ReadonlyMap<string, HarborSite> = new Map(HARBORS.map((site) => [site.key, site]));
