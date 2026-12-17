"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { milestone } from "@/lib/first-play";
import { createPortal } from "react-dom";

import {
  COMMANDER_KIND_LABEL,
  OUTLAW_TIER_LABEL,
  OUTLAW_TIER_STARS,
  outlawTierForId,
} from "@/lib/battle";
import type { CommandersResponse } from "@/lib/battle";
import { ATTACK_RANGE_M, OUTLAW_AUTO_ADVICE, OUTLAW_AUTO_LEVEL, type AutoUnitKind } from "@/lib/auto-battle";

import type { TroopCounts } from "@/lib/city";
import { estimateWinRate } from "@/lib/auto-battle-estimate";
import { FORMATION_KEYS, FORMATIONS } from "@/lib/mass-battle/sim";

import { startFieldBattle } from "@/components/battle/auto-battle-api";
import type { LordId } from "@/lib/lord-roster";
import { CommanderPortrait } from "@/components/territory/commander-portrait";
import type { BattleTargetRequest, OutlawBattleRequest } from "@/components/territory/map-dialog";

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
  /** 출전하려고 방금 주둔을 푼 지휘관 (지도 상태가 아직 주둔으로 남아 있을 수 있다) */
  released?: string[];
  /** 영주가 주둔을 풀었으면 성 앞 위치 */
  lordBase?: { lat: number; lon: number };
}

interface AutoBattleHostProps {
  lordId: LordId;
  enabled: boolean;
  outlawRequest: OutlawBattleRequest | null;
  onOutlawRequestDone: () => void;
  castleRequest: CastleBattleRequest | null;
  onCastleRequestDone: () => void;
  onSiegeMarch?: (req: SiegeMarchRequest) => void;
  /** 출전하려고 주둔을 푼 지휘관 (지도 상태 갱신용) */
  onReleased?: (ids: string[], lordBase?: { lat: number; lon: number }) => void;
}

interface PickerOption {
  troops?: TroopCounts;
  id: string;
  troopCount: number;
  name: string;
  detail: string;
  kind: AutoUnitKind;
  level: number;
  available: boolean;
  injuredUntil: number | null;
  reason: string | null;
  /** 주둔 중인 성 (출전하면 주둔을 풀고 나간다) */
  garrisonCastle: string | null;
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
    troops: c.troops,
    troopCount: c.troopCount ?? 0,
    name: c.id === "lord" ? `영주 ${c.name}` : c.name,
    detail: `${COMMANDER_KIND_LABEL[c.kind]} · Lv.${c.level}`,
    kind: KIND_OF[c.kind] ?? "infantry",
    level: c.level,
    available: c.available,
    injuredUntil: c.injuredUntil === null ? null : c.injuredUntil + skew,
    garrisonCastle: c.garrisonCastle ?? null,
    reason:
      c.id === "lord" && c.troopCount === 0
        ? "배치 병력 없음"
        : c.state === "field" || (c.state === "garrisoned" && c.garrisonCastle)
          ? null
          : "출전 불가",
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
  /** 출전하려고 주둔을 푼 지휘관 (지도 상태 갱신용) */
  onReleased?: (ids: string[], lordBase?: { lat: number; lon: number }) => void;
}

/** 주둔 해제 (출성). 영주는 성 앞 위치를 돌려받는다. */
async function releaseGarrison(id: string, castleKey: string): Promise<{ ok: boolean; message: string; pos?: { lat: number; lon: number } }> {
  try {
    const res = await fetch("/api/units/garrison", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unitId: id, castleKey, mode: "out" }),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; code?: string; lat?: number; lon?: number } | null;
    // 이미 주둔이 풀려 있으면 그대로 출전한다
    if (body?.ok || body?.code === "not_garrisoned") {
      return { ok: true, message: "", pos: typeof body.lat === "number" && typeof body.lon === "number" ? { lat: body.lat, lon: body.lon } : undefined };
    }
    return { ok: false, message: body?.code === "still_moving" ? "이동이 끝난 뒤 다시 시도하세요." : "잠시 뒤 다시 시도하세요." };
  } catch {
    return { ok: false, message: "연결을 확인해 주세요." };
  }
}

