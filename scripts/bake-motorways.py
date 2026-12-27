"""고속도로와 나들목 연결로를 동별 도로(public/walkable/roads)에 넣는다. 처음 자료는 걸을 수 있는 길만 뽑아 고속도로가 빠져 있다.

https://overpass-api.de/api/interpreter 에 아래 질의를 보내 받은 JSON을 넣는다. (© OpenStreetMap contributors, ODbL)
  [out:json][timeout:270];area["ISO3166-1"="KR"][admin_level=2]->.k;way["highway"~"^(motorway|motorway_link)$"](area.k);out tags geom;
이미 넣은 선은 건너뛰므로 여러 번 실행해도 된다. 바뀐 동 번호를 출력한다.
  python3 scripts/bake-motorways.py <motorways.json> > dongs.txt
  python3 scripts/build-walkable-graph.py $(cat dongs.txt)
  python3 scripts/build-walkable-raster.py $(cat dongs.txt)
  node --max-old-space-size=8000 scripts/bake-route-hubs.mjs
서버 길찾기는 DB의 route_dong_graphs를 먼저 읽으므로 바뀐 동의 graph를 DB에도 올려야 한다.
"""
from __future__ import annotations

import importlib.util
import json
import math
import sys
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("harbors", ROOT / "scripts/connect-harbors.py")
harbors = importlib.util.module_from_spec(spec)
spec.loader.exec_module(harbors)

SIMPLIFY_M = 1.5
STEP_M = 50  # 길찾기는 점에서만 멈춘다. 곧은 구간에도 이 간격으로 점을 둔다
SAMPLE_M = 25
CELL_DEG = 0.02
LAND = defaultdict(list)
for land in harbors.LAND:
    for cx in range(int(land[0] / CELL_DEG), int(land[2] / CELL_DEG) + 1):
        for cy in range(int(land[1] / CELL_DEG), int(land[3] / CELL_DEG) + 1):
            LAND[cx, cy].append(land)


ALL_LAND = harbors.LAND


def dong_at(p: harbors.Point) -> str:
    """이 자리의 동. 바다 위 다리는 가장 가까운 동에 넣는다."""
    harbors.LAND = LAND.get((int(p[0] / CELL_DEG), int(p[1] / CELL_DEG)), [])
    away = lambda land: harbors.dist(p, (min(max(p[0], land[0]), land[2]), min(max(p[1], land[1]), land[3])))
    return harbors.dong_at(p) or min((land for land in ALL_LAND if land[5] in harbors.index), key=away)[5]


def simplify(line: list, keep: set) -> list:
    """꺾임이 1.5m 안인 점을 뺀다. 다른 길과 만나는 점은 남긴다."""
    def cut(a: int, b: int) -> list:
        (bx, by), worst, at = harbors.flat(line[b], line[a]), SIMPLIFY_M, 0
        size = bx * bx + by * by
        for i in range(a + 1, b):
            x, y = harbors.flat(line[i], line[a])
            t = max(0.0, min(1.0, (x * bx + y * by) / size)) if size else 0.0
            gap = math.hypot(x - bx * t, y - by * t)
            if gap > worst:
                worst, at = gap, i
        return cut(a, at) + cut(at, b)[1:] if at else [line[a], line[b]]

    stops = [i for i, p in enumerate(line) if i in (0, len(line) - 1) or p in keep]
    out = [line[0]]
    for a, b in zip(stops, stops[1:]):
        for q in cut(a, b)[1:]:
            p, n = out[-1], math.ceil(harbors.dist(out[-1], q) / STEP_M)
            out += [(round(p[0] + (q[0] - p[0]) * k / n, 5), round(p[1] + (q[1] - p[1]) * k / n, 5)) for k in range(1, n)] + [q]
    return out


def split(line: list) -> list[tuple[str, list, list]]:
    """동마다 그 동을 지나는 토막과 동 안에 든 점들. 경계를 넘는 구간은 양쪽 동에 다 넣어 이어지게 한다."""
    pieces: dict[str, list[list]] = defaultdict(list)
    inside: dict[str, list] = defaultdict(list)
    last: dict[str, int] = {}
    for i, (a, b) in enumerate(zip(line, line[1:])):
        n = int(harbors.dist(a, b) / SAMPLE_M) + 1
        for k in range(n + 1):
            p = (a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)
            dong = dong_at(p)
            inside[dong].append(p)
            if last.get(dong) == i:
                continue
            if last.get(dong) == i - 1:
                pieces[dong][-1].append(b)
            else:
                pieces[dong].append([a, b])
            last[dong] = i
    return [(dong, runs, inside[dong]) for dong, runs in pieces.items()]


if __name__ == "__main__":
    ways = [[(round(p["lon"], 5), round(p["lat"], 5)) for p in way["geometry"]] for way in json.loads(Path(sys.argv[1]).read_text())["elements"]]
    uses = Counter(p for way in ways for p in set(way))
    shared = {p for p, n in uses.items() if n > 1}
    lines = [line for line in (simplify(way, shared) for way in ways) if len(line) > 1]
    with ProcessPoolExecutor() as pool:
        parts = [part for found in pool.map(split, lines, chunksize=200) for part in found]

    index, changed, known, skipped = harbors.index, set(), {}, set()
    for dong, runs, inside in parts:
        if dong not in index or not (harbors.ROADS / f"{dong}.json").exists():
            skipped.add(dong)
            continue
        roads = harbors.load(dong)
        seen = known.setdefault(dong, {tuple(map(tuple, line)) for line in roads})
        new = [run for run in runs if tuple(run) not in seen]
        if not new:
            continue
        roads += [[list(p) for p in run] for run in new]
        seen.update(map(tuple, new))
        w, s, e, n = index[dong]
        xs, ys = [round(p[0], 5) for p in inside], [round(p[1], 5) for p in inside]
        index[dong] = [min(w, *xs), min(s, *ys), max(e, *xs), max(n, *ys)]
        changed.add(dong)
    for dong in changed:
        (harbors.ROADS / f"{dong}.json").write_text(json.dumps({"v": 1, "roads": harbors.roads[dong]}, separators=(",", ":")))
    if changed:
        (harbors.PUBLIC / "walkable/index.json").write_text(json.dumps(index, separators=(",", ":")))
    print(f"선 {len(lines)}개, 점 {sum(map(len, lines))}개, 바뀐 동 {len(changed)}곳, 도로 자료가 없는 동 {len(skipped)}곳", file=sys.stderr)
    print(" ".join(sorted(changed)))
