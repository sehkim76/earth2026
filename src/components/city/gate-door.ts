// 성문 문짝: Tripo 성문 모델은 문짝을 지운 통로만 남아 있어서, 성 화면(내정)과 공성전 모두 여기서 닫힌 문을 그린다.
// 문 크기는 단계별 성문 모델의 통로(아치) 크기에 맞춘 비율이다.

import * as THREE from "three";

interface DoorSpec {
  /** 문 폭 / 성문 폭 */
  w: number;
  /** 문 높이(꼭대기) / 성문 높이 */
  h: number;
  /** 문이 설 깊이: 성문 두께 대비, 가운데 0 · 바깥 면 0.5 */
  z: number;
  /** 윗부분이 둥근 아치 문 */
  arch: boolean;
}

const SPEC: Record<1 | 2 | 3 | 4, DoorSpec> = {
  1: { w: 0.325, h: 0.475, z: 0, arch: false },
  // 2단계 성문 모델은 통로가 막혀 있어 바깥 면에 문을 붙인다
  2: { w: 0.24, h: 0.36, z: 0.5, arch: true },
  3: { w: 0.3, h: 0.43, z: 0, arch: true },
  4: { w: 0.2, h: 0.4, z: 0, arch: true },
};

const WOOD = new THREE.MeshLambertMaterial({ color: 0x6b4527 });
const GROOVE = new THREE.MeshLambertMaterial({ color: 0x3f2716 });
const IRON = new THREE.MeshLambertMaterial({ color: 0x2f3236 });
const BRASS = new THREE.MeshLambertMaterial({ color: 0xc9a24f });

const templates = new Map<string, THREE.Group>();

/**
 * 닫힌 두 짝 나무 문 (판자 홈 · 쇠띠 · 문고리, 앞뒤 면 모두).
 * gate = 크기를 맞춘 성문 모델의 폭(x)·높이(y)·두께(z). 성문 바닥 가운데를 원점으로, 바깥이 +Z.
 * 도형·재질은 단계·크기별로 한 번만 만들어 공유한다 (sharedAsset이라 장면 정리 때 해제하지 않는다).
 */
export function buildGateDoor(tier: number, gate: THREE.Vector3): THREE.Group {
  const t = Math.min(4, Math.max(1, Math.round(tier))) as 1 | 2 | 3 | 4;
  const key = `${t}:${gate.x.toFixed(2)}:${gate.y.toFixed(2)}:${gate.z.toFixed(2)}`;
  let tpl = templates.get(key);
  if (!tpl) {
    tpl = makeDoor(SPEC[t], gate);
    templates.set(key, tpl);
  }
  const door = tpl.clone(true);
  door.traverse((o) => {
    o.userData.sharedAsset = true;
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return door;
}

function makeDoor(spec: DoorSpec, gate: THREE.Vector3): THREE.Group {
  const w = gate.x * spec.w;
  const h = gate.y * spec.h;
  const thick = Math.min(0.5, Math.max(0.25, gate.z * 0.06));
  // 아치 문은 문 높이의 62%까지 곧게 오르고 위는 반타원
  const spring = spec.arch ? h * 0.62 : h;
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, 0);
  shape.lineTo(w / 2, 0);
  shape.lineTo(w / 2, spring);
  if (spec.arch) shape.absellipse(0, spring, w / 2, h - spring, 0, Math.PI, false, 0);
  shape.lineTo(-w / 2, spring);
  shape.lineTo(-w / 2, 0);
  const slab = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, curveSegments: 16 });
  slab.translate(0, 0, -thick / 2);

  const door = new THREE.Group();
  door.add(new THREE.Mesh(slab, WOOD));
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number): void => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    door.add(m);
  };
  /** 아치 안에서 x 위치의 문 높이 */
  const topAt = (x: number): number => {
    if (!spec.arch) return h;
    const u = Math.min(1, Math.abs(x) / (w / 2));
    return spring + (h - spring) * Math.sqrt(Math.max(0, 1 - u * u));
  };
  for (const side of [-1, 1]) {
    const z = side * (thick / 2 + 0.02);
    // 가운데 두 짝 사이 틈 + 판자 홈
    const seamH = topAt(0) * 0.98;
    add(new THREE.BoxGeometry(Math.max(0.06, w * 0.015), seamH, 0.04), IRON, 0, seamH / 2, z);
    for (const f of [-0.33, -0.17, 0.17, 0.33]) {
      const x = f * w;
      const gh = topAt(x) * 0.96;
      add(new THREE.BoxGeometry(Math.max(0.03, w * 0.008), gh, 0.03), GROOVE, x, gh / 2, z);
    }
    // 쇠띠 (아치가 시작하는 높이 아래로만)
    for (const f of [0.18, 0.5, 0.82]) {
      const y = spring * f;
      add(new THREE.BoxGeometry(w * 0.96, Math.max(0.12, h * 0.045), 0.05), IRON, 0, y, z);
      // 쇠띠 못
      for (const fx of [-0.42, -0.25, -0.08, 0.08, 0.25, 0.42]) {
        add(new THREE.SphereGeometry(Math.max(0.05, w * 0.012), 6, 4), IRON, fx * w, y, z + side * 0.04);
      }
    }
    // 문고리 (두 짝에 하나씩)
    for (const sx of [-1, 1]) {
      const ring = new THREE.TorusGeometry(Math.max(0.12, w * 0.035), Math.max(0.03, w * 0.008), 6, 14);
      add(ring, BRASS, sx * w * 0.09, spring * 0.42, z + side * 0.05);
      add(new THREE.CylinderGeometry(w * 0.025, w * 0.025, 0.06, 10).rotateX(Math.PI / 2), BRASS, sx * w * 0.09, spring * 0.42 + w * 0.035, z + side * 0.03);
    }
  }
  door.position.z = gate.z * spec.z + (spec.z >= 0.5 ? thick / 2 : 0);
  const holder = new THREE.Group();
  holder.add(door);
  return holder;
}
