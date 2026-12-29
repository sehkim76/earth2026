// 전투 출전·정산 서버 유틸 (대규모 전투 @/lib/mass-battle/server 가 쓴다). 서버 전용.
//
// - 공격 편성: 클라가 고른 지휘관 id 1~5기 (서버가 소유·부상·상태 검증)
// - 수비 편성: 서버가 구성 (무법자 티어 / 상대 지휘관 / 성 주둔)
// - 정산: 선두 지휘관은 full XP·승수, 나머지는 참가 XP. 패배 시 선두만 부상 30분.

import {
  BattleError,
  INJURY_MS,
  listCommanders,
  makeBattleId,
  makeBattleSeed,
  resolveCommander,
  toJsonObject,
  type JsonObject,
  type LordSnapshot,
} from "@/lib/battle-server";
import { battleXp, levelFromXp } from "@/lib/battle";
import { OUTLAW_TIER_LABEL, effectiveOutlawTier, outlawTierForId } from "@/lib/battle/outlaw";
import {
  type AutoFormation,
  type AutoSlot,
  type AutoUnitKind,
} from "@/lib/auto-battle";
import { extractMapUserSettingsFromData } from "@/lib/map-settings";
import { isDefeatReturning, loadUnits, withShipLosses, withUnits } from "@/lib/units";

import type { Tx } from "@/lib/territory";

export interface ResolvedSlot extends AutoSlot {
  commanderId: string;
}

export interface AutoBattleStartInput {
  /** 5칸 슬롯 (null = 빈 칸). 전위 0~2 + 후위 3~4, 위치 그대로 전투에 반영. */
  slots: Array<string | null>;
  skillTick?: number;
  skillKind?: AutoUnitKind;
  seed?: number;
}

export interface SettledCommander {
  id: string;
  xpBefore: number;
  xpAfter: number;
  levelBefore: number;
  levelAfter: number;
  wins: number;
  battles: number;
}

const TROOP_KINDS: ReadonlyArray<AutoUnitKind> = ["infantry", "archer", "cavalry", "mage", "cannon"];

function toAutoKind(kind: string): AutoUnitKind {
  return kind === "lord" ? "lord" : (TROOP_KINDS as readonly string[]).includes(kind) ? (kind as AutoUnitKind) : "infantry";
}

export { toAutoKind as toAutoBattleKind };

/** 클라 slots → 서버 검증된 공격 편성 (중복·미보유·부상 거부). 선두가 출전 지휘관. */
export function buildAttackerFormation(
  data: ReturnType<typeof toJsonObject>,
  input: AutoBattleStartInput,
  lord: LordSnapshot,
  now: number,
): { formation: AutoFormation; resolved: ResolvedSlot[]; leadId: string; leadPos: { lat: number; lon: number } } {
  const idList = (Array.isArray(input.slots) ? input.slots : []).map((v) => (typeof v === "string" ? v.trim() : ""));
  if (idList.length > 5) throw new BattleError("invalid", 400, "편성은 1~5기입니다.");
  const ids = idList.filter(Boolean);
  if (ids.length === 0) throw new BattleError("invalid", 400, "편성은 1~5기입니다.");
  if (new Set(ids).size !== ids.length) throw new BattleError("invalid", 400, "중복된 지휘관입니다.");
  const byId = new Map<string, { pos: { lat: number; lon: number }; slot: ResolvedSlot }>();
  for (const id of ids) {
    if (byId.has(id)) continue;
    if (isDefeatReturning(data, id, now)) throw new BattleError("defeat_return", 409, "져서 귀환 중인 부대는 출전할 수 없습니다.");
    const c = resolveCommander(data, id, lord, now);
    byId.set(id, {
      pos: { lat: c.lat, lon: c.lon },
      slot: { commanderId: c.id, kind: toAutoKind(c.kind), name: c.name, level: c.level },
    });
  }
  const resolved: ResolvedSlot[] = [];
  const formation: AutoFormation = [0, 1, 2, 3, 4].map((i) => {
    const entry = idList[i] ? byId.get(idList[i] as string) : undefined;
    if (!entry) return null;
    if (!resolved.some((r) => r.commanderId === entry.slot.commanderId)) resolved.push(entry.slot);
    return { kind: entry.slot.kind, name: entry.slot.name, level: entry.slot.level };
  });
  const lead = resolved[0];
  const leadPos = lead ? byId.get(lead.commanderId)?.pos : undefined;
  if (!lead || !leadPos) throw new BattleError("invalid", 400, "편성이 비었습니다.");
  applyLordAppearance(formation, data);
  return { formation, resolved, leadId: lead.commanderId, leadPos };
}

