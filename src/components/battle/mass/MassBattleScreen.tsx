"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, BrickWall, DoorClosed, Eye, Flag, Footprints, Map as MapIcon, RefreshCw, Shield, Swords, Undo2, Users, Volume2, VolumeX } from "lucide-react";
import { UnitImage } from "@/components/city/CityIcons";
import { FORMATION_PERKS, FormationPicture } from "@/components/battle/mass/formation-picture";
import { GameBar, GameButton, HelpTip } from "@/components/ui/game-ui";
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
  /** false면 가벼운 예전 병사로 그린다 (모의전 비교용) */
  fine?: boolean;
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

const KIND_LABEL = ["보병", "궁병", "기병", "투석기", "대포"] as const;
const KIND_IMAGE = ["soldier", "archer", "horse", "siege", "cannon"] as const;
const LOOK_LABEL = ["", "멧돼지", "곰", "호랑이"] as const;
const MODE_LABEL: Record<number, string> = { 0: "자동", 1: "이동", 2: "대기", 3: "후퇴" };
const SPEEDS = [1, 2, 3] as const;

function formatTime(s: number): string {
  const v = Math.max(0, Math.floor(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`;
}

export function MassBattleScreen({ battleId, practice, drill, dpr = 2, fine = true }: MassBattleScreenProps) {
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
  const place = view?.place ?? null;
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
      fine,
      onGroundTap: (x, z) => groundTap.current(x, z),
      onSquadTap: (si) => {
        if (phaseRef.current === "fight") setSelected(si);
      },
      onPovChange: (i) => setPov(i),
      castleLook,
      place,
      wallLevel: spec.walls?.level ?? 1,
    });
    stage.current.setLabels(labels.current);
  }, [hasView, spec, formation, dpr, castleLook, place, fine]);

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
          reward: [`적 ${b.kills[0]}명 격파`, drill ? "모의 훈련" : "모의 전투"],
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
        <div className="gx-panel grid w-full max-w-sm justify-items-center gap-3 p-5 text-center">
          <UnitImage kind="soldier" size={110} className="-mt-16" />
          <p className="text-lg">{error || "전투를 찾을 수 없습니다."}</p>
          <a className="gx-btn w-full" data-size="lg" href="/map">지도로</a>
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
              className={`pointer-events-auto absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap rounded-full border-2 py-0.5 pr-2.5 pl-0.5 text-sm leading-none shadow ${
                own
                  ? isSel
                    ? "border-white bg-[#ffc73d] text-[#3d1f05]"
                    : "border-[#0f3350] bg-[#2477b8e6] text-white"
                  : "border-[#4a110a] bg-[#b93523e6] text-white"
              }`}
              aria-label={`${q.look ? LOOK_LABEL[q.look] : KIND_LABEL[q.kind]}${own ? ` ${i + 1}부대` : ""} ${h?.alive ?? q.initial}명`}
              style={{ display: "none" }}
            >
              {q.look ? <span aria-hidden="true" className="outlaw-animal-sprite" data-outlaw-tier={q.look} style={{ width: 26, height: 26 }} /> :
                <UnitImage kind={KIND_IMAGE[q.kind]} size={28} className="-my-1" />}
              <span className="tabular-nums">{h?.alive ?? q.initial}</span>
              {own && h && h.mode !== 0 ? <span className="text-[13px]">{MODE_LABEL[h.mode]}</span> : null}
            </button>
          );
        })}
      </div>

      {/* 위: 상황판 */}
      <header className="pointer-events-none absolute inset-x-0 top-0 p-2 pt-[calc(env(safe-area-inset-top)+0.5rem)]">
        <div className="gx-panel-dark pointer-events-auto mx-auto flex max-w-xl items-center gap-2 px-2 py-1.5">
          <a href={mapHref} aria-label="지도로" className="gx-round size-11" onClick={(e) => {
            if (fighting && !practice) {
              e.preventDefault();
              setConfirmRetreat(true);
            }
          }}>
            <ArrowLeft aria-hidden="true" size={26} />
          </a>
          <div className="min-w-0 flex-1">
            <p className="flex items-baseline justify-between gap-2 text-base leading-tight">
              <span className="truncate text-[#ffb3a1]">{view?.castle ? "공성 · " : ""}{view?.defenderName ?? "전투"}</span>
              <span className="shrink-0 text-sm tabular-nums text-[#ffd9a0]">{hud ? formatTime(hud.time) : "0:00"}</span>
            </p>
            <div className="relative mt-0.5 flex h-6 overflow-hidden rounded-full border-2 border-[#20130a] bg-[linear-gradient(#ff9a80,#d23c2a)]">
              <div className="bg-[linear-gradient(#93dcff,#2d8bd2)] transition-[width] duration-300" style={{ width: `${ratio * 100}%` }} />
              <span className="absolute inset-0 flex items-center justify-between px-2.5 text-[15px] leading-none tabular-nums text-white [text-shadow:0_0_3px_#000,0_1px_2px_#000]">
                <span aria-label="아군">{hud?.alive[0] ?? "-"}</span><Swords aria-hidden="true" size={17} /><span aria-label="적군">{hud?.alive[1] ?? "-"}</span>
              </span>
            </div>
            {hud?.gate !== null && hud?.gate !== undefined ? (
              <p className="mt-0.5 flex justify-center gap-4 text-sm leading-tight tabular-nums text-[#ffd9a0]">
                <span className="flex items-center gap-1"><DoorClosed aria-label="성문" size={17} />{hud.gate}%</span>
                <span className="flex items-center gap-1"><BrickWall aria-label="성벽" size={17} />{hud.wall}%</span>
              </p>
            ) : null}
          </div>
          <button type="button" aria-label={`속도 ${speed}배`} className="gx-round size-11 text-lg"
            onClick={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]!)}>{speed}x</button>
          <button type="button" aria-label={muted ? "소리 켜기" : "소리 끄기"} className="gx-round size-11"
            onClick={() => {
              setMuted((m) => {
                setSfxMuted(!m);
                return !m;
              });
            }}>
            {muted ? <VolumeX aria-hidden="true" size={23} /> : <Volume2 aria-hidden="true" size={23} />}
          </button>
        </div>
      </header>

      {/* 부대 시점 */}
      {pov >= 0 && (fighting || phase === "ending") ? (
        <div className="absolute inset-x-0 bottom-0 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
          <div className="gx-panel-dark mx-auto flex max-w-md items-center gap-2 p-2">
            {battle.current?.squads[pov] ? <UnitImage kind={KIND_IMAGE[battle.current.squads[pov]!.kind]} size={50} /> : null}
            <p className="min-w-0 flex-1 truncate text-lg">{battle.current?.squads[pov]?.name ?? ""}</p>
            <button type="button" aria-label="다른 부대" onClick={() => watchSquad(true)} className="gx-round"><RefreshCw aria-hidden="true" size={26} /></button>
            <GameButton tone="gold" onClick={leavePov}><MapIcon aria-hidden="true" size={22} />전장</GameButton>
          </div>
        </div>
      ) : null}

      {/* 진형 선택 */}
      {phase === "deploy" && view ? (
        <div className="absolute inset-x-0 bottom-0 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
          <div className="gx-panel mx-auto max-w-md p-3">
            <header className="gx-title">
              <h2>진형을 고르세요</h2>
              <HelpTip>{view.castle
                ? "투석기는 성벽을, 보병은 성문을 부숩니다. 명령하지 않은 부대는 알아서 싸웁니다."
                : "명령하지 않은 부대는 알아서 싸웁니다. 전투 중에 부대를 골라 움직일 수 있습니다."}</HelpTip>
              <span className="ml-auto text-base text-[#b3301d]">적 {FORMATIONS[view.spec.armies[1].formation].name}{view.spec.walls ? ` · 성벽 Lv.${view.spec.walls.level}` : ""}</span>
            </header>
            <div className="grid grid-cols-2 gap-2">
              {FORMATION_KEYS.map((key) => (
                <button key={key} type="button" aria-pressed={formation === key} title={FORMATIONS[key].summary} onClick={() => setFormation(key)}
                  className="gx-card grid justify-items-center px-1 py-2">
                  <FormationPicture kind={key} />
                  <span className="text-lg leading-tight">{FORMATIONS[key].name}</span>
                  <span className="flex gap-2 text-base leading-tight tabular-nums">
                    {FORMATION_PERKS[key].map(({ icon: Icon, label, value, good }) => (
                      <span key={label} className={`flex items-center gap-0.5 ${good ? "gx-up" : "gx-lack"}`}><Icon aria-label={label} size={18} />{value}</span>
                    ))}
                  </span>
                </button>
              ))}
            </div>
            <GameButton size="lg" tone="red" shine onClick={start} className="mt-3 w-full"><Swords aria-hidden="true" size={28} />전투 시작!</GameButton>
          </div>
        </div>
      ) : null}

      {/* 전투 중 명령 */}
      {fighting && pov < 0 ? (
        <div className="absolute inset-x-0 bottom-0 p-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)]">
          <div className="gx-panel-dark mx-auto max-w-xl p-2">
            <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
              <button type="button" aria-label="전군" aria-pressed={sel === "all"} onClick={() => setSelected((p) => (p === "all" ? null : "all"))}
                className="gx-card grid min-w-16 shrink-0 place-items-center px-2 py-1 text-base">
                <Users aria-hidden="true" size={30} className="text-[#8a5a1c]" />전군
              </button>
              {ownSquads.map(({ q, i }) => {
                const h = hud?.squads[i];
                const alive = h?.alive ?? q.alive;
                return (
                  <button key={i} type="button" disabled={alive <= 0} aria-pressed={sel === i} onClick={() => setSelected((p) => (p === i ? null : i))}
                    aria-label={`${q.name} ${KIND_LABEL[q.kind]} ${alive}명`}
                    className="gx-card relative grid w-[4.75rem] shrink-0 justify-items-center px-1.5 pt-0.5 pb-1 disabled:opacity-40 disabled:grayscale">
                    <UnitImage kind={KIND_IMAGE[q.kind]} size={44} />
                    <span className="w-full truncate text-center text-[13px] leading-tight">{q.name}</span>
                    {h && h.arriveIn > 0 ? (
                      // 뒤따라 행군 중인 부대: 도착하면 전장에 들어온다
                      <span className="flex items-center gap-0.5 text-sm leading-tight tabular-nums"><Footprints aria-label="오는 중" size={15} />{Math.floor(h.arriveIn / 60)}:{String(h.arriveIn % 60).padStart(2, "0")}</span>
                    ) : (
                      <GameBar value={alive / Math.max(1, q.initial) * 100} label="남은 병력" className="h-[19px] w-full">{alive}</GameBar>
                    )}
                    {h && h.mode !== 0 ? <span className="absolute top-0.5 right-0.5 rounded-md bg-[#8b5a24] px-1 text-[13px] leading-tight text-white">{MODE_LABEL[h.mode]}</span> : null}
                  </button>
                );
              })}
            </div>
            {sel !== null ? (
              <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                {([["돌격", "red", Swords, () => issue(ORDER_CHARGE)], ["대기", "gold", Shield, () => issue(ORDER_HOLD)],
                  ["후퇴", "paper", Undo2, () => issue(ORDER_RETREAT)], ["보기", "blue", Eye, () => watchSquad()]] as const).map(([label, tone, Icon, run]) => (
                  <GameButton key={label} tone={tone} onClick={run} className="flex-col gap-0 px-1"><Icon aria-hidden="true" size={26} />{label}</GameButton>
                ))}
              </div>
            ) : null}
            <div className="mt-1.5 flex items-center gap-1.5">
              <p className="min-w-0 flex-1 text-center text-[15px] text-[#ffd9a0]">{sel !== null ? "땅 = 이동 · 적 = 공격" : "부대를 눌러 명령하세요"}</p>
              {sel === null ? (
                <>
                  <button type="button" aria-label="부대 시점" onClick={() => watchSquad()} data-tone="blue" className="gx-round"><Eye aria-hidden="true" size={27} /></button>
                  <button type="button" aria-label="퇴각" onClick={() => setConfirmRetreat(true)} className="gx-round"><Flag aria-hidden="true" size={25} /></button>
                </>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {phase === "ending" && pov < 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-24 text-center">
          <p className="gx-toast inline-block text-2xl">
            {localWinner === 0 ? "적이 무너졌다!" : localWinner === 1 ? "아군이 무너졌다…" : "전투 끝!"}
          </p>
          {error ? (
            <p className="pointer-events-auto mt-2 text-base text-red-200">
              {error}{" "}
              <button type="button" className="underline" onClick={() => void submit()}>
                다시 보내기
              </button>
            </p>
          ) : (
            <p className="mt-2 text-base [text-shadow:0_1px_3px_#000]">결과 확인 중…</p>
          )}
        </div>
      ) : null}

      {phase === "loading" ? (
        <div className="absolute inset-0 grid place-items-center bg-[#14100b]">
          <div className="grid justify-items-center gap-2 text-xl"><UnitImage kind="horse" size={130} className="gx-bob" />전장으로!</div>
        </div>
      ) : null}

      {confirmRetreat && fighting ? (
        <div className="absolute inset-0 grid place-items-center bg-black/55 p-4">
          <section role="dialog" aria-modal="true" aria-label="퇴각 확인" className="gx-panel w-full max-w-xs p-4 text-center">
            <Flag aria-hidden="true" className="mx-auto mb-1 text-[#c53a28]" size={48} />
            <h2 className="text-2xl text-[#5a3110]">퇴각할까요?</h2>
            <p className="mt-1 mb-3 text-base">{practice ? "모의 전투를 끝냅니다." : "패배로 남고 선두가 다칩니다."}</p>
            <div className="flex gap-2">
              <GameButton className="flex-1" onClick={() => setConfirmRetreat(false)}>계속</GameButton>
              <GameButton tone="red" className="flex-1"
                onClick={() => {
                  setConfirmRetreat(false);
                  issue(ORDER_FORFEIT);
                }}>퇴각</GameButton>
            </div>
          </section>
        </div>
      ) : null}

      {phase === "result" && view?.result ? (
        <GameResultPanel
          outcome={view.result.winner === 0 ? "victory" : view.result.winner === 1 ? "defeat" : "draw"}
          title={view.result.winner === 0 ? "승리!" : view.result.winner === 1 ? "패배" : "무승부"}
          subject={view.defenderName}
          onDismiss={() => window.location.assign(mapHref)}
          actions={
            <>
              {nextAction && <a href={`/map?next=${nextAction}`}>{nextAction === "castle" ? "내 성 세우기" : "첫 채집!"}</a>}
              <a href={mapHref}>지도로</a>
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
