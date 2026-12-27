"""KTX역(역참)·철로·시간표를 굽는다 → public/map-assets/stations.json, rails.json

실행: python3 scripts/bake-rails.py <ktx.xlsx> <osm.json>
  ktx.xlsx  코레일 "KTX 시간표" (2026-11-01 기준)  https://www.korail.com/ticket/reserve/train-timeTable
  osm.json  https://overpass-api.de/api/interpreter 에 아래 질의를 보내 받은 JSON (© OpenStreetMap contributors, ODbL)
    [out:json][timeout:170];area["ISO3166-1"="KR"][admin_level=2]->.a;
    (way[railway=rail][usage~"^(main|branch)$"](area.a);)->.w;.w out geom qt;
    (node[railway~"^(station|halt)$"][name](area.a);way[railway=station][name](area.a);relation[railway=station][name](area.a););out center tags qt;

시간표에는 역마다 시각이 하나다. 역마차는 그 시각에 역을 지나는 것으로 본다(서 있는 시간은 자료에 없다).
공휴일 운행은 자료에 없어 요일만 따른다.
"""
from __future__ import annotations

import heapq
import importlib.util
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("harbors", ROOT / "scripts/connect-harbors.py")
harbors = importlib.util.module_from_spec(spec)
spec.loader.exec_module(harbors)

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
DAYS = "월화수목금토일"
PANGYO = (37.3948, 127.1112)  # 경강선 판교역. 장항선에도 같은 이름의 역이 있다
SIMPLIFY_M = 12

Point = tuple  # (lat, lon)


def dist(a: Point, b: Point) -> float:
    return math.hypot((b[0] - a[0]) * 110540, (b[1] - a[1]) * 111320 * math.cos(math.radians(a[0])))


def read_sheets(path: str) -> list[dict[int, dict[int, str]]]:
    book = zipfile.ZipFile(path)
    shared = ["".join(t.text or "" for t in s.iter(f"{NS}t")) for s in ET.fromstring(book.read("xl/sharedStrings.xml"))]
    targets = {r.get("Id"): r.get("Target") for r in ET.fromstring(book.read("xl/_rels/workbook.xml.rels"))}
    out = []
    for sheet in ET.fromstring(book.read("xl/workbook.xml")).find(f"{NS}sheets"):
        target = targets[sheet.get(REL)].lstrip("/")
        rows: dict[int, dict[int, str]] = defaultdict(dict)
        for cell in ET.fromstring(book.read(target if target.startswith("xl/") else f"xl/{target}")).iter(f"{NS}c"):
            letters, row = re.match(r"([A-Z]+)(\d+)", cell.get("r")).groups()
            col = 0
            for ch in letters:
                col = col * 26 + ord(ch) - 64
            value = cell.find(f"{NS}v")
            if value is not None:
                rows[int(row)][col] = (shared[int(value.text)] if cell.get("t") == "s" else value.text).strip()
        out.append(rows)
    return out


def read_trains(path: str) -> list[tuple[str, int, list[tuple[str, int]]]]:
    """(이름, 운행 요일 비트, [(역, 첫 역을 떠난 날 0시부터 분)])"""
    trains, seen = [], {}
    for rows in read_sheets(path):
        top = next(r for r in sorted(rows) if "열차번호" in rows[r].values())
        head = rows[top]
        starts = [c for c in sorted(head) if head[c] == "열차번호"]
        for start, end in zip(starts, [*starts[1:], math.inf]):
            note = next(c for c in sorted(head) if start < c < end and head[c].startswith("비고"))
            for r in sorted(rows):
                if r <= top or not rows[r].get(start, "").isdigit():
                    continue
                stops: list[tuple[str, int]] = []
                for c in range(start + 2, note):
                    minute = round(float(rows[r].get(c) or 0) * 1440)
                    if not minute:
                        continue
                    if stops and minute <= stops[-1][1] - 720:  # 자정을 넘긴 뒤의 역
                        minute += 1440
                    stops.append((head[c].split("(")[0], minute))
                days = rows[r][note]
                mask = 127 if days == "매일" else sum(1 << DAYS.index(d) for d in days)
                if any(b[1] <= a[1] for a, b in zip(stops, stops[1:])) or stops[-1][1] - stops[0][1] > 600:
                    raise ValueError(f"시각이 이상합니다: {rows[r][start]} {stops}")
                kind = re.sub(r"[_ -]?(산천|청룡|이음)", r"-\1", rows[r][start + 1])
                # 두 열차를 이어 붙여 함께 달리는 편은 하나로 본다
                key = (mask, tuple(stops))
                if key not in seen:
                    seen[key] = True
                    trains.append((f"{kind} {rows[r][start]}", mask, stops))
    return trains


