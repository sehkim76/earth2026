"use client";

import { useEffect, useRef, useState } from "react";
import * as T from "three";
import { buildArrow, buildDust, buildMassSoldier, buildStone } from "@/components/battle/mass/mass-models";
import {
  createMassBattle,
  DEATH_SECONDS,
  KIND_ARCHER,
  KIND_CAVALRY,
  KIND_SIEGE,
  launchArrow,
  launchStone,
  STATE_DYING,
  STATE_FIGHT,
  STATE_GONE,
  stepMassBattle,
  stepProjectiles,
  type MassArmy,
  type MassBattle,
  type MassKind,
} from "@/lib/mass-battle/sim";
import { createToonGradient, toonMaterial } from "@/lib/toon-lighting";

interface MassBattleDemoProps {
  /** 양 진영 합계 병사 수 */
  total: number;
  /** 렌더 해상도 배율 상한 */
  dpr: number;
  /** 시작 카메라 거리 */
  zoom: number;
  /** 병종 보기: 전투 없이 병종별로 늘어서서 동작을 반복한다 */
  lineup: boolean;
}

interface Stats {
  fps: number;
  frameMs: number;
  simMs: number;
  alive: [number, number];
  calls: number;
  triangles: number;
  winner: 0 | 1 | null;
  time: number;
}

const KINDS: MassKind[] = [0, 1, 2, 3];
/** 병종별 그리기 배율 (투석기는 사람보다 크게) */
const KIND_SCALE = [0.62, 0.62, 0.62, 0.95] as const;

function armyOf(n: number): MassArmy {
  const siege = Math.max(2, Math.round(n * 0.015));
  const infantry = Math.round(n * 0.47), archer = Math.round(n * 0.28);
  return { infantry, archer, cavalry: Math.max(0, n - siege - infantry - archer), siege };
}

