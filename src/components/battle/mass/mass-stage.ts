// 대규모 전투 3D 무대 (three.js). 시뮬레이션 상태를 그리기만 한다 — 계산은 sim.ts.
// - 진영·병종·겉모습별 몸통·팔 인스턴스 메시 (그리기 호출 수십 번으로 병사 수천 명)
// - 고정 간격 계산 사이를 보간해서 그린다 (snapshot → render(alpha))
// - 카메라: 끌어서 이동·핀치/휠 확대, 싸움 따라가기, 병사 시점(어깨 너머 3인칭)
// - 부대 이름표(HTML)는 깃발 위에 띄운다. 우리 병사를 누르면 onSquadTap, 땅을 누르면 onGroundTap.

import * as T from "three";
import {
  buildArrow,
  buildBanner,
  buildLadder,
  buildMassBeast,
  buildMassGeneral,
  buildMassSoldier,
  buildRubble,
  buildStone,
} from "@/components/battle/mass/mass-models";
import { buildFineGeneral, buildFineSoldier, fineSoldierMaterial } from "@/components/battle/mass/mass-fine-models";
import {
  CHI_DEPTH,
  CHI_HALF_W,
  DEATH_SECONDS,
  DT,
  KIND_ARCHER,
  KIND_CANNON,
  KIND_CAVALRY,
  KIND_SIEGE,
  onWall,
  segmentCenter,
  SQUAD_MODE_MOVE,
  STATE_DYING,
  STATE_FIGHT,
  STATE_GONE,
  WALL_WALK_Y,
  isGun,
  type MassBattle,
  type MassKind,
} from "@/lib/mass-battle/sim";
import { LADDER_FOOT, LadderQueues } from "@/components/battle/mass/mass-ladders";
import { buildMassTerrain, SEA_Y, terrainColors } from "@/components/battle/mass/mass-terrain";
import { MassFleet } from "@/components/battle/mass/mass-ships";
import { MassWeather } from "@/components/battle/mass/mass-weather";
import { toWorld } from "@/lib/mass-battle/ships";
import { MassCastle } from "@/components/battle/mass/mass-castle";
import { makeLord, type LordModel } from "@/components/battle/lord-model";
import { lordDesign } from "@/lib/lord-roster";
import { defaultCastleLook, type CastleLook } from "@/lib/mass-battle/armies";
import type { BattlePlace } from "@/lib/mass-battle/terrain";
import { createToonGradient, toonMaterial } from "@/lib/toon-lighting";

const SLOW_FRAME_MS = 40;
const PACE_FRAMES = 90;
/** 이 기기가 느리다고 한 번 판단하면 다음 전투도 가벼운 병사로 시작한다 */
let slowDevice = false;

const SCALE: Readonly<Record<MassKind, number>> = { 0: 0.62, 1: 0.62, 2: 0.62, 3: 0.95, 4: 0.95 };

/** 부대와 함께 다니는 장수 (영주는 영주 모델, 그 밖은 개마 탄 장수) */
interface GeneralFigure {
  side: 0 | 1;
  cmd: number;
  /** 장수가 처음 붙은 부대 */
  home: number;
  /** 지금 이끄는 부대 */
  squad: number;
  root: T.Group;
  lord: LordModel | null;
  mesh: T.Mesh | null;
  gait: T.InstancedBufferAttribute | null;
  x: number;
  z: number;
  yaw: number;
  placed: boolean;
  stride: number;
}

/** 걸을 때 다리를 흔드는 최대 각도 */
const GAIT_SWING = 0.62;
/** 투석기 걸음 위상 → 바퀴 각도 (반지름 0.4m 바퀴가 미끄러지지 않게) */
const WHEEL_TURN = 1.56;
/** 장수 키 = 병사 키(약 1.3)의 1.3배 */
const GENERAL_HEIGHT = 2.1 * 0.62 * 1.3;

interface Group {
  body: T.InstancedMesh;
  arm: T.InstancedMesh;
  pivot: T.Vector3;
  beast: boolean;
  /** 병사별 다리·바퀴 각도 (가벼운 모델에는 없다) */
  gait: T.InstancedBufferAttribute | null;
}

export interface StageOptions {
  dpr: number;
  onGroundTap?: (x: number, z: number) => void;
  onSquadTap?: (squad: number) => void;
  /** 부대 시점으로 보던 부대가 무너져 다른 부대로 바뀌었을 때 */
  onPovChange?: (squad: number) => void;
  /** 공성전: 성 화면 모델로 세울 성 모습 */
  castleLook?: CastleLook | null;
  /** 전투가 벌어진 지도 위치 (없으면 평범한 들판) */
  place: BattlePlace | null;
  /** 성벽 레벨 (성 모델 단계) */
  wallLevel?: number;
  /** false면 가벼운 예전 병사로 그린다 (모의전 비교용) */
  fine?: boolean;
}

const lerpAngle = (a: number, b: number, t: number): number => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

export class MassStage {
  private renderer: T.WebGLRenderer;
  private scene = new T.Scene();
  private camera: T.PerspectiveCamera;
  private gradient: T.Texture;
  private material: T.Material;
  private fineMaterial: T.Material | null = null;
  private fine: boolean;
  /** 프레임이 느린지 재는 중인 횟수 [잰 프레임, 느린 프레임] */
  private pace: [number, number] = [0, 0];
  private groups: Group[] = [];
  private groupOf = new Uint8Array(0);
  private slotOf = new Uint32Array(0);
  private shadows: T.InstancedMesh | null = null;
  private banners: T.InstancedMesh[] = [];
  private generals: GeneralFigure[] = [];
  private arrows: T.InstancedMesh;
  private stones: T.InstancedMesh;
  private dust: T.InstancedMesh;
  private dustColor = new T.Color();
  /** 돌이 떨어진 자리에서 튀는 흙·돌 조각 */
  private debris: T.InstancedMesh;
  private ladders: T.InstancedMesh | null = null;
  /** 사다리를 오르는 병사의 지금 높이 (부드럽게 오르내린다) */
  private queues: LadderQueues | null = null;
  private ring: T.Mesh;
  private marker: T.Mesh;
  /** fellAt: 무너지기 시작한 전투 시각 (서 있으면 null) */
  private wallParts: Array<{ seg: number; standing: T.Object3D[]; rubble: T.Object3D; fellAt: number | null }> = [];
  private castle: MassCastle | null = null;
  private fleet: MassFleet | null = null;
  private weather: MassWeather | null = null;
  /** 성벽 위 걷는 길 높이 (성 모델 단계에 따라 바뀐다) */
  private walkY = WALL_WALK_Y;
  private prevX = new Float32Array(0);
  private prevZ = new Float32Array(0);
  private prevYaw = new Float32Array(0);
  private prevPhase = new Float32Array(0);
  private labels: Array<HTMLElement | null> = [];
  private selected: number | "all" | null = null;
  private markerAt: { x: number; z: number } | null = null;
  /** 부대 시점으로 따라가는 부대 (-1 = 전장 보기) */
  private pov = -1;
  private povYaw = 0;
  /** 부대 시점에서 좌우로 끌어 돌린 만큼 */
  private povTurn = 0;
  private povPos = new T.Vector3();
  private povAt = new T.Vector3();
  /** 부대 대열의 뒤쪽 깊이 (가끔 다시 잰다) */
  private povBack = 6;
  private focus = new T.Vector3();
  private followTo = new T.Vector3();
  private distance = 95;
  private camYaw = 0.45;
  private readonly pitch: number;
  private follow = true;
  private pointers = new Map<number, { x: number; y: number; sx: number; sy: number; at: number }>();
  private pinch = 0;
  private lastFrame = 0;
  /** 지난 프레임의 전투 시각 (초) */
  private lastBattleTime = 0;
  private disposed = false;
  /** 땅 높이 (지형을 받기 전에는 평지) */
  private groundY: (x: number, z: number) => number = () => 0;
  private readonly host: HTMLElement;
  private readonly opts: StageOptions;
  battle: MassBattle;

