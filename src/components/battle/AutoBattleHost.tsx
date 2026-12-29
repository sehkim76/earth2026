"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Crown, Flag, Swords, WandSparkles } from "lucide-react";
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

import { distanceM, HUNT_FOOD, type TroopCounts } from "@/lib/city";
import { unitTravelMs } from "@/lib/map-movement";
import { commandersTroops } from "@/lib/mass-battle/armies";
import { estimateWinRate } from "@/lib/auto-battle-estimate";
import { fmtNum, fmtRemain } from "@/components/city/city-client";
import { ResourceIcon, UiImage, UnitImage } from "@/components/city/CityIcons";
import { CloseButton, GameButton, HelpTip, LevelBadge } from "@/components/ui/game-ui";

import { startFieldBattle } from "@/components/battle/auto-battle-api";
import { isHarborKey } from "@/lib/harbors";
import type { LordId } from "@/lib/lord-roster";
import { CommanderPortrait } from "@/components/territory/commander-portrait";
import type { BattleTargetRequest, OutlawBattleRequest } from "@/components/territory/map-dialog";

/** 성 공성 요청 (성 패널에서 진입). */
export interface CastleBattleTarget {
  type: "castle";
  castleKey: string;
  name: string;
  image: string;
  /** 지키는 병력 어림 */
  defenders?: number;
  at?: { lat: number; lon: number };
  lordAt?: { lat: number; lon: number } | null;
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
  /** 모두 도착한 뒤에 전투를 연다. 아니면 먼저 도착한 지휘관이 열고 나머지는 뒤따라 들어온다. */
  together: boolean;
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
  /** 군선에 타고 있다 */
  ship: boolean;
  at?: { lat: number; lon: number };
}

const KIND_OF: Record<string, AutoUnitKind> = {
  lord: "lord",
  infantry: "infantry",
  archer: "archer",
  cavalry: "cavalry",
  mage: "mage",
  cannon: "cannon",
};

function formatRemain(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  return `부상 ${min}분 남음`;
}

async function loadOptions(): Promise<{ list: PickerOption[]; food: number }> {
  const res = await fetch("/api/battle/commanders", { credentials: "include", cache: "no-store" });
  const body: unknown = await res.json();
  if (!res.ok || typeof body !== "object" || body === null || (body as { ok?: unknown }).ok !== true) {
    throw new Error("commanders_failed");
  }
  const payload = body as CommandersResponse;
  const skew = Date.now() - payload.serverNow;
  const list = payload.commanders.map((c): PickerOption => ({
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
    ship: !!c.ship,
    at: c.at,
    reason:
      c.returning ? "귀환 중" : c.id === "lord" && c.troopCount === 0
        ? "배치 병력 없음"
        : c.state === "field" || (c.state === "garrisoned" && c.garrisonCastle)
          ? null
          : "출전 불가",
  }));
  return { list, food: payload.food ?? 0 };
}

