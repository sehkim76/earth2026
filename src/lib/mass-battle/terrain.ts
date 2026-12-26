import grid from "@/lib/mass-battle/terrain-grid.json";

/** 전투가 벌어진 지도 위치와 그 둘레 칸의 종류 */
export interface BattlePlace {
  lat: number;
  lon: number;
  /** 둘레 칸들의 남서쪽 끝과 칸 크기 (도) */
  south: number;
  west: number;
  cellLat: number;
  cellLon: number;
  /** 남쪽 줄부터, 서쪽 칸부터: 들판 "." 숲 "w" 고을 "t" 바닷가 "c" */
  cells: string[];
  /** 배끼리 바다에서 싸운다 */
  sea?: true;
}

/** 둘레로 보내는 칸 수 (한 칸 약 550m) */
const REACH = 3;

/** 지도 위치의 둘레 지형 (서버 전용, 격자는 scripts/bake-battle-terrain.mjs가 굽는다). 격자 밖은 들판. */
export function placeAt(lat: number, lon: number): BattlePlace {
  const row = Math.floor((lat - grid.lat0) / grid.cellLat) - REACH;
  const col = Math.floor((lon - grid.lon0) / grid.cellLon) - REACH;
  const width = REACH * 2 + 1;
  return {
    lat,
    lon,
    south: grid.lat0 + row * grid.cellLat,
    west: grid.lon0 + col * grid.cellLon,
    cellLat: grid.cellLat,
    cellLon: grid.cellLon,
    cells: Array.from({ length: width }, (_, i) => {
      const line = (grid.rows[row + i] ?? "").replace(/([.wtc])(\d+)/g, (_run, kind: string, run: string) => kind.repeat(Number(run)));
      return Array.from({ length: width }, (_cell, k) => line[col + k] ?? ".").join("");
    }),
  };
}
