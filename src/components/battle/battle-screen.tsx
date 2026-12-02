"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GameResultPanel } from "@/components/game-result-panel";
import { milestone, watchFirstPlay } from "@/lib/first-play";
import { availableGatherWorkers } from "@/lib/city";
import { fetchCity } from "@/components/city/city-client";
import dynamic from "next/dynamic";
import { Crosshair, Flag, Flame, Gauge, Shield, Sparkles, Sword, Swords, Volume2, VolumeX } from "lucide-react";
import { TROOP_KINDS, TROOP_LABEL, troopTotal } from "@/lib/city";
import { CHARGE_MS, commandName, type Command, type EncounterView } from "@/lib/atb";
import { loadSfxMuted, setSfxMuted, playSfx } from "@/components/battle/auto-battle-sfx";
import "@/app/battle-field.css";

const FieldStage = dynamic(() => import("@/components/battle/field-stage"), { ssr: false });
const commands = [
  { key: "attack", icon: Sword, detail: "기본 공격" },
  { key: "magic", icon: Flame, detail: "MP 3" },
  { key: "guard", icon: Shield, detail: "방어 · MP +2" },
  { key: "limit", icon: Sparkles, detail: "리미트 100" },
] as const;
const COMMAND_SOUND = { attack: "hit", magic: "magic", limit: "skill", guard: "heal", retreat: "hit" } as const;

export interface FieldOrder {
  command: Command | "retreat";
  turn: number;
  target: number;
}

interface BattleScreenProps {
  battleId: string;
  drill?: boolean;
  practice?: (order?: FieldOrder) => EncounterView;
}

