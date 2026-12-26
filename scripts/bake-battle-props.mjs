// 전장 둘레 모델 줄이기: Tripo GLB → public/models/battle/*.glb
//   node scripts/bake-battle-props.mjs <새로 받은 Tripo GLB 폴더> [모델 이름…]
// 전장에는 수백 개를 세우므로 면 수를 줄이고, 그림은 한 장(기본 512px)만 남긴다.
// 크기(전장 단위)·정면(+Z)·발밑(y=0)도 여기서 맞춰, 화면은 그대로 세우기만 한다.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MeshoptDecoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";

const PROPS = "public/models/props";
const OUT = "public/models/battle";
const fresh = process.argv[2];
if (!fresh) throw new Error("Tripo GLB 폴더를 적어 주세요");

/** tris: 목표 면 수, size: [맞출 축, 길이], yaw: 정면을 +Z로 돌리는 각도, far: 먼 곳에 세울 -far.glb의 면 수, px: 그림 크기,
    beam: 배의 뱃전 절반 폭. 갑판이 놓이는 |x| ≤ 22에서 뱃전이 모두 이 폭이 되게 편다 */
const MODELS = {
  "giwa-a": { dir: fresh, tris: 2000, size: ["x", 10], yaw: -Math.PI / 2, far: 500 },
  "giwa-b": { dir: fresh, tris: 2000, size: ["x", 10], yaw: 0, far: 500 },
  "choga-a": { dir: PROPS, tris: 1800, size: ["x", 9.5], yaw: -Math.PI / 2, far: 500 },
  "choga-b": { dir: PROPS, tris: 1800, size: ["x", 8.5], yaw: 0, far: 500 },
  conifer: { dir: fresh, tris: 700, size: ["y", 7.4], yaw: 0 },
  roundtree: { dir: PROPS, tris: 700, size: ["y", 6.4], yaw: 0 },
  pine: { dir: PROPS, tris: 800, size: ["y", 6.6], yaw: 0 },
  "rock-a": { dir: fresh, tris: 500, size: ["x", 6], yaw: 0 },
  "rock-b": { dir: fresh, tris: 500, size: ["y", 6], yaw: 0 },
  bush: { dir: fresh, tris: 400, size: ["x", 2.6], yaw: 0 },
  "rice-stack": { dir: fresh, tris: 500, size: ["y", 2.4], yaw: 0 },
  sailboat: { dir: fresh, tris: 2000, size: ["y", 13], yaw: 0 },
  // 해상전의 군선: 가까이서 크게 보여 자세히 남긴다 (뱃머리 +X, 돛은 X를 바라본다)
  "warship-hull": { dir: fresh, tris: 12000, size: ["x", 54], yaw: 0, px: 1024, beam: 7.3 },
  "warship-mast": { dir: fresh, tris: 4000, size: ["y", 17], yaw: Math.PI / 2, px: 1024 },
};

const COMPONENT = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readGlb(file) {
  const b = readFileSync(file);
  const n = b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, 20 + n).toString());
  const bin = b.subarray(28 + n);
  const view = (i) => {
    const v = json.bufferViews[i], m = v.extensions?.EXT_meshopt_compression;
    if (!m) return { data: bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength), stride: v.byteStride };
    const data = new Uint8Array(m.count * m.byteStride);
    MeshoptDecoder.decodeGltfBuffer(data, m.count, m.byteStride, bin.subarray(m.byteOffset ?? 0, (m.byteOffset ?? 0) + m.byteLength), m.mode, m.filter);
    return { data, stride: m.byteStride };
  };
  const accessor = (i) => {
    const a = json.accessors[i], Type = COMPONENT[a.componentType], w = WIDTH[a.type];
    const { data, stride } = view(a.bufferView);
    const step = stride ?? w * Type.BYTES_PER_ELEMENT;
    const out = new Float64Array(a.count * w);
    const full = a.normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] : 1;
    for (let k = 0; k < a.count; k += 1) {
      const at = (a.byteOffset ?? 0) + k * step;
      const row = new Type(data.slice(at, at + w * Type.BYTES_PER_ELEMENT).buffer);
      for (let c = 0; c < w; c += 1) out[k * w + c] = row[c] / full;
    }
    return out;
  };
  return { json, view, accessor };
}

