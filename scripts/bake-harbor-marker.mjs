// 지도 항구 마커를 굽는다 → public/markers/harbor.webp
// 성 마커와 같은 각도에서, 성 안 창고·등롱 모델에 새로 만든 부두·돛배를 더해 찍는다.
// --pier를 붙이면 부두와 나룻배만 있는 나루터를 찍는다 → public/markers/pier.webp
// 실행: node scripts/bake-harbor-marker.mjs [--pier] (Playwright Chromium 필요, 또는 CHROMIUM_PATH)
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import sharp from "sharp";

const pier = process.argv.includes("--pier");
const jsm = "node_modules/three/examples/jsm";
const files = {
  "/three.js": "node_modules/three/build/three.module.js",
  "/three.core.js": "node_modules/three/build/three.core.js",
  "/loaders/GLTFLoader.js": `${jsm}/loaders/GLTFLoader.js`,
  "/libs/meshopt_decoder.module.js": `${jsm}/libs/meshopt_decoder.module.js`,
  "/utils/BufferGeometryUtils.js": `${jsm}/utils/BufferGeometryUtils.js`,
  "/utils/SkeletonUtils.js": `${jsm}/utils/SkeletonUtils.js`,
};
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: process.platform === "darwin" ? ["--use-angle=metal"] : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route("http://harbor-bake.local/**", async (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/") {
      return route.fulfill({ contentType: "text/html", body: '<script type="importmap">{"imports":{"three":"/three.js"}}</script>' });
    }
    const file = name.startsWith("/models/") ? path.join("public", name) : files[name];
    if (!file) return route.fulfill({ status: 404 });
    await route.fulfill({ contentType: name.endsWith(".js") ? "application/javascript" : "model/gltf-binary", body: await fs.readFile(file) });
  });
  await page.goto("http://harbor-bake.local/");
  const png = await page.evaluate(async (pier) => {
    const T = await import("/three.js");
    const { GLTFLoader } = await import("/loaders/GLTFLoader.js");
    const { MeshoptDecoder } = await import("/libs/meshopt_decoder.module.js");
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const scene = new T.Scene();
    const paint = (color, extra = {}) => new T.MeshStandardMaterial({ color, roughness: 0.85, ...extra });
    const WOOD = paint(0xa8713f), DARK = paint(0x6b4226), PLANKS = [0xc08a52, 0xb37d47, 0xcb975f].map((c) => paint(c));
    const STONE = [0xb9b2a6, 0xa79f93, 0xc7c1b5].map((c) => paint(c));
    const SAIL = paint(0xf3e3bd, { side: T.DoubleSide, emissive: 0x8a7a58 }), RED = paint(0xc2402f, { side: T.DoubleSide }), ROPE = paint(0xe0c48c);
    const mesh = (geometry, material, x, y, z, parent = scene) => {
      const m = new T.Mesh(geometry, material);
      m.position.set(x, y, z);
      m.castShadow = m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    const box = (w, h, d, material, x, y, z, parent) => mesh(new T.BoxGeometry(w, h, d), material, x, y, z, parent);
    const pole = (r, h, material, x, y, z, parent) => mesh(new T.CylinderGeometry(r, r * 1.1, h, 10), material, x, y, z, parent);

    /** 모델을 바닥 가운데에 놓고 가로 길이를 맞춘다. */
    const place = async (url, width, x, y, z, turn = 0) => {
      const model = (await loader.loadAsync(url)).scene;
      const size = new T.Box3().setFromObject(model).getSize(new T.Vector3());
      model.scale.multiplyScalar(width / Math.max(size.x, size.z));
      model.rotation.y = turn;
      const bounds = new T.Box3().setFromObject(model), center = bounds.getCenter(new T.Vector3());
      model.position.add(new T.Vector3(x - center.x, y - bounds.min.y, z - center.z));
      model.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
      scene.add(model);
    };

    // 바다: 둥근 물판과 물결
    const sea = mesh(new T.CylinderGeometry(5.05, 4.85, 0.3, 64), paint(0x3f9fc4, { roughness: 0.35 }), 0, -0.15, 0);
    sea.castShadow = false;
    const FOAM = paint(0xc9eef5);
    for (const [x, z, r] of [[3.4, -1.6, 0.35], [-1.2, 3.7, 0.4], [3.9, 1.2, 0.28], [-3.4, 2.5, 0.3], [0.9, 4.2, 0.28]]) {
      const wave = mesh(new T.TorusGeometry(r, 0.045, 6, 20, Math.PI), FOAM, x, 0.02, z);
      wave.rotation.x = -Math.PI / 2;
    }

    // 나루터는 돌 안벽 대신 모래톱
    if (pier) mesh(new T.CylinderGeometry(2.9, 3.5, 0.8, 40), paint(0xd8c49a), 0, 0.35, -1.6).scale.z = 0.7;
    // 돌로 쌓은 안벽
    for (let row = 0; !pier && row < 3; row += 1) {
      for (let i = 0; i < 9; i += 1) {
        const x = -3.4 + i * 0.78 + (row % 2) * 0.2;
        box(0.74, 0.3, 0.5, STONE[(i * 2 + row) % 3], x, 0.12 + row * 0.31, -0.35);
      }
      for (let i = 0; i < 4; i += 1) {
        for (const x of [-3.55, 3.2]) box(0.5, 0.3, 0.74, STONE[(i + row) % 3], x, 0.12 + row * 0.31, -0.75 - i * 0.76);
      }
    }
    if (!pier) box(6.7, 0.92, 3.1, STONE[2], -0.17, 0.46, -1.95);
    if (!pier) box(6.9, 0.1, 3.4, paint(0xd8c49a), -0.17, 0.97, -1.9);

    // 나무 부두: 앞으로 뻗은 다리와 가로 끝
    const deck = (x, z, w, d, along) => {
      const n = Math.round((along === "z" ? d : w) / 0.27);
      for (let i = 0; i < n; i += 1) {
        const t = (i + 0.5) / n - 0.5;
        if (along === "z") box(w, 0.1, d / n - 0.03, PLANKS[i % 3], x, 0.8, z + t * d);
        else box(w / n - 0.03, 0.1, d, PLANKS[i % 3], x + t * w, 0.8, z);
      }
    };
    deck(0.1, 1.35, 1.15, 3.1, "z");
    deck(0.1, 3.2, 3.0, 0.85, "x");
    for (const [x, z] of [[-0.48, 0.6], [0.68, 0.6], [-0.48, 1.9], [0.68, 1.9], [-1.35, 2.85], [1.55, 2.85], [-1.35, 3.58], [1.55, 3.58], [0.1, 3.58]]) {
      pole(0.1, 1.35, DARK, x, 0.5, z);
      pole(0.125, 0.1, ROPE, x, 1.02, z);
    }

    /** 돛배: 판을 휘어 만든 선체, 돛대, 살이 든 돛. */
    const boat = (x, z, turn, scale, sail) => {
      const g = new T.Group();
      g.position.set(x, 0.05, z);
      g.rotation.y = turn;
      g.scale.setScalar(scale);
      scene.add(g);
      const N = 14, ring = [];
      for (let i = 0; i <= N; i += 1) {
        const t = (i / N) * 2 - 1, half = 0.62 * (1 - Math.abs(t) ** 3 * 0.72), lift = 0.5 * t * t;
        ring.push([[-half, 0.72 + lift], [-half * 0.6, lift * 0.7], [half * 0.6, lift * 0.7], [half, 0.72 + lift]].map(([a, b]) => [t * 1.65, b, a]));
      }
      const position = [], quad = (a, b, c, d) => position.push(...a, ...b, ...c, ...a, ...c, ...d);
      for (let i = 0; i < N; i += 1) for (let k = 0; k < 3; k += 1) quad(ring[i][k], ring[i][k + 1], ring[i + 1][k + 1], ring[i + 1][k]);
      for (const end of [ring[0], ring[N]]) quad(...end);
      const hull = new T.BufferGeometry();
      hull.setAttribute("position", new T.Float32BufferAttribute(position, 3));
      hull.computeVertexNormals();
      mesh(hull, paint(0x9a5f33, { side: T.DoubleSide }), 0, 0, 0, g);
      for (const side of [0, 3]) {
        const rail = new T.CatmullRomCurve3(ring.map((r) => new T.Vector3(...r[side])));
        mesh(new T.TubeGeometry(rail, 28, 0.065, 8), DARK, 0, 0, 0, g);
      }
      box(2.3, 0.06, 0.95, PLANKS[0], 0, 0.5, 0, g);
      if (sail) {
        pole(0.065, 3.1, DARK, 0.1, 2.0, 0, g);
        const cloth = new T.PlaneGeometry(1.75, 2.1, 12, 10), p = cloth.attributes.position;
        for (let i = 0; i < p.count; i += 1) {
          const u = p.getX(i) / 0.875, v = p.getY(i) / 1.05;
          p.setX(i, p.getX(i) * (0.92 + 0.12 * v));
          p.setZ(i, 0.28 * (1 - u * u));
        }
        cloth.computeVertexNormals();
        mesh(cloth, SAIL, 0.1, 2.25, 0.08, g);
        for (let k = 0; k < 5; k += 1) {
          const v = -1 + k * 0.5, w = 0.875 * (0.92 + 0.12 * v);
          const curve = new T.CatmullRomCurve3([-1, -0.5, 0, 0.5, 1].map((u) => new T.Vector3(u * w, v * 1.05, 0.3 * (1 - u * u) + 0.02)));
          mesh(new T.TubeGeometry(curve, 16, 0.035, 6), WOOD, 0.1, 2.25, 0.08, g);
        }
        box(0.6, 0.3, 0.03, RED, 0.42, 3.68, 0, g);
      } else {
        for (const s of [-0.5, 0.4]) box(0.16, 0.08, 1.0, WOOD, s, 0.72, 0, g);
        mesh(new T.SphereGeometry(0.3, 14, 10), paint(0x4f8f86), 0.95, 0.68, 0, g).scale.y = 0.55;
      }
    };
    boat(2.65, 1.45, 1.25, 1.1, !pier);
    if (!pier) boat(-2.1, 1.35, 1.75, 0.8, false);

    // 부두 짐
    const crate = (x, y, z, s, turn) => {
      const c = box(s, s, s, PLANKS[1], x, y + s / 2, z);
      c.rotation.y = turn;
      for (const e of [-1, 1]) for (const f of [-1, 1]) box(s * 0.13, s * 1.04, s * 0.13, DARK, (e * s) / 2, 0, (f * s) / 2, c);
    };
    if (!pier) {
    crate(2.75, 1.02, -0.75, 0.52, 0.2);
    crate(2.2, 1.02, -0.62, 0.42, -0.2);
    crate(2.7, 1.54, -0.75, 0.38, 0.6);
    for (const [x, z] of [[-1.0, 3.2], [-0.62, 3.05], [1.1, 3.3]]) {
      pole(0.18, 0.42, WOOD, x, 1.06, z);
      for (const y of [0.94, 1.18]) pole(0.195, 0.05, DARK, x, y, z);
    }

    await place("/models/city/storehouse-3.glb", 3.7, -1.5, 1.02, -1.95, 0);
    }
    await place("/models/props/pavilion.glb", pier ? 3.2 : 2.5, pier ? -0.6 : 1.75, pier ? 0.75 : 1.02, -2.2, 0);
    await place("/models/props/lantern.glb", 0.6, pier ? 1.4 : 0.55, pier ? 0.75 : 1.02, -0.65, 0);

    scene.add(new T.HemisphereLight(0xf2f6ff, 0xb39c86, 1.6));
    const sun = new T.DirectionalLight(0xfff0d8, 3.0);
    sun.position.set(-5, 9, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7 });
    sun.shadow.normalBias = 0.03;
    scene.add(sun);
    const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(1024, 1024);
    renderer.setClearColor(0, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    const camera = new T.OrthographicCamera(-5.1, 5.1, 5.1, -5.1, 0.1, 60);
    camera.position.set(9, 13, 16);
    camera.lookAt(0, 0.75, 0);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL("image/png").split(",")[1];
  }, pier);
  // 네 배로 찍어 줄이면 가장자리가 매끈하다. 지도에서 160px로 보이므로 두 배로 남긴다
  await sharp(Buffer.from(png, "base64")).resize(320, 320).webp({ quality: 90 }).toFile(`public/markers/${pier ? "pier" : "harbor"}.webp`);
  const raw = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
  if (raw) await fs.writeFile(raw, Buffer.from(png, "base64"));
} finally {
  await browser.close();
}
