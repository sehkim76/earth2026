// 성 안 3D 장면 엔진: 렌더러·카메라(비스듬한 내려다보기)·끌기/집기 확대·건물 고르기·이름표 위치·백성·연기.

import * as THREE from "three";
import { toonMaterial } from "@/lib/toon-lighting";

import { makeLord } from "@/components/battle/lord-model";
import type { CityPatrolMember } from "@/components/city/CityScene3D";
import { wallStage } from "@/lib/city";
import type { CityLotKey } from "@/components/city/city-scene-models";
import { ensureCityGlb } from "@/components/city/city-glb";
import { loadCityCharacter, loadVillager, type VillagerRig } from "@/components/city/villager-glb";
import {
  LOTS, PATROL_POSTS, WALL, buildFallbackProps, buildLot, buildPond, buildRoad, buildStaticWorld, createMaterials, decorSpots, tierOf,
  type CityPropKind, type LotDef, type Mats,
} from "@/components/city/city-scene-models";
import { buildCityProps, type CityPropSet } from "@/components/city/city-props";
import { cityItems, cityWalkPaths, layoutConflicts, swapLots, updatePlacement, type CityItem, type CityLayout } from "@/lib/city-layout";
import { createCityInterface } from "@/components/city/city-scene-interface";
import { createSiegeScene } from "@/components/city/city-scene-siege";

import { createCityOperation, type CityOperation } from "@/components/city/city-scene-operations";

export interface SceneLotState {
  key: CityLotKey;
  level: number;
  building: boolean;
  operating: boolean;
}

export interface CityWorldOptions {
  onPick: (key: CityLotKey) => void;
  /** 건물 이름표 요소 (엔진이 매 프레임 위치를 옮긴다) */
  patrolLabelFor: (id: string) => HTMLElement | null;
  labelFor: (key: CityLotKey) => HTMLElement | null;
  /** 배치 편집: 항목을 골랐다 (빈 땅이면 null) */
  onEditSelect: (id: string | null) => void;
  /** 배치 편집: 끌어다 놓았다 */
  onEditChange: (layout: CityLayout) => void;
  /** 배치 편집: 겹치는 자리라 되돌렸다 */
  onEditBlocked: () => void;
}

export type CityDistrict = "buildings" | "research" | "troops" | "workers";

const DISTRICT_LOTS = {
  research: "academy",
  troops: "barracks",
  workers: "camp",
} satisfies Record<Exclude<CityDistrict, "buildings">, CityLotKey>;

export interface CityWorld {
  setDistrict: (district: CityDistrict) => void;
  setSiege: (active: boolean, wallLevel: number) => void;
  setPatrol: (members: CityPatrolMember[], wallLevel: number) => void;
  setLots: (lots: SceneLotState[]) => void;
  setSelected: (key: CityLotKey | null) => void;
  setLayout: (layout: CityLayout) => void;
  setEditing: (editing: boolean, selectedId: string | null) => void;
  /** 그 건물로 카메라를 옮긴다 */
  focus: (key: CityLotKey) => void;
  dispose: () => void;
}

interface LotEntry {
  sig: string;
  group: THREE.Group;
  top: number;
  smoke: SmokePuff[];
  animated: THREE.Object3D[];
  operation: CityOperation | null;
  /** 공사장 Tripo 일꾼 */
  builders: VillagerRig[];
}

interface SmokePuff {
  sprite: THREE.Sprite;
  /** 건물 자리 기준 */
  origin: THREE.Vector3;
  phase: number;
}

interface Walker {
  obj: THREE.Group;
  arms: THREE.Group[];
  legs: THREE.Group[];
  path: Array<[number, number]>;
  lens: number[];
  total: number;
  s: number;
  dir: 1 | -1;
  speed: number;
  offset: number;
  /** Tripo 백성 모델을 받으면 채워진다 (그 뒤로는 팔다리 대신 걷기 클립을 돌린다). */
  rig?: VillagerRig;
}

const YAW = Math.PI / 4;
const PITCH = 0.9;
const FOV = 32;
const MIN_DIST = 30;
const MAX_DIST = 165;

function disposeTree(root: THREE.Object3D, keepMats: Set<THREE.Material>): void {
  root.traverse((o) => {
    // 캐시된 glb와 공유하는 도형·재질은 해제하지 않는다.
    if (o.userData.sharedAsset) return;
    if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) {
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mt of mats) if (!keepMats.has(mt)) mt.dispose();
    }
  });
}

function makeWalker(m: Mats, gradientMap: THREE.Texture, rnd: () => number, officer = false): Pick<Walker, "obj" | "arms" | "legs"> {
  const obj = new THREE.Group();
  const robes = [0xe9ddbf, 0xd6dfe3, 0xb3c1a3, 0xc9a297, 0xd6bc8c];
  const robe = toonMaterial({ gradientMap, color: officer ? 0x344f6c : robes[Math.floor(rnd() * robes.length)] });
  const skin = toonMaterial({ gradientMap, color: 0xdcae83 });
  const part = (
    parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  const body = part(obj, new THREE.CylinderGeometry(0.24, 0.30, 0.58, 8), robe, 0, 0.86, 0);
  body.scale.z = 0.77;
  body.castShadow = true;
  part(obj, new THREE.CylinderGeometry(0.277, 0.29, 0.06, 8), m.woodDark, 0, 0.66, 0).scale.z = 0.81;
  part(obj, new THREE.SphereGeometry(0.19, 9, 6), skin, 0, 1.28, 0.03).castShadow = true;
  part(obj, new THREE.CylinderGeometry(0.34, 0.35, 0.047, 12), m.dark, 0, 1.39, 0).castShadow = true;
  part(obj, new THREE.CylinderGeometry(0.11, 0.145, 0.22, 10), m.dark, 0, 1.5, 0);

  const arms: THREE.Group[] = [];
  const legs: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(side * 0.27, 1.05, 0);
    arm.rotation.z = side * 0.12;
    part(arm, new THREE.CylinderGeometry(0.095, 0.08, 0.34, 7), robe, 0, -0.15, 0);
    part(arm, new THREE.SphereGeometry(0.057, 6, 5), skin, 0, -0.34, 0);
    obj.add(arm);
    arms.push(arm);
    const leg = new THREE.Group();
    leg.position.set(side * 0.13, 0.65, 0);
    part(leg, new THREE.CylinderGeometry(0.102, 0.071, 0.50, 7), robe, 0, -0.24, 0);
    part(leg, new THREE.BoxGeometry(0.14, 0.11, 0.23), m.woodDark, 0, -0.56, 0.06);
    obj.add(leg);
    legs.push(leg);
  }
  if (officer) {
    part(obj, new THREE.CylinderGeometry(0.15, 0.16, 0.06, 12), m.red, 0, 1.44, 0);
    part(obj, new THREE.SphereGeometry(0.1, 8, 6), m.red, -0.09, 1.64, -0.04).scale.set(1.5, 0.4, 0.5);
    part(obj, new THREE.BoxGeometry(0.07, 0.62, 0.09), m.woodDark, -0.29, 0.64, -0.07).rotation.x = 0.55;
    part(obj, new THREE.BoxGeometry(0.15, 0.04, 0.12), m.gold, -0.29, 0.86, 0.06);
  } else if (rnd() < 0.45) {
    for (const side of [-1, 1]) {
      part(obj, new THREE.BoxGeometry(0.075, 0.85, 0.09), m.wood, side * 0.19, 0.88, -0.29).rotation.x = 0.12;
    }
    part(obj, new THREE.BoxGeometry(0.45, 0.1, 0.39), m.wood, 0, 1.02, -0.37);
    part(obj, new THREE.SphereGeometry(0.24, 8, 6), m.hay, 0, 1.21, -0.4).scale.set(1.05, 0.85, 0.85);
  }
  obj.scale.setScalar(1.28);
  return { obj, arms, legs };
}

