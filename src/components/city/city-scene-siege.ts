import * as THREE from "three";
import { toonMaterial } from "@/lib/toon-lighting";

import { wallStage } from "@/lib/city";
import { KIND_INFANTRY } from "@/lib/mass-battle/sim";
import { buildFineSoldier, fineSoldierMaterial } from "@/components/battle/mass/mass-fine-models";
import type { CastleBurn } from "@/lib/castle-side";
import { LOTS, WALL, type CityLotKey } from "@/components/city/city-scene-models";

interface SiegeScene {
  group: THREE.Group;
  animate: (time: number) => void;
  dispose: () => void;
}

/** 성 안 사람 키에 맞춘 병사 크기 */
const SOLDIER_SCALE = 0.95;
/** 세워 든 창을 앞으로 겨눈 각도 */
const SPEAR_LEVEL = 1.3;

/** 불이 옮겨붙는 성 안 건물. 시작부터 있는 건물만 쓴다. */
const BURNING_LOTS: readonly CityLotKey[] = ["sawmill", "quarry", "storehouse", "camp", "forge", "keep"];

export interface SiegeSceneOptions {
  /** 성벽 위에서 싸우는 병사를 보인다 */
  fighting: boolean;
  /** 불길의 세기. 단계마다 성벽과 건물의 불이 두 곳씩 늘어난다 */
  burn: CastleBurn;
  wallLevel: number;
  /** 건물 높이. 아직 없는 건물이면 null */
  lotTop: (key: CityLotKey) => number | null;
}