export function BattleScreen({ battleId, practice, drill }: BattleScreenProps) {
  const [view, setView] = useState<EncounterView | null>(null);
  const [nextAction, setNextAction] = useState<"castle" | "gather" | null>(null);
  useEffect(() => practice && !drill ? undefined : watchFirstPlay(), [practice, drill]);
  const result = view?.winner;
  const entered = !!view;
  useEffect(() => {
    if (entered && (!practice || drill)) milestone(drill ? "drill" : "battle");
  }, [practice, drill, entered]);
  useEffect(() => {
    if (result === null || result === undefined || (practice && !drill)) return;
    if (!practice) milestone(result === 0 ? "win" : result === 1 ? "loss" : "draw");
    if (result !== 0) return;
    if (drill) milestone("drill_win");
    let alive = true;
    void fetchCity().then(r => {
      if (!alive || !r.ok) return;
      const v = r.view;
      setNextAction(!v.home ? "castle" : !v.state.gatheredBefore && availableGatherWorkers(v.state, v.now).length ? "gather" : null);
    });
    return () => { alive = false; };
  }, [result, practice, drill]);
  const [target, setTarget] = useState(0);
  const [now, setNow] = useState(0);
  const [muted, setMuted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retreat, setRetreat] = useState(false);
  const offset = useRef(0),
    pending = useRef(false);
  const url = `/api/encounters/${encodeURIComponent(battleId)}`;
  const receive = useCallback((next: EncounterView): void => {
    offset.current = next.serverNow - performance.now();
    setNow(next.serverNow);
    setView(next);
    setError("");
    setTarget((previous) => (next.teams[1][previous]?.alive ? previous : next.teams[1].findIndex((u) => u.alive)));
  }, []);
  const request = useCallback(
    async (order?: FieldOrder, signal?: AbortSignal): Promise<void> => {
      if (practice) {
        receive(practice(order));
        return;
      }
      const response = await fetch(url, {
        method: order ? "POST" : "GET",
        cache: "no-store",
        signal,
        ...(order && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(order) }),
      });
      if (response.status === 401) {
        window.location.replace(`/?callbackUrl=${encodeURIComponent(location.pathname)}`);
        return;
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "전투 정보를 확인할 수 없습니다.");
      receive(data as EncounterView);
    },
    [url, receive, practice],
  );
  useEffect(() => {
    const ctrl = new AbortController();
    queueMicrotask(() => {
      if (!ctrl.signal.aborted) setMuted(loadSfxMuted());
    });
    void request(undefined, ctrl.signal).catch((e) => {
      if (!ctrl.signal.aborted) setError(e.message);
    });
    return () => ctrl.abort();
  }, [request]);
  useEffect(() => {
    if (!view) return;
    let timer = 0;
    const tick = (): void => {
      const current = performance.now() + offset.current;
      setNow(current);
      if (current < view.readyAt) timer = window.setTimeout(tick, 60);
      else if (view.winner === null && current < view.expiresAt)
        timer = window.setTimeout(tick, view.expiresAt - current + 20);
    };
    timer = window.setTimeout(tick, 60);
    return () => clearTimeout(timer);
  }, [view]);
  const issue = async (command: Command | "retreat"): Promise<void> => {
    if (!view || pending.current) return;
    pending.current = true;
    setBusy(true);
    setRetreat(false);
    setError("");
    try {
      const firingCatapult = view.teams[0][view.actor].kind === "mage" && command !== "guard" && command !== "retreat";
      playSfx(firingCatapult ? "siege" : COMMAND_SOUND[command]);
      await request({ turn: view.turn, command, target });
      if ((!practice || drill) && command !== "retreat") milestone(drill ? "drill_command" : "command");
    } catch (e) {
      setError(e instanceof Error ? e.message : "연결을 확인해 주세요.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const retry = (): void => {
    void request().catch((e) => setError(e.message));
  };
  const mapLink = (
    <a className="field-link" href="/map">
      지도로 돌아가기
    </a>
  );
  if (!view)
    return (
      <main className="field-shell field-loading">
        <Swords size={32} />
        <h1>{error || "전장을 여는 중…"}</h1>
        {error && (
          <>
            <button onClick={retry}>다시 불러오기</button>
            {mapLink}
          </>
        )}
      </main>
    );
  const lordTroops = view.teams[0].find((unit) => unit.kind === "lord")?.troops;
  const actor = view.teams[0][view.actor];
  const expired = view.winner === null && now >= view.expiresAt;
  const ready = !expired && now >= view.readyAt && view.winner === null;
  const ending = view.winner !== null && now >= view.readyAt;
  const chargeClock = view.time - Math.max(0, view.readyAt - now);
  const last = view.moves.at(-1);
  return (
    <main className="field-shell">
      <header className="field-title">
        <div className="field-title-icon">
          <Swords size={22} />
        </div>
        <div>
          <p>{practice ? "모의 전투" : view.castle ? "공성전" : view.tier ? "야생 토벌" : "영지 전투"}</p>
          <h1>{view.defenderName}</h1>
        </div>
        <button
          className="field-retreat field-sound"
          aria-label={muted ? "소리 켜기" : "소리 끄기"}
          onClick={() => {
            setSfxMuted(!muted);
            setMuted(!muted);
          }}
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
        {view.winner === null && !expired && (
          <button className="field-retreat" onClick={() => setRetreat(true)} disabled={busy}>
            <Flag size={15} />
            철수
          </button>
        )}
      </header>
      <div className="field-viewport">
        <FieldStage view={view} target={target} onTarget={setTarget} />
        <div className="field-enemies" aria-label="공격 대상">
          <Crosshair size={16} />
          {view.teams[1].map(
            (u, i) =>
              u.maxHp > 0 && (
                <button key={i} disabled={!u.alive} aria-pressed={i === target} onClick={() => setTarget(i)}>
                  {u.name}{" "}
                  <span>
                    {u.hp}/{u.maxHp}
                  </span>
                  <i style={{ width: `${(100 * u.hp) / u.maxHp}%` }} />
                </button>
              ),
          )}
        </div>
        {last && (
          <div className="field-log" role="status">
            {view.teams[last.side][last.actor].name} · {commandName(view.teams[last.side][last.actor].kind, last.command)}
            {last.damage > 0 ? ` · 피해 ${last.damage}` : ""}
          </div>
        )}
      </div>
      <section className="field-console">
        <div className="field-party">
          <h2>출전 부대</h2>
          {lordTroops && (
            <p className="text-xs text-amber-100" aria-label="영주 출전 병력">
              {TROOP_KINDS.filter((k) => lordTroops[k] > 0).map((k) => `${TROOP_LABEL[k]} ${lordTroops[k].toLocaleString("ko-KR")}명`).join(" · ")}
            </p>
          )}
          {view.teams[0].map(
            (u, i) =>
              u.maxHp > 0 && (
                <div
                  key={i}
                  className={`field-member ${i === view.actor && view.winner === null ? "acting" : ""} ${
                    !u.alive ? "fallen" : ""
                  }`}
                >
                  <div className="field-member-name">
                    <strong>{u.name}</strong>
                    <small>Lv.{u.level}{u.troops && ` · ${troopTotal(u.troops).toLocaleString("ko-KR")}명`}</small>
                  </div>
                  <div className="field-gauges">
                    {[
                      { key: "HP", text: `${u.hp}/${u.maxHp}`, pct: (100 * u.hp) / u.maxHp },
                      { key: u.kind === "mage" ? "탄약" : "MP", text: `${u.mp}/6`, pct: (100 * u.mp) / 6 },
                      {
                        key: "ATB",
                        text: undefined,
                        pct: u.alive ? 100 * (1 - (u.ready - chargeClock) / CHARGE_MS[u.kind]) : 0,
                      },
                      { key: "LIMIT", text: undefined, pct: u.limit },
                    ].map((g) => (
                      <div
                        key={g.key}
                        className="field-meter"
                        data-stat={g.key}
                        aria-label={`${g.key} ${g.text ?? Math.round(Math.max(0, Math.min(100, g.pct))) + "%"}`}
                      >
                        <span>{g.key}</span>
                        <i>
                          <b style={{ width: `${Math.max(0, Math.min(100, g.pct))}%` }} />
                        </i>
                        {g.text && <small>{g.text}</small>}
                      </div>
                    ))}
                  </div>
                </div>
              ),
          )}
        </div>
        <div className="field-orders">
          <h2>
            <Gauge size={15} />
            {view.winner !== null ? "전투 종료" : ready ? `${actor.name}의 명령` : "행동 게이지 충전 중"}
          </h2>
          {view.winner === null && view.turn <= 1 && view.tier === 1 && <p className="text-xs text-amber-100">게이지가 차면 공격을 눌러 멧돼지를 공격하세요.</p>}
          {view.winner === null && view.tier === 2 && actor.mp >= 3 && <p className="text-xs text-amber-100">아기곰에게는 {commandName(actor.kind, "magic")} 기술이 효과적입니다.</p>}
          <div className="field-command-grid">
            {commands.map(({ key, icon: Icon, detail }) => (
              <button
                key={key}
                disabled={
                  busy || !ready || (key === "magic" && actor.mp < 3) || (key === "limit" && actor.limit < 100)
                }
                onClick={() => void issue(key)}
              >
                {actor.kind === "mage" && key === "magic" ? <Crosshair size={19} /> : <Icon size={19} />}
                <span>
                  <strong>{commandName(actor.kind, key)}</strong>
                  <small>{actor.kind === "mage" ? detail.replace("MP", "탄약") : detail}</small>
                </span>
              </button>
            ))}
          </div>
          {error && (
            <div role="alert">
              {error} <button onClick={retry}>상태 다시 확인</button>
            </div>
          )}
        </div>
      </section>
      {ending ? (
        <GameResultPanel
          outcome={view.winner === 0 ? "victory" : view.winner === 1 ? "defeat" : "draw"}
          title={view.winner === 0 ? "전투 승리" : view.winner === 1 ? "전투 패배" : "무승부"}
          subject={view.defenderName}
          onDismiss={() => window.location.assign("/map")}
          actions={<>
            {nextAction && <a href={`/map?next=${nextAction}`}>
              {nextAction === "castle" ? "이 동네에 내 성 세우기" : "첫 채집 보내기"}
            </a>}
            {mapLink}
          </>}
        >
          {view.reward.map((item, i) => <p key={i}>{item}</p>)}
        </GameResultPanel>
      ) : (expired || retreat) && (
        <div className="field-scrim">
          <section className="field-result" role="dialog" aria-modal="true" aria-label={expired ? "전투 시간 만료" : "철수 확인"}>
            {expired ? <Swords size={36} /> : <Flag size={32} />}
            <h2>{expired ? "전투 시간 만료" : "철수하시겠습니까?"}</h2>
            {expired ? mapLink : (
              <>
                <p>{practice ? "현재 모의 전투를 종료합니다." : "철수하면 패배로 기록되고 선두 지휘관이 부상합니다."}</p>
                <div>
                  <button onClick={() => setRetreat(false)}>전투 계속</button>{" "}
                  <button onClick={() => void issue("retreat")}>철수 확정</button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
