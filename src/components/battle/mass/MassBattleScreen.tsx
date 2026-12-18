"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Eye, Flag, Gauge, Shield, Swords, Undo2, Users, Volume2, VolumeX } from "lucide-react";
import { GameResultPanel } from "@/components/game-result-panel";
import { fetchCity } from "@/components/city/city-client";
import { loadSfxMuted, playSfx, setSfxMuted } from "@/components/battle/auto-battle-sfx";
import { MassStage } from "@/components/battle/mass/mass-stage";
import { availableGatherWorkers } from "@/lib/city";
import { milestone, watchFirstPlay } from "@/lib/first-play";
import type { MassEncounterView } from "@/lib/mass-battle/server";
import {
  applyOrder,
  createMassBattle,
  DT,
  FORMATION_KEYS,
  FORMATIONS,
  ORDER_ATTACK,
  ORDER_CHARGE,
  ORDER_FORFEIT,
  ORDER_HOLD,
  ORDER_MOVE,
  ORDER_RETREAT,
  stepMassBattle,
  TICKS_PER_SECOND,
  type FormationKey,
  type MassBattle,
  type MassOrder,
} from "@/lib/mass-battle/sim";

export type MassBattleView = MassEncounterView;

interface MassBattleScreenProps {
  battleId: string;
  /** 서버 없이 이 명세로 싸운다 (모의 전투·첫 훈련) */
  practice?: MassBattleView;
  drill?: boolean;
  /** 렌더 해상도 배율 상한 */
  dpr?: number;
}

type Phase = "loading" | "deploy" | "fight" | "ending" | "result" | "error";

interface SquadHud {
  alive: number;
  initial: number;
  mode: number;
  /** 아직 행군 중이면 도착까지 남은 초 */
  arriveIn: number;
}

interface Hud {
  time: number;
  alive: [number, number];
  total: [number, number];
  squads: SquadHud[];
  gate: number | null;
  wall: number | null;
}

const KIND_LABEL = ["보병", "궁병", "기병", "투석기"] as const;
const LOOK_LABEL = ["", "멧돼지", "곰", "호랑이"] as const;
const MODE_LABEL: Record<number, string> = { 0: "자동", 1: "이동", 2: "대기", 3: "후퇴" };
const SPEEDS = [1, 2, 3] as const;

