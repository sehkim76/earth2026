import * as T from "three";
import { toonMaterial } from "@/lib/toon-lighting";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { lordDesign, type LordId, type LordDesign } from "@/lib/lord-roster";
import { hasLordGlb, loadLordGlb, type LordGlbRig } from "@/components/battle/lord-glb";

export interface LordModel {
  root: T.Group;
  body: T.Group;
  arm: T.Group;
  stride: (phase: number) => void;
  /**
   * 매 프레임 호출. 리깅된 glb 모델이 있는 영주는 stride·arm 상태를 보고
   * 걷기/공격/대기 애니메이션 자세를 고른다. 절차 모델만 있으면 아무것도 하지 않는다.
   */
  animate: (ms: number) => void;
  dispose: () => void;
}

const GOLD = 0xffc255,
  LIGHT_GOLD = 0xffe7a0,
  JADE = 0x58cfac;
const INK = 0x221c29,
  HAIR = 0x342938,
  BOOT = 0x463039,
  SKIN = 0xf6bc93;
const CREAM = 0xffe6c9,
  STEEL = 0x667c91;
type Point = [number, number];

// Forward is +Z. The head, shoulders and boots stay articulated when static details are batched.
export function makeLord(id: LordId | undefined, gradientMap: T.Texture): LordModel {
  const design = lordDesign(id);
  const root = new T.Group(),
    body = new T.Group();
  root.add(body);
  const meshes: T.BufferGeometry[] = [];
  const material = toonMaterial({ vertexColors: true, gradientMap });
  const orb = new T.SphereGeometry(1, 16, 12);
  const block = new T.BoxGeometry();
  const tube = new T.CylinderGeometry(1, 1, 1, 20);
  const robe = new T.CylinderGeometry(0.65, 1, 1, 16);
  const plate = new T.CylinderGeometry(0.84, 1, 1, 16);
  const pieces = new Map<T.Group, T.BufferGeometry[]>();
  const color = new T.Color();
  const pose = new T.Object3D();
  function shape(
    parent: T.Group,
    geo: T.BufferGeometry,
    tint: number,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    roll = 0,
    pitch = 0,
  ): void {
    pose.position.set(x, y, z);
    pose.rotation.set(pitch, 0, roll);
    pose.scale.set(sx, sy, sz);
    pose.updateMatrix();
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(pose.matrix);
    g.deleteAttribute("uv");
    const count = g.getAttribute("position").count;
    const colors = new Float32Array(count * 3);
    color.setHex(tint);
    for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
    g.setAttribute("color", new T.BufferAttribute(colors, 3));
    if (!pieces.has(parent)) pieces.set(parent, []);
    pieces.get(parent)!.push(g);
  }
  function group(parent: T.Group, x = 0, y = 0, z = 0): T.Group {
    const child = new T.Group();
    child.position.set(x, y, z);
    parent.add(child);
    return child;
  }
  function line(parent: T.Group, tint: number, a: Point, b: Point, z: number, width: number): void {
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    shape(
      parent,
      tube,
      tint,
      (a[0] + b[0]) / 2,
      (a[1] + b[1]) / 2,
      z,
      width,
      Math.hypot(dx, dy),
      width,
      -Math.atan2(dx, dy),
    );
  }
  function silhouette(parent: T.Group, tint: number, points: Point[], z: number, depth = 0.035): void {
    const outline = new T.Shape();
    points.forEach(([x, y], i) => {
      if (i === 0) outline.moveTo(x, y);
      else outline.lineTo(x, y);
    });
    outline.closePath();
    const geo = new T.ExtrudeGeometry(outline, { depth, bevelEnabled: false });
    shape(parent, geo, tint, 0, 0, z, 1, 1, 1);
    geo.dispose();
  }
  function petal(
    parent: T.Group,
    tint: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    tilt: number,
  ): void {
    const rad = tilt,
      cos = Math.cos(rad),
      sin = Math.sin(rad);
    const points: Point[] = [
      [0, 0],
      [-w * 0.5, h * 0.25],
      [-w * 0.58, h * 0.57],
      [0, h],
      [w * 0.48, h * 0.58],
      [w * 0.35, h * 0.23],
    ];
    silhouette(
      parent,
      tint,
      points.map(([a, b]) => [x + a * cos - b * sin, y + a * sin + b * cos]),
      z,
    );
  }

  const legs = [-1, 1].map((sign) => {
    const leg = group(body, sign * 0.18, 0.42, 0);
    shape(leg, orb, design.trim, 0, -0.07, 0, 0.15, 0.21, 0.15);
    shape(leg, orb, BOOT, 0, -0.27, 0.045, 0.16, 0.13, 0.22);
    shape(leg, tube, design.coat, 0, -0.18, 0, 0.15, 0.065, 0.15);
    return leg;
  });
  const longRobe = !design.armor && design.kingdom !== "고구려";
  shape(body, robe, design.coat, 0, 0.64, 0, 0.45, longRobe ? 0.59 : 0.43, 0.34);
  shape(body, plate, design.trim, 0, longRobe ? 0.37 : 0.45, 0, 0.45, 0.066, 0.34);
  shape(body, orb, design.coat, 0, 0.92, 0, 0.37, 0.36, 0.28);
  shape(body, block, CREAM, -0.07, 1.0, 0.232, 0.093, 0.29, 0.065, 0.58);
  shape(body, block, design.trim, 0.08, 1.01, 0.245, 0.091, 0.32, 0.069, -0.61);
  if (design.armor) {
    for (let j = 0; j < 3; j++)
      for (let i = -2; i <= 2; i++)
        shape(
          body,
          plate,
          j % 2 ? STEEL : 0x46596c,
          i * 0.093,
          0.94 - j * 0.062,
          0.255 - Math.abs(i) * 0.022,
          0.061,
          0.077,
          0.065,
        );
  } else {
    for (let i = -1; i <= 1; i++)
      shape(body, block, design.trim, i * 0.14, 0.6, 0.279 - Math.abs(i) * 0.028, 0.025, 0.22, 0.033, i * 0.15);
  }
  shape(body, tube, BOOT, 0, 0.747, 0, 0.374, 0.096, 0.3);
  shape(body, block, GOLD, 0, 0.748, 0.302, 0.131, 0.087, 0.042);
  // Split collar, woven edging and kingdom-specific shoulder drape.
  for (const side of [-1, 1]) {
    const hem = longRobe ? 0.391 : 0.475;
    for (let i = 0; i < 3; i++) {
      const x = side * (0.068 + i * 0.105);
      shape(body, block, GOLD, x, hem + 0.026, 0.337 - x * x, 0.037, 0.037, 0.016, Math.PI / 4);
    }
  }
  if (design.kingdom === "고구려") {
    shape(body, orb, design.trim, 0.26, 1.012, -0.07, 0.235, 0.13, 0.24, -0.24);
    shape(body, robe, design.trim, 0.2, 0.73, -0.22, 0.28, 0.59, 0.13, -0.16);
    if (design.gear === "bow" || design.gear === "spear") {
      shape(body, tube, BOOT, 0.29, 0.88, -0.23, 0.135, 0.5, 0.11, -0.52);
      for (let i = 0; i < 3; i++)
        petal(body, CREAM, 0.38 + i * 0.057, 1.14 - i * 0.025, -0.21, 0.061, 0.23, -0.47 - i * 0.12);
    }
  } else {
    for (const side of [-1, 1]) {
      shape(body, orb, design.trim, side * 0.28, 1.032, -0.009, 0.204, 0.087, 0.256, side * 0.25);
      line(body, GOLD, [side * 0.19, 0.74], [side * 0.24, 0.55], 0.288, 0.012);
      shape(
        body,
        orb,
        design.kingdom === "신라" ? JADE : GOLD,
        side * 0.247,
        0.53,
        0.286,
        0.034,
        0.054,
        0.024,
        side * 0.25,
      );
    }
  }
  const head = group(body, 0, 1.6, 0);
  if (design.hair === "beard") head.scale.set(1.07, 0.94, 1.04);
  if (design.hair === "locks") head.scale.set(0.96, 1.03, 1);
  if (design.gear === "scroll") head.rotation.z = 0.075;
  shape(head, orb, HAIR, 0, 0.008, -0.05, 0.574, 0.535, 0.496);
  shape(head, orb, SKIN, 0, -0.031, 0.058, 0.547, 0.475, 0.458);
  for (const s of [-1, 1]) {
    shape(head, orb, SKIN, s * 0.52, -0.055, 0.03, 0.109, 0.139, 0.113);
    shape(head, orb, 0xe89377, s * 0.54, -0.057, 0.099, 0.056, 0.08, 0.055);
    const eyeX = s * 0.213;
    shape(head, orb, CREAM, eyeX, -0.033, 0.462, 0.095, 0.108, 0.057);
    shape(head, orb, INK, eyeX, -0.029, 0.492, 0.078, design.gear === "shield" ? 0.09 : 0.108, 0.053);
    if (design.hair === "bun" || design.hair === "locks") {
      line(head, INK, [eyeX + s * 0.032, 0.036], [eyeX + s * 0.106, 0.065], 0.495, 0.014);
    }
    shape(head, orb, 0x996645, eyeX, -0.071, 0.532, 0.043, 0.038, 0.015);
    shape(head, orb, 0xffffff, eyeX - 0.022, 0.011, 0.539, 0.024, 0.029, 0.012);
    shape(head, orb, HAIR, eyeX, 0.122, 0.462, 0.094, 0.024, 0.025, s * (design.armor ? 0.19 : 0.07));
    if (design.gear === "spear")
      for (let j = 0; j < 3; j++)
        shape(
          head,
          orb,
          0xac735c,
          s * (0.26 + j * 0.043),
          -0.12 + 0.011 * (j % 2),
          0.445 - j * 0.023,
          0.013,
          0.013,
          0.012,
        );
    shape(head, orb, 0xeb9c87, s * 0.34, -0.142, 0.394, 0.075, 0.035, 0.028);
    shape(head, orb, HAIR, s * 0.444, 0.108, 0.216, 0.095, 0.209, 0.16, s * 0.17);
  }
  shape(head, orb, SKIN, 0, -0.109, 0.507, 0.047, 0.039, 0.032);
  line(head, 0x9d5351, [-0.052, -0.208], [0, -0.224], 0.466, 0.013);
  line(head, 0x9d5351, [0, -0.224], [0.048, -0.203], 0.466, 0.013);
  shape(head, orb, HAIR, 0, 0.22, -0.035, 0.526, 0.264, 0.444);
  for (let i = 0; i < 3; i++)
    shape(head, orb, i === 1 ? 0x473745 : HAIR, -0.3 + i * 0.19, 0.22, 0.375, 0.115, 0.145, 0.083, -0.49);
  if (design.hair === "beard") {
    shape(head, orb, HAIR, 0, -0.354, 0.294, 0.24, 0.17, 0.16);
    for (const s of [-1, 1]) shape(head, orb, HAIR, s * 0.078, -0.172, 0.479, 0.095, 0.031, 0.031, s * 0.17);
  } else if (design.hair === "bun") {
    for (const s of [-1, 1]) {
      shape(head, orb, HAIR, s * 0.49, 0.113, -0.1, 0.175, 0.183, 0.17);
      shape(head, orb, GOLD, s * 0.57, 0.11, 0.021, 0.075, 0.073, 0.051);
    }
  } else if (design.hair === "tail") {
    shape(head, orb, HAIR, 0, 0.12, -0.49, 0.21, 0.32, 0.2, -0.2);
    shape(head, orb, design.trim, 0, 0.3, -0.41, 0.17, 0.092, 0.14);
  } else if (design.hair === "locks" || design.hair === "braid") {
    for (const s of [-1, 1])
      for (let i = 0; i < 3; i++)
        shape(
          head,
          orb,
          i === 2 ? design.trim : HAIR,
          s * (0.467 - i * 0.008),
          -0.142 - i * 0.113,
          0.095,
          0.104 - i * 0.015,
          0.13,
          0.104,
        );
  }
  const cap = group(head, 0, 0.065, 0.035);
  const crest = design.crest;
  const bandColor = design.kingdom === "신라" ? HAIR : crest === "helmet" ? STEEL : design.coat;
  shape(cap, orb, bandColor, 0, 0.359, -0.018, 0.554, crest === "helmet" ? 0.285 : 0.155, 0.505);
  shape(cap, tube, design.kingdom === "고구려" ? design.trim : GOLD, 0, 0.29, -0.01, 0.558, 0.076, 0.516);
  if (crest === "feathers" || crest === "plume" || crest === "helmet" || crest === "sun") {
    shape(cap, robe, bandColor, 0, 0.46, -0.045, 0.31, 0.25, 0.29);
    const featherColor = crest === "helmet" ? 0xcb4942 : crest === "sun" ? 0x282534 : 0xffe6b5;
    const width = crest === "helmet" ? 0.25 : 0.15;
    for (const s of crest === "plume" ? [1] : [-1, 1]) {
      petal(cap, featherColor, s * 0.26, 0.47, 0.1, width, crest === "plume" ? 0.56 : 0.52, -s * 0.62);
      if (crest === "feathers" || crest === "sun")
        petal(cap, design.trim, s * 0.27, 0.5, 0.151, 0.05, 0.33, -s * 0.62);
      line(cap, crest === "sun" ? GOLD : design.trim, [s * 0.2, 0.46], [s * 0.33, 0.7], 0.043, 0.014);
    }
    if (crest === "helmet")
      for (const s of [-1, 1]) shape(cap, plate, STEEL, s * 0.489, 0.045, 0, 0.14, 0.29, 0.15);
    shape(
      cap,
      orb,
      GOLD,
      0,
      0.315,
      0.514,
      crest === "sun" ? 0.132 : 0.076,
      crest === "sun" ? 0.132 : 0.074,
      0.026,
    );
  } else if (crest === "branches" || crest === "antlers") {
    for (const s of crest === "antlers" ? [-1, 1] : [-1, 0, 1]) {
      const x = s * 0.29,
        h = s === 0 ? 0.42 : 0.31,
        z = s === 0 ? 0.39 : 0.28;
      if (crest === "antlers") {
        const tip = x + s * 0.17;
        line(cap, GOLD, [x, 0.33], [x + s * 0.035, 0.54], z, 0.035);
        line(cap, GOLD, [x + s * 0.035, 0.54], [tip, 0.7], z, 0.028);
        line(cap, LIGHT_GOLD, [x + s * 0.035, 0.54], [x - s * 0.055, 0.68], z, 0.023);
        line(cap, LIGHT_GOLD, [tip - s * 0.06, 0.63], [tip + s * 0.07, 0.66], z, 0.019);
        continue;
      }
      line(cap, GOLD, [x, 0.32], [x + s * 0.07, 0.34 + h], z, 0.029);
      for (let j = 0; j < 2; j++)
        for (const d of [-1, 1]) {
          const px = x + s * (0.023 + j * 0.023),
            py = 0.43 + j * 0.11;
          line(cap, LIGHT_GOLD, [px, py], [px + d * 0.083, py + 0.056], z, 0.022);
          line(cap, GOLD, [px + d * 0.083, py + 0.056], [px + d * 0.083, py + 0.11], z, 0.021);
        }
    }
    for (const s of [-1, 1]) {
      line(cap, GOLD, [s * 0.48, 0.31], [s * 0.53, -0.03], 0.13, 0.018);
      shape(cap, orb, JADE, s * 0.53, -0.095, 0.13, 0.061, 0.09, 0.05, s * 0.39);
      if (crest === "antlers") petal(cap, JADE, s * 0.25, 0.4, 0.366, 0.14, 0.2, -s * 0.28);
    }
  } else {
    for (const s of [-1, 1]) {
      const x = s * (crest === "wings" ? 0.36 : 0.2),
        y = 0.41;
      for (let i = 0; i < 3; i++) {
        const tilt = -s * (0.2 + i * (crest === "wings" ? 0.38 : 0.29));
        petal(
          cap,
          i === 1 ? LIGHT_GOLD : GOLD,
          x,
          y,
          0.36 + i * 0.018,
          crest === "lotus" ? 0.205 : 0.153,
          (crest === "vine" ? 0.32 : 0.5) - i * 0.045,
          tilt,
        );
        petal(cap, design.coat, x, y + 0.028, 0.401 + i * 0.018, 0.048, 0.22, tilt);
      }
    }
    shape(cap, orb, crest === "lotus" ? 0xebafa4 : JADE, 0, 0.315, 0.514, 0.087, 0.098, 0.045);
  }
  const arms = [-1, 1].map((sign) => {
    const limb = group(body, sign * 0.353, 1.02, 0);
    shape(limb, orb, design.coat, sign * 0.052, -0.105, 0.055, 0.16, 0.211, 0.17, sign * 0.2);
    if (design.armor) shape(limb, orb, STEEL, sign * 0.048, 0, 0, 0.19, 0.106, 0.184);
    shape(limb, tube, design.trim, sign * 0.065, -0.203, 0.084, 0.144, 0.077, 0.135);
    shape(limb, orb, SKIN, sign * 0.072, -0.263, 0.114, 0.12, 0.115, 0.115);
    return limb;
  });
  const hand = group(arms[0], -0.079, -0.25, 0.125);
  function staff(h: number, tint = BOOT): void {
    line(hand, tint, [0, -0.38], [0, h], 0, 0.031);
  }
  function blade(): void {
    line(hand, BOOT, [0, -0.15], [0, 0.17], 0, 0.042);
    shape(hand, orb, GOLD, 0, 0.15, 0, 0.15, 0.044, 0.057);
    silhouette(
      hand,
      0xd9e9e9,
      [
        [-0.056, 0.18],
        [-0.054, 0.58],
        [0, 0.79],
        [0.061, 0.58],
        [0.061, 0.18],
      ],
      0,
    );
    line(hand, 0x94afbb, [0, 0.19], [0, 0.65], 0.043, 0.009);
    hand.rotation.z = 0.59;
  }
  function equipment(gear: LordDesign["gear"]): void {
    switch (gear) {
      case "sword":
        blade();
        break;
      case "shield":
        shape(hand, orb, 0x384b60, -0.03, 0.12, 0.11, 0.27, 0.34, 0.093);
        shape(hand, orb, GOLD, -0.03, 0.12, 0.19, 0.2, 0.24, 0.035);
        shape(hand, orb, design.coat, -0.03, 0.12, 0.22, 0.16, 0.2, 0.03);
        shape(hand, orb, LIGHT_GOLD, -0.03, 0.12, 0.25, 0.075, 0.075, 0.032);
        break;
      case "bow": {
        const points: Point[] = [
          [0.09, -0.41],
          [-0.09, -0.35],
          [-0.19, -0.13],
          [-0.15, 0.01],
          [-0.21, 0.23],
          [-0.13, 0.42],
          [0.09, 0.56],
        ];
        points.slice(1).forEach((b, i) => line(hand, i === 2 ? GOLD : 0xac6139, points[i], b, 0.08, 0.036));
        line(hand, CREAM, points[0], points[6], 0.08, 0.012);
        break;
      }
      case "standard":
        staff(1.22);
        silhouette(
          hand,
          design.trim,
          [
            [0, 1.17],
            [-0.46, 1.09],
            [-0.34, 0.94],
            [-0.43, 0.81],
            [0, 0.89],
          ],
          0,
        );
        shape(hand, orb, design.coat, -0.18, 1.01, 0.038, 0.074, 0.074, 0.026);
        hand.rotation.z = 0.21;
        break;
      case "spear":
        staff(0.76);
        petal(hand, 0xbadbe1, 0, 0.72, 0, 0.14, 0.32, 0);
        hand.rotation.z = 0.38;
        break;
      case "lotus":
        staff(0.44, 0x558c6b);
        for (const s of [-1, 0, 1])
          petal(hand, s === 0 ? 0xffddd3 : 0xe994aa, 0, 0.39, 0.07 - s * s * 0.036, 0.18, 0.22, -s * 0.62);
        hand.rotation.z = 0.46;
        break;
      case "scroll":
        shape(hand, tube, CREAM, 0, 0.09, 0, 0.1, 0.43, 0.102, 0.52);
        shape(hand, tube, design.trim, 0, 0.09, 0, 0.106, 0.064, 0.108, 0.52);
        break;
      case "scepter":
        staff(0.58, GOLD);
        shape(hand, orb, JADE, 0, 0.64, 0, 0.12, 0.139, 0.103);
        hand.rotation.z = 0.44;
        break;
      case "bell":
        staff(0.35, GOLD);
        shape(hand, robe, GOLD, 0, 0.39, 0, 0.157, 0.19, 0.13);
        shape(hand, orb, JADE, 0, 0.28, 0, 0.063, 0.073, 0.065);
        hand.rotation.z = 0.5;
        break;
    }
  }
  equipment(design.gear);
  for (const [parent, geos] of pieces) {
    const merged = mergeGeometries(geos);
    geos.forEach((g) => g.dispose());
    if (merged) {
      meshes.push(merged);
      parent.add(new T.Mesh(merged, material));
    }
  }
  for (const g of [orb, block, tube, robe, plate]) g.dispose();

  // Tripo 리깅 모델이 있으면 불러온 뒤 절차 모델을 숨기고 같은 키로 바꿔 끼운다.
  let rig: LordGlbRig | null = null;
  let disposed = false;
  let strideAt = -1;
  let stridePhase = 0;
  if (hasLordGlb(design.id)) {
    const height = new T.Box3().setFromObject(body).getSize(new T.Vector3()).y;
    void loadLordGlb(design.id, height).then((loaded) => {
      if (!loaded) return;
      if (disposed) return loaded.dispose();
      rig = loaded;
      body.children.forEach((child) => (child.visible = false));
      body.add(loaded.object);
      loaded.pose("idle", 0);
    });
  }

  return {
    root,
    body,
    arm: arms[0],
    animate(ms: number): void {
      if (!rig) return;
      const now = performance.now();
      if (strideAt >= 0 && now - strideAt < 200) {
        rig.pose("walk", (stridePhase / (2 * Math.PI)) * rig.duration("walk"));
      } else if (arms[0].rotation.x < -0.5) {
        // field-stage는 공격할 때 arm.rotation.x를 0 → -1.8 → 0으로 움직인다.
        const t = Math.min(1, (-arms[0].rotation.x - 0.5) / 1.3);
        rig.pose("attack", t * rig.duration("attack") * 0.6);
      } else {
        rig.pose("idle", ms / 1000);
      }
    },
    stride(phase: number): void {
      strideAt = performance.now();
      stridePhase = ((phase % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      if (rig) {
        rig.pose("walk", (stridePhase / (2 * Math.PI)) * rig.duration("walk"));
        return;
      }
      const swing = Math.sin(phase);
      legs[0].rotation.x = swing * 0.52;
      legs[1].rotation.x = -swing * 0.52;
      arms[0].rotation.x = -swing * 0.28;
      arms[1].rotation.x = swing * 0.4;
      body.position.y = Math.abs(swing) * 0.065;
      body.rotation.z = swing * 0.045;
      head.rotation.y = -swing * 0.065;
    },
    dispose(): void {
      disposed = true;
      rig?.dispose();
      meshes.forEach((g) => g.dispose());
      material.dispose();
    },
  };
}
