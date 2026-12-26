// 어선·무역선·군선을 굽는다
//  → public/markers/ship-{fishing,trade,war}.webp : 16방향을 가로로 (n번째 칸은 뱃머리가 북쪽에서 시계 방향으로 n × 22.5도)
//  → public/ui/units/{fishing,trade,warship,cannon}.webp : 화면 아이콘
// 실행: node scripts/bake-ship-markers.mjs (Playwright Chromium 필요, 또는 CHROMIUM_PATH)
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
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route("http://ship-bake.local/**", async (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/") return route.fulfill({ contentType: "text/html", body: `<script type="importmap">${JSON.stringify(importMap)}</script>` });
    if (name.startsWith("/src/")) {
      const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 };
      const source = await fs.readFile(`.${name}.ts`, "utf8").catch(() => null);
      return source === null ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: "application/javascript", body: ts.transpileModule(source, { compilerOptions }).outputText });
    }
    const body = await fs.readFile(name === "/warship.glb" ? "public/models/city/warship.glb" : `.${name}`).catch(() => null);
    return body ? route.fulfill({ contentType: name.endsWith(".js") ? "application/javascript" : "model/gltf-binary", body }) : route.fulfill({ status: 404 });
  });
  await page.goto("http://ship-bake.local/");
  const shots = await page.evaluate(async () => {
    const T = await import("three");
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const { MeshoptDecoder } = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
    const { boatGeometry } = await import("@/components/city/harbor-dock");
    const { buildFineSoldier } = await import("@/components/battle/mass/mass-fine-models");
    const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(512, 512);
    renderer.setClearColor(0, 0);
    const paint = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: T.DoubleSide });
    const warship = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync("/warship.glb")).scene;
    const cannon = new T.Group(), { body, arm, armPivot } = buildFineSoldier(4, false);
    const barrel = new T.Mesh(arm, paint);
    barrel.position.copy(armPivot);
    cannon.add(new T.Mesh(body, paint), barrel);
    const models = { fishing: new T.Mesh(boatGeometry("fishing"), paint), trade: new T.Mesh(boatGeometry("trade"), paint), war: warship, cannon };
    const shot = () => renderer.domElement.toDataURL("image/png").split(",")[1];
    const out = {};
    for (const [name, model] of Object.entries(models)) {
      const scene = new T.Scene(), pivot = new T.Group();
      const box = new T.Box3().setFromObject(model), size = box.getSize(new T.Vector3());
      model.position.sub(box.getCenter(new T.Vector3()));
      pivot.add(model);
      const sun = new T.DirectionalLight(0xfff0d8, 2.8);
      sun.position.set(-5, 9, 6);
      scene.add(pivot, sun, new T.HemisphereLight(0xf2f6ff, 0xb39c86, 1.9));
      const reach = Math.hypot(size.x, size.y, size.z) / 2;
      const camera = new T.OrthographicCamera(-reach, reach, reach, -reach, 0.01, reach * 20);
      camera.position.set(0, reach * 5, reach * 6);
      camera.lookAt(0, 0, 0);
      const frames = [];
      for (let i = 0; name !== "cannon" && i < 16; i += 1) {
        pivot.rotation.y = Math.PI / 2 - (i * Math.PI) / 8;
        renderer.render(scene, camera);
        frames.push(shot());
      }
      pivot.rotation.y = name === "cannon" ? 0.75 : -0.6;
      renderer.render(scene, camera);
      out[name] = { frames, icon: shot() };
    }
    return out;
  });
  for (const [name, { frames, icon }] of Object.entries(shots)) {
    const trimmed = await sharp(Buffer.from(icon, "base64")).trim().toBuffer();
    await sharp(trimmed).resize(200, 200, { fit: "contain", background: CLEAR }).extend({ top: 4, bottom: 4, left: 4, right: 4, background: CLEAR })
      .webp({ quality: 88 }).toFile(`public/ui/units/${name === "war" ? "warship" : name}.webp`);
    if (!frames.length) continue;
    const cells = await Promise.all(frames.map((frame) => sharp(Buffer.from(frame, "base64")).resize(144, 144).toBuffer()));
    await sharp({ create: { width: 144 * 16, height: 144, channels: 4, background: CLEAR } })
      .composite(cells.map((input, i) => ({ input, left: i * 144, top: 0 }))).webp({ quality: 88 }).toFile(`public/markers/ship-${name}.webp`);
  }
} finally {
  await browser.close();
}