const MAX_COMMANDERS = 5;
const KIND_SHORT: Record<AutoUnitKind, string> = {
  lord: "영주",
  infantry: "보병",
  archer: "궁병",
  cavalry: "기병",
  mage: "공성병",
};

/** 추천 출전: 선두는 그대로 두고, 나머지는 레벨 높은 순 */
function recommendList(lead: string | null, avail: PickerOption[]): string[] {
  const first = lead ?? avail[0]?.id ?? null;
  const rest = avail.filter((o) => o.id !== first).sort((a, b) => b.level - a.level || b.troopCount - a.troopCount);
  return [first, ...rest.map((o) => o.id)].filter((id): id is string => id !== null).slice(0, MAX_COMMANDERS);
}

/** 출전 편성: 지휘관을 고른 순서대로 부대가 서고, 첫 번째가 선두. 진형은 전장에서 고른다. */
function FormationPicker({ lordId, target, leadId, firstSortie, onCancel, onSiegeMarch, onReleased }: PickerProps) {
  const wildId = target.type === "outlaw" ? target.wildId : 0;
  const isOutlaw = target.type === "outlaw";
  const [options, setOptions] = useState<PickerOption[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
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
        const order = recommendList(preferred, avail);
        setPicked(order);
        if (firstSortie && preferred === "lord" && target.type === "outlaw") {
          setStarting(true);
          requestId.current ||= crypto.randomUUID();
          const result = await startFieldBattle({ target, slots: order, requestId: requestId.current });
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
  // 주둔 중인 지휘관도 고를 수 있다 (전장으로 누를 때 주둔을 푼다)
  const usable = (o: PickerOption): boolean =>
    (o.available || !!o.garrisonCastle) && !(o.injuredUntil !== null && o.injuredUntil > now) && o.reason === null;
  // 공성이 아니면 선두가 이미 상대 곁에 와 있어야 해서, 주둔 중인 지휘관은 선두로 세우지 않는다
  const canLead = (o: PickerOption | undefined): boolean => !!o && (target.type === "castle" || !o.garrisonCastle);
  const tier = isOutlaw ? baseTier : null;
  const chosen = picked.map((id) => byId.get(id)).filter((o): o is PickerOption => !!o);
  const key = chosen.map((o) => `${o.id}:${o.level}:${o.troopCount}`).join(",");
  const winRate = useMemo(() => {
    if (tier === null || chosen.length === 0) return null;
    return estimateWinRate(chosen.map((o) => ({ kind: o.kind, name: o.name, level: o.level, troops: o.troops })), tier);
    // key가 출전 내용을 대신한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tier]);
  const troopSum = chosen.reduce((s, o) => s + o.troopCount, 0);

  const toggle = (o: PickerOption): void => {
    if (starting) return;
    setPicked((prev) => (prev.includes(o.id) ? prev.filter((id) => id !== o.id) : prev.length >= MAX_COMMANDERS ? prev : [...prev, o.id]));
  };
  const makeLead = (id: string): void => {
    if (starting) return;
    setPicked((prev) => [id, ...prev.filter((x) => x !== id)]);
  };

  const start = async (): Promise<void> => {
    if (starting || picked.length === 0) return;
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
    // 공성이 아니면 주둔 중이 아닌 지휘관을 선두로 (선두만 상대 곁에 있으면 된다)
    let order = picked;
    if (!canLead(byId.get(order[0] ?? ""))) {
      const lead = order.find((id) => canLead(byId.get(id)));
      if (!lead) {
        setStarting(false);
        setError("주둔 중인 지휘관만으로는 출전할 수 없습니다. 상대 곁에 있는 지휘관을 함께 고르세요.");
        return;
      }
      order = [lead, ...order.filter((id) => id !== lead)];
      setPicked(order);
    }
    // 주둔 중인 지휘관은 먼저 성에서 나온다 (출성)
    const released: string[] = [];
    let lordBase: { lat: number; lon: number } | undefined;
    for (const id of order) {
      const o = byId.get(id);
      if (!o?.garrisonCastle) continue;
      const out = await releaseGarrison(id, o.garrisonCastle);
      if (!out.ok) {
        setStarting(false);
        setError(`${o.name}의 주둔을 풀지 못했습니다. ${out.message}`);
        return;
      }
      released.push(id);
      if (id === "lord" && out.pos) lordBase = out.pos;
      // 다시 눌러도 같은 지휘관을 또 출성시키지 않게 목록 상태를 바꾼다
      setOptions((prev) => prev?.map((p) => (p.id === id ? { ...p, garrisonCastle: null, available: true } : p)) ?? prev);
    }
    if (released.length) onReleased?.(released, lordBase);
    requestId.current ||= Array.from(crypto.getRandomValues(new Uint32Array(4)), (word) => word.toString(16).padStart(8, "0")).join("");
    const res = await startFieldBattle({ slots: order, target: tgt, requestId: requestId.current });
    if (res.ok && res.battleId) {
      window.location.assign(`/battle/${encodeURIComponent(res.battleId)}`);
      return;
    }
    // 성이 멀면 거절하지 않고 선두 지휘관을 성으로 보낸다. 도착하면 이 편성으로 공성을 시작한다.
    const lead = order[0];
    if (target.type === "castle" && res.code === "too_far" && lead && onSiegeMarch) {
      onSiegeMarch({ castleKey: target.castleKey, name: target.name, slots: [...order], leadId: lead, nonce: Date.now(), released, lordBase });
      onCancel();
      return;
    }
    setStarting(false);
    setError(res.message);
  };

  if (firstSortie && !error && (!options || starting)) {
    return <div role="status" className="fixed inset-0 z-[3900] grid place-items-center bg-black/55">
      <p className="joseon-sheet p-4 font-bold">영주가 멧돼지 무리 토벌에 나섭니다…</p>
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
                <span className="text-red-300">{target.name}</span> 공성 — 출전
              </p>
              <p className="mt-0.5 text-sm text-amber-100/70">
                성벽과 성문을 부수고 수비군을 물리치면 공성 게이지가 오르고, 100%가 되면 점령합니다. 투석기(공성병)가 성벽을 부숩니다.
              </p>
            </>
          ) : target.type === "outlaw" ? (
            <>
              <p className="text-lg font-bold">
                {OUTLAW_TIER_LABEL[baseTier]} <span className="text-amber-300">{OUTLAW_TIER_STARS[baseTier]}</span> 토벌 — 출전
              </p>
              <p className="mt-0.5 text-sm text-amber-100/70">
                Lv.{OUTLAW_AUTO_LEVEL[baseTier]} · 권장 {OUTLAW_AUTO_ADVICE[baseTier]}. 패배해도 보상이 일부 남고 선두만 30분 부상.
              </p>
            </>
          ) : (
            <>
              <p className="text-lg font-bold">
                <span className="text-red-300">{target.name}</span> 공격 — 출전
              </p>
              <p className="mt-0.5 text-sm text-amber-100/70">
                상대는 자기 지휘관과 병력으로 맞섭니다. 선두가 {ATTACK_RANGE_M}m 안에 있어야 합니다.
              </p>
            </>
          )}
        </div>
        <div className="p-3">
          {tier !== null ? (
            <div className="mb-2 flex items-center gap-2 rounded-lg border border-red-300/25 bg-red-950/30 p-2">
              <span aria-hidden="true" className="outlaw-animal-sprite inline-block size-9 shrink-0" data-outlaw-tier={tier} />
              <p className="min-w-0 flex-1 text-xs text-red-100">
                {OUTLAW_TIER_LABEL[tier]} 무리 — 짐승들이 한꺼번에 덤빕니다.
              </p>
              {winRate !== null ? (
                <span className={`shrink-0 text-sm font-bold ${winRate >= 70 ? "text-emerald-300" : winRate >= 40 ? "text-amber-300" : "text-red-300"}`}>
                  예상 승률 {winRate}%
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="mb-2 rounded-lg bg-black/30 px-2 py-1.5 text-[11px] leading-snug text-amber-100/80">
            고른 순서대로 부대가 서고, <b className="text-amber-200">첫 번째가 선두</b>입니다. 진형은 전장에서 고릅니다:{" "}
            {FORMATION_KEYS.map((k) => FORMATIONS[k].name).join(" · ")}.
            <span className="block text-amber-100/60">상성 보병 ▶ 궁병 ▶ 기병 ▶ 공성병 ▶ 보병</span>
          </div>

          <p className="mb-1 flex items-center justify-between text-sm font-bold text-amber-200">
            <span>출전 지휘관 ({picked.length}/{MAX_COMMANDERS})</span>
            <span className="text-xs font-normal text-sky-200">병력 {troopSum}</span>
          </p>
          {options === null ? (
            <p className="py-3 text-center text-sm text-amber-100/70">불러오는 중…</p>
          ) : options.length === 0 ? (
            <p className="py-3 text-center text-sm text-red-300">지휘관 목록을 불러오지 못했습니다.</p>
          ) : (
            <div className="max-h-[46vh] space-y-1 overflow-y-auto">
              {options.map((o) => {
                const injured = o.injuredUntil !== null && o.injuredUntil > now;
                const order = picked.indexOf(o.id);
                const on = order >= 0;
                const enabled = (usable(o) && !starting && (on || picked.length < MAX_COMMANDERS)) || on;
                return (
                  <div
                    key={o.id}
                    className={`flex items-center gap-2 rounded-lg border px-2 py-1 text-sm ${on ? "border-amber-300 bg-amber-300/15" : "border-amber-200/25 bg-black/30"} ${enabled ? "" : "opacity-45"}`}
                  >
                    <button type="button" disabled={!enabled} onClick={() => toggle(o)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                      <span className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-black ${on ? "bg-amber-300 text-black" : "border border-amber-200/40 text-amber-100/50"}`}>
                        {on ? order + 1 : ""}
                      </span>
                      <CommanderPortrait name={o.name} seed={o.id} lordCharacter={o.id === "lord" ? lordId : undefined} className="size-9 sm:size-9" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-bold">{o.name}</span>
                        <span className="block text-xs text-amber-100/70">
                          {KIND_SHORT[o.kind]} · Lv.{o.level}
                          {o.troopCount > 0 ? <span className="ml-1 text-sky-200">병력 {o.troopCount}</span> : null}
                          {o.garrisonCastle ? <span className="ml-1 text-amber-300">{on ? "주둔 중 · 출전하면 출성" : "주둔 중"}</span> : null}
                        </span>
                      </span>
                    </button>
                    {on && order === 0 ? (
                      <span className="shrink-0 rounded bg-amber-300 px-1.5 py-0.5 text-[10px] font-black text-black">선두</span>
                    ) : on && canLead(o) ? (
                      <button type="button" disabled={starting} onClick={() => makeLead(o.id)} className="shrink-0 rounded bg-amber-300/20 px-1.5 py-0.5 text-[10px] font-bold">
                        선두로
                      </button>
                    ) : on ? null : (
                      <span className="shrink-0 text-xs text-amber-100/70">
                        {injured && o.injuredUntil ? formatRemain(o.injuredUntil - now) : (o.reason ?? "대기")}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="mt-1 flex justify-end">
            <button
              type="button"
              disabled={starting || !options}
              onClick={() => setPicked((prev) => recommendList(prev[0] ?? null, (options ?? []).filter((o) => usable(o) && !o.garrisonCastle)))}
              className="rounded bg-amber-300/20 px-2 py-0.5 text-xs font-bold text-amber-100"
            >
              추천 편성
            </button>
          </div>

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
              disabled={starting || picked.length === 0}
              onClick={() => void start()}
              className="rounded-lg bg-amber-300 px-5 py-2 text-base font-bold text-black disabled:opacity-45"
            >
              {starting ? "출전 중…" : `전장으로 (${picked.length}기)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AutoBattleHost({ lordId, enabled, outlawRequest, onOutlawRequestDone, castleRequest, onCastleRequestDone, onSiegeMarch, onReleased }: AutoBattleHostProps) {
  const request = outlawRequest ?? castleRequest;
  if (!enabled || !request || typeof document === "undefined") return null;
  return createPortal(
    <FormationPicker lordId={lordId} key={request.nonce} target={request.target} firstSortie={outlawRequest?.firstSortie} leadId={outlawRequest?.leadId}
      onCancel={outlawRequest ? onOutlawRequestDone : onCastleRequestDone} onSiegeMarch={outlawRequest ? undefined : onSiegeMarch} onReleased={onReleased} />,
    document.body,
  );
}
