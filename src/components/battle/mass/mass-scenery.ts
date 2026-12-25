// 전장 둘레의 배경: 들판·숲·고을·바닷가. 병사가 다니는 곳 바깥에만 세우고 전투 계산에는 쓰지 않는다.
// 종류마다 인스턴스 메시 하나라 그리기 호출은 몇 번만 늘어난다.

import * as T from "three";
import { BALL, BOX, buildRidge, CONE, CYLINDER, merge, part } from "@/components/battle/mass/mass-models";
import type { BattleTerrain } from "@/lib/mass-battle/terrain";
import { toonMaterial } from "@/lib/toon-lighting";

/** 하늘(안개)·땅 색 */
export const TERRAIN_COLORS: Readonly<Record<BattleTerrain, { sky: number; ground: number }>> = {
  field: { sky: 0xbfd8e6, ground: 0x86a95c },
  forest: { sky: 0xb4cbc8, ground: 0x64874a },
  town: { sky: 0xd3d8d6, ground: 0xb39c70 },
  coast: { sky: 0xb5dcec, ground: 0xdcc993 },
};

/** 배경이 시작되는 거리 (양옆은 1.2배): 병사가 많을수록 넓게 서므로 물린다 */
const edgeOf = (soldiers: number): number => Math.min(128, 74 + soldiers * 0.018);
/** 공성전에서 성곽이 차지하는 깊이 (앞 성벽에서 뒤로) */
const CASTLE_DEPTH = 88;

/** part()는 색을 한 번 더 어둡게 바꾸므로 적은 색 그대로 보이게 미리 밝힌다 */
const paint: typeof part = (geo, hex, ...at) => part(geo, new T.Color().setHex(hex, T.LinearSRGBColorSpace).getHex(), ...at);

interface Spot {
  x: number;
  z: number;
  yaw?: number;
  scale: number;
}

const cone = (): T.BufferGeometry => merge([
  paint(CYLINDER, 0x6b4a30, 0, 0.8, 0, 0.35, 1.8, 0.35),
  paint(CONE, 0x3f7a4a, 0, 3.4, 0, 2.4, 4, 2.4),
  paint(CONE, 0x4b8a52, 0, 5.6, 0, 1.7, 3.2, 1.7),
]);

const roundTree = (): T.BufferGeometry => merge([
  paint(CYLINDER, 0x6f4e33, 0, 1.2, 0, 0.35, 2.6, 0.35),
  paint(BALL, 0x6b9a45, 0, 4, 0, 2.3, 2.1, 2.3),
  paint(BALL, 0x7daa50, 0.9, 5, 0.5, 1.5, 1.4, 1.5),
]);

/** 바닷가 소나무: 굽은 줄기에 납작한 잎 */
const pine = (): T.BufferGeometry => merge([
  paint(CYLINDER, 0x7a4b34, 0.3, 2.4, 0, 0.3, 5, 0.3, 0, -0.14),
  paint(BALL, 0x3c6e48, 0.8, 5.4, 0, 2.6, 0.9, 2.2),
  paint(BALL, 0x47804f, -0.6, 4.3, 0.4, 1.7, 0.7, 1.5),
]);

const mountain = (): T.BufferGeometry => merge([
  paint(CONE, 0x4d7350, 0, 14, 0, 34, 28, 26),
  paint(CONE, 0x587f56, 22, 9, 6, 24, 18, 20),
  paint(CONE, 0x456a4b, -21, 10, 3, 25, 20, 21),
]);

/** 맞배지붕 집 (기와집·초가집) */
const house = (roof: number, wall: number): T.BufferGeometry => {
  const slope = Math.atan2(2, 3.4);
  return merge([
    paint(BOX, 0x8b8577, 0, 0.2, 0, 8.4, 0.4, 5.6),
    paint(BOX, wall, 0, 1.7, 0, 7.6, 2.8, 4.8),
    paint(BOX, 0x5a3b27, 0, 1.4, 2.42, 1.5, 2.2, 0.1),
    paint(BOX, roof, 0, 3.9, 1.65, 9.4, 0.4, 4.1, slope),
    paint(BOX, roof, 0, 3.9, -1.65, 9.4, 0.4, 4.1, -slope),
    paint(BOX, 0x4a443c, 0, 5, 0, 9.5, 0.4, 0.5),
  ]);
};

