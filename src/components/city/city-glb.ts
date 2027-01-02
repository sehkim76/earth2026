import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

import type { CityLotKey } from "@/components/city/city-scene-models";
import { woodWallPieces } from "@/components/city/wood-wall";
import type { DockShip } from "@/components/city/harbor-dock";
import type { Town } from "@/lib/city";

/**
 * Tripo로 만든 성 안 건물 모델. 레벨 단계(1~4)별 glb가 있으면 절차 모델 대신 쓴다.
 * 장면은 건물을 동기식으로 만들기 때문에, 미리 받아 둔 모델만 쓰고
 * 다 받은 뒤에는 엔진이 해당 자리를 다시 그린다.
 */
interface CityGlbSpec {
  /** 단계별 파일. 없는 단계는 절차 모델을 쓴다. */
  tiers: Partial<Record<1 | 2 | 3 | 4, string>>;
  /** 모델 정면을 +Z(정문 쪽)로 맞추는 회전(라디안). */
  yaw: number;
  /** 자리 크기 대비 차지할 비율. */
  fill?: number;
}

const TRIPO_YAW = -Math.PI / 2;

/** 단계 1~4 모두 `/models/city/<key>-<단계>.glb` */
function tiered(key: CityLotKey, fill?: number): CityGlbSpec {
  return {
    tiers: { 1: `/models/city/${key}-1.glb`, 2: `/models/city/${key}-2.glb`, 3: `/models/city/${key}-3.glb`, 4: `/models/city/${key}-4.glb` },
    yaw: TRIPO_YAW,
    fill,
  };
}

/** 경당은 단계가 없어서 한 모델을 모든 단계에 쓴다. */
const GYEONGDANG_URL = "/models/city/gyeongdang-1.glb";

const CITY_GLB: Partial<Record<CityLotKey, CityGlbSpec>> = {
  keep: tiered("keep", 0.92),
  academy: tiered("academy"),
  storehouse: tiered("storehouse"),
  camp: tiered("camp"),
  sawmill: tiered("sawmill"),
  quarry: tiered("quarry"),
  forge: tiered("forge"),
  mint: tiered("mint"),
  barracks: tiered("barracks"),
  range: tiered("range"),
  stable: tiered("stable"),
  tower: tiered("tower"),
  gyeongdang: { tiers: { 1: GYEONGDANG_URL, 2: GYEONGDANG_URL, 3: GYEONGDANG_URL, 4: GYEONGDANG_URL }, yaw: TRIPO_YAW },
};

/** 점령한 항구·역참에서 전용 건물로 바뀌는 자리. 단계 없이 한 모델을 쓴다. */
export const TOWN_LOTS: Readonly<Record<Town, readonly CityLotKey[]>> = {
  harbor: ["sawmill", "quarry", "camp", "academy", "tower"],
  station: ["keep", "mint", "sawmill"],
};
const glbSpec = (key: CityLotKey, town: Town | undefined): CityGlbSpec | undefined => {
  if (!town || !TOWN_LOTS[town].includes(key)) return CITY_GLB[key];
  const url = `/models/city/${town}-${key}.glb`;
  return { tiers: { 1: url, 2: url, 3: url, 4: url }, yaw: TRIPO_YAW };
};

/** 성벽 조각: 직선 구간·정문·모서리 망루. 단계마다 세 조각이 다 있어야 쓴다. 1단계(나무)는 코드로 만든다. */
export type WallPiece = "segment" | "gate" | "corner";
const WALL_PIECES: WallPiece[] = ["segment", "gate", "corner"];
/** 같은 이름으로 다시 만든 조각은 버전을 올려 CDN·브라우저에 남은 예전 파일을 피한다. */
const WALL_VERSION: Partial<Record<`${WallPiece}-${number}`, number>> = { "segment-2": 3, "segment-3": 5, "segment-4": 5 };
const wallUrl = (piece: WallPiece, tier: number): string => {
  const version = WALL_VERSION[`${piece}-${tier}`];
  return `/models/city/wall-${piece}-${tier}.glb${version ? `?v=${version}` : ""}`;
};

const scenes = new Map<string, THREE.Object3D>();
const pending = new Map<string, Promise<boolean>>();
let loader: GLTFLoader | null = null;

/**
 * 해당 건물·단계의 glb를 받는다. 이미 받아 뒀거나 모델이 없으면 null,
 * 받는 중이면 끝났을 때 true(성공)/false(실패)를 주는 Promise.
 * 실패한 파일은 절차 모델로 남는다. 화면에 나온 단계만 받아서 모바일 용량을 아낀다.
 */
export function ensureCityGlb(key: CityLotKey, tier: number, town?: Town): Promise<boolean> | null {
  if (key === "wall") {
    if (tier < 2 || tier > 4) return null;
    const loads = WALL_PIECES.map((piece) => loadUrl(wallUrl(piece, tier))).filter((p): p is Promise<boolean> => p !== null);
    return loads.length ? Promise.all(loads).then((r) => r.every(Boolean)) : null;
  }
  const url = glbSpec(key, town)?.tiers[tier as 1 | 2 | 3 | 4];
  return url ? loadUrl(url) : null;
}

