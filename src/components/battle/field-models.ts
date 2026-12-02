import * as T from "three";
import { makeSiegeCart } from "@/lib/siege-cart-model";
import { toonMaterial } from "@/lib/toon-lighting";
import type { AutoUnitKind } from "@/lib/auto-battle";

export interface Model {
  root: T.Group;
  body: T.Group;
  arm: T.Group;
  siegeLever?: T.Group;
}
export function fieldPainter(gradientMap: T.Texture) {
  const materials = new Map<number, T.MeshToonMaterial>();
  const box = new T.BoxGeometry();
  const ball = new T.IcosahedronGeometry(1, 1);
  const cone = new T.ConeGeometry(1, 1, 7);
  const cylinder = new T.CylinderGeometry(1, 1, 1, 10);
  const gem = new T.OctahedronGeometry();
  function material(color: number): T.MeshToonMaterial {
    let mat = materials.get(color);
    if (!mat) {
      mat = toonMaterial({ color, gradientMap });
      materials.set(color, mat);
    }
    return mat;
  }
  function shape(
    parent: T.Object3D,
    geo: T.BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ): T.Mesh {
    const mat = material(color);
    const mesh = new T.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    return mesh;
  }
  function soldier(kind: AutoUnitKind, enemy: boolean): Model {
    const root = new T.Group(),
      body = new T.Group(),
      arm = new T.Group();
    root.add(body);
    body.add(arm);
    const cloth = enemy
      ? 0xb34344
      : { lord: 0x146b75, infantry: 0x467791, archer: 0x438060, cavalry: 0x84552d, mage: 0xa3703e }[kind];
    const gold = 0xf5c979,
      dark = 0x182d39;
    for (const x of [-0.18, 0.18]) {
      shape(body, box, dark, x, 0.18, 0.05, 0.24, 0.32, 0.32);
      shape(body, ball, 0x282527, x, 0.09, 0.12, 0.16, 0.11, 0.2);
    }
    shape(body, cone, cloth, 0, 0.55, 0, 0.55, 0.77, 0.42);
    shape(body, ball, cloth, 0, 0.86, 0, 0.43, 0.43, 0.32);
    shape(body, cylinder, 0x583d33, 0, 0.66, 0, 0.41, 0.12, 0.32);
    shape(body, box, gold, 0, 0.69, 0.31, 0.12, 0.12, 0.06);
    shape(body, box, 0xf9deae, -0.03, 0.97, 0.28, 0.1, 0.39, 0.05).rotation.z = -0.57;
    shape(body, ball, 0xeab587, 0, 1.43, 0, 0.43, 0.43, 0.38);
    for (const x of [-0.145, 0.145]) {
      shape(body, ball, 0x231f28, x, 1.45, 0.353, 0.042, 0.06, 0.032);
      shape(body, box, dark, x, 1.54, 0.345, 0.1, 0.025, 0.035).rotation.z = x;
    }
    shape(body, ball, dark, 0, 1.72, -0.025, 0.43, 0.22, 0.37);
    shape(body, cylinder, dark, 0, 1.76, 0, 0.55, 0.06, 0.49);
    shape(body, cone, kind === "lord" ? 0x204954 : cloth, 0, 1.9, 0, 0.35, 0.36, 0.32);
    shape(body, ball, gold, 0, 1.78, 0.34, 0.08, 0.07, 0.04);
    for (const x of [-0.42, 0.42]) shape(body, ball, cloth, x, 0.99, 0, 0.21, 0.18, 0.21);
    arm.position.set(-0.43, 0.99, 0.03);
    shape(arm, ball, cloth, -0.02, -0.12, 0.1, 0.15, 0.2, 0.17);
    shape(arm, ball, 0xeab587, -0.04, -0.22, 0.23, 0.11, 0.12, 0.12);
    shape(body, ball, 0xeab587, 0.42, 0.75, 0.14, 0.13, 0.15, 0.13);
    if (kind === "mage") {
      const { cart, lever } = makeSiegeCart({ timber: material(0xa77243), iron: material(0x414b52), bronze: material(0xc99b57) }, box, cylinder);
      cart.position.set(0.42, 0, 0.42);
      cart.scale.setScalar(0.78);
      root.add(cart);
      shape(arm, box, 0x805331, -0.04, 0, 0.23, 0.065, 0.52, 0.08);
      shape(arm, box, 0x5b6569, -0.04, 0.26, 0.23, 0.25, 0.16, 0.17);
      shape(body, box, 0x705035, 0, 0.78, 0.29, 0.48, 0.42, 0.08);
      return { root, body, arm, siegeLever: lever };
    }
    if (kind === "cavalry") {
      shape(arm, cylinder, 0x825b39, -0.07, 0.09, 0.25, 0.043, 1.47, 0.043);
      shape(arm, gem, 0xdce5da, -0.07, 0.91, 0.25, 0.13, 0.26, 0.13);
    } else if (kind === "archer") {
      for (const dir of [-1, 1])
        shape(arm, box, 0xca9858, -0.07, dir * 0.22, 0.24, 0.07, 0.53, 0.08).rotation.x = dir * 0.49;
      shape(arm, box, 0xe6daad, -0.07, 0, 0.11, 0.016, 0.95, 0.016);
    } else {
      shape(arm, box, gold, -0.05, -0.05, 0.25, 0.29, 0.08, 0.12);
      shape(arm, gem, 0xd4e9eb, -0.05, 0.34, 0.25, 0.11, 0.47, 0.06);
      if (kind === "infantry") shape(body, ball, 0x99724b, 0.44, 0.83, 0.26, 0.25, 0.32, 0.11);
    }
    return { root, body, arm };
  }
  function animal(tier: number): Model {
    const root = new T.Group(),
      body = new T.Group(),
      arm = new T.Group();
    root.add(body);
    body.add(arm);
    const coat = tier === 3 ? 0xe79343 : tier === 2 ? 0x785641 : 0xa77553,
      cream = 0xf4ce99,
      dark = 0x352e32;
    shape(body, ball, coat, 0, 0.67, -0.1, 0.57, 0.51, 0.71);
    for (const x of [-0.32, 0.32])
      for (const z of [-0.48, 0.3]) shape(body, ball, dark, x, 0.25, z, 0.16, 0.25, 0.19);
    arm.position.set(0, 1, 0.39);
    shape(arm, ball, coat, 0, 0, 0, 0.52, 0.49, 0.47);
    for (const x of [-0.35, 0.35]) {
      shape(arm, tier === 1 ? cone : ball, coat, x, 0.35, 0.02, 0.17, 0.23, 0.15);
      shape(arm, ball, 0xd79b81, x, 0.36, 0.11, 0.09, 0.12, 0.055);
      shape(arm, ball, dark, x * 0.58, 0.05, 0.428, 0.053, 0.068, 0.045);
      shape(arm, ball, 0xfff1cf, x * 0.58 - 0.012, 0.072, 0.46, 0.018, 0.02, 0.015);
      if (tier === 1) shape(arm, cone, cream, x * 0.74, -0.09, 0.44, 0.08, 0.2, 0.07);
      if (tier === 3)
        for (const y of [0, 0.17]) shape(arm, box, dark, x, y, 0.3, 0.14, 0.045, 0.07).rotation.z = x;
    }
    shape(arm, ball, tier === 1 ? 0xcc9178 : cream, 0, -0.11, 0.42, 0.24, 0.16, 0.15);
    shape(arm, ball, dark, 0, -0.07, 0.54, 0.095, 0.06, 0.05);
    if (tier === 3) for (const z of [-0.6, -0.3, 0]) shape(body, ball, dark, 0, 1.05, z, 0.37, 0.073, 0.08);
    shape(body, ball, coat, 0, 0.76, -0.8, 0.11, 0.13, 0.31).rotation.x = 0.45;
    return { root, body, arm };
  }
  return {
    shape,
    box,
    ball,
    cone,
    cylinder,
    gem,
    soldier,
    animal,
    dispose(): void {
      for (const geo of [box, ball, cone, cylinder, gem]) geo.dispose();
      materials.forEach((mat) => mat.dispose());
    },
  };
}
