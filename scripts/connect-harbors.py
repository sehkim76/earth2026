"""항구를 도로 옆으로 옮기고, 가까운 도로가 없으면 도로를 항구까지 늘린다.

bake-harbors.py 다음에 실행한다. 여객선 부두에 놓인 항구(bake-ferry-schedule.py)는 옮기지 않고, 되도록 땅을 따라 길을 낸다. harbors.json, walkable/roads, walkable/index.json을 고치고
다시 구워야 할 동 번호를 출력한다. 이미 붙은 항구는 그대로 두므로 여러 번 실행해도 된다.
  python3 scripts/connect-harbors.py > dongs.txt
  python3 scripts/build-walkable-graph.py $(cat dongs.txt)
  python3 scripts/build-walkable-raster.py $(cat dongs.txt)
서버 길찾기는 DB의 route_dong_graphs를 먼저 읽으므로 바뀐 동의 graph를 DB에도 올려야 한다.
"""
from __future__ import annotations

import heapq
import json
import math
import sys
from pathlib import Path

PUBLIC = Path(__file__).resolve().parents[1] / "public"
ROADS = PUBLIC / "walkable/roads"
BESIDE_M = 15  # 이동 가능 폭(도로 양옆 15m)의 가장자리
NEAR_M = 100  # 이보다 가까우면 항구를 옮기고, 멀면 도로를 늘린다
BRIDGE_M, REACH_M = 800, 1200  # 바다를 이만큼까지만 다리로 잇는다. 더 멀면 섬 안에만 길을 낸다
STEP_M = 10

Point = tuple  # (lon, lat)
index: dict[str, list[float]] = json.loads((PUBLIC / "walkable/index.json").read_text())
roads: dict[str, list] = {}
changed: set[str] = set()


def load(dong: str) -> list:
    if dong not in roads:
        roads[dong] = json.loads((ROADS / f"{dong}.json").read_text())["roads"]
    return roads[dong]


def flat(p: Point, o: Point) -> tuple[float, float]:
    return (p[0] - o[0]) * 111320 * math.cos(math.radians(o[1])), (p[1] - o[1]) * 110540


def dist(a: Point, b: Point) -> float:
    return math.hypot(*flat(a, b))


def toward(a: Point, b: Point, meters: float) -> Point:
    t = min(1.0, meters / max(dist(a, b), 1e-9))
    return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t


def read_land() -> list:
    topo = json.loads((PUBLIC / "boundaries/kor_dong_hd.topojson").read_text())
    (sx, sy), (tx, ty) = topo["transform"]["scale"], topo["transform"]["translate"]
    arcs = []
    for arc in topo["arcs"]:
        x = y = 0
        line = []
        for dx, dy in arc:
            x, y = x + dx, y + dy
            line.append((x * sx + tx, y * sy + ty))
        arcs.append(line)
    out = []
    for g in next(iter(topo["objects"].values()))["geometries"]:
        if not g.get("arcs"):
            continue
        for polygon in [g["arcs"]] if g["type"] == "Polygon" else g["arcs"]:
            ring = [p for i in polygon[0] for p in (arcs[i] if i >= 0 else arcs[~i][::-1])]
            xs, ys = [p[0] for p in ring], [p[1] for p in ring]
            out.append((min(xs), min(ys), max(xs), max(ys), ring, g["properties"]["shapeID"]))
    return out


LAND = read_land()
PIERS = {(lon, lat) for _, lat, lon in json.loads((PUBLIC / "map-assets/ferry-schedule.json").read_text())["ports"]}


def dong_at(p: Point) -> str | None:
    x, y = p
    for x0, y0, x1, y1, ring, dong in LAND:
        if not (x0 <= x <= x1 and y0 <= y <= y1):
            continue
        inside, b = False, ring[-1]
        for a in ring:
            if (a[1] > y) != (b[1] > y) and x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]:
                inside = not inside
            b = a
        if inside:
            return dong
    return None


def home_dong(p: Point) -> str:
    """항구가 속한 동. 부두가 바다 위면 가장 가까운 해안의 동."""
    near = lambda land: math.hypot(max(land[0] - p[0], 0, p[0] - land[2]), max(land[1] - p[1], 0, p[1] - land[3])) < 0.02
    return dong_at(p) or min((min(dist(p, q) for q in land[4]), land[5]) for land in LAND if near(land))[1]


