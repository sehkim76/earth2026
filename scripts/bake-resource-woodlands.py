"""Intersect baked road shoulders with South Korea OSM woodland areas.

Run after bake-resource-roadsides.py with a Geofabrik South Korea .osm.pbf.
Requires pyosmium, Shapely 2 and the project's Node dependencies. The output
includes the woodland mask for random sites and one forest location within
14 metres of a mapped road for each eligible Korean administrative district.
"""
import base64
import json
import math
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

import osmium
import shapely
from shapely.affinity import scale

ROOT = Path(__file__).resolve().parents[1]
ROADSIDES = ROOT / "src/lib/resource-roadsides"
BLOCK = 32
CELL_LON, CELL_LAT = 0.0125, 0.01
SHOULDER_METRES = 14


def roadside_sites():
    for row in json.loads((ROADSIDES / "bands.json").read_text()):
        for col, encoded in json.loads((ROADSIDES / f"{row}.json").read_text()).items():
            data = memoryview(base64.b64decode(encoded))
            offset = 0
            while offset < len(data):
                cell = int.from_bytes(data[offset:offset + 2], "little")
                count = data[offset + 2]
                offset += 3
                for _ in range(count):
                    x, y = data[offset:offset + 2]
                    offset += 2
                    lon = (int(col) * BLOCK + cell % BLOCK + (x + 0.5) / 256) * CELL_LON
                    lat = (row * BLOCK + cell // BLOCK + (y + 0.5) / 256) * CELL_LAT
                    yield (lon, lat), (f"{col}:{row}", (cell << 16) | (y << 8) | x)


def district_geometries():
    # Decode the same high-resolution administrative boundaries as the game.
    geojson = subprocess.check_output([
        "node", "-e",
        "const t=JSON.parse(require('node:fs').readFileSync('public/boundaries/kor_dong_hd.topojson'));"
        "process.stdout.write(JSON.stringify(require('topojson-client').feature(t,t.objects.collection)));",
    ], cwd=ROOT)
    for feature in json.loads(geojson)["features"]:
        shape = shapely.geometry.shape(feature["geometry"])
        if not shape.is_valid:
            shape = shapely.make_valid(shape, method="structure", keep_collapsed=False)
        yield feature["properties"]["shapeID"], shape


def district_wood_sites(polygons):
    woods = shapely.STRtree(polygons)
    lines = []
    for path in sorted((ROOT / "public/walkable/roads").glob("*.json")):
        lines.extend(shapely.LineString(line) for line in json.loads(path.read_bytes())["roads"] if len(line) >= 2)
    roads = shapely.STRtree(lines)
    cells = defaultdict(list)
    total = 0
    for dong, district in sorted(district_geometries(), key=lambda item: item[0]):
        total += 1
        point = wooded_shoulder(district, woods, roads)
        if point is None:
            continue
        key = f"{math.floor(point.x / CELL_LON)}:{math.floor(point.y / CELL_LAT)}"
        cells[key].append({"dong": dong, "lon": point.x, "lat": point.y})
    print(f"Districts with a wooded road shoulder: {sum(map(len, cells.values()))}/{total}")
    return cells


def wooded_shoulder(district, woods, roads):
    # Search every mapped road, including roads just across an administrative boundary.
    # The degree radius is a broad filter; the actual shoulder is measured in metres.
    centre = district.representative_point()
    x_scale = 111320 * math.cos(math.radians(centre.y)) / 110540
    radius = SHOULDER_METRES / 110540
    for woodland_id in sorted(woods.query(district, predicate="intersects")):
        patch = district.intersection(woods.geometries[woodland_id])
        if patch.area == 0:
            continue
        candidates = roads.query(patch, predicate="dwithin", distance=radius / x_scale)
        for road_id in sorted(candidates):
            line = scale(roads.geometries[road_id], xfact=x_scale, yfact=1, origin=(0, 0))
            corridor = scale(line.buffer(radius), xfact=1 / x_scale, yfact=1, origin=(0, 0))
            shoulder = patch.intersection(corridor)
            if shoulder.area == 0:
                continue
            # Prefer the verge to the centreline where the forest covers the whole road.
            inner = scale(line.buffer(5 / 110540), xfact=1 / x_scale, yfact=1, origin=(0, 0))
            verge = shoulder.difference(inner)
            point = (verge if verge.area > 0 else shoulder).representative_point()
            if patch.contains(point):
                rounded = shapely.Point(round(point.x, 7), round(point.y, 7))
                return rounded if shoulder.contains(rounded) else point
    return None


def main(pbf):
    coords, sites = zip(*roadside_sites())
    index = shapely.STRtree(shapely.points(coords))
    woodland = set()
    polygons = []
    tags = osmium.filter.TagFilter(("natural", "wood"), ("landuse", "forest"))
    processor = osmium.FileProcessor(pbf).with_locations().with_areas(tags)
    factory = osmium.geom.WKBFactory()
    for area in processor.with_filter(osmium.filter.EntityFilter(osmium.osm.AREA)).with_filter(tags):
        try:
            geometry = factory.create_multipolygon(area)
        except RuntimeError as error:
            if "invalid area" not in str(error):
                raise
            print(f"Skipping OSM area {area.id} without a usable outline", file=sys.stderr)
            continue
        polygon = shapely.from_wkb(geometry)
        if not polygon.is_valid:
            polygon = shapely.make_valid(polygon, method="structure", keep_collapsed=False)
        polygons.append(polygon)
        woodland.update(index.query(polygon, predicate="contains"))
    if not woodland:
        raise ValueError("No wooded roadside sites found")

    blocks = defaultdict(bytearray)
    for i in sorted(woodland):
        block, site = sites[i]
        blocks[block].extend(site.to_bytes(4, "little"))
    output = {
        "source": "© OpenStreetMap contributors",
        "license": "ODbL-1.0",
        "attributionUrl": "https://www.openstreetmap.org/copyright",
        "timestamp": processor.header.get("osmosis_replication_timestamp"),
        "districtSites": district_wood_sites(polygons),
        "blocks": {key: base64.b64encode(data).decode("ascii") for key, data in blocks.items()},
    }
    (ROOT / "public/map-assets/wooded-roadsides.json").write_text(json.dumps(output, indent=1) + "\n")
    print(f"{len(woodland):,} of {len(sites):,} roadside sites inside woodland")


if __name__ == "__main__":
    main(sys.argv[1])
