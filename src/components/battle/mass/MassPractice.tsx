"use client";

import { useEffect, useState } from "react";
import { MassBattleScreen, type MassBattleView } from "@/components/battle/mass/MassBattleScreen";
import { emptyTroops, newCityState, troopMultipliers } from "@/lib/city";
import { battleScale, buildArmy, defaultCastleLook, outlawArmy, outlawTroops, seaScale, type ArmyCommander } from "@/lib/mass-battle/armies";
import { shipSpecs } from "@/lib/mass-battle/ships";
import type { SeaWeather } from "@/lib/sea-weather";
import type { BattlePlace } from "@/lib/mass-battle/terrain";
import { KIND_ARCHER, KIND_CAVALRY, KIND_INFANTRY, KIND_SIEGE, type MassBattleSpec, type MassSquadSpec } from "@/lib/mass-battle/sim";

export type SeaPracticeKind = "infantry" | "archer" | "cannon" | "mix";

/** 모의 해상전의 배 한 척: 부대 하나 (병력 100) */
const seaCrew = (kind: SeaPracticeKind, name: string): ArmyCommander => ({
  commanderId: null, name, kind: kind === "mix" ? "infantry" : kind, level: 1, mult: null,
  troops: kind === "mix" ? { ...emptyTroops(), infantry: 50, archer: 30, cannon: 20 } : { ...emptyTroops(), [kind]: 100 },
});

interface MassPracticeProps {
  /** 싸우는 지도 위치 */
  place?: BattlePlace;
  /** 첫 토벌 연습: 영주 Lv.1 + 보병 100 대 멧돼지 무리 */
  drill?: boolean;
  /** 모의 전투 병사 수 (양쪽 합) */
  total?: number;
  /** 성벽 전장으로 */
  siege?: boolean;
  /** 성벽 전장을 항구로 */
  harbor?: boolean;
  station?: boolean;
  /** 성벽 전장의 치 수 */
  chi?: number;
  /** 해상전: 한쪽 배마다 태울 병종. 예) ["infantry", "cannon"] */
  sea?: { mine: SeaPracticeKind[]; enemy: SeaPracticeKind[] };
  /** 해상전의 조류와 날씨 */
  weather?: SeaWeather;
  dpr?: number;
  /** false면 가벼운 예전 병사로 본다 */
  fine?: boolean;
}

function sandboxSquads(n: number, enemy: boolean): MassSquadSpec[] {
  const siege = Math.max(2, Math.round(n * 0.015));
  const infantry = Math.round(n * 0.47), archer = Math.round(n * 0.28);
  const cavalry = Math.max(0, n - siege - infantry - archer);
  const name = enemy ? "적" : "아군";
  const split = (kind: 0 | 1 | 2 | 3, total: number, label: string): MassSquadSpec[] => {
    const parts = Math.max(1, Math.ceil(total / 120));
    return Array.from({ length: parts }, (_, p) => ({
      kind,
      look: 0,
      n: Math.floor(total / parts) + (p < total % parts ? 1 : 0),
      hp: 1,
      atk: 1,
      name: `${name} ${label}${parts > 1 ? ` ${p + 1}` : ""}`,
    }));
  };
  const out = [
    ...split(KIND_INFANTRY, infantry, "보병"),
    ...split(KIND_ARCHER, archer, "궁병"),
    ...split(KIND_CAVALRY, cavalry, "기병"),
    ...split(KIND_SIEGE, siege, "투석기"),
  ];
  if (out[0]) out[0].lead = true;
  // 병종마다 장수 한 명 (아군 첫 부대는 영주)
  let cmd = -1, last = -1;
  out.forEach((q) => {
    if (q.kind !== last) {
      cmd += 1;
      last = q.kind;
      q.general = !enemy && cmd === 0 ? { name: "영주", lordId: "goguryeo-falcon" } : { name: `${name} 장수 ${cmd + 1}` };
    }
    q.cmd = cmd;
  });
  return out;
}

function practiceView(props: MassPracticeProps, lordId?: string): MassBattleView {
  let spec: MassBattleSpec;
  let defenderName = "모의 전투";
  let tier: number | null = null;
  if (props.drill) {
    const starter = newCityState(0);
    const lord: ArmyCommander = {
      commanderId: "lord",
      name: "영주",
      kind: "lord",
      level: 1,
      troops: { ...emptyTroops(), infantry: 100 },
      mult: troopMultipliers(starter.tech, starter.buildings),
      lordId,
    };
    const scale = battleScale(100, outlawTroops(1));
    spec = { seed: 1, walls: null, armies: [buildArmy([lord], scale).army, outlawArmy(1, scale).army] };
    defenderName = "멧돼지 무리";
    tier = 1;
  } else if (props.sea) {
    const mine = props.sea.mine.map((kind, i) => seaCrew(kind, `아군 ${i + 1}함`));
    const enemy = props.sea.enemy.map((kind, i) => seaCrew(kind, `적 ${i + 1}함`));
    const scale = seaScale(mine, enemy);
    spec = { seed: 20261227, walls: null, armies: [buildArmy(mine, scale).army, buildArmy(enemy, scale).army], ships: shipSpecs([mine.map((c) => c.name), enemy.map((c) => c.name)]), weather: props.weather };
    defenderName = "모의 해전";
  } else {
    const total = Math.max(100, Math.min(4000, props.total ?? 1000));
    const half = Math.round(total / 2);
    spec = {
      seed: 20261217,
      walls: props.siege ? { level: 4, segmentHp: 1220, gateHp: 830, chi: props.chi ?? 0 } : null,
      armies: [
        { squads: sandboxSquads(half, false), formation: "bang" },
        { squads: sandboxSquads(props.siege ? Math.round(half * 0.5) : total - half, true), formation: "hakik" },
      ],
    };
  }
  return { battleId: "practice", spec, defenderName, tier, castle: !!spec.walls, castleLook: spec.walls ? { ...defaultCastleLook("lord"), harbor: props.harbor || undefined, station: props.station || undefined } : null, place: props.place ?? null, expiresAt: 0, serverNow: 0, result: null };
}

export function MassPractice(props: MassPracticeProps) {
  const [view, setView] = useState<MassBattleView | null>(() => (props.drill ? null : practiceView(props)));
  const drill = !!props.drill;
  useEffect(() => {
    if (!drill) return;
    // 첫 토벌 연습도 지도에서 고른 영주 모델로 싸운다 (못 받아 오면 기본 영주)
    let done = false;
    const finish = (lordId?: string): void => {
      if (done) return;
      done = true;
      setView(practiceView({ drill: true }, lordId));
    };
    const timer = window.setTimeout(() => finish(), 2500);
    void fetch("/api/map-settings", { credentials: "include", cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { settings?: { selectedCharacter?: unknown } } | null) => {
        const id = body?.settings?.selectedCharacter;
        finish(typeof id === "string" ? id : undefined);
      })
      .catch(() => finish());
    return () => window.clearTimeout(timer);
  }, [drill]);
  if (!view) return <div className="fixed inset-0 bg-[#bfd8e6]" />;
  return <MassBattleScreen battleId="practice" practice={view} drill={props.drill} dpr={props.dpr} fine={props.fine} />;
}
