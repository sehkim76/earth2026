import stationFile from "../../public/map-assets/stations.json";

import type { Town } from "@/lib/city";
import { HARBORS } from "@/lib/harbors";

/** 전국 고정 자리의 성: 항구와 역참. 점령하기 전에는 DB에 줄이 없는 중립성이다. */
export interface TownSite {
  key: string;
  kind: Town;
  name: string;
  lat: number;
  lon: number;
  dong: string;
}

const STATION_KEY_PREFIX = "castle-station-";

/** KTX역 자리의 역참. 순서는 rails.json의 역 번호와 같다. */
export const STATIONS: readonly TownSite[] = (stationFile.sites as unknown as Array<[name: string, lat: number, lon: number, dong: string]>)
  .map(([name, lat, lon, dong]) => ({ key: `${STATION_KEY_PREFIX}${name}`, kind: "station", name: `${name}역참`, lat, lon, dong }));

export const TOWNS: readonly TownSite[] = [
  ...HARBORS.map(({ key, name, lat, lon, dong }): TownSite => ({ key, kind: "harbor", name, lat, lon, dong })), ...STATIONS,
];
export const TOWN_BY_KEY: ReadonlyMap<string, TownSite> = new Map(TOWNS.map((site) => [site.key, site]));
export const townOf = (castleKey: string | null | undefined): Town | undefined => TOWN_BY_KEY.get(castleKey ?? "")?.kind;