export function applyLordAppearance(formation: AutoFormation, ownerData: unknown): void {
  const lord = formation.find((slot) => slot?.kind === "lord");
  if (lord) lord.lordId = extractMapUserSettingsFromData(ownerData).selectedCharacter;
}

/** 지휘관 목록 → 수비 편성. leadFirstId가 있으면 선두에 둔다. */
export function formationFromList(
  list: ReturnType<typeof listCommanders>,
  leadFirstId?: string,
  max = 5,
): { formation: AutoFormation; leadId: string | null; ids: Array<string | null> } {
  const avail = list.filter((c) => c.available);
  const ordered = leadFirstId
    ? [...avail.filter((c) => c.id === leadFirstId), ...avail.filter((c) => c.id !== leadFirstId)]
    : avail;
  const picked = ordered.slice(0, max);
  if (picked.length === 0) return { formation: [null, null, null, null, null], leadId: null, ids: [null, null, null, null, null] };
  const formation: AutoFormation = [0, 1, 2, 3, 4].map((i) => {
    const c = picked[i];
    if (!c) return null;
    return { kind: toAutoKind(c.kind), name: c.name, level: c.level };
  });
  return { formation, leadId: picked[0].id, ids: [0, 1, 2, 3, 4].map((i) => picked[i]?.id ?? null) };
}

export interface AutoSettleInput {
  data: ReturnType<typeof toJsonObject>;
  resolved: ResolvedSlot[];
  winner: 0 | 1 | "draw";
  kills: number;
  outlawTier: 1 | 2 | 3 | null;
  now: number;
}

/**
 * 정산 (순수): 선두는 full XP·승수, 나머지는 참가 XP(+10). 패배 시 선두만 부상.
 * data.commanders / lordInjuredUntil / units[].injuredUntil / lastBattleAt 갱신.
 */
export function settleAutoBattle(input: AutoSettleInput): {
  data: JsonObject;
  progress: SettledCommander[];
  injuredUntil: number | null;
  victory: boolean;
} {
  const { resolved, winner, kills, outlawTier, now } = input;
  const victory = winner === 0;
  const fullXp = battleXp({ won: victory, kills, outlawTier });
  const commanders = { ...((input.data.commanders ?? {}) as Record<string, { xp?: unknown; kind?: unknown; wins?: unknown; battles?: unknown }>) };
  const progress: SettledCommander[] = [];

  resolved.forEach((r, idx) => {
    const prev = commanders[r.commanderId] ?? {};
    const xpBefore = typeof prev.xp === "number" ? prev.xp : 0;
    const winsBefore = typeof prev.wins === "number" ? prev.wins : 0;
    const battlesBefore = typeof prev.battles === "number" ? prev.battles : 0;
    const gained = idx === 0 ? fullXp : 10;
    const xpAfter = xpBefore + gained;
    commanders[r.commanderId] = {
      xp: xpAfter,
      kind: (typeof prev.kind === "string" ? prev.kind : r.kind) as unknown,
      wins: winsBefore + (idx === 0 && victory ? 1 : 0),
      battles: battlesBefore + 1,
    };
    const levelBefore = levelFromXp(xpBefore, r.commanderId);
    const levelAfter = levelFromXp(xpAfter, r.commanderId);
    progress.push({
      id: r.commanderId,
      xpBefore,
      xpAfter,
      levelBefore,
      levelAfter,
      wins: winsBefore + (idx === 0 && victory ? 1 : 0),
      battles: battlesBefore + 1,
    });
  });

  let out: JsonObject = { ...input.data, commanders: commanders as unknown as JsonObject[string], lastBattleAt: now };
  const injuredUntil = winner === 1 ? now + INJURY_MS : null;
  const lead = resolved[0];
  if (!lead) throw new BattleError("invalid", 400, "편성이 비었습니다.");
  const leadId = lead.commanderId;
  if (injuredUntil !== null) {
    if (leadId === "lord") {
      out = { ...out, lordInjuredUntil: injuredUntil };
    } else {
      const units = loadUnits(out);
      if (units.some((u) => u.id === leadId)) {
        out = withUnits(
          out,
          units.map((u) => (u.id === leadId ? { ...u, injuredUntil } : u)),
        );
      }
    }
  }
  return { data: out, progress, injuredUntil, victory };
}

