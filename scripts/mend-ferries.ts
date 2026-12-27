// 육지를 지나는 여객선 뱃길을 바다로 돌린다 → ferries.json(점선), ferry-schedule.json(배가 다니는 길)
// bake-ferry-schedule.py, bake-sea.py 다음에 실행한다. 이미 바다로만 가는 길은 그대로 두므로 여러 번 실행해도 된다.
//   .sst/platform/node_modules/esbuild/bin/esbuild scripts/mend-ferries.ts --bundle --platform=node --alias:@=./src --outfile=mend.tmp.cjs && node mend.tmp.cjs; rm mend.tmp.cjs

import { readFileSync, writeFileSync } from "node:fs";
import { findSeaPath, isSeaPath, loadSea, seaAt } from "@/lib/sea-route";

type LatLon = [lat: number, lon: number];
const LINES = "public/map-assets/ferries.json", SCHEDULE = "public/map-assets/ferry-schedule.json";

const metres = (points: readonly LatLon[]): number => points.reduce((sum, p, i) => (i === 0 ? 0 : sum + Math.hypot((p[0] - points[i - 1]![0]) * 110_540, (p[1] - points[i - 1]![1]) * 111_320 * Math.cos((p[0] * Math.PI) / 180))), 0);
const at = ([lat, lon]: LatLon): { lat: number; lon: number } => ({ lat, lon });

async function main(): Promise<void> {
  const sea = await loadSea();
  const kept = new Set<string>();
  let mended = 0;
  /** points의 길 가운데 육지에 걸친 구간만 바다로 돌린다. 양 끝(부두)은 육지여도 그대로 둔다. */
  const mend = async (points: LatLon[]): Promise<LatLon[]> => {
    const out: LatLon[] = [points[0]!];
    for (let i = 0; i < points.length - 1;) {
      const last = points.length - 1;
      let next = i + 1;
      while (next < last && !seaAt(sea, at(points[next]!))) next += 1;
      const wet = (k: number): boolean => seaAt(sea, at(points[k]!));
      if (next > i + 1 || !wet(i) || !wet(next) || !(await isSeaPath([at(points[i]!), at(points[next]!)]))) {
        const old = points.slice(i, next + 1);
        const path = await findSeaPath(at(old[0]!), at(old[old.length - 1]!));
        const inner = (path ?? []).map(({ lat, lon }): LatLon => [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5]);
        const line = [old[0]!, ...inner, old[old.length - 1]!].filter((p, k, all) => k === 0 || p[0] !== all[k - 1]![0] || p[1] !== all[k - 1]![1]);
        // 바다 지도에 없는 좁은 물길이면 멀리 돌게 되므로 원래 길을 둔다
        if (path && metres(line) < metres(old) * 2 + 1500) {
          out.push(...line.slice(1));
          mended += 1;
        } else {
          out.push(...old.slice(1));
          kept.add(`${old[0]} → ${old[old.length - 1]} (${Math.round(metres(old))}m, 돌면 ${path ? Math.round(metres(line)) : "없음"})`);
        }
      } else out.push(points[next]!);
      i = next;
    }
    return out;
  };

  const drawn = JSON.parse(readFileSync(LINES, "utf8")) as { lines: LatLon[][] };
  const { lines, ...head } = drawn;
  const fixed: LatLon[][] = [];
  for (const line of lines) fixed.push(await mend(line));
  writeFileSync(LINES, `${JSON.stringify(head).slice(0, -1)},"lines":[\n${fixed.map((line) => JSON.stringify(line)).join(",\n")}\n]}\n`);

  const schedule = JSON.parse(readFileSync(SCHEDULE, "utf8")) as { paths: [string, string, LatLon[], number[]][] };
  for (const path of schedule.paths) {
    const points: LatLon[] = [path[2][0]!], halts = [path[3][0]!, 0];
    for (let i = 2; i < path[3].length; i += 2) {
      points.push(...(await mend(path[2].slice(path[3][i - 1]!, path[3][i + 1]! + 1))).slice(1));
      halts.push(path[3][i]!, points.length - 1);
    }
    [path[2], path[3]] = [points, halts];
  }
  writeFileSync(SCHEDULE, `${JSON.stringify(schedule)}\n`);
  console.log(`고친 구간 ${mended}곳, 그대로 둔 구간 ${kept.size}곳`);
  for (const text of kept) console.log("  ", text);
}

void main();
