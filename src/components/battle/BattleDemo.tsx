"use client";

import { useState } from "react";

import { BattleScreen, type FieldOrder } from "@/components/battle/battle-screen";
import { issueCommand, startAtb, type EncounterView } from "@/lib/atb";
import { armyStats, emptyTroops, LORD_TROOPS_PER_LEVEL, newCityState } from "@/lib/city";
import { commanderLevelCap } from "@/lib/battle/commanders";
import { outlawFormation, type AutoUnitKind } from "@/lib/auto-battle";

interface BattleDemoProps {
  drill?: boolean;
  kind: string;
  level: number;
  tier: number;
  seed: number;
}

const KINDS: readonly AutoUnitKind[] = ["lord", "infantry", "archer", "cavalry", "mage"];

function createPractice(props: BattleDemoProps): (order?: FieldOrder) => EncounterView {
  const kind = props.kind === "siege" ? "mage" : KINDS.find((value) => value === props.kind) ?? "lord";
  const level = Math.max(1, Math.min(commanderLevelCap(kind), Math.floor(props.level) || 3));
  const tier = Math.max(1, Math.min(3, Math.floor(props.tier) || 2)) as 1 | 2 | 3;
  const name = ["아기 멧돼지", "아기곰", "아기호랑이"][tier - 1];
  const troops = kind === "lord" ? { ...emptyTroops(), infantry: LORD_TROOPS_PER_LEVEL } : undefined;
  const starter = newCityState(0);
  const stats = props.drill ? armyStats("lord", troops, starter.tech, starter.buildings) : null;
  const state = startAtb(
    [{ kind, level, troops, bonusHp: stats?.hp, bonusAtk: stats?.atk, name: kind === "mage" ? "공성 선봉장" : "선봉장" }, null, null, props.drill ? null : { kind: "archer", level: Math.min(level, commanderLevelCap("archer")), name: "궁수" }, null],
    outlawFormation(tier, name),
    props.seed,
  );
  let readyAt = 0;
  return (order?: FieldOrder): EncounterView => {
    const now = Date.now();
    if (!readyAt) readyAt = now + state.time;
    if (order && order.turn === state.turn && state.winner === null) {
      const previous = state.time;
      if (order.command === "retreat") {
        state.winner = 1;
        state.turn++;
        state.moves = [];
      } else if (now < readyAt || !issueCommand(state, order.command, order.target)) {
        throw new Error("지금 사용할 수 없는 명령입니다.");
      }
      readyAt = now + Math.max(420 * state.moves.length, state.time - previous);
    }
    return {
      ...structuredClone(state),
      battleId: "practice",
      defenderName: name,
      tier,
      castle: false,
      readyAt,
      serverNow: now,
      expiresAt: now + 600000,
      reward: props.drill ? ["모의 훈련 · 실제 병력과 전적은 유지됩니다."] : [],
    };
  };
}

export function BattleDemo(props: BattleDemoProps) {
  const [practice] = useState(() => createPractice(props));
  return <BattleScreen battleId="practice" practice={practice} drill={props.drill} />;
}
