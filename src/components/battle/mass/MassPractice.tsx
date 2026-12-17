"use client";

import { useState } from "react";
import { MassBattleScreen, type MassBattleView } from "@/components/battle/mass/MassBattleScreen";
import { newCityState, troopMultipliers } from "@/lib/city";
import { battleScale, buildArmy, defaultCastleLook, outlawArmy, outlawTroops, type ArmyCommander } from "@/lib/mass-battle/armies";
import { KIND_ARCHER, KIND_CAVALRY, KIND_INFANTRY, KIND_SIEGE, type MassBattleSpec, type MassSquadSpec } from "@/lib/mass-battle/sim";

interface MassPracticeProps {
  /** 첫 토벌 연습: 영주 Lv.1 + 보병 100 대 멧돼지 무리 */
  drill?: boolean;
  /** 모의 전투 병사 수 (양쪽 합) */
  total?: number;
  /** 성벽 전장으로 */
  siege?: boolean;
  dpr?: number;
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
  return out;
}

function practiceView(props: MassPracticeProps): MassBattleView {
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
      troops: { infantry: 100, archer: 0, cavalry: 0, mage: 0 },
      mult: troopMultipliers(starter.tech, starter.buildings),
    };
    const scale = battleScale(100, outlawTroops(1));
    spec = { seed: 1, walls: null, armies: [buildArmy([lord], scale).army, outlawArmy(1, scale).army] };
    defenderName = "멧돼지 무리";
    tier = 1;
  } else {
    const total = Math.max(100, Math.min(4000, props.total ?? 1000));
    const half = Math.round(total / 2);
    spec = {
      seed: 20261217,
      walls: props.siege ? { level: 4, segmentHp: 1220, gateHp: 830 } : null,
      armies: [
        { squads: sandboxSquads(half, false), formation: "bang" },
        { squads: sandboxSquads(props.siege ? Math.round(half * 0.5) : total - half, true), formation: "hakik" },
      ],
    };
  }
  return { battleId: "practice", spec, defenderName, tier, castle: !!spec.walls, castleLook: spec.walls ? defaultCastleLook("lord") : null, expiresAt: 0, serverNow: 0, result: null };
}

export function MassPractice(props: MassPracticeProps) {
  const [view] = useState(() => practiceView(props));
  return <MassBattleScreen battleId="practice" practice={view} drill={props.drill} dpr={props.dpr} />;
}
