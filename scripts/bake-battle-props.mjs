// 전장 둘레 모델 줄이기: Tripo GLB → public/models/battle/*.glb
//   node scripts/bake-battle-props.mjs <새로 받은 Tripo GLB 폴더>
// 전장에는 수백 개를 세우므로 면 수를 줄이고, 그림은 512px 한 장만 남긴다.
// 크기(전장 단위)·정면(+Z)·발밑(y=0)도 여기서 맞춰, 화면은 그대로 세우기만 한다.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MeshoptDecoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";

const PROPS = "public/models/props";
const OUT = "public/models/battle";
const fresh = process.argv[2];
if (!fresh) throw new Error("Tripo GLB 폴더를 적어 주세요");

/** tris: 목표 면 수, size: [맞출 축, 길이], yaw: 정면을 +Z로 돌리는 각도 */
const MODELS = {
  "giwa-a": { dir: fresh, tris: 2000, size: ["x", 10], yaw: -Math.PI / 2 },
  "giwa-b": { dir: fresh, tris: 2000, size: ["x", 10], yaw: 0 },
  "choga-a": { dir: PROPS, tris: 1800, size: ["x", 9.5], yaw: -Math.PI / 2 },
  "choga-b": { dir: PROPS, tris: 1800, size: ["x", 8.5], yaw: 0 },
  conifer: { dir: fresh, tris: 700, size: ["y", 7.4], yaw: 0 },
  roundtree: { dir: PROPS, tris: 700, size: ["y", 6.4], yaw: 0 },
  pine: { dir: PROPS, tris: 800, size: ["y", 6.6], yaw: 0 },
  "rock-a": { dir: fresh, tris: 500, size: ["x", 6], yaw: 0 },
  "rock-b": { dir: fresh, tris: 500, size: ["y", 6], yaw: 0 },
  bush: { dir: fresh, tris: 400, size: ["x", 2.6], yaw: 0 },
  "rice-stack": { dir: fresh, tris: 500, size: ["y", 2.4], yaw: 0 },
  sailboat: { dir: fresh, tris: 2000, size: ["y", 13], yaw: 0 },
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

async function bake(name, { dir, tris, size, yaw }) {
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

  const texture = json.textures[json.materials[prim.material ?? 0].pbrMetallicRoughness.baseColorTexture.index];
  const source = texture.source ?? Object.values(texture.extensions)[0].source;
  const image = await sharp(view(json.images[source].bufferView).data).resize(512, 512).jpeg({ quality: 82 }).toBuffer();

  const chunks = [outPos, outNor, outUv, order, image].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  let offset = 0;
  const bufferViews = chunks.map((b, i) => {
    const v = { buffer: 0, byteOffset: offset, byteLength: b.length, ...(i === 1 && { byteStride: 4 }) };
    offset += Math.ceil(b.length / 4) * 4;
    return v;
  });
  const bin = Buffer.concat(chunks.map((b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)])));
  const count = verts.length;
  const outJson = {
    asset: { version: "2.0" },
    extensionsUsed: ["KHR_mesh_quantization"],
    extensionsRequired: ["KHR_mesh_quantization"],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }],
    textures: [{ source: 0 }],
    images: [{ bufferView: 4, mimeType: "image/jpeg" }],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: "VEC3", min: lo.map((p, a) => (p - shift[a]) * unit), max: hi.map((p, a) => (p - shift[a]) * unit) },
      { bufferView: 1, componentType: 5120, normalized: true, count, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count, type: "VEC2" },
      { bufferView: 3, componentType: 5123, count: order.length, type: "SCALAR" },
    ],
    bufferViews,
    buffers: [{ byteLength: bin.length }],
  };
  let text = JSON.stringify(outJson);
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
  const dims = [0, 1, 2].map((a) => ((hi[a] - lo[a]) * unit).toFixed(1)).join("×");
  console.log(`${name}: ${index.length / 3} → ${order.length / 3}면, ${dims}, ${Math.round(glb.length / 1024)}KB`);
}

await Promise.all([MeshoptDecoder.ready, MeshoptSimplifier.ready]);
mkdirSync(OUT, { recursive: true });
for (const [name, spec] of Object.entries(MODELS)) await bake(name, spec);
