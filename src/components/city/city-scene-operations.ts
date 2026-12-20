import * as THREE from "three";

import { makeSiegeCart } from "@/lib/siege-cart-model";
import type { CityLotKey } from "@/components/city/city-scene-models";
import { bake, LOTS, type Mats } from "@/components/city/city-scene-models";
import { loadCityCharacter, type CityCharacter, type VillagerRig } from "@/components/city/villager-glb";

export interface CityOperation {
  group: THREE.Group;
  animate: (time: number) => void;
  dispose: () => void;
}

/** 건물별 Tripo 일꾼: 종류, 재생할 클립 낱말. 도구는 모델이 들고 있다. */
const WORKERS: Partial<Record<OperationKey, { kind: CityCharacter; clip: string }>> = {
  academy: { kind: "scholar", clip: "idle" },
  sawmill: { kind: "woodcutter", clip: "chop" },
  forge: { kind: "blacksmith", clip: "chop" },
  mint: { kind: "blacksmith", clip: "chop" },
  // 석공 모델은 큰 삿갓이 몸과 손을 덮어, 위에서 보면 무엇을 하는지 보이지 않는다
  quarry: { kind: "builder", clip: "chop" },
  storehouse: { kind: "farmer", clip: "walk" },
  camp: { kind: "farmer", clip: "walk" },
  barracks: { kind: "soldier", clip: "slash" },
  range: { kind: "archer", clip: "shoot" },
  gyeongdang: { kind: "archer", clip: "shoot" },
  tower: { kind: "woodcutter", clip: "chop" },
  stable: { kind: "child", clip: "walk" },
};
/** 작업 장면이 있는 자리. 성벽은 공성 장면이, 본관은 장면 없음. */
export type OperationKey = Exclude<CityLotKey, "wall" | "keep">;

/** 일꾼 키 (작업 공간 배율 1.35 안쪽 단위) */
const WORKER_HEIGHT = 1.7;
/** 카메라(+X+Z)에 옆모습을 보이는 방향. 앞에 놓인 책상·돌·모루가 일꾼을 가리지 않는다. */
const SIDE_ON = -Math.PI / 4;

