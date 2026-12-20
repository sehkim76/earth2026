// 1단계 나무 성벽(판자벽·성문·모서리 망루)을 코드로 만든다.
// Tripo 모델은 통나무 끝이 사방으로 튀어나와 보여서, 각재 기둥·세로 판자·난간 띠로 끝동이 드러나지 않게 짰다.
// 좌표는 다른 성벽 조각과 같다: 바닥이 y=0. 벽은 X 방향으로 길고 바깥이 +Z, 성문은 Tripo처럼 바깥이 +X.

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import type { WallPiece } from "@/components/city/city-glb";

/** 성벽 구간은 8% 겹쳐 놓이므로(buildGlbWall), 실제 이음매는 이 길이 양 끝에 온다. */
const SEGMENT_LENGTH = 8;
const SEGMENT_OVERLAP = 1.08;

const POST = 0xb87845;
const BEAM = 0xa3683a;
const PLANK = 0xd69d62;
const STONE = 0xc4bdb0;

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a * 16807) % 2147483647;
    return a / 2147483647;
  };
}

function texture(size: number, draw: (g: CanvasRenderingContext2D, r: () => number) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  if (g) draw(g, seeded(size + 11));
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

/** 세로 방향 결만 있는 옅은 무늬. 색은 정점 색으로 입힌다. */
function strandTexture(base: string, dark: string, light: string, count: number): THREE.CanvasTexture {
  return texture(128, (g, r) => {
    g.fillStyle = base;
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < count; i++) {
      g.strokeStyle = r() < 0.6 ? dark : light;
      g.globalAlpha = 0.2 + r() * 0.4;
      g.lineWidth = 0.8 + r() * 1.6;
      const x = r() * 128;
      g.beginPath();
      g.moveTo(x, 0);
      g.bezierCurveTo(x + (r() - 0.5) * 7, 40, x + (r() - 0.5) * 7, 88, x, 128);
      g.stroke();
    }
  });
}

type Axis = "x" | "y" | "z";

/** 같은 재질의 도형을 모아 한 번에 합친다 */
class WoodBuilder {
  private readonly wood: THREE.BufferGeometry[] = [];
  private readonly thatch: THREE.BufferGeometry[] = [];
  private readonly random = seeded(4127);

  /** 모서리를 살짝 굴린 목재. y는 바닥 높이, grain은 나뭇결 방향. */
  timber(w: number, h: number, d: number, x: number, y: number, z: number, color: number, grain: Axis, shade = 0.06): void {
    const geo = new RoundedBoxGeometry(w, h, d, 1, Math.min(0.06, w * 0.2, h * 0.2, d * 0.2));
    const tint = new THREE.Color(color).multiplyScalar(1 + (this.random() - 0.5) * 2 * shade);
    const pos = geo.getAttribute("position");
    const normal = geo.getAttribute("normal");
    const uv = geo.getAttribute("uv");
    const colors = new Float32Array(pos.count * 3);
    const offset = this.random() * 5;
    for (let i = 0; i < pos.count; i++) {
      const p = { x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) };
      const others = (["x", "y", "z"] as const).filter((axis) => axis !== grain);
      const facing = Math.abs(others[0] === "x" ? normal.getX(i) : normal.getY(i)) > 0.6;
      uv.setXY(i, offset + p[facing ? others[1] : others[0]] * 0.6, offset + p[grain] * 0.22);
      // 땅에 가까울수록 조금 어둡게 (습기 먹은 밑동)
      const up = y + p.y + h / 2;
      const ground = 0.78 + 0.22 * Math.min(1, up / 1.1);
      colors.set([tint.r * ground, tint.g * ground, tint.b * ground], i * 3);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.translate(x, y + h / 2, z);
    this.wood.push(geo);
  }

  /** 세로 판자를 촘촘히 세운 벽면. 윗선은 가지런하고 틈은 얇은 그늘로만 보인다. */
  planks(length: number, h: number, x: number, y: number, z: number, along: "x" | "z", thick = 0.16): void {
    const count = Math.max(2, Math.round(length / 0.46));
    const step = length / count;
    for (let i = 0; i < count; i++) {
      const at = -length / 2 + step * (i + 0.5);
      const depth = thick + this.random() * 0.04;
      if (along === "x") this.timber(step - 0.025, h, depth, x + at, y, z, PLANK, "y", 0.1);
      else this.timber(depth, h, step - 0.025, x, y, z + at, PLANK, "y", 0.1);
    }
  }

