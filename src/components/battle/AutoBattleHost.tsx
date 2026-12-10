"use client";

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { milestone } from "@/lib/first-play";
import { createPortal } from "react-dom";

import {
  COMMANDER_KIND_LABEL,
  OUTLAW_TIER_LABEL,
  OUTLAW_TIER_STARS,
  outlawTierForId,
} from "@/lib/battle";
import type { CommandersResponse } from "@/lib/battle";
import {
  ATTACK_RANGE_M,
  OUTLAW_AUTO_ADVICE,
  OUTLAW_AUTO_LEVEL,
  counterBonusOf,
  outlawFormation,
  unitStats,
  type AutoFormation,
  type AutoUnitKind,
} from "@/lib/auto-battle";

import type { TroopCounts } from "@/lib/city";
import { estimateWinRate } from "@/lib/auto-battle-estimate";

import { startFieldBattle } from "@/components/battle/auto-battle-api";
import { lordImage, type LordId } from "@/lib/lord-roster";
import { PixelArt, commanderArtKey } from "@/components/battle/PixelArt";
import type { BattleTargetRequest, OutlawBattleRequest } from "@/components/battle/BattleHost";

/** 성 공성 요청 (성 패널에서 진입). */
export interface CastleBattleTarget {
  type: "castle";
  castleKey: string;
  name: string;
}

export type AutoBattleTarget = BattleTargetRequest | CastleBattleTarget;
export interface CastleBattleRequest {
  target: CastleBattleTarget;
  nonce: number;
}

/** 성이 멀 때: 선두 지휘관이 성으로 행군하고, 도착하면 이 편성으로 공성을 시작한다. */
export interface SiegeMarchRequest {
  castleKey: string;
  name: string;
  slots: Array<string | null>;
  /** 행군할 선두 지휘관 ("lord" 또는 부대 id) */
  leadId: string;
  nonce: number;
}

interface AutoBattleHostProps {
  lordId: LordId;
  enabled: boolean;
  outlawRequest: OutlawBattleRequest | null;
  onOutlawRequestDone: () => void;
  castleRequest: CastleBattleRequest | null;
  onCastleRequestDone: () => void;
  onSiegeMarch?: (req: SiegeMarchRequest) => void;
}

interface PickerOption {
  troops?: TroopCounts;
  id: string;
  bonusHp: number;
  bonusAtk: number;
  troopCount: number;
  name: string;
  detail: string;
  kind: AutoUnitKind;
  level: number;
  available: boolean;
  injuredUntil: number | null;
  reason: string | null;
}

const KIND_OF: Record<string, AutoUnitKind> = {
  lord: "lord",
  infantry: "infantry",
  archer: "archer",
  cavalry: "cavalry",
  mage: "mage",
};

function formatRemain(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  return `부상 ${min}분 남음`;
}

async function loadOptions(): Promise<PickerOption[]> {
  const res = await fetch("/api/battle/commanders", { credentials: "include", cache: "no-store" });
  const body: unknown = await res.json();
  if (!res.ok || typeof body !== "object" || body === null || (body as { ok?: unknown }).ok !== true) {
    throw new Error("commanders_failed");
  }
  const payload = body as CommandersResponse;
  const skew = Date.now() - payload.serverNow;
  return payload.commanders.map((c) => ({
    id: c.id,
    bonusHp: c.bonusHp ?? 0,
    bonusAtk: c.bonusAtk ?? 0,
    troops: c.troops,
    troopCount: c.troopCount ?? 0,
    name: c.id === "lord" ? `영주 ${c.name}` : c.name,
    detail: `${COMMANDER_KIND_LABEL[c.kind]} · Lv.${c.level}`,
    kind: KIND_OF[c.kind] ?? "infantry",
    level: c.level,
    available: c.available,
    injuredUntil: c.injuredUntil === null ? null : c.injuredUntil + skew,
    reason: c.id === "lord" && c.troopCount === 0 ? "배치 병력 없음" : c.state === "field" ? null : "출전 불가",
  }));
}

interface PickerProps {
  lordId: LordId;
  target: AutoBattleTarget;
  /** 선두로 세울 지휘관 (가능할 때만) */
  leadId?: string;
  firstSortie?: boolean;
  onCancel: () => void;
  onSiegeMarch?: (req: SiegeMarchRequest) => void;
}

