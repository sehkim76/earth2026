// 공성 전장의 성: 성 화면(city)의 건물·성벽 모델을 그대로 세운다.
// - 앞 성벽(전투 성벽 선)은 시뮬레이션 구간(8m × 9)마다 성벽 조각 하나씩 → 구간이 무너지면 그 조각만 숨긴다
// - 옆·뒤 성벽과 모서리 망루는 성 화면과 같은 72m × 72m 성곽 (부서지지 않는 배경)
// - 성 안 건물은 성 화면과 같은 자리에 레벨대로. Tripo 모델이 아직 없으면 절차 모델을 먼저 세우고, 받으면 바꾼다
// 정문 바로 뒤 경당·마구간 자리는 수비군이 서는 곳이라 비워 둔다.

import * as T from "three";
import { cityWallPieces, ensureCityGlb, type WallPiece } from "@/components/city/city-glb";
import {
  buildLot,
  createMaterials,
  LOTS,
  tierOf,
  WALL,
  WALL_GLB_SIZE,
  wallPieceClone,
  type CityLotKey,
  type Mats,
  type SceneTextures,
} from "@/components/city/city-scene-models";
import type { CastleLook } from "@/lib/mass-battle/armies";
import { segmentCenter, WALL_WALK, type MassWall } from "@/lib/mass-battle/sim";

/** 성벽 단계별 성가퀴 뒤 걷는 길 높이 (수비 궁병이 서는 높이) */
/** 단계별 성문 모델의 아치 크기 (성문 폭·높이 대비 비율) */
const GATE_ARCH: Record<1 | 2 | 3 | 4, [number, number]> = { 1: [0.36, 0.5], 2: [0.36, 0.5], 3: [0.36, 0.5], 4: [0.36, 0.5] };
const WALK_Y: Record<1 | 2 | 3 | 4, number> = { 1: 2.45, 2: 2.6, 3: 3.7, 4: 4.6 };
/** 성 안에 세울 건물 (정문 바로 뒤 경당·마구간 자리는 수비군 자리라 뺀다) */
const LOT_KEYS: CityLotKey[] = ["keep", "academy", "storehouse", "camp", "mint", "forge", "tower", "sawmill", "quarry", "barracks", "range"];

export class MassCastle {
  readonly group = new T.Group();
  /** 앞 성벽 구간별 Tripo 조각 (받기 전에는 비어 있다) */
  readonly front = new Map<number, T.Object3D[]>();
  /** 성벽 위 걷는 길 높이 (Tripo 성벽을 세운 뒤에 바뀐다) */
  walkY: number | null = null;
  private readonly mats: Mats;
  private readonly tex: SceneTextures;
  private readonly lots = new Map<CityLotKey, T.Object3D>();
  private readonly tier: 1 | 2 | 3 | 4;
  private readonly dz: number;
  private disposed = false;

  constructor(
    private readonly wall: MassWall,
    private readonly look: CastleLook,
    wallLevel: number,
    private readonly onWallsReady: () => void,
  ) {
    const made = createMaterials();
    this.mats = made.mats;
    this.tex = made.tex;
    this.tier = Math.min(4, Math.max(1, tierOf(wallLevel))) as 1 | 2 | 3 | 4;
    // 성 화면의 정문 쪽 성벽(z1)을 전투 성벽 선에 맞춘다
    this.dz = wall.z - WALL.z1;
    for (const key of LOT_KEYS) this.placeLot(key);
    if (cityWallPieces(this.tier)) this.buildWalls();
    else void ensureCityGlb("wall", this.tier)?.then((ok) => ok && !this.disposed && this.buildWalls());
  }

  private placeLot(key: CityLotKey): void {
    const level = Math.max(0, Math.floor(this.look.buildings[key as keyof CastleLook["buildings"]] ?? 0));
    if (level <= 0) return;
    // 성 화면 모델(Tripo)을 아직 받지 않았으면 받은 뒤에 세운다 (예전 절차 모델은 보이지 않게)
    const pending = ensureCityGlb(key, tierOf(level));
    if (pending) {
      void pending.then((ok) => ok && !this.disposed && this.placeLot(key));
      return;
    }
    const old = this.lots.get(key);
    if (old) this.group.remove(old);
    const lot = LOTS[key];
    const built = buildLot(key, level, false, this.mats);
    built.group.position.set(lot.x, 0, lot.z + this.dz);
    this.group.add(built.group);
    this.lots.set(key, built.group);
  }

