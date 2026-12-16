"use client";

import { useEffect, useRef, useState } from "react";
import * as T from "three";
import { buildArrow, buildMassSoldier } from "@/components/battle/mass/mass-models";
import {
  createMassBattle,
  DEATH_SECONDS,
  KIND_ARCHER,
  KIND_CAVALRY,
  STATE_DYING,
  STATE_FIGHT,
  STATE_GONE,
  stepMassBattle,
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

const KINDS: MassKind[] = [0, 1, 2];

function armyOf(n: number): MassArmy {
  const infantry = Math.round(n * 0.5), archer = Math.round(n * 0.3);
  return { infantry, archer, cavalry: Math.max(0, n - infantry - archer) };
}

export default function MassBattleDemo({ total, dpr, zoom }: MassBattleDemoProps) {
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
    const battle: MassBattle = createMassBattle([armyOf(half), armyOf(total - half)], 20261216 + run);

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
    arrowMesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    arrowMesh.frustumCulled = false;
    scene.add(arrowMesh);

    // 카메라: 끌어서 이동, 휠·핀치로 확대
    const focus = new T.Vector3(0, 0, 0);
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

    const SCALE = 0.62;
    let raf = 0;
    let last = performance.now();
    let acc = 0, frames = 0, simAcc = 0, frameAcc = 0;
    const tick = (now: number): void => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t0 = performance.now();
      stepMassBattle(battle, dt * speedRef.current);
      const t1 = performance.now();
      if (follow) {
        if ((battle.frame & 15) === 1) {
          let sx = 0, sz = 0, n = 0, fx = 0, fz = 0, fn = 0;
          for (let i = 0; i < battle.count; i += 1) {
            const st = battle.state[i]!;
            if (st >= STATE_DYING) continue;
            sx += battle.x[i]!; sz += battle.z[i]!; n += 1;
            if (st === STATE_FIGHT && battle.kind[i] !== KIND_ARCHER) { fx += battle.x[i]!; fz += battle.z[i]!; fn += 1; }
          }
          if (fn > 20) followTo.set(fx / fn, 0, fz / fn);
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
        if (st === STATE_DYING) {
          const d = battle.deathT[i]!;
          pitchA = -Math.min(1, d / 0.35) * (kind === KIND_CAVALRY ? 0.5 : 1.45);
          y = -Math.max(0, d - (DEATH_SECONDS - 1)) * 0.9;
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
        writeMatrix(shadowArr, i * 16, x, 0, z, 0, 0, kind === KIND_CAVALRY ? 1.6 : 1);
      }
      for (const g of groups) {
        g.body.instanceMatrix.needsUpdate = true;
        g.arm.instanceMatrix.needsUpdate = true;
      }
      shadows.instanceMatrix.needsUpdate = true;

      const arrowArr = arrowMesh.instanceMatrix.array;
      let n = 0;
      for (const a of battle.arrows) {
        if (!a.active || n >= 2048) continue;
        const p = a.t / a.duration;
        const dist = Math.hypot(a.toX - a.fromX, a.toZ - a.fromZ);
        const arc = dist * 0.22;
        const x = a.fromX + (a.toX - a.fromX) * p;
        const z = a.fromZ + (a.toZ - a.fromZ) * p;
        const y = 1.1 + arc * 4 * p * (1 - p);
        const vy = arc * 4 * (1 - 2 * p);
        writeMatrix(arrowArr, n * 16, x, y, z, Math.atan2(a.toX - a.fromX, a.toZ - a.fromZ), -Math.atan2(vy, dist), 0.9);
        n += 1;
      }
      arrowMesh.count = n;
      arrowMesh.instanceMatrix.needsUpdate = true;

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
  }, [total, dpr, zoom, run]);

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