const SLOT_LABEL = ["전위 1", "전위 2", "전위 3", "후위 1", "후위 2"];
const RANGED: ReadonlySet<AutoUnitKind> = new Set<AutoUnitKind>(["archer", "mage"]);
const KIND_SHORT: Record<AutoUnitKind, string> = {
  lord: "영주",
  infantry: "보병",
  archer: "궁병",
  cavalry: "기병",
  mage: "공성병",
};
/** 모의전 횟수 (예상 승률) */
const SIM_RUNS = 120;

/** 이 병종이 우위인 상대 / 열세인 상대 수 */
function matchup(kind: AutoUnitKind, enemies: AutoUnitKind[]): { good: number; bad: number } {
  let good = 0;
  let bad = 0;
  for (const e of enemies) {
    if (counterBonusOf(kind, e)) good++;
    if (counterBonusOf(e, kind)) bad++;
  }
  return { good, bad };
}

/** 추천 배치: 선두(전위 1)는 그대로 두고, 근접은 전위·원거리는 후위로, 레벨 높은 순. */
function recommendSlots(current: Array<string | null>, avail: PickerOption[]): Array<string | null> {
  const leadId = current.find((id) => id !== null) ?? avail[0]?.id ?? null;
  const others = avail.filter((o) => o.id !== leadId).sort((a, b) => b.level - a.level);
  const melee = others.filter((o) => !RANGED.has(o.kind));
  const ranged = others.filter((o) => RANGED.has(o.kind));
  const next: Array<string | null> = [leadId, null, null, null, null];
  const front = [1, 2];
  const back = [3, 4];
  for (const idx of back) {
    const o = ranged.shift();
    if (o) next[idx] = o.id;
  }
  for (const idx of front) {
    const o = melee.shift() ?? ranged.shift();
    if (o) next[idx] = o.id;
  }
  for (const idx of back) {
    if (next[idx] === null) {
      const o = melee.shift();
      if (o) next[idx] = o.id;
    }
  }
  return next;
}

