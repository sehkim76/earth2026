"use client";

import { useEffect, useRef } from "react";
import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { createToonGradient } from "@/lib/toon-lighting";
import { TROOP_KINDS } from "@/lib/city";
import { makeLord, type LordModel } from "@/components/battle/lord-model";
import { fieldPainter, type Model } from "@/components/battle/field-models";
import type { EncounterView, Strike } from "@/lib/atb";

interface Props {
  view: EncounterView;
  target: number;
  onTarget: (index: number) => void;
}
interface Piece extends Model {
  home: T.Vector3;
  side: number;
  index: number;
}
export default function FieldStage({ view, target, onTarget }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLSpanElement>(null);
  const live = useRef({ view, target, onTarget });

  useEffect(() => {
    live.current = { view, target, onTarget };
  }, [view, target, onTarget]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: T.WebGLRenderer;
    try {
      renderer = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "low-power" });
    } catch {
      el.dataset.unavailable = "true";
      return;
    }
    delete el.dataset.unavailable;
    const scene = new T.Scene();
    const sky = 0x51687e;
    const backdrop = document.createElement("canvas");
    backdrop.width = 256;
    backdrop.height = 512;
    const brush = backdrop.getContext("2d");
    if (brush) {
      const wash = brush.createLinearGradient(0, 0, 0, 512);
      wash.addColorStop(0, "#416281");
      wash.addColorStop(0.47, "#bab1aa");
      wash.addColorStop(0.65, "#f4c691");
      wash.addColorStop(1, "#9e9982");
      brush.fillStyle = wash;
      brush.fillRect(0, 0, 256, 512);
    }
    const skyTexture = new T.CanvasTexture(backdrop);
    skyTexture.colorSpace = T.SRGBColorSpace;
    scene.background = skyTexture;
    scene.fog = new T.Fog(sky, 44, 88);
    const camera = new T.OrthographicCamera(-8, 8, 5, -5, 0.1, 110);
    const gradient = createToonGradient();
    const painter = fieldPainter(gradient);
    const { shape, box, ball, cone, cylinder, gem } = painter;
    const landscape = new T.Group();
    scene.add(landscape);
    const battle = live.current.view;
    let seed = 24751;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    scene.add(new T.HemisphereLight(0xe9f1ff, 0xb29894, 0.95));
    const sun = new T.DirectionalLight(0xffe9ca, 2.65);
    sun.position.set(-7, 13, 6);
    scene.add(sun);
    const rim = new T.DirectionalLight(0x95ddff, 0.42);
    rim.position.set(2, 5, -7);
    scene.add(rim);
    shape(landscape, box, 0x6f805f, 0, -0.36, 0, 150, 0.62, 150);
    shape(landscape, cylinder, 0x8c9572, 0, -0.12, 0, 8.6, 0.23, 4.9);
    shape(landscape, cylinder, 0xb5a27d, 0, -0.085, 0, 7.0, 0.18, 3.9);
    for (let i = 0; i < 145; i++) {
      const x = (rand() - 0.5) * 28,
        z = (rand() - 0.5) * 17;
      shape(
        landscape,
        ball,
        i % 2 ? 0x8c9476 : 0xc2b68f,
        x,
        0.016,
        z,
        0.08 + rand() * 0.18,
        0.025,
        0.06 + rand() * 0.15,
      );
    }
    for (let i = 0; i < 44; i++) {
      const x = (rand() - 0.5) * 26,
        z = (rand() - 0.5) * 12;
      if (Math.abs(z) < 2.6 && Math.abs(x) < 5.2) continue;
      const size = 0.22 + rand() * 0.68;
      shape(landscape, ball, 0x828771, x, 0.17 * size, z, size * 0.82, size * 0.61, size);
      for (let j = 0; j < 3; j++)
        shape(
          landscape,
          cone,
          j % 2 ? 0x7c925c : 0x576f53,
          x + rand() * 0.5,
          0.16,
          z + rand() * 0.5,
          0.1,
          0.3 + rand() * 0.22,
          0.11,
        ).rotation.z = rand() * 0.5;
    }
    for (let i = 0; i < 32; i++) {
      const x = ((i % 16) - 7.5) * 3.85 + (rand() - 0.5) * 3,
        z = i < 16 ? -25 : -16;
      shape(
        landscape,
        cone,
        i < 16 ? 0x637c8b : 0x405e63,
        x,
        1.3,
        z,
        3 + rand() * 4,
        5 + rand() * 7,
        4 + rand() * 3,
      );
    }
    for (let i = 0; i < 32; i++) {
      const x = (rand() - 0.5) * 38,
        z = -5 - rand() * 12,
        h = 1.5 + rand() * 3.5;
      shape(landscape, box, 0x514d3b, x, h * 0.28, z, 0.19, h * 0.57, 0.22);
      for (let layer = 0; layer < 3; layer++)
        shape(
          landscape,
          cone,
          layer === 2 ? 0x42645b : 0x2f514b,
          x,
          h * (0.38 + layer * 0.22),
          z,
          h * (0.32 - layer * 0.065),
          h * 0.62,
          h * (0.32 - layer * 0.065),
        );
    }
    // A two-tier tiled gate and stone curtain wall mark the castle approach.
    const gateX = battle.castle ? 0 : 4.5,
      gateZ = battle.castle ? -6.6 : -8.8;
    for (const dir of [-1, 1]) {
      for (let i = 0; i < (battle.castle ? 5 : 0); i++) {
        const x = gateX + dir * (2.2 + i * 1.38);
        shape(landscape, box, 0x777f78, x, 0.59, gateZ, 1.38, 1.18, 0.8);
        shape(landscape, box, 0x46564f, x, 1.22, gateZ, 1.43, 0.14, 0.88);
        shape(landscape, box, 0x92978a, x, 1.48, gateZ, 0.74, 0.4, 0.6);
      }
      shape(landscape, box, 0x8d5344, gateX + dir * 1.19, 1.35, gateZ, 0.31, 2.7, 0.37);
      shape(landscape, box, 0x654c37, gateX + dir * 1.19, 0.12, gateZ, 0.48, 0.24, 0.51);
      shape(landscape, cylinder, 0xf5a957, gateX + dir * 0.99, 1.82, gateZ + 0.42, 0.13, 0.26, 0.13);
      shape(landscape, box, 0x903e35, dir * 7, 1.55, -1, 0.1, 3.1, 0.1);
      shape(landscape, box, dir === 1 ? 0x9d463a : 0x34656f, dir * 7 + 0.36, 2.22, -1, 0.69, 1.19, 0.047);
      shape(landscape, gem, 0xefca7a, dir * 7 + 0.36, 2.24, -0.96, 0.16, 0.24, 0.04);
    }
    for (let k = 0; k < 2; k++) {
      const y = 2.15 + k * 0.82,
        w = 3.3 - k * 0.85;
      shape(landscape, box, 0x567c6c, gateX, y, gateZ, w, 0.42, 1.42 - k * 0.25);
      shape(landscape, box, 0x263f4d, gateX, y + 0.29, gateZ, w + 0.75, 0.17, 1.95 - k * 0.28);
      for (const dir of [-1, 1])
        shape(
          landscape,
          box,
          0x253c44,
          gateX + dir * (w * 0.5 + 0.22),
          y + 0.37,
          gateZ,
          0.48,
          0.15,
          1.95 - k * 0.28,
        ).rotation.z = dir * 0.26;
      shape(landscape, cone, 0x344e58, gateX, y + 0.57, gateZ, w * 0.62, 0.73, 1.08 - k * 0.13).rotation.y = 0.22;
    }
    const moonGeometry = new T.CircleGeometry(1.5, 48);
    const moonMaterial = new T.MeshBasicMaterial({ color: 0xffdda3, fog: false });
    const moon = new T.Mesh(moonGeometry, moonMaterial);
    moon.position.set(-4.8, 5.4, -33);
    scene.add(moon);
    const merged: T.BufferGeometry[] = [];
    // Static scenery is batched by material to keep draw calls low on phones.
    landscape.updateMatrixWorld(true);
    const batches = new Map<T.Material, T.BufferGeometry[]>();
    for (const child of [...landscape.children]) {
      if (!(child instanceof T.Mesh)) continue;
      const src = child.geometry as T.BufferGeometry;
      const g = (src.index ? src.toNonIndexed() : src.clone()).applyMatrix4(child.matrixWorld);
      const material = child.material as T.Material;
      const batch = batches.get(material) ?? [];
      batch.push(g);
      batches.set(material, batch);
      landscape.remove(child);
    }
    for (const [material, geos] of batches) {
      const g = mergeGeometries(geos);
      geos.forEach((v) => v.dispose());
      if (g) {
        merged.push(g);
        landscape.add(new T.Mesh(g, material));
      }
    }
    const pieces: Piece[] = [];
    const lords: LordModel[] = [];
    for (const side of [0, 1] as const) {
      const units = battle.teams[side];
      const occupied = units.flatMap((u, i) => (u.maxHp > 0 ? [i] : []));
      occupied.forEach((index, rank) => {
        const unit = units[index];
        let model: Model;
        if (side === 1 && battle.tier) {
          model = painter.animal(battle.tier);
        } else if (unit.kind === "lord") {
          const lord = makeLord(unit.lordId, gradient);
          const ranks = TROOP_KINDS.filter((kind) => (unit.troops?.[kind] ?? 0) > 0);
          ranks.forEach((kind, i) => {
            const escort = painter.soldier(kind, side === 1);
            escort.root.scale.setScalar(0.53);
            escort.root.position.set((i % 2 ? 1 : -1) * 0.8, 0, -0.42 - Math.floor(i / 2) * 0.75);
            lord.root.add(escort.root);
          });
          lords.push(lord);
          model = lord;
        } else {
          model = painter.soldier(unit.kind, side === 1);
        }
        const dir = side === 0 ? -1 : 1;
        const lane = occupied.length === 1 ? 0 : rank - (occupied.length - 1) / 2;
        const home = new T.Vector3(dir * (2.25 + (index >= 3 ? 1.55 : 0) - lane * 0.35), 0.04, lane * 1.72);
        model.root.position.copy(home);
        model.root.rotation.y = side === 0 ? 0.94 : -0.94;
        model.root.scale.setScalar(side === 1 && battle.tier && occupied.length === 1 ? 1.22 : 1);
        scene.add(model.root);
        pieces.push({ ...model, side, index, home });
        shape(scene, cylinder, 0x676757, home.x, 0.025, home.z, 0.6, 0.018, 0.35);
      });
    }
    const ringGeo = new T.RingGeometry(0.57, 0.66, 48),
      ringMat = new T.MeshBasicMaterial({ color: 0xffcd71, side: T.DoubleSide });
    const cursor = new T.Mesh(ringGeo, ringMat);
    cursor.rotation.x = -Math.PI / 2;
    scene.add(cursor);
    const pointer = shape(scene, gem, 0xffc66b, 0, 0, 0, 0.12, 0.22, 0.12);
    const stone = shape(scene, ball, 0x797669, 0, 0, 0, 0.23, 0.21, 0.24);
    const glow = shape(scene, gem, 0xffc781, 0, 0, 0, 0.24, 0.24, 0.24);
    const shieldMat = new T.MeshBasicMaterial({
      color: 0x7fe7dd,
      transparent: true,
      opacity: 0.25,
      depthWrite: false,
      wireframe: true,
    });
    const shield = new T.Mesh(ball, shieldMat);
    scene.add(shield);
    const slashGeo = new T.RingGeometry(0.84, 1, 40, 1, 0, Math.PI * 1.45);
    const slashMat = new T.MeshBasicMaterial({
      color: 0xffec9f,
      side: T.DoubleSide,
      transparent: true,
      depthWrite: false,
    });
    const slash = new T.Mesh(slashGeo, slashMat);
    scene.add(slash);
    const sparks = Array.from({ length: 8 }, (_, i) =>
      shape(scene, gem, i % 2 ? 0xff651d : 0xffc54f, 0, 0, 0, 0.1, 0.1, 0.1),
    );
    const ray = new T.Raycaster();
    const clicked = (e: PointerEvent): void => {
      const b = el.getBoundingClientRect();
      ray.setFromCamera(
        new T.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2),
        camera,
      );
      const enemies = pieces.filter((p) => p.side === 1 && live.current.view.teams[1][p.index]?.alive);
      const hit = ray.intersectObjects(
        enemies.map((p) => p.root),
        true,
      )[0];
      if (!hit) return;
      let item: T.Object3D | null = hit.object;
      while (item) {
        const found = enemies.find((p) => p.root === item);
        if (found) {
          live.current.onTarget(found.index);
          break;
        }
        item = item.parent;
      }
    };
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.7));
    renderer.domElement.setAttribute("aria-hidden", "true");
    el.prepend(renderer.domElement);
    const resize = (): void => {
      const w = Math.max(1, el.clientWidth),
        h = Math.max(1, el.clientHeight),
        aspect = w / h;
      const vertical = Math.max(3.0, (aspect < 1 ? 5.45 : 6.25) / aspect);
      camera.left = -vertical * aspect;
      camera.right = vertical * aspect;
      camera.top = vertical;
      camera.bottom = -vertical;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    el.addEventListener("pointerup", clicked);
    const opened = performance.now();
    let raf = 0,
      lastTurn = battle.turn,
      begin = 0,
      events: Strike[] = [];
    const coord = new T.Vector3();
    const frame = (ms: number): void => {
      const { view: v, target: selected } = live.current;
      if (v.turn !== lastTurn) {
        lastTurn = v.turn;
        begin = ms;
        events = v.moves;
      }
      const age = Math.max(0, ms - begin),
        idx = Math.floor(age / 420),
        phase = (age % 420) / 420;
      const ev = events[idx],
        pulse = ev ? Math.sin(phase * Math.PI) : 0;
      const source = ev ? pieces.find((p) => p.side === ev.side && p.index === ev.actor) : undefined;
      const victim = ev
        ? pieces.find((p) => p.side === (ev.command === "guard" ? ev.side : 1 - ev.side) && p.index === ev.target)
        : undefined;
      const siegeShot = !!source?.siegeLever && ev?.command !== "guard";
      const pan = source ? source.home.x * 0.1 * pulse : 0;
      const entry = Math.max(0, 1 - (ms - opened) / 1050);
      camera.position.set(pan + entry * 2, 14 + entry * 1.4, 44);
      camera.lookAt(pan, 1.42, 0);
      for (const p of pieces) {
        const alive = v.teams[p.side][p.index].alive;
        p.root.position.copy(p.home);
        const dying =
          (p === victim && pulse > 0) ||
          events.slice(idx + 1).some((e) => e.side !== p.side && e.target === p.index);
        p.root.visible = alive || dying;
        p.body.position.y = Math.sin(ms * 0.003 + p.index * 1.7 + p.side) * 0.035;
        p.body.rotation.z = 0;
        p.arm.rotation.x = -0.1 + Math.sin(ms * 0.004 + p.index) * 0.07;
        if (p.siegeLever) p.siegeLever.rotation.x = -0.65;
        if (p === source && victim && ev) {
          if (p.siegeLever && siegeShot) p.siegeLever.rotation.x += Math.sin(phase * 2 * Math.PI) * 0.65;
          else if (ev.command === "attack" || ev.command === "limit") p.root.position.lerp(victim.home, pulse * 0.78);
          p.arm.rotation.x = -1.8 * pulse;
          p.body.rotation.z = pulse * (p.side ? -0.19 : 0.19);
        }
        if (p === victim && p !== source && phase > 0.5) p.root.position.x += Math.sin(phase * Math.PI * 6) * 0.12;
      }
      lords.forEach((lord) => lord.animate(ms));
      const focus = pieces.find((p) => p.side === 1 && p.index === selected && p.root.visible);
      cursor.visible = pointer.visible = !!focus;
      if (focus) {
        cursor.position.set(focus.home.x, 0.06, focus.home.z);
        pointer.position.copy(focus.home);
        pointer.position.y = 2.55 + 0.09 * Math.sin(ms * 0.006);
        pointer.rotation.y = ms * 0.003;
      }
      shield.visible = ev?.command === "guard" && !!source;
      if (shield.visible && source) {
        shield.position.copy(source.home);
        shield.position.y += 1;
        shield.scale.setScalar(0.82 + 0.45 * pulse);
        shieldMat.opacity = 0.48 * pulse;
        shield.rotation.y = phase * Math.PI;
      }
      slash.visible = !siegeShot && ev?.command === "limit" && !!victim;
      if (slash.visible && victim) {
        slash.position.copy(victim.home);
        slash.position.y += 1.1;
        slash.position.z += 0.45;
        slash.rotation.set(-0.45, 0.28, phase * Math.PI * 2);
        slash.scale.set(1.6 * pulse, 1.05 * pulse, 1);
        slashMat.opacity = pulse;
      }
      sparks.forEach((spark, i) => {
        spark.visible = !siegeShot && ev?.command === "magic" && !!source && !!victim;
        if (!spark.visible || !source || !victim) return;
        const t = Math.max(0, phase - i * 0.036);
        const angle = i * 2.4 + phase * 5;
        spark.position.copy(source.home).lerp(victim.home, t);
        spark.position.y += 1 + 0.55 * Math.sin(t * Math.PI) + 0.23 * Math.sin(angle);
        spark.position.z += 0.28 * Math.cos(angle);
        spark.scale.setScalar((0.16 - 0.012 * i) * pulse);
      });
      stone.visible = siegeShot && !!source && !!victim;
      if (stone.visible && source && victim) {
        stone.position.copy(source.home).lerp(victim.home, phase);
        stone.position.y += 0.85 + 1.9 * pulse;
        stone.rotation.set(phase * 6, phase * 4, 0);
      }
      glow.visible = !siegeShot && !!(ev && source && victim && ev.command !== "guard");
      if (ev && source && victim) {
        glow.position.copy(source.home).lerp(victim.home, phase);
        glow.position.y = 1 + Math.sin(phase * Math.PI) * 0.55;
        glow.rotation.set(ms * 0.007, ms * 0.006, 0);
        glow.scale.setScalar((ev.command === "magic" || ev.command === "limit" ? 0.42 : 0.17) * pulse);
        (glow.material as T.MeshToonMaterial).emissive.setHex(ev.command === "magic" ? 0xff6b31 : 0xbba555);
        if (feedback.current) {
          coord.copy(victim.home);
          coord.y = 2.15 + phase * 0.65;
          coord.project(camera);
          feedback.current.style.left = (coord.x * 0.5 + 0.5) * 100 + "%";
          feedback.current.style.top = (0.5 - coord.y * 0.5) * 100 + "%";
          feedback.current.style.opacity = phase > 0.32 ? "1" : "0";
          feedback.current.textContent = ev.command === "guard" ? "방어" : String(ev.damage);
        }
      } else if (feedback.current) feedback.current.style.opacity = "0";
      renderer.render(scene, camera);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      el.removeEventListener("pointerup", clicked);
      merged.forEach((g) => g.dispose());
      ringGeo.dispose();
      ringMat.dispose();
      shieldMat.dispose();
      slashGeo.dispose();
      slashMat.dispose();
      moonGeometry.dispose();
      moonMaterial.dispose();
      skyTexture.dispose();
      lords.forEach((lord) => lord.dispose());
      painter.dispose();
      gradient.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [view.battleId]);
  return (
    <div ref={host} className="field-stage">
      <p className="field-no-gl">3D 그래픽을 사용할 수 없습니다. 아래에서 전투 명령을 선택하세요.</p>
      <span ref={feedback} className="field-damage" aria-hidden="true" />
    </div>
  );
}