  /** 네모꼴 초가지붕: 처마가 도톰하고 세 겹으로 포갠 짚단이 꼭대기로 모인다. */
  thatchRoof(x: number, y: number, z: number, half: number, height: number): void {
    // [가로 비율, 높이 비율]: 아래(처마 밑)에서 꼭대기로
    const profile = [
      [0.1, 0.04], [0.9, 0], [0.98, 0.03], [1, 0.1], [0.96, 0.17], [0.72, 0.4],
      [0.75, 0.41], [0.74, 0.46], [0.46, 0.69], [0.49, 0.7], [0.48, 0.75], [0.2, 0.94], [0.1, 1], [0.001, 1.02],
    ].map(([r, h]) => new THREE.Vector2(r, h * height));
    const geo = new THREE.LatheGeometry(profile, 40);
    const pos = geo.getAttribute("position");
    const uv = geo.getAttribute("uv");
    const colors = new Float32Array(pos.count * 3);
    const dark = new THREE.Color(0xc79a4a);
    const light = new THREE.Color(0xf7d27c);
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const pz = pos.getZ(i);
      const r = Math.hypot(px, pz);
      const a = Math.atan2(pz, px);
      // 둥근 네모: 모서리로 갈수록 바깥으로 뻗는다
      const k = 1 / Math.pow(Math.pow(Math.abs(Math.cos(a)), 5) + Math.pow(Math.abs(Math.sin(a)), 5), 1 / 5);
      pos.setXYZ(i, px * k * half, pos.getY(i), pz * k * half);
      uv.setXY(i, uv.getX(i) * 8, pos.getY(i) * 0.5);
      const f = pos.getY(i) / height;
      const layer = f < 0.08 ? 0 : f < 0.4 ? (f - 0.08) / 0.32 : f < 0.69 ? (f - 0.4) / 0.29 : (f - 0.69) / 0.31;
      const c = dark.clone().lerp(light, r < 0.15 ? 0.6 : 0.35 + 0.65 * (1 - Math.min(1, layer)));
      colors.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    geo.translate(x, y, z);
    this.thatch.push(geo.toNonIndexed());
    geo.dispose();
  }

  build(mats: WoodMaterials): THREE.Group {
    const out = new THREE.Group();
    for (const [list, mat] of [[this.wood, mats.wood], [this.thatch, mats.thatch]] as const) {
      const merged = list.length ? mergeGeometries(list, false) : null;
      for (const g of list) g.dispose();
      if (merged) out.add(new THREE.Mesh(merged, mat));
    }
    return out;
  }
}

interface WoodMaterials {
  wood: THREE.Material;
  thatch: THREE.Material;
}

/** 판자벽 한 구간. 기둥은 이음매와 가운데에 서고, 윗동은 모두 덮개보 아래로 들어간다. */
function buildSegment(mats: WoodMaterials): THREE.Group {
  const b = new WoodBuilder();
  const full = SEGMENT_LENGTH * SEGMENT_OVERLAP;
  b.timber(SEGMENT_LENGTH, 0.3, 0.7, 0, 0, 0, STONE, "x");
  b.planks(SEGMENT_LENGTH, 2.8, 0, 0.25, 0, "x");
  for (const x of [-SEGMENT_LENGTH / 2, 0, SEGMENT_LENGTH / 2]) b.timber(0.42, 3.12, 0.5, x, 0, 0, POST, "y", 0);
  for (const y of [0.75, 2.15]) b.timber(SEGMENT_LENGTH, 0.24, 0.36, 0, y, 0, BEAM, "x", 0);
  b.timber(SEGMENT_LENGTH, 0.3, 0.8, 0, 3.1, 0, BEAM, "x", 0);
  // 겹치는 끝은 이웃 덮개보 속에 숨는다
  b.timber(full, 0.2, 0.6, 0, 3.15, 0, BEAM, "x", 0);
  return b.build(mats);
}

interface TowerSize {
  /** 몸채 폭의 절반 */
  half: number;
  /** 판자벽 높이 (그 위가 망루 마루) */
  deck: number;
  /** 처마 높이 */
  eave: number;
  roofHalf: number;
  roofH: number;
}

