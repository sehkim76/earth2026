import grid from "@/lib/mass-battle/terrain-grid.json";

/** 전투 배경: 들판·숲·고을·바닷가 */
export const BATTLE_TERRAINS = ["field", "forest", "town", "coast"] as const;
export type BattleTerrain = (typeof BATTLE_TERRAINS)[number];

const TERRAIN_OF: Readonly<Record<string, BattleTerrain>> = { w: "forest", t: "town", c: "coast" };

/** 지도 위치의 전투 배경 (서버 전용, 격자는 scripts/bake-battle-terrain.mjs가 굽는다). 격자 밖은 들판. */
export function terrainAt(lat: number, lon: number): BattleTerrain {
  const row = grid.rows[Math.floor((lat - grid.lat0) / grid.cellLat)] ?? "";
  let left = Math.floor((lon - grid.lon0) / grid.cellLon);
  if (left < 0) return "field";
  for (const [, kind, run] of row.matchAll(/([.wtc])(\d*)/g)) {
    left -= Number(run || 1);
    if (left < 0) return TERRAIN_OF[kind ?? ""] ?? "field";
  }
  return "field";
}