function loadUrl(url: string): Promise<boolean> | null {
  if (scenes.has(url)) return null;
  let p = pending.get(url);
  if (!p) {
    loader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    p = loader.loadAsync(url).then(
      (gltf) => {
        scenes.set(url, gltf.scene);
        return true;
      },
      (error: unknown) => {
        console.warn("[city] 건물 glb 불러오기 실패, 기본 모델 사용:", url, error);
        pending.delete(url); // 다음에 다시 받는다
        return false;
      },
    );
    pending.set(url, p);
  }
  return p;
}

/** 요새 한가운데 서는 큰 망루: 대성 모서리 망루를 쓴다. */
export const ensureFortTower = (): Promise<boolean> | null => loadUrl(wallUrl("corner", 4));
export const fortTower = (): THREE.Object3D | null => scenes.get(wallUrl("corner", 4)) ?? null;

/** 항구의 배: 길이(성 화면 단위)와 뱃머리를 +X로 돌리는 각도 */
const SHIPS: Readonly<Record<DockShip, { length: number; yaw: number }>> = {
  fishing: { length: 8, yaw: 0 },
  trade: { length: 11, yaw: Math.PI / 2 },
  war: { length: 12, yaw: 0 },
  // shortcut: 무역선 모양을 키워 쓴다, 여객선 모델을 만들면 바꾼다
  ferry: { length: 14, yaw: Math.PI / 2 },
};
const shipUrl = (kind: DockShip): string => `/models/city/${kind === "war" ? "warship" : kind === "ferry" ? "trade" : kind}.glb`;
export const ensureShips = (kinds: readonly DockShip[]): Promise<unknown> => Promise.all(kinds.map((kind) => loadUrl(shipUrl(kind))));
/** 배 하나 (뱃머리 +X, 물에 닿는 높이가 0). 아직 받지 않았으면 null. */
export const shipModel = (kind: DockShip): THREE.Object3D | null => vehicle(shipUrl(kind), SHIPS[kind], 0.07);

const WAGON_URL = "/models/city/wagon.glb";
export const ensureWagon = async (): Promise<boolean> => (await loadUrl(WAGON_URL)) ?? true;
/** 역마차 (말 머리 +X, 바퀴가 닿는 높이가 0). 아직 받지 않았으면 null. */
export const wagonModel = (): THREE.Object3D | null => vehicle(WAGON_URL, { length: 11, yaw: 0 }, 0);

/** sink는 길이 가운데 바닥 아래로 잠기는 비율 */
function vehicle(url: string, { length, yaw }: { length: number; yaw: number }, sink: number): THREE.Object3D | null {
  const model = scenes.get(url)?.clone(true);
  if (!model) return null;
  model.rotation.y = yaw;
  const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  model.position.set(-center.x, -box.min.y - size.x * sink, -center.z);
  const ship = new THREE.Group();
  ship.add(model);
  ship.scale.setScalar(length / size.x);
  ship.traverse((o) => {
    o.userData.sharedAsset = true;
    o.castShadow = o.receiveShadow = true;
  });
  return ship;
}

export interface CityGlbModel {
  object: THREE.Object3D;
  /** 이름표를 띄울 높이 */
  top: number;
}

/** 받아 둔 모델을 자리 크기(w×d)에 맞춰 복제한다. 아직 없으면 null. */
export function cityGlbModel(key: CityLotKey, tier: number, width: number, depth: number, town?: Town): CityGlbModel | null {
  const spec = glbSpec(key, town);
  const url = spec?.tiers[tier as 1 | 2 | 3 | 4];
  const source = url ? scenes.get(url) : undefined;
  if (!spec || !source) return null;
  const model = source.clone(true);
  model.rotation.y = spec.yaw;
  const holder = new THREE.Group();
  holder.add(model);
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const fill = spec.fill ?? 0.9;
  const scale = Math.min((width * fill) / Math.max(size.x, 1e-3), (depth * fill) / Math.max(size.z, 1e-3));
  const center = box.getCenter(new THREE.Vector3());
  model.scale.setScalar(scale);
  model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
  model.traverse((o) => {
    o.userData.sharedAsset = true;
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return { object: holder, top: size.y * scale };
}

/** 받아 둔 성벽 조각 원본(복제해서 쓸 것). 세 조각 중 하나라도 없으면 null. */
export function cityWallPieces(tier: number): Record<WallPiece, THREE.Object3D> | null {
  if (tier === 1) return woodWallPieces();
  const out: Partial<Record<WallPiece, THREE.Object3D>> = {};
  for (const piece of WALL_PIECES) {
    const scene = scenes.get(wallUrl(piece, tier));
    if (!scene) return null;
    out[piece] = scene;
  }
  return out as Record<WallPiece, THREE.Object3D>;
}