/** 각 마당 앞 작업 공간. 좌표는 해당 건물의 원점 기준이다. */
export function createCityOperation(
  key: OperationKey,
  m: Mats,
  /** 발밑 원형 그림자 (Tripo 일꾼은 그림자 지도에서 빼서 깜빡임을 막는다) */
  addShadow?: (root: THREE.Object3D, size: number) => void,
): CityOperation {
  const group = new THREE.Group();
  const fixed = new THREE.Group();
  let animate: (time: number) => void;
  const block = (parent: THREE.Group, mat: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  const body = new THREE.Group();
  const arm = new THREE.Group();
  arm.position.set(0.28, 1.08, 0);
  const scholar = key === "academy";
  const coat = scholar ? m.lintel : m.bracket;
  block(body, coat, 0, 0.82, 0, 0.5, 0.68, 0.39);
  block(body, m.woodDark, 0, 0.63, 0, 0.51, 0.09, 0.4);
  block(body, m.mud, 0, 1.33, 0, 0.33, 0.35, 0.32);
  block(body, m.dark, 0, 1.56, 0, 0.45, 0.13, 0.41);
  if (scholar) block(body, m.dark, 0, 1.69, 0, 0.29, 0.2, 0.29);
  for (const side of [-1, 1]) block(body, m.plaster, side * 0.14, 0.25, 0, 0.19, 0.5, 0.22);
  block(body, coat, -0.28, 1, 0.17, 0.17, 0.18, 0.45);
  block(arm, coat, 0, 0, 0.18, 0.19, 0.2, 0.41);
  block(arm, m.mud, 0, -0.02, 0.42, 0.14, 0.15, 0.16);
  const actor = new THREE.Group();
  /** Tripo 일꾼이 직접 들고 있어서, 바꿔 넣을 때 숨기는 절차 소품 */
  const handProps: THREE.Object3D[] = [];
  /** 마구간: Tripo 말을 쓰면 상자 말의 들썩임을 끈다 */
  let glbHorse = false;
  const figure = bake(body);
  actor.add(figure, arm);
  group.add(actor);
  group.scale.setScalar(1.35);
  // 건물 모델은 단계마다 모양이 달라도 자리 깊이의 90% 안에 들어온다. 그 바깥에 서야 어느 단계에서도 묻히지 않는다.
  const yard = LOTS[key].d * 0.45 + 0.9;
  group.position.set(0, 0.05, yard);
  const bench = (): void => {
    block(fixed, m.plank, 0, 0.8, 0.9, 1.65, 0.13, 0.86);
    for (const side of [-1, 1]) block(fixed, m.woodDark, side * 0.62, 0.4, 0.9, 0.14, 0.8, 0.64);
  };
  const strike = (t: number): void => {
    const beat = (t * 0.85) % 1;
    arm.rotation.x = -1.55 * THREE.MathUtils.smoothstep(beat, 0, 0.65) * (1 - THREE.MathUtils.smoothstep(beat, 0.65, 0.82));
  };
  switch (key) {
    case "academy": {
      group.rotation.y = SIDE_ON;
      bench();
      block(fixed, m.plaster, 0.15, 0.90, 0.86, 0.92, 0.05, 0.65);
      for (let i = 0; i < 4; i++) block(fixed, m.iron, -0.12 + i * 0.105, 0.932, 0.84, 0.026, 0.01, 0.34);
      block(fixed, m.dark, 0.68, 0.91, 0.95, 0.23, 0.1, 0.2);
      block(arm, m.woodDark, 0, 0.15, 0.48, 0.065, 0.55, 0.065).rotation.x = -0.16;
      block(arm, m.dark, 0, -0.17, 0.52, 0.053, 0.13, 0.053);
      const leaf = new THREE.Group();
      leaf.position.set(0.03, 0.94, 0.86);
      block(leaf, m.plaster, 0.28, 0, 0, 0.56, 0.025, 0.62);
      for (const line of [0.16, 0.27, 0.38]) block(leaf, m.iron, line, 0.017, 0, 0.019, 0.01, 0.35);
      group.add(leaf);
      // 붓을 들어 벼루에 찍고 다시 원고 위에 몇 획을 긋는다.
      animate = (t) => {
        const dip = Math.max(0, Math.sin(t * 1.4)) ** 5;
        arm.position.set(0.16 + 0.4 * dip + 0.10 * Math.sin(t * 5.6), 1.14 + 0.08 * Math.sin(t * 2.8), 0.30 + 0.10 * Math.cos(t * 5.6));
        arm.rotation.z = 0.08 * Math.cos(t * 5.6);
        leaf.rotation.z = Math.PI * THREE.MathUtils.smoothstep((t / 4.5) % 1, 0.65, 0.96);
      };
      break;
    }
    case "sawmill": {
      group.rotation.y = SIDE_ON;
      fixed.position.z = 0.6; // 내려칠 때 숙인 몸이 작업대에 묻히지 않을 거리
      bench();
      block(fixed, m.trunk, 0, 1.0, 0.86, 1.8, 0.29, 0.31);
      block(arm, m.iron, 0, -0.02, 0.83, 0.08, 0.21, 1.0);
      for (let i = 0; i < 6; i++) block(arm, m.iron, 0, -0.15, 0.56 + i * 0.13, 0.08, 0.12, 0.12).rotation.x = 0.65;
      animate = (t) => { arm.position.z = Math.sin(t * 4) * 0.27; };
      break;
    }
    case "forge":
    case "quarry":
    case "mint": {
      group.rotation.y = SIDE_ON;
      fixed.position.z = 0.28; // 숙인 머리가 파묻히지 않을 거리
      if (key === "quarry") {
        const stone = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 0), m.stone);
        stone.position.set(0.5, 0.2, 0.72);
        stone.scale.set(1.1, 0.75, 0.9);
        fixed.add(stone);
      } else block(fixed, m.iron, 0.2, 0.43, 0.8, 0.92, 0.85, 0.65);
      if (key !== "quarry") block(fixed, key === "mint" ? m.gold : m.fire, 0.25, 0.88, 0.79, 0.36, 0.08, 0.25);
      block(arm, m.wood, 0, -0.01, 0.60, 0.09, 0.10, 0.55);
      block(arm, m.iron, 0, -0.06, 0.86, key === "quarry" ? 0.68 : 0.34, 0.21, 0.21);
      if (key === "mint") {
        for (let i = 0; i < 4; i++) block(fixed, m.gold, -0.47, 0.06 + 0.08 * i, 0.86, 0.36, 0.07, 0.32);
      }
      animate = strike;
      break;
    }
    case "storehouse":
    case "camp": {
      block(arm, m.plank, -0.26, -0.09, 0.55, 0.66, 0.45, 0.46);
      block(arm, m.hay, -0.26, -0.09, 0.56, 0.095, 0.47, 0.48);
      animate = (t) => {
        const step = t * 1.1;
        actor.position.set(1.35 * Math.sin(step), Math.abs(Math.sin(t * 5)) * 0.055, 0.32 * Math.cos(step));
        actor.rotation.y = Math.atan2(1.35 * Math.cos(step), -0.32 * Math.sin(step));
      };
      break;
    }
    case "barracks": {
      block(arm, m.woodDark, 0, 0.02, 0.67, 0.08, 0.08, 1.72);
      block(arm, m.iron, 0, 0.02, 1.57, 0.15, 0.11, 0.23);
      animate = (t) => {
        const thrust = Math.max(0, Math.sin(t * 3.6)) ** 2;
        arm.position.z = 0.39 * thrust;
        arm.rotation.x = -0.48 * (1 - thrust);
        actor.position.z = 0.22 * thrust;
      };
      break;
    }
    case "gyeongdang":
    case "range": {
      if (key === "range") {
        // 궁술장 모델 안쪽은 북·짚단·돌로 가득해 궁수가 묻힌다. 건물 앞마당(앞 가장자리 약 4.5 바깥)에
        // 세우고, 앞마당을 따라 왼쪽(-X)의 짚 과녁을 쏘게 한다.
        group.position.set(3.4, 0.05, 5.7);
        group.rotation.y = -Math.PI / 2;
        const target = new THREE.Group();
        block(target, m.woodDark, 0, 0.45, 0, 0.12, 0.9, 0.12);
        // 짚 과녁판: 짚 → 흰 테 → 붉은 과녁 순으로 궁수 쪽(-Z)에 겹친다
        ([[0.48, m.hay, 0], [0.32, m.plaster, -0.02], [0.15, m.red, -0.04]] as const).forEach(([r, mat, dz]) => {
          const disc = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.16, 16), mat);
          disc.rotation.x = Math.PI / 2;
          disc.position.set(0, 1.02, dz);
          target.add(disc);
        });
        target.position.set(-0.26, 0, 4.0);
        fixed.add(target);
      } else {
        // 선비(오른쪽)를 등지고 왼쪽(-X) 빈 땅으로 쏜다
        group.position.set(-2.4, 0.05, yard);
        group.rotation.y = -Math.PI / 2;
      }
      const bow = new THREE.CatmullRomCurve3([new THREE.Vector3(-0.28, 0.39, 0.43), new THREE.Vector3(-0.28, 0.99, 0.66), new THREE.Vector3(-0.28, 1.64, 0.43)]);
      const bowMesh = new THREE.Mesh(new THREE.TubeGeometry(bow, 8, 0.045, 5, false), m.woodDark);
      actor.add(bowMesh);
      handProps.push(bowMesh); // 궁수 모델은 제 활을 들고 있다
      const arrow = block(group, m.iron, -0.26, 1.02, 0.5, 0.055, 0.055, 0.68);
      animate = (t) => {
        const beat = (t * 0.55) % 1;
        arm.position.z = -0.27 * Math.sin(Math.PI * Math.min(1, beat / 0.7));
        // 궁술장은 과녁(4.0)에 꽂히는 거리, 경당은 예전 거리
        arrow.position.z = 0.68 + (key === "range" ? 3.2 : 3.65) * THREE.MathUtils.smoothstep(beat, 0.7, 0.91);
        arrow.visible = beat < 0.95;
      };
      break;
    }
    case "stable": {
      // 마구간 모델(1~4단계) 앞쪽에는 울타리·문·헛간이 있어, 말을 건물 오른쪽 빈 마당에서 돌린다.
      group.position.set(7.4, 0.08, 0.5);
      const horse = new THREE.Group();
      block(horse, m.horse, 0, 0.88, 0, 0.57, 0.57, 1.25);
      block(horse, m.horseDark, 0, 1.25, 0.53, 0.36, 0.7, 0.34).rotation.x = 0.27;
      block(horse, m.horse, 0, 1.55, 0.76, 0.33, 0.31, 0.55);
      for (const x of [-0.2, 0.2]) for (const z of [-0.42, 0.42]) block(horse, m.horseDark, x, 0.36, z, 0.14, 0.72, 0.15);
      actor.add(bake(horse));
      // 말과 기수가 함께 고삐를 잡고 앞뒤로 긴 타원을 돈다.
      figure.position.y = 0.74;
      arm.position.y += 0.74;
      const RX = 0.41;
      const RZ = 1.19;
      animate = (t) => {
        actor.position.set(RX * Math.sin(t), glbHorse ? 0 : Math.abs(Math.sin(t * 6)) * 0.10, RZ * Math.cos(t));
        actor.rotation.y = Math.atan2(RX * Math.cos(t), -RZ * Math.sin(t));
      };
      break;
    }
    case "tower": {
      group.rotation.y = Math.PI / 4; // 수레가 일꾼 앞을 가리지 않고 옆에 놓이게
      const { cart, lever } = makeSiegeCart({ timber: m.plank, iron: m.iron, bronze: m.copper });
      cart.position.set(-1.5, 0, 0.35);
      group.add(cart);
      const shot = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 0), m.stoneDark);
      group.add(shot);
      animate = (time) => {
        const cycle = (time / 2.6) % 1;
        const windup = THREE.MathUtils.smoothstep(cycle, 0, 0.48);
        const release = THREE.MathUtils.smoothstep(cycle, 0.48, 0.56);
        lever.rotation.x = -0.75 + 1.1 * windup - 1.1 * release;
        arm.rotation.x = -0.8 * (windup - release);
        const flight = THREE.MathUtils.clamp((cycle - 0.55) / 0.35, 0, 1);
        shot.position.set(-1.5, 1.02 - 0.75 * Math.sin(lever.rotation.x) + 1.35 * Math.sin(Math.PI * flight) - flight,
          0.35 + 0.75 * Math.cos(lever.rotation.x) + 1.35 * flight);
        shot.visible = cycle < 0.9;
      };
      break;
    }
  }
  const still = bake(fixed);
  still.position.copy(fixed.position);
  group.add(still);

  // Tripo 일꾼을 받으면 상자 인물(몸·팔)을 숨기고 같은 자리에서 클립을 돌린다.
  const rigs: VillagerRig[] = [];
  let released = false;
  let lastTime = -1;
  const worker = WORKERS[key];
  /** 받는 동안 숨겨 둔 기본 모델을 다시 보인다 (Tripo 모델을 못 받았을 때) */
  const reveal = (parts: THREE.Object3D[]): void => {
    for (const part of parts) part.visible = true;
  };
  let pickaxe: (() => void) | null = null;
  /** 두 손을 잇는 방향으로 곡괭이를 쥐여 준다. 돌려준 함수를 매 프레임 불러 손을 따라가게 한다. */
  const holdPickaxe = (body: THREE.Object3D): (() => void) | null => {
    const right = body.getObjectByName("mixamorigRightHand"), left = body.getObjectByName("mixamorigLeftHand");
    if (!right || !left) return null;
    const tool = new THREE.Group();
    block(tool, m.wood, 0, 0, 0.42, 0.075, 0.075, 1.0);
    block(tool, m.iron, 0, 0, 0.88, 0.13, 0.2, 0.14);
    for (const side of [-1, 1]) {
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.42, 6), m.iron);
      tip.position.set(0, side * 0.28, 0.84);
      tip.rotation.x = side > 0 ? -0.25 : Math.PI + 0.25;
      tool.add(tip);
    }
    group.add(tool);
    const at = new THREE.Vector3();
    return () => {
      group.updateWorldMatrix(true, true);
      tool.position.copy(group.worldToLocal(right.getWorldPosition(at)));
      tool.lookAt(left.getWorldPosition(at));
    };
  };
  const swap = (rig: VillagerRig | null, shadow: number, fallback: THREE.Object3D[], attach: (rig: VillagerRig) => void): void => {
    if (!rig) {
      reveal(fallback);
      return;
    }
    if (released) {
      rig.dispose();
      return;
    }
    rig.object.traverse((o) => {
      o.castShadow = false;
    });
    addShadow?.(rig.object, shadow);
    attach(rig);
    rigs.push(rig);
  };
  // 받는 동안 기본 인물을 숨겨서, 기본 인물이 잠깐 보였다가 바뀌지 않게 한다.
  if (worker) {
    const fallback = [figure, arm, ...handProps];
    for (const part of fallback) part.visible = false;
    void loadCityCharacter(worker.kind, WORKER_HEIGHT, worker.clip).then((rig) =>
      swap(rig, 0.95, fallback, (r) => {
        // 선비는 서안(앞 0.47~1.33) 뒤에서 한 뼘 떨어져 서서 원고를 내려다본다.
        if (key === "academy") r.object.position.set(0.1, 0, 0.15);
        // 마구간: 아이가 말 옆에서 고삐를 끌고 함께 걷는다.
        if (key === "stable") r.object.position.set(0.85, 0, 0.1);
        if (key === "quarry") pickaxe = holdPickaxe(r.object);
        if (key === "tower") r.object.rotation.y = -Math.PI / 2; // 수레 쪽(-X)을 보고 손질한다
        actor.add(r.object);
      }),
    );
  }
  if (key === "stable") {
    const boxHorse = actor.children.filter((child) => child !== figure && child !== arm);
    for (const part of boxHorse) part.visible = false;
    void loadCityCharacter("horse", 1.55, "walk").then((rig) =>
      swap(rig, 1.9, boxHorse, (r) => {
        glbHorse = true;
        actor.add(r.object);
      }),
    );
  }
  // 경당은 글과 활쏘기를 함께 익히는 곳: 궁수 옆에 서안을 두고 선비가 글공부를 한다.
  const root = new THREE.Group();
  root.add(group);
  if (key === "gyeongdang") {
    const study = new THREE.Group();
    study.position.set(0.9, 0.05, yard);
    study.rotation.y = SIDE_ON;
    study.scale.setScalar(1.35);
    const desk = new THREE.Group();
    block(desk, m.plank, 0, 0.8, 0.9, 1.65, 0.13, 0.86);
    for (const side of [-1, 1]) block(desk, m.woodDark, side * 0.62, 0.4, 0.9, 0.14, 0.8, 0.64);
    block(desk, m.plaster, 0.15, 0.9, 0.86, 0.92, 0.05, 0.65);
    for (let i = 0; i < 4; i++) block(desk, m.iron, -0.12 + i * 0.105, 0.932, 0.84, 0.026, 0.01, 0.34);
    block(desk, m.dark, 0.68, 0.91, 0.95, 0.23, 0.1, 0.2);
    study.add(bake(desk));
    root.add(study);
    void loadCityCharacter("scholar", WORKER_HEIGHT, "idle").then((rig) =>
      swap(rig, 0.95, [], (r) => {
        r.object.position.set(0.1, 0, 0.15);
        study.add(r.object);
      }),
    );
  }
  const baseAnimate = animate;
  return {
    group: root,
    animate(time) {
      baseAnimate(time);
      const dt = lastTime < 0 ? 0 : Math.min(0.05, Math.max(0, time - lastTime));
      lastTime = time;
      for (const rig of rigs) rig.update(dt);
      pickaxe?.();
    },
    dispose() {
      released = true;
      for (const rig of rigs) rig.dispose();
      rigs.length = 0;
    },
  };
}
