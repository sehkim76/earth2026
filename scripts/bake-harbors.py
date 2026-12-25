"""전국 항구 위치를 굽는다 → public/map-assets/harbors.json

공공데이터포털에서 받은 파일 네 개를 한 폴더에 아래 이름으로 넣고 실행한다. (이용허락범위 제한 없음)
  port.csv  해양수산부_항만정보            https://www.data.go.kr/data/15088273/fileData.do
  fish.csv  해양수산부_어항정보            https://www.data.go.kr/data/3083027/fileData.do
  zone.csv  해양수산부_공동활용체계_어항구역도  https://www.data.go.kr/data/15147526/fileData.do
  kcg.zip   해양경찰청_낚시어선 출입항 항포구 https://www.data.go.kr/data/15110649/fileData.do
실행: python3 scripts/bake-harbors.py <폴더>
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import struct
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = Path(sys.argv[1])

# 항만정보에는 대표 좌표가 없다. 해경 자료에도 없는 항만의 부두·여객터미널 위치 (OpenStreetMap에서 확인).
LARGE = {
    "부산항": (35.117, 129.0494), "경인항": (37.55801, 126.60599), "인천항": (37.454, 126.5986),
    "여수항": (34.7382, 127.7331), "마산항": (35.1871, 128.5929), "동해묵호항": (37.48903, 129.12461),
    "군산항": (35.97813, 126.62943), "장항항": (36.0077, 126.6858), "목포항": (34.7802, 126.3823), "포항항": (36.05146, 129.37869),
    "울산항": (35.49394, 129.38612), "대산항": (37.01313, 126.42432), "용기포항": (37.95511, 124.73552),
    "연평도항": (37.65554, 125.71253), "거문도항": (34.02769, 127.30883), "상왕등도항": (35.65802, 126.11071),
    "가거항리항": (34.07471, 125.09479), "흑산도항": (34.68457, 125.44157), "울릉항": (37.4613, 130.8781), "격렬비열도항": (36.61722, 125.57443),
    "평택당진항": (36.9449, 126.8526), "서울항": (37.52844, 126.93513), "호산항": (37.17842, 129.3502),
    "태안항": (36.91174, 126.23741), "보령항": (36.40662, 126.48475), "하동항": (34.95097, 127.82032),
    "삼천포항": (34.92228, 128.07782), "마량진항": (36.1316, 126.50667), "진도항": (34.37398, 126.13423), "녹동신항": (34.52221, 127.14562),
    "화흥포항": (34.30446, 126.67869), "홍도항": (34.68255, 125.19373), "강진항": (34.44815, 126.81828),
    "성산포항": (33.4733, 126.9345), "진촌항": (34.84414, 128.22415), "옥계항": (37.61908, 129.05743), "옥포항": (34.87599, 128.70448),
    # 부두를 찾지 못해, 항만정보의 수상구역 경계 가운데에서 가장 가까운 해안을 쓴다
    "국도항": "coast", "중화항": "coast",
}

# 어항정보에서 잘못 적힌 좌표: 앞의 셋은 "35도 13분"을 35.13으로 적었고, 소안항은 사동항 줄이 복사되어 있다
FISHING_FIX = {"대변항": (35.2167, 129.23), "진두항": (37.25, 126.4833), "송도항": (35.0333, 126.2), "소안항": (34.1504, 126.6358)}

# 해경 자료에서 두 항구가 동쪽으로 밀려 있다 (사계항 좌표가 화순항 자리). OpenStreetMap 위치를 쓴다
GUARD_FIX = {"화순항": (33.23541, 126.33468), "사계항": (33.22752, 126.30682)}


def read_csv(name: str) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO((SRC / name).read_bytes().decode("cp949"))))


def km(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot((a[0] - b[0]) * 110.54, (a[1] - b[1]) * 111.32 * math.cos(math.radians(a[0])))


def parse_dms(text: str) -> list[float]:
    found = re.findall(r"(\d+)\s*[°도]\s*(\d+)\s*[′분]\s*([\d.]*)", text)
    return [int(d) + int(m) / 60 + float(s.strip(".") or 0) / 3600 for d, m, s in found]


def read_coast_guard() -> list[tuple[str, tuple[float, float]]]:
    archive = zipfile.ZipFile(SRC / "kcg.zip")
    dbf = next(archive.read(n) for n in archive.namelist() if n.endswith(".dbf"))
    count, header, size = struct.unpack("<IHH", dbf[4:12])
    fields, at = [], 32
    while dbf[at] != 13:
        fields.append((dbf[at:at + 11].split(b"\0")[0].decode("ascii"), dbf[at + 16]))
        at += 32
    out = []
    for i in range(count):
        at, row = header + i * size + 1, {}
        for name, length in fields:
            row[name] = dbf[at:at + length].decode("cp949", "ignore").strip()
            at += length
        # 괄호 설명은 뺀다: 신진항(전용부두), 곡지(홀통)선착장
        name = re.sub(r"\(.*?\)", "", row["DEPART_NM"])
        point = GUARD_FIX.get(name) or (parse_dms(row["LAT"])[0], parse_dms(row["LON"])[0])
        out.append((name, point))
    return out


def coast_points() -> list[tuple[float, float]]:
    """읍면동 하나만 쓰는 경계선 = 해안선 (휴전선도 들어 있지만 남쪽 항구에는 상관없다)"""
    topo = json.loads((ROOT / "public/boundaries/kor_dong_hd.topojson").read_text())
    uses: dict[int, int] = {}

    def count(arcs: object) -> None:
        if isinstance(arcs, list):
            for a in arcs:
                count(a)
        elif isinstance(arcs, int):
            key = ~arcs if arcs < 0 else arcs
            uses[key] = uses.get(key, 0) + 1

    for geometry in next(iter(topo["objects"].values()))["geometries"]:
        count(geometry.get("arcs", []))
    (sx, sy), (tx, ty) = topo["transform"]["scale"], topo["transform"]["translate"]
    out = []
    for arc, n in uses.items():
        if n != 1:
            continue
        x = y = 0
        for dx, dy in topo["arcs"][arc]:
            x, y = x + dx, y + dy
            out.append((y * sy + ty, x * sx + tx))
    return out


def guard_point(name: str) -> tuple[float, float] | None:
    found = [p for n, p in guard if n == name]
    if len(found) > 1:
        raise ValueError(f"해경 자료에 이름이 같은 항구가 여럿입니다: {name}")
    return found[0] if found else None


ports, fishing, zones = read_csv("port.csv"), read_csv("fish.csv"), read_csv("zone.csv")
guard = read_coast_guard()
coast = coast_points()
land_zones = [(float(z["위도"]), float(z["경도"])) for z in zones if z["비고"] == "육역"]
harbors: list[tuple[str, str, tuple[float, float]]] = []


def add(name: str, kind: str, point: tuple[float, float]) -> None:
    """큰 항구부터 넣는다. 이미 있는 항구와 700m 안이면 같은 곳으로 본다."""
    same = next((h for h in harbors if km(h[2], point) < 0.7 or (h[0] == name and km(h[2], point) < 8)), None)
    if same is None:
        harbors.append((name, kind, point))
    elif same[0] != name:
        print(f"  합침: {name}({kind}) → {same[0]}({same[1]}), {km(same[2], point):.1f}km")


for row in ports:
    name, kind = row["항만명"], row["항구분"]
    if kind == "신항만":  # 큰 항만의 확장 구역
        continue
    point = LARGE.get(name) or guard_point(name)
    if point is None:
        raise ValueError(f"좌표가 없습니다: {name}")
    if point == "coast":
        numbers = parse_dms(row["항구역"])
        lats, lons = [v for v in numbers if v < 100], [v for v in numbers if v > 100]
        middle = (sum(lats) / len(lats), sum(lons) / len(lons))
        point = min(coast, key=lambda c: km(c, middle))
    add(name, kind, point)

for row in fishing:
    name = re.sub(r"\(.*?\)", "", row["어항명"])  # 사동항(전남), 오천항(충남)
    point = FISHING_FIX.get(name) or (float(row["위도"]), float(row["경도"]))
    # 어항정보는 소수점 둘째 자리(약 1km)까지라, 가까운 해경 좌표나 어항구역 좌표로 바꾼다
    near = next((p for n, p in guard if n == name and km(p, point) < 3), None)
    if near:
        point = near
    else:
        zone = min(land_zones, key=lambda z: km(z, point))
        if km(zone, point) < 1.5:
            point = zone
    add(name, "국가어항", point)

for name, point in guard:
    add(name, "어항", point)

# 자료가 어긋나면 멈춘다
for name, _, point in harbors:
    far = min(km(point, c) for c in coast)
    if far > 1.5 and name != "서울항":
        raise ValueError(f"해안에서 너무 멉니다: {name} {far:.1f}km")
    if not (33 < point[0] < 38.7 and 124.5 < point[1] < 131.0):
        raise ValueError(f"좌표가 이상합니다: {name} {point}")

output = ROOT / "public/map-assets/harbors.json"
sites = [[name, kind, round(lat, 5), round(lon, 5)] for name, kind, (lat, lon) in sorted(harbors)]
with output.open("w") as file:
    file.write('{"source":"해양수산부·해양경찰청 (공공데이터포털), © OpenStreetMap contributors","license":"ODbL-1.0","licenseUrl":"https://opendatacommons.org/licenses/odbl/1-0/","attributionUrl":"https://www.openstreetmap.org/copyright",')
    file.write('"fields":["name","kind","lat","lon"],"sites":[\n')
    file.write(",\n".join(json.dumps(s, ensure_ascii=False, separators=(",", ":")) for s in sites))
    file.write("\n]}\n")
kinds = {k: sum(s[1] == k for s in sites) for k in ("무역항", "연안항", "국가어항", "어항")}
print(f"{len(sites)}곳 {kinds} → {output}")