export { BattleError, makeBattleId, makeBattleSeed, effectiveOutlawTier, outlawTierForId, OUTLAW_TIER_LABEL };
export type { Tx };

/** 원군 참전 정산: 참가 XP +10만 (승수·부상 없음). 전투 결과(report)는 보낸 사람이 접속하면 소식으로 보여 준다. */
export async function settleReinforcement(
  tx: Tx,
  lenderUserId: string,
  unitId: string,
  now: number,
  report: string,
): Promise<void> {
  const row = await tx.missionUser.findUnique({ where: { userId: lenderUserId }, select: { data: true } });
  if (!row) return;
  const units = loadUnits(toJsonObject(row.data));
  const unit = units.find((u) => u.id === unitId);
  if (!unit) return;
  const data = toJsonObject(row.data);
  const commanders = { ...((data.commanders ?? {}) as Record<string, { xp?: unknown; kind?: unknown; wins?: unknown; battles?: unknown }>) };
  const prev = commanders[unitId] ?? {};
  const xpBefore = typeof prev.xp === "number" ? prev.xp : 0;
  commanders[unitId] = {
    xp: xpBefore + 10,
    kind: prev.kind ?? "infantry",
    wins: typeof prev.wins === "number" ? prev.wins : 0,
    battles: (typeof prev.battles === "number" ? prev.battles : 0) + 1,
  };
  const out: JsonObject = { ...data, commanders: commanders as unknown as JsonObject[string], lastBattleAt: now };
  await tx.missionUser.update({ where: { userId: lenderUserId }, data: { data: withShipLosses(out, [{ at: now, message: `원군 ${unit.name}: ${report}` }]) } });
}

/** 대인전 수비 측 선두 정산 (공격자 트랜잭션과 분리 — 교착 방지). */
export async function settleDefenderLead(
  tx: Tx,
  ownerId: string,
  leadCommanderId: string,
  defenderWon: boolean,
  kills: number,
  now: number,
): Promise<{ injuredUntil: number | null }> {
  const row = await tx.missionUser.findUnique({ where: { userId: ownerId }, select: { data: true } });
  if (!row) return { injuredUntil: null };
  if (leadCommanderId !== "lord") {
    const units = loadUnits(toJsonObject(row.data));
    if (!units.some((u) => u.id === leadCommanderId)) return { injuredUntil: null };
  }
  const data = toJsonObject(row.data);
  const commanders = { ...((data.commanders ?? {}) as Record<string, { xp?: unknown; kind?: unknown; wins?: unknown; battles?: unknown }>) };
  const prev = commanders[leadCommanderId] ?? {};
  const xpBefore = typeof prev.xp === "number" ? prev.xp : 0;
  const gained = battleXp({ won: defenderWon, kills, outlawTier: null });
  commanders[leadCommanderId] = {
    xp: xpBefore + gained,
    kind: prev.kind ?? (leadCommanderId === "lord" ? "lord" : "infantry"),
    wins: (typeof prev.wins === "number" ? prev.wins : 0) + (defenderWon ? 1 : 0),
    battles: (typeof prev.battles === "number" ? prev.battles : 0) + 1,
  };
  let out: JsonObject = { ...data, commanders: commanders as unknown as JsonObject[string], lastBattleAt: now };
  const injuredUntil = !defenderWon ? now + INJURY_MS : null;
  if (injuredUntil !== null) {
    if (leadCommanderId === "lord") {
      out = { ...out, lordInjuredUntil: injuredUntil };
    } else {
      const units = loadUnits(out);
      out = withUnits(
        out,
        units.map((u) => (u.id === leadCommanderId ? { ...u, injuredUntil } : u)),
      );
    }
  }
  await tx.missionUser.update({ where: { userId: ownerId }, data: { data: out } });
  return { injuredUntil };
}