export default function MassBattleDemo({ total, dpr, zoom, lineup }: MassBattleDemoProps) {
  const host = useRef<HTMLDivElement>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [run, setRun] = useState(0);
  const [speed, setSpeed] = useState(1);
  const speedRef = useRef(speed);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const renderer = new T.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dpr));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.outputColorSpace = T.SRGBColorSpace;
    el.appendChild(renderer.domElement);

    const scene = new T.Scene();
    scene.background = new T.Color(0xbfd8e6);
    scene.fog = new T.Fog(0xbfd8e6, 140, 260);
    const camera = new T.PerspectiveCamera(38, el.clientWidth / el.clientHeight, 1, 600);
    const gradientMap = createToonGradient();
    scene.add(new T.HemisphereLight(0xeaf4ff, 0x5d6b3c, 1.6));
    const sun = new T.DirectionalLight(0xfff1d6, 2.2);
    sun.position.set(-40, 80, 30);
    scene.add(sun);

    const ground = new T.Mesh(new T.PlaneGeometry(700, 700), toonMaterial({ color: 0x86a95c, gradientMap }));
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);
    // 가장자리 나무 (한 번에 그림)
    const treeGeo = new T.ConeGeometry(2.4, 6, 6);
    treeGeo.translate(0, 4, 0);
    const trees = new T.InstancedMesh(treeGeo, toonMaterial({ color: 0x3f7a4a, gradientMap }), 140);
    const tm = new T.Matrix4();
    for (let i = 0; i < 140; i += 1) {
      const a = (i / 140) * Math.PI * 2;
      const r = 120 + ((i * 37) % 40);
      const s = 0.8 + ((i * 13) % 7) / 10;
      tm.makeScale(s, s, s).setPosition(Math.cos(a) * r * 1.2, 0, Math.sin(a) * r);
      trees.setMatrixAt(i, tm);
    }
    scene.add(trees);

    const half = Math.round(total / 2);
    const battle: MassBattle = lineup
      ? createMassBattle([{ infantry: 3, archer: 3, cavalry: 3, siege: 1 }, { infantry: 3, archer: 3, cavalry: 3, siege: 1 }], 1)
      : createMassBattle([armyOf(half), armyOf(total - half)], 20261216 + run);
    // 병종 보기: 왼쪽 아군과 오른쪽 적군이 마주 보고, 줄마다 보병·궁병·기병·투석기
    const lineupFoe = new Int32Array(battle.count).fill(-1);
    if (lineup) {
      const seen = new Map<string, number>();
      const at = new Map<string, number>();
      for (let i = 0; i < battle.count; i += 1) {
        const kind = battle.kind[i]!, side = battle.side[i]!;
        const key = `${side}:${kind}`;
        const k = seen.get(key) ?? 0;
        seen.set(key, k + 1);
        at.set(`${key}:${k}`, i);
        const dir = side === 0 ? -1 : 1;
        battle.x[i] = dir * (kind === KIND_SIEGE ? 9 : 4 + k * 1.7);
        battle.z[i] = kind === KIND_SIEGE ? 6 : (kind - 1) * 3.4;
        battle.yaw[i] = side === 0 ? Math.PI / 2 : -Math.PI / 2;
        battle.state[i] = STATE_FIGHT;
        battle.swing[i] = side * 0.8 + k * 0.35;
      }
      // 마주 선 같은 병종의 같은 자리 병사를 겨눈다
      for (const [key, i] of at) {
        const [side, kind, k] = key.split(":");
        lineupFoe[i] = at.get(`${1 - Number(side)}:${kind}:${k}`) ?? -1;
      }
    }

    // 진영·병종별 몸통·팔 인스턴스 메시
    const material = toonMaterial({ vertexColors: true, gradientMap });
    const groups: Array<{ body: T.InstancedMesh; arm: T.InstancedMesh; pivot: T.Vector3; members: number[] }> = [];
    const groupOf = new Uint8Array(battle.count);
    const slotOf = new Uint32Array(battle.count);
    for (const side of [0, 1] as const) {
      for (const kind of KINDS) {
        const members: number[] = [];
        for (let i = 0; i < battle.count; i += 1) {
          if (battle.side[i] === side && battle.kind[i] === kind) {
            groupOf[i] = groups.length;
            slotOf[i] = members.length;
            members.push(i);
          }
        }
        if (!members.length) continue;
        const mesh = buildMassSoldier(kind, side === 1);
        const body = new T.InstancedMesh(mesh.body, material, members.length);
        const arm = new T.InstancedMesh(mesh.arm, material, members.length);
        for (const m of [body, arm]) {
          m.instanceMatrix.setUsage(T.DynamicDrawUsage);
          m.frustumCulled = false;
          scene.add(m);
        }
        groups.push({ body, arm, pivot: mesh.armPivot, members });
      }
    }
    // 발밑 그림자
    const shadowGeo = new T.CircleGeometry(0.55, 8);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadows = new T.InstancedMesh(
      shadowGeo,
      new T.MeshBasicMaterial({ color: 0x223018, transparent: true, opacity: 0.28, depthWrite: false }),
      battle.count,
    );
    shadows.instanceMatrix.setUsage(T.DynamicDrawUsage);
    shadows.frustumCulled = false;
    shadows.position.y = 0.02;
    scene.add(shadows);
    const arrowMesh = new T.InstancedMesh(buildArrow(), material, 2048);
    const stoneMesh = new T.InstancedMesh(buildStone(), material, 256);
    const dustMesh = new T.InstancedMesh(buildDust(), material, 64);
    for (const m of [arrowMesh, stoneMesh, dustMesh]) {
      m.instanceMatrix.setUsage(T.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      scene.add(m);
    }

    // 카메라: 끌어서 이동, 휠·핀치로 확대
    const focus = new T.Vector3(0, 0, lineup ? 1.5 : 0);
    let distance = zoom;
    const yaw = 0.45, pitch = 0.72;
    const placeCamera = (): void => {
      camera.position.set(
        focus.x + Math.sin(yaw) * Math.cos(pitch) * distance,
        focus.y + Math.sin(pitch) * distance,
        focus.z + Math.cos(yaw) * Math.cos(pitch) * distance,
      );
      camera.lookAt(focus);
    };
    placeCamera();
    // 끌어서 옮기기 전까지는 싸움이 벌어지는 곳을 따라간다
    let follow = true;
    const followTo = new T.Vector3();
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch = 0;
    const onDown = (e: PointerEvent): void => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      renderer.domElement.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent): void => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      if (pointers.size === 2) {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (pinch) distance = Math.min(260, Math.max(18, distance * (pinch / d)));
        pinch = d;
        placeCamera();
        return;
      }
      follow = false;
      const k = distance / el.clientHeight;
      const dx = (e.clientX - prev.x) * k, dy = (e.clientY - prev.y) * k;
      focus.x -= dx * Math.cos(yaw) + dy * Math.sin(yaw) * 1.4;
      focus.z -= -dx * Math.sin(yaw) + dy * Math.cos(yaw) * 1.4;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      placeCamera();
    };
    const onUp = (e: PointerEvent): void => {
      pointers.delete(e.pointerId);
      pinch = 0;
    };
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      distance = Math.min(260, Math.max(18, distance * Math.exp(e.deltaY * 0.001)));
      placeCamera();
    };
    const canvas = renderer.domElement;
    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    const onResize = (): void => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
    };
    window.addEventListener("resize", onResize);

    // 인스턴스 행렬을 직접 쓴다 (Ry(yaw)·Rx(pitch)·균등 배율 + 위치)
    const writeMatrix = (arr: T.TypedArray, o: number, x: number, y: number, z: number, yawA: number, pitchA: number, s: number): void => {
      const cy = Math.cos(yawA), sy = Math.sin(yawA), cx = Math.cos(pitchA), sx = Math.sin(pitchA);
      arr[o] = cy * s; arr[o + 1] = 0; arr[o + 2] = -sy * s; arr[o + 3] = 0;
      arr[o + 4] = sy * sx * s; arr[o + 5] = cx * s; arr[o + 6] = cy * sx * s; arr[o + 7] = 0;
      arr[o + 8] = sy * cx * s; arr[o + 9] = -sx * s; arr[o + 10] = cy * cx * s; arr[o + 11] = 0;
      arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
    };
    const hide = (arr: T.TypedArray, o: number): void => {
      arr.fill(0, o, o + 16);
    };

    let raf = 0;
    let last = performance.now();
    let acc = 0, frames = 0, simAcc = 0, frameAcc = 0;
    const tick = (now: number): void => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t0 = performance.now();
      if (lineup) {
        const step = dt * speedRef.current;
        for (let i = 0; i < battle.count; i += 1) {
          const kind = battle.kind[i]!;
          const cycle = kind === KIND_SIEGE ? 5.5 : 1.6;
          const before = battle.swing[i]!;
          const after = (before + step) % cycle;
          battle.swing[i] = after;
          battle.phase[i] = battle.phase[i]! + step * 3;
          battle.hp[i] = 999;
          battle.state[i] = STATE_FIGHT;
          if (after < before) {
            // 한 동작이 끝나 새로 시작할 때 쏜다
            const foe = lineupFoe[i]!;
            if (kind === KIND_ARCHER && foe >= 0) launchArrow(battle, i, battle.x[foe]!, battle.z[foe]!, -1);
            if (kind === KIND_SIEGE) launchStone(battle, i, -battle.x[i]! * 2.2, battle.z[i]! - 2);
          }
        }
        stepProjectiles(battle, step);
      } else {
        stepMassBattle(battle, dt * speedRef.current);
      }
      const t1 = performance.now();
      if (follow && !lineup) {
        if ((battle.frame & 15) === 1) {
          // 지금 보는 곳에서 가장 가까운 근접전을 따라간다 (여러 싸움터의 평균은 빈 땅이 된다)
          let sx = 0, sz = 0, n = 0, best = -1, bestD = Infinity;
          for (let i = 0; i < battle.count; i += 1) {
            const st = battle.state[i]!;
            if (st >= STATE_DYING) continue;
            sx += battle.x[i]!; sz += battle.z[i]!; n += 1;
            if (st === STATE_FIGHT && battle.kind[i] !== KIND_ARCHER && battle.kind[i] !== KIND_SIEGE) {
              const d = Math.hypot(battle.x[i]! - focus.x, battle.z[i]! - focus.z);
              if (d < bestD) { bestD = d; best = i; }
            }
          }
          if (best >= 0) followTo.set(battle.x[best]!, 0, battle.z[best]!);
          else if (n) followTo.set(sx / n, 0, sz / n);
        }
        focus.lerp(followTo, Math.min(1, dt * 0.8));
        placeCamera();
      }

      const shadowArr = shadows.instanceMatrix.array;
      for (let i = 0; i < battle.count; i += 1) {
        const g = groups[groupOf[i]!]!;
        const slot = slotOf[i]!;
        const bodyArr = g.body.instanceMatrix.array, armArr = g.arm.instanceMatrix.array;
        const o = slot * 16;
        const st = battle.state[i]!;
        if (st === STATE_GONE) {
          hide(bodyArr, o); hide(armArr, o); hide(shadowArr, i * 16);
          continue;
        }
        const kind = battle.kind[i]!;
        const x = battle.x[i]!, z = battle.z[i]!, yawA = battle.yaw[i]!;
        let y = 0, pitchA = 0, swing = 0;
        const SCALE = KIND_SCALE[kind as MassKind];
        if (st === STATE_DYING) {
          const d = battle.deathT[i]!;
          pitchA = -Math.min(1, d / 0.35) * (kind === KIND_CAVALRY ? 0.5 : kind === KIND_SIEGE ? 0.25 : 1.45);
          y = -Math.max(0, d - (DEATH_SECONDS - 1)) * 0.9;
          if (kind === KIND_SIEGE) swing = -0.55;
        } else if (kind === KIND_SIEGE) {
          // 던지는 팔: 쉬면 바구니가 뒤로 내려가 있고, 쏘면 앞으로 넘겼다가 천천히 다시 당긴다
          const sw = battle.swing[i]!;
          swing = sw < 0.28 ? -0.55 + 2.6 * Math.sin((sw / 0.28) * Math.PI / 2) : sw < 4.5 ? 2.05 - 2.6 * Math.min(1, (sw - 0.28) / 4) : -0.55;
          y = Math.abs(Math.sin(battle.phase[i]!)) * 0.03;
        } else {
          const ph = battle.phase[i]!;
          const sw = battle.swing[i]!;
          if (kind === KIND_CAVALRY) y = Math.abs(Math.sin(ph)) * 0.18;
          else y = Math.abs(Math.sin(ph)) * 0.12;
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
        writeMatrix(bodyArr, o, x, y, z, yawA, pitchA, SCALE);
        // 팔: 몸통 회전을 거친 회전축 위치 + 몸통 기울기에 휘두르기를 더한 회전
        const p = g.pivot;
        const cy = Math.cos(yawA), sy = Math.sin(yawA), cx = Math.cos(pitchA), sx = Math.sin(pitchA);
        const py = p.y * cx - p.z * sx, pz0 = p.y * sx + p.z * cx;
        const wx = x + (p.x * cy + pz0 * sy) * SCALE;
        const wy = y + py * SCALE;
        const wz = z + (-p.x * sy + pz0 * cy) * SCALE;
        writeMatrix(armArr, o, wx, wy, wz, yawA, pitchA + swing, SCALE);
        writeMatrix(shadowArr, i * 16, x, 0, z, 0, 0, kind === KIND_CAVALRY ? 1.6 : kind === KIND_SIEGE ? 2.8 : 1);
      }
      for (const g of groups) {
        g.body.instanceMatrix.needsUpdate = true;
        g.arm.instanceMatrix.needsUpdate = true;
      }
      shadows.instanceMatrix.needsUpdate = true;

      const arrowArr = arrowMesh.instanceMatrix.array;
      let n = 0;
      for (const a of battle.arrows) {
        if (!a.active || a.t < 0 || n >= 2048) continue;
        const p = a.t / a.duration;
        const dist = Math.hypot(a.toX - a.fromX, a.toZ - a.fromZ);
        const arc = dist * 0.22;
        const x = a.fromX + (a.toX - a.fromX) * p;
        const z = a.fromZ + (a.toZ - a.fromZ) * p;
        // 손 높이(1.1)에서 떠서 과녁 몸통 높이(0.6)로 떨어진다
        const y = 1.1 - 0.5 * p + arc * 4 * p * (1 - p);
        const vy = -0.5 + arc * 4 * (1 - 2 * p);
        writeMatrix(arrowArr, n * 16, x, y, z, Math.atan2(a.toX - a.fromX, a.toZ - a.fromZ), -Math.atan2(vy, dist), 1.35);
        n += 1;
      }
      arrowMesh.count = n;
      arrowMesh.instanceMatrix.needsUpdate = true;

      const stoneArr = stoneMesh.instanceMatrix.array;
      n = 0;
      for (const a of battle.stones) {
        if (!a.active || a.t < 0 || n >= 256) continue;
        const p = a.t / a.duration;
        const dist = Math.hypot(a.toX - a.fromX, a.toZ - a.fromZ);
        // 팔이 정점에 오른 바구니 높이(약 3.6)에서 떠나 높게 날아 땅에 떨어진다
        const x = a.fromX + (a.toX - a.fromX) * p;
        const z = a.fromZ + (a.toZ - a.fromZ) * p;
        const y = 3.6 - 3.3 * p + dist * 0.3 * 4 * p * (1 - p);
        writeMatrix(stoneArr, n * 16, x, y, z, p * 9, p * 7, 0.85);
        n += 1;
      }
      stoneMesh.count = n;
      stoneMesh.instanceMatrix.needsUpdate = true;

      const dustArr = dustMesh.instanceMatrix.array;
      n = 0;
      for (const im of battle.impacts) {
        const age = battle.time - im.at;
        if (age > 1.1 || n >= 64) continue;
        const grow = 0.8 + Math.min(1, age / 0.25) * 1.6;
        const fade = age < 0.6 ? 1 : 1 - (age - 0.6) / 0.5;
        writeMatrix(dustArr, n * 16, im.x, -0.2 + age * 0.5, im.z, im.x, 0, grow * Math.max(0.05, fade));
        n += 1;
      }
      dustMesh.count = n;
      dustMesh.instanceMatrix.needsUpdate = true;

      renderer.render(scene, camera);
      const t2 = performance.now();
      frames += 1;
      acc += dt;
      simAcc += t1 - t0;
      frameAcc += t2 - t0;
      if (acc >= 0.5) {
        setStats({
          fps: Math.round(frames / acc),
          frameMs: frameAcc / frames,
          simMs: simAcc / frames,
          alive: [battle.aliveBySide[0], battle.aliveBySide[1]],
          calls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          winner: battle.winner,
          time: battle.time,
        });
        acc = 0; frames = 0; simAcc = 0; frameAcc = 0;
      }
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      canvas.removeEventListener("wheel", onWheel);
      scene.traverse((o) => {
        if (o instanceof T.Mesh) {
          o.geometry.dispose();
          (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
        }
      });
      gradientMap.dispose();
      renderer.dispose();
      canvas.remove();
    };
  }, [total, dpr, zoom, lineup, run]);

  const counts = [500, 1000, 2000, 4000];
  return (
    <div style={{ position: "fixed", inset: 0, background: "#000" }}>
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
      <div
        style={{
          position: "absolute", left: 8, top: 8, padding: "8px 10px", borderRadius: 8,
          background: "rgba(10,16,24,0.72)", color: "#f4f1e8", font: "12px/1.5 ui-monospace, monospace", minWidth: 190,
        }}
      >
        <div style={{ fontSize: 18, fontWeight: 700 }}>{stats ? `${stats.fps} FPS` : "…"}</div>
        {stats && (
          <>
            <div>프레임 {stats.frameMs.toFixed(1)}ms (계산 {stats.simMs.toFixed(1)}ms)</div>
            <div>그리기 {stats.calls}회 · 삼각형 {(stats.triangles / 1000).toFixed(0)}k</div>
            <div>
              <span style={{ color: "#8cc4e6" }}>아군 {stats.alive[0]}</span> ·{" "}
              <span style={{ color: "#f08c86" }}>적군 {stats.alive[1]}</span> · {stats.time.toFixed(0)}s
            </div>
            {stats.winner !== null && <div style={{ fontWeight: 700 }}>{stats.winner === 0 ? "아군 승리" : "적군 승리"}</div>}
          </>
        )}
        <div style={{ display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap" }}>
          {counts.map((n) => (
            <a
              key={n}
              href={`?n=${n}&dpr=${dpr}`}
              style={{ padding: "2px 6px", borderRadius: 4, background: n === total ? "#d8b45a" : "#2d3a48", color: n === total ? "#1b1b1b" : "#f4f1e8" }}
            >
              {n}
            </a>
          ))}
        </div>
        <div style={{ marginTop: 4 }}>
          <a href={lineup ? `?n=${total}&dpr=${dpr}` : `?lineup=1&zoom=30&dpr=${dpr}`} style={{ textDecoration: "underline" }}>
            {lineup ? "전투 보기" : "병종 보기"}
          </a>
        </div>
        <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
          <button type="button" onClick={() => setRun((r) => r + 1)} style={{ padding: "2px 6px", borderRadius: 4, background: "#2d3a48" }}>
            다시
          </button>
          {[1, 2, 4].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSpeed(s)}
              style={{ padding: "2px 6px", borderRadius: 4, background: s === speed ? "#d8b45a" : "#2d3a48", color: s === speed ? "#1b1b1b" : "#f4f1e8" }}
            >
              {s}x
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