/** 익은 논과 논두렁 */
const paddy = (crop: number): T.BufferGeometry => merge([
  paint(BOX, 0x9a8656, 0, 0.1, 0, 25, 0.2, 17),
  paint(BOX, crop, 0, 0.25, 0, 23.4, 0.3, 15.4),
]);

const boat = (): T.BufferGeometry => merge([
  paint(BOX, 0x7a5335, 0, 0.6, 0, 9, 1.2, 3),
  paint(BOX, 0x8f6441, 5, 1.1, 0, 2, 1.2, 2.2, 0, 0.4),
  paint(CYLINDER, 0x5e4029, 0, 4.5, 0, 0.15, 8, 0.15),
  paint(BOX, 0xe6d9b8, 0, 5, 0.2, 4.4, 5, 0.1),
]);

/** 전장 둘레에 고르게 흩어 놓는다. keep이 거짓인 자리는 비운다. */
function ring(n: number, from: number, depth: number, scale: number, keep: (x: number, z: number) => boolean = () => true, shift = 0): Spot[] {
  const out: Spot[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = ((i + shift) / n) * Math.PI * 2;
    const r = from + ((i * 37) % 41) / 41 * depth;
    const x = Math.cos(a) * r * 1.2, z = Math.sin(a) * r;
    if (keep(x, z)) out.push({ x, z, yaw: i * 2.4, scale: scale * (0.8 + ((i * 13) % 7) / 12) });
  }
  return out;
}

/** 땅 무늬: 납작한 얼룩과 낮은 풀·돌 (병사가 밟고 지나간다) */
const GROUND: Readonly<Record<BattleTerrain, { patch: number; tuft: number; tufts: number }>> = {
  field: { patch: 0x95b566, tuft: 0x6f9446, tufts: 260 },
  forest: { patch: 0x55753f, tuft: 0x3f6636, tufts: 420 },
  town: { patch: 0xa58d62, tuft: 0x8d8a63, tufts: 90 },
  coast: { patch: 0xe8d8a8, tuft: 0x9aa262, tufts: 110 },
};

function buildGround(terrain: BattleTerrain, gradient: T.Texture, edge: number): T.Object3D[] {
  const { patch, tuft, tufts } = GROUND[terrain];
  const o = new T.Object3D();
  const scatter = (geo: T.BufferGeometry, hex: number, n: number, y: number, size: (i: number) => [number, number, number]): T.InstancedMesh => {
    const mesh = new T.InstancedMesh(geo, toonMaterial({ color: hex, gradientMap: gradient }), n);
    for (let i = 0; i < n; i += 1) {
      // 황금각으로 고르게 흩는다
      const r = Math.sqrt((i + 0.5) / n) * edge, a = i * 2.39996;
      o.position.set(Math.cos(a) * r * 1.2, y, Math.sin(a) * r);
      o.rotation.y = i * 1.7;
      o.scale.set(...size(i));
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    }
    mesh.computeBoundingSphere();
    return mesh;
  };
  const disc = new T.CircleGeometry(1, 9);
  disc.rotateX(-Math.PI / 2);
  return [
    scatter(disc, patch, 70, 0.012, (i) => [5 + (i * 7) % 8, 1, 3 + (i * 5) % 5]),
    scatter(new T.ConeGeometry(0.35, 0.6, 5), tuft, tufts, 0.2, (i) => [1 + (i % 3) * 0.4, 0.8 + (i % 4) * 0.25, 1 + (i % 2) * 0.5]),
  ];
}

