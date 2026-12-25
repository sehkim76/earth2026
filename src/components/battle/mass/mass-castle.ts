// 공성 전장의 성: 성 화면(city)의 건물·성벽 모델을 그대로 세운다.
// - 앞 성벽(전투 성벽 선)은 시뮬레이션 구간(8m × 9)마다 성벽 조각 하나씩 → 구간이 무너지면 그 조각만 숨긴다
// - 옆·뒤 성벽과 모서리 망루는 성 화면과 같은 72m × 72m 성곽 (부서지지 않는 배경)
// - 성 안 건물은 성 화면과 같은 자리에 레벨대로. Tripo 모델이 아직 없으면 절차 모델을 먼저 세우고, 받으면 바꾼다
// 정문 바로 뒤 경당·마구간 자리는 수비군이 서는 곳이라 비워 둔다.

import * as T from "three";
import { cityWallPieces, ensureCityGlb, ensureFortTower, fortTower, type WallPiece } from "@/components/city/city-glb";
import { buildGateDoor } from "@/components/city/gate-door";
import {
  buildChi,
  openWallToChi,
  buildLot,
  cornerYaw,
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
const WALK_Y: Record<1 | 2 | 3 | 4, number> = { 1: 2.45, 2: 2.6, 3: 3.7, 4: 4.6 };
/** 성 안에 세울 건물 (정문 바로 뒤 경당·마구간 자리는 수비군 자리라 뺀다) */
const LOT_KEYS: CityLotKey[] = ["keep", "academy", "storehouse", "camp", "mint", "forge", "tower", "sawmill", "quarry", "barracks", "range"];

/** 요새 망루의 폭(m) */
const FORT_TOWER_W = 18;

export class MassCastle {
  readonly group = new T.Group();
  /** 앞 성벽 구간별 Tripo 조각 (받기 전에는 비어 있다) */
  readonly front = new Map<number, T.Object3D[]>();
  /** 성벽 위 걷는 길 높이 (Tripo 성벽을 세운 뒤에 바뀐다) */
  walkY: number | null = null;
  private readonly mats: Mats;
  private readonly tex: SceneTextures;
  private readonly lots = new Map<CityLotKey, T.Object3D>();
  readonly tier: 1 | 2 | 3 | 4;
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
    this.tier = look.fort ? 3 : (Math.min(4, Math.max(1, tierOf(wallLevel))) as 1 | 2 | 3 | 4);
    // 성 화면의 정문 쪽 성벽(z1)을 전투 성벽 선에 맞춘다
    this.dz = wall.z - WALL.z1;
    for (const key of LOT_KEYS) this.placeLot(key);
    if (look.fort) {
      const pending = ensureFortTower();
      if (pending) void pending.then((ok) => ok && !this.disposed && this.placeFortTower());
      else this.placeFortTower();
    }
    if (cityWallPieces(this.tier)) this.buildWalls();
    else void ensureCityGlb("wall", this.tier)?.then((ok) => ok && !this.disposed && this.buildWalls());
  }

  /** 본관 자리에 요새의 큰 망루를 세운다 */
  private placeFortTower(): void {
    const source = fortTower();
    if (!source) return;
    const { model, size } = wallPieceClone(source);
    const tower = new T.Group();
    tower.add(model);
    tower.scale.setScalar(FORT_TOWER_W / Math.max(size.x, size.z));
    tower.position.set(LOTS.keep.x, 0, LOTS.keep.z + this.dz);
    this.group.add(tower);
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
    const walkDeck = new T.MeshLambertMaterial({ color: { 1: 0x8a6440, 2: 0xbf7d58, 3: 0x9c9585, 4: 0x9c9585 }[this.tier] });
    // 토성 조각은 size.t보다 얇고 위로 갈수록 좁아져, 윗면 안쪽 여장 밑에서 발판을 잇는다
    const backZ = frontZ - (this.tier === 2 ? 0.9 : size.t / 2);
    const deckDepth = backZ - (w.z + 0.7 - WALL_WALK);
    for (let k = 0; k < w.hp.length; k += 1) {
      const x = segmentCenter(w, k);
      const list: T.Object3D[] = [];
      if (k === w.gate) {
        const gate = place("gate", x, frontZ, (s) => new T.Vector3().setScalar(Math.min(size.gateW, w.segW * 1.4) / s.x), 0, -Math.PI / 2);
        // 성문 모델은 통로만 있어서 닫힌 문짝을 따로 세운다 (성문이 부서지면 함께 사라진다)
        gate.updateMatrixWorld(true);
        const door = buildGateDoor(this.tier, new T.Box3().setFromObject(gate).getSize(new T.Vector3()));
        door.position.set(x, 0, frontZ);
        this.group.add(door);
        list.push(gate, door);
      } else {
        const segment = place("segment", x, frontZ, segmentFit(w.segW), segFlip, segPreYaw);
        // 조각끼리 조금 겹치므로 이웃 조각도 함께 연다
        for (const c of w.chi) if (Math.abs(c - k) <= 1) openWallToChi(segment, this.tier, segmentCenter(w, c), w.z + 0.9);
        list.push(segment);
        // 얇은 성벽(목책 등)은 뒤에 수비군이 설 발판을 댄다
        if (deckDepth > 0.2) {
          // 원점을 바닥에 두어야 성벽이 무너질 때 함께 내려앉는다
          const deck = new T.Mesh(new T.BoxGeometry(w.segW, 0.25, deckDepth).translate(0, WALK_Y[this.tier] - 0.13, 0), walkDeck);
          deck.position.set(x, 0, backZ - deckDepth / 2);
          this.group.add(deck);
          list.push(deck);
        }
        if (w.chi.includes(k)) {
          const chi = buildChi(pieces.segment, this.tier, this.mats);
          chi.position.set(x, 0, w.z + 0.9);
          this.group.add(chi);
          list.push(chi);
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
      place("corner", x, z, (s) => new T.Vector3().setScalar(Math.min(size.corner / s.x, size.corner / s.z)), cornerYaw(this.tier, x, z - this.dz));
    }
    this.walkY = WALK_Y[this.tier];
    this.onWallsReady();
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
