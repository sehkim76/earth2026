// 지도를 다니는 큰 여객선을 굽는다 → public/markers/ferry.webp
// 16방향을 가로로 이어 찍는다. n번째 칸은 뱃머리가 북쪽에서 시계 방향으로 n × 22.5도를 본다.
// 실행: node scripts/bake-ferry-marker.mjs (Playwright Chromium 필요, 또는 CHROMIUM_PATH)
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import sharp from "sharp";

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
  await page.route("http://ferry-bake.local/**", async (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/") {
      return route.fulfill({ contentType: "text/html", body: '<script type="importmap">{"imports":{"three":"/three.js"}}</script>' });
    }
    const file = name.startsWith("/models/") ? path.join("public", name) : files[name];
    if (!file) return route.fulfill({ status: 404 });
    await route.fulfill({ contentType: name.endsWith(".js") ? "application/javascript" : "model/gltf-binary", body: await fs.readFile(file) });
  });
  await page.goto("http://ferry-bake.local/");
  const png = await page.evaluate(async () => {
    const T = await import("/three.js");
    const { GLTFLoader } = await import("/loaders/GLTFLoader.js");
    const { MeshoptDecoder } = await import("/libs/meshopt_decoder.module.js");
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const scene = new T.Scene();
    const paint = (color, extra = {}) => new T.MeshStandardMaterial({ color, roughness: 0.85, ...extra });
    const WOOD = paint(0xa8713f), DARK = paint(0x6b4226), PLANKS = [0xc08a52, 0xb37d47, 0xcb975f].map((c) => paint(c));
    const GREEN = paint(0x3f7f6d), GOLD = paint(0xe8b84a, { emissive: 0x5a3c08 }), FOAM = paint(0xdff4f8, { transparent: true, opacity: 0.85 });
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

    const ship = new T.Group();
    scene.add(ship);

    /** 모델을 바닥 가운데에 놓고 가로 길이를 맞춘다. */
    const place = async (url, width, x, y, z, turn = 0) => {
      const model = (await loader.loadAsync(url)).scene;
      const size = new T.Box3().setFromObject(model).getSize(new T.Vector3());
      model.scale.multiplyScalar(width / Math.max(size.x, size.z));
      model.rotation.y = turn;
      const bounds = new T.Box3().setFromObject(model), center = bounds.getCenter(new T.Vector3());
      model.position.add(new T.Vector3(x - center.x, y - bounds.min.y, z - center.z));
      model.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
      ship.add(model);
    };

    // 선체: 뱃머리는 +x. 가운데가 넓고 앞뒤가 들린 판옥선 모양
    const N = 28, LEN = 4.3;
    const section = (t) => {
      const half = 1.35 * (1 - Math.abs(t) ** 3.2 * (t > 0 ? 0.72 : 0.42)), lift = 0.55 * Math.abs(t) ** 2.6;
      return { x: t * LEN, half, lift };
    };
    const strip = (rows, material) => {
      const position = [];
      for (let i = 0; i < N; i += 1) {
        const a = rows(section((i / N) * 2 - 1)), b = rows(section(((i + 1) / N) * 2 - 1));
        for (let k = 0; k < a.length - 1; k += 1) position.push(...a[k], ...a[k + 1], ...b[k + 1], ...a[k], ...b[k + 1], ...b[k]);
        if (i === 0) for (let k = 1; k < a.length - 1; k += 1) position.push(...a[0], ...a[k + 1], ...a[k]);
        if (i === N - 1) for (let k = 1; k < b.length - 1; k += 1) position.push(...b[0], ...b[k], ...b[k + 1]);
      }
      const geometry = new T.BufferGeometry();
      geometry.setAttribute("position", new T.Float32BufferAttribute(position, 3));
      geometry.computeVertexNormals();
      material.side = T.DoubleSide;
      return mesh(geometry, material, 0, 0, 0, ship);
    };
    const band = (y0, y1, out0, out1, color) => strip(({ x, half, lift }) => [
      [x, y1 + lift, -half * out1], [x, y0 + lift * 0.8, -half * out0], [x, y0 + lift * 0.8, half * out0], [x, y1 + lift, half * out1],
    ], paint(color));
    band(-0.1, 0.45, 0.72, 0.9, 0x5b3520);
    band(0.45, 0.85, 0.9, 0.99, 0xa5673a);
    band(0.85, 1.05, 1.02, 1.04, 0xe9d9b0);
    band(1.05, 1.42, 1.02, 1.06, 0xb23a2c);
    strip(({ x, half, lift }) => [[x, 1.2 + lift, -half], [x, 1.2 + lift, half]], paint(0xc08a52));
    for (const side of [-1, 1]) {
      const rail = new T.CatmullRomCurve3(Array.from({ length: N + 1 }, (_, i) => {
        const { x, half, lift } = section((i / N) * 2 - 1);
        return new T.Vector3(x, 1.45 + lift, side * half * 1.06);
      }));
      mesh(new T.TubeGeometry(rail, 60, 0.08, 8), DARK, 0, 0, 0, ship);
      for (let i = 0; i < 9; i += 1) {
        const { x, half, lift } = section(-0.72 + i * 0.18);
        mesh(new T.CylinderGeometry(0.13, 0.13, 0.06, 16), i % 2 ? GOLD : GREEN, x, 1.24 + lift, side * half * 1.07, ship).rotation.x = Math.PI / 2;
      }
    }
    // 물살
    for (const side of [-1, 1]) {
      const wake = new T.CatmullRomCurve3([[4.0, 0.05], [2.4, 1.15], [0, 1.65], [-3, 1.9], [-4.9, 2.2]].map(([x, z]) => new T.Vector3(x, -0.08, side * z)));
      const foam = mesh(new T.TubeGeometry(wake, 40, 0.14, 8), FOAM, 0, 0, 0, ship);
      foam.scale.y = 0.4;
      foam.castShadow = false;
    }

    // 가운데 누각과 뒤 선실
    box(3.0, 0.16, 2.2, PLANKS[2], -0.35, 1.5, 0, ship);
    await place("/models/props/pavilion.glb", 2.5, -0.35, 1.56, 0, 0);
    box(1.0, 0.7, 1.35, PLANKS[0], -2.75, 1.75, 0, ship);
    const roof = mesh(new T.CylinderGeometry(0.15, 1.05, 0.5, 4), paint(0x46566b), -2.75, 2.33, 0, ship);
    roof.rotation.y = Math.PI / 4;
    for (const z of [-1, 1]) mesh(new T.SphereGeometry(0.17, 14, 10), GOLD, -3.55, 2.35, z * 0.62, ship);

    // 돛대 둘과 살을 댄 돛
    const sail = (x, height, width, tall) => {
      pole(0.1, height, DARK, x, 1.2 + height / 2, 0, ship);
      const g = new T.Group();
      g.position.set(x + 0.1, 1.2 + height - tall / 2 - 0.25, 0);
      g.rotation.y = Math.PI / 2 - 0.5;
      ship.add(g);
      const cloth = new T.PlaneGeometry(width, tall, 14, 10), p = cloth.attributes.position;
      const bulge = (u) => 0.34 * (1 - u * u);
      for (let i = 0; i < p.count; i += 1) p.setZ(i, bulge(p.getX(i) / (width / 2)));
      cloth.computeVertexNormals();
      mesh(cloth, SAIL, 0, 0, 0, g);
      for (let k = 0; k < 6; k += 1) {
        const curve = new T.CatmullRomCurve3([-1, -0.5, 0, 0.5, 1].map((u) => new T.Vector3(u * width / 2, (k / 5 - 0.5) * tall, bulge(u) + 0.03)));
        mesh(new T.TubeGeometry(curve, 16, 0.045, 6), WOOD, 0, 0, 0, g);
      }
      box(0.75, 0.34, 0.04, RED, x - 0.4, 1.2 + height + 0.05, 0, ship);
    };
    sail(2.05, 4.0, 2.3, 2.7);
    sail(-1.95, 3.6, 1.9, 2.1);
    mesh(new T.SphereGeometry(0.2, 14, 10), GOLD, 4.05, 2.15, 0, ship);
    box(0.12, 0.5, 0.12, ROPE, 4.05, 1.85, 0, ship);

    scene.add(new T.HemisphereLight(0xf2f6ff, 0xb39c86, 1.6));
    const sun = new T.DirectionalLight(0xfff0d8, 3.0);
    sun.position.set(-5, 9, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7 });
    sun.shadow.normalBias = 0.03;
    scene.add(sun);
    const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(512, 512);
    renderer.setClearColor(0, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    const camera = new T.OrthographicCamera(-5.2, 5.2, 5.2, -5.2, 0.1, 60);
    camera.position.set(0, 14.5, 17);
    camera.lookAt(0, 1.5, 0);
    const frames = [];
    for (let i = 0; i < 16; i += 1) {
      ship.rotation.y = Math.PI / 2 - (i * Math.PI) / 8;
      renderer.render(scene, camera);
      frames.push(renderer.domElement.toDataURL("image/png").split(",")[1]);
    }
    return frames;
  });
  // 지도에서 가장 클 때 96px이므로 두 배로 남긴다
  const cells = await Promise.all(png.map((frame) => sharp(Buffer.from(frame, "base64")).resize(192, 192).toBuffer()));
  await sharp({ create: { width: 192 * 16, height: 192, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(cells.map((input, i) => ({ input, left: i * 192, top: 0 })))
    .webp({ quality: 88 }).toFile("public/markers/ferry.webp");
} finally {
  await browser.close();
}