def nearest_road(p: Point) -> tuple[float, str, int, int, Point]:
    """(거리, 동, 도로 번호, 점 번호, 도로 위 지점). 점 번호는 그 지점이 놓인 구간의 뒤쪽 점이다."""
    best = (math.inf, "", 0, 0, p)
    boxes = []
    for dong, (w, s, e, n) in index.items():
        if (ROADS / f"{dong}.json").exists():
            boxes.append((dist((min(max(p[0], w), e), min(max(p[1], s), n)), p), dong))
    for gap, dong in sorted(boxes):
        if gap >= best[0]:
            break
        for li, line in enumerate(load(dong)):
            for i in range(1, len(line)):
                (ax, ay), (bx, by) = flat(line[i - 1], p), flat(line[i], p)
                dx, dy = bx - ax, by - ay
                size = dx * dx + dy * dy
                t = max(0.0, min(1.0, -(ax * dx + ay * dy) / size)) if size else 0.0
                d = math.hypot(ax + t * dx, ay + t * dy)
                if d < best[0]:
                    a, b = line[i - 1], line[i]
                    best = (d, dong, li, i, (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return best


def add_road(line: list[Point], home: str) -> None:
    """지나는 동마다 같은 도로를 넣고, 동 범위도 도로가 들어가게 넓힌다."""
    rounded = [[round(x, 5), round(y, 5)] for x, y in line]
    crossed = {dong_at(toward(a, b, i * STEP_M)) for a, b in zip(line, line[1:]) for i in range(max(1, int(dist(a, b) / STEP_M)) + 1)}
    for dong in {home, *crossed} - {None}:
        if dong not in index or not (ROADS / f"{dong}.json").exists():
            continue
        load(dong).append(rounded)
        w, s, e, north = index[dong]
        xs, ys = [p[0] for p in rounded], [p[1] for p in rounded]
        index[dong] = [min(w, *xs), min(s, *ys), max(e, *xs), max(north, *ys)]
        changed.add(dong)


def join_road(at: Point) -> list[float]:
    """가장 가까운 도로 위에 이음점을 넣는다. 길찾기 그래프는 점이 똑같아야 이어진다."""
    _, dong, li, i, road = nearest_road(at)
    line, joint = load(dong)[li], [round(road[0], 5), round(road[1], 5)]
    if joint not in line:
        line.insert(i, joint)
        changed.add(dong)
    return joint


def pave_pier(p: Point) -> None:
    """부두에서 가장 가까운 도로까지 길을 낸다. 물 위는 5배 멀게 쳐서 되도록 땅을 따라간다."""
    reach = 800 // STEP_M
    kx = 111320 * math.cos(math.radians(p[1]))
    spot = lambda c: (p[0] + c[0] * STEP_M / kx, p[1] + c[1] * STEP_M / 110540)
    paved: set[tuple[int, int]] = set()
    for dong, (w, s, e, n) in index.items():
        if dist((min(max(p[0], w), e), min(max(p[1], s), n)), p) > 800 or not (ROADS / f"{dong}.json").exists():
            continue
        for line in load(dong):
            for a, b in zip(line, line[1:]):
                for i in range(int(dist(a, b) / STEP_M) + 1):
                    x, y = flat(toward(a, b, i * STEP_M), p)
                    paved.add((round(x / STEP_M), round(y / STEP_M)))
    wet: dict[tuple[int, int], float] = {}
    cost, came, queue, end = {(0, 0): 0.0}, {}, [(0.0, (0, 0))], None
    while queue:
        spent, at = heapq.heappop(queue)
        if at in paved:
            end = at
            break
        if spent > cost[at]:
            continue
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
            to = at[0] + dx, at[1] + dy
            if max(abs(to[0]), abs(to[1])) > reach:
                continue
            if to not in wet:
                wet[to] = 1 if dong_at(spot(to)) else 5
            total = spent + math.hypot(dx, dy) * wet[to]
            if total < cost.get(to, math.inf):
                cost[to], came[to] = total, at
                heapq.heappush(queue, (total, to))
    if end is None:
        raise ValueError(f"부두 가까이에 도로가 없습니다: {p}")
    cells = [end]
    while cells[-1] in came:
        cells.append(came[cells[-1]])
    # 한 방향으로 이어지는 칸은 양 끝만 남긴다
    turns = [c for k, c in enumerate(cells) if k in (0, len(cells) - 1) or (c[0] - cells[k - 1][0], c[1] - cells[k - 1][1]) != (cells[k + 1][0] - c[0], cells[k + 1][1] - c[1])]
    add_road([join_road(spot(end)), *(spot(c) for c in turns[1:-1]), p], home_dong(p))


def connect(p: Point) -> tuple[str, Point]:
    if p in PIERS:
        if nearest_road(p)[0] <= BESIDE_M + 5:
            return "그대로", p
        pave_pier(p)
        return "부두 길", p
    d, home, _, _, road = nearest_road(p)
    if d <= BESIDE_M + 5:
        return "그대로", p
    if d <= NEAR_M:
        return "옮김", toward(road, p, BESIDE_M)
    # 항구에서 도로까지 훑어 첫 땅(60m 이상)을 찾는다. 앞바다에 찍힌 좌표는 그 해안으로 온다
    n = int(d / STEP_M)
    on_land = [dong_at(toward(p, road, k * STEP_M)) is not None for k in range(n + 1)]
    run = max(1, 60 // STEP_M)
    first = next((k for k in range(n + 1) if all(on_land[k:k + run])), n)
    if first * STEP_M > REACH_M:  # 작은 섬 끝에 찍힌 좌표. 건너편 육지로 끌려가지 않게 섬에 남긴다
        first = next(k for k in range(n + 1) if on_land[k])
    shore = toward(p, road, first * STEP_M)
    left = dist(shore, road)
    if left <= NEAR_M:
        return "옮김", toward(road, p, BESIDE_M)
    water = on_land[first:].count(False) * STEP_M
    if left <= REACH_M and water <= BRIDGE_M:
        add_road([join_road(road), shore], home)
        return "도로 연장", shore
    # 외딴 섬: 땅이 가장 길게 이어지는 쪽으로 250m까지 길을 낸다
    best: list[Point] = []
    for turn in range(24):
        a = math.radians(turn * 15)
        aim = (shore[0] + math.cos(a) * 0.01, shore[1] + math.sin(a) * 0.01)
        path = [shore]
        while len(path) <= 25 and dong_at(toward(shore, aim, len(path) * STEP_M)):
            path.append(toward(shore, aim, len(path) * STEP_M))
        if len(path) > len(best):
            best = path
    if len(best) < 4:
        raise ValueError(f"섬에 길을 낼 땅이 없습니다: {p}")
    add_road([best[0], best[-1]], dong_at(best[1]) or home)
    return "섬 안 도로", shore


if __name__ == "__main__":  # bake-rails.py가 위의 함수를 빌려 쓴다
    path = PUBLIC / "map-assets/harbors.json"
    data = json.loads(path.read_text())
    for site in data["sites"]:
        name, _, lat, lon = site[:4]
        how, (x, y) = connect((lon, lat))
        moved = dist((x, y), (lon, lat))
        site[2:] = [round(y, 5), round(x, 5), home_dong((x, y))]
        if how != "그대로" and (how != "옮김" or moved > 300):
            print(f"{how}: {name} (항구 이동 {moved:.0f}m)", file=sys.stderr)
    for name, _, lat, lon, *_dong in data["sites"]:
        gap = nearest_road((lon, lat))[0]
        if gap > BESIDE_M + 6:
            raise ValueError(f"도로에 붙지 않았습니다: {name} {gap:.0f}m")

    data["fields"] = ["name", "kind", "lat", "lon", "dong"]
    rows = ",\n".join(json.dumps(s, ensure_ascii=False, separators=(",", ":")) for s in data.pop("sites"))
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"))[:-1] + ',"sites":[\n' + rows + "\n]}\n")
    for dong in changed:
        (ROADS / f"{dong}.json").write_text(json.dumps({"v": 1, "roads": roads[dong]}, separators=(",", ":")))
    if changed:
        (PUBLIC / "walkable/index.json").write_text(json.dumps(index, separators=(",", ":")))
    print(" ".join(sorted(changed)))
