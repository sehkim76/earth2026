// 전국 도로망(public/walkable/graph)에서 장거리 길찾기용 길목과, 여객선이 닿는 섬의 땅 번호를 굽는다.
//   node --max-old-space-size=8000 scripts/bake-route-hubs.mjs
// → public/walkable/hubs.json        길목 [lat, lon, [이웃 번호, 도로 거리(m), …]]
// → public/map-assets/ferry-lands.json 항구마다 가장 가까운 길과 땅 번호, 섬의 칸 목록 (땅 0 = 본토)
// 도로망이나 여객선 시간표를 다시 구우면 이것도 다시 돌린다.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const HUB_DEG = 0.06;
const HUB_LINK_M = 20_000;
const HUB_LINKS = 8;
const MIN_LAND_NODES = 10;
const SMALL_LAND_NODES = 100;
const LAND_CELL_DEG = 0.002;
/** 항구에서 길까지 허용 거리. 자기 섬의 길이 더 먼 항구만 따로 적는다. */
const PORT_ROAD_M = 600;
const FAR_PORTS = { 소청: 800, 신도: 800, 장자: 800, 대부: 1100, 소난지: 950, 대연평: 1100 };
const KY = 110_540;
const KX = 111_320 * Math.cos((36 * Math.PI) / 180);

const shared = (Type, length) => new Type(new SharedArrayBuffer(length * Type.BYTES_PER_ELEMENT));

