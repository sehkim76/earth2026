"""국내 여객선 뱃길을 굽는다 → public/map-assets/ferries.json

https://overpass-api.de/api/interpreter 에 아래 질의를 보내 받은 JSON을 넣는다. (© OpenStreetMap contributors, ODbL)
  [out:json][timeout:100];area["ISO3166-1"="KR"][admin_level=2]->.a;
  (way[route=ferry](area.a);relation[route=ferry](area.a););out geom;
실행: python3 scripts/bake-ferries.py <받은 파일>

운항 여부는 한국해양교통안전공단 운항정보로 맞췄다. (2026-12-26 확인)
  https://komsa.or.kr/prog/pssgCurState/kor/sub03_0202/list.do
"""
from __future__ import annotations

import heapq
import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
elements = json.loads(Path(sys.argv[1]).read_text())["elements"]

# 한자·가나·키릴 글자가 든 이름은 중국·일본·러시아 노선이다
FOREIGN = re.compile(r"[\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff]|Vladivostok|Sakaiminato|Beetle|Camellia")
# 강·호수·운하의 배와 관광 유람선
LEISURE = re.compile(r"유람선|한강버스|정서진호|정원드림호|남이섬|그랜드캐년|포항운하|갯배")
# 이름 없는 강·호수의 배
INLAND = {77108380, 350146024, 351397831, 365326535, 833806343, 905436091, 1336841789, 1336841791}
OEDO = (34.7697805, 128.7096352)  # 외도(거제) 유람선 선착장

# 운항이 끝난 노선: 장흥~제주, 여수~제주, 후포~울릉, 우수영~추자도, 벽파항 출발 셋
RETIRED = {351554839, 874735150, 442995756, 685340185, 780435624, 780435625, 724150327}

# 운항하지만 자료에 없는 노선. 들르는 곳만 적고 뱃길은 육지를 피해 계산한다 (실제 항적이 아니다)
TONGYEONG, YEONHWA, YOKJI = (34.8393, 128.4204), (34.655, 128.351), (34.6339, 128.2683)
WANDO, DEOKJEOK, BAEGYA = (34.3165, 126.7595), (37.2263, 126.1564), (34.6202, 127.6417)
MISSING: dict[str, list[tuple[float, float]]] = {
    "삼천포-제주": [(34.9242, 128.0773), (33.5203, 126.5361)],
    "진도-추자": [(34.374, 126.1342), (33.9624, 126.2975)],
    "완도-추자": [WANDO, (33.9443, 126.3289)],
    "통영-연화-욕지": [TONGYEONG, YEONHWA, YOKJI],
    "중화-연화": [(34.7822, 128.3865), YEONHWA],
    "당포-욕지": [(34.793, 128.3819), YOKJI],
    "당포-국도": [(34.793, 128.3819), (34.5472, 128.443)],
    "통영-용초": [TONGYEONG, (34.7401, 128.5053)],
    "통영-당금": [TONGYEONG, (34.6479, 128.5753)],
    "안흥-가의": [(36.677, 126.1362), (36.6716, 126.0667)],
    "진리-재원": [(35.0813, 126.1217), (35.0795, 126.05)],
    "증도-자은": [(34.9478, 126.1249), (34.934, 126.083)],
    "완도-덕우-황제": [WANDO, (34.229, 127.002), (34.187, 127.088)],
    "덕적-굴업": [DEOKJEOK, (37.1935, 125.996)],
    "덕적-백아-울도": [DEOKJEOK, (37.078, 125.957), (37.033, 125.995)],
    "백야-개도": [BAEGYA, (34.5803, 127.6714)],
    "백야-하화-낭도": [BAEGYA, (34.5955, 127.611), (34.6051, 127.5391)],
    "산이수동-마라": [(33.2059, 126.2913), (33.122, 126.2698)],
    "선수-주문": [(37.6384, 126.3856), (37.6546, 126.236)],
    "북항-남강-가산": [(34.8044, 126.3649), (34.8098, 126.0733), (34.7611, 125.9986)],
    "남강-수치": [(34.8098, 126.0733), (34.7444, 126.0117)],
    "목포-북항": [(34.7817, 126.3844), (34.8044, 126.3649)],
    "도초-우이": [(34.7156, 125.936), (34.6207, 125.856)],
    "하의-도초": [(34.6275, 126.0109), (34.669, 125.9498)],
    "목포-조도": [(34.7817, 126.3844), (34.3063, 126.0533)],
    "소악-병풍-지도": [(34.9186, 126.2011), (34.955, 126.2173), (35.0436, 126.2031)],
    "향화-송이": [(35.1681, 126.3595), (35.2734, 126.1491)],
    "남면-역포": [(34.5087, 127.771), (34.442, 127.792)],
    "당목-서성": [(34.3783, 126.9467), (34.3374, 126.9958)],
    "동송-일정": [(34.3579, 127.0625), (34.3613, 126.9888)],
    "관암-제승당": [(34.7977, 128.4636), (34.7978, 128.4741)],
}

