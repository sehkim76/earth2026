// Run from the repo root with Playwright Chromium installed, or set CHROMIUM_PATH.
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import sharp from "sharp";
import ts from "typescript";

const out = path.resolve("public/map-assets/lords");
const modules = {
  "/toon.js": "src/lib/toon-lighting.ts",
  "/model.js": "src/components/battle/lord-model.ts",
  "/roster.js": "src/lib/lord-roster.ts",
  "/three.js": "node_modules/three/build/three.module.js",
  "/three.core.js": "node_modules/three/build/three.core.js",
  "/geometry.js": "node_modules/three/examples/jsm/utils/BufferGeometryUtils.js",
};
const html = `<script type="importmap">{"imports":{"three":"/three.js","@/lib/toon-lighting":"/toon.js","@/lib/lord-roster":"/roster.js","three/examples/jsm/utils/BufferGeometryUtils.js":"/geometry.js"}}</script>`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  await fs.mkdir(out, { recursive: true });
  const page = await browser.newPage();
  await page.route("http://lord-bake.local/**", async (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/") return route.fulfill({ contentType: "text/html", body: html });
    if (!modules[name]) return route.fulfill({ status: 404 });
    const file = modules[name],
      source = await fs.readFile(file, "utf8");
    const body = file.endsWith(".ts")
      ? ts.transpileModule(source, {
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
          },
        }).outputText
      : source;
    await route.fulfill({ contentType: "application/javascript", body });
  });
  await page.goto("http://lord-bake.local/");
  const assets = await page.evaluate(async (portraitsOnly) => {
    const T = await import("/three.js");
    const { makeLord } = await import("/model.js"),
      { LORDS } = await import("/roster.js");
    const { createToonGradient } = await import("/toon.js");
    const gradient = createToonGradient();
    const frame = 192,
      count = 12;
    const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(frame * 2, frame * 2);
    renderer.setClearColor(0, 0);
    const scene = new T.Scene(),
      camera = new T.OrthographicCamera(-1.46, 1.46, 1.46, -1.46, 0.1, 25);
    camera.position.set(2.2, 2.1, 6);
    camera.lookAt(0, 1.29, 0);
    const portraitCamera = new T.OrthographicCamera(-0.88, 0.88, 0.88, -0.88, 0.1, 25);
    portraitCamera.position.set(0.95, 1.94, 6);
    portraitCamera.lookAt(0, 1.71, 0);
    scene.add(new T.HemisphereLight(0xe9f1ff, 0xb29894, 0.95));
    const softbox = new T.DirectionalLight(0xffefd7, 2.65);
    softbox.position.set(-3, 6, 5);
    scene.add(softbox);
    const rim = new T.DirectionalLight(0xffdae3, 0.42);
    rim.position.set(1, 3, -4);
    scene.add(rim);
    const assets = [];
    for (const lord of LORDS) {
      const model = makeLord(lord.id, gradient);
      scene.add(model.root);
      renderer.render(scene, portraitCamera);
      const portrait = renderer.domElement.toDataURL("image/png").split(",")[1];
      if (portraitsOnly) {
        assets.push({ id: lord.id, portrait });
        scene.remove(model.root);
        model.dispose();
        continue;
      }
      model.root.rotation.y = 0.7;
      const sheet = document.createElement("canvas");
      sheet.width = frame * count;
      sheet.height = frame;
      const ctx = sheet.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      for (let i = 0; i < count; i++) {
        model.stride((2 * Math.PI * i) / count);
        renderer.render(scene, camera);
        ctx.drawImage(renderer.domElement, i * frame, 0, frame, frame);
      }
      assets.push({ id: lord.id, portrait, sheet: sheet.toDataURL("image/png").split(",")[1] });
      scene.remove(model.root);
      model.dispose();
    }
    gradient.dispose();
    renderer.dispose();
    return assets;
  }, process.argv.includes("--portraits-only"));
  for (const { id, portrait, sheet } of assets) {
    await sharp(Buffer.from(portrait, "base64"))
      .resize(192, 192)
      .webp({ quality: 92 })
      .toFile(path.join(out, id + "-portrait.webp"));
    if (!sheet) continue;
    const png = Buffer.from(sheet, "base64");
    await sharp(png)
      .webp({ quality: 91, alphaQuality: 100 })
      .toFile(path.join(out, id + "-walk.webp"));
    await sharp(png)
      .extract({ left: 0, top: 0, width: 192, height: 192 })
      .webp({ quality: 94 })
      .toFile(path.join(out, id + ".webp"));
  }
  console.log(assets.length + " lord models baked");
} finally {
  await browser.close();
}