  constructor(host: HTMLElement, battle: MassBattle, opts: StageOptions) {
    this.host = host;
    this.opts = opts;
    this.battle = battle;
    // 바다에서는 뱃머리와 물살이 보이게 더 위에서 내려다본다
    this.pitch = battle.ships ? 0.72 : 0.52;
    this.fine = (opts.fine ?? true) && !slowDevice;
    const renderer = new T.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.localClippingEnabled = true; // 치 입구의 여장을 걷어 낼 때 쓴다
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, opts.dpr));
    renderer.setSize(host.clientWidth, host.clientHeight);
    renderer.outputColorSpace = T.SRGBColorSpace;
    host.appendChild(renderer.domElement);
    this.renderer = renderer;

    const scene = this.scene;
    const colors = terrainColors(opts.place);
    scene.background = new T.Color(colors.sky);
    scene.fog = new T.Fog(colors.sky, 150, 280);
    this.camera = new T.PerspectiveCamera(38, host.clientWidth / Math.max(1, host.clientHeight), 0.3, battle.ships ? 1100 : 700);
    this.gradient = createToonGradient();
    const skylight = new T.HemisphereLight(0xeaf4ff, 0x5d6b3c, 1.6);
    scene.add(skylight);
    const sun = new T.DirectionalLight(0xfff1d6, 2.2);
    sun.position.set(-40, 80, 30);
    scene.add(sun);
    this.material = toonMaterial({ vertexColors: true, gradientMap: this.gradient });

    const ground = new T.Mesh(new T.PlaneGeometry(800, 800), toonMaterial({ color: colors.ground, gradientMap: this.gradient }));
    ground.rotation.x = -Math.PI / 2;
    const harbor = !!opts.castleLook?.harbor;
    if (harbor) ground.position.y = -0.4; // 항구의 돌마당과 겹치지 않게
    scene.add(ground);
    const fleet = battle.ships ? new MassFleet(battle, this.material, this.gradient) : null;
    if (fleet) {
      this.fleet = fleet;
      this.weather = new MassWeather(battle.weather, scene, [skylight, sun]);
      scene.add(this.weather.group);
      scene.remove(ground);
      scene.add(fleet.group);
      this.groundY = (x, z) => fleet.heightAt(x, z);
    }
    void buildMassTerrain(opts.place, this.material, this.gradient, battle.count, battle.wall, harbor).then((terrain) => {
      if (this.disposed) return;
      scene.remove(ground);
      ground.geometry.dispose();
      ground.material.dispose();
      scene.add(terrain.group);
      this.groundY = fleet ? (x, z) => Math.max(fleet.heightAt(x, z), terrain.heightAt(x, z)) : terrain.heightAt;
    });

    const make = (geo: T.BufferGeometry, max: number): T.InstancedMesh => {
      const m = new T.InstancedMesh(geo, this.material, max);
      m.instanceMatrix.setUsage(T.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      scene.add(m);
      return m;
    };
    this.arrows = make(buildArrow(), 2048);
    this.stones = make(buildStone(), 256);
    // 먼지는 반투명 구름: 인스턴스 색으로 짙은 흙빛 → 옅은 먼지빛으로 바랜다
    // 둥글고 부드러운 반투명 먼지 덩이 (각진 덩이는 바위처럼 보인다)
    const puff = new T.MeshLambertMaterial({ transparent: true, opacity: 0.62, depthWrite: false, emissive: 0x3d3324 });
    this.dust = new T.InstancedMesh(new T.SphereGeometry(1, 14, 10), puff, DUST_MAX);
    this.dust.instanceMatrix.setUsage(T.DynamicDrawUsage);
    this.dust.setColorAt(0, new T.Color());
    this.dust.frustumCulled = false;
    this.dust.count = 0;
    this.dust.renderOrder = 2;
    scene.add(this.dust);
    this.debris = make(buildStone(), DEBRIS_MAX);

    const ringGeo = new T.RingGeometry(0.92, 1, 48);
    ringGeo.rotateX(-Math.PI / 2);
    this.ring = new T.Mesh(ringGeo, new T.MeshBasicMaterial({ color: 0xffd76a, transparent: true, opacity: battle.ships ? 0.4 : 0.85, depthWrite: false }));
    this.ring.position.y = 0.06;
    this.ring.visible = false;
    scene.add(this.ring);
    const markGeo = new T.RingGeometry(0.6, 1.1, 24);
    markGeo.rotateX(-Math.PI / 2);
    this.marker = new T.Mesh(markGeo, new T.MeshBasicMaterial({ color: 0x9ee6ff, transparent: true, opacity: 0.9, depthWrite: false }));
    this.marker.position.y = 0.07;
    this.marker.visible = false;
    scene.add(this.marker);

    this.setBattle(battle);
    this.overview();
    this.bindInput();
  }

  /** 같은 명세의 새 전투로 바꾼다 (진형 바꾸기). 병사 수·병종이 다르면 메시도 다시 만든다. */
  setBattle(b: MassBattle): void {
    const sameShape =
      this.battle.count === b.count && this.groups.length > 0 && this.battle.kind.every((k, i) => k === b.kind[i] && this.battle.side[i] === b.side[i] && this.battle.look[i] === b.look[i]);
    this.battle = b;
    this.lastBattleTime = b.time;
    if (!sameShape) this.buildSoldiers();
    else for (const g of this.generals) g.placed = false;
    if (b.wall && !this.wallParts.length) this.buildWalls();
    this.prevX = new Float32Array(b.x);
    this.prevZ = new Float32Array(b.z);
    this.prevYaw = new Float32Array(b.yaw);
    this.prevPhase = new Float32Array(b.phase);
    this.fleet?.snapshot(b);
    this.queues = b.wall ? new LadderQueues(b, b.wall.z + 0.9, (x) => this.chiPush(x), CHI_DEPTH) : null;
  }

  private fineLook(): T.Material {
    return (this.fineMaterial ??= fineSoldierMaterial(this.gradient));
  }

  /** 느린 기기: 초당 25장도 못 그리는 때가 대부분이면 가벼운 병사로 바꾼다 (페이지를 새로 열 때까지 유지). */
  private watchPace(ms: number): void {
    // 탭을 떠났다 온 긴 멈춤은 세지 않는다
    if (!this.fine || ms > 400) return;
    this.pace[0] += 1;
    if (ms > SLOW_FRAME_MS) this.pace[1] += 1;
    if (this.pace[0] < PACE_FRAMES) return;
    if (this.pace[1] > PACE_FRAMES * 0.7) {
      slowDevice = true;
      this.fine = false;
      this.buildSoldiers();
    }
    this.pace = [0, 0];
  }

  private buildSoldiers(): void {
    const b = this.battle;
    for (const g of this.groups) {
      this.scene.remove(g.body, g.arm);
      g.body.geometry.dispose();
      g.arm.geometry.dispose();
    }
    for (const m of this.banners) {
      this.scene.remove(m);
      m.geometry.dispose();
    }
    if (this.shadows) {
      this.scene.remove(this.shadows);
      this.shadows.geometry.dispose();
    }
    this.groups = [];
    this.groupOf = new Uint8Array(b.count);
    this.slotOf = new Uint32Array(b.count);
    const keys = new Map<string, number[]>();
    for (let i = 0; i < b.count; i += 1) {
      const key = `${b.side[i]}:${b.kind[i]}:${b.look[i]}`;
      const list = keys.get(key) ?? [];
      list.push(i);
      keys.set(key, list);
    }
    for (const [key, members] of keys) {
      const [side, kind, look] = key.split(":").map(Number) as [number, MassKind, number];
      const fine = this.fine && !look;
      const mesh = fine ? buildFineSoldier(kind, side === 1) : look ? buildMassBeast(look as 1 | 2 | 3) : buildMassSoldier(kind, side === 1);
      const material = fine ? this.fineLook() : this.material;
      const body = new T.InstancedMesh(mesh.body, material, members.length);
      const arm = new T.InstancedMesh(mesh.arm, material, members.length);
      let gait: T.InstancedBufferAttribute | null = null;
      if (fine) {
        gait = new T.InstancedBufferAttribute(new Float32Array(members.length), 1);
        gait.setUsage(T.DynamicDrawUsage);
        body.geometry.setAttribute("gait", gait);
        arm.geometry.setAttribute("gait", gait);
      }
      for (const m of [body, arm]) {
        m.instanceMatrix.setUsage(T.DynamicDrawUsage);
        m.frustumCulled = false;
        this.scene.add(m);
      }
      members.forEach((i, k) => {
        this.groupOf[i] = this.groups.length;
        this.slotOf[i] = k;
      });
      this.groups.push({ body, arm, pivot: mesh.armPivot, beast: look !== 0, gait });
    }
    const shadowGeo = new T.CircleGeometry(0.55, 8);
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadows = new T.InstancedMesh(
      shadowGeo,
      new T.MeshBasicMaterial({ color: 0x223018, transparent: true, opacity: 0.28, depthWrite: false }),
      Math.max(1, b.count),
    );
    this.shadows.instanceMatrix.setUsage(T.DynamicDrawUsage);
    this.shadows.frustumCulled = false;
    this.shadows.position.y = 0.02;
    this.scene.add(this.shadows);
    // 깃발: 진영별 보통·선두 두 종류
    for (const enemy of [false, true]) {
      for (const lead of [false, true]) {
        const m = new T.InstancedMesh(buildBanner(enemy, lead), this.material, Math.max(1, b.squads.length));
        m.instanceMatrix.setUsage(T.DynamicDrawUsage);
        m.frustumCulled = false;
        m.count = 0;
        m.userData = { enemy, lead };
        this.scene.add(m);
        this.banners.push(m);
      }
    }
    this.buildGenerals();
  }

  private disposeGenerals(): void {
    for (const g of this.generals) {
      this.scene.remove(g.root);
      for (const c of g.root.children) {
        if (c instanceof T.Mesh && c.userData.generalShadow) {
          c.geometry.dispose();
          (c.material as T.Material).dispose();
        }
      }
      // 영주 모델은 Tripo 원본(캐시)을 공유하므로 모델 쪽 정리에 맡긴다
      g.lord?.dispose();
      g.mesh?.geometry.dispose();
    }
    this.generals = [];
  }

  private buildGenerals(): void {
    this.disposeGenerals();
    this.battle.squads.forEach((s, si) => {
      if (!s.general || s.look !== 0) return;
      const root = new T.Group();
      let lord: LordModel | null = null, mesh: T.Mesh | null = null;
      let gait: T.InstancedBufferAttribute | null = null;
      if (s.general.lordId) {
        lord = makeLord(lordDesign(s.general.lordId).id, this.gradient);
        const h = new T.Box3().setFromObject(lord.root).getSize(new T.Vector3()).y || 1;
        lord.root.scale.setScalar(GENERAL_HEIGHT / h);
        root.add(lord.root);
      } else {
        if (this.fine) {
          const horse = new T.InstancedMesh(buildFineGeneral(s.side === 1), this.fineLook(), 1);
          horse.setMatrixAt(0, new T.Matrix4());
          gait = new T.InstancedBufferAttribute(new Float32Array(1), 1);
          gait.setUsage(T.DynamicDrawUsage);
          horse.geometry.setAttribute("gait", gait);
          horse.frustumCulled = false;
          mesh = horse;
        } else mesh = new T.Mesh(buildMassGeneral(s.side === 1), this.material);
        mesh.scale.setScalar(0.62 * 1.2);
        root.add(mesh);
      }
      const shadow = new T.Mesh(new T.CircleGeometry(lord ? 0.7 : 1.1, 10), new T.MeshBasicMaterial({ color: 0x223018, transparent: true, opacity: 0.3, depthWrite: false }));
      shadow.rotation.x = -Math.PI / 2;
      shadow.position.y = 0.03;
      shadow.userData.generalShadow = true;
      root.add(shadow);
      root.visible = false;
      this.scene.add(root);
      this.generals.push({ side: s.side, cmd: s.cmd, home: si, squad: si, root, lord, mesh, gait, x: 0, z: 0, yaw: s.yaw, placed: false, stride: 0 });
    });
  }

  /**
   * 장수는 이끄는 부대 대열 바로 뒤 가운데에 선다 (화면 표시만, 전투 계산과 무관).
   * 처음 부대가 무너지면 같은 지휘관의 남은 부대로 옮기고, 모두 무너지면 사라진다.
   */
  private drawGenerals(px: (i: number) => number, pz: (i: number) => number, dt: number, ms: number): void {
    const b = this.battle;
    for (const g of this.generals) {
      let si = b.squads[g.home]!.alive > 0 ? g.home : -1;
      if (si < 0 && g.cmd >= 0) {
        let best = 0;
        b.squads.forEach((s, k) => {
          if (s.side === g.side && s.cmd === g.cmd && s.alive > best) { best = s.alive; si = k; }
        });
      }
      if (si < 0) {
        g.root.visible = false;
        continue;
      }
      g.squad = si;
      const s = b.squads[si]!;
      let cx = 0, cz = 0, n = 0, wallUp = false;
      for (const m of s.members) {
        if (b.state[m]! >= STATE_DYING) continue;
        cx += px(m);
        cz += pz(m);
        n += 1;
        if (!wallUp && onWall(b, m)) wallUp = true;
      }
      if (!n) {
        g.root.visible = false;
        continue;
      }
      cx /= n;
      cz /= n;
      // 대열 뒤끝 (진행 방향 반대쪽)
      const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
      let back = 0;
      for (const m of s.members) {
        if (b.state[m]! >= STATE_DYING) continue;
        back = Math.min(back, (px(m) - cx) * fx + (pz(m) - cz) * fz);
      }
      // 성벽 위 수비대의 장수는 성벽 안쪽 땅에 선다
      const off = back - (wallUp ? 4.5 : 2.4);
      const tx = cx + fx * off, tz = cz + fz * off;
      // 배에서는 갑판과 함께 움직이므로 바로 따라붙고 걷지 않는다
      const k = g.placed && !b.ships ? Math.min(1, dt * 2.5) : 1;
      const ox = g.x, oz = g.z;
      g.x += (tx - g.x) * k;
      g.z += (tz - g.z) * k;
      g.yaw = g.placed ? lerpAngle(g.yaw, s.yaw, Math.min(1, dt * 3)) : s.yaw;
      g.placed = true;
      const speed = dt > 0 && !b.ships ? Math.hypot(g.x - ox, g.z - oz) / dt : 0;
      g.root.visible = true;
      g.root.position.set(g.x, this.groundY(g.x, g.z), g.z);
      g.root.rotation.y = g.yaw;
      if (speed > 0.25) g.stride += dt * Math.min(9, 3 + speed * 1.5);
      if (g.lord) {
        if (speed > 0.25) g.lord.stride(g.stride);
        g.lord.animate(ms);
      } else if (g.mesh) {
        g.mesh.position.y = speed > 0.25 ? Math.abs(Math.sin(g.stride)) * 0.12 : 0;
        if (g.gait) {
          const was = g.gait.getX(0);
          g.gait.setX(0, was + ((speed > 0.25 ? Math.sin(g.stride) * GAIT_SWING : 0) - was) * Math.min(1, dt * 14));
          g.gait.needsUpdate = true;
        }
      }
    }
  }

  private buildWalls(): void {
    const w = this.battle.wall;
    if (!w) return;
    // 사다리: 보병이 붙은 자리에 하나씩 (자리는 LadderQueues가 정한다)
    this.ladders = new T.InstancedMesh(buildLadder(), this.material, 160);
    this.ladders.instanceMatrix.setUsage(T.DynamicDrawUsage);
    this.ladders.frustumCulled = false;
    this.ladders.count = 0;
    this.scene.add(this.ladders);
    // 성은 성 화면과 같은 모델로 세운다 (성 모습이 없으면 지방 성 기본값)
    this.castle = new MassCastle(w, this.opts.castleLook ?? defaultCastleLook("noble"), this.opts.wallLevel ?? 1, () => this.useCastleWalls());
    this.scene.add(this.castle.group);
    // 무너진 구간의 잔해 (서 있는 성벽은 성 화면 모델 조각으로 세운다)
    const rubble = buildRubble(w.segW, this.castle.tier);
    for (let k = 0; k < w.hp.length; k += 1) {
      const r = new T.Mesh(rubble, this.material);
      r.position.set(segmentCenter(w, k), 0, w.z);
      r.visible = false;
      this.scene.add(r);
      this.wallParts.push({ seg: k, standing: [], rubble: r, fellAt: null });
    }
    // 목책이나 이미 받아 둔 성벽은 MassCastle을 만드는 도중에 다 세워져, 위의 알림이 this.castle보다 먼저 온다
    this.useCastleWalls();
  }

  /** Tripo 성벽을 다 받으면 앞 성벽 구간을 그 조각으로 바꾼다 */
  private useCastleWalls(): void {
    const c = this.castle;
    if (!c || this.disposed) return;
    for (const part of this.wallParts) {
      const pieces = c.front.get(part.seg);
      if (!pieces?.length) continue;
      part.standing = pieces;
    }
    if (c.walkY !== null) this.walkY = c.walkY;
  }

  // ── 카메라 ─────────────────────────────────────────────────────────────

  /** 양 진영이 다 보이게 */
  overview(): void {
    const w = this.battle.wall;
    this.focus.set(0, 0, w ? w.z + 18 : 0);
    this.distance = w ? 105 : this.battle.ships ? this.fleetView().distance : 95;
    this.camYaw = 0.45;
    // 출전 창은 조종판보다 높아서 배를 더 위로 올리고 조금 멀리서 본다
    if (this.battle.ships) {
      this.distance *= 1.25;
      this.focus.set(Math.sin(this.camYaw) * this.distance * 0.24, 0, Math.cos(this.camYaw) * this.distance * 0.24);
    }
    this.follow = false;
    this.placeCamera();
  }

  followFight(): void {
    this.follow = true;
    this.distance = Math.min(this.distance, this.battle.wall ? 95 : this.battle.ships ? Infinity : 84);
  }

  /** 싸우는 배가 모두 들어오는 자리와 거리 */
  private fleetView(): { x: number; z: number; distance: number } {
    const live = (this.battle.ships ?? []).filter((s) => s.sunkAt === null && s.crew[0] + s.crew[1] > 0);
    const list = live.length ? live : this.battle.ships!;
    const xs = list.map((s) => s.x), zs = list.map((s) => s.z);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    // 세로 화면에서는 뱃머리까지 좌우로 다 들어오게 더 물러난다 (0.69 = 거리 1에서 보이는 높이)
    const distance = Math.min(460, Math.max(205, 150 + z1 - z0, (x1 - x0 + 60) / (0.69 * Math.min(1.5, this.camera.aspect))));
    // 화면 아래 조종판에 배가 가리지 않게 싸움터를 위로 올린다 (카메라 쪽으로 물러난 곳을 본다)
    const back = distance * 0.12;
    return { x: (x0 + x1) / 2 + Math.sin(this.camYaw) * back, z: (z0 + z1) / 2 + Math.cos(this.camYaw) * back, distance };
  }

  /** 흘러가는 쪽([동, 북])을 화면에서 본 각도 (위쪽이 0, 시계 방향) */
  flowAngle([east, north]: readonly [number, number]): number {
    const d = this.camera.getWorldDirection(new T.Vector3());
    return Math.atan2(east * -d.z - north * d.x, east * d.x - north * d.z);
  }

  /** 부대 시점: 부대의 진행 방향 반대쪽 뒤, 5m 위에서 부대를 지켜본다. -1이면 전장 보기로. */
  setPov(squad: number): void {
    const was = this.pov;
    if (this.battle.ships) {
      // 해상전은 배 시점: 고물 뒤 위에서 뱃머리 쪽을 본다 (squad = 배 번호)
      this.pov = this.battle.ships[squad] ? squad : -1;
      this.povTurn = 0;
      if (was < 0) this.povPos.copy(this.camera.position);
      if (was < 0) this.povAt.copy(this.focus);
      this.camera.fov = this.pov >= 0 ? 55 : 38;
      this.camera.updateProjectionMatrix();
      this.placeCamera();
      return;
    }
    const q = squad >= 0 ? this.battle.squads[squad] : undefined;
    this.pov = q ? squad : -1;
    if (q) {
      this.povYaw = q.yaw;
      this.povTurn = 0;
      this.povBack = this.squadBack(squad);
      const fx = Math.sin(q.yaw), fz = Math.cos(q.yaw);
      this.povPos.set(q.ax - fx * (this.povBack + POV_BEHIND), POV_HEIGHT, q.az - fz * (this.povBack + POV_BEHIND));
      this.povAt.set(q.ax, 0, q.az);
      this.camera.fov = 55;
    } else {
      this.camera.fov = 38;
      const old = was >= 0 ? this.battle.squads[was] : undefined;
      if (old) this.focus.set(old.ax, 0, old.az);
      this.distance = Math.min(this.distance, 60);
    }
    this.camera.updateProjectionMatrix();
    this.placeCamera();
  }

  /** 부대 무게중심에서 가장 뒤에 선 병사까지 거리 */
  private squadBack(squad: number): number {
    const b = this.battle;
    const q = b.squads[squad];
    if (!q) return 6;
    const fx = Math.sin(q.yaw), fz = Math.cos(q.yaw);
    let back = 1;
    for (const m of q.members) {
      if (b.state[m]! >= STATE_DYING) continue;
      back = Math.max(back, -((b.x[m]! - q.ax) * fx + (b.z[m]! - q.az) * fz));
    }
    return Math.min(30, back);
  }

  getPov(): number {
    return this.pov;
  }

  private placeCamera(): void {
    const c = this.camera;
    c.position.set(
      this.focus.x + Math.sin(this.camYaw) * Math.cos(this.pitch) * this.distance,
      this.focus.y + Math.sin(this.pitch) * this.distance,
      this.focus.z + Math.cos(this.camYaw) * Math.cos(this.pitch) * this.distance,
    );
    // 산이나 언덕 속으로 들어가지 않게
    c.position.y = Math.max(c.position.y, this.groundY(c.position.x, c.position.z) + 12);
    c.lookAt(this.focus);
    // 멀리서 볼수록 안개도 물린다 (줌아웃하면 전장이 안개에 묻히지 않게)
    const fog = this.scene.fog;
    if (fog instanceof T.Fog) {
      fog.near = this.distance + 70;
      fog.far = this.distance + 240;
    }
  }

  private bindInput(): void {
    const canvas = this.renderer.domElement;
    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerup", this.onUp);
    canvas.addEventListener("pointercancel", this.onUp);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    window.addEventListener("resize", this.onResize);
  }

  private farthest(): number {
    return this.battle.ships ? 460 : 260;
  }

  private onDown = (e: PointerEvent): void => {
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, at: performance.now() });
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private onMove = (e: PointerEvent): void => {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    if (this.pointers.size === 2) {
      this.pointers.set(e.pointerId, { ...prev, x: e.clientX, y: e.clientY });
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      if (this.pinch && this.pov < 0) this.distance = Math.min(this.farthest(), Math.max(14, this.distance * (this.pinch / d)));
      this.pinch = d;
      this.placeCamera();
      return;
    }
    const dx0 = e.clientX - prev.x, dy0 = e.clientY - prev.y;
    this.pointers.set(e.pointerId, { ...prev, x: e.clientX, y: e.clientY });
    if (this.pov >= 0) {
      // 부대 시점: 좌우로 끌면 부대 둘레를 돌아본다
      this.povTurn -= dx0 * 0.006;
      return;
    }
    if (Math.hypot(e.clientX - prev.sx, e.clientY - prev.sy) < 6) return;
    this.follow = false;
    const k = this.distance / this.host.clientHeight;
    const dx = dx0 * k, dy = dy0 * k;
    this.focus.x -= dx * Math.cos(this.camYaw) + dy * Math.sin(this.camYaw) * 1.4;
    this.focus.z -= -dx * Math.sin(this.camYaw) + dy * Math.cos(this.camYaw) * 1.4;
    this.placeCamera();
  };

  private onUp = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    const single = this.pointers.size === 1;
    this.pointers.delete(e.pointerId);
    this.pinch = 0;
    if (!p || !single || e.type === "pointercancel") return;
    const moved = Math.hypot(e.clientX - p.sx, e.clientY - p.sy);
    if (moved > 8 || performance.now() - p.at > 450 || this.pov >= 0) return;
    const squad = this.ownSquadAt(e.clientX, e.clientY);
    if (squad >= 0) {
      this.opts.onSquadTap?.(squad);
      return;
    }
    const hit = this.groundAt(e.clientX, e.clientY);
    if (hit) this.opts.onGroundTap?.(hit.x, hit.z);
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (this.pov >= 0) return;
    this.distance = Math.min(this.farthest(), Math.max(14, this.distance * Math.exp(e.deltaY * 0.001)));
    this.placeCamera();
  };

  private onResize = (): void => {
    const el = this.host;
    this.renderer.setSize(el.clientWidth, el.clientHeight);
    this.camera.aspect = el.clientWidth / Math.max(1, el.clientHeight);
    this.camera.updateProjectionMatrix();
  };

  /** 누른 자리에 그려진 우리 병사나 장수의 부대 (없으면 -1). 사다리·성벽 위 병사도 맞도록 그린 위치에서 찾는다. */
  private ownSquadAt(clientX: number, clientY: number): number {
    const b = this.battle;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const foot = new T.Vector3(), head = new T.Vector3();
    const toScreen = (v: T.Vector3): void => {
      v.project(this.camera);
      v.set(rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height, v.z);
    };
    let best = -1, bestD = Infinity;
    // foot에 넣어 둔 발 위치가 누른 자리에서 가장 가까우면 그 부대로 정한다
    const consider = (squad: number): void => {
      head.copy(foot).setY(foot.y + 1.8);
      toScreen(foot);
      toScreen(head);
      if (foot.z > 1) return;
      // 손가락으로도 누르기 쉽게 최소 16px, 확대하면 병사 키만큼까지 (대열 사이 틈을 눌러도 잡힌다)
      const reach = Math.max(16, Math.hypot(head.x - foot.x, head.y - foot.y));
      const d = Math.hypot((foot.x + head.x) / 2 - clientX, (foot.y + head.y) / 2 - clientY);
      if (d <= reach && d < bestD) {
        bestD = d;
        best = squad;
      }
    };
    for (let i = 0; i < b.count; i += 1) {
      if (b.side[i] !== 0 || b.state[i]! >= STATE_DYING) continue;
      foot.fromArray(this.groups[this.groupOf[i]!]!.body.instanceMatrix.array, this.slotOf[i]! * 16 + 12);
      consider(b.squad[i]!);
    }
    for (const g of this.generals) {
      if (g.side !== 0 || !g.root.visible) continue;
      foot.copy(g.root.position);
      consider(g.squad);
    }
    return best;
  }

  private groundAt(clientX: number, clientY: number): { x: number; z: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new T.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new T.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = new T.Vector3();
    return ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 1, 0), 0), hit) ? { x: hit.x, z: hit.z } : null;
  }

  // ── 표시 ───────────────────────────────────────────────────────────────

  setLabels(els: Array<HTMLElement | null>): void {
    this.labels = els;
  }

  /** 해상전에서는 부대 대신 배 번호 */
  setSelected(sel: number | "all" | null): void {
    this.selected = sel;
    if (this.fleet) this.fleet.selected = typeof sel === "number" ? sel : -1;
  }

  setMarker(at: { x: number; z: number } | null): void {
    this.markerAt = at;
  }

  /** 다음 계산 전에 지금 위치를 보간 시작점으로 둔다 */
  snapshot(): void {
    const b = this.battle;
    this.prevX.set(b.x);
    this.prevZ.set(b.z);
    this.prevYaw.set(b.yaw);
    this.prevPhase.set(b.phase);
    this.fleet?.snapshot(b);
  }

  /** 보던 병사가 쓰러지면 같은 부대(없으면 같은 편)의 다른 병사로 */
  /** 보던 부대가 무너지면 같은 편 다른 부대로 옮긴다 */
  private keepPov(): void {
    const b = this.battle;
    if (b.ships) {
      const ours = b.ships.map((s) => s.side === 0 && s.sunkAt === null && s.crew[0] > 0);
      const next = ours.indexOf(true);
      if (ours[this.pov] || next < 0) return;
      this.pov = next;
      this.opts.onPovChange?.(next);
      return;
    }
    const q = b.squads[this.pov];
    if (!q || q.alive > 0) return;
    const next = b.squads.findIndex((o) => o.side === q.side && o.alive > 0);
    if (next < 0) return;
    this.pov = next;
    this.povBack = this.squadBack(next);
    this.opts.onPovChange?.(next);
  }


  render(alpha: number): void {
    if (this.disposed) return;
    const now = performance.now();
    if (this.lastFrame) this.watchPace(now - this.lastFrame);
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 0.016;
    this.lastFrame = now;
    const b = this.battle;
    const a = Math.max(0, Math.min(1, alpha));
    const live = b.winner === null;
    const extra = live ? a * DT : 0;
    const px = (i: number): number => this.prevX[i]! + (b.x[i]! - this.prevX[i]!) * a;
    const pz = (i: number): number => this.prevZ[i]! + (b.z[i]! - this.prevZ[i]!) * a;

    this.fleet?.update(b, a, b.time + extra);
    // 카메라
    if (this.pov >= 0 && this.fleet) {
      this.keepPov();
      const { x, z, yaw } = this.fleet.pose(this.pov);
      const at = yaw + this.povTurn, fx = Math.cos(at), fz = -Math.sin(at), k = Math.min(1, dt * 2.5);
      this.povPos.lerp(new T.Vector3(x - fx * 90, 32, z - fz * 90), k);
      this.povAt.lerp(new T.Vector3(x - fx * 2, 0, z - fz * 2), k);
      this.camera.position.copy(this.povPos);
      this.camera.lookAt(this.povAt);
    } else if (this.follow && live && b.ships) {
      const to = this.fleetView(), k = Math.min(1, dt * 0.8);
      this.focus.lerp(this.followTo.set(to.x, 0, to.z), k);
      this.distance += (to.distance - this.distance) * k;
      this.placeCamera();
    } else if (this.pov >= 0) {
      this.keepPov();
      const q = b.squads[this.pov]!;
      if ((b.tick & 15) === 3) this.povBack += (this.squadBack(this.pov) - this.povBack) * 0.5;
      // 진행 방향: 움직이는 부대는 가는 쪽, 멈춘 부대는 대열이 보는 쪽
      if (this.pointers.size === 0) {
        this.povYaw = lerpAngle(this.povYaw, q.yaw, Math.min(1, dt * 1.2));
        this.povTurn *= Math.max(0, 1 - dt * 0.4);
      }
      const yaw = this.povYaw + this.povTurn;
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      let lift = 0;
      for (const m of q.members) {
        if (b.state[m]! < STATE_DYING) {
          lift = onWall(b, m) ? this.walkY : this.groundY(q.ax, q.az);
          break;
        }
      }
      const back = this.povBack + POV_BEHIND;
      // 부대 바로 뒤(진행 방향 반대쪽), 땅에서 5m 위에 떠서 부대와 그 앞을 내려다본다
      const ex = q.ax - fx * back, ez = q.az - fz * back;
      const eye = new T.Vector3(ex, POV_HEIGHT + Math.max(lift, this.groundY(ex, ez)), ez);
      const at = new T.Vector3(q.ax + fx * 8, lift * 0.8, q.az + fz * 8);
      const k = Math.min(1, dt * 3);
      this.povPos.lerp(eye, k);
      this.povAt.lerp(at, k);
      this.camera.position.copy(this.povPos);
      this.camera.lookAt(this.povAt);
    } else if (this.follow && live) {
      if ((b.tick & 7) === 1) {
        // 지금 보는 곳에서 가장 가까운 근접전을 따라간다 (여러 싸움터의 평균은 빈 땅이 된다)
        let best = -1, bestD = Infinity;
        for (let i = 0; i < b.count; i += 1) {
          if (b.state[i] !== STATE_FIGHT || b.kind[i] === KIND_ARCHER || isGun(b.kind[i]!)) continue;
          const d = Math.hypot(b.x[i]! - this.focus.x, b.z[i]! - this.focus.z);
          if (d < bestD) { bestD = d; best = i; }
        }
        if (best >= 0) this.followTo.set(b.x[best]!, 0, b.z[best]!);
        else {
          const own = b.squads.filter((s) => s.side === 0 && s.alive > 0);
          if (own.length) {
            const ox = own.reduce((s, q) => s + q.ax, 0) / own.length;
            const oz = own.reduce((s, q) => s + q.az, 0) / own.length;
            // 공성전은 아군과 성벽 사이를 본다 (성이 화면에 들어오게)
            this.followTo.set(ox * 0.5, 0, b.wall ? (oz + b.wall.z) / 2 : oz - 12);
          }
        }
      }
      this.focus.lerp(this.followTo, Math.min(1, dt * 0.8));
      this.placeCamera();
    }

    this.weather?.update(this.camera, now / 1000, dt);
    this.drawSoldiers(a, extra, px, pz, dt);
    this.drawBanners(px, pz);
    this.drawGenerals(px, pz, dt, now);
    this.drawProjectiles(extra);
    this.drawWalls(b.time + extra);
    this.drawSelection();
    this.renderer.render(this.scene, this.camera);
  }

  /** 치가 선 자리의 공격군은 치 앞면으로 밀어 그린다 (계산에서는 치가 길을 막지 않는다) */
  private chiPush(x: number): number {
    const w = this.battle.wall;
    let push = 0;
    for (const k of w?.chi ?? []) {
      if (w!.hp[k]! > 0) push = Math.max(push, CHI_DEPTH * Math.min(1, Math.max(0, CHI_HALF_W + 1 - Math.abs(x - segmentCenter(w!, k)))));
    }
    return push;
  }

  private drawSoldiers(a: number, extra: number, px: (i: number) => number, pz: (i: number) => number, dt: number): void {
    const b = this.battle;
    const shadowArr = this.shadows!.instanceMatrix.array;
    const w = b.wall;
    const faceZ = w ? w.z + 0.9 : 0;
    const ladderTop = this.walkY + 0.9;
    const queues = this.queues;
    // 배속으로 볼 때도 전투와 같은 빠르기로 오르게 전투 시간으로 움직인다
    const battleTime = b.time + a * DT;
    queues?.update(Math.max(0, battleTime - this.lastBattleTime), this.walkY - 0.75, ladderTop);
    this.lastBattleTime = battleTime;
    for (let i = 0; i < b.count; i += 1) {
      const g = this.groups[this.groupOf[i]!]!;
      const o = this.slotOf[i]! * 16;
      const bodyArr = g.body.instanceMatrix.array, armArr = g.arm.instanceMatrix.array;
      const st = b.state[i]!;
      if (st === STATE_GONE) {
        bodyArr.fill(0, o, o + 16);
        armArr.fill(0, o, o + 16);
        shadowArr.fill(0, i * 16, i * 16 + 16);
        continue;
      }
      const kind = b.kind[i]! as MassKind;
      let x = px(i);
      let z = pz(i);
      // 사다리 줄에 선 공격 보병은 줄 자리에 그린다 (맨 앞부터 차례로 오르고, 쓰러지면 떨어진다)
      const queued = !!queues?.on[i];
      const waiting = queued && queues.inQueue(i) && queues.y[i]! < 0.05;
      const climbing = queued && queues.y[i]! > 0.05;
      if (queued) {
        x = queues.x[i]!;
        z = queues.z[i]!;
      } else if (w && b.side[i] === 0 && z >= w.z) {
        const push = this.chiPush(x);
        if (push > 0) z = Math.max(z, faceZ + push + (z - w.z) * 0.1);
      }
      const yawA = queued && queues.inQueue(i) ? Math.PI : lerpAngle(this.prevYaw[i]!, b.yaw[i]!, a);
      const stepping = queued && queues.moving[i] === 1;
      const ph = stepping ? this.lastFrame * 0.009 + i : queued ? 0 : this.prevPhase[i]! + (b.phase[i]! - this.prevPhase[i]!) * a;
      // 뒤에서 기다리는 병사는 무기를 휘두르지 않는다
      const sw = waiting ? Infinity : b.swing[i]! + extra;
      const scale = SCALE[kind];
      let y = onWall(b, i) ? this.walkY : climbing ? queues.y[i]! : this.groundY(x, z);
      let pitchA = 0, swing = 0;
      if (st === STATE_DYING) {
        const d = b.deathT[i]! + extra;
        pitchA = -Math.min(1, d / 0.35) * (g.beast ? 0.2 : kind === KIND_CAVALRY ? 0.5 : isGun(kind) ? 0.25 : 1.45);
        y -= Math.max(0, d - (DEATH_SECONDS - 1)) * 0.9;
        if (kind === KIND_SIEGE) swing = -0.55;
        if (g.beast) swing = 0.4;
      } else if (g.beast) {
        y += Math.abs(Math.sin(ph)) * 0.1;
        swing = sw < 0.45 ? 0.55 * Math.sin((sw / 0.45) * Math.PI) : Math.sin(ph) * 0.08;
      } else if (kind === KIND_SIEGE) {
        // 던지는 팔: 쉬면 바구니가 뒤로 내려가 있고, 쏘면 앞으로 넘겼다가 천천히 다시 당긴다
        swing = sw < 0.28 ? -0.55 + 2.6 * Math.sin(((sw / 0.28) * Math.PI) / 2) : sw < 4.5 ? 2.05 - 2.6 * Math.min(1, (sw - 0.28) / 4) : -0.55;
        y += Math.abs(Math.sin(ph)) * 0.03;
      } else if (kind === KIND_CANNON) {
        // 쏘면 포신이 튀어 올랐다가 가라앉는다
        swing = -0.06 - (sw < 0.6 ? 0.22 * (1 - sw / 0.6) : 0);
      } else {
        y += Math.abs(Math.sin(ph)) * (kind === KIND_CAVALRY ? 0.18 : 0.12);
        if (st === STATE_FIGHT && kind === KIND_ARCHER) {
          swing = -1.35 + (sw < 0.25 ? Math.sin((sw / 0.25) * Math.PI) * 0.35 : 0);
        } else if (sw < 0.45) {
          // 내려치기: 뒤로 들었다가 앞으로
          const p = sw / 0.45;
          swing = p < 0.35 ? -1.9 * (p / 0.35) : -1.9 + 3.0 * ((p - 0.35) / 0.65);
          pitchA = 0.18 * Math.sin(p * Math.PI);
        } else {
          swing = Math.sin(ph) * 0.35;
        }
      }
      writeMatrix(bodyArr, o, x, y, z, yawA, pitchA, scale);
      if (g.gait) {
        const slot = this.slotOf[i]!;
        if (isGun(kind)) {
          g.gait.setX(slot, ph * WHEEL_TURN);
        } else {
          // 걸을 때만 다리를 흔들고, 멈추면 천천히 모은다
          const moving = queued ? stepping : st !== STATE_DYING && Math.abs(b.phase[i]! - this.prevPhase[i]!) > 0.02;
          const rest = st === STATE_FIGHT && kind !== KIND_CAVALRY ? 0.2 : 0;
          const was = g.gait.getX(slot);
          g.gait.setX(slot, was + ((moving ? Math.sin(ph) * GAIT_SWING : rest) - was) * Math.min(1, dt * 14));
        }
      }
      // 팔: 몸통 회전을 거친 회전축 위치 + 몸통 기울기에 휘두르기를 더한 회전
      const p = g.pivot;
      const cy = Math.cos(yawA), sy = Math.sin(yawA), cx = Math.cos(pitchA), sx = Math.sin(pitchA);
      const py = p.y * cx - p.z * sx, pz0 = p.y * sx + p.z * cx;
      writeMatrix(
        armArr,
        o,
        x + (p.x * cy + pz0 * sy) * scale,
        y + py * scale,
        z + (-p.x * sy + pz0 * cy) * scale,
        yawA,
        pitchA + swing,
        scale,
      );
      writeMatrix(shadowArr, i * 16, x, climbing ? 0 : y, z, 0, 0, kind === KIND_CAVALRY || g.beast ? 1.6 : isGun(kind) ? 2.8 : 1);
    }
    if (this.ladders) {
      // 밑동은 성벽 면 1.5m 앞, 꼭대기는 여장 위
      const lean = Math.atan2(LADDER_FOOT, ladderTop);
      const len = Math.hypot(LADDER_FOOT, ladderTop);
      const m = new T.Matrix4(), q = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -lean);
      const pos = new T.Vector3(), scl = new T.Vector3(1, len, 1);
      let n = 0;
      for (const l of queues?.ladders ?? []) {
        if (!l.placed) continue;
        pos.set(l.x, 0, l.z);
        m.compose(pos, q, scl);
        this.ladders.setMatrixAt(n, m);
        n += 1;
      }
      this.ladders.count = n;
      this.ladders.instanceMatrix.needsUpdate = true;
    }
    for (const g of this.groups) {
      g.body.instanceMatrix.needsUpdate = true;
      g.arm.instanceMatrix.needsUpdate = true;
      if (g.gait) g.gait.needsUpdate = true;
    }
    this.shadows!.instanceMatrix.needsUpdate = true;
  }

  private leaderOf(si: number): number {
    const b = this.battle;
    const s = b.squads[si]!;
    for (const m of s.members) if (b.state[m]! < STATE_DYING) return m;
    return -1;
  }

  private drawBanners(px: (i: number) => number, pz: (i: number) => number): void {
    const b = this.battle;
    const counts = this.banners.map(() => 0);
    const v = new T.Vector3();
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const pin = (label: HTMLElement, x: number, y: number, z: number): void => {
      v.set(x, y, z).project(this.camera);
      const off = v.z > 1 || v.x < -1.2 || v.x > 1.2 || v.y < -1.2 || v.y > 1.2;
      label.style.display = off ? "none" : "";
      if (!off) label.style.transform = `translate3d(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px, 0) translate(-50%, -100%)`;
    };
    b.ships?.forEach((ship, k) => {
      const label = this.labels[k];
      if (!label) return;
      if (ship.sunkAt !== null || !this.fleet) label.style.display = "none";
      else {
        const { x, z } = this.fleet.pose(k);
        pin(label, x, 21, z);
      }
    });
    b.squads.forEach((s, si) => {
      const label = b.ships ? null : this.labels[si];
      const lead = this.leaderOf(si);
      if (lead < 0 || s.alive <= 0) {
        if (label) label.style.display = "none";
        return;
      }
      const x = px(lead), z = pz(lead);
      const y = onWall(b, lead) ? this.walkY : this.groundY(x, z);
      const k = (s.side === 1 ? 2 : 0) + (s.lead ? 1 : 0);
      const mesh = this.banners[k]!;
      const n = counts[k]!;
      writeMatrix(mesh.instanceMatrix.array, n * 16, x + 0.35, y, z, this.battle.yaw[lead]!, 0, s.kind === KIND_CAVALRY ? 1.15 : 1);
      counts[k] = n + 1;
      if (label) {
        pin(label, x, y + 4.6 + (s.kind === KIND_CAVALRY ? 0.8 : 0), z);
      }
    });
    this.banners.forEach((m, k) => {
      m.count = counts[k]!;
      m.instanceMatrix.needsUpdate = true;
    });
  }

  private drawProjectiles(extra: number): void {
    const b = this.battle;
    const arrowArr = this.arrows.instanceMatrix.array;
    let n = 0;
    for (const ar of b.arrows) {
      const t = ar.t + extra;
      if (!ar.active || t < 0 || n >= 2048) continue;
      const p = Math.min(1, t / ar.duration);
      const dist = Math.hypot(ar.toX - ar.fromX, ar.toZ - ar.fromZ);
      const arc = dist * 0.22;
      const x = ar.fromX + (ar.toX - ar.fromX) * p;
      const z = ar.fromZ + (ar.toZ - ar.fromZ) * p;
      // 손 높이(1.1)에서 떠서 과녁 몸통 높이(0.6)로 떨어진다
      const y = this.groundY(ar.fromX, ar.fromZ) * (1 - p) + this.groundY(ar.toX, ar.toZ) * p + 1.1 - 0.5 * p + arc * 4 * p * (1 - p);
      const vy = -0.5 + arc * 4 * (1 - 2 * p);
      writeMatrix(arrowArr, n * 16, x, y, z, Math.atan2(ar.toX - ar.fromX, ar.toZ - ar.fromZ), -Math.atan2(vy, dist), 1.35);
      n += 1;
    }
    this.arrows.count = n;
    this.arrows.instanceMatrix.needsUpdate = true;

    const stoneArr = this.stones.instanceMatrix.array;
    n = 0;
    for (const st of b.stones) {
      const t = st.t + extra;
      if (!st.active || t < 0 || n >= 256) continue;
      const p = Math.min(1, t / st.duration);
      const dist = Math.hypot(st.toX - st.fromX, st.toZ - st.fromZ);
      // 팔이 정점에 오른 바구니 높이(약 3.6)에서 떠나 높게 날아 땅에 떨어진다
      const x = st.fromX + (st.toX - st.fromX) * p;
      const z = st.fromZ + (st.toZ - st.fromZ) * p;
      const y = this.groundY(st.fromX, st.fromZ) * (1 - p) + this.groundY(st.toX, st.toZ) * p +
        (st.kind === KIND_CANNON ? 1 - 0.7 * p + dist * 0.1 * p * (1 - p) : 3.6 - 3.3 * p + dist * 0.3 * 4 * p * (1 - p));
      writeMatrix(stoneArr, n * 16, x, y, z, p * 9, p * 7, st.kind === KIND_CANNON ? 0.45 : 0.85);
      n += 1;
    }
    this.stones.count = n;
    this.stones.instanceMatrix.needsUpdate = true;

    this.drawImpacts(extra);
  }

  /**
   * 투석 적중: 땅을 때린 자리에서 흙먼지가 고리처럼 낮게 퍼지고, 가운데서 먼지 기둥이 솟고,
   * 흙·돌 조각이 사방으로 튀었다가 떨어진다. 성벽에 맞으면 맞은 높이에서 터지고 조각이 성벽 아래로 쏟아진다.
   */
  private drawImpacts(extra: number): void {
    const b = this.battle;
    const dustArr = this.dust.instanceMatrix.array;
    const debrisArr = this.debris.instanceMatrix.array;
    const color = this.dustColor;
    let n = 0, m = 0;
    const falls = this.wallParts.flatMap(({ seg, fellAt }) => {
      if (!b.wall || fellAt === null) return [];
      const x = segmentCenter(b.wall, seg), z = b.wall.z;
      return [-0.35, 0, 0.35].map((f) => ({ x: x + f * b.wall!.segW, z, at: fellAt + Math.abs(f) * 0.4, wall: true }));
    });
    for (const im of [...falls, ...b.impacts]) {
      const age = b.time + extra - im.at;
      if (age < 0 || age > IMPACT_LIFE) continue;
      const seed = Math.abs(Math.sin(im.at * 12.9898 + im.x * 78.233 + im.z * 37.719)) * 43758.5453;
      const rnd = (k: number): number => {
        const v = Math.sin(seed + k * 91.7) * 43758.5453;
        return v - Math.floor(v);
      };
      const floor = this.groundY(im.x, im.z);
      const baseY = floor + (im.wall && !b.ships ? 2.2 : 0);
      // 바다에 떨어진 돌은 흙먼지 대신 물기둥을 올린다
      const splash = !!b.ships && floor === SEA_Y;
      const out = 1 - Math.pow(1 - Math.min(1, age / 0.9), 3);
      const fade = age < 1.1 ? 1 : 1 - (age - 1.1) / (IMPACT_LIFE - 1.1);
      // 1) 바닥으로 퍼지는 먼지 고리
      for (let k = 0; k < 9 && n < DUST_MAX; k += 1) {
        const a = (k / 9) * Math.PI * 2 + rnd(k) * 0.6;
        const r = 0.3 + out * (2.0 + rnd(k + 20) * 1.2);
        const size = (0.75 + out * (1.2 + rnd(k + 40) * 0.5)) * Math.max(0.05, fade);
        const y = baseY + 0.25 + out * 0.5 + (im.wall ? -age * 0.8 : 0);
        writeMatrix(dustArr, n * 16, im.x + Math.cos(a) * r, Math.max(floor + 0.2, y), im.z + Math.sin(a) * r, a, 0, size);
        color.setHex(splash ? 0xd8eef2 : 0x9a8466).lerp(DUST_LIGHT, Math.min(1, age / 1.2));
        this.dust.setColorAt(n, color);
        n += 1;
      }
      // 2) 가운데서 솟는 먼지 기둥
      for (let k = 0; k < 5 && n < DUST_MAX; k += 1) {
        const rise = 0.5 + out * (0.5 + k * 0.75);
        const size = (1.0 + out * (0.8 + k * 0.2)) * Math.max(0.05, fade);
        writeMatrix(dustArr, n * 16, im.x + (rnd(k + 60) - 0.5) * 0.8, baseY + rise, im.z + (rnd(k + 70) - 0.5) * 0.8, rnd(k + 80) * 6, 0, size);
        color.setHex(splash ? 0xf2fbfc : 0x8c785c).lerp(DUST_LIGHT, Math.min(1, age / 1.0 + k * 0.1));
        this.dust.setColorAt(n, color);
        n += 1;
      }
      // 3) 튀는 흙·돌 조각 (포물선으로 날아 떨어진다)
      if (age < 1.0) {
        for (let k = 0; k < 7 && m < DEBRIS_MAX; k += 1) {
          const a = rnd(k + 100) * Math.PI * 2;
          const speed = 3 + rnd(k + 110) * 4;
          const up = im.wall ? 1 + rnd(k + 120) * 2 : 5 + rnd(k + 120) * 4;
          const t = age;
          const y = baseY + up * t - 9.8 * t * t * 0.5;
          if (y < floor) continue;
          writeMatrix(debrisArr, m * 16, im.x + Math.cos(a) * speed * t, y, im.z + Math.sin(a) * speed * t + (im.wall ? speed * t * 0.4 : 0), t * 11 + k, t * 7, 0.22 + rnd(k + 130) * 0.2);
          m += 1;
        }
      }
    }
    // 대포를 쏠 때 포구에서 피어나는 연기
    for (let i = 0; i < b.count && n < DUST_MAX - 3; i += 1) {
      const age = b.swing[i]! + extra;
      if (b.kind[i] !== KIND_CANNON || age > 1.2 || b.state[i] !== STATE_FIGHT) continue;
      for (let k = 0; k < 3; k += 1) {
        const far = 1.7 + (0.5 + k * 0.5) * Math.min(1, age * 2.5);
        const x = b.x[i]! + Math.sin(b.yaw[i]!) * far, z = b.z[i]! + Math.cos(b.yaw[i]!) * far;
        writeMatrix(dustArr, n * 16, x, this.groundY(x, z) + 1.1 + age * (0.5 + k * 0.2), z, k + i, 0, (0.45 + age * 0.7) * Math.max(0.05, 1 - age / 1.2));
        color.setHex(0xe9e4d8);
        this.dust.setColorAt(n, color);
        n += 1;
      }
    }
    // 선체가 상한 배에서 오르는 연기와 불꽃 (심할수록 많이)
    for (const [k, ship] of (b.ships ?? []).entries()) {
      const hurt = 1 - ship.hp / ship.maxHp;
      if (hurt < 0.35 || (ship.sunkAt !== null && b.time - ship.sunkAt > 3)) continue;
      const puffs = Math.round(hurt * 18);
      for (let i = 0; i < puffs && n < DUST_MAX; i += 1) {
        const life = ((b.time + extra) * 0.35 + i / puffs) % 1;
        const [x, z] = toWorld(ship, (((i * 7 + k * 3) % 5) - 2) * 7, ((i % 3) - 1) * 3);
        writeMatrix(dustArr, n * 16, x + life * 3, this.groundY(x, z) + 0.6 + life * 9, z, i, 0, (0.5 + life * 1.8) * Math.max(0.05, 1 - life));
        color.setHex(life < 0.16 ? 0xff8a2a : 0x4a4540);
        this.dust.setColorAt(n, color);
        n += 1;
      }
    }
    this.dust.count = n;
    this.dust.instanceMatrix.needsUpdate = true;
    if (this.dust.instanceColor) this.dust.instanceColor.needsUpdate = true;
    this.debris.count = m;
    this.debris.instanceMatrix.needsUpdate = true;
  }

  /** 내구도가 0이 된 구간은 먼지 속에 내려앉고 잔해가 남는다 */
  private drawWalls(now: number): void {
    const w = this.battle.wall;
    if (!w) return;
    for (const part of this.wallParts) {
      const up = w.hp[part.seg]! > 0;
      part.fellAt = up ? null : (part.fellAt ?? now);
      const left = part.fellAt === null ? 1 : 1 - Math.min(1, (now - part.fellAt) / WALL_FALL_S) ** 2;
      for (const o of part.standing) {
        o.visible = left > 0.02;
        o.scale.y = Math.max(0.02, left);
      }
      part.rubble.visible = !up;
    }
    for (const { seg, next, mesh } of this.castle?.cores ?? []) {
      const wall = this.castle!.front.get(seg)![0]!;
      mesh.visible = wall.visible && w.hp[next]! <= 0;
      mesh.scale.y = wall.scale.y;
    }
  }

  private drawSelection(): void {
    const b = this.battle;
    const ship = typeof this.selected === "number" ? b.ships?.[this.selected] : undefined;
    const sel = typeof this.selected === "number" && !b.ships ? b.squads[this.selected] : undefined;
    // 고른 배가 가고 있는 곳
    if (ship && this.fleet) this.markerAt = ship.mode === SQUAD_MODE_MOVE && !ship.manual ? { x: ship.goalX, z: ship.goalZ } : null;
    if (ship && ship.sunkAt === null && this.fleet && this.pov < 0) {
      const { x, z } = this.fleet.pose(this.selected as number);
      this.ring.visible = true;
      this.ring.position.set(x, SEA_Y + 0.3, z);
      this.ring.scale.setScalar(33);
    } else if (sel && sel.alive > 0 && this.pov < 0) {
      this.ring.visible = true;
      const r = 2 + Math.sqrt(sel.alive) * (isGun(sel.kind) ? 2.2 : sel.kind === KIND_CAVALRY ? 0.95 : 0.7);
      this.ring.position.set(sel.ax, this.groundY(sel.ax, sel.az) + 0.06, sel.az);
      this.ring.scale.setScalar(r);
    } else {
      this.ring.visible = false;
    }
    if (this.markerAt && this.pov < 0) {
      this.marker.visible = true;
      this.marker.position.set(this.markerAt.x, this.groundY(this.markerAt.x, this.markerAt.z) + 0.07, this.markerAt.z);
      this.marker.scale.setScalar((b.ships ? 5 : 1.4) + Math.sin(performance.now() / 180) * 0.25);
    } else {
      this.marker.visible = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onDown);
    canvas.removeEventListener("pointermove", this.onMove);
    canvas.removeEventListener("pointerup", this.onUp);
    canvas.removeEventListener("pointercancel", this.onUp);
    canvas.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("resize", this.onResize);
    this.disposeGenerals();
    // 성 모델은 성 화면과 같이 쓰는 Tripo 원본을 건드리지 않게 따로 정리한다
    if (this.castle) {
      this.scene.remove(this.castle.group);
      this.castle.dispose();
      this.castle = null;
    }
    const geos = new Set<T.BufferGeometry>();
    const mats = new Set<T.Material>();
    this.scene.traverse((o) => {
      if (o instanceof T.Mesh && !o.userData.sharedAsset) {
        geos.add(o.geometry);
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m));
      }
    });
    if (this.fineMaterial) mats.add(this.fineMaterial);
    this.weather?.dispose();
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => {
      if (m instanceof T.MeshToonMaterial) m.map?.dispose();
      m.dispose();
    });
    this.gradient.dispose();
    this.renderer.dispose();
    canvas.remove();
  }
}