export function createSiegeScene({ fighting, burn, wallLevel: level, lotTop }: SiegeSceneOptions, smokeTexture: THREE.Texture, gradientMap: THREE.Texture): SiegeScene {
  const group = new THREE.Group();
  const stage = wallStage(level);
  const deck = { palisade: 2.45, earth: 2.8, stone: WALL.h, grand: 4.8 }[stage];
  const boxGeometry = new THREE.BoxGeometry();
  const materials: THREE.Material[] = [];
  const paint = (color: number): THREE.MeshToonMaterial => {
    const material = toonMaterial({ color, gradientMap });
    materials.push(material);
    return material;
  };
  const wood = paint(0x66402c);
  const steel = paint(0xf3e2c3);
  const box = (
    parent: THREE.Object3D, material: THREE.Material,
    x: number, y: number, z: number, w: number, h: number, d: number,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(boxGeometry, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    return mesh;
  };
  // 대규모 전투와 같은 보병 모델 (색은 정점 색). 지키는 쪽은 파랑, 쳐들어온 쪽은 빨강.
  const soldierMaterial = fineSoldierMaterial(gradientMap);
  materials.push(soldierMaterial);
  const defenderMesh = buildFineSoldier(KIND_INFANTRY, false);
  const attackerMesh = buildFineSoldier(KIND_INFANTRY, true);
  const soldier = (mesh: typeof defenderMesh): { body: THREE.Group; arm: THREE.Mesh } => {
    const body = new THREE.Group();
    body.scale.setScalar(SOLDIER_SCALE);
    const arm = new THREE.Mesh(mesh.arm, soldierMaterial);
    arm.position.copy(mesh.armPivot);
    body.add(new THREE.Mesh(mesh.body, soldierMaterial), arm);
    group.add(body);
    return { body, arm };
  };

  const wallZ = WALL.z1;
  const positions = fighting ? [-26, -17, 16, 25] : [];
  const fighters = positions.map((x, i) => {
    const defender = soldier(defenderMesh);
    const attacker = soldier(attackerMesh);
    const climber = soldier(attackerMesh);
    if (stage === "palisade") {
      box(group, wood, x, deck - 0.15, wallZ - 0.9, 5, 0.24, 1.7);
      for (const offset of [-2, 2]) box(group, wood, x + offset, deck / 2, wallZ - 1.35, 0.22, deck, 0.22);
    }
    const topZ = wallZ + (stage === "palisade" ? 0.3 : 1.45);
    const reach = 3.3;
    const ladder = new THREE.Group();
    ladder.position.set(x + 0.8, 0, topZ + reach);
    ladder.rotation.x = -Math.atan2(reach, deck);
    group.add(ladder);
    const length = Math.hypot(deck, reach);
    for (const rail of [-0.48, 0.48]) box(ladder, wood, rail, length / 2, 0, 0.14, length, 0.14);
    for (let y = 0.36; y < length; y += 0.43) box(ladder, wood, 0, y, 0, 1.05, 0.12, 0.15);

    attacker.body.rotation.y = Math.PI;
    climber.body.rotation.y = Math.PI;
    return { x, phase: i * 1.7, defender, attacker, climber, topZ, reach };
  });
  const arrows = positions.map(() => box(group, steel, 0, 0, 0, 0.07, 0.07, 1.6));

  const fireHeight = deck + (stage === "earth" ? 0.9 : 0.35);
  const wallFires = [
    [-13, wallZ], [12, wallZ], [-29, wallZ], [29, wallZ], [WALL.x0, 27], [WALL.x0, -10],
  ].slice(0, burn * 2).map(([x, z]) => ({ x, z, height: (): number | null => fireHeight }));
  const lotFires = BURNING_LOTS.slice(0, burn * 2).map((key) => ({
    x: LOTS[key].x + LOTS[key].w * 0.12,
    z: LOTS[key].z + LOTS[key].d * 0.3,
    height: (): number | null => {
      const top = lotTop(key);
      return top === null ? null : top * 0.55;
    },
  }));
  const fires = [...wallFires, ...lotFires].map(({ x, z, height }, i) => {
    const flames = [0xff4911, 0xffa321, 0xffe59a].map((color, layer) => {
      const material = new THREE.SpriteMaterial({
        map: smokeTexture, color, blending: THREE.AdditiveBlending, opacity: 0.88,
        depthWrite: false, toneMapped: false,
      });
      materials.push(material);
      const sprite = new THREE.Sprite(material);
      sprite.position.z = z + 0.3 + layer * 0.18;
      group.add(sprite);
      return sprite;
    });
    const smoke = Array.from({ length: 5 }, () => {
      const material = new THREE.SpriteMaterial({ map: smokeTexture, color: 0x292123, depthWrite: false, opacity: 0 });
      materials.push(material);
      const sprite = new THREE.Sprite(material);
      group.add(sprite);
      return sprite;
    });
    const light = new THREE.PointLight(0xff6524, 35, 13);
    light.position.set(x, fireHeight + 1.3, z + 1);
    if (i < Math.min(4, wallFires.length)) group.add(light);
    return { x, z, height, phase: i * 2.1, flames, smoke, light };
  });

  return {
    group,
    animate(time) {
      for (const [i, { x, phase, defender, attacker, climber, topZ, reach }] of fighters.entries()) {
        const t = time + phase;
        const thrust = Math.pow(Math.max(0, Math.sin(t * 4)), 3);
        defender.body.position.set(x + Math.sin(t * 2) * 0.65, deck, wallZ - 0.75 + thrust * 0.55);
        defender.body.rotation.y = Math.sin(t * 2) * 0.22;
        defender.arm.position.z = defenderMesh.armPivot.z + thrust * 0.6;
        defender.arm.rotation.x = SPEAR_LEVEL + thrust * 0.25;

        const climb = 0.1 + (0.5 - 0.5 * Math.cos(t * 1.4)) * 0.9;
        attacker.body.position.set(x + 0.8 + Math.sin(t * 2.6) * 0.5, deck, topZ - 0.2);
        attacker.arm.position.z = attackerMesh.armPivot.z + (1 - thrust) * 0.5;
        attacker.arm.rotation.x = SPEAR_LEVEL;
        climber.body.position.set(x + 0.8, deck * climb, topZ + reach * (1 - climb) + 0.27);
        climber.body.rotation.z = Math.sin(t * 8) * 0.09;
        climber.arm.rotation.x = 0.3 + Math.sin(t * 8) * 0.2;

        const flight = (t * 0.7) % 1;
        const direction = i % 2 === 0 ? 1 : -1;
        arrows[i].position.set(x - 1, deck + 1.5 + 16 * flight * (1 - flight), wallZ + (direction > 0 ? flight : 1 - flight) * 14);
        arrows[i].rotation.x = -Math.atan2(16 * (1 - 2 * flight), direction * 14);
      }
      for (const { x, z, height, phase, flames, smoke, light } of fires) {
        const base = height();
        for (const sprite of [...flames, ...smoke]) sprite.visible = base !== null;
        if (base === null) continue;
        for (const [i, sprite] of flames.entries()) {
          const t = time * (7 + i) + phase;
          const flicker = Math.sin(t) * 0.5 + Math.sin(t * 2.3) * 0.25;
          sprite.position.x = x + Math.sin(t * 0.6) * 0.45;
          sprite.position.y = base + 0.85 - i * 0.19 + flicker * 0.38;
          sprite.scale.set(3.6 - i * 0.82, (5.1 - i * 1.1) * (1 + flicker * 0.28), 1);
          sprite.material.rotation = Math.sin(t) * 0.18;
        }
        for (const [i, sprite] of smoke.entries()) {
          const p = (time * 0.23 + i / smoke.length + phase) % 1;
          sprite.position.set(x + p * 5 + Math.sin(p * 10 + phase) * p, base + 2 + p * 13, z - p * 2);
          sprite.scale.setScalar(2.7 + p * 7);
          sprite.material.opacity = Math.sin(p * Math.PI) * 0.54;
        }
        light.intensity = 32 + Math.sin(time * 12 + phase) * 12;
      }
    },
    dispose() {
      group.removeFromParent();
      boxGeometry.dispose();
      for (const mesh of [defenderMesh, attackerMesh]) {
        mesh.body.dispose();
        mesh.arm.dispose();
      }
      for (const material of materials) material.dispose();
    },
  };
}
