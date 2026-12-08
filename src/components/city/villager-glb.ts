import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

import { stripRootMotion } from "@/components/battle/lord-glb";

/** 성 안을 걷는 백성·순찰병 (Tripo 리깅 모델, 걷기 클립 하나). 정면이 +X라서 -π/2 돌린다. */
const VILLAGERS = ["farmer", "woman", "child", "merchant", "elder"] as const;
/** 건물 앞 일꾼과 순찰병, 마구간 말 */
export type CityCharacter =
  | (typeof VILLAGERS)[number]
  | "soldier"
  | "scholar"
  | "woodcutter"
  | "blacksmith"
  | "stonemason"
  | "archer"
  | "horse"
  | "carpenter"
  | "builder";
const TRIPO_YAW = -Math.PI / 2;
/** 아이는 조금 작게 */
const HEIGHT_SCALE: Partial<Record<CityCharacter, number>> = { child: 0.78 };
/** 사족 리깅 말은 처음부터 +Z를 보고 나온다. */
const YAW: Partial<Record<CityCharacter, number>> = { horse: 0 };

const cache = new Map<string, Promise<GLTF>>();
let loader: GLTFLoader | null = null;

function loadGlb(url: string): Promise<GLTF> {
  let p = cache.get(url);
  if (!p) {
    loader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    p = loader.loadAsync(url).then(stripRootMotion);
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p;
}

export interface VillagerRig {
  object: THREE.Object3D;
  /** 걷기 클립을 dt(초)만큼 진행 */
  update: (dt: number) => void;
  dispose: () => void;
}

/** index번째 백성 모델(종류는 순서대로 돌아감)을 키 height로 맞춰 만든다. 실패하면 null. */
export function loadVillager(index: number, height: number): Promise<VillagerRig | null> {
  return loadCityCharacter(VILLAGERS[index % VILLAGERS.length], height);
}

/**
 * 정해진 종류의 인물 모델을 키 height로 맞춰 만든다. 실패하면 null.
 * clip은 재생할 클립 이름에 들어 있는 낱말 (없으면 걷기, 그것도 없으면 첫 클립).
 */
export async function loadCityCharacter(kind: CityCharacter, height: number, clip = "walk"): Promise<VillagerRig | null> {
  let gltf: GLTF;
  try {
    gltf = await loadGlb(`/models/villagers/${kind}.glb`);
  } catch (error) {
    console.warn("[city] 백성 glb 불러오기 실패, 기본 모델 사용:", kind, error);
    return null;
  }
  const model = cloneSkinned(gltf.scene);
  model.rotation.y = YAW[kind] ?? TRIPO_YAW;
  const holder = new THREE.Group();
  holder.add(model);
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const scale = size.y > 0 ? (height * (HEIGHT_SCALE[kind] ?? 1)) / size.y : 1;
  model.scale.setScalar(scale);
  model.position.y = -box.min.y * scale;
  model.traverse((o) => {
    o.userData.sharedAsset = true;
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = true;
      o.frustumCulled = false; // 스킨 애니메이션 중 bounding box가 어긋나 잘리는 것 방지
    }
  });
  const mixer = new THREE.AnimationMixer(model);
  const chosen = gltf.animations.find((c) => c.name.toLowerCase().includes(clip)) ?? gltf.animations[0];
  if (chosen) {
    const action = mixer.clipAction(chosen);
    action.time = Math.random() * chosen.duration;
    action.play();
  }
  return {
    object: holder,
    update: (dt) => mixer.update(dt),
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(model);
      // geometry·texture는 캐시된 원본과 공유하므로 해제하지 않는다.
    },
  };
}