if (!isMainThread) {
  const { start, to, weight, hubOf, hubs, from, step } = workerData;
  const n = start.length - 1;
  const dist = new Float64Array(n).fill(Infinity);
  const out = [];
  const heapV = [], heapD = [];
  const push = (v, d) => {
    let i = heapV.length;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapD[p] <= d) break;
      heapV[i] = heapV[p]; heapD[i] = heapD[p]; i = p;
    }
    heapV[i] = v; heapD[i] = d;
  };
  const pop = () => {
    const v = heapV[0], lastV = heapV.pop(), lastD = heapD.pop(), size = heapV.length;
    if (size) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= size) break;
        if (c + 1 < size && heapD[c + 1] < heapD[c]) c += 1;
        if (heapD[c] >= lastD) break;
        heapV[i] = heapV[c]; heapD[i] = heapD[c]; i = c;
      }
      heapV[i] = lastV; heapD[i] = lastD;
    }
    return v;
  };
  for (let h = from; h < hubs.length; h += step) {
    const touched = [hubs[h]], links = [];
    dist[hubs[h]] = 0;
    heapV.length = heapD.length = 0;
    push(hubs[h], 0);
    while (heapV.length && links.length < HUB_LINKS * 2) {
      const d = heapD[0], v = pop();
      if (d > dist[v]) continue;
      if (d > HUB_LINK_M) break;
      if (hubOf[v] >= 0 && hubOf[v] !== h) links.push(hubOf[v], Math.round(d));
      for (let e = start[v]; e < start[v + 1]; e += 1) {
        const next = d + weight[e];
        if (next < dist[to[e]]) {
          if (dist[to[e]] === Infinity) touched.push(to[e]);
          dist[to[e]] = next;
          push(to[e], next);
        }
      }
    }
    for (const v of touched) dist[v] = Infinity;
    out.push([h, links]);
  }
  parentPort.postMessage(out);
} else {
  const root = new URL("../public/", import.meta.url);
  const files = readdirSync(new URL("walkable/graph/", root)).filter((f) => f.endsWith(".json")).sort();
  let xs = [], ys = [], edgeA = [], edgeB = [];
  let count = 0;
  const xParts = [], yParts = [], aParts = [], bParts = [];
  for (const file of files) {
    const { n, p } = JSON.parse(readFileSync(new URL(`walkable/graph/${encodeURIComponent(file)}`, root), "utf8"));
    xs = new Float64Array(n.length / 2); ys = new Float64Array(n.length / 2);
    for (let i = 0, x = 0, y = 0; i < xs.length; i += 1) {
      x += n[i * 2]; y += n[i * 2 + 1];
      xs[i] = x / 1e6; ys[i] = y / 1e6;
    }
    edgeA = []; edgeB = [];
    for (const chain of p) for (let i = 1; i < chain.length; i += 1) { edgeA.push(count + chain[i - 1]); edgeB.push(count + chain[i]); }
    xParts.push(xs); yParts.push(ys); aParts.push(edgeA); bParts.push(edgeB);
    count += xs.length;
  }
  const lon = new Float64Array(count), lat = new Float64Array(count);
  let offset = 0;
  xParts.forEach((part, i) => { lon.set(part, offset); lat.set(yParts[i], offset); offset += part.length; });
  const metres = (a, b) => Math.hypot((lon[a] - lon[b]) * KX, (lat[a] - lat[b]) * KY);
  // 길찾기가 잇는 틈(15m)만 잇는다: 여기서 이어진 길목은 실제 길찾기로도 이어진다
  const GAP_M = 15;
  const gapA = [], gapB = [];
  const order = new Uint32Array(count), cell = new Float64Array(count);
  for (let i = 0; i < count; i += 1) { order[i] = i; cell[i] = Math.floor((lat[i] * KY) / GAP_M) * 1e6 + Math.floor((lon[i] * KX) / GAP_M) % 1e6; }
  order.sort((a, b) => cell[a] - cell[b]);
  const first = new Map();
  for (let i = 0; i < count; i += 1) if (i === 0 || cell[order[i]] !== cell[order[i - 1]]) first.set(cell[order[i]], i);
  for (let i = 0; i < count; i += 1) {
    for (const key of [cell[i], cell[i] + 1, cell[i] + 1e6 - 1, cell[i] + 1e6, cell[i] + 1e6 + 1]) {
      const at = first.get(key);
      if (at === undefined) continue;
      for (let k = at; k < count && cell[order[k]] === key; k += 1) {
        const j = order[k];
        if ((key === cell[i] && j <= i) || metres(i, j) > GAP_M) continue;
        gapA.push(i); gapB.push(j);
      }
    }
  }
  aParts.push(gapA); bParts.push(gapB);
  const degree = new Uint32Array(count + 1);
  for (const part of [...aParts, ...bParts]) for (const v of part) degree[v + 1] += 1;
  const start = shared(Uint32Array, count + 1);
  for (let i = 0; i < count; i += 1) start[i + 1] = start[i] + degree[i + 1];
  const to = shared(Uint32Array, start[count]), weight = shared(Float32Array, start[count]);
  const fill = start.slice();
  aParts.forEach((part, i) => part.forEach((a, k) => {
    const b = bParts[i][k], m = metres(a, b);
    to[fill[a]] = b; weight[fill[a]++] = m;
    to[fill[b]] = a; weight[fill[b]++] = m;
  }));
  // 이어진 땅
  const land = new Int32Array(count).fill(-1), sizes = [];
  for (let i = 0; i < count; i += 1) {
    if (land[i] >= 0) continue;
    const queue = [i];
    land[i] = sizes.length;
    for (let q = 0; q < queue.length; q += 1) for (let e = start[queue[q]]; e < start[queue[q] + 1]; e += 1) {
      if (land[to[e]] < 0) { land[to[e]] = sizes.length; queue.push(to[e]); }
    }
    sizes.push(queue.length);
  }
  const mainland = sizes.reduce((best, size, i) => (size > sizes[best] ? i : best), 0);
  console.log(`점 ${count}개, 이어진 땅 ${sizes.length}곳, 본토 ${sizes[mainland]}점, 다음 ${sizes.toSorted((a, b) => b - a).slice(1, 8)}`);

  // 길목: 칸마다, 땅마다 칸 가운데에 가장 가까운 갈림길
  const best = new Map();
  for (let i = 0; i < count; i += 1) {
    if (sizes[land[i]] < 300 || start[i + 1] - start[i] < 3) continue;
    const cy = Math.floor(lat[i] / HUB_DEG), cx = Math.floor(lon[i] / HUB_DEG);
    const d = Math.hypot((lon[i] - (cx + 0.5) * HUB_DEG) * KX, (lat[i] - (cy + 0.5) * HUB_DEG) * KY);
    const key = `${cy},${cx},${land[i]}`, seen = best.get(key);
    if (!seen || d < seen.d) best.set(key, { d, i });
  }
  const hubs = shared(Uint32Array, best.size), hubOf = shared(Int32Array, count).fill(-1);
  [...best.values()].forEach(({ i }, h) => { hubs[h] = i; hubOf[i] = h; });
  const WORKERS = 6;
  const results = await Promise.all(Array.from({ length: WORKERS }, (_, from) => new Promise((resolve, reject) => {
    new Worker(new URL(import.meta.url), { workerData: { start, to, weight, hubOf, hubs, from, step: WORKERS } }).on("message", resolve).on("error", reject);
  })));
  const links = new Map(results.flat());
  const round = (v) => Math.round(v * 1e6) / 1e6;
  writeFileSync(new URL("walkable/hubs.json", root), `${JSON.stringify(Array.from(hubs, (i, h) => [round(lat[i]), round(lon[i]), links.get(h)]))}\n`);
  console.log(`길목 ${hubs.length}개`);

  const { ports } = JSON.parse(readFileSync(new URL("map-assets/ferry-schedule.json", root), "utf8"));
  const landIds = new Map([[mainland, 0]]);
  const roads = ports.map(([name, pLat, pLon]) => {
    const limit = FAR_PORTS[name] ?? PORT_ROAD_M;
    let road = -1, best = Infinity;
    for (let i = 0; i < count; i += 1) {
      if (Math.abs(lat[i] - pLat) > 0.011 || sizes[land[i]] < MIN_LAND_NODES) continue;
      const m = Math.hypot((lon[i] - pLon) * KX, (lat[i] - pLat) * KY);
      // 부두의 끊어진 도로 조각보다 조금 멀어도 큰 도로망을 고른다
      const score = m + (sizes[land[i]] < SMALL_LAND_NODES ? 250 : 0);
      if (m < limit && score < best) { best = score; road = i; }
    }
    if (road < 0) return null;
    if (!landIds.has(land[road])) landIds.set(land[road], landIds.size);
    // 큰길에서 부두까지: 길 밖은 5배 멀게 쳐서, 끊어진 도로 조각이 있으면 그 길을 따라간다
    const OFF_ROAD = 5;
    const dist = new Map(), prev = new Map(), done = new Set();
    for (let i = 0; i < count; i += 1) {
      if (Math.abs(lat[i] - pLat) > 0.011) continue;
      const m = Math.hypot((lon[i] - pLon) * KX, (lat[i] - pLat) * KY);
      if (m < limit) dist.set(i, m * OFF_ROAD);
    }
    const locals = [...dist.keys()];
    for (;;) {
      let at = -1;
      for (const i of locals) if (!done.has(i) && (at < 0 || dist.get(i) < dist.get(at))) at = i;
      if (land[at] === land[road]) { road = at; break; }
      done.add(at);
      const relax = (i, d) => { if (d < dist.get(i)) { dist.set(i, d); prev.set(i, at); } };
      for (let e = start[at]; e < start[at + 1]; e += 1) relax(to[e], dist.get(at) + weight[e]);
      for (const i of locals) if (land[i] !== land[at]) relax(i, dist.get(at) + metres(at, i) * OFF_ROAD);
    }
    const via = [];
    for (let i = prev.get(road); i !== undefined; i = prev.get(i)) via.push([round(lat[i]), round(lon[i])]);
    return [round(lat[road]), round(lon[road]), landIds.get(land[road]), ...(via.length ? [via] : [])];
  });
  const landCount = landIds.size;
  // 섬 안에 끊겨 있는 도로 조각은 1km 안에서 가장 가까운 섬에 넣는다 (본토가 더 가까우면 본토)
  const near = new Map(), nearKey = (y, x) => Math.floor(y / 0.01) * 100_000 + Math.floor(x / 0.01);
  for (let i = 0; i < count; i += 1) if (landIds.has(land[i])) {
    const key = nearKey(lat[i], lon[i]), list = near.get(key);
    if (list) list.push(i); else near.set(key, [i]);
  }
  const closest = new Map();
  for (let i = 0; i < count; i += 1) {
    if (landIds.has(land[i])) continue;
    const seen = closest.get(land[i]) ?? { m: 1000, id: 0 };
    closest.set(land[i], seen);
    for (const dy of [-0.01, 0, 0.01]) for (const dx of [-0.01, 0, 0.01]) for (const j of near.get(nearKey(lat[i] + dy, lon[i] + dx)) ?? []) {
      const m = metres(i, j);
      if (m < seen.m) { seen.m = m; seen.id = landIds.get(land[j]); }
    }
  }
  for (const [piece, { id }] of closest) if (id) landIds.set(piece, id);
  const cells = Array.from({ length: landCount }, () => new Set());
  // 도로 옆 20m까지 채운다. 목적지는 도로 양옆 15m 안으로 맞춰진다
  const PAD = 0.0002;
  const cellAt = (y, x) => Math.floor(y / LAND_CELL_DEG) * 100_000 + Math.floor(x / LAND_CELL_DEG);
  for (let i = 0; i < count; i += 1) {
    const id = landIds.get(land[i]);
    if (!id) continue;
    for (let e = start[i]; e < start[i + 1]; e += 1) {
      if (to[e] < i) continue;
      const steps = Math.max(1, Math.ceil(weight[e] / 50));
      for (let k = 0; k <= steps; k += 1) {
        const y = lat[i] + ((lat[to[e]] - lat[i]) * k) / steps, x = lon[i] + ((lon[to[e]] - lon[i]) * k) / steps;
        for (const dy of [-PAD, PAD]) for (const dx of [-PAD, PAD]) cells[id].add(cellAt(y + dy, x + dx));
      }
    }
  }
  // 본토 도로가 지나는 칸은 본토로 본다
  for (let i = 0; i < count; i += 1) if (land[i] === mainland) { const c = cellAt(lat[i], lon[i]); for (const set of cells) set.delete(c); }
  // 칸 번호는 앞 칸과의 차이로 적어 파일을 줄인다
  const deltas = cells.map((set) => [...set].sort((a, b) => a - b).map((v, i, all) => (i ? v - all[i - 1] : v)));
  writeFileSync(new URL("map-assets/ferry-lands.json", root), `${JSON.stringify({ license: "ODbL-1.0", source: "© OpenStreetMap contributors", cellDeg: LAND_CELL_DEG, roads, lands: deltas })}\n`);
  const small = ports.filter((_, i) => roads[i] && [...landIds].every(([l, id]) => id !== roads[i][2] || sizes[l] < SMALL_LAND_NODES));
  console.log(`작은 도로 조각에 붙은 항구: ${small.map((p) => p[0]).join(" ")}`);
  console.log(`땅 ${landCount}곳, 길 없는 항구: ${ports.filter((_, i) => !roads[i]).map((p) => p[0]).join(" ")}`);
}
