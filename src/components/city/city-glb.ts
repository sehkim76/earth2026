import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

import type { CityLotKey } from "@/components/city/city-scene-models";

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

const CITY_GLB: Partial<Record<CityLotKey, CityGlbSpec>> = {
  keep: {
    tiers: {
      1: "/models/city/keep-1.glb",
      2: "/models/city/keep-2.glb",
      3: "/models/city/keep-3.glb",
      4: "/models/city/keep-4.glb",
    },
    yaw: -Math.PI / 2,
    fill: 0.92,
  },
};

const scenes = new Map<string, THREE.Object3D>();
let loading: Promise<boolean> | null = null;

/** 모든 건물 glb를 받아 둔다. 하나라도 새로 받았으면 true. 실패한 파일은 절차 모델로 남는다. */
export function preloadCityGlb(): Promise<boolean> {
  if (loading) return loading;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const urls = Object.values(CITY_GLB).flatMap((spec) => Object.values(spec?.tiers ?? {}));
  loading = Promise.all(
    urls.map(async (url) => {
      try {
        const gltf = await loader.loadAsync(url);
        scenes.set(url, gltf.scene);
        return true;
      } catch (error) {
        console.warn("[city] 건물 glb 불러오기 실패, 기본 모델 사용:", url, error);
        return false;
      }
    }),
  ).then((results) => results.some(Boolean));
  return loading;
}

export interface CityGlbModel {
  object: THREE.Object3D;
  /** 이름표를 띄울 높이 */
  top: number;
}

/** 받아 둔 모델을 자리 크기(w×d)에 맞춰 복제한다. 아직 없으면 null. */
export function cityGlbModel(key: CityLotKey, tier: number, width: number, depth: number): CityGlbModel | null {
  const spec = CITY_GLB[key];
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
