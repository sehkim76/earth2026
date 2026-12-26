"""배가 다니는 바다 칸을 굽는다 → public/map-assets/sea.json

항구마다 배를 대는 바다 칸(정박지)도 함께 적는다. harbors.json을 고치면 다시 굽는다.
실행: python3 scripts/bake-sea.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# 바다 칸(약 170m). 0 바다, 1 해안 가까이, 2 육지
SOUTH, WEST, DLAT, DLON = 32.95, 124.5, 0.0015, 0.0018
ROWS, COLS = 3840, 4200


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


grid = land_grid()

# 줄마다 종류(~ 바다, c 해안 가까이, # 육지)와 이어지는 칸 수를 적는다
rows: list[str] = []
for row in grid:
    text, run, kind = [], 0, row[0]
    for value in (*row, -1):
        if value == kind:
            run += 1
            continue
        text.append(f"{'~c#'[kind]}{run}")
        run, kind = 1, value
    rows.append("".join(text))

berths: dict[str, list[float]] = {}
for name, _, lat, lon, dong in json.loads((ROOT / "public/map-assets/harbors.json").read_text())["sites"]:
    r, c = int((lat - SOUTH) / DLAT), int((lon - WEST) / DLON)
    near = [
        (math.hypot(i * DLAT * 110540, j * DLON * 111320 * math.cos(math.radians(lat))), r + i, c + j)
        for i in range(-30, 31) for j in range(-30, 31)
        if 0 <= r + i < ROWS and 0 <= c + j < COLS and grid[r + i][c + j] < 2
    ]
    if not near:
        print("바다가 없는 항구:", name, dong)
        continue
    distance, rr, cc = min(near)
    if distance > 700:
        print(f"먼 정박지: {name} {distance:.0f}m")
    berths[f"{name}-{dong}"] = [round(SOUTH + (rr + 0.5) * DLAT, 5), round(WEST + (cc + 0.5) * DLON, 5)]

(ROOT / "public/map-assets/sea.json").write_text(json.dumps(
    {"south": SOUTH, "west": WEST, "dLat": DLAT, "dLon": DLON, "rows": rows}, separators=(",", ":")))
(ROOT / "public/map-assets/harbor-berths.json").write_text(json.dumps(berths, ensure_ascii=False, separators=(",", ":")))
print(len(berths), "정박지")