/** 네모 망루: 네 귀 기둥 + 판자벽 + 난간 두른 마루 + 초가지붕 */
function addTower(b: WoodBuilder, x: number, z: number, t: TowerSize): void {
  const { half, deck, eave } = t;
  const inner = half - 0.2;
  b.timber(half * 2, 0.4, half * 2, x, 0, z, STONE, "x");
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) b.timber(0.42, eave + 0.3, 0.42, x + sx * inner, 0, z + sz * inner, POST, "y");
  }
  const panel = inner * 2 - 0.3;
  for (const side of [-1, 1]) {
    b.planks(panel, deck - 0.3, x, 0.3, z + side * (inner - 0.02), "x");
    b.planks(panel, deck - 0.3, x + side * (inner - 0.02), 0.3, z, "z");
    // 가로 띠장은 기둥 사이에만 걸어 끝이 튀어나오지 않는다
    b.timber(panel, 0.26, 0.34, x, deck * 0.5, z + side * inner, BEAM, "x");
    b.timber(0.34, 0.26, panel, x + side * inner, deck * 0.5, z, BEAM, "z");
    // 난간
    b.planks(panel, 0.75, x, deck + 0.2, z + side * inner, "x", 0.12);
    b.planks(panel, 0.75, x + side * inner, deck + 0.2, z, "z", 0.12);
    b.timber(panel, 0.16, 0.3, x, deck + 0.92, z + side * inner, BEAM, "x");
    b.timber(0.3, 0.16, panel, x + side * inner, deck + 0.92, z, BEAM, "z");
    // 처마 도리
    b.timber(half * 2, 0.3, 0.3, x, eave, z + side * inner, BEAM, "x");
    b.timber(0.3, 0.3, half * 2 - 0.5, x + side * inner, eave, z, BEAM, "z");
  }
  b.timber(half * 2 + 0.16, 0.26, half * 2 + 0.16, x, deck, z, BEAM, "x");
  b.thatchRoof(x, eave + 0.15, z, t.roofHalf, t.roofH);
}

/** 성문: 망루 두 채 사이에 문틀과 난간 두른 다락. 문짝은 buildGateDoor가 따로 세운다. */
function buildGate(mats: WoodMaterials): THREE.Group {
  const b = new WoodBuilder();
  const tower: TowerSize = { half: 1.6, deck: 4.7, eave: 6.7, roofHalf: 2.1, roofH: 2 };
  for (const side of [-1, 1]) {
    addTower(b, side * 3.9, 0, tower);
    // 옆 성벽과 망루 사이를 메우는 판자
    b.timber(0.5, 3.4, 0.5, side * 5.7, 0, 0, POST, "y");
    b.timber(0.42, 4.2, 0.7, side * 2.1, 0, 0, POST, "y");
  }
  b.timber(4.7, 0.5, 0.95, 0, 4.2, 0, BEAM, "x");
  b.timber(4.7, 0.22, 2.2, 0, 4.7, 0, PLANK, "x");
  for (const side of [-1, 1]) {
    b.planks(4.6, 0.75, 0, 4.9, side * 1, "x", 0.12);
    b.timber(4.7, 0.18, 0.3, 0, 5.62, side * 1, BEAM, "x");
    b.timber(4.7, 0.3, 0.3, 0, 4.42, side * 0.95, BEAM, "x");
  }
  const gate = b.build(mats);
  gate.rotation.y = Math.PI / 2;
  const out = new THREE.Group();
  out.add(gate);
  return out;
}

function buildCorner(mats: WoodMaterials): THREE.Group {
  const b = new WoodBuilder();
  addTower(b, 0, 0, { half: 1.55, deck: 3.7, eave: 5.3, roofHalf: 1.7, roofH: 1.6 });
  return b.build(mats);
}

let cached: Record<WallPiece, THREE.Object3D> | null = null;

/** 나무 성벽 조각 원본(복제해서 쓸 것). 한 번 만들어 계속 쓴다. */
export function woodWallPieces(): Record<WallPiece, THREE.Object3D> {
  if (!cached) {
    const mats: WoodMaterials = {
      wood: new THREE.MeshStandardMaterial({ map: strandTexture("#f4eee6", "#a58a72", "#ffffff", 46), vertexColors: true, roughness: 0.9 }),
      thatch: new THREE.MeshStandardMaterial({ map: strandTexture("#f2ead8", "#a88c58", "#ffffff", 150), vertexColors: true, roughness: 1, side: THREE.DoubleSide }),
    };
    cached = { segment: buildSegment(mats), gate: buildGate(mats), corner: buildCorner(mats) };
  }
  return cached;
}