/** 편성 선택: 전위3+후위2 배치(누르면 선택·교체), 상성 미리보기, 스킬 종류·시점. */
function FormationPicker({ lordId, target, leadId, firstSortie, onCancel, onSiegeMarch }: PickerProps) {
  const wildId = target.type === "outlaw" ? target.wildId : 0;
  const isOutlaw = target.type === "outlaw";
  const [options, setOptions] = useState<PickerOption[] | null>(null);
  const [slots, setSlots] = useState<Array<string | null>>([null, null, null, null, null]);
  const [selected, setSelected] = useState<number | null>(null);
  const requestId = useRef("");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const baseTier = outlawTierForId(wildId);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let alive = true;
    void loadOptions()
      .then(async (list) => {
        if (!alive) return;
        setOptions(list);
        const avail = list.filter((o) => o.available && (o.injuredUntil === null || o.injuredUntil <= Date.now()) && o.reason === null);
        const preferred = leadId && avail.some((o) => o.id === leadId) ? leadId : (avail[0]?.id ?? null);
        const formation = recommendSlots([preferred], avail);
        setSlots(formation);
        if (firstSortie && preferred === "lord" && target.type === "outlaw") {
          setStarting(true);
          requestId.current ||= crypto.randomUUID();
          const result = await startFieldBattle({ target, slots: formation, requestId: requestId.current });
          if (!alive) return;
          if (result.ok && result.battleId) {
            window.location.assign(`/battle/${encodeURIComponent(result.battleId)}`);
          } else {
            setStarting(false);
            setError(result.message);
          }
        }
      })
      .catch(() => {
        if (alive) {
          setOptions([]);
          setStarting(false);
          setError("출전 지휘관을 불러오지 못했습니다. 지도로 돌아가 다시 시도해 주세요.");
        }
      });
    return () => {
      alive = false;
    };
  }, [leadId, firstSortie, target]);

  const byId = new Map((options ?? []).map((o) => [o.id, o]));
  const usable = (o: PickerOption): boolean =>
    o.available && !(o.injuredUntil !== null && o.injuredUntil > now) && o.reason === null;
  const filled = slots.filter(Boolean).length;
  const leadSlot = slots.findIndex((id) => id !== null);
  // 상대 편성: 무법자는 서버와 같은 함수로 미리 본다.
  const tier = isOutlaw ? baseTier : null;
  const enemy: AutoFormation | null = tier !== null ? outlawFormation(tier, OUTLAW_TIER_LABEL[tier]) : null;
  const enemyKinds = enemy ? enemy.filter((s): s is NonNullable<typeof s> => s !== null).map((s) => s.kind) : [];

  const formation: AutoFormation = slots.map((id) => {
    const o = id ? byId.get(id) : undefined;
    return o ? { troops: o.troops, kind: o.kind, name: o.name, level: o.level, bonusHp: o.bonusHp, bonusAtk: o.bonusAtk } : null;
  });
  const formationKey = formation.map((f) => (f ? `${f.kind}${f.level}+${f.bonusHp ?? 0}/${f.bonusAtk ?? 0}` : "-")).join(",");
  const winRate = useMemo(() => {
    if (!enemy || filled === 0) return null;
    return estimateWinRate(formation, enemy, { runs: SIM_RUNS });
    // formationKey가 편성 내용을 대신한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formationKey, tier, filled]);

  /** 칸 누르기: 선택 → 다른 칸 누르면 자리 바꿈 */
  const tapSlot = (idx: number): void => {
    if (starting) return;
    if (selected === null) {
      setSelected(idx);
      return;
    }
    if (selected !== idx) {
      setSlots((prev) => {
        const next = [...prev];
        const a = next[selected] ?? null;
        next[selected] = next[idx] ?? null;
        next[idx] = a;
        return next;
      });
    }
    setSelected(null);
  };

  const clearSlot = (idx: number): void => {
    setSlots((prev) => prev.map((s, i) => (i === idx ? null : s)));
    setSelected(null);
  };

  /** 목록에서 누르기: 선택한 칸이 있으면 그 칸에, 없으면 병종에 맞는 빈 칸에. 이미 있으면 뺀다. */
  const tapOption = (o: PickerOption): void => {
    if (starting) return;
    const at = slots.indexOf(o.id);
    if (selected !== null) {
      setSlots((prev) => {
        const next = [...prev];
        const from = next.indexOf(o.id);
        if (from >= 0) next[from] = next[selected] ?? null;
        next[selected] = o.id;
        return next;
      });
      setSelected(null);
      return;
    }
    if (at >= 0) {
      clearSlot(at);
      return;
    }
    setSlots((prev) => {
      const order = RANGED.has(o.kind) ? [3, 4, 0, 1, 2] : [0, 1, 2, 3, 4];
      const idx = order.find((i) => prev[i] === null);
      if (idx === undefined) return prev;
      const next = [...prev];
      next[idx] = o.id;
      return next;
    });
  };

  const start = async (): Promise<void> => {
    if (starting || filled === 0) return;
    milestone("sortie");
    setStarting(true);
    setError(null);
    const tgt =
      target.type === "outlaw"
        ? { type: "outlaw" as const, wildId: target.wildId }
        : target.type === "castle"
          ? { type: "castle" as const, castleKey: target.castleKey }
          : target.type === "lord"
            ? { type: "lord" as const, targetId: "lord", targetOwnerId: target.ownerId }
            : { type: "unit" as const, targetId: target.targetId, targetOwnerId: target.ownerId };
    requestId.current ||= Array.from(crypto.getRandomValues(new Uint32Array(4)), (word) => word.toString(16).padStart(8, "0")).join("");
    const res = await startFieldBattle({
      slots,
      target: tgt,
      requestId: requestId.current,
    });
    if (res.ok && res.battleId) {
      window.location.assign(`/battle/${encodeURIComponent(res.battleId)}`);
      return;
    }
    // 성이 멀면 거절하지 않고 선두 지휘관을 성으로 보낸다. 도착하면 이 편성으로 공성을 시작한다.
    const lead = slots.find((id): id is string => id !== null);
    if (target.type === "castle" && res.code === "too_far" && lead && onSiegeMarch) {
      onSiegeMarch({ castleKey: target.castleKey, name: target.name, slots: [...slots], leadId: lead, nonce: Date.now() });
      onCancel();
      return;
    }
    setStarting(false);
    setError(res.message);
  };

  const renderSlot = (idx: number): ReactElement => {
    const id = slots[idx];
    const o = id ? byId.get(id) : undefined;
    const isSel = selected === idx;
    const stats = o ? unitStats({ troops: o.troops, kind: o.kind, name: o.name, level: o.level, bonusHp: o.bonusHp, bonusAtk: o.bonusAtk }) : null;
    const mu = o && enemy ? matchup(o.kind, enemyKinds) : null;
    return (
      <button
        key={idx}
        type="button"
        disabled={starting}
        onClick={() => tapSlot(idx)}
        className={`relative flex w-[31%] max-w-[104px] flex-col items-center rounded-lg border-2 px-1 pb-1 pt-1.5 text-center transition ${
          isSel
            ? "border-amber-300 bg-amber-300/25 shadow-[0_0_12px_rgba(252,211,77,0.6)]"
            : o
              ? idx < 3
                ? "border-sky-300/40 bg-sky-400/10"
                : "border-emerald-300/40 bg-emerald-400/10"
              : "border-dashed border-white/20 bg-black/20"
        }`}
      >
        <span className="text-[9px] font-bold text-amber-100/60">{SLOT_LABEL[idx]}</span>
        {o ? (
          <>
            {idx === leadSlot ? (
              <span className="absolute -right-1 -top-2 rounded bg-amber-300 px-1 text-[9px] font-black text-black">선두</span>
            ) : null}
            {o.kind === "lord" ? <img src={lordImage(lordId)} width={32} height={32} alt="" /> : <PixelArt name={commanderArtKey(o.kind)} scale={1} className="my-0.5" />}
            <span className="w-full truncate text-[11px] font-bold leading-tight">{o.name}</span>
            <span className="text-[9px] leading-tight text-amber-100/70">
              {KIND_SHORT[o.kind]} Lv.{o.level}
            </span>
            {stats ? (
              <span className="text-[9px] tabular-nums leading-tight text-amber-100/60">
                체 {stats.maxHp} · 공 {stats.atk}
              </span>
            ) : null}
            {mu ? (
              <span className="mt-0.5 flex gap-0.5 text-[9px] font-black leading-tight">
                {mu.good > 0 ? <span className="rounded bg-emerald-500/30 px-1 text-emerald-200">유리 {mu.good}</span> : null}
                {mu.bad > 0 ? <span className="rounded bg-red-500/30 px-1 text-red-200">불리 {mu.bad}</span> : null}
                {mu.good === 0 && mu.bad === 0 ? <span className="rounded bg-white/10 px-1 text-amber-100/60">보통</span> : null}
              </span>
            ) : null}
          </>
        ) : (
          <span className="flex h-[58px] items-center text-xs text-white/35">{isSel ? "여기에 배치" : "빈 칸"}</span>
        )}
      </button>
    );
  };

  const selectedHasUnit = selected !== null && slots[selected] !== null;
  if (firstSortie && !error && (!options || starting)) {
    return <div role="status" className="fixed inset-0 z-[3900] grid place-items-center bg-black/55">
      <p className="joseon-sheet p-4 font-bold">영주가 아기 멧돼지 토벌에 나섭니다…</p>
    </div>;
  }

  return (
    <div
      className="fixed inset-0 z-[3900] flex items-end justify-center bg-black/55 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:items-center"
      onClick={() => !starting && onCancel()}
    >
      <div
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border-2 border-amber-200/40 bg-[linear-gradient(135deg,#2a2016_0%,#120c08_100%)] text-amber-50 shadow-[0_20px_50px_rgba(0,0,0,0.6)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-amber-200/25 bg-amber-300/10 px-4 py-2.5">
          {target.type === "castle" ? (
            <>
              <p className="text-lg font-bold">
                <span className="text-red-300">{target.name}</span> 공성 — 편성
              </p>
              <p className="mt-0.5 text-sm text-amber-100/70">
                이기면 공성 게이지가 오르고 100%가 되면 점령합니다. 져도 게이지는 조금 오릅니다.
              </p>
            </>
          ) : target.type === "outlaw" ? (
            <>
              <p className="text-lg font-bold">
                {OUTLAW_TIER_LABEL[baseTier]} <span className="text-amber-300">{OUTLAW_TIER_STARS[baseTier]}</span> 토벌 — 편성
              </p>
              <p className="mt-0.5 text-sm text-amber-100/70">
                Lv.{OUTLAW_AUTO_LEVEL[baseTier]} · 권장 {OUTLAW_AUTO_ADVICE[baseTier]}. 패배해도 보상이 일부 남고 선두만 30분 부상.
              </p>
            </>
          ) : (
            <>
              <p className="text-lg font-bold">
                <span className="text-red-300">{target.name}</span> 공격 — 편성
              </p>
              <p className="mt-0.5 text-sm text-amber-100/70">
                상대는 자기 지휘관들로 맞서며, 서버가 대신 싸웁니다. 선두가 {ATTACK_RANGE_M}m 안에 있어야 합니다.
              </p>
            </>
          )}
        </div>
        <div className="p-3">
          {/* 상대 편성 미리보기 */}
          <div className="mb-2 rounded-lg border border-red-300/25 bg-red-950/30 p-2">
            <p className="mb-1 flex items-center justify-between text-xs font-bold text-red-200">
              <span>상대 편성{tier !== null ? ` — ${OUTLAW_TIER_LABEL[tier]} Lv.${OUTLAW_AUTO_LEVEL[tier]}` : ""}</span>
              {winRate !== null ? (
                <span className={winRate >= 70 ? "text-emerald-300" : winRate >= 40 ? "text-amber-300" : "text-red-300"}>
                  기술 사용 시 예상 승률 {winRate}%
                </span>
              ) : null}
            </p>
            {tier === 2 && <p className="mb-2 text-xs text-amber-100">아기곰은 기술 사용을 권장합니다. 시작 병력으로 기본 공격만 하면 어렵습니다.</p>}
            {enemy ? (
              <div className="flex flex-wrap justify-center gap-1">
                {enemy.map((e, i) =>
                  e ? (
                    <div key={i} className="flex w-[18%] min-w-[56px] flex-col items-center rounded bg-black/30 px-0.5 py-0.5">
                      <span aria-hidden="true" className="outlaw-animal-sprite inline-block size-8" data-outlaw-tier={tier} />
                      <span className="text-[9px] font-bold leading-tight">
                        {KIND_SHORT[e.kind]} Lv.{e.level}
                      </span>
                      <span className="text-[8px] leading-tight text-amber-100/50">{i < 3 ? "전위" : "후위"}</span>
                    </div>
                  ) : null,
                )}
              </div>
            ) : (
              <p className="py-1 text-center text-xs text-amber-100/60">상대 편성은 전투가 시작되면 공개됩니다.</p>
            )}
            {winRate !== null ? <p className="mt-1 text-center text-[10px] text-amber-100/45">모의전 {SIM_RUNS}회 기준 · 명령과 대상에 따라 달라집니다</p> : null}
          </div>

          {/* 상성 안내 */}
          <p className="mb-2 rounded-md bg-black/30 px-2 py-1 text-center text-[11px] text-amber-100/80">
            상성 <b className="text-sky-200">보병</b> ▶ <b className="text-emerald-200">궁병</b> ▶ <b className="text-orange-200">기병</b> ▶{" "}
            <b className="text-amber-200">공성병</b> ▶ <b className="text-sky-200">보병</b> · 우위면 피해 +30% · 영주는 중립
          </p>

          {/* 배치판 */}
          <div className="mb-1 rounded-xl border border-amber-200/20 bg-[linear-gradient(180deg,#55663a_0%,#3d4a2c_100%)] p-2">
            <p className="mb-1 text-center text-[10px] font-bold text-sky-100/80">▲ 적 방향 · 전위 — 적이 먼저 노립니다</p>
            <div className="flex justify-center gap-1.5">{[0, 1, 2].map(renderSlot)}</div>
            <p className="mb-1 mt-2 text-center text-[10px] font-bold text-emerald-100/80">후위 — 전위가 모두 쓰러져야 공격받습니다</p>
            <div className="flex justify-center gap-1.5">{[3, 4].map(renderSlot)}</div>
          </div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-[11px] text-amber-100/60">
              {selected === null ? "칸을 누르고 다른 칸을 누르면 자리를 바꿉니다." : "바꿀 칸이나 아래 지휘관을 누르세요."}
            </p>
            <span className="flex shrink-0 gap-1">
              {selectedHasUnit && selected !== null ? (
                <button
                  type="button"
                  onClick={() => clearSlot(selected)}
                  className="rounded bg-red-500/25 px-2 py-0.5 text-xs font-bold text-red-100"
                >
                  빼기
                </button>
              ) : null}
              <button
                type="button"
                disabled={starting || !options}
                onClick={() => {
                  setSelected(null);
                  setSlots((prev) => recommendSlots(prev, (options ?? []).filter(usable)));
                }}
                className="rounded bg-amber-300/20 px-2 py-0.5 text-xs font-bold text-amber-100"
              >
                추천 배치
              </button>
            </span>
          </div>

          <p className="mb-1 text-sm font-bold text-amber-200">출전 지휘관 ({filled}/5)</p>
          {options === null ? (
            <p className="py-3 text-center text-sm text-amber-100/70">불러오는 중…</p>
          ) : options.length === 0 ? (
            <p className="py-3 text-center text-sm text-red-300">지휘관 목록을 불러오지 못했습니다.</p>
          ) : (
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {options.map((o) => {
                const injured = o.injuredUntil !== null && o.injuredUntil > now;
                const at = slots.indexOf(o.id);
                const picked = at >= 0;
                const enabled = usable(o) && !starting;
                const mu = enemy ? matchup(o.kind, enemyKinds) : null;
                return (
                  <button
                    key={o.id}
                    type="button"
                    disabled={!enabled && !picked}
                    onClick={() => tapOption(o)}
                    className={`flex w-full items-center gap-2 rounded-lg border px-2 py-1 text-left text-sm ${picked ? "border-amber-300 bg-amber-300/15" : "border-amber-200/25 bg-black/30"} enabled:hover:border-amber-200/60 disabled:opacity-45`}
                  >
                    {o.kind === "lord" ? <img src={lordImage(lordId)} width={32} height={32} alt="" /> : <PixelArt name={commanderArtKey(o.kind)} scale={1} />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-bold">{o.name}</span>
                      <span className="block text-xs text-amber-100/70">
                        {o.detail}
                        {o.troopCount > 0 ? <span className="ml-1 text-sky-200">병력 {o.troopCount}</span> : null}
                        {mu && mu.good > 0 ? <span className="ml-1 text-emerald-300">유리 {mu.good}</span> : null}
                        {mu && mu.bad > 0 ? <span className="ml-1 text-red-300">불리 {mu.bad}</span> : null}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-amber-100/80">
                      {picked
                        ? SLOT_LABEL[at]
                        : injured && o.injuredUntil
                          ? formatRemain(o.injuredUntil - now)
                          : (o.reason ?? "대기")}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {error && <p role="alert" className="text-sm text-red-200">{error}</p>}
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              disabled={starting}
              onClick={onCancel}
              className="rounded-lg border border-slate-600/60 bg-slate-800/80 px-5 py-2 text-base font-semibold text-slate-200"
            >
              취소
            </button>
            <button
              type="button"
              disabled={starting || filled === 0}
              onClick={() => void start()}
              className="rounded-lg bg-amber-300 px-5 py-2 text-base font-bold text-black disabled:opacity-45"
            >
              {starting ? "출전 중…" : `전투 시작 (${filled}기)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AutoBattleHost({ lordId, enabled, outlawRequest, onOutlawRequestDone, castleRequest, onCastleRequestDone, onSiegeMarch }: AutoBattleHostProps) {
  const request = outlawRequest ?? castleRequest;
  if (!enabled || !request || typeof document === "undefined") return null;
  return createPortal(
    <FormationPicker lordId={lordId} key={request.nonce} target={request.target} firstSortie={outlawRequest?.firstSortie} leadId={outlawRequest?.leadId}
      onCancel={outlawRequest ? onOutlawRequestDone : onCastleRequestDone} onSiegeMarch={outlawRequest ? undefined : onSiegeMarch} />,
    document.body,
  );
}