/** attributes: [이름, 값, componentType, type, 점 하나의 바이트 수]. 파일 크기(KB)를 돌려준다. */
function writeGlb(name, attributes, order, image) {
  const chunks = [...attributes.map(([, values]) => values), order, ...(image ? [image] : [])].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  let offset = 0;
  const bufferViews = chunks.map((b, i) => {
    const v = { buffer: 0, byteOffset: offset, byteLength: b.length, ...(attributes[i] && { byteStride: attributes[i][4] }) };
    offset += Math.ceil(b.length / 4) * 4;
    return v;
  });
  const bin = Buffer.concat(chunks.map((b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)])));
  const points = attributes[0][1], count = points.length / 3;
  const bound = (pick) => [0, 1, 2].map((a) => points.reduce((m, v, i) => (i % 3 === a ? pick(m, v) : m), pick === Math.min ? Infinity : -Infinity));
  const json = {
    asset: { version: "2.0" },
    extensionsUsed: ["KHR_mesh_quantization"],
    extensionsRequired: ["KHR_mesh_quantization"],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: Object.fromEntries(attributes.map(([key], i) => [key, i])), indices: attributes.length, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { metallicFactor: 0, ...(image && { baseColorTexture: { index: 0 } }) } }],
    ...(image && { textures: [{ source: 0 }], images: [{ bufferView: attributes.length + 1, mimeType: "image/jpeg" }] }),
    accessors: [
      ...attributes.map(([key, , componentType, type], i) => ({
        bufferView: i, componentType, count, type, ...(componentType !== 5126 && { normalized: true }),
        ...(key === "POSITION" && { min: bound(Math.min), max: bound(Math.max) }),
      })),
      { bufferView: attributes.length, componentType: 5123, count: order.length, type: "SCALAR" },
    ],
    bufferViews,
    buffers: [{ byteLength: bin.length }],
  };
  let text = JSON.stringify(json);
  text += " ".repeat((4 - (Buffer.byteLength(text) % 4)) % 4);
  const head = Buffer.alloc(20), tail = Buffer.alloc(8);
  head.write("glTF");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + text.length + bin.length, 8);
  head.writeUInt32LE(text.length, 12);
  head.write("JSON", 16);
  tail.writeUInt32LE(bin.length, 0);
  tail.write("BIN\0", 4);
  const glb = Buffer.concat([head, Buffer.from(text), tail, bin]);
  writeFileSync(path.join(OUT, `${name}.glb`), glb);
  return Math.round(glb.length / 1024);
}

/** 먼 곳용: 가까운 점을 합쳐 가며 목표 면 수까지 줄이고, 그림 대신 원본에서 가장 가까운 면의 색을 면마다 칠한다. */
async function bakeFar(name, tris, { pos, uv, index, place, texture }) {
  const span = MeshoptSimplifier.getScale(pos, 3);
  let kept = index;
  for (let cell = span / 80; kept.length > tris * 3 * 1.2; cell *= 1.25) {
    const ids = new Map();
    const weld = index.map((v) => {
      const key = [0, 1, 2].map((a) => Math.round(pos[v * 3 + a] / cell)).join();
      if (!ids.has(key)) ids.set(key, v);
      return ids.get(key);
    });
    const solid = [];
    for (let i = 0; i < weld.length; i += 3) {
      const [a, b, c] = weld.subarray(i, i + 3);
      if (a !== b && b !== c && c !== a) solid.push(a, b, c);
    }
    [kept] = MeshoptSimplifier.simplify(Uint32Array.from(solid), pos, 3, Math.min(tris * 3, solid.length), 0.2);
  }
  if (!kept.length) throw new Error(`${name}-far: 남은 면이 없습니다`);

  const { data, info } = await sharp(texture).resize(256, 256).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const mid = (ix, i, arr, w) => Array.from({ length: w }, (_, a) => (arr[ix[i] * w + a] + arr[ix[i + 1] * w + a] + arr[ix[i + 2] * w + a]) / 3);
  const faces = [];
  for (let i = 0; i < index.length; i += 3) {
    const [u, v] = mid(index, i, uv, 2);
    const px = (Math.min(255, Math.max(0, Math.floor(v * 256))) * 256 + Math.min(255, Math.max(0, Math.floor(u * 256)))) * info.channels;
    faces.push({ at: mid(index, i, pos, 3), rgb: [0, 1, 2].map((c) => linear(data[px + c] / 255)) });
  }

  const outPos = new Float32Array(kept.length * 3), outNor = new Int8Array(kept.length * 4), outColor = new Uint16Array(kept.length * 4).fill(65535);
  for (let i = 0; i < kept.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => place(pos.subarray(kept[i + k] * 3, kept[i + k] * 3 + 3)));
    const e = b.map((v, k) => v - a[k]), f = c.map((v, k) => v - a[k]);
    const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], len = Math.hypot(...n) || 1;
    const at = mid(kept, i, pos, 3);
    const near = faces.map((face) => [Math.hypot(...face.at.map((v, k) => v - at[k])), face.rgb]).sort((p, q) => p[0] - q[0]).slice(0, 8);
    const rgb = [0, 1, 2].map((k) => Math.round((near.reduce((sum, [, color]) => sum + color[k], 0) / near.length) * 65535));
    [a, b, c].forEach((p, k) => {
      outPos.set(p, (i + k) * 3);
      outNor.set(n.map((v) => Math.round((v / len) * 127)), (i + k) * 4);
      outColor.set(rgb, (i + k) * 4);
    });
  }
  const kb = writeGlb(`${name}-far`, [
    ["POSITION", outPos, 5126, "VEC3", 12],
    ["NORMAL", outNor, 5120, "VEC3", 4],
    ["COLOR_0", outColor, 5123, "VEC4", 8],
  ], Uint16Array.from(kept, (_, i) => i));
  console.log(`${name}-far: ${kept.length / 3}면, ${kb}KB`);
}

