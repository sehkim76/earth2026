// 해상전의 배: 갑판·돛·깃발과 배끼리 걸친 널판을 그린다. 움직임과 규칙은 src/lib/mass-battle/ships.ts.

import * as T from "three";
import { BOX, CYLINDER, merge, paint } from "@/components/battle/mass/mass-models";
import { loadProp, SEA_Y } from "@/components/battle/mass/mass-terrain";
import { BROADSIDE, HULL_LENGTH, SEA_GUN_RANGE, shipFates, SHIP_GAP, SHIP_HALF_X, SHIP_HALF_Z, SHIP_SPEED, toLocal } from "@/lib/mass-battle/ships";
import { KIND_CANNON, wrapAngle, type MassBattle } from "@/lib/mass-battle/sim";

/** 가라앉는 데 걸리는 시간(초) */
const SINK_S = 4.5;
const limitHeel = (v: number): number => Math.max(-0.07, Math.min(0.07, v * 0.45));
const SIDE_COLOR = [0x2f7fc4, 0xc23a2a] as const;
/** 무명 돛에 입히는 주인 색 */
const SAIL_TINT = [0x6fb4ff, 0xf08c78] as const;
const MASTS = [-11, 11] as const;
const WIDE = SHIP_HALF_Z * 2;
/** 모델을 갑판 크기에 맞추는 배율과 높이 */
const HULL_SCALE = [1, 0.8, 1] as const;
const HULL_Y = -8.8;
const MAST_SCALE = [1, 1, 0.62] as const;

/** 갑판 널빤지·난간·노. 전투 규칙의 갑판과 크기가 꼭 맞아야 해서 모델 위에 직접 깐다. */
function deckGeometry(): T.BufferGeometry {
  const parts: T.BufferGeometry[] = [];
  const dark = 0x54331e, trim = 0xd9b06a;
  const planks = [0xb98350, 0xae7845, 0xc48f5b];
  const n = 30, step = (SHIP_HALF_X * 2 + 2) / n;
  for (let i = 0; i < n; i += 1) parts.push(paint(BOX, planks[(i * 2) % 3]!, -SHIP_HALF_X - 1 + (i + 0.5) * step, -0.12, 0, step - 0.06, 0.24, WIDE + 0.2));
  for (const end of [-1, 1]) parts.push(paint(BOX, trim, end * (SHIP_HALF_X + 1.1), 0.5, 0, 0.35, 1.1, WIDE));
  // 뱃전: 낮은 난간과 기둥 (사이로 건너고 쏜다)
  for (const side of [-1, 1]) {
    parts.push(paint(BOX, trim, 0, 0.62, side * (WIDE / 2 + 0.12), SHIP_HALF_X * 2 + 2, 0.16, 0.26));
    for (let i = 0; i <= 14; i += 1) parts.push(paint(BOX, dark, -SHIP_HALF_X + i * 3, 0.3, side * (WIDE / 2 + 0.12), 0.26, 0.7, 0.26));
    for (let i = 0; i < 9; i += 1) parts.push(paint(BOX, 0x9a6a3c, -16 + i * 4, -2.9, side * (WIDE / 2 + 1), 0.22, 0.2, 4.6, side * 0.5));
  }
  return merge(parts);
}

/** 모델을 받기 전이나 못 받았을 때의 단순한 선체와 돛대 */
function roughGeometry(): T.BufferGeometry {
  const parts: T.BufferGeometry[] = [];
  const wood = 0x7a4d2c, dark = 0x54331e;
  for (const [y, len, wide, hex] of [[-1.1, 46, WIDE + 0.5, wood], [-2.7, 43, WIDE - 1, dark], [-4.2, 39, WIDE - 3, 0x3f2616]] as const) parts.push(paint(BOX, hex, 0, y, 0, len, 1.7, wide));
  for (const end of [-1, 1])
    for (let k = 0; k < 4; k += 1) parts.push(paint(BOX, k % 2 ? wood : dark, end * (SHIP_HALF_X + 2 + k * 1.5), -1 + k * 0.75, 0, 1.6, 2.6 - k * 0.2, WIDE - 0.6 - k * 2.2));
  for (const x of MASTS) {
    parts.push(paint(CYLINDER, dark, x, 7.5, 0, 0.32, 15, 0.32));
    for (let i = 0; i < 6; i += 1) parts.push(paint(BOX, 0xeadfc3, x + 0.2 + Math.sin(((i + 0.5) / 6) * Math.PI) * 0.8, 6.1 + i * 1.36, 0, 0.16, 1.34, 10.4));
  }
  return merge(parts);
}

/** 주인 색 깃발과 뱃전 띠 (점령되면 바꿔 끼운다) */
function colorsGeometry(side: 0 | 1): T.BufferGeometry {
  const hex = SIDE_COLOR[side];
  return merge([
    ...MASTS.map((x) => paint(BOX, hex, x + 1.9, 17.2, 0, 3.6, 1.6, 0.12)),
    ...[-1, 1].map((z) => paint(BOX, hex, 0, -0.55, z * (SHIP_HALF_Z + 0.42), SHIP_HALF_X * 2, 0.5, 0.12)),
  ]);
}