export function buildTerrainScenery(terrain: BattleTerrain, material: T.Material, gradient: T.Texture, soldiers: number, wall: { z: number; half: number } | null): T.Group {
  const EDGE = edgeOf(soldiers);
  const group = new T.Group();
  group.add(...buildGround(terrain, gradient, EDGE));
  const inCastle = (s: Spot): boolean => !!wall && Math.abs(s.x) < wall.half + 14 && s.z < wall.z + 12 && s.z > wall.z - CASTLE_DEPTH;
  const put = (geo: T.BufferGeometry, all: Spot[]): void => {
    const spots = all.filter((s) => !inCastle(s));
    const mesh = new T.InstancedMesh(geo, material, spots.length);
    const o = new T.Object3D();
    spots.forEach((s, i) => {
      o.position.set(s.x, 0, s.z);
      o.rotation.y = s.yaw ?? 0;
      o.scale.setScalar(s.scale);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    });
    mesh.computeBoundingSphere();
    group.add(mesh);
  };
  /** 집은 전장을 바라본다 */
  const facing = (spots: Spot[]): Spot[] => spots.map((s) => ({ ...s, yaw: Math.atan2(-s.x, -s.z) }));

  if (terrain === "forest") {
    put(cone(), ring(420, EDGE, 75, 1.25));
    put(roundTree(), ring(120, EDGE - 4, 60, 1.1, undefined, 0.5));
    put(mountain(), ring(14, EDGE + 95, 40, 1.5));
    put(buildRidge(), ring(16, EDGE - 2, 14, 0.7));
  } else if (terrain === "town") {
    put(house(0x4b5158, 0xe4d8bd), facing(ring(46, EDGE + 4, 60, 1.25)));
    put(house(0xc09a55, 0xcdb58a), facing(ring(38, EDGE + 2, 70, 1.1, undefined, 0.5)));
    put(roundTree(), ring(50, EDGE + 6, 60, 1.1, undefined, 0.3));
    put(mountain(), ring(7, EDGE + 120, 20, 1.1));
  } else if (terrain === "coast") {
    // 바다는 전장 뒤쪽(-z)과 왼쪽. 나머지 땅에는 소나무와 바위.
    const shore = wall ? Math.max(EDGE, CASTLE_DEPTH - wall.z) : EDGE;
    const land = (x: number, z: number): boolean => z > 12 - shore && x > 14 - EDGE * 1.2;
    const sea = new T.Mesh(new T.PlaneGeometry(1000, 1000), toonMaterial({ color: 0x3f93ad, gradientMap: gradient }));
    const foam = new T.Mesh(new T.PlaneGeometry(1000, 1000), toonMaterial({ color: 0xe9f3ee, gradientMap: gradient }));
    for (const [mesh, inset, y] of [[foam, 0, 0.04], [sea, 4, 0.08]] as const) {
      const back = mesh.clone();
      mesh.rotation.x = back.rotation.x = -Math.PI / 2;
      mesh.position.set(0, y, -shore - 500 - inset);
      back.position.set(-EDGE * 1.2 - 500 - inset, y, 0);
      group.add(mesh, back);
    }
    put(pine(), ring(150, EDGE, 60, 1.35, land));
    put(buildRidge(), [...ring(18, EDGE - 2, 16, 0.8, land), ...ring(9, EDGE + 14, 30, 1, (x, z) => !land(x, z))]);
    put(boat(), [{ x: -60, z: -shore - 28, yaw: 0.4, scale: 1.3 }, { x: 30, z: -shore - 50, yaw: -0.3, scale: 1.5 }, { x: -EDGE * 1.2 - 35, z: -40, yaw: 1.3, scale: 1.3 }]);
  } else {
    const paddies: Spot[] = [];
    for (let x = -260; x <= 260; x += 26)
      for (let z = -216; z <= 216; z += 18)
        if (Math.hypot(x / 1.2, z) > EDGE + 12 && Math.hypot(x / 1.2, z) < EDGE + 90) paddies.push({ x, z, scale: 1 });
    put(paddy(0xc9b04f), paddies.filter((_, i) => i % 3 !== 0));
    put(paddy(0x9db64e), paddies.filter((_, i) => i % 3 === 0));
    put(roundTree(), ring(60, EDGE - 4, 12, 1.1));
    put(house(0xc09a55, 0xcdb58a), facing(ring(9, EDGE + 2, 8, 1)));
    put(mountain(), ring(9, EDGE + 125, 20, 0.9));
  }
  return group;
}
