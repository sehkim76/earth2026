"""배가 다니는 바다 칸을 굽는다 → public/map-assets/sea.json

항구마다 배를 대는 바다 칸(정박지)도 함께 적는다. harbors.json을 고치면 다시 굽는다.
실행: python3 scripts/bake-sea.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# 바다 칸(약 170m). 0 바다, 1 해안 가까이, 2 육지, 3 바다와 육지가 섞인 칸
SOUTH, WEST, DLAT, DLON = 32.95, 124.5, 0.0015, 0.0018
ROWS, COLS = 3840, 4200
# 섞인 칸은 가로세로 5조각(약 33m)으로 나눠 방파제와 항구 입구를 가른다
SUB = 5
FULL = (1 << SUB * SUB) - 1
FROWS, FCOLS = ROWS * SUB, COLS * SUB


def land_rows() -> list[int]:
    """조각 줄마다 육지 조각을 비트로 적은 수. 얇은 방파제도 끊기지 않게 경계선이 지나는 조각은 모두 육지다."""
    topo = json.loads((ROOT / "public/boundaries/kor_dong_hd.topojson").read_text())
    scale, shift = topo["transform"]["scale"], topo["transform"]["translate"]
    land = [0] * FROWS
    edge = [bytearray(FCOLS) for _ in range(FROWS)]
    arcs = []
    for arc in topo["arcs"]:
        x = y = 0
        points = []
        for dx, dy in arc:
            x, y = x + dx, y + dy
            points.append(((y * scale[1] + shift[1] - SOUTH) / DLAT * SUB, (x * scale[0] + shift[0] - WEST) / DLON * SUB))
        arcs.append(points)
        last = None
        for (r1, c1), (r2, c2) in zip(points, points[1:]):
            steps = max(1, math.ceil(math.hypot(r2 - r1, c2 - c1) * 4))
            for i in range(steps + 1):
                r, c = int(r1 + (r2 - r1) * i / steps), int(c1 + (c2 - c1) * i / steps)
                if (r, c) == last or not (0 <= r < FROWS and 0 <= c < FCOLS):
                    continue
                edge[r][c] = 1
                if last and r != last[0] and c != last[1]:
                    edge[r][last[1]] = 1  # 모서리로만 닿으면 배가 그 틈으로 샌다
                last = (r, c)
    for row, marks in enumerate(edge):
        at = marks.find(1)
        while at >= 0:
            end = marks.find(0, at)
            end = FCOLS if end < 0 else end
            land[row] |= (1 << end) - (1 << at)
            at = marks.find(1, end)
    del edge
    for shape in next(iter(topo["objects"].values()))["geometries"]:
        polygons = [shape["arcs"]] if shape["type"] == "Polygon" else shape.get("arcs", [])
        for polygon in polygons:
            crossings: dict[int, list[float]] = {}
            for ring in polygon:
                points = [p for i in ring for p in (arcs[i] if i >= 0 else arcs[~i][::-1])]
                for (r1, c1), (r2, c2) in zip(points, points[1:]):
                    if r1 == r2:
                        continue
                    for row in range(max(0, math.ceil(min(r1, r2) - 0.5)), min(FROWS, math.ceil(max(r1, r2) - 0.5))):
                        crossings.setdefault(row, []).append(c1 + (row + 0.5 - r1) * (c2 - c1) / (r2 - r1))
            for row, xs in crossings.items():
                xs.sort()
                for lo, hi in zip(xs[::2], xs[1::2]):
                    lo, hi = max(0, math.ceil(lo - 0.5)), min(FCOLS, math.ceil(hi - 0.5))
                    if hi > lo:
                        land[row] |= (1 << hi) - (1 << lo)
    return land


def sea_grid() -> tuple[list[bytearray], dict[int, int]]:
    """칸 종류와, 섞인 칸의 육지 조각 비트 (남쪽 줄 서쪽 조각부터)"""
    land = land_rows()
    grid = [bytearray(COLS) for _ in range(ROWS)]
    masks: dict[int, int] = {}
    for r in range(ROWS):
        lines = [format(land[r * SUB + i], f"0{FCOLS}b")[::-1] for i in range(SUB)]
        if not any("1" in line for line in lines):
            continue
        for c in range(COLS):
            text = "".join(line[c * SUB:c * SUB + SUB] for line in lines)
            if "1" in text:
                masks[r * COLS + c] = int(text[::-1], 2)
    del land

    # 큰 바다와 이어지지 않은 물은 막는다
    first = int((33.2 - SOUTH) / DLAT) * COLS + int((127.5 - WEST) / DLON)
    reached = bytearray(ROWS * COLS)
    wet: dict[int, int] = {}  # 섞인 칸에서 바다와 이어진 조각
    reached[first] = 1
    stack: list[tuple[int, int]] = [(first, -1)]  # (칸, 조각). 온전한 바다 칸은 조각이 -1

    def visit(cell: int, sub: int) -> None:
        mask = masks.get(cell)
        if mask is None:
            if not reached[cell]:
                reached[cell] = 1
                stack.append((cell, -1))
        elif not (mask | wet.get(cell, 0)) >> sub & 1:
            wet[cell] = wet.get(cell, 0) | 1 << sub
            stack.append((cell, sub))

    while stack:
        cell, sub = stack.pop()
        r, c = divmod(cell, COLS)
        for i in range(SUB) if sub < 0 else (sub // SUB,):
            if c > 0 and (sub < 0 or sub % SUB == 0):
                visit(cell - 1, i * SUB + SUB - 1)
            if c < COLS - 1 and (sub < 0 or sub % SUB == SUB - 1):
                visit(cell + 1, i * SUB)
        for j in range(SUB) if sub < 0 else (sub % SUB,):
            if r > 0 and (sub < 0 or sub < SUB):
                visit(cell - COLS, (SUB - 1) * SUB + j)
            if r < ROWS - 1 and (sub < 0 or sub >= SUB * (SUB - 1)):
                visit(cell + COLS, j)
        if sub >= 0:
            if sub % SUB:
                visit(cell, sub - 1)
            if sub % SUB < SUB - 1:
                visit(cell, sub + 1)
            if sub >= SUB:
                visit(cell, sub - SUB)
            if sub < SUB * (SUB - 1):
                visit(cell, sub + SUB)
    mixed = {cell: FULL & ~bits for cell, bits in wet.items()}
    for r in range(ROWS):
        for c in range(COLS):
            cell = r * COLS + c
            grid[r][c] = 3 if cell in mixed else 0 if reached[cell] else 2
    solid = [bytes(row) for row in grid]
    for r in range(2, ROWS - 2):
        if not solid[r].strip(b"\x00"):
            continue
        for c in range(2, COLS - 2):
            if solid[r][c]:
                for rr in range(r - 2, r + 3):
                    for cc in range(c - 2, c + 3):
                        if not grid[rr][cc]:
                            grid[rr][cc] = 1
    return grid, mixed


grid, mixed = sea_grid()

# 줄마다 종류(~ 바다, c 해안 가까이, # 육지)와 이어지는 칸 수를 적는다. 섞인 칸은 m과 32진수 다섯 자리
DIGITS = "0123456789abcdefghijklmnopqrstuv"
rows: list[str] = []
for r, row in enumerate(grid):
    text, c = [], 0
    while c < COLS:
        if row[c] == 3:
            mask = mixed[r * COLS + c]
            text.append("m" + "".join(DIGITS[mask >> shift & 31] for shift in (20, 15, 10, 5, 0)))
            c += 1
            continue
        end = c
        while end < COLS and row[end] == row[c]:
            end += 1
        text.append(f"{'~c#'[row[c]]}{end - c}")
        c = end
    rows.append("".join(text))


def waters(r: int, c: int) -> list[tuple[float, float]]:
    """칸 안에서 배가 설 수 있는 자리 (온전한 바다 칸은 가운데 하나)"""
    if grid[r][c] == 3:
        mask = mixed[r * COLS + c]
        return [(r + (s // SUB + 0.5) / SUB, c + (s % SUB + 0.5) / SUB) for s in range(SUB * SUB) if not mask >> s & 1]
    return [(r + 0.5, c + 0.5)] if grid[r][c] < 2 else []


# 이미 쓰던 정박지는 여전히 바다면 그대로 둔다 (거기 떠 있는 배가 항구에서 멀어지지 않게)
berth_file = ROOT / "public/map-assets/harbor-berths.json"
before = json.loads(berth_file.read_text()) if berth_file.exists() else {}
berths: dict[str, list[float]] = {}
for name, _, lat, lon, dong in json.loads((ROOT / "public/map-assets/harbors.json").read_text())["sites"]:
    key = f"{name}-{dong}"
    r, c = (lat - SOUTH) / DLAT, (lon - WEST) / DLON
    near = [
        (math.hypot((rr - r) * DLAT * 110540, (cc - c) * DLON * 111320 * math.cos(math.radians(lat))), rr, cc)
        for i in range(-30, 31) for j in range(-30, 31)
        if 0 <= int(r) + i < ROWS and 0 <= int(c) + j < COLS
        for rr, cc in waters(int(r) + i, int(c) + j)
    ]
    if not near:
        print("바다가 없는 항구:", name, dong)
        continue
    distance, rr, cc = min(near)
    if distance > 700:
        print(f"먼 정박지: {name} {distance:.0f}m")
    if key in before:
        old_r, old_c = (before[key][0] - SOUTH) / DLAT, (before[key][1] - WEST) / DLON
        if any(math.hypot(a - old_r, b - old_c) < 0.15 for a, b in waters(int(old_r), int(old_c))):
            berths[key] = before[key]
            continue
        print(f"옮긴 정박지: {name} {distance:.0f}m")
    berths[key] = [round(SOUTH + rr * DLAT, 5), round(WEST + cc * DLON, 5)]

(ROOT / "public/map-assets/sea.json").write_text(json.dumps(
    {"south": SOUTH, "west": WEST, "dLat": DLAT, "dLon": DLON, "sub": SUB, "rows": rows}, separators=(",", ":")))
berth_file.write_text(json.dumps(berths, ensure_ascii=False, separators=(",", ":")))
print(len(berths), "정박지")
