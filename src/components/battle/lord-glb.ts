import * as T from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

import type { LordId } from "@/lib/lord-roster";

/** Tripo로 만든 리깅·애니메이션 glb가 있는 영주. 없는 영주는 절차 모델(makeLord)만 쓴다. */
interface LordGlbSpec {
  url: string;
  /** 모델 정면을 +Z로 맞추는 회전(라디안). Tripo 결과물은 +X를 보고 나온다. */
  yaw: number;
}

const TRIPO_YAW = -Math.PI / 2;
const RIGGED_LORDS: LordId[] = [
  "goguryeo-falcon",
  "goguryeo-iron",
  "goguryeo-sun",
  "goguryeo-pass",
  "baekje-lotus",
  "baekje-flame",
  "baekje-river",
  "silla-branch",
  "silla-wing",
  "silla-jade",
];
const LORD_GLB: Partial<Record<LordId, LordGlbSpec>> = Object.fromEntries(
  RIGGED_LORDS.map((id) => [id, { url: `/models/lords/${id}.glb`, yaw: TRIPO_YAW }]),
);

/** glb 안 클립 이름 → 용도. Tripo export는 retarget 순서대로 이름을 붙인다. */
export type LordClip = "idle" | "walk" | "attack" | "hurt";
const CLIP_ORDER: LordClip[] = ["idle", "walk", "attack", "hurt"];

const cache = new Map<string, Promise<GLTF>>();

export function hasLordGlb(id: LordId): boolean {
  return id in LORD_GLB;
}

/** 미리 받아 두기 (스프라이트 굽기처럼 첫 프레임부터 glb가 필요할 때). */
export async function preloadLordGlb(id: LordId): Promise<void> {
  const spec = LORD_GLB[id];
  if (spec) await loadGlb(spec.url);
}

/**
 * 루트 모션 제거: 골반(Hips) 위치 트랙의 수평(X·Z) 이동을 기본 자세 값으로 고정한다.
 * Mixamo식 걷기 클립은 골반을 실제로 앞으로 옮겨서, 루프마다 제자리로 튀어 돌아가 보인다.
 * 위아래(Y) 흔들림은 남긴다. Armature에 회전이 없어 로컬 Y가 위쪽이다.
 */
export function stripRootMotion(gltf: GLTF): GLTF {
  let hips: T.Object3D | undefined;
  gltf.scene.traverse((o) => {
    if (!hips && (o as T.Bone).isBone && o.name.toLowerCase().includes("hips")) hips = o;
  });
  if (!hips) return gltf;
  const rest = hips.position;
  const node = T.PropertyBinding.sanitizeNodeName(hips.name);
  for (const clip of gltf.animations) {
    for (const track of clip.tracks) {
      const { nodeName, propertyName } = T.PropertyBinding.parseTrackName(track.name);
      if (propertyName !== "position" || nodeName !== node) continue;
      const v = track.values;
      for (let i = 0; i + 2 < v.length; i += 3) {
        v[i] = rest.x;
        v[i + 2] = rest.z;
      }
    }
  }
  return gltf;
}

function loadGlb(url: string): Promise<GLTF> {
  let p = cache.get(url);
  if (!p) {
    p = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url).then(stripRootMotion);
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p;
}

export interface LordGlbRig {
  object: T.Object3D;
  /** 클립 하나를 정해진 시간(초, 0~1 비율이 아니라 실제 시간)으로 고정해 보여준다. */
  pose: (clip: LordClip, time: number) => void;
  duration: (clip: LordClip) => number;
  dispose: () => void;
}

function pickClips(animations: T.AnimationClip[]): Partial<Record<LordClip, T.AnimationClip>> {
  const out: Partial<Record<LordClip, T.AnimationClip>> = {};
  const byName = (word: string): T.AnimationClip | undefined =>
    animations.find((c) => c.name.toLowerCase().includes(word));
  out.idle = byName("idle");
  out.walk = byName("walk");
  out.attack = byName("shoot") ?? byName("slash") ?? byName("cast") ?? byName("attack");
  out.hurt = byName("hurt");
  // 이름으로 못 찾으면 export 순서(idle, walk, 공격, hurt)를 따른다.
  CLIP_ORDER.forEach((key, i) => {
    if (!out[key] && animations[i]) out[key] = animations[i];
  });
  return out;
}

/** 키(높이)를 맞춘 리깅 모델을 불러온다. 실패하면 null을 돌려 절차 모델을 그대로 쓰게 한다. */
export async function loadLordGlb(id: LordId, height: number): Promise<LordGlbRig | null> {
  const spec = LORD_GLB[id];
  if (!spec) return null;
  let gltf: GLTF;
  try {
    gltf = await loadGlb(spec.url);
  } catch (error) {
    console.warn("[lord] glb 불러오기 실패, 기본 모델 사용:", id, error);
    return null;
  }
  const model = cloneSkinned(gltf.scene);
  const holder = new T.Group();
  holder.name = `lord-glb:${id}`;
  model.rotation.y = spec.yaw;
  holder.add(model);
  holder.updateMatrixWorld(true);
  const box = new T.Box3().setFromObject(model);
  const size = box.getSize(new T.Vector3());
  const scale = size.y > 0 ? height / size.y : 1;
  model.scale.setScalar(scale);
  model.position.y = -box.min.y * scale;
  model.traverse((o) => {
    if ((o as T.Mesh).isMesh) {
      o.castShadow = true;
      o.frustumCulled = false; // 스킨 애니메이션 중 bounding box가 어긋나 잘리는 것 방지
    }
  });
  const mixer = new T.AnimationMixer(model);
  const clips = pickClips(gltf.animations);
  const actions = new Map<LordClip, T.AnimationAction>();
  for (const key of CLIP_ORDER) {
    const clip = clips[key];
    if (!clip) continue;
    const action = mixer.clipAction(clip);
    action.play();
    action.setEffectiveWeight(0);
    actions.set(key, action);
  }
  let current: LordClip | null = null;
  return {
    object: holder,
    duration: (clip) => clips[clip]?.duration ?? 1,
    pose(clip, time) {
      const action = actions.get(clip) ?? actions.get("idle");
      if (!action) return;
      if (current !== clip) {
        actions.forEach((a) => a.setEffectiveWeight(0));
        action.setEffectiveWeight(1);
        current = clip;
      }
      action.time = time % Math.max(action.getClip().duration, 1e-3);
      mixer.update(0);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(model);
      // geometry·texture는 캐시된 원본과 공유하므로 여기서 해제하지 않는다.
    },
  };
}