/** 군선에 탄 부대는 다른 군선과 항구만, 뭍의 부대는 뭍의 상대만 공격한다 */
const canFight = (o: PickerOption, target: AutoBattleTarget): boolean =>
  target.type === "castle" ? !o.ship || isHarborKey(target.castleKey) : o.ship === (target.type === "unit" && !!target.ship);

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
  cannon: "대포병",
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
  const [food, setFood] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const requestId = useRef("");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [together, setTogether] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const baseTier = outlawTierForId(wildId);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let alive = true;
    void loadOptions()
      .then(async ({ list: all, food: stock }) => {
        if (!alive) return;
        setFood(stock);
        const list = all.map((o) => canFight(o, target) ? o : { ...o, reason: o.ship ? "군선에 탐" : "바다에 못 감" });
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
          setError("지휘관을 불러오지 못했습니다.");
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
  // 사냥은 식량이 들지 않고 이기면 얻는다
  const foodCost = isOutlaw ? 0 : commandersTroops(chosen);
  const hungry = foodCost > food;

  // 성까지 가는 길과 시간 어림. 길은 직선보다 1.3배쯤 길다.
  const tripOf = (o: PickerOption): { meters: number; ms: number } | null => {
    const from = o.id === "lord" ? (target.type === "castle" ? target.lordAt : null) : o.at;
    if (target.type !== "castle" || !target.at || !from) return null;
    const meters = distanceM(from, target.at) * 1.3;
    return { meters, ms: unitTravelMs(meters, false, o.ship) };
  };
  const lastArrival = Math.max(0, ...chosen.map((o) => tripOf(o)?.ms ?? 0));

  const toggle = (o: PickerOption): void => {
    if (starting) return;
    setPicked((prev) => (prev.includes(o.id) ? prev.filter((id) => id !== o.id) : prev.length >= MAX_COMMANDERS ? prev : [...prev, o.id]));
  };
  const makeLead = (id: string): void => {
    if (starting) return;
    setPicked((prev) => [id, ...prev.filter((x) => x !== id)]);
  };

  const recommend = (): void => {
    const ready = (options ?? []).filter(usable);
    const field = ready.filter((o) => !o.garrisonCastle);
    // 성 수비를 비우지 않게 야전 지휘관부터. 공성은 없을 때만 병력 있는 주둔 지휘관을 쓴다 (다른 전투는 주둔 지휘관이 선두가 못 된다)
    const avail = field.length || target.type !== "castle" ? field : ready.filter((o) => o.troopCount > 0);
    const order = recommendList(picked[0] ?? null, avail);
    setPicked(order);
    setError(order.length ? null : "추천할 지휘관이 없습니다. " + (target.type === "castle" ? "지휘관에게 병력을 배치해 주세요." : "성 밖에 지휘관이 있어야 합니다."));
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
        setError("상대 곁에 있는 지휘관도 골라 주세요.");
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
      onSiegeMarch({ castleKey: target.castleKey, name: target.name, slots: [...order], leadId: lead, together, nonce: Date.now(), released, lordBase });
      onCancel();
      return;
    }
    setStarting(false);
    setError(res.message);
  };

  if (firstSortie && !error && (!options || starting)) {
    return <div role="status" className="fixed inset-0 z-[3900] grid place-items-center bg-black/55">
      <p className="gx-toast text-xl">사냥하러 출발!</p>
    </div>;
  }

  return (
    <div
      className="fixed inset-0 z-[3900] flex items-end justify-center bg-black/55 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:items-center"
      onClick={() => !starting && onCancel()}
    >
      <div
        role="dialog"
        aria-labelledby="formation-title"
        className="gx-panel max-h-[90vh] w-full max-w-md overflow-y-auto p-3"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="gx-title">
          <span className="gx-slot size-[4.5rem]">
            {target.type === "castle" ? <UiImage src={target.image} size={68} /> :
              target.type === "outlaw" ? <span aria-hidden="true" className="outlaw-animal-sprite" data-outlaw-tier={tier ?? baseTier} style={{ width: 66, height: 66 }} /> :
              <UnitImage kind="soldier" size={66} />}
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="formation-title" className="truncate">{target.type === "outlaw" ? `${OUTLAW_TIER_LABEL[baseTier]} ${OUTLAW_TIER_STARS[baseTier]}` : target.name}</h2>
            <p className="flex items-center gap-2 text-base">
              {target.type === "castle" ? "공성전" : target.type === "outlaw" ? `Lv.${OUTLAW_AUTO_LEVEL[baseTier]}` : "부대 전투"}
              {winRate !== null ? <span className={winRate >= 70 ? "gx-up" : winRate >= 40 ? "text-[#b9720b]" : "gx-lack"}>승률 {winRate}%</span> : null}
            </p>
          </div>
          <HelpTip>
            첫 번째로 고른 지휘관이 선두입니다. 보병 ▶ 궁병 ▶ 기병 ▶ 투석기 ▶ 보병 순서로 강합니다. 대포는 투석기보다 가까이서 빠르게 쏩니다.{" "}
            {isOutlaw ? "" : "병사 한 명마다 식량 1이 들고, 져도 돌려받지 못합니다. "}
            {target.type === "castle" ? "투석기로 성벽을 부수세요. 점령 게이지가 100%가 되면 성을 차지합니다. 주인 없는 항구는 한 번만 이기면 차지합니다." :
              target.type === "outlaw" ? `추천: ${OUTLAW_AUTO_ADVICE[baseTier]}. 지면 선두가 30분 동안 다칩니다.` : `선두가 ${ATTACK_RANGE_M}m 안에 있어야 합니다.`}
          </HelpTip>
          <CloseButton disabled={starting} onClick={onCancel} className="self-start" />
        </header>

        <div className="mb-2 flex flex-wrap items-center gap-2 text-base">
          <span className="gx-pill pl-2"><Flag aria-label="출전 지휘관" size={18} />{picked.length}/{MAX_COMMANDERS}</span>
          <span className="gx-pill"><UnitImage kind="soldier" size={32} /><span className="sr-only">병력</span>{troopSum}</span>
          {target.type === "castle" && target.defenders ? <span className={`gx-pill px-2.5 ${troopSum < target.defenders ? "text-[#ff9d86]!" : ""}`}>수비 약 {fmtNum(target.defenders)}명</span> : null}
          <span className={`gx-pill ${hungry ? "text-[#ff9d86]!" : ""}`} title={isOutlaw ? "이기면 얻는 식량" : "드는 식량 / 가진 식량"}>
            <ResourceIcon kind="food" size={32} /><span className="sr-only">{isOutlaw ? "이기면 얻는 식량" : "드는 식량과 가진 식량"}</span>
            {isOutlaw ? `+${HUNT_FOOD[baseTier]}` : `${fmtNum(foodCost)}/${fmtNum(food)}`}
          </span>
          <GameButton size="sm" tone="paper" className="ml-auto" disabled={starting || !options}
            onClick={recommend}>
            <WandSparkles aria-hidden="true" size={20} />추천
          </GameButton>
        </div>
        {options === null ? (
          <p className="py-3 text-center text-base">불러오는 중…</p>
        ) : options.length === 0 ? (
          <p className="gx-lack py-3 text-center text-base">지휘관 목록을 불러오지 못했습니다.</p>
        ) : (
          <div className="max-h-[46vh] space-y-1.5 overflow-y-auto">
            {options.map((o) => {
              const injured = o.injuredUntil !== null && o.injuredUntil > now;
              const order = picked.indexOf(o.id);
              const on = order >= 0;
              const enabled = (usable(o) && !starting && (on || picked.length < MAX_COMMANDERS)) || on;
              return (
                <div key={o.id} data-on={on} className={`gx-card flex items-center gap-2 px-2 py-1.5 ${enabled ? "" : "opacity-55 grayscale"}`}>
                  <button type="button" disabled={!enabled} aria-pressed={on} onClick={() => toggle(o)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
                    <span className="relative shrink-0">
                      <CommanderPortrait compact name={o.name} seed={o.id} lordCharacter={o.id === "lord" ? lordId : undefined} />
                      {on ? <span className="absolute -top-1.5 -left-1.5 grid size-7 place-items-center rounded-full border-2 border-[#35200f] bg-[#58b02c] text-base text-white">{order + 1}</span> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5"><LevelBadge level={o.level} /><span className="truncate text-base">{o.name}</span></span>
                      <span className="flex items-center gap-1 text-base text-[#7a5a34]">
                        <span className="sr-only">{KIND_SHORT[o.kind]}</span>
                        {o.troopCount > 0 ? <><UnitImage kind="soldier" size={26} />{o.troopCount}</> : null}
                        {o.garrisonCastle ? <span className="shrink-0 text-sm">주둔 중</span> : null}
                        {(() => {
                          const trip = tripOf(o);
                          return trip ? <span className="min-w-0 truncate text-sm">{trip.meters >= 1000 ? `${(trip.meters / 1000).toFixed(1)}km` : `${Math.round(trip.meters)}m`} · 약 {Math.max(1, Math.ceil(trip.ms / 60_000))}분</span> : null;
                        })()}
                      </span>
                    </span>
                  </button>
                  {on && order === 0 ? (
                    <span className="flex shrink-0 items-center gap-1 text-base text-[#b9720b]"><Crown aria-hidden="true" size={22} className="fill-[#ffcb45]" />선두</span>
                  ) : on && canLead(o) ? (
                    <GameButton size="sm" tone="paper" disabled={starting} onClick={() => makeLead(o.id)}>선두로</GameButton>
                  ) : on ? null : (
                    <span className="shrink-0 text-sm text-[#7a5a34]">{injured && o.injuredUntil ? formatRemain(o.injuredUntil - now) : (o.reason ?? "")}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {target.type === "castle" && chosen.length > 1 ? (
          <label className="gx-card mt-2 flex min-h-12 items-center gap-2 px-3 text-base">
            <input type="checkbox" className="size-5 accent-[#58b02c]" checked={together} disabled={starting} onChange={(e) => setTogether(e.target.checked)} />
            <span className="flex-1">모여서 공격</span>
            {lastArrival ? <span className="text-sm text-[#7a5a34]">{together ? `약 ${fmtRemain(lastArrival)} 뒤 모두 도착` : "먼저 온 부대부터 싸웁니다"}</span> : null}
          </label>
        ) : null}
        {target.type === "castle" && chosen.length > 0 && !chosen.some((o) => (o.troops?.cannon ?? 0) + (o.troops?.archer ?? 0) > 0) ? (
          <p className="mt-2 text-center text-base text-[#7a5a34]">궁병이나 대포병을 데려가면 성벽 싸움이 수월합니다.</p>
        ) : null}
        {error && <p role="alert" className="gx-lack mt-2 text-center text-base">{error}</p>}
        <GameButton size="lg" tone="red" shine disabled={starting || picked.length === 0 || hungry} onClick={() => void start()} className="mt-3 w-full">
          <Swords aria-hidden="true" size={28} />{starting ? "출전 중…" : hungry ? "식량이 모자랍니다" : "출전!"}
        </GameButton>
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