def simplify(points: list[Point]) -> list[Point]:
    keep, stack = {0, len(points) - 1}, [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        k = math.cos(math.radians(points[a][0]))
        ax, ay = 0.0, 0.0
        bx, by = (points[b][1] - points[a][1]) * 111320 * k, (points[b][0] - points[a][0]) * 110540
        size = bx * bx + by * by
        worst, at = SIMPLIFY_M, -1
        for i in range(a + 1, b):
            x, y = (points[i][1] - points[a][1]) * 111320 * k, (points[i][0] - points[a][0]) * 110540
            t = max(0.0, min(1.0, (x * bx + y * by) / size)) if size else 0.0
            d = math.hypot(x - t * bx - ax, y - t * by - ay)
            if d > worst:
                worst, at = d, i
        if at > 0:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [points[i] for i in sorted(keep)]


trains = read_trains(sys.argv[1])
elements = json.loads(Path(sys.argv[2]).read_text())["elements"]
graph: dict[Point, dict[Point, float]] = defaultdict(dict)
for e in elements:
    if e["type"] != "way" or "geometry" not in e:
        continue
    fast = e["tags"].get("highspeed") == "yes"
    line = [(round(p["lat"], 6), round(p["lon"], 6)) for p in e["geometry"]]
    for a, b in zip(line, line[1:]):
        graph[a][b] = graph[b][a] = dist(a, b) * (1 if fast else 1.1)


# 상행·하행 선로를 잇는 건넘선은 자료에 없다. 60m 안의 선로로는 건너갈 수 있게 하되, 꼭 필요할 때만 쓰게 비싸게 매긴다
cells: dict[tuple[int, int], list[Point]] = defaultdict(list)
for p in graph:
    cells[int(p[0] / 0.0008), int(p[1] / 0.0008)].append(p)
for (y, x), points in cells.items():
    near = [q for dy in (-1, 0, 1) for dx in (-1, 0, 1) for q in cells.get((y + dy, x + dx), [])]
    for p in points:
        for q in near:
            if q != p and q not in graph[p] and dist(p, q) <= 60:
                graph[p][q] = graph[q][p] = 3000

wanted = sorted({name for _, _, stops in trains for name, _ in stops})
spots: dict[str, list[Point]] = defaultdict(list)
for e in elements:
    at = e.get("center") or e
    name = re.sub(r"\(.*|\s", "", e.get("tags", {}).get("name", ""))
    if "geometry" not in e and "lat" in at and e["tags"].get("station") not in ("subway", "light_rail"):
        spots[name].append((at["lat"], at["lon"]))
spots["김천구미"] = spots["김천구미"] or [(36.113, 128.1807)]
spots["판교"] = [PANGYO]
rail: dict[str, Point] = {}
for name in wanted:
    gap, rail[name] = min((dist(p, q), q) for p in spots[name] for q in graph if abs(p[0] - q[0]) < 0.01 and abs(p[1] - q[1]) < 0.01)
    if gap > 400:
        raise ValueError(f"철로에서 먼 역: {name} {gap:.0f}m")


def route(a: Point, b: Point) -> list[Point]:
    best, came, heap = {a: 0.0}, {}, [(0.0, a)]
    while heap:
        cost, p = heapq.heappop(heap)
        if p == b:
            break
        if cost > best[p]:
            continue
        for q, w in graph[p].items():
            if cost + w < best.get(q, math.inf):
                best[q] = cost + w
                came[q] = p
                heapq.heappush(heap, (cost + w, q))
    path = [b]
    while path[-1] != a:
        path.append(came[path[-1]])
    return path[::-1]


pairs = {tuple(sorted((a, b))) for _, _, stops in trains for (a, _), (b, _) in zip(stops, stops[1:])}
paths: dict[tuple[str, str], list[Point]] = {}
used: dict[Point, set[Point]] = defaultdict(set)
for a, b in sorted(pairs, key=lambda pair: -dist(rail[pair[0]], rail[pair[1]])):
    paths[a, b] = path = route(rail[a], rail[b])
    length = sum(map(dist, path, path[1:]))
    if length > 1.6 * dist(rail[a], rail[b]) + 3000:
        print(f"돌아가는 철로: {a}-{b} {length / 1000:.0f}km (직선 {dist(rail[a], rail[b]) / 1000:.0f}km)", file=sys.stderr)
    for p, q in zip(path, path[1:]):
        if q not in used[p]:
            used[p].add(q)
            used[q].add(p)
            graph[p][q] *= 0.85  # 나란한 선로를 여러 줄로 그리지 않게, 이미 쓴 선로를 먼저 고른다
            graph[q][p] = graph[p][q]

# 그릴 철로: 쓴 선로를 갈림길에서 끊어 한 번씩만 담는다
lines, left = [], {p: set(qs) for p, qs in used.items()}
stops_at = set(rail.values())
ends = sorted((p for p, qs in used.items() if len(qs) != 2 or p in stops_at))
for start in ends:
    while left[start]:
        line = [start]
        while True:
            q = left[line[-1]].pop()
            left[q].discard(line[-1])
            line.append(q)
            if len(used[q]) != 2 or q in stops_at:
                break
        lines.append(simplify(line))

number = {name: i for i, name in enumerate(wanted)}
stations = []
for name in wanted:
    lat, lon = rail[name]
    gap, _, _, _, road = harbors.nearest_road((lon, lat))
    # 역참은 도로 가에 두어 부대가 걸어 닿게 한다
    x, y = harbors.toward(road, (lon, lat), harbors.BESIDE_M) if gap > harbors.BESIDE_M else (lon, lat)
    if gap > 250:
        print(f"도로에서 먼 역: {name} {gap:.0f}m", file=sys.stderr)
    stations.append([name, round(y, 5), round(x, 5), harbors.home_dong((x, y))])
compact = lambda points: [[round(p[0], 5), round(p[1], 5)] for p in points]
credit = {
    "source": "한국철도공사 KTX 시간표(2026-11-01 기준), © OpenStreetMap contributors",
    "license": "ODbL-1.0", "licenseUrl": "https://opendatacommons.org/licenses/odbl/1-0/", "attributionUrl": "https://www.openstreetmap.org/copyright",
}
data = {
    **credit,
    "fields": {
        "tracks": "[역 번호(stations.json의 순서), 역 번호, [[lat, lon], …]]",
        "trains": "[이름, 운행 요일 비트(월=1 … 일=64), [역 번호, 떠나는 분(첫 역을 떠난 날 0시부터, 한국 시각), …]]", "lines": "그릴 철로",
    },
    "tracks": [[number[a], number[b], compact(simplify(path))] for (a, b), path in sorted(paths.items())],
    "lines": [compact(line) for line in lines],
    "trains": [[name, mask, [v for stop, minute in stops for v in (number[stop], minute)]] for name, mask, stops in trains],
}
rows = ",\n".join(json.dumps(s, ensure_ascii=False, separators=(",", ":")) for s in stations)
head = json.dumps({**credit, "fields": ["name", "lat", "lon", "dong"]}, ensure_ascii=False, separators=(",", ":"))
(ROOT / "public/map-assets/stations.json").write_text(head[:-1] + ',"sites":[\n' + rows + "\n]}\n")
out = ROOT / "public/map-assets/rails.json"
out.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n")
print(f"역 {len(stations)} 구간 {len(paths)} 선 {len(lines)} 열차 {len(trains)} · {out.stat().st_size // 1024}KB", file=sys.stderr)
