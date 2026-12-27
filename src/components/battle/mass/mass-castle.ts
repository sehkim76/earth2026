// 공성 전장의 성: 성 화면(city)의 건물·성벽 모델을 그대로 세운다.
// - 앞 성벽(전투 성벽 선)은 시뮬레이션 구간(8m × 9)마다 성벽 조각 하나씩 → 구간이 무너지면 그 조각만 숨긴다
// - 옆·뒤 성벽과 모서리 망루는 성 화면과 같은 72m × 72m 성곽 (부서지지 않는 배경)
// - 성 안 건물은 성 화면과 같은 자리에 레벨대로. Tripo 모델이 아직 없으면 절차 모델을 먼저 세우고, 받으면 바꾼다
// 정문 바로 뒤 경당·마구간 자리는 수비군이 서는 곳이라 비워 둔다.

import * as T from "three";
import { cityWallPieces, ensureCityGlb, ensureFortTower, ensureShips, ensureWagon, fortTower, shipModel, wagonModel, type WallPiece } from "@/components/city/city-glb";
import { buildGateDoor } from "@/components/city/gate-door";
import {
  buildChi,
  openWallToChi,
  buildLot,
  clipGeometry,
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
import { buildHarborDock, HARBOR_WATER_Y, shipSpot, type ShipSpotKey } from "@/components/city/harbor-dock";
import { buildStationYard, RAIL_TOP, RAIL_X } from "@/components/city/station-yard";
import type { CastleLook } from "@/lib/mass-battle/armies";
import { segmentCenter, WALL_WALK, type MassWall } from "@/lib/mass-battle/sim";
import { isBuiltIn, type Town } from "@/lib/city";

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
  /** 무너진 이웃 next 쪽에 드러나는 구간 seg의 속 (이웃이 무너졌을 때만 보인다) */
  readonly cores: Array<{ seg: number; next: number; mesh: T.Object3D }> = [];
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
    if (look.station) {
      const yard = buildStationYard(made.tex.gradient);
      yard.position.z = this.dz;
      this.group.add(yard);
      void ensureWagon().then((ok) => {
        const wagon = ok && !this.disposed ? wagonModel() : null;
        if (!wagon) return;
        wagon.position.set(RAIL_X, RAIL_TOP, this.dz);
        wagon.rotation.y = -Math.PI / 2;
        this.group.add(wagon);
      });
    }
    if (look.harbor) {
      const dock = buildHarborDock(made.tex.gradient);
      dock.position.z = this.dz;
      this.group.add(dock);
      void ensureShips(["fishing", "trade"]).then(() => !this.disposed && this.moorShips());
    }
    for (const key of LOT_KEYS) this.placeLot(key);
    if (look.fort) {
      const pending = ensureFortTower();
      if (pending) void pending.then((ok) => ok && !this.disposed && this.placeFortTower());
      else this.placeFortTower();
    }
    if (cityWallPieces(this.tier)) this.buildWalls();
    else void ensureCityGlb("wall", this.tier)?.then((ok) => ok && !this.disposed && this.buildWalls());
  }

  private get town(): Town | undefined {
    return this.look.harbor ? "harbor" : this.look.station ? "station" : undefined;
  }

  /** 부두 옆에 묶어 둔 장식 배 */
  private moorShips(): void {
    for (const [i, key] of (["ship-fishing", "ship-trade", "ship-war"] satisfies ShipSpotKey[]).entries()) {
      for (const side of [0, 1]) {
        const ship = shipModel((i + side) % 2 ? "trade" : "fishing");
        if (!ship) continue;
        const { x, z, turn } = shipSpot(key, side);
        ship.position.set(x, HARBOR_WATER_Y - 0.2, z + this.dz);
        ship.rotation.y = turn;
        this.group.add(ship);
      }
    }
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
    if (level <= 0 || (key !== "gyeongdang" && !isBuiltIn(key, this.town))) return;
    // 성 화면 모델(Tripo)을 아직 받지 않았으면 받은 뒤에 세운다 (예전 절차 모델은 보이지 않게)
    const pending = ensureCityGlb(key, tierOf(level), this.town);
    if (pending) {
      void pending.then((ok) => ok && !this.disposed && this.placeLot(key));
      return;
    }
    const old = this.lots.get(key);
    if (old) this.group.remove(old);
    const lot = LOTS[key];
    const built = buildLot(key, level, false, this.mats, 0, this.town);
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
    this.buildCores(deckDepth > 0.2 ? backZ - deckDepth : Infinity);
    // 옆·뒤 성곽 (부서지지 않는 배경): 성 화면 좌표를 dz만큼 옮긴다
    const half = size.corner / 2;
    const z0 = WALL.z0 + this.dz, z1 = WALL.z1 + this.dz;
    const runs: Array<[number, number, number, boolean, number]> = [
      [WALL.x0 + half, WALL.x1 - half, z0, true, Math.PI],
      [z0 + half, z1 - half, WALL.x0, false, -Math.PI / 2],
      // 항구는 선착장 쪽을 튼다
      ...(this.town ? [] : [[z0 + half, z1 - half, WALL.x1, false, Math.PI / 2] as [number, number, number, boolean, number]]),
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

  /**
   * 이웃 구간이 무너졌을 때 드러나는 끝. 성벽 조각은 겉면만 있고 양 끝이 뚫려 있어, 같은 조각을 잘라 만든 모양으로 막는다.
   * deckBack: 뒤에 댄 발판의 안쪽 끝 (발판 밑도 막는다)
   */
  private buildCores(deckBack: number): void {
    const w = this.wall;
    // 치에 여장을 열어 준 조각은 재질이 달라서 피한다
    const sample = [...this.front].find(([k]) => k !== w.gate && w.chi.every((c) => Math.abs(c - k) > 1));
    if (!sample) return;
    const wall = sample[1][0]!;
    wall.updateMatrixWorld(true);
    // 구간 가운데가 x = 0, 전투 성벽 선이 z = 0
    const toLocal = new T.Matrix4().makeTranslation(-segmentCenter(w, sample[0]), 0, -w.z);
    const sources: Array<{ geometry: T.BufferGeometry; matrix: T.Matrix4; material: T.Material }> = [];
    wall.traverse((o) => {
      if (o instanceof T.Mesh) sources.push({ geometry: o.geometry, matrix: toLocal.clone().multiply(o.matrixWorld), material: o.material });
    });
    const build = this.tier === 1 ? brokenFence : brokenFace;
    for (const side of [1, -1] as const) {
      const pieces = sources.flatMap(({ geometry, matrix, material }) =>
        build(geometry, matrix, side, WALK_Y[this.tier], deckBack - w.z).map((g) => ({ geometry: g, material })));
      for (const seg of this.front.keys()) {
        const next = seg + side;
        if (seg === w.gate || next < 0 || next >= w.hp.length) continue;
        const mesh = new T.Group();
        for (const p of pieces) mesh.add(new T.Mesh(p.geometry, p.material));
        mesh.position.set(segmentCenter(w, seg) + (side * w.segW) / 2, 0, w.z);
        mesh.visible = false;
        this.group.add(mesh);
        this.cores.push({ seg, next, mesh });
      }
    }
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

const axisPlane = (x: number, y: number, z: number, d: number): T.Plane => new T.Plane(new T.Vector3(x, y, z), d);
const noWarp = (): void => {};
/** 칸마다 정해진 0~1 값 */
const noise = (a: number, b: number): number => {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * 흙·돌 성벽의 부서진 끝 (x = 0이 이음매, side 쪽이 무너진 자리).
 * 성벽 가운데 토막으로 뚫린 끝을 두르고, 그 끝에는 성벽 바깥 면을 돌려 붙인다. 두 도형을 같은 식으로 울퉁불퉁하게 밀어 이음매가 맞는다.
 */
function brokenFace(source: T.BufferGeometry, matrix: T.Matrix4, side: 1 | -1, walk: number, deckBack: number): T.BufferGeometry[] {
  const LENGTH = 2.4, ROWS = 6, COLS = 12;
  const v = new T.Vector3();
  // 높이 줄마다 [안쪽, 바깥쪽] 면. 튀어나온 돌 하나에 끌려가지 않게 칸들의 가운데 값을 쓴다
  const grid = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => [Infinity, -Infinity] as [number, number]));
  const pos = source.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) {
    v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
    const cell = grid[Math.floor((v.y / walk) * ROWS)]?.[Math.floor((v.x / 6 + 0.5) * COLS)];
    if (!cell) continue;
    cell[0] = Math.min(cell[0], v.z);
    cell[1] = Math.max(cell[1], v.z);
  }
  const middle = (values: number[]): number => values.sort((p, q) => p - q)[values.length >> 1] ?? 0;
  const faces = grid.map((cells) => {
    const seen = cells.filter((c) => c[1] > c[0]);
    return [middle(seen.map((c) => c[0])), middle(seen.map((c) => c[1]))] as const;
  });
  const faceAt = (y: number, k: 0 | 1): number => {
    const f = Math.min(ROWS - 1, Math.max(0, (y / walk) * ROWS - 0.5)), i = Math.floor(f);
    return T.MathUtils.lerp(faces[i]![k], faces[Math.min(ROWS - 1, i + 1)]![k], f - i);
  };
  const backAt = (y: number): number => Math.min(deckBack, faceAt(y, 0));
  // 아래로 갈수록 더 튀어나와 비스듬히 무너진 모양
  const jag = (y: number, z: number): number => {
    const row = Math.floor(y / 0.6);
    return 0.35 + 0.7 * (1 - y / walk) + 0.4 * noise(row, Math.floor(z / 0.8 + (row % 2) / 2));
  };
  const top = walk + 0.08;

  const body = clipGeometry(source, matrix, [axisPlane(1, 0, 0, LENGTH / 2), axisPlane(-1, 0, 0, LENGTH / 2)], noWarp);
  const p = body.getAttribute("position"), n = body.getAttribute("normal");
  for (let i = 0; i < p.count; i += 1) {
    v.fromBufferAttribute(p, i);
    // 여장은 걷는 길 높이로 눌러 윗면을 막는다
    if (v.y > top) {
      v.y = top;
      n.setXYZ(i, 0, 1, 0);
    }
    const inner = faceAt(v.y, 0), center = (inner + faceAt(v.y, 1)) / 2;
    if (v.z < center) v.z = center + ((v.z - center) * (center - backAt(v.y))) / (center - inner);
    else v.z -= 0.04; // 원래 벽면과 겹쳐 깜빡이지 않게
    const toEnd = (side * v.x) / LENGTH + 0.5;
    v.x = side * ((toEnd - 1) * LENGTH + toEnd * jag(v.y, v.z));
    p.setXYZ(i, v.x, v.y, v.z);
  }

  const WIDE = 5;
  const end = clipGeometry(source, matrix, [axisPlane(1, 0, 0, WIDE / 2), axisPlane(-1, 0, 0, WIDE / 2), axisPlane(0, -1, 0, top), axisPlane(0, 0, 1, -(faceAt(walk / 2, 0) + faceAt(walk / 2, 1)) / 2)], noWarp);
  const q = end.getAttribute("position");
  for (let i = 0; i < q.count; i += 1) {
    v.fromBufferAttribute(q, i);
    const outer = faceAt(v.y, 1);
    const z = T.MathUtils.lerp(backAt(v.y), outer, 0.5 - (side * v.x) / WIDE);
    // 처마처럼 나온 띠는 눌러 단면 밖으로 튀어나오지 않게
    q.setXYZ(i, side * (Math.min(0.12, v.z - outer) + jag(v.y, z)), v.y, z);
  }
  end.computeVertexNormals();
  return [body, end];
}

/** 목책의 부서진 끝: 판자벽 토막을 이음매 밖으로 이어 붙이고, 판자마다 높이를 다르게 꺾는다. 발판 끝은 기둥으로 받친다. */
function brokenFence(source: T.BufferGeometry, matrix: T.Matrix4, side: 1 | -1, walk: number, deckBack: number): T.BufferGeometry[] {
  // 판자 17장이 구간 8m에 선다 (wood-wall.ts)
  const PLANK = 8 / 17, FROM = PLANK / 2, COUNT = 4;
  const v = new T.Vector3();
  const reach = FROM + PLANK * COUNT;
  const planks = clipGeometry(source, matrix, [axisPlane(side, 0, 0, -FROM), axisPlane(-side, 0, 0, reach), axisPlane(0, -1, 0, 3)], noWarp);
  const p = planks.getAttribute("position");
  for (let i = 0; i < p.count; i += 1) {
    v.fromBufferAttribute(p, i);
    const out = side * v.x - FROM;
    const plank = Math.min(COUNT - 1, Math.floor(out / PLANK));
    p.setXYZ(i, side * (out + 0.15), v.y * (0.85 - plank * 0.2 + 0.12 * noise(plank, side)), v.z);
  }
  planks.computeVertexNormals();
  const post = clipGeometry(source, matrix, [axisPlane(1, 0, 0, 0.21), axisPlane(-1, 0, 0, 0.21), axisPlane(0, -1, 0, 3)], noWarp);
  post.scale(1, (walk - 0.25) / 3, 1).translate(-side * 0.3, 0, deckBack + 0.35);
  // 목재 재질은 꼭짓점 색을 곱하는데, 자를 때 색이 빠지므로 판자 색으로 다시 칠한다
  const tint = new T.Color(0xc48b54);
  for (const g of [planks, post]) {
    const count = g.getAttribute("position").count;
    g.setAttribute("color", new T.Float32BufferAttribute(Array.from({ length: count }, () => [tint.r, tint.g, tint.b]).flat(), 3));
  }
  return [planks, post];
}