  /** Tripo 성벽 조각으로 앞 성벽 구간·옆뒤 성곽·망루를 세운다 (성 화면 buildGlbWall과 같은 맞춤) */
  private buildWalls(): void {
    const pieces = cityWallPieces(this.tier);
    if (!pieces) return;
    const size = WALL_GLB_SIZE[this.tier];
    const w = this.wall;
    const segBox = new T.Box3().setFromObject(pieces.segment).getSize(new T.Vector3());
    const segPreYaw = segBox.z > segBox.x ? Math.PI / 2 : 0;
    // 대성 조각은 여장이 한쪽(-Z)에만 있어 바깥을 보도록 뒤집는다 (성 화면과 같게)
    const segFlip = this.tier === 4 ? Math.PI : 0;
    const place = (piece: WallPiece, x: number, z: number, fit: (s: T.Vector3) => T.Vector3, yaw: number, preYaw = 0): T.Object3D => {
      const { model, size: raw } = wallPieceClone(pieces[piece]);
      const inner = new T.Group();
      inner.add(model);
      inner.rotation.y = preYaw;
      const turned = Math.abs(Math.sin(preYaw)) > 0.5 ? new T.Vector3(raw.z, raw.y, raw.x) : raw.clone();
      const scaler = new T.Group();
      scaler.add(inner);
      scaler.scale.copy(fit(turned));
      const holder = new T.Group();
      holder.add(scaler);
      holder.position.set(x, 0, z);
      holder.rotation.y = yaw;
      this.group.add(holder);
      return holder;
    };
    const segmentFit = (len: number) => (s: T.Vector3): T.Vector3 => {
      const sy = size.h / s.y;
      return new T.Vector3((len * 1.08) / s.x, sy, Math.min(sy, size.t / s.z));
    };
    // 바깥 면이 전투 성벽 면(z + 0.9)에 오게 두께 절반만큼 안으로
    const frontZ = w.z + 0.9 - size.t / 2;
    const walkDeck = new T.MeshLambertMaterial({ color: this.tier === 1 ? 0x8a6440 : 0x9c9585 });
    const deckDepth = Math.max(0, WALL_WALK + 0.2 - size.t);
    for (let k = 0; k < w.hp.length; k += 1) {
      const x = segmentCenter(w, k);
      const list: T.Object3D[] = [];
      if (k === w.gate) {
        const gate = place("gate", x, frontZ, (s) => new T.Vector3().setScalar(Math.min(size.gateW, w.segW * 1.4) / s.x), 0, -Math.PI / 2);
        list.push(gate, this.buildGateDoor(gate));
      } else {
        list.push(place("segment", x, frontZ, segmentFit(w.segW), segFlip, segPreYaw));
        // 얇은 성벽(목책 등)은 뒤에 수비군이 설 발판을 댄다
        if (deckDepth > 0.2) {
          const deck = new T.Mesh(new T.BoxGeometry(w.segW, 0.25, deckDepth), walkDeck);
          deck.position.set(x, WALK_Y[this.tier] - 0.13, w.z + 0.9 - size.t - deckDepth / 2);
          this.group.add(deck);
          list.push(deck);
        }
      }
      this.front.set(k, list);
    }
    // 옆·뒤 성곽 (부서지지 않는 배경): 성 화면 좌표를 dz만큼 옮긴다
    const half = size.corner / 2;
    const z0 = WALL.z0 + this.dz, z1 = WALL.z1 + this.dz;
    const runs: Array<[number, number, number, boolean, number]> = [
      [WALL.x0 + half, WALL.x1 - half, z0, true, Math.PI],
      [z0 + half, z1 - half, WALL.x0, false, -Math.PI / 2],
      [z0 + half, z1 - half, WALL.x1, false, Math.PI / 2],
    ];
    for (const [a, b, fixed, alongX, yaw] of runs) {
      const n = Math.max(1, Math.round((b - a) / (size.h * 2.4)));
      const len = (b - a) / n;
      for (let i = 0; i < n; i += 1) {
        const mid = a + len * (i + 0.5);
        place("segment", alongX ? mid : fixed, alongX ? fixed : mid, segmentFit(len), yaw + segFlip, segPreYaw);
      }
    }
    for (const [x, z] of [[WALL.x0, z0], [WALL.x1, z0], [WALL.x0, z1], [WALL.x1, z1]] as const) {
      place("corner", x, z, (s) => new T.Vector3().setScalar(Math.min(size.corner / s.x, size.corner / s.z)), Math.atan2(x, z - this.dz));
    }
    this.walkY = WALK_Y[this.tier];
    this.onWallsReady();
  }

  /**
   * 닫힌 성문 문짝: 성 화면 성문 모델은 아치가 뚫려 있어서, 전투에서는 아치 안을 두 짝 나무 문으로 막는다.
   * 성문이 부서지면 성문 조각과 함께 사라진다.
   */
  private buildGateDoor(gate: T.Object3D): T.Object3D {
    gate.updateMatrixWorld(true);
    const box = new T.Box3().setFromObject(gate);
    const size = box.getSize(new T.Vector3());
    const [rw, rh] = GATE_ARCH[this.tier];
    const w = size.x * rw, h = size.y * rh, d = size.z * 0.55;
    const door = new T.Group();
    door.position.set((box.min.x + box.max.x) / 2, 0, (box.min.z + box.max.z) / 2);
    const wood = new T.MeshLambertMaterial({ color: 0x6b4527 });
    const iron = new T.MeshLambertMaterial({ color: 0x3a3d42 });
    const stud = new T.MeshLambertMaterial({ color: 0xc9a24f });
    const add = (geo: T.BufferGeometry, mat: T.Material, x: number, y: number, z: number): void => {
      const m = new T.Mesh(geo, mat);
      m.position.set(x, y, z);
      door.add(m);
    };
    // 문짝 두 장 (가운데 틈) + 쇠띠 + 문고리 장식, 앞뒤 면 모두
    for (const sx of [-1, 1]) add(new T.BoxGeometry(w / 2 - 0.04, h, d), wood, (sx * w) / 4, h / 2, 0);
    for (const f of [0.22, 0.5, 0.78]) {
      for (const sz of [-1, 1]) add(new T.BoxGeometry(w, h * 0.05, 0.06), iron, 0, h * f, (sz * d) / 2);
    }
    for (const sz of [-1, 1]) {
      for (const sx of [-1, 1]) add(new T.CylinderGeometry(0.12, 0.12, 0.08, 10).rotateX(Math.PI / 2), stud, sx * 0.35, h * 0.45, (sz * (d + 0.08)) / 2);
    }
    this.group.add(door);
    return door;
  }

  dispose(): void {
    this.disposed = true;
    this.group.traverse((o) => {
      if (o instanceof T.Mesh && !o.userData.sharedAsset) o.geometry.dispose();
    });
    Object.values(this.mats).forEach((m) => m.dispose());
    this.tex.all.forEach((t) => t.dispose());
  }
}