function plankGeometry(): T.BufferGeometry {
  return merge([-6, -3, 0, 3, 6].map((x) => paint(BOX, 0xc99a63, x, 0.12, 0, 1.3, 0.14, SHIP_GAP + 1.8)));
}

/** 고물 뒤로 벌어지는 물살. 길이는 속력에 맞춰 늘인다. */
function wakeGeometry(): T.BufferGeometry {
  const geo = new T.BufferGeometry();
  const at: number[] = [], fade: number[] = [];
  const strip = (x0: number, z0: number, x1: number, z1: number, wide: number, light: number): void => {
    at.push(x0, 0, z0, x1, 0, z1, x1, 0, z1 + wide, x0, 0, z0, x1, 0, z1 + wide, x0, 0, z0 + 0.8);
    fade.push(1, 1, 1, light, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, light, 1, 1, 1, 0, 1, 1, 1, light);
  };
  for (const side of [-1, 1]) {
    // 이물에서 갈라지는 물결과 고물 뒤의 거품 길
    strip(0, side * 2, -78, side * 27, 3 * side, 0.8);
    strip(-46, side * 0.2, -120, side * 1, 6 * side, 0.55);
  }
  geo.setAttribute("position", new T.Float32BufferAttribute(at, 3));
  geo.setAttribute("color", new T.Float32BufferAttribute(fade, 4));
  return geo;
}

/** 대포가 닿는 바다: 양쪽 뱃전의 부채꼴 */
function arcGeometry(): T.BufferGeometry {
  const half = Math.atan(BROADSIDE);
  const geo = merge([0, Math.PI].map((turn) => paint(new T.CircleGeometry(SEA_GUN_RANGE, 28, Math.PI / 2 - half + turn, half * 2).toNonIndexed(), 0xffffff, 0, 0, 0, 1, 1, 1)));
  return geo.rotateX(-Math.PI / 2);
}

interface ShipFigure {
  root: T.Group;
  /** 주인마다 하나씩 보이는 깃발·돛 */
  colors: [T.Group, T.Group];
  rough: T.Mesh;
  planks: T.Mesh;
  wake: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  /** 지난 계산의 자리 (보간 시작점) */
  px: number;
  pz: number;
  pyaw: number;
  /** 돌 때 기우는 각도 */
  heel: number;
}

export class MassFleet {
  readonly group = new T.Group();
  private figures: ShipFigure[] = [];
  /** 파도에 흔들리는 폭 */
  private readonly swell: number;
  private readonly arcs = new T.Mesh(arcGeometry(), new T.MeshBasicMaterial({ transparent: true, opacity: 0.2, depthWrite: false, side: T.DoubleSide }));
  /** 고른 배 (-1 = 없음) */
  selected = -1;