async function bake(name, { dir, tris, size, yaw, far, px = 512, beam }) {
  const { json, view, accessor } = readGlb(path.join(dir, `${name}.glb`));
  // Tripo 내보내기는 늘 메시 하나·재질 하나다
  const node = json.nodes.find((n) => n.mesh !== undefined);
  const prims = json.meshes.flatMap((m) => m.primitives);
  if (prims.length !== 1 || node.rotation || node.matrix) throw new Error(`${name}: 예상과 다른 GLB 구조`);
  const prim = prims[0];
  const pos = Float32Array.from(accessor(prim.attributes.POSITION));
  const nor = accessor(prim.attributes.NORMAL), uv = accessor(prim.attributes.TEXCOORD_0);
  const index = Uint32Array.from(accessor(prim.indices));
  const [kept] = MeshoptSimplifier.simplify(index, pos, 3, Math.min(tris * 3, index.length), 1);

  // 정면·크기·발밑 맞추기 (노드 배율은 어차피 크기로 다시 맞춘다)
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const turn = (a, k) => [a[k * 3] * c + a[k * 3 + 2] * s, a[k * 3 + 1], a[k * 3 + 2] * c - a[k * 3] * s];
  const slots = new Map();
  const order = Uint16Array.from(kept, (v) => {
    if (!slots.has(v)) slots.set(v, slots.size);
    return slots.get(v);
  });
  const verts = [...slots.keys()], points = verts.map((v) => turn(pos, v));
  const lo = [0, 1, 2].map((a) => Math.min(...points.map((p) => p[a]))), hi = [0, 1, 2].map((a) => Math.max(...points.map((p) => p[a])));
  const axis = "xyz".indexOf(size[0]), unit = size[1] / (hi[axis] - lo[axis]);
  const shift = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
  const outPos = new Float32Array(verts.length * 3), outNor = new Int8Array(verts.length * 4), outUv = new Float32Array(verts.length * 2);
  verts.forEach((v, i) => {
    outPos.set(points[i].map((p, a) => (p - shift[a]) * unit), i * 3);
    outNor.set(turn(nor, v).map((p) => Math.round(p * 127)), i * 4);
    outUv.set([uv[v * 2], uv[v * 2 + 1]], i * 2);
  });

  if (beam) {
    const rail = Array.from({ length: 23 }, (_, k) => {
      const x = k * 2 - 22;
      let half = 0;
      for (let i = 0; i < outPos.length; i += 3) if (Math.abs(outPos[i] - x) <= 1.5 && outPos[i + 1] > 8) half = Math.max(half, Math.abs(outPos[i + 2]));
      return half;
    });
    for (let i = 0; i < outPos.length; i += 3) {
      const at = Math.min(21.999, Math.max(0, (outPos[i] + 22) / 2)), k = Math.floor(at);
      outPos[i + 2] *= beam / (rail[k] + (rail[k + 1] - rail[k]) * (at - k));
    }
  }

  const texture = json.textures[json.materials[prim.material ?? 0].pbrMetallicRoughness.baseColorTexture.index];
  const source = texture.source ?? Object.values(texture.extensions)[0].source;
  const image = await sharp(view(json.images[source].bufferView).data).resize(px, px).jpeg({ quality: 82 }).toBuffer();

  const kb = writeGlb(name, [
    ["POSITION", outPos, 5126, "VEC3", 12],
    ["NORMAL", outNor, 5120, "VEC3", 4],
    ["TEXCOORD_0", outUv, 5126, "VEC2", 8],
  ], order, image);
  const dims = [0, 1, 2].map((a) => ((hi[a] - lo[a]) * unit).toFixed(1)).join("×");
  console.log(`${name}: ${index.length / 3} → ${order.length / 3}면, ${dims}, ${kb}KB`);
  if (far) await bakeFar(name, far, { pos, uv, index, place: (p) => turn(p, 0).map((v, a) => (v - shift[a]) * unit), texture: view(json.images[source].bufferView).data });
}

await Promise.all([MeshoptDecoder.ready, MeshoptSimplifier.ready]);
mkdirSync(OUT, { recursive: true });
for (const [name, spec] of Object.entries(MODELS)) if (process.argv.length < 4 || process.argv.includes(name, 3)) await bake(name, spec);