# 바다 칸(약 170m). 0 바다, 1 해안 가까이, 2 육지
SOUTH, WEST, DLAT, DLON = 33.0, 125.5, 0.0015, 0.0018
ROWS, COLS = 3200, 2000


def land_grid() -> list[bytearray]:
    topo = json.loads((ROOT / "public/boundaries/kor_dong_hd.topojson").read_text())
    scale, shift = topo["transform"]["scale"], topo["transform"]["translate"]
    arcs = []
    for arc in topo["arcs"]:
        x = y = 0
        points = []
        for dx, dy in arc:
            x, y = x + dx, y + dy
            points.append(((y * scale[1] + shift[1] - SOUTH) / DLAT, (x * scale[0] + shift[0] - WEST) / DLON))
        arcs.append(points)
    grid = [bytearray(COLS) for _ in range(ROWS)]
    for shape in next(iter(topo["objects"].values()))["geometries"]:
        polygons = [shape["arcs"]] if shape["type"] == "Polygon" else shape.get("arcs", [])
        for polygon in polygons:
            crossings: dict[int, list[float]] = {}
            for ring in polygon:
                points = [p for i in ring for p in (arcs[i] if i >= 0 else arcs[~i][::-1])]
                for (r1, c1), (r2, c2) in zip(points, points[1:]):
                    if 0 <= r1 < ROWS and 0 <= c1 < COLS:
                        grid[int(r1)][int(c1)] = 2  # 한 칸보다 작은 섬도 남긴다
                    if r1 == r2:
                        continue
                    for row in range(max(0, math.ceil(min(r1, r2) - 0.5)), min(ROWS, math.ceil(max(r1, r2) - 0.5))):
                        crossings.setdefault(row, []).append(c1 + (row + 0.5 - r1) * (c2 - c1) / (r2 - r1))
            for row, xs in crossings.items():
                xs.sort()
                for a, b in zip(xs[::2], xs[1::2]):
                    lo, hi = max(0, math.ceil(a - 0.5)), min(COLS, math.ceil(b - 0.5))
                    if hi > lo:
                        grid[row][lo:hi] = b"\x02" * (hi - lo)
    land = [bytes(row) for row in grid]
    for r in range(2, ROWS - 2):
        if 2 not in land[r]:
            continue
        for c in range(2, COLS - 2):
            if land[r][c] == 2:
                for rr in range(r - 2, r + 3):
                    for cc in range(c - 2, c + 3):
                        if not grid[rr][cc]:
                            grid[rr][cc] = 1
    # 큰 바다와 이어지지 않은 물은 막는다
    first = int((33.2 - SOUTH) / DLAT) * COLS + int((127.5 - WEST) / DLON)
    reached = bytearray(ROWS * COLS)
    reached[first] = 1
    stack = [first]
    while stack:
        at = stack.pop()
        r, c = divmod(at, COLS)
        for rr, cc in ((r - 1, c), (r + 1, c), (r, c - 1), (r, c + 1)):
            if 0 <= rr < ROWS and 0 <= cc < COLS and grid[rr][cc] < 2 and not reached[rr * COLS + cc]:
                reached[rr * COLS + cc] = 1
                stack.append(rr * COLS + cc)
    for r in range(ROWS):
        for c in range(COLS):
            if not reached[r * COLS + c]:
                grid[r][c] = 2
    return grid


def line_cost(grid: list[bytearray], a: tuple[int, int], b: tuple[int, int]) -> float:
    steps = max(abs(a[0] - b[0]), abs(a[1] - b[1])) * 2 or 1
    cells = [grid[round(a[0] + (b[0] - a[0]) * i / steps)][round(a[1] + (b[1] - a[1]) * i / steps)] for i in range(steps + 1)]
    return math.inf if 2 in cells else math.dist(a, b) * (1 + 3 * cells.count(1) / len(cells))