function formatTime(s: number): string {
  const v = Math.max(0, Math.floor(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`;
}

export function MassBattleScreen({ battleId, practice, drill, dpr = 2 }: MassBattleScreenProps) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<MassStage | null>(null);
  const battle = useRef<MassBattle | null>(null);
  const orders = useRef<MassOrder[]>([]);
  const labels = useRef<Array<HTMLButtonElement | null>>([]);
  const [view, setView] = useState<MassBattleView | null>(practice ?? null);
  const [phase, setPhase] = useState<Phase>(practice ? (practice.result ? "result" : "deploy") : "loading");
  const phaseRef = useRef<Phase>(phase);
  const [error, setError] = useState("");
  const [formation, setFormation] = useState<FormationKey>(practice?.spec.armies[0].formation ?? "bang");
  const [hud, setHud] = useState<Hud | null>(null);
  const [selected, setSelected] = useState<number | "all" | null>(null);
  const selectedRef = useRef<number | "all" | null>(null);
  const [pov, setPov] = useState(-1);
  const [speed, setSpeed] = useState<1 | 2 | 3>(1);
  const speedRef = useRef(1);
  const [muted, setMuted] = useState(false);
  const [confirmRetreat, setConfirmRetreat] = useState(false);
  const [localWinner, setLocalWinner] = useState<0 | 1 | "draw" | null>(null);
  const [nextAction, setNextAction] = useState<"castle" | "gather" | null>(null);
  const ordered = useRef(false);
  const url = `/api/encounters/${encodeURIComponent(battleId)}`;

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);
  useEffect(() => {
    selectedRef.current = selected;
    stage.current?.setSelected(selected);
  }, [selected]);
  useEffect(() => {
    queueMicrotask(() => setMuted(loadSfxMuted()));
  }, []);
  useEffect(() => (practice && !drill ? undefined : watchFirstPlay()), [practice, drill]);

  // 전투 정보 불러오기
  useEffect(() => {
    if (practice) return;
    const ctrl = new AbortController();
    void (async () => {
      try {
        const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
        if (res.status === 401) {
          window.location.replace(`/?callbackUrl=${encodeURIComponent(location.pathname)}`);
          return;
        }
        const data = (await res.json()) as MassBattleView & { message?: string };
        if (!res.ok) throw new Error(data.message ?? "전투 정보를 확인할 수 없습니다.");
        setView(data);
        setFormation(data.spec.armies[0].formation);
        setPhase(data.result ? "result" : "deploy");
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setError(e instanceof Error ? e.message : "전투 정보를 확인할 수 없습니다.");
        setPhase("error");
      }
    })();
    return () => ctrl.abort();
  }, [url, practice]);

  useEffect(() => {
    if (view && (!practice || drill)) milestone(drill ? "drill" : "battle");
  }, [view, practice, drill]);

  // 전장: 진형을 바꾸면 같은 명세로 새로 배치한다
  const hasView = !!view && !view.result;
  const spec = view?.spec;
  const castleLook = view?.castleLook ?? null;
  useEffect(() => {
    const el = host.current;
    if (!hasView || !spec || !el) return;
    const b = createMassBattle(spec, formation);
    battle.current = b;
    if (stage.current) {
      stage.current.setBattle(b);
      return;
    }
    stage.current = new MassStage(el, b, {
      dpr,
      onGroundTap: (x, z) => groundTap.current(x, z),
      onPovChange: (i) => setPov(i),
      castleLook,
      wallLevel: spec.walls?.level ?? 1,
    });
    stage.current.setLabels(labels.current);
  }, [hasView, spec, formation, dpr, castleLook]);

  useEffect(
    () => () => {
      stage.current?.dispose();
      stage.current = null;
    },
    [],
  );

  // 계산·그리기 반복
  useEffect(() => {
    if (!hasView) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let hudAt = 0;
    let stoneSeen = 0;
    const loop = (now: number): void => {
      raf = requestAnimationFrame(loop);
      const b = battle.current, s = stage.current;
      if (!b || !s) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const ph = phaseRef.current;
      if (ph === "fight" || ph === "ending") {
        acc += dt * (ph === "ending" ? 1 : speedRef.current);
        let steps = 0;
        while (acc >= DT && steps < 8) {
          s.snapshot();
          stepMassBattle(b);
          acc -= DT;
          steps += 1;
        }
        if (steps === 8) acc = 0;
        if (b.winner !== null && ph === "fight") {
          setLocalWinner(b.winner);
          setSelected(null);
          setPhase("ending");
        }
        // 투석기 소리 (너무 잦지 않게)
        const flying = b.stones.reduce((n, st) => n + (st.active && st.t < 0 ? 1 : 0), 0);
        if (flying > stoneSeen) playSfx("siege");
        stoneSeen = flying;
      }
      s.render(ph === "fight" || ph === "ending" ? acc / DT : 1);
      if (now - hudAt > 250) {
        hudAt = now;
        const total: [number, number] = [0, 0];
        for (const q of b.squads) total[q.side] += q.initial;
        const w = b.wall;
        let gate: number | null = null, wall: number | null = null;
        if (w) {
          gate = Math.round((w.hp[w.gate]! / w.maxHp[w.gate]!) * 100);
          wall = 100;
          w.hp.forEach((hp, k) => {
            if (k !== w.gate) wall = Math.min(wall ?? 100, Math.round((hp / w.maxHp[k]!) * 100));
          });
        }
        setHud({
          time: b.tick / TICKS_PER_SECOND,
          alive: [b.aliveBySide[0], b.aliveBySide[1]],
          total,
          squads: b.squads.map((q) => ({
            alive: q.alive,
            initial: q.initial,
            mode: q.mode,
            arriveIn: q.arriveTick > b.tick ? Math.ceil((q.arriveTick - b.tick) / TICKS_PER_SECOND) : 0,
          })),
          gate,
          wall,
        });
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [hasView]);

  const issue = useCallback(
    (c: number, extra: { x?: number; z?: number } = {}, target?: number | "all" | null): void => {
      const b = battle.current;
      const sel = target === undefined ? selectedRef.current : target;
      if (!b || phaseRef.current !== "fight" || b.winner !== null) return;
      if (c !== ORDER_FORFEIT && sel === null) return;
      const order: MassOrder = { t: b.tick, s: c === ORDER_FORFEIT ? -1 : sel === "all" ? -1 : (sel as number), c, ...extra };
      if (typeof order.x === "number") order.x = Math.round(order.x * 10) / 10;
      if (typeof order.z === "number") order.z = Math.round(order.z * 10) / 10;
      orders.current.push(order);
      applyOrder(b, order);
      if (!ordered.current && c !== ORDER_FORFEIT && (!practice || drill)) {
        ordered.current = true;
        milestone(drill ? "drill_command" : "command");
      }
      playSfx(c === ORDER_CHARGE || c === ORDER_ATTACK ? "skill" : "hit");
    },
    [practice, drill],
  );

  const groundTap = useRef<(x: number, z: number) => void>(() => undefined);
  useEffect(() => {
    groundTap.current = (x: number, z: number): void => {
      if (phaseRef.current !== "fight" || selectedRef.current === null) return;
      issue(ORDER_MOVE, { x, z });
      stage.current?.setMarker({ x, z });
      window.setTimeout(() => stage.current?.setMarker(null), 1600);
    };
  }, [issue]);

  const tapLabel = (si: number): void => {
    const b = battle.current;
    if (!b || phaseRef.current !== "fight") return;
    const s = b.squads[si];
    if (!s) return;
    if (s.side === 0) {
      setSelected((prev) => (prev === si ? null : si));
      return;
    }
    if (selectedRef.current !== null) issue(ORDER_ATTACK, { x: si });
  };

  const start = (): void => {
    if (phase !== "deploy") return;
    orders.current = [];
    setPhase("fight");
    stage.current?.followFight();
  };

  /** 부대 시점: 고른 부대(없으면 주력 부대) 뒤 5m 위에서 지켜본다. next면 다음 우리 부대로. */
  const watchSquad = (next = false): void => {
    const b = battle.current, s = stage.current;
    if (!b || !s) return;
    const own = b.squads.map((q, i) => ({ q, i })).filter(({ q }) => q.side === 0 && q.alive > 0);
    if (!own.length) return;
    const sel = selectedRef.current;
    const cur = s.getPov();
    let pick: number;
    if (next) {
      const at = own.findIndex(({ i }) => i === cur);
      pick = own[(at + 1) % own.length]!.i;
    } else if (typeof sel === "number" && b.squads[sel]?.side === 0 && b.squads[sel]!.alive > 0) {
      pick = sel;
    } else {
      pick = (own.find(({ q }) => q.lead) ?? own[0]!).i;
    }
    s.setPov(pick);
    setPov(pick);
  };

  const leavePov = (): void => {
    stage.current?.setPov(-1);
    stage.current?.followFight();
    setPov(-1);
  };

  // 끝: 쓰러지는 연출을 잠깐 보여 주고 서버 판정을 받는다
  const submitted = useRef(false);
  const submit = useCallback(async (): Promise<void> => {
    const b = battle.current;
    if (!b || !view) return;
    if (practice) {
      const winner = b.winner ?? "draw";
      setView({
        ...view,
        result: {
          winner,
          formation,
          ticks: b.tick,
          kills: [b.kills[0], b.kills[1]],
          reward: [`적 ${b.kills[0]}명 격파`, drill ? "모의 훈련 · 실제 병력과 전적은 그대로입니다." : "모의 전투 · 실제 병력과 전적은 그대로입니다."],
          auto: false,
        },
      });
      setPhase("result");
      return;
    }
    try {
      const res = await fetch(url, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formation, orders: orders.current }),
      });
      const data = (await res.json()) as MassBattleView & { message?: string };
      if (!res.ok) throw new Error(data.message ?? "전투 결과를 보내지 못했습니다.");
      setView(data);
      setPhase("result");
    } catch (e) {
      setError(e instanceof Error ? e.message : "연결을 확인해 주세요.");
      submitted.current = false;
    }
  }, [view, practice, drill, formation, url]);

  useEffect(() => {
    if (phase !== "ending" || submitted.current) return;
    submitted.current = true;
    const id = window.setTimeout(() => void submit(), 2600);
    return () => window.clearTimeout(id);
  }, [phase, submit]);

  // 결과: 첫 플레이 안내 (다음 할 일)
  const result = view?.result?.winner;
  useEffect(() => {
    if (result === undefined || (practice && !drill)) return;
    if (!practice) milestone(result === 0 ? "win" : result === 1 ? "loss" : "draw");
    if (result !== 0) return;
    if (drill) milestone("drill_win");
    let alive = true;
    void fetchCity().then((r) => {
      if (!alive || !r.ok) return;
      const v = r.view;
      setNextAction(!v.home ? "castle" : !v.state.gatheredBefore && availableGatherWorkers(v.state, v.now).length ? "gather" : null);
    });
    return () => {
      alive = false;
    };
  }, [result, practice, drill]);

  const squads = battle.current?.squads ?? [];
  const ownSquads = squads.map((q, i) => ({ q, i })).filter(({ q }) => q.side === 0);
  const sel = selected;
  const fighting = phase === "fight";
  const ratio = hud ? hud.alive[0] / Math.max(1, hud.alive[0] + hud.alive[1]) : 0.5;
  const mapHref = practice && !drill ? "/" : "/map";

  if (phase === "error") {
    return (
      <main className="fixed inset-0 grid place-items-center bg-[#14100b] p-6 text-amber-50">
        <div className="joseon-sheet max-w-sm p-5 text-center">
          <Swords className="mx-auto mb-2" size={32} />
          <p className="mb-3 font-bold">{error || "전투를 찾을 수 없습니다."}</p>
          <a className="inline-block rounded bg-amber-300 px-4 py-2 font-bold text-black" href="/map">
            지도로
          </a>
        </div>
      </main>
    );
  }

  return (
    <main className="fixed inset-0 select-none overflow-hidden bg-black text-amber-50">
      <div ref={host} className="absolute inset-0" />

      {/* 부대 이름표 (깃발 위) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {squads.map((q, i) => {
          const own = q.side === 0;
          const isSel = sel === i || (sel === "all" && own);
          const h = hud?.squads[i];
          return (
            <button
              key={i}
              ref={(el) => {
                labels.current[i] = el;
              }}
              type="button"
              onClick={() => tapLabel(i)}
              className={`pointer-events-auto absolute left-0 top-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-bold leading-tight shadow ${
                own
                  ? isSel
                    ? "border-amber-200 bg-amber-300 text-black"
                    : "border-sky-200/60 bg-sky-900/80 text-sky-50"
                  : "border-red-200/50 bg-red-900/75 text-red-50"
              }`}
              style={{ display: "none" }}
            >
              {q.look ? LOOK_LABEL[q.look] : KIND_LABEL[q.kind]}
              {own ? <span className="ml-1 opacity-80">{i + 1}</span> : null}
              <span className="ml-1 tabular-nums opacity-80">{h?.alive ?? q.initial}</span>
              {own && h && h.mode !== 0 ? <span className="ml-1 rounded bg-black/30 px-0.5 text-[9px]">{MODE_LABEL[h.mode]}</span> : null}
            </button>
          );
        })}
      </div>

      {/* 위: 상황판 */}
      <header className="pointer-events-none absolute inset-x-0 top-0 p-2 pt-[calc(env(safe-area-inset-top)+0.5rem)]">
        <div className="pointer-events-auto mx-auto flex max-w-xl items-center gap-2 rounded-xl border border-amber-200/25 bg-[#1b140d]/85 px-2 py-1.5 shadow-lg">
          <a href={mapHref} aria-label="지도로" className="rounded p-1 text-amber-100/80" onClick={(e) => {
            if (fighting && !practice) {
              e.preventDefault();
              setConfirmRetreat(true);
            }
          }}>
            <ArrowLeft size={18} />
          </a>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold">
              {view?.castle ? "공성 · " : ""}
              <span className="text-red-200">{view?.defenderName ?? "전투"}</span>
            </p>
            <div className="mt-0.5 flex h-2 overflow-hidden rounded bg-red-700/80">
              <div className="bg-sky-400 transition-[width] duration-300" style={{ width: `${ratio * 100}%` }} />
            </div>
            <p className="mt-0.5 flex justify-between text-[10px] tabular-nums text-amber-100/75">
              <span className="text-sky-200">아군 {hud?.alive[0] ?? "-"}</span>
              {hud?.gate !== null && hud?.gate !== undefined ? (
                <span>
                  성문 {hud.gate}% · 성벽 {hud.wall}%
                </span>
              ) : null}
              <span className="text-red-200">적군 {hud?.alive[1] ?? "-"}</span>
            </p>
          </div>
          <span className="w-10 text-center text-xs tabular-nums text-amber-100/80">{hud ? formatTime(hud.time) : "0:00"}</span>
          <button
            type="button"
            aria-label="속도"
            onClick={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]!)}
            className="flex items-center gap-0.5 rounded bg-amber-300/15 px-1.5 py-1 text-xs font-bold"
          >
            <Gauge size={14} />
            {speed}x
          </button>
          <button
            type="button"
            aria-label={muted ? "소리 켜기" : "소리 끄기"}
            onClick={() => {
              setMuted((m) => {
                setSfxMuted(!m);
                return !m;
              });
            }}
            className="rounded p-1 text-amber-100/80"
          >
            {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
        </div>
      </header>

      {/* 부대 시점 */}
      {pov >= 0 && (fighting || phase === "ending") ? (
        <div className="absolute inset-x-0 bottom-0 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
          <div className="mx-auto flex max-w-md items-center gap-2 rounded-xl border border-amber-200/25 bg-[#1b140d]/85 p-2">
            <Eye size={18} className="shrink-0 text-amber-200" />
            <p className="min-w-0 flex-1 truncate text-sm font-bold">
              {battle.current?.squads[pov]?.name ?? ""} 부대 시점
              <span className="block text-[10px] font-normal text-amber-100/60">부대 뒤 5m 위에서 따라갑니다 · 좌우로 끌면 둘러봅니다</span>
            </p>
            <button type="button" onClick={() => watchSquad(true)} className="rounded bg-amber-300/20 px-2 py-1.5 text-xs font-bold">
              다른 부대
            </button>
            <button type="button" onClick={leavePov} className="rounded bg-amber-300 px-2 py-1.5 text-xs font-bold text-black">
              전장 보기
            </button>
          </div>
        </div>
      ) : null}

      {/* 진형 선택 */}
      {phase === "deploy" && view ? (
        <div className="absolute inset-x-0 bottom-0 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
          <div className="mx-auto max-w-md rounded-2xl border-2 border-amber-200/40 bg-[linear-gradient(135deg,#2a2016_0%,#120c08_100%)] p-3 shadow-2xl">
            <p className="text-base font-bold">진형을 고르세요</p>
            <p className="mb-2 text-xs text-amber-100/70">
              {view.castle
                ? "성벽과 성문을 부수고 들어가 수비군을 물리치세요. 투석기는 성벽을, 보병은 성문을 부숩니다."
                : "명령하지 않은 부대는 알아서 싸웁니다. 전투 중에 부대를 골라 움직일 수 있습니다."}
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              {FORMATION_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFormation(key)}
                  className={`rounded-lg border-2 px-2 py-1.5 text-left ${
                    formation === key ? "border-amber-300 bg-amber-300/20" : "border-amber-200/20 bg-black/30"
                  }`}
                >
                  <span className="block text-sm font-bold">{FORMATIONS[key].name}</span>
                  <span className="block text-[10px] leading-snug text-amber-100/70">{FORMATIONS[key].summary}</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-amber-100/60">
              상대 진형: {FORMATIONS[view.spec.armies[1].formation].name}
              {view.spec.walls ? ` · 성벽 Lv.${view.spec.walls.level}` : ""}
            </p>
            <button type="button" onClick={start} className="mt-2 w-full rounded-lg bg-amber-300 py-2.5 text-base font-bold text-black">
              <Swords className="mr-1 inline" size={18} />
              전투 시작
            </button>
          </div>
        </div>
      ) : null}

      {/* 전투 중 명령 */}
      {fighting && pov < 0 ? (
        <div className="absolute inset-x-0 bottom-0 p-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)]">
          <div className="mx-auto max-w-xl rounded-2xl border border-amber-200/25 bg-[#1b140d]/88 p-2 shadow-2xl">
            <div className="flex gap-1 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelected((p) => (p === "all" ? null : "all"))}
                className={`flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-xs font-bold ${
                  sel === "all" ? "border-amber-200 bg-amber-300 text-black" : "border-amber-200/30 bg-black/30"
                }`}
              >
                <Users size={14} /> 전군
              </button>
              {ownSquads.map(({ q, i }) => {
                const h = hud?.squads[i];
                const dead = (h?.alive ?? q.alive) <= 0;
                return (
                  <button
                    key={i}
                    type="button"
                    disabled={dead}
                    onClick={() => setSelected((p) => (p === i ? null : i))}
                    className={`shrink-0 rounded-lg border px-2 py-1 text-left text-[11px] leading-tight disabled:opacity-35 ${
                      sel === i ? "border-amber-200 bg-amber-300 text-black" : "border-sky-200/30 bg-sky-950/50"
                    }`}
                  >
                    <span className="block max-w-[7.5rem] truncate font-bold">
                      {i + 1}. {q.name}
                    </span>
                    <span className="block tabular-nums opacity-80">
                      {h && h.arriveIn > 0 ? (
                        // 뒤따라 행군 중인 부대: 도착하면 전장에 들어온다
                        <>
                          {KIND_LABEL[q.kind]} {q.initial} · 오는 중 {Math.floor(h.arriveIn / 60)}:{String(h.arriveIn % 60).padStart(2, "0")}
                        </>
                      ) : (
                        <>
                          {KIND_LABEL[q.kind]} {h?.alive ?? q.alive}/{q.initial}
                          {h && h.mode !== 0 ? ` · ${MODE_LABEL[h.mode]}` : ""}
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            {sel !== null ? (
              <>
                <div className="mt-1 grid grid-cols-4 gap-1">
                  <button type="button" onClick={() => issue(ORDER_CHARGE)} className="rounded-lg bg-red-500/30 py-2 text-xs font-bold text-red-50">
                    <Swords className="mx-auto mb-0.5" size={16} />
                    돌격
                  </button>
                  <button type="button" onClick={() => issue(ORDER_HOLD)} className="rounded-lg bg-amber-300/20 py-2 text-xs font-bold">
                    <Shield className="mx-auto mb-0.5" size={16} />
                    대기
                  </button>
                  <button type="button" onClick={() => issue(ORDER_RETREAT)} className="rounded-lg bg-amber-300/20 py-2 text-xs font-bold">
                    <Undo2 className="mx-auto mb-0.5" size={16} />
                    후퇴
                  </button>
                  <button type="button" onClick={() => watchSquad()} className="rounded-lg bg-sky-400/25 py-2 text-xs font-bold">
                    <Eye className="mx-auto mb-0.5" size={16} />
                    부대 시점
                  </button>
                </div>
                <p className="mt-1 text-center text-[10px] text-amber-100/65">
                  땅을 누르면 그곳으로 이동 · 붉은 적 깃발을 누르면 그 부대를 공격
                </p>
              </>
            ) : (
              <div className="mt-1 flex items-center gap-1">
                <p className="min-w-0 flex-1 text-[10px] leading-snug text-amber-100/65">
                  부대를 고르면 이동·돌격·대기·후퇴를 명령할 수 있습니다. 명령하지 않은 부대는 알아서 싸웁니다.
                </p>
                <button type="button" onClick={() => watchSquad()} className="shrink-0 rounded-lg bg-sky-400/25 px-2 py-1.5 text-xs font-bold">
                  <Eye className="mr-0.5 inline" size={14} />
                  부대 시점
                </button>
                <button type="button" onClick={() => setConfirmRetreat(true)} className="shrink-0 rounded-lg bg-black/40 px-2 py-1.5 text-xs font-bold text-amber-100/80">
                  <Flag className="mr-0.5 inline" size={14} />
                  퇴각
                </button>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {phase === "ending" && pov < 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-24 text-center">
          <p className="inline-block rounded-xl bg-black/60 px-4 py-2 text-lg font-bold">
            {localWinner === 0 ? "적군이 무너졌습니다" : localWinner === 1 ? "아군이 무너졌습니다" : "전투가 끝났습니다"}
          </p>
          {error ? (
            <p className="pointer-events-auto mt-2 text-sm text-red-200">
              {error}{" "}
              <button type="button" className="underline" onClick={() => void submit()}>
                다시 보내기
              </button>
            </p>
          ) : (
            <p className="mt-1 text-xs text-amber-100/70">결과를 확인하는 중…</p>
          )}
        </div>
      ) : null}

      {phase === "loading" ? (
        <div className="absolute inset-0 grid place-items-center bg-[#14100b]">
          <p className="joseon-sheet p-4 font-bold">전장으로 가는 중…</p>
        </div>
      ) : null}

      {confirmRetreat && fighting ? (
        <div className="absolute inset-0 grid place-items-center bg-black/55 p-4">
          <section role="dialog" aria-modal="true" aria-label="퇴각 확인" className="joseon-sheet max-w-xs p-4 text-center">
            <Flag className="mx-auto mb-1" size={28} />
            <h2 className="text-lg font-bold">퇴각하시겠습니까?</h2>
            <p className="mb-3 text-sm text-amber-100/75">
              {practice ? "모의 전투를 끝냅니다." : "퇴각하면 패배로 기록되고 선두 지휘관이 부상합니다. 지금까지 쓰러진 병사만 잃습니다."}
            </p>
            <div className="flex justify-center gap-2">
              <button type="button" onClick={() => setConfirmRetreat(false)} className="rounded bg-black/40 px-3 py-1.5 font-bold">
                계속 싸우기
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmRetreat(false);
                  issue(ORDER_FORFEIT);
                }}
                className="rounded bg-red-500/70 px-3 py-1.5 font-bold"
              >
                퇴각
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {phase === "result" && view?.result ? (
        <GameResultPanel
          outcome={view.result.winner === 0 ? "victory" : view.result.winner === 1 ? "defeat" : "draw"}
          title={view.result.winner === 0 ? "전투 승리" : view.result.winner === 1 ? "전투 패배" : "무승부"}
          subject={view.defenderName}
          onDismiss={() => window.location.assign(mapHref)}
          actions={
            <>
              {nextAction && <a href={`/map?next=${nextAction}`}>{nextAction === "castle" ? "이 동네에 내 성 세우기" : "첫 채집 보내기"}</a>}
              <a href={mapHref}>지도로 돌아가기</a>
            </>
          }
        >
          <p>
            {FORMATIONS[view.result.formation].name} · {formatTime(view.result.ticks / TICKS_PER_SECOND)}
          </p>
          {view.result.reward.map((item, i) => (
            <p key={i}>{item}</p>
          ))}
        </GameResultPanel>
      ) : null}
    </main>
  );
}
