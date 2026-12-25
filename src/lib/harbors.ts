import harborFile from "../../public/map-assets/harbors.json";

export interface HarborSite {
  key: string;
  name: string;
  lat: number;
  lon: number;
  dong: string;
}

const HARBOR_KEY_PREFIX = "castle-harbor-";
export const isHarborKey = (key: string): boolean => key.startsWith(HARBOR_KEY_PREFIX);

/** 전국 항구. 점령하기 전에는 DB에 줄이 없는 중립성이다. 이름이 같은 항구는 동 번호를 붙여 가른다. */
export const HARBORS: readonly HarborSite[] = (() => {
  const sites = harborFile.sites as unknown as Array<[name: string, grade: string, lat: number, lon: number, dong: string]>;
  const twice = new Set(sites.map(([name]) => name).filter((name, i, all) => all.indexOf(name) !== i));
  return sites.map(([name, , lat, lon, dong]) => ({
    key: `${HARBOR_KEY_PREFIX}${name}${twice.has(name) ? `-${dong}` : ""}`, name, lat, lon, dong,
  }));
})();
export const HARBOR_BY_KEY: ReadonlyMap<string, HarborSite> = new Map(HARBORS.map((site) => [site.key, site]));
