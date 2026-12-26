// 해상전의 하늘: 구름과 구름 그림자, 비, 어두워지는 빛. 세기는 전투가 시작될 때의 실제 날씨(spec.weather)를 따른다.

import * as T from "three";
import { SEA_Y } from "@/components/battle/mass/mass-terrain";
import { rainLevel, type SeaWeather } from "@/lib/sea-weather";

const RAIN_MAX = 1400;
/** 비를 그리는 상자(카메라를 따라다닌다)의 한 변 */
const RAIN_BOX = 130;
const FALL = 75;
const CLOUD_Y = 85;
/** 구름은 배가 가려지지 않게 싸움터 바깥 하늘에만 띄운다 */
const CLEAR_R = 270;
const CLOUD_R = 520;
const CLOUDS_MAX = 26;

/** 부드러운 얼룩. 구름과 바다에 지는 그림자가 함께 쓴다. */
function blotTexture(blots: number, wrap: boolean, base = 0): T.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = `rgba(255,255,255,${base})`;
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < blots; i += 1) {
    const r = wrap ? 34 + Math.random() * 46 : 26 + Math.random() * 30;
    const x = wrap ? Math.random() * 256 : 70 + Math.random() * 116, y = wrap ? Math.random() * 256 : 110 + Math.random() * 50;
    // 이어 붙여도 금이 보이지 않게 가장자리를 넘은 얼룩은 반대쪽에도 그린다
    for (const dx of wrap ? [-256, 0, 256] : [0]) for (const dy of wrap ? [-256, 0, 256] : [0]) {
      const soft = ctx.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
      soft.addColorStop(0, "rgba(255,255,255,0.55)");
      soft.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = soft;
      ctx.fillRect(x + dx - r, y + dy - r, r * 2, r * 2);
    }
  }
  const texture = new T.CanvasTexture(canvas);
  if (wrap) {
    texture.wrapS = texture.wrapT = T.RepeatWrapping;
    texture.repeat.set(5, 5);
  }
  return texture;
}

export class MassWeather {
  readonly group = new T.Group();
  private readonly drift: [number, number];
  private readonly drops: Float32Array;
  private readonly rain: T.LineSegments<T.BufferGeometry, T.LineBasicMaterial> | null;
  private readonly clouds: T.Sprite[];
  private readonly shade: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>;
  private readonly textures: T.Texture[];

  constructor(weather: SeaWeather, scene: T.Scene, lights: T.Light[]) {
    const wet = rainLevel(weather), cover = Math.min(1, weather.cloud / 100), gloom = Math.min(1, cover * 0.45 + (wet > 0 ? 0.25 : 0) + wet * 0.3);
    // 전장의 z는 남쪽이다
    this.drift = [weather.wind[0], -weather.wind[1]];
    lights.forEach((light) => { light.intensity *= 1 - 0.3 * gloom; });
    const grey = new T.Color(0x7f909b);
    if (scene.background instanceof T.Color) scene.background.lerp(grey, gloom * 0.85);
    scene.fog?.color.lerp(grey, gloom * 0.85);

    const shadow = blotTexture(16, true, gloom * 0.55), puff = blotTexture(12, false);
    this.textures = [shadow, puff];
    this.shade = new T.Mesh(new T.PlaneGeometry(1500, 1500), new T.MeshBasicMaterial({ map: shadow, color: 0x15303e, transparent: true, opacity: 0.55 * cover, depthWrite: false }));
    this.shade.rotation.x = -Math.PI / 2;
    this.shade.position.y = SEA_Y + 0.1;
    this.shade.renderOrder = -1;
    this.group.add(this.shade);

    const look = new T.SpriteMaterial({ map: puff, color: new T.Color(0xffffff).lerp(new T.Color(0x76838d), gloom), transparent: true, opacity: 0.9, depthWrite: false, fog: false });
    this.clouds = Array.from({ length: Math.round(CLOUDS_MAX * cover) }, () => {
      const cloud = new T.Sprite(look), angle = Math.random() * Math.PI * 2, far = CLEAR_R + Math.random() * (CLOUD_R - CLEAR_R), size = 130 + Math.random() * 130;
      cloud.position.set(Math.cos(angle) * far, CLOUD_Y + Math.random() * 45, Math.sin(angle) * far);
      cloud.scale.set(size, size * 0.6, 1);
      this.group.add(cloud);
      return cloud;
    });

    const count = weather.rain >= 0.1 ? Math.round(RAIN_MAX * (0.3 + 0.7 * wet)) : 0;
    this.drops = Float32Array.from({ length: count * 3 }, () => Math.random() * RAIN_BOX);
    this.rain = count ? new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({ color: 0xd8e8f2, transparent: true, opacity: 0.5, depthWrite: false, fog: false })) : null;
    if (this.rain) {
      this.rain.geometry.setAttribute("position", new T.BufferAttribute(new Float32Array(count * 6), 3).setUsage(T.DynamicDrawUsage));
      this.rain.frustumCulled = false;
      this.group.add(this.rain);
    }
  }

  update(camera: T.Camera, seconds: number, dt: number): void {
    const [wx, wz] = this.drift;
    const map = this.shade.material.map!;
    map.offset.set(-(wx * seconds) / 300, (wz * seconds) / 300);
    for (const cloud of this.clouds) {
      cloud.position.x += wx * dt;
      cloud.position.z += wz * dt;
      // 하늘 밖으로 나가거나 싸움터 위로 들어오면 바람이 불어오는 쪽 하늘에서 다시 나타난다
      const far = Math.hypot(cloud.position.x, cloud.position.z);
      if (far <= CLOUD_R + 20 && far >= CLEAR_R - 20) continue;
      const angle = Math.atan2(-wz, -wx) + (Math.random() - 0.5) * 2.4;
      cloud.position.x = Math.cos(angle) * CLOUD_R;
      cloud.position.z = Math.sin(angle) * CLOUD_R;
    }
    if (!this.rain) return;
    const eye = camera.position, at = this.rain.geometry.getAttribute("position") as T.BufferAttribute, out = at.array as Float32Array;
    const wrap = (v: number, center: number): number => center - RAIN_BOX / 2 + ((((v - center) % RAIN_BOX) + RAIN_BOX) % RAIN_BOX);
    const long = 2.6, leanX = (wx / FALL) * long, leanZ = (wz / FALL) * long;
    for (let i = 0; i < this.drops.length; i += 3) {
      const x = wrap(this.drops[i]! + wx * seconds, eye.x), y = wrap(this.drops[i + 1]! - FALL * seconds, eye.y), z = wrap(this.drops[i + 2]! + wz * seconds, eye.z);
      out.set([x, y, z, x - leanX, y + long, z - leanZ], i * 2);
    }
    at.needsUpdate = true;
  }

  dispose(): void {
    this.textures.forEach((texture) => texture.dispose());
    this.rain?.geometry.dispose();
    this.rain?.material.dispose();
    this.clouds[0]?.material.dispose();
  }
}
