import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

import type { CityPropKind, CityPropSpot } from "@/components/city/city-scene-models";

/**
 * Tripo로 만든 성 안팎 장식(소나무·활엽수·석등·우물·연못 정자·화단·성 밖 초가집).
 * 나무는 성 밖 숲까지 160그루쯤이라, 저면수 모델 하나를 InstancedMesh로 한꺼번에 그린다.
 */
interface PropSpec {
  url: string;
  /** 크기 1일 때 높이 (기본 모델 높이에 맞춘 값) */
  height: number;
  /** 모델 정면을 +Z로 맞추는 회전 */
  yaw: number;
}

const PROP_SPECS: Record<CityPropKind, PropSpec> = {
  pine: { url: "/models/props/pine.glb", height: 4.3, yaw: 0 },
  roundTree: { url: "/models/props/roundtree.glb", height: 3.7, yaw: 0 },
  lantern: { url: "/models/props/lantern.glb", height: 1.95, yaw: 0 },
  well: { url: "/models/props/well.glb", height: 2.7, yaw: Math.PI / 2 }, // 들보를 동서(x) 방향으로
  pavilion: { url: "/models/props/pavilion.glb", height: 4.6, yaw: 0 },
  flowerbed: { url: "/models/props/flowerbed.glb", height: 1.3, yaw: 0 },
  chogaA: { url: "/models/props/choga-a.glb", height: 3.8, yaw: 0 },
  chogaB: { url: "/models/props/choga-b.glb", height: 3.6, yaw: 0 },
};

export interface CityPropSet {
  group: THREE.Group;
  setSpots: (spots: readonly CityPropSpot[]) => void;
}

let loader: GLTFLoader | null = null;
const cache = new Map<CityPropKind, Promise<THREE.Object3D | null>>();

function loadProp(kind: CityPropKind): Promise<THREE.Object3D | null> {
  let p = cache.get(kind);
  if (!p) {
    loader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    p = loader.loadAsync(PROP_SPECS[kind].url).then(
      (gltf) => gltf.scene,
      (error: unknown) => {
        console.warn("[city] 소품 glb 불러오기 실패, 기본 모델 사용:", kind, error);
        return null;
      },
    );
    cache.set(kind, p);
  }
  return p;
}

/**
 * 한 종류의 소품 count개를 InstancedMesh로 만든다. 자리는 setSpots로 놓고 언제든 옮긴다. 못 받으면 null.
 * geometry·material은 캐시된 원본과 공유하므로 sharedAsset으로 표시한다.
 */
export async function buildCityProps(kind: CityPropKind, count: number): Promise<CityPropSet | null> {
  if (!count) return null;
  const source = await loadProp(kind);
  if (!source) return null;
  const spec = PROP_SPECS[kind];
  // 원본을 정면·발밑 기준으로 맞춘 행렬 (크기 1일 때 높이 spec.height)
  const holder = new THREE.Group();
  const model = source.clone(true);
  model.rotation.y = spec.yaw;
  holder.add(model);
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const unit = size.y > 0 ? spec.height / size.y : 1;
  const base = new THREE.Matrix4().makeScale(unit, unit, unit).multiply(new THREE.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z));

  const out = new THREE.Group();
  const parts: Array<{ inst: THREE.InstancedMesh; local: THREE.Matrix4 }> = [];
  const place = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  model.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, count);
    parts.push({ inst, local: new THREE.Matrix4().multiplyMatrices(base, mesh.matrixWorld) });
    inst.castShadow = true;
    inst.receiveShadow = true;
    inst.userData.sharedAsset = true;
    out.add(inst);
  });
  return {
    group: out,
    setSpots(spots) {
      for (const { inst, local } of parts) {
        spots.forEach((spot, i) => {
          q.setFromAxisAngle(up, spot.yaw);
          place.compose(new THREE.Vector3(spot.x, 0, spot.z), q, new THREE.Vector3(spot.s, spot.s, spot.s)).multiply(local);
          inst.setMatrixAt(i, place);
        });
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
      }
    },
  };
}