  constructor(battle: MassBattle, material: T.Material, gradient: T.Texture) {
    this.swell = Math.min(1, battle.weather.wave / 3);
    const deck = deckGeometry(), rough = roughGeometry(), flags = [colorsGeometry(0), colorsGeometry(1)] as const, planks = plankGeometry(), wakes = wakeGeometry();
    this.arcs.position.y = SEA_Y + 0.25;
    this.group.add(this.arcs);
    for (const ship of battle.ships ?? []) {
      const root = new T.Group();
      root.rotation.order = "YXZ";
      const colors: [T.Group, T.Group] = [new T.Group().add(new T.Mesh(flags[0], material)), new T.Group().add(new T.Mesh(flags[1], material))];
      const body = new T.Mesh(rough, material), plank = new T.Mesh(planks, material);
      root.add(new T.Mesh(deck, material), body, ...colors);
      const wake = new T.Mesh(wakes, new T.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: T.DoubleSide }));
      this.group.add(root, plank, wake);
      this.figures.push({ root, colors, rough: body, planks: plank, wake, px: ship.x, pz: ship.z, pyaw: ship.yaw, heel: 0 });
    }
    void this.dress(material, gradient);
  }

  /** Tripo 선체와 돛대(scripts/bake-battle-props.mjs)를 받으면 단순한 모습과 바꾼다 */
  private async dress(material: T.Material, gradient: T.Texture): Promise<void> {
    const [hull, mast] = await Promise.all([loadProp("warship-hull", gradient, material), loadProp("warship-mast", gradient, material)]);
    if (!hull || !mast) return;
    mast.geometry.scale(...MAST_SCALE);
    const sails = SAIL_TINT.map((tint) => {
      const look = mast.material.clone() as T.MeshToonMaterial;
      look.onBeforeCompile = mast.material.onBeforeCompile;
      look.color.setHex(tint);
      look.side = T.DoubleSide;
      // 돛은 거의 서 있어 빛을 못 받으므로 스스로 조금 밝혀 주인 색이 보이게 한다
      look.emissive.setHex(tint);
      look.emissiveMap = look.map;
      look.emissiveIntensity = 0.45;
      return look;
    });
    this.figures.forEach((f) => {
      f.root.remove(f.rough);
      const body = new T.Mesh(hull.geometry, hull.material);
      body.position.y = HULL_Y;
      body.scale.set(...HULL_SCALE);
      f.root.add(body);
      f.colors.forEach((colors, side) => {
        for (const x of MASTS) {
          const sail = new T.Mesh(mast.geometry, sails[side]);
          sail.position.x = x;
          colors.add(sail);
        }
      });
    });
  }

  snapshot(battle: MassBattle): void {
    battle.ships?.forEach((ship, k) => {
      Object.assign(this.figures[k]!, { px: ship.x, pz: ship.z, pyaw: ship.yaw });
    });
  }

  update(battle: MassBattle, alpha: number, time: number): void {
    const ships = battle.ships ?? [];
    // 전투를 끝낸 점령은 계산에 반영될 차례가 없으므로 결과에서 주인을 읽는다
    const fates = battle.winner === null || !battle.ships ? null : shipFates(battle);
    ships.forEach((ship, k) => {
      const owner = fates?.[k]!.side ?? ship.side;
      const f = this.figures[k]!;
      const sunk = ship.sunkAt === null ? 0 : Math.max(0, time - ship.sunkAt) / SINK_S;
      f.root.position.set(f.px + (ship.x - f.px) * alpha, Math.sin(time * 0.9 + k) * (0.05 + this.swell * 0.35) - sunk * sunk * 22, f.pz + (ship.z - f.pz) * alpha);
      const turn = wrapAngle(ship.yaw - f.pyaw);
      f.heel += (limitHeel(turn * ship.speed) - f.heel) * 0.05;
      f.root.rotation.set(f.heel + Math.sin(time * 1.1 + k * 2) * this.swell * 0.035, f.pyaw + turn * alpha, Math.min(0.42, sunk * 0.6) * (k % 2 ? -1 : 1) + Math.sin(time * 0.8 + k) * this.swell * 0.02);
      const way = ship.sunkAt === null ? ship.speed / SHIP_SPEED : 0;
      f.wake.visible = way > 0.05;
      f.wake.material.opacity = Math.min(0.85, way);
      f.wake.scale.set(0.35 + way * 0.75, 1, 0.6 + way * 0.4);
      f.wake.rotation.y = f.root.rotation.y;
      f.wake.position.set(f.root.position.x + ship.cos * 22, SEA_Y + 0.15, f.root.position.z - ship.sin * 22);
      f.root.visible = sunk < 1.3;
      f.colors[0].visible = owner === 0;
      f.colors[1].visible = owner === 1;
      const other = ship.locked && ship.hook > k ? this.figures[ship.hook]! : null;
      f.planks.visible = !!other;
      if (other) f.planks.position.set((f.root.position.x + other.root.position.x) / 2, 0, (f.root.position.z + other.root.position.z) / 2);
      f.planks.rotation.y = f.root.rotation.y;
    });
    const own = ships[this.selected], f = this.figures[this.selected];
    this.arcs.visible = !!own && !!f && battle.winner === null && own.sunkAt === null && battle.squads.some((s) => s.ship === this.selected && s.side === own.side && s.kind === KIND_CANNON && s.alive > 0);
    if (own && f && this.arcs.visible) {
      this.arcs.position.set(f.root.position.x, SEA_Y + 0.25, f.root.position.z);
      this.arcs.rotation.y = f.root.rotation.y;
      // 쏠 수 있는 적이 들어오면 금빛으로 바뀐다
      const ready = ships.some((e) => {
        const [lx, lz] = toLocal(own, e.x, e.z);
        return e.side !== own.side && e.sunkAt === null && e.crew[e.side] > 0 && Math.hypot(lx, lz) < SEA_GUN_RANGE && Math.abs(lx) <= Math.abs(lz) * BROADSIDE;
      });
      this.arcs.material.color.setHex(ready ? 0xffc73d : 0xffffff);
      this.arcs.material.opacity = ready ? 0.34 : 0.16;
    }
  }

  /** 지금 그려진 배의 자리와 뱃머리 방향 */
  pose(k: number): { x: number; z: number; yaw: number } {
    const { position, rotation } = this.figures[k]!.root;
    return { x: position.x, z: position.z, yaw: rotation.y };
  }

  /** 갑판 높이. 배 밖은 바닷물 높이다. */
  heightAt(x: number, z: number): number {
    for (const { root } of this.figures) {
      const { x: rx, z: rz } = root.position;
      if (!root.visible || Math.hypot(x - rx, z - rz) > HULL_LENGTH / 2) continue;
      const [lx, lz] = toLocal({ x: rx, z: rz, cos: Math.cos(root.rotation.y), sin: Math.sin(root.rotation.y) }, x, z);
      if (Math.abs(lx) > SHIP_HALF_X + 1 || Math.abs(lz) > SHIP_HALF_Z + SHIP_GAP / 2 + 0.05) continue;
      return root.position.y + Math.sin(root.rotation.z) * lx - Math.sin(root.rotation.x) * lz;
    }
    return SEA_Y;
  }
}