def sea_route(grid: list[bytearray], start: tuple[float, float], goal: tuple[float, float]) -> list[tuple[float, float]]:
    def snap(p: tuple[float, float]) -> tuple[int, int]:
        r, c = int((p[0] - SOUTH) / DLAT), int((p[1] - WEST) / DLON)
        near = [(math.hypot(i, j), r + i, c + j) for i in range(-8, 9) for j in range(-8, 9) if grid[r + i][c + j] < 2]
        return min(near)[1:]

    a, b = snap(start), snap(goal)
    cost, came, queue = {a: 0.0}, {a: a}, [(math.dist(a, b), a)]
    while queue:
        _, cell = heapq.heappop(queue)
        if cell == b:
            break
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                n = (cell[0] + i, cell[1] + j)
                if n == cell or not (0 <= n[0] < ROWS and 0 <= n[1] < COLS) or grid[n[0]][n[1]] == 2:
                    continue
                total = cost[cell] + math.hypot(i, j) * (4 if grid[n[0]][n[1]] else 1)
                if total < cost.get(n, math.inf):
                    cost[n], came[n] = total, cell
                    heapq.heappush(queue, (total + math.dist(n, b), n))
    if b not in came:
        raise ValueError(f"뱃길을 찾지 못했습니다: {start} → {goal}")
    path = [b]
    while path[-1] != a:
        path.append(came[path[-1]])
    path.reverse()
    # 계단 모양을 곧게 편다
    kept, i = [a], 0
    while i < len(path) - 1:
        i = max((j for j in (i + 1, *range(i + 2, len(path), 3), len(path) - 1) if line_cost(grid, path[i], path[j]) <= (cost[path[j]] - cost[path[i]]) * 1.001 + 1e-6), default=i + 1)
        kept.append(path[i])
    return [start, *((SOUTH + (r + 0.5) * DLAT, WEST + (c + 0.5) * DLON) for r, c in kept), goal]


def skip(name: str) -> bool:
    return bool(FOREIGN.search(name) or LEISURE.search(name))


ways: dict[int, tuple[str, list[tuple[float, float]]]] = {}
for e in elements:
    if e["type"] == "way":
        ways[e["id"]] = (e["tags"].get("name", ""), [(p["lat"], p["lon"]) for p in e["geometry"]])
# 노선(relation)에만 딸린 구간. 이름 없는 노선은 이미 다 들어 있거나 외국 노선이다
for e in elements:
    if e["type"] == "relation" and e["tags"].get("name"):
        for m in e["members"]:
            if m["type"] == "way" and m["ref"] not in ways:
                ways[m["ref"]] = (e["tags"]["name"], [(p["lat"], p["lon"]) for p in m["geometry"]])
sea = land_grid()
for name, stops in MISSING.items():
    for a, b in zip(stops, stops[1:]):
        ways[-1 - len(ways)] = (name, sea_route(sea, a, b))

lines: list[list[tuple[float, float]]] = []
seen: set[frozenset[tuple[float, float]]] = set()
kept: list[str] = []
for way_id, (name, points) in sorted(ways.items()):
    # 제자리로 돌아오는 선은 섬 일주 유람선이다
    if skip(name) or way_id in INLAND or way_id in RETIRED or points[0] == points[-1] or OEDO in (points[0], points[-1]):
        continue
    kept.append(name)
    rounded = [(round(lat, 4), round(lon, 4)) for lat, lon in points]
    line = [rounded[0]]
    # 같은 구간을 두 번 그리면 점선이 메워지므로 한 번만 남긴다
    for a, b in zip(rounded, rounded[1:]):
        if a == b:
            continue
        if frozenset((a, b)) in seen:
            if len(line) > 1:
                lines.append(line)
            line = [b]
            continue
        seen.add(frozenset((a, b)))
        line.append(b)
    if len(line) > 1:
        lines.append(line)

# 자료가 어긋나면 멈춘다
for line in lines:
    for lat, lon in line:
        if not (33 < lat < 38.7 and 124.5 < lon < 132.0):
            raise ValueError(f"국내 바다를 벗어납니다: {lat}, {lon}")
for must in ("목포 - 제주", "완도 - 제주", "포항 - 울릉", "강릉항-울릉도(저동항)", "모슬포-마라도", "삼천포-제주"):
    if not any(must in name for name in kept):
        raise ValueError(f"노선이 빠졌습니다: {must}")

output = ROOT / "public/map-assets/ferries.json"
with output.open("w") as file:
    file.write('{"source":"© OpenStreetMap contributors, 한국해양교통안전공단 운항정보","license":"ODbL-1.0","licenseUrl":"https://opendatacommons.org/licenses/odbl/1-0/","attributionUrl":"https://www.openstreetmap.org/copyright",')
    file.write('"fields":["lat","lon"],"lines":[\n')
    file.write(",\n".join(json.dumps(line, separators=(",", ":")) for line in lines))
    file.write("\n]}\n")
print(f"노선 {len(kept)}개, 선 {len(lines)}개, 점 {sum(map(len, lines))}개 → {output}")