export function createCityWorld(host: HTMLElement, opts: CityWorldOptions): CityWorld {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  const nativeRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(nativeRatio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  const canvas = renderer.domElement;
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.touchAction = "none";
  host.appendChild(canvas);

  const interfaceRoot = host.closest<HTMLElement>("[data-city-interface]");
  const cityInterface = interfaceRoot ? createCityInterface(host, interfaceRoot) : null;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xb9d3c6);
  scene.fog = new THREE.Fog(0xb9d3c6, 150, 330);

  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 900);

  const hemi = new THREE.HemisphereLight(0xe5eeff, 0xaa9c86, 0.95);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffefd7, 2.65);
  sun.position.set(52, 75, 40);
  sun.shadow.radius = 2;
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -62;
  sc.right = 62;
  sc.top = 62;
  sc.bottom = -62;
  sc.near = 10;
  sc.far = 220;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  sun.target.position.set(0, 0, 2);
  scene.add(sun, sun.target);

  const { mats, tex } = createMaterials();
  const sharedMats = new Set<THREE.Material>(Object.values(mats));

  // 캐릭터 그림자: 그림자 지도는 성능 때문에 몇 프레임에 한 번만 갱신해서, 걷는 캐릭터를 넣으면
  // 그림자가 뚝뚝 끊겨 깜빡인다. 캐릭터는 그림자 지도에서 빼고 발밑에 매 프레임 따라가는 원형 그림자를 단다.
  const blobCanvas = document.createElement("canvas");
  blobCanvas.width = blobCanvas.height = 64;
  const blobCtx = blobCanvas.getContext("2d");
  if (blobCtx) {
    const g = blobCtx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(35,28,20,0.7)");
    g.addColorStop(0.5, "rgba(35,28,20,0.5)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    blobCtx.fillStyle = g;
    blobCtx.fillRect(0, 0, 64, 64);
  }
  const blobMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(blobCanvas), transparent: true, depthWrite: false });
  const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  sharedMats.add(blobMat);
  const addBlobShadow = (root: THREE.Object3D, size: number): void => {
    const blob = new THREE.Mesh(blobGeo, blobMat);
    blob.scale.set(size, 1, size);
    blob.position.y = 0.04;
    blob.renderOrder = 1;
    blob.userData.blobShadow = true;
    blob.userData.sharedAsset = true;
    root.add(blob);
  };
  const noCastShadow = (root: THREE.Object3D): void => {
    root.traverse((o) => {
      o.castShadow = false;
    });
  };

  let disposed = false;
  const world = buildStaticWorld(mats);
  scene.add(world.group, world.flags);

  // ── 배치 ──
  let layout: CityLayout = {};
  let items = cityItems(layout);
  let itemById = new Map(items.map((item) => [item.id, item]));
  const lotAt = (key: CityLotKey): LotDef => (key === "wall" ? LOTS.wall : itemById.get(`lot:${key}`) ?? LOTS[key]);

  // 나무·석등·우물: Tripo 소품을 받는 동안은 비워 두고, 받으면 인스턴스로 세운다. 실패하면 기본 모델.
  interface PropSlot {
    set: CityPropSet | null;
    failed: boolean;
    fallback: THREE.Group | null;
  }
  const propSlots = new Map<CityPropKind, PropSlot>();
  const spotsOf = (kind: CityPropKind): ReturnType<typeof decorSpots>[CityPropKind] => [...(world.outside[kind] ?? []), ...decorSpots(items)[kind]];
  const placeProps = (kind: CityPropKind): void => {
    const slot = propSlots.get(kind);
    if (!slot) return;
    slot.set?.setSpots(spotsOf(kind));
    if (!slot.failed) return;
    if (slot.fallback) {
      world.group.remove(slot.fallback);
      disposeTree(slot.fallback, sharedMats);
    }
    slot.fallback = buildFallbackProps(mats, kind, spotsOf(kind));
    world.group.add(slot.fallback);
  };
  for (const kind of Object.keys(decorSpots(items)) as CityPropKind[]) {
    const slot: PropSlot = { set: null, failed: false, fallback: null };
    propSlots.set(kind, slot);
    void buildCityProps(kind, spotsOf(kind).length).then((props) => {
      if (disposed) return;
      slot.set = props;
      slot.failed = !props;
      if (props) world.group.add(props.group);
      placeProps(kind);
      renderer.shadowMap.needsUpdate = true;
    });
  }
  const pond = buildPond(mats);
  scene.add(pond);
  const roads = new Map<string, THREE.Mesh>();
  const flagMeshes: THREE.Object3D[] = [...world.flags.children];

  // ── 건물 자리 ──
  const lotRoot = new THREE.Group();
  scene.add(lotRoot);
  const lots = new Map<CityLotKey, LotEntry>();
  const pickRoot = new THREE.Group();
  // Raycasting uses the pick meshes directly. They need no draw calls.
  pickRoot.visible = false;
  scene.add(pickRoot);
  const pickMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
  const lotPicks = new Map<CityLotKey, THREE.Mesh>();
  for (const [key, lot] of Object.entries(LOTS) as Array<[CityLotKey, (typeof LOTS)[CityLotKey]]>) {
    if (key === "wall") continue;
    const pb = new THREE.Mesh(new THREE.BoxGeometry(lot.w * 0.9, 9, lot.d * 0.9), pickMat);
    pb.position.set(lot.x, 4.5, lot.z);
    pb.userData.key = key;
    pickRoot.add(pb);
    lotPicks.set(key, pb);
  }
  // 정문 표지
  const gatePick = new THREE.Mesh(new THREE.BoxGeometry(LOTS.wall.w * 0.9, 9, LOTS.wall.d * 0.9), pickMat);
  gatePick.position.set(LOTS.wall.x, 4.5, LOTS.wall.z);
  gatePick.userData.key = "wall";
  pickRoot.add(gatePick);

  // 정문 표지 외에도 실제 성곽의 네 면을 눌러 배치 창을 열 수 있다.
  for (const [x, z, width, depth] of [
    [0, WALL.z0, WALL.x1 - WALL.x0, WALL.t], [0, WALL.z1, WALL.x1 - WALL.x0, WALL.t],
    [WALL.x0, (WALL.z0 + WALL.z1) / 2, WALL.t, WALL.z1 - WALL.z0],
    [WALL.x1, (WALL.z0 + WALL.z1) / 2, WALL.t, WALL.z1 - WALL.z0],
  ]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(width, WALL.h, depth), pickMat);
    side.position.set(x, WALL.h / 2, z);
    side.userData.key = "wall";
    pickRoot.add(side);
  }

  const smokeMatBase = new THREE.SpriteMaterial({ map: tex.smoke, color: 0xdedad2, transparent: true, depthWrite: false, opacity: 0.6 });
  const makeSmoke = (origin: THREE.Vector3): SmokePuff[] => {
    const out: SmokePuff[] = [];
    for (let i = 0; i < 6; i++) {
      const sp = new THREE.Sprite(smokeMatBase.clone());
      sp.scale.setScalar(1);
      scene.add(sp);
      out.push({ sprite: sp, origin: origin.clone(), phase: i / 6 });
    }
    return out;
  };

  // 선택 고리
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0.85, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 64), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.12;
  ring.visible = false;
  scene.add(ring);
  let selected: CityLotKey | null = null;

  // ── 백성 ──
  const rnd = (() => {
    let a = 99;
    return () => {
      a = (a * 1103515245 + 12345) & 0x7fffffff;
      return a / 0x7fffffff;
    };
  })();
  const walkers: Walker[] = [];
  const walkerRoot = new THREE.Group();
  scene.add(walkerRoot);
  const routeOf = (path: Array<[number, number]>): Pick<Walker, "path" | "lens" | "total"> => {
    const lens = path.slice(1).map(([x, z], j) => Math.hypot(x - path[j]![0], z - path[j]![1]));
    return { path, lens, total: lens.reduce((sum, l) => sum + l, 0) };
  };
  let walkPaths = cityWalkPaths(items, layout);
  for (let i = 0; i < 16; i++) {
    const route = routeOf(walkPaths[i % walkPaths.length]!);
    const body = makeWalker(mats, tex.gradient, rnd);
    noCastShadow(body.obj);
    addBlobShadow(body.obj, 1.25);
    walkerRoot.add(body.obj);
    const walker: Walker = { ...body, ...route, s: rnd() * route.total, dir: rnd() < 0.5 ? 1 : -1, speed: 1.3 + rnd() * 0.9, offset: (rnd() - 0.5) * 2.2 };
    walkers.push(walker);
    // 기본 모델 키(약 1.6)에 맞춘 Tripo 백성으로 갈아 끼운다. obj 배율 1.28은 그대로 받는다.
    // 받는 동안은 숨겨서 기본 모델이 잠깐 보였다 바뀌지 않게 하고, 실패할 때만 기본 모델을 보인다.
    walker.obj.visible = false;
    void loadVillager(i, 1.65).then((rig) => {
      walker.obj.visible = true;
      if (!rig) return;
      if (disposed) {
        rig.dispose();
        return;
      }
      for (const child of [...walker.obj.children]) {
        if (child.userData.blobShadow) continue;
        walker.obj.remove(child);
        disposeTree(child, sharedMats);
      }
      noCastShadow(rig.object);
      walker.obj.add(rig.object);
      walker.rig = rig;
    });
  }

  interface Guard {
    root: THREE.Group;
    lordCharacter: CityPatrolMember["lordCharacter"];
    post: number;
    defending: boolean;
    stride: (phase: number) => void;
    animate: (ms: number) => void;
    dispose: () => void;
  }
  const guards = new Map<string, Guard>();
  let patrolDeck = 0;
  let patrolInset = 0;
  // 성벽 위 순찰 높이: 성벽을 지을 때 순찰 경로를 따라 위에서 아래로 재 둔 발밑 높이.
  // 목책은 말뚝 끝이 아니라 안쪽 발판 위를, 토성·석성·대성은 성벽 윗면 통로를 걷는다.
  // 성벽 가운데에서 안쪽으로 얼마나 들어와 걷는지: 목책은 안쪽 발판, 토성·석성은 윗면 가운데, 대성은 바깥 여장 안쪽 통로.
  const PATROL_INSET = { palisade: 1, earth: 0, stone: 0, grand: 0.35 } as const;
  const PATROL_REACH = 6.6;
  const PATROL_STEPS = 34;
  let patrolHeights: Array<Array<number | null>> | null = null;
  const patrolRay = new THREE.Raycaster();
  const rayFrom = new THREE.Vector3();
  const rayDown = new THREE.Vector3(0, -1, 0);
  const measurePatrol = (wall: THREE.Object3D, inset: number): void => {
    wall.updateMatrixWorld(true);
    patrolHeights = PATROL_POSTS.map((post) => {
      const across = -inset * (post.alongX ? 1 : Math.sign(post.x));
      const heights: Array<number | null> = [];
      for (let i = 0; i <= PATROL_STEPS; i++) {
        const along = -PATROL_REACH + (2 * PATROL_REACH * i) / PATROL_STEPS;
        rayFrom.set(post.x + (post.alongX ? along : across), 30, post.z + (post.alongX ? across : along));
        patrolRay.set(rayFrom, rayDown);
        const hit = patrolRay.intersectObject(wall, true).find((h) => !h.object.userData.blobShadow);
        heights.push(hit && hit.point.y > 1 ? hit.point.y : null);
      }
      return heights;
    });
  };
  const patrolHeightAt = (postIndex: number, along: number): number => {
    const row = patrolHeights?.[postIndex];
    if (!row) return patrolDeck;
    const f = THREE.MathUtils.clamp((along + PATROL_REACH) / (2 * PATROL_REACH), 0, 1) * PATROL_STEPS;
    const a = row[Math.floor(f)];
    const b = row[Math.ceil(f)];
    if (a === null || a === undefined || b === null || b === undefined) return a ?? b ?? patrolDeck;
    return a + (b - a) * (f - Math.floor(f));
  };

  // 정문 밖까지 이어지는 백성의 첫 경로는 제외하고 성 안의 도로만 걷는다.
  const streetRoutes = (): Array<{ path: THREE.Path; length: number }> => walkPaths.filter((points) => points.every(([x, z]) =>
    x > WALL.x0 && x < WALL.x1 && z > WALL.z0 && z < WALL.z1)).map((points) => {
    const path = new THREE.Path(points.map(([x, z]) => new THREE.Vector2(x, z)));
    return { path, length: path.getLength() };
  });
  let courtyardRoutes = streetRoutes();
  const streetPoint = new THREE.Vector2();
  const streetAhead = new THREE.Vector2();

  function createGuard(member: CityPatrolMember, post: number): Guard {
    if (member.lordCharacter) {
      const lord = makeLord(member.lordCharacter, tex.gradient);
      lord.root.scale.setScalar(1.2);
      noCastShadow(lord.root);
      addBlobShadow(lord.root, 1.6);
      return { ...lord, lordCharacter: member.lordCharacter, post, defending: member.defending };
    }
    const { obj, arms, legs } = makeWalker(mats, tex.gradient, rnd, true);
    obj.scale.setScalar(1.65);
    noCastShadow(obj);
    addBlobShadow(obj, 1.2);
    // Tripo 순찰병을 받으면 기본 병사를 갈아 끼운다. 기본 병사 키(약 1.6)에 맞춘다.
    let rig: VillagerRig | null = null;
    let released = false;
    let lastMs = 0;
    obj.visible = false; // 받는 동안 숨김 (실패하면 기본 병사)
    void loadCityCharacter("soldier", 1.65).then((loaded) => {
      obj.visible = true;
      if (!loaded) return;
      if (released) {
        loaded.dispose();
        return;
      }
      for (const child of [...obj.children]) {
        if (child.userData.blobShadow) continue;
        obj.remove(child);
        disposeTree(child, sharedMats);
      }
      noCastShadow(loaded.object);
      obj.add(loaded.object);
      rig = loaded;
    });
    return {
      root: obj, lordCharacter: undefined, post, defending: member.defending,
      animate(ms) {
        const dt = lastMs ? Math.min(0.05, (ms - lastMs) / 1000) : 0;
        lastMs = ms;
        if (rig && !reducedMotion.matches) rig.update(dt);
      },
      stride(phase) {
        if (rig) return;
        const step = Math.sin(phase) * 0.45;
        legs[0].rotation.x = arms[1].rotation.x = step;
        legs[1].rotation.x = arms[0].rotation.x = -step;
      },
      dispose() {
        released = true;
        rig?.dispose();
        disposeTree(obj, sharedMats);
      },
    };
  }

  // ── 카메라 조작 ──
  const cam = { tx: 0, tz: 4, dist: 92 };
  let district: CityDistrict = "buildings";
  let framing: { x: number; z: number; distance: number } | null = null;
  let overview = { ...cam };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const fitDist = (): number => {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    return w / h < 0.75 ? 135 : 100;
  };
  cam.dist = fitDist();
  let w = 1;
  let h = 1;
  let offsetX = NaN;
  let offsetY = NaN;
  const placeCamera = (): void => {
    const narrow = w < 768;
    const panelOpen = district !== "buildings" || selected !== null;
    const x = panelOpen && !narrow ? w * 0.17 : 0;
    const y = panelOpen && narrow ? h * 0.16 : -h * 0.075;
    if (offsetX !== x || offsetY !== y) {
      camera.setViewOffset(w, h, x, y, w, h);
      offsetX = x;
      offsetY = y;
    }
    cam.dist = Math.max(MIN_DIST, Math.min(MAX_DIST, cam.dist));
    cam.tx = Math.max(WALL.x0 - 4, Math.min(WALL.x1 + 4, cam.tx));
    cam.tz = Math.max(WALL.z0 - 4, Math.min(WALL.z1 + 10, cam.tz));
    const hor = Math.cos(PITCH) * cam.dist;
    camera.position.set(cam.tx + Math.sin(YAW) * hor, Math.sin(PITCH) * cam.dist, cam.tz + Math.cos(YAW) * hor);
    camera.lookAt(cam.tx, 0, cam.tz);
  };

  const resize = (): void => {
    w = Math.max(1, host.clientWidth);
    h = Math.max(1, host.clientHeight);
    offsetX = NaN;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    placeCamera();
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(host);

  const pointers = new Map<number, { x: number; y: number }>();
  let moved = 0;
  let pinchDist = 0;
  let vel = { x: 0, z: 0 };
  let lastMoveAt = 0;
  let lastCameraMotion = -Infinity;

  const worldPerPx = (): number => (2 * cam.dist * Math.tan(THREE.MathUtils.degToRad(FOV / 2))) / h;
  const panBy = (dx: number, dy: number): { x: number; z: number } => {
    const k = worldPerPx();
    // 화면 오른쪽 = (cos, -sin), 화면 위 = (-sin, -cos) (땅 위)
    const rx = Math.cos(YAW);
    const rz = -Math.sin(YAW);
    const fx = -Math.sin(YAW);
    const fz = -Math.cos(YAW);
    const ddx = -dx * k * rx + (dy * k * fx) / Math.sin(PITCH);
    const ddz = -dx * k * rz + (dy * k * fz) / Math.sin(PITCH);
    cam.tx += ddx;
    cam.tz += ddz;
    placeCamera();
    return { x: ddx, z: ddz };
  };

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pickAt = (clientX: number, clientY: number): void => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(pickRoot.children, false)[0];
    const key = hit?.object.userData.key as CityLotKey | undefined;
    if (key) opts.onPick(key);
  };

  // ── 배치 적용·편집 ──
  let editing = false;
  let editSelected: string | null = null;
  let drag: { id: string; start: CityLayout; dx: number; dz: number; moved: boolean } | null = null;
  const editRoot = new THREE.Group();
  editRoot.visible = false;
  scene.add(editRoot);
  const grid = new THREE.GridHelper(72, 36, 0xfff0cc, 0xfff0cc);
  grid.position.set(0, 0.06, 2);
  const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
  for (const mat of gridMats) {
    mat.transparent = true;
    mat.opacity = 0.16;
    mat.depthWrite = false;
  }
  const markRoot = new THREE.Group();
  editRoot.add(grid, markRoot);
  const markGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const markMats = {
    selected: new THREE.MeshBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0.5, depthWrite: false }),
    blocked: new THREE.MeshBasicMaterial({ color: 0xd8402a, transparent: true, opacity: 0.6, depthWrite: false }),
  };
  const refreshMarks = (): void => {
    markRoot.clear();
    if (!editing) return;
    const blocked = layoutConflicts(items);
    for (const item of items) {
      const bad = blocked.has(item.id);
      if (!bad && item.id !== editSelected) continue;
      const mark = new THREE.Mesh(markGeo, bad ? markMats.blocked : markMats.selected);
      mark.position.set(item.x, 0.13, item.z);
      mark.scale.set(item.w, 1, item.d);
      mark.renderOrder = 2;
      markRoot.add(mark);
    }
  };

  // 편집용 집기 상자. 그리지 않고 광선 검사에만 쓴다.
  const editPicks = new THREE.Group();
  editPicks.visible = false;
  scene.add(editPicks);
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const pickHeight = (item: CityItem): number => {
    if (item.type === "road") return 0.1;
    if (item.type === "lot") return 3; // 높으면 뒤쪽 장식을 가려 집을 수 없다
    return { pine: 4 * item.s, roundTree: 3.4 * item.s, lantern: 2, well: 2.6, pond: 0.5, flowerbed: 1 }[item.kind];
  };
  const editPickById = new Map<string, THREE.Mesh>();
  for (const item of items) {
    const mesh = new THREE.Mesh(unitBox, pickMat);
    mesh.userData.id = item.id;
    editPicks.add(mesh);
    editPickById.set(item.id, mesh);
  }

  /** 바뀐 항목만 장면에서 옮긴다. settled가 아니면(끄는 중) 보행 경로는 그대로 둔다. */
  const applyLayout = (next: CityLayout, settled: boolean, force = false): void => {
    const before = itemById;
    layout = next;
    items = cityItems(next);
    itemById = new Map(items.map((item) => [item.id, item]));
    const kinds = new Set<CityPropKind>();
    for (const item of items) {
      const old = before.get(item.id);
      if (!force && old && old.x === item.x && old.z === item.z && old.w === item.w && old.d === item.d &&
        (item.type !== "decor" || old.type !== "decor" || old.yaw === item.yaw)) continue;
      const height = pickHeight(item);
      const pick = editPickById.get(item.id);
      pick?.position.set(item.x, height / 2, item.z);
      pick?.scale.set(item.w, height, item.d);
      if (item.type === "lot") {
        lots.get(item.key)?.group.position.set(item.x, 0, item.z);
        lotPicks.get(item.key)?.position.set(item.x, 4.5, item.z);
        if (selected === item.key) ring.position.set(item.x, 0.12, item.z);
      } else if (item.type === "road") {
        const prior = roads.get(item.id);
        if (prior) {
          scene.remove(prior);
          prior.geometry.dispose();
        }
        const road = buildRoad(mats, item);
        scene.add(road);
        roads.set(item.id, road);
      } else if (item.kind === "pond") {
        pond.position.set(item.x, 0, item.z);
        kinds.add("pavilion");
      } else {
        kinds.add(item.kind);
      }
    }
    if (!force) for (const kind of kinds) placeProps(kind);
    renderer.shadowMap.needsUpdate = true;
    if (settled) {
      walkPaths = cityWalkPaths(items, layout);
      courtyardRoutes = streetRoutes();
      walkers.forEach((walker, i) => {
        Object.assign(walker, routeOf(walkPaths[i % walkPaths.length]!));
        walker.s = Math.min(walker.s, walker.total);
      });
    }
    refreshMarks();
  };
  applyLayout(layout, false, true);

  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const groundPoint = new THREE.Vector3();
  const aimAt = (clientX: number, clientY: number): boolean => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.ray.intersectPlane(groundPlane, groundPoint) !== null;
  };
  const editItemAt = (clientX: number, clientY: number): CityItem | null => {
    if (!aimAt(clientX, clientY)) return null;
    const hits = raycaster.intersectObjects(editPicks.children, false)
      .map((hit) => itemById.get(hit.object.userData.id as string))
      .filter((item) => item !== undefined);
    // 길은 건물·장식 밑에 깔려 있으므로 마지막에 고른다
    return hits.find((item) => item.type !== "road") ?? hits[0] ?? null;
  };
  const selectEdit = (id: string | null): void => {
    if (editSelected === id) return;
    editSelected = id;
    refreshMarks();
    opts.onEditSelect(id);
  };
  const cancelDrag = (): void => {
    if (!drag) return;
    const { start } = drag;
    drag = null;
    applyLayout(start, true);
  };
  const startDrag = (e: PointerEvent): void => {
    const item = editItemAt(e.clientX, e.clientY);
    if (!item) return;
    // 터치와 길은 먼저 고른 다음에만 끌린다 (화면을 옮기려다 건드리지 않게)
    if (item.id !== editSelected && (e.pointerType !== "mouse" || item.type === "road")) return;
    drag = { id: item.id, start: layout, dx: item.x - groundPoint.x, dz: item.z - groundPoint.z, moved: false };
  };
  const moveDrag = (e: PointerEvent): void => {
    if (!drag || moved < 8 || !aimAt(e.clientX, e.clientY)) return;
    drag.moved = true;
    selectEdit(drag.id);
    const snap = (v: number): number => Math.round(v * 2) / 2;
    applyLayout(updatePlacement(layout, drag.id, { x: snap(groundPoint.x + drag.dx), z: snap(groundPoint.z + drag.dz) }), false);
  };
  const endDrag = (): void => {
    if (!drag) return;
    if (!drag.moved) {
      drag = null;
      return;
    }
    let next: CityLayout | null = layout;
    if (layoutConflicts(items).has(drag.id)) {
      const held = itemById.get(drag.id)!;
      next = swapLots(drag.start, drag.id, held.x, held.z);
    }
    if (!next) {
      cancelDrag();
      opts.onEditBlocked();
      return;
    }
    drag = null;
    applyLayout(next, true);
    opts.onEditChange(layout);
  };

  const onDown = (e: PointerEvent): void => {
    framing = null;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      moved = 0;
      if (editing) startDrag(e);
    }
    if (pointers.size === 2) {
      cancelDrag();
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      moved = 999;
    }
    vel = { x: 0, z: 0 };
  };
  const onMove = (e: PointerEvent): void => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (dx || dy) lastCameraMotion = performance.now();
    p.x = e.clientX;
    p.y = e.clientY;
    if (pointers.size === 1) {
      moved += Math.abs(dx) + Math.abs(dy);
      if (drag) {
        moveDrag(e);
        return;
      }
      const d = panBy(dx, dy);
      const now = performance.now();
      const dt = Math.max(8, now - lastMoveAt);
      lastMoveAt = now;
      vel = { x: (d.x / dt) * 16, z: (d.z / dt) * 16 };
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const nd = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0 && nd > 0) {
        cam.dist *= pinchDist / nd;
        placeCamera();
      }
      pinchDist = nd;
    }
  };
  const onUp = (e: PointerEvent): void => {
    const wasSingle = pointers.size === 1;
    pointers.delete(e.pointerId);
    if (e.type === "pointerup") endDrag();
    else cancelDrag();
    if (e.type === "pointerup" && wasSingle && moved < 8) {
      vel = { x: 0, z: 0 };
      if (editing) selectEdit(editItemAt(e.clientX, e.clientY)?.id ?? null);
      else pickAt(e.clientX, e.clientY);
    }
    if (performance.now() - lastMoveAt > 80) vel = { x: 0, z: 0 };
    if (pointers.size < 2) pinchDist = 0;
  };
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    lastCameraMotion = performance.now();
    framing = null;
    cam.dist *= Math.exp(e.deltaY * 0.0012);
    placeCamera();
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  // ── 이름표 ──
  const tmp = new THREE.Vector3();
  const placeLabels = (): void => {
    const hideAll = cam.dist > 150;
    for (const [id, guard] of guards) {
      const el = opts.patrolLabelFor(id);
      if (!el) continue;
      tmp.copy(guard.root.position);
      tmp.y += 3.3;
      tmp.project(camera);
      const x = (tmp.x + 1) * w / 2;
      const y = (1 - tmp.y) * h / 2;
      const visible = Math.abs(tmp.x) <= 1 && Math.abs(tmp.y) <= 1 && Math.abs(tmp.z) <= 1 &&
        !cityInterface?.overlapsLabel(x, y, el.offsetWidth, el.offsetHeight);
      el.style.visibility = visible ? "visible" : "hidden";
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    }
    for (const key of Object.keys(LOTS) as CityLotKey[]) {
      const el = opts.labelFor(key);
      if (!el) continue;
      const lot = lotAt(key);
      const entry = lots.get(key);
      tmp.set(lot.x, (entry?.top ?? 3) + 0.8, lot.z).project(camera);
      if (hideAll || tmp.z > 1 || tmp.x < -1.3 || tmp.x > 1.3 || tmp.y < -1.3 || tmp.y > 1.3) {
        el.style.visibility = "hidden";
        continue;
      }
      const sx = ((tmp.x + 1) / 2) * w;
      const sy = ((1 - tmp.y) / 2) * h;
      const blocked = cityInterface?.overlapsLabel(sx, sy, el.offsetWidth, el.offsetHeight);
      el.style.visibility = blocked ? "hidden" : "visible";
      el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -100%)`;
    }
  };

  // ── 매 프레임 ──
  let siege: ReturnType<typeof createSiegeScene> | null = null;
  let raf = 0;
  let last = performance.now();
  const clock0 = last;
  let lastShadow = -Infinity;
  let shadowFrames = 0;
  let lastNoCast = 0;
  let slowFrames = 0;
  let dragRatio = nativeRatio;
  const animate = (): void => {
    raf = requestAnimationFrame(animate);
    const now = performance.now();
    const frameTime = Math.max(0, (now - last) / 1000);
    const dt = Math.min(0.05, frameTime);
    last = now;
    const t = (now - clock0) / 1000;
    siege?.animate(t);
    // 영주 glb는 늦게 붙으므로 주기적으로 그림자 지도에서 뺀다.
    if (now - lastNoCast > 500) {
      lastNoCast = now;
      for (const guard of guards.values()) noCastShadow(guard.root);
    }
    for (const guard of guards.values()) {
      const time = reducedMotion.matches ? 0 : t;
      guard.stride(reducedMotion.matches ? 0 : time * 5 + guard.post);
      guard.animate(now);
      if (!guard.defending) {
        const { path, length } = courtyardRoutes[guard.post % courtyardRoutes.length];
        const phase = (time * 1.8 / length + (guard.post + 1) * 0.37) % 2;
        const progress = phase <= 1 ? phase : 2 - phase;
        path.getPoint(progress, streetPoint);
        path.getTangent(progress, streetAhead);
        const direction = phase < 1 ? 1 : -1;
        guard.root.position.set(streetPoint.x, 0.05, streetPoint.y);
        guard.root.rotation.y = Math.atan2(streetAhead.x * direction, streetAhead.y * direction);
        continue;
      }
      const post = PATROL_POSTS[guard.post];
      const angle = time * 0.22 + guard.post * 2;
      const along = 6.2 * Math.sin(angle);
      const across = (patrolInset >= 1 ? 0.25 : 0.12) * Math.cos(angle) - patrolInset * (post.alongX ? 1 : Math.sign(post.x));
      const forward = 6.2 * Math.cos(angle);
      const turn = -0.25 * Math.sin(angle);
      guard.root.position.set(post.x + (post.alongX ? along : across), patrolHeightAt(guard.post, along), post.z + (post.alongX ? across : along));
      guard.root.rotation.y = post.alongX ? Math.atan2(forward, turn) : Math.atan2(turn, forward);
    }

    if (framing) {
      const weight = reducedMotion.matches ? 1 : 1 - Math.exp(-frameTime * 8);
      cam.tx = THREE.MathUtils.lerp(cam.tx, framing.x, weight);
      cam.tz = THREE.MathUtils.lerp(cam.tz, framing.z, weight);
      cam.dist = THREE.MathUtils.lerp(cam.dist, framing.distance, weight);
      if (Math.abs(cam.tx - framing.x) + Math.abs(cam.tz - framing.z) + Math.abs(cam.dist - framing.distance) < 0.1) framing = null;
      placeCamera();
    }

    if (pointers.size === 0 && (Math.abs(vel.x) > 0.002 || Math.abs(vel.z) > 0.002)) {
      cam.tx += vel.x;
      cam.tz += vel.z;
      vel.x *= 0.9;
      vel.z *= 0.9;
      placeCamera();
    }

    for (const f of flagMeshes) {
      const ph = f.userData.wave as number;
      f.rotation.y = Math.sin(t * 2.2 + ph) * 0.35 + 0.2;
      f.rotation.z = Math.sin(t * 3.1 + ph) * 0.05;
    }
    for (const [key, entry] of lots) {
      const lot = lotAt(key);
      entry.operation?.animate(reducedMotion.matches ? 0.4 : t);
      if (!reducedMotion.matches) for (const rig of entry.builders) rig.update(dt);
      for (const o of entry.animated) {
        if (typeof o.userData.wave === "number") {
          const ph = o.userData.wave as number;
          o.rotation.y = Math.sin(t * 2.2 + ph) * 0.35 + 0.2;
        } else if (typeof o.userData.hammerPhase === "number") {
          const phase = o.userData.hammerPhase;
          const beat = (t * (0.88 + phase * 0.22) + phase) % 1;
          // 천천히 들어 올리고 짧게 내려친 뒤 목재 위에서 잠시 쉰다.
          const lift = THREE.MathUtils.smoothstep(beat, 0.08, 0.7) * (1 - THREE.MathUtils.smoothstep(beat, 0.7, 0.85));
          o.rotation.x = reducedMotion.matches ? -0.35 : -1.96 * lift;
        } else if (typeof o.userData.pulse === "number") {
          const ph = o.userData.pulse as number;
          o.scale.setScalar(0.88 + Math.sin(t * 3 + ph * 5) * 0.12);
        }
      }
      for (const p of entry.smoke) {
        const a = (t * 0.22 + p.phase) % 1;
        p.sprite.position.set(lot.x + p.origin.x + Math.sin(a * 3 + p.phase * 9) * 0.5 + a * 1.4, p.origin.y + a * 5.5, lot.z + p.origin.z - a * 0.8);
        p.sprite.scale.setScalar(0.8 + a * 2.6);
        (p.sprite.material as THREE.SpriteMaterial).opacity = 0.55 * (1 - a) * Math.min(1, a * 6);
      }
    }

    for (const wk of walkers) {
      wk.s += wk.dir * wk.speed * dt;
      if (wk.s > wk.total) {
        wk.s = wk.total;
        wk.dir = -1;
      } else if (wk.s < 0) {
        wk.s = 0;
        wk.dir = 1;
      }
      let rem = wk.s;
      let j = 0;
      while (j < wk.lens.length - 1 && rem > wk.lens[j]) {
        rem -= wk.lens[j];
        j++;
      }
      const [ax, az] = wk.path[j];
      const [bx, bz] = wk.path[j + 1];
      const f = wk.lens[j] > 0 ? rem / wk.lens[j] : 0;
      const dx = (bx - ax) / (wk.lens[j] || 1);
      const dz = (bz - az) / (wk.lens[j] || 1);
      // 길 한쪽으로 비켜 걷기
      const px = ax + (bx - ax) * f + -dz * wk.offset;
      const pz = az + (bz - az) * f + dx * wk.offset;
      const stride = reducedMotion.matches ? 0 : Math.sin(t * 7 + wk.offset * 5) * 0.42;
      if (wk.rig) {
        // 걷기 클립은 초속 약 1.4 기준. 걸음이 빠른 백성은 클립도 빨리 돈다.
        if (!reducedMotion.matches) wk.rig.update(dt * (wk.speed / 1.4));
        wk.obj.position.set(px, 0, pz);
      } else {
        wk.arms[0].rotation.x = stride;
        wk.arms[1].rotation.x = -stride;
        wk.legs[0].rotation.x = -stride;
        wk.legs[1].rotation.x = stride;
        wk.obj.position.set(px, Math.abs(stride) * 0.11, pz);
      }
      wk.obj.rotation.y = Math.atan2(dx * wk.dir, dz * wk.dir);
    }

    if (selected && ring.visible) {
      const k = 1 + Math.sin(t * 4) * 0.04;
      const lot = lotAt(selected);
      ring.scale.set(Math.max(lot.w, lot.d) * 0.62 * k, Math.max(lot.w, lot.d) * 0.62 * k, 1);
      ringMat.opacity = 0.6 + Math.sin(t * 4) * 0.25;
    }

    if (!renderer.getContext().isContextLost()) {
      // Keep full detail at rest. Reduce fill cost only during slow camera movement.
      if (framing || (!pointers.size && Math.abs(vel.x) + Math.abs(vel.z) > 0.005)) lastCameraMotion = now;
      const cameraMoving = now - lastCameraMotion < 350;
      if (cameraMoving) {
        slowFrames = frameTime > 0.028 ? slowFrames + 1 : 0;
        if (slowFrames >= 3) {
          dragRatio = Math.max(Math.min(nativeRatio, 0.6), dragRatio * 0.75);
          slowFrames = 0;
        }
      } else {
        slowFrames = 0;
        dragRatio = nativeRatio;
      }
      if (renderer.getPixelRatio() !== dragRatio) renderer.setPixelRatio(dragRatio);
      // The sun is fixed in world space. Reuse its depth map between actor shadow updates.
      shadowFrames++;
      if (shadowFrames >= (cameraMoving ? 5 : 2) && now - lastShadow >= (cameraMoving ? 220 : 100)) {
        renderer.shadowMap.needsUpdate = true;
      }
      if (renderer.shadowMap.needsUpdate) {
        shadowFrames = 0;
        lastShadow = now;
      }
      renderer.render(scene, camera);
      cityInterface?.render(renderer);
      placeLabels();
    } else if (interfaceRoot) {
      delete interfaceRoot.dataset.cityWebgl;
    }
  };
  raf = requestAnimationFrame(animate);

  const setOperation = (entry: LotEntry, lot: SceneLotState): void => {
    // 성벽 수비는 독립된 공성 장면이 담당한다.
    if (lot.key === "wall" || lot.key === "keep") return;
    if (lot.operating && lot.level > 0) {
      if (!entry.operation) {
        entry.operation = createCityOperation(lot.key, mats, addBlobShadow);
        entry.group.add(entry.operation.group);
      }
    } else if (entry.operation) {
      entry.operation.group.removeFromParent();
      entry.operation.dispose();
      disposeTree(entry.operation.group, sharedMats);
      entry.operation = null;
    }
  };

  const clearLot = (entry: LotEntry): void => {
    entry.operation?.dispose();
    for (const rig of entry.builders) rig.dispose();
    entry.builders.length = 0;
    lotRoot.remove(entry.group);
    disposeTree(entry.group, sharedMats);
    for (const p of entry.smoke) {
      scene.remove(p.sprite);
      p.sprite.material.dispose();
    }
  };

  let lastLots: SceneLotState[] = [];
  const api: CityWorld = {
    setDistrict(next) {
      if (district === next) return;
      if (district === "buildings" && !selected) overview = { ...cam };
      district = next;
      vel = { x: 0, z: 0 };
      if (next === "buildings") {
        framing = { x: overview.tx, z: overview.tz, distance: overview.dist };
      } else {
        const lot = lotAt(DISTRICT_LOTS[next]);
        framing = { x: lot.x, z: lot.z, distance: host.clientWidth < 768 ? 55 : 58 };
      }
      placeCamera();
    },
    setPatrol(members, wallLevel) {
      const stage = wallStage(wallLevel);
      renderer.shadowMap.needsUpdate = true;
      patrolDeck = wallLevel > 0 ? { palisade: 2.45, earth: 2.8, stone: WALL.h, grand: 4.8 }[stage] : 0;
      // 목책은 안쪽 발판(1칸 안쪽), 토성·석성은 윗면 가운데, 대성은 바깥 여장 안쪽 통로
      patrolInset = PATROL_INSET[stage];
      for (const [id, guard] of guards) {
        const member = members.find((item) => item.id === id);
        if (member && member.lordCharacter === guard.lordCharacter) continue;
        scene.remove(guard.root);
        guard.dispose();
        guards.delete(id);
      }
      let wallPost = 0;
      let street = 0;
      members.forEach((member) => {
        const post = member.defending ? wallPost++ : street++;
        const existing = guards.get(member.id);
        if (existing) {
          existing.post = post;
          existing.defending = member.defending;
          return;
        }
        const guard = createGuard(member, post);
        scene.add(guard.root);
        guards.set(member.id, guard);
      });
    },
    setSiege(active, wallLevel) {
      renderer.shadowMap.needsUpdate = true;
      const wasActive = siege !== null;
      siege?.dispose();
      siege = active ? createSiegeScene(wallLevel, tex.smoke, tex.gradient) : null;
      if (!siege) return;
      scene.add(siege.group);
      if (!wasActive && district === "buildings") {
        const narrow = host.clientWidth / Math.max(1, host.clientHeight) < 0.75;
        cam.tx = narrow ? 15 : 0;
        cam.tz = WALL.z1 + (narrow ? 2 : 0);
        cam.dist = Math.min(cam.dist, 76);
        placeCamera();
      }
    },
    setLots(next) {
      lastLots = next;
      for (const l of next) {
        const sig = `${l.level}|${l.building ? 1 : 0}`;
        const cur = lots.get(l.key);
        if (cur && cur.sig === sig) {
          setOperation(cur, l);
          continue;
        }
        renderer.shadowMap.needsUpdate = true;
        if (cur) clearLot(cur);
        const built = buildLot(l.key, l.level, l.building, mats);
        const lot = lotAt(l.key);
        built.group.position.set(lot.x, 0, lot.z);
        lotRoot.add(built.group);
        if (l.key === "wall") {
          if (l.level > 0) measurePatrol(built.group, PATROL_INSET[wallStage(l.level)]);
          else patrolHeights = null;
        }
        const animated: THREE.Object3D[] = [];
        built.group.traverse((o) => {
          if (typeof o.userData.wave === "number" || typeof o.userData.pulse === "number" || typeof o.userData.hammerPhase === "number") animated.push(o);
        });
        const smoke = built.smoke.flatMap(makeSmoke);
        const entry: LotEntry = { sig, group: built.group, top: built.top, smoke, animated, operation: null, builders: [] };
        lots.set(l.key, entry);
        // 공사장 목수: 절차 인물을 먼저 보여 주고, Tripo 일꾼을 받으면 같은 자리에서 바꿔 넣는다.
        built.group.traverse((o) => {
          const kind = o.userData.carpenter as "carpenter" | "builder" | undefined;
          if (!kind) return;
          const holder = o;
          // 받는 동안 기본 인물(망치 든 몸)을 숨긴다. 실패하면 다시 보인다.
          const figures = holder.children.filter((child) => (child as THREE.Mesh).isMesh !== true);
          for (const f of figures) f.visible = false;
          void loadCityCharacter(kind, 1.5, "chop").then((rig) => {
            if (!rig) {
              for (const f of figures) f.visible = true;
              return;
            }
            if (disposed || lots.get(l.key) !== entry) {
              rig.dispose();
              return;
            }
            noCastShadow(rig.object);
            addBlobShadow(rig.object, 0.8);
            holder.add(rig.object);
            entry.builders.push(rig);
          });
        });
        setOperation(entry, l);
        // Tripo 모델을 아직 안 받았으면 받은 뒤 이 자리만 다시 그린다.
        if (l.level > 0) {
          const loading = ensureCityGlb(l.key, tierOf(l.level));
          // 받는 동안은 자리를 비워 둔다 (기본 모델이 잠깐 보였다 바뀌지 않게). 실패하면 기본 모델을 보인다.
          if (loading) {
            built.group.visible = false;
            for (const p of smoke) p.sprite.visible = false;
          }
          void loading?.then((ok) => {
            if (disposed || lots.get(l.key) !== entry) return;
            if (!ok) {
              built.group.visible = true;
              for (const p of smoke) p.sprite.visible = true;
              return;
            }
            entry.sig = "";
            api.setLots(lastLots);
          });
        }
      }
    },
    setSelected(key) {
      const previous = selected;
      selected = key;
      if (district === "buildings" && key !== previous) {
        if (key) {
          if (!previous && !framing) overview = { ...cam };
          const lot = lotAt(key);
          framing = { x: lot.x, z: lot.z, distance: Math.min(cam.dist, 68) };
        } else {
          framing = { x: overview.tx, z: overview.tz, distance: overview.dist };
        }
        vel = { x: 0, z: 0 };
        placeCamera();
      }
      if (key) {
        const lot = lotAt(key);
        ring.position.set(lot.x, 0.12, lot.z);
        ring.visible = true;
      } else {
        ring.visible = false;
      }
    },
    setLayout(next) {
      // 끄는 중에 서버 갱신이 와도 손에 든 것을 놓치지 않는다
      if (!drag) applyLayout(next, true);
    },
    setEditing(next, selectedId) {
      if (!next) cancelDrag();
      editing = next;
      editSelected = selectedId;
      editRoot.visible = next;
      refreshMarks();
    },
    focus(key) {
      const lot = lotAt(key);
      cam.tx = lot.x;
      cam.tz = lot.z + 6;
      cam.dist = Math.min(cam.dist, 70);
      placeCamera();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("wheel", onWheel);
      for (const entry of lots.values()) clearLot(entry);
      lots.clear();
      siege?.dispose();
      for (const guard of guards.values()) {
        scene.remove(guard.root);
        guard.dispose();
      }
      guards.clear();
      for (const wk of walkers) wk.rig?.dispose();
      cityInterface?.dispose();
      disposeTree(scene, new Set());
      smokeMatBase.dispose();
      markGeo.dispose();
      for (const mat of Object.values(markMats)) mat.dispose();
      for (const tx of tex.all) tx.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
  return api;
}
