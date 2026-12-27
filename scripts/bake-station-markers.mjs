// 역참 그림을 굽는다 → public/markers/station.webp(지도 역참), public/markers/wagon.webp(16방향 역마차),
//   public/ui/buildings/station-{keep,mint,sawmill}.webp(건물 아이콘)
// 실행: node scripts/bake-station-markers.mjs (Playwright Chromium 필요, 또는 CHROMIUM_PATH)
import fs from "node:fs/promises";
import { chromium } from "playwright";
import sharp from "sharp";
import ts from "typescript";

// 게임 코드의 모델을 그대로 쓴다: 브라우저가 부르는 ts 파일을 그때그때 js로 바꿔 준다
const importMap = { imports: { three: "/node_modules/three/build/three.module.js", "three/examples/jsm/": "/node_modules/three/examples/jsm/", "@/": "/src/" } };
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: process.platform === "darwin" ? ["--use-angle=metal"] : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const KINDS = ["keep", "mint", "sawmill"];
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route("http://station-bake.local/**", async (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/") return route.fulfill({ contentType: "text/html", body: `<script type="importmap">${JSON.stringify(importMap)}</script>` });
    if (name.startsWith("/src/")) {
      const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 };
      const source = await fs.readFile(`.${name}.ts`, "utf8").catch(() => null);
      return source === null ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: "application/javascript", body: ts.transpileModule(source, { compilerOptions }).outputText });
    }
    const body = await fs.readFile(name.startsWith("/models/") ? `public${name}` : `.${name}`).catch(() => null);
    return body ? route.fulfill({ contentType: name.endsWith(".js") ? "application/javascript" : "model/gltf-binary", body }) : route.fulfill({ status: 404 });
  });
  await page.goto("http://station-bake.local/");
  const shots = await page.evaluate(async (kinds) => {
    const T = await import("three");
    const { ensureWagon, wagonModel, ensureCityGlb, cityGlbModel } = await import("@/components/city/city-glb");
    await Promise.all([ensureWagon(), ...kinds.map((kind) => ensureCityGlb(kind, 1, "station"))]);
    const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setClearColor(0, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    const shoot = (size, scene, camera) => {
      renderer.setSize(size, size);
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL("image/png").split(",")[1];
    };
    const lit = (reach) => {
      const scene = new T.Scene(), sun = new T.DirectionalLight(0xfff0d8, 2.8);
      sun.position.set(-reach, reach * 1.8, reach * 1.2);
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, far: reach * 6 });
      sun.shadow.normalBias = 0.05;
      scene.add(sun, new T.HemisphereLight(0xf2f6ff, 0xb39c86, 1.9));
      return scene;
    };
    const view = (reach, x, y, z, height = 0) => {
      const camera = new T.OrthographicCamera(-reach, reach, reach, -reach, 0.01, reach * 20);
      camera.position.set(x * reach, y * reach + height, z * reach);
      camera.lookAt(0, height, 0);
      return camera;
    };

    // 역마차: 여객선·군선 그림과 같은 각도의 16방향
    const wagon = wagonModel(), box = new T.Box3().setFromObject(wagon), size = box.getSize(new T.Vector3());
    wagon.position.sub(box.getCenter(new T.Vector3()));
    const pivot = new T.Group();
    pivot.add(wagon);
    const reach = Math.hypot(size.x, size.y, size.z) / 2, road = lit(reach), camera = view(reach, 0, 5, 6), frames = [];
    road.add(pivot);
    for (let i = 0; i < 16; i += 1) {
      pivot.rotation.y = Math.PI / 2 - (i * Math.PI) / 8;
      frames.push(shoot(512, road, camera));
    }

    const icons = kinds.map((kind) => {
      const scene = lit(12), { object, top } = cityGlbModel(kind, 1, 12, 12, "station");
      scene.add(object);
      return shoot(512, scene, view(9.5, 2.2, 2.6, 5, top / 2));
    });

    // 지도의 역참: 둥근 흙마당 위 역참과 그 앞의 철로, 멈춰 선 역마차
    const scene = lit(16);
    const block = (w, h, d, color, x, y, z) => {
      const mesh = new T.Mesh(new T.BoxGeometry(w, h, d), new T.MeshStandardMaterial({ color, roughness: 0.85 }));
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
    };
    const yard = new T.Mesh(new T.CylinderGeometry(11, 10.6, 0.8, 64), new T.MeshStandardMaterial({ color: 0xcdb183, roughness: 0.9 }));
    yard.position.y = -0.4;
    yard.receiveShadow = true;
    scene.add(yard);
    const railZ = 6.2, half = Math.sqrt(11 ** 2 - railZ ** 2) - 0.8;
    for (let x = -half; x <= half; x += 1.15) block(0.55, 0.25, 3.4, 0x6b4226, x, 0.12, railZ);
    for (const side of [-1, 1]) block(half * 2 + 0.6, 0.2, 0.24, 0x57524b, 0, 0.34, railZ + side * 1.05);
    const { object } = cityGlbModel("keep", 1, 17, 12, "station");
    object.position.set(0, 0, -2.4);
    const parked = wagonModel();
    parked.scale.multiplyScalar(0.85);
    parked.position.set(1.2, 0.44, railZ);
    scene.add(object, parked);
    return { frames, icons, marker: shoot(1024, scene, view(11.6, 2.6, 3.7, 4.6, 2.4)) };
  }, KINDS);
  const png = (data) => Buffer.from(data, "base64");
  const cells = await Promise.all(shots.frames.map((frame) => sharp(png(frame)).resize(144, 144).toBuffer()));
  await sharp({ create: { width: 144 * 16, height: 144, channels: 4, background: CLEAR } })
    .composite(cells.map((input, i) => ({ input, left: i * 144, top: 0 }))).webp({ quality: 88 }).toFile("public/markers/wagon.webp");
  await sharp(png(shots.marker)).resize(320, 320).webp({ quality: 90 }).toFile("public/markers/station.webp");
  const { width } = await sharp("public/ui/buildings/harbor-camp.webp").metadata();
  await Promise.all(KINDS.map(async (kind, i) => sharp(await sharp(png(shots.icons[i])).trim().toBuffer())
    .resize(width, width, { fit: "contain", background: CLEAR }).webp({ quality: 88 }).toFile(`public/ui/buildings/station-${kind}.webp`)));
} finally {
  await browser.close();
}