/** 인스턴스 행렬을 직접 쓴다 (Ry(yaw)·Rx(pitch)·균등 배율 + 위치) */
/** 부대 시점 카메라: 대열 맨 뒤에서 더 물러나는 거리와 높이 (m) */
const POV_BEHIND = 4;
const POV_HEIGHT = 5;
/** 투석 적중 효과가 남는 시간(초) */
const IMPACT_LIFE = 2.2;
/** 성벽·성문이 내려앉는 시간(초) */
const WALL_FALL_S = 0.9;
const DUST_MAX = 640;
const DEBRIS_MAX = 320;
const DUST_LIGHT = new T.Color(0xe2d7c0);

function writeMatrix(arr: T.TypedArray, o: number, x: number, y: number, z: number, yawA: number, pitchA: number, s: number): void {
  const cy = Math.cos(yawA), sy = Math.sin(yawA), cx = Math.cos(pitchA), sx = Math.sin(pitchA);
  arr[o] = cy * s; arr[o + 1] = 0; arr[o + 2] = -sy * s; arr[o + 3] = 0;
  arr[o + 4] = sy * sx * s; arr[o + 5] = cx * s; arr[o + 6] = cy * sx * s; arr[o + 7] = 0;
  arr[o + 8] = sy * cx * s; arr[o + 9] = -sx * s; arr[o + 10] = cy * cx * s; arr[o + 11] = 0;
  arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
}
