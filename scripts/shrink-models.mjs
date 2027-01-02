// 3D 모델(glb) 속 JPEG·PNG 그림을 WebP로 바꿔 용량을 줄인다. 모양(mesh)과 그림 크기는 그대로다.
// 사용: node scripts/shrink-models.mjs public/models/city/새모델.glb ...   (이미 WebP인 파일은 건너뛴다)
import { readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const QUALITY = 85;
const pad = (n) => (4 - (n % 4)) % 4;

for (const file of process.argv.slice(2)) {
  const glb = readFileSync(file);
  const jsonLength = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.subarray(20, 20 + jsonLength));
  const bin = glb.subarray(28 + jsonLength);
  const images = new Map((gltf.images ?? []).map((image, i) => [image.bufferView, i]));
  const webp = new Set();
  const parts = [];
  let size = 0;
  for (const [index, view] of (gltf.bufferViews ?? []).entries()) {
    // 압축된 모양은 확장 쪽에 실제 자리가 적혀 있고, view 자체는 빈 대체 버퍼를 가리킨다
    const real = view.extensions?.EXT_meshopt_compression ?? view;
    if (real.buffer !== 0) throw new Error(`${file}: bufferView ${index}의 버퍼를 찾을 수 없습니다`);
    const start = real.byteOffset ?? 0;
    let bytes = bin.subarray(start, start + real.byteLength);
    const image = images.get(index);
    if (image !== undefined && gltf.images[image].mimeType !== "image/webp") {
      const small = await sharp(bytes).webp({ quality: QUALITY }).toBuffer();
      if (small.length < bytes.length) {
        bytes = small;
        gltf.images[image].mimeType = "image/webp";
        webp.add(image);
      }
    }
    real.byteOffset = size;
    real.byteLength = bytes.length;
    parts.push(bytes, Buffer.alloc(pad(bytes.length)));
    size += bytes.length + pad(bytes.length);
  }
  if (!webp.size) continue;
  for (const texture of gltf.textures ?? []) {
    if (!webp.has(texture.source)) continue;
    texture.extensions = { ...texture.extensions, EXT_texture_webp: { source: texture.source } };
    delete texture.source;
  }
  for (const key of ["extensionsUsed", "extensionsRequired"]) gltf[key] = [...new Set([...(gltf[key] ?? []), "EXT_texture_webp"])];
  gltf.buffers[0].byteLength = size;
  const text = Buffer.from(JSON.stringify(gltf));
  const json = Buffer.concat([text, Buffer.alloc(pad(text.length), " ")]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + json.length + size, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(size, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  writeFileSync(file, Buffer.concat([head, json, binHead, ...parts]));
}
