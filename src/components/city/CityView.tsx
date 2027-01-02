"use client";

import { useCallback, useEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { BookOpen, BrickWall, Castle, Check, ChevronRight, Clock, FastForward, Flame, Footprints, Hammer, Heart, Lock, Pickaxe, ShieldHalf, Swords, Sailboat, Undo2, Users, Wheat, Wrench, type LucideIcon } from "lucide-react";

import {
  buildingDef,
  HARBOR_BOOST_PCT,
  SHIP_KINDS,
  SHIP_LABEL,
  shipCost,
  shipLimit,
  shipMs,
  type ShipJob,
  type ShipKind,
  buildJobLabel,
  TOWN_LABEL,
  buildingsOf,
  distanceM,
  tradeFor,
  tradeLoad,
  VOYAGE_BOOST_PCT,
  VOYAGE_PHASE_LABEL,
  voyageIncome,
  chiCost,
  chiLimit,
  chiMs,
  CITY_SIEGE_DURATION_MS,
  FORGE_ATK_PCT,
  KEEP_HP_PCT,
  TROOP_BUILDING_PCT,
  MAX_BUILDING_LEVEL,
  MAX_TECH_LEVEL,
  RESOURCE_KINDS,
  RESOURCE_LABEL,
  TECHS,
  TROOP_COST,
  TROOP_KINDS,
  TROOP_LABEL,
  LORD_TROOPS_PER_LEVEL,
  emptyTroops,
  gatherLoad,
  gatherParties,
  gatherPhase,
  isBuildingFortress,
  WORKER_PHASE_LABEL,
  multiplyCost,
  productionPerHour,
  repairCost,
  researchCost,
  researchMs,
  storageCap,
  trainBatchMax,
  armyStats,
  troopTotal,
  troopTrainMs,
  upgradeCost,
  upgradeMs,
  wallDamagePct,
  wallDefense,
  type BuildingKey,
  type CitySiege,
  type Cost,
  type ResourceKind,
  type TechKey,
  type LordReinforcement,
  type TroopCounts,
  type TroopKind,
  type Voyage,
} from "@/lib/city";

import { HARBOR_BY_KEY, HARBORS } from "@/lib/harbors";
import { harborFerries, type HarborFerries } from "@/lib/ferries";
import { townOf } from "@/lib/towns";
import { castleBurn, type CastleBurn } from "@/lib/castle-side";
import { cityTestTasks, type CityTestAction } from "@/lib/city-test-tasks";
import { BuildingIcon, ResourceIcon, TroopIcon, UiImage, UnitImage } from "@/components/city/CityIcons";
import { SiegeReport } from "@/components/city/siege-report";
import { SendWorkers } from "@/components/territory/worker-panel";
import { CloseButton, GameBar, GameButton, HelpTip, LevelBadge } from "@/components/ui/game-ui";
import { useBackClose } from "@/lib/back-close";
import { coverMap, mapPollingActive, pollActiveMap } from "@/lib/map-polling";
import { cityAction, cityTestAction, fetchCity, fmtNum, fmtRemain, whenLabel, lastCityView, lastHarborView, subscribeCityView, type CityViewData } from "@/components/city/city-client";
import type { CityPatrolMember, CitySceneFleet, CitySceneLot } from "@/components/city/CityScene3D";
import type { CityDistrict, CitySpotKey } from "@/components/city/city-scene-engine";

import "@/components/city/city-interface.css";

// three.js는 성 화면을 열 때만 불러온다
const CityScene3D = dynamic(() => import("@/components/city/CityScene3D"), {
  ssr: false,
  loading: () => <p className="absolute inset-0 grid place-items-center text-lg text-[#fff1d0]">성문을 여는 중…</p>,
});

const CITY_TABS = [
  ["buildings", "건물"],
  ["research", "연구"],
  ["troops", "병력"],
  ["workers", "일꾼"],
] as const satisfies ReadonlyArray<readonly [CityDistrict, string]>;

const DISTRICT_NAMES = { research: "학당", troops: "병력 배치", workers: "일꾼 막사" } as const;
const PANEL_CLASS = "city-sheet pointer-events-auto absolute inset-x-2 bottom-0 max-h-[66%] overflow-y-auto overscroll-contain p-3 md:inset-x-auto md:top-3 md:right-3 md:w-[min(30rem,44vw)] md:max-h-none [@media(max-height:500px)]:fixed [@media(max-height:500px)]:inset-x-auto [@media(max-height:500px)]:inset-y-2 [@media(max-height:500px)]:right-[max(0.5rem,env(safe-area-inset-right))] [@media(max-height:500px)]:z-20 [@media(max-height:500px)]:max-h-none [@media(max-height:500px)]:w-[min(30rem,60vw)]";
const TECH_ICON: Readonly<Record<TechKey, LucideIcon>> = { husbandry: Wheat, gathering: Pickaxe, marching: Footprints, drill: Swords, armor: ShieldHalf };

export type CityOffice = "keep" | "storehouse" | "gyeongdang" | "wall";

/** 군선에 태우고 내릴 부대 */
export interface CityCrewUnit {
  id: string;
  name: string;
  /** 타고 있는 군선의 항구 */
  ship: string | null;
  /** 지금 이 항구에서 타거나(뭍) 내릴(배) 수 있나 */
  ready: boolean;
}

interface CityViewProps {
  crew: CityCrewUnit[];
  /** 바다에 나간 이 항구의 군선 수 (빈 배 포함) */
  warshipsAway: number;
  onCrew: (unitId: string, mode: "board" | "land") => void;
  /** 점령한 항구의 내정을 열 때. 없으면 영주성 */
  townKey?: string;
  patrol: CityPatrolMember[];
  /** 열자마자 고를 건물이나 부두 */
  initialOffice?: CitySpotKey;
  offices: Record<CityOffice, ReactNode>;
  keepFooter: ReactNode;
  notice: string | null;
  recruitEndsAt: number | null;
  /** 부하 한 명을 기르는 시간 */
  recruitMs: number;
  recruits: { id: string; name: string; endsAt: number }[];
  onRecruitFinished: () => Promise<void>;
  onReinforce: (march: LordReinforcement) => void;
  open: boolean;
  onClose: () => void;
}

// 포털은 브라우저가 기존 페이지의 하이드레이션을 마친 뒤 연결한다.
const subscribeToDocument = (): (() => void) => () => undefined;
const clientDocument = (): boolean => true;
const serverDocument = (): boolean => false;

/** 서버 시각 기준 현재 */
const serverNow = (v: CityViewData | null): number => Date.now() - (v?.skew ?? 0);

/** 성 안 화면: 자원 막대, 건물 마당, 건설·연구·훈련·병력 배치·일꾼 */
export function CityView({ open, townKey, crew, warshipsAway, onCrew, patrol, onClose, onReinforce, initialOffice, offices, keepFooter, notice, recruitEndsAt, recruitMs, recruits, onRecruitFinished }: CityViewProps) {
  const hasDocument = useSyncExternalStore(subscribeToDocument, clientDocument, serverDocument);
  const town = townOf(townKey);
  const view = useSyncExternalStore(subscribeCityView, () => townKey ? lastHarborView(townKey) : lastCityView(), () => null);
  const [tab, setTab] = useState<CityDistrict>("buildings");
  const [selected, setSelected] = useState<CitySpotKey | null>(initialOffice ?? null);
  useBackClose(selected ? 1 : 0, () => setSelected(null));
  const [busy, setBusy] = useState(false);
  const [siegeReport, setSiegeReport] = useState<CitySiege | null>(null);
  const [testPanelOpen, setTestPanelOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [, setTick] = useState(0);

  const [ferries, setFerries] = useState<HarborFerries | null>(null);
  useEffect(() => {
    const site = HARBOR_BY_KEY.get(townKey ?? "");
    let alive = true;
    const show = (): void => {
      if (site && townKey) harborFerries(site, serverNow(lastHarborView(townKey)), 6).then((loaded) => { if (alive) setFerries(loaded); })
        .catch((error: unknown) => console.error("[ferries] 여객선 시간표를 불러오지 못했습니다", error));
      else setFerries(null);
    };
    show();
    const timer = window.setInterval(show, 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [townKey]);

  const selectBuilding = useCallback((key: CitySpotKey): void => {
    setTab("buildings");
    setSelected(key);
  }, []);

  const show = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2600);
  }, []);

  const reload = useCallback(async () => {
    const r = await fetchCity(townKey);
    if (r.ok) {
      setLoadError(null);
      if (r.view.events.length > 0) show(r.view.events.join(" · "));
    } else {
      setLoadError(r.message);
      show(r.message);
    }
  }, [show, townKey]);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => void reload(), 0);
    return () => window.clearTimeout(id);
  }, [open, reload]);

  // 1초마다 진행률, 끝난 작업이 있으면 다시 불러온다
  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => {
      setTick((t) => t + 1);
      if (!view || !mapPollingActive("input")) return;
      const now = serverNow(view);
      const s = view.state;
      const ends = [
        s.build?.endsAt,
        s.research?.endsAt,
        s.shipJob?.endsAt,
        ...TROOP_KINDS.map((k) => s.training[k]?.endsAt),
        ...s.gathers.map((g) => g.returnAt),
        ...(s.voyages ?? []).map((v) => v.returnAt),
      ].filter((x): x is number => typeof x === "number");
      if (ends.some((t) => t <= now && t > now - 1500)) void reload();
    }, 1000);
    return () => window.clearInterval(id);
  }, [open, view, reload]);

  useEffect(() => {
    if (!open || busy) return;
    return pollActiveMap(() => fetchCity(townKey), 15_000, false, "input");
  }, [open, busy, townKey]);

  // 성 관리 화면이 지도를 가리는 동안 지도 쪽 조회(부대·주변 플레이어·자원지 등)는 멈춘다.
  // 닫으면 멈췄던 조회가 한 번 새로 불러온다.
  useEffect(() => (open ? coverMap() : undefined), [open]);

  const act = async (body: Parameters<typeof cityAction>[0]): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    const r = await cityAction(body, townKey);
    setBusy(false);
    if (r.ok) {
      if (r.view.reinforcement) {
        onReinforce(r.view.reinforcement);
        onClose();
        return true;
      }
      if (r.view.events.length > 0) show(r.view.events.join(" · "));
      return true;
    }
    show(r.message);
    return false;
  };

  const testAction = async (action: CityTestAction): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await cityTestAction(action, townKey);
      if (!result.ok) { show(result.message); return; }
      if (action.type === "finishRecruit") {
        await onRecruitFinished();
        show("부하 육성이 완료되었습니다.");
      } else {
        show(result.view.events.join(" · "));
      }
    } finally {
      setBusy(false);
    }
  };

  if (!open || !hasDocument) return null;

  const now = serverNow(view);
  const s = view?.state ?? null;
  const testRows = s ? [
    ...cityTestTasks(s, now).map(({ id, label, endsAt }) => ({ id, label, endsAt, action: { type: "finishTask", id } as const })),
    ...recruits.map(({ id, name, endsAt }) => ({
      id: `recruit:${id}`, label: `경당 · ${name} 육성`, endsAt, action: { type: "finishRecruit", id, endsAt } as const,
    })),
  ].sort((a, b) => a.endsAt - b.endsAt) : [];
  const siege = s?.siege;
  const activeSiege = siege && !siege.conquered && siege.castleKey === view?.home?.castleKey &&
    now - siege.at < CITY_SIEGE_DURATION_MS ? siege : null;
  const damage = view?.damage ?? null;
  const damagePct = damage ? wallDamagePct(damage) : 0;
  const fighting = !!activeSiege && !activeSiege.repaired;
  // 지도의 불길과 같은 기준. 수리할 때까지 꺼지지 않는다.
  const burn = Math.max(fighting ? 1 : 0, damage ? castleBurn(damage.gauge, damage.hp < damage.maxHp) : 0) as CastleBurn;
  const goldNow = view?.gold ?? 0;
  const cap = view?.storage ?? 0;
  const rates = s ? productionPerHour(s) : null;
  // 화면에서는 마지막 정산 뒤 생산분을 더해 보여 준다
  const liveRes = (k: ResourceKind): number => {
    if (!s || !rates) return 0;
    const h = Math.max(0, now - s.settledAt) / 3600_000;
    if (k === "gold") return Math.min(Math.max(cap, goldNow), goldNow + Math.floor(s.goldAcc + rates.gold * h));
    return Math.min(Math.max(cap, s.res[k]), s.res[k] + (s.res[k] < cap ? rates[k] * h : 0));
  };
  const affordable = (cost: Cost): boolean => RESOURCE_KINDS.every((k) => (cost[k] ?? 0) <= liveRes(k) + 1e-6);

  const costLine = (cost: Cost, ms?: number): ReactElement => (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-base tabular-nums">
      {RESOURCE_KINDS.filter((k) => (cost[k] ?? 0) > 0).map((k) => (
        <span key={k} className={`inline-flex items-center ${(cost[k] ?? 0) > liveRes(k) ? "gx-lack" : ""}`}>
          <ResourceIcon kind={k} size={28} /><span className="sr-only">{RESOURCE_LABEL[k]} </span>
          {fmtNum(cost[k] ?? 0)}
        </span>
      ))}
      {ms !== undefined ? <span className="inline-flex items-center gap-0.5 text-sm text-[#7a5a34]"><Clock aria-label="걸리는 시간" size={18} />{fmtRemain(ms)}</span> : null}
    </span>
  );

  const progress = (start: number, end: number): number => Math.max(0, Math.min(100, ((now - start) / Math.max(1, end - start)) * 100));

  const producing = (kind: ResourceKind): boolean =>
    (rates?.[kind] ?? 0) > 0 && liveRes(kind) < cap;

  const sceneLots: CitySceneLot[] = s
    ? buildingsOf(town).map((b) => {
        const build = s.build?.key === b.key ? s.build : null;
        const train = b.trains ? s.training[b.trains] : undefined;
        const research = b.key === "academy" && s.research && s.research.endsAt > now ? s.research : null;
        const training = !!train && train.endsAt > now;
        const operating = training || !!research || (b.produces ? producing(b.produces) : false) ||
          (!!townKey && (b.key === "sawmill" || b.key === "quarry") && !!s.voyages?.some((v) => v.ship === (b.key === "sawmill" ? "fishing" : "trade"))) ||
          (b.key === "camp" && (townKey ? !!s.shipJob : s.gathers.some((g) => g.returnAt > now))) ||
          (b.key === "storehouse" && (["stone", "wood", "iron"] as const).some(producing)) ||
          (b.key === "keep" && !townKey && Object.values(s.assigned).some((troops) => troopTotal(troops) > 0));
        const job = build ?? research ?? (b.key === "camp" ? s.shipJob : null) ?? (training ? train : null);
        return {
          key: b.key,
          name: b.name,
          level: s.buildings[b.key],
          chi: b.key === "wall" ? s.chi : undefined,
          building: !!build,
          training: !build && training,
          researching: !build && !!research,
          operating: operating && s.buildings[b.key] > 0,
          progress: job ? progress(job.startedAt, job.endsAt) : 0,
          remain: job ? fmtRemain(job.endsAt - now) : null,
        };
      })
    : [];

  if (s) {
    const recruiting = recruitEndsAt !== null && recruitEndsAt > now;
    sceneLots.push({ key: "gyeongdang", name: "경당", level: 1, building: false, researching: false,
      training: recruiting, operating: recruiting,
      progress: recruiting ? progress(recruitEndsAt - recruitMs, recruitEndsAt) : 0,
      remain: recruiting ? fmtRemain(recruitEndsAt - now) : null });
  }
  // 바다에 나간 배를 뺀 나머지가 항구에 머문다. 자원을 기다리는 무역선도 항구에 있다 (지도와 같게)
  const docked = (ship: ShipKind): number => (s?.ships?.[ship] ?? 0) - (ship === "war"
    ? warshipsAway : (s?.voyages ?? []).filter((v) => v.ship === ship && !v.waitUntil).length);
  const fleet: CitySceneFleet[] = s?.ships
    ? SHIP_KINDS.map((ship) => ({ key: `ship-${ship}` as const, name: `${SHIP_LABEL[ship]} 부두`, docked: Math.max(0, docked(ship)), owned: s.ships?.[ship] ?? 0 })) : [];
  if (s?.ships && ferries) fleet.push({ key: "ship-ferry", name: "여객선 부두", docked: ferries.docked, owned: ferries.ships });
  const selectedShip = SHIP_KINDS.find((ship) => selected === `ship-${ship}`);
  const shipCard = (ship: ShipKind, action?: ReactNode): ReactElement | null => s?.ships ? (
    <ShipCard key={ship} ship={ship} owned={s.ships[ship]} docked={Math.max(0, docked(ship))} level={s.buildings.camp} job={s.shipJob ?? null}
      now={now} busy={busy} affordable={affordable} costLine={costLine} progress={progress} onBuild={() => void act({ type: "ship", ship })} action={action} />
  ) : null;
  const shortcuts = [["keep", townKey ? "관아" : "본관"], ["gyeongdang", "경당"], ["storehouse", "창고"], ["wall", "성벽"]] as const;
  return createPortal(
    <div data-city-interface className="fixed inset-0 z-[3800] isolate flex flex-col overflow-hidden text-[#43290f]" role="dialog" aria-label={town ? TOWN_LABEL[town] : "영주성"}>
      {s ? (
        <CityScene3D
          key={townKey ?? "home"}
          town={town}
          place={view?.place}
          lots={sceneLots}
          fleet={fleet}
          patrol={patrol}
          district={tab}
          siege={{ fighting, burn, wallLevel: s.buildings.wall }}
          selected={selected}
          onSelect={selectBuilding}
        />
      ) : null}
      <header data-city-blocker className="gx-panel-dark relative z-10 mx-2 mt-[max(0.4rem,env(safe-area-inset-top))] shrink-0 px-2 pt-1.5 pb-2 sm:mx-auto sm:w-[36rem]">
        <div className="flex items-center gap-2">
          <BuildingIcon kind="keep" level={s?.buildings.keep} town={town} size={56} className="-my-1.5" />
          <h2 className="min-w-0 flex-1 truncate text-xl">{view?.home?.name ?? (town ? TOWN_LABEL[town] : "영주성")}</h2>
          <LevelBadge level={s?.buildings.keep ?? 1} />
          <CloseButton onClick={onClose} label="지도로 돌아가기" className="ml-0" />
        </div>
        <dl aria-label="성 자원" className="mt-1.5 grid grid-cols-5 gap-1">
          {RESOURCE_KINDS.map((k) => {
            const full = liveRes(k) >= cap;
            return (
              <div key={k} className="min-w-0 text-center" title={`${RESOURCE_LABEL[k]} · 저장 한도 ${fmtNum(cap)}`}>
                <dt className="sr-only">{RESOURCE_LABEL[k]}</dt>
                <dd>
                  <span className="flex flex-col items-center sm:flex-row">
                    <ResourceIcon kind={k} size={34} className="relative z-10 -my-0.5 shrink-0 sm:-mr-2.5" />
                    <GameBar value={s ? liveRes(k) / cap * 100 : 0} tone={full ? "red" : k === "gold" ? "gold" : "green"}
                      label={`${RESOURCE_LABEL[k]} 저장량, 한도 ${fmtNum(cap)}`} className="h-[26px] w-full min-w-0 shrink-0 sm:w-auto sm:flex-1">{fmtNum(liveRes(k))}</GameBar>
                  </span>
                  <span className="text-[13px] leading-none whitespace-nowrap text-[#c8ee93]">{full ? <span className="text-[#ff9d86]">가득 참</span> : k === "food" ? "사냥·조업" : town === "harbor" ? "무역" : `+${fmtNum(rates?.[k] ?? 0)}/시간`}</span>
                </dd>
              </div>
            );
          })}
        </dl>
      </header>

      {siegeReport ? <SiegeReport siege={siegeReport} onClose={() => setSiegeReport(null)} /> : null}
      <main className="pointer-events-none relative min-h-0 flex-1">
        {!view || !s ? (
          <div className="grid h-full place-content-center justify-items-center gap-3 text-lg text-[#fff1d0]">
            <UnitImage kind="builder" size={110} className="gx-bob" />
            <p role="status">{loadError ?? "성문을 여는 중…"}</p>
            {loadError ? <GameButton className="pointer-events-auto" onClick={() => void reload()}>다시 시도</GameButton> : null}
          </div>
        ) : (
          <>
            <div aria-live="polite" className="absolute top-2 left-2 flex w-[min(21rem,calc(100%_-_1rem))] flex-col gap-2">
              {activeSiege ? (
                <button type="button" disabled={activeSiege.defended === null} onClick={() => setSiegeReport(activeSiege)}
                  className="gx-panel-dark gx-alert pointer-events-auto flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left">
                  <Swords aria-hidden="true" size={30} className="shrink-0 text-[#ff8f73]" />
                  <span className="min-w-0 flex-1 text-base">
                    {activeSiege.by}님의 공격!
                    {activeSiege.defended !== null ? <span className={`block text-sm ${activeSiege.defended ? "text-[#c8ee93]" : "text-[#ff9d86]"}`}>{activeSiege.defended ? "막아냈습니다" : "전투에서 졌습니다"}</span> : null}
                  </span>
                  {activeSiege.defended !== null ? <ChevronRight aria-label="전투 결과 보기" size={26} className="shrink-0" /> : null}
                </button>
              ) : null}
              {damagePct > 0 && !selected ? (
                <button type="button" onClick={() => selectBuilding("wall")} aria-label={`성벽 피해 ${damagePct}%, 수리하러 가기`}
                  className="gx-panel-dark pointer-events-auto flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left">
                  <Flame aria-hidden="true" size={30} className="gx-bob shrink-0 text-[#ff9b3d]" />
                  <span className="min-w-0 flex-1 text-base">성이 불타고 있습니다</span>
                  <span className="gx-pill px-2.5"><Hammer aria-hidden="true" size={18} />수리</span>
                </button>
              ) : null}
              {tab === "buildings" && s.build ? (
                <div className="gx-panel-dark flex items-center gap-2 py-1.5 pr-3 pl-1.5">
                  <UnitImage kind="builder" size={46} className="gx-bob" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{buildJobLabel(s.build, town)}</p>
                    <GameBar value={progress(s.build.startedAt, s.build.endsAt)} label="공사 진행률" tone="gold" busy>{fmtRemain(s.build.endsAt - now)}</GameBar>
                  </div>
                </div>
              ) : null}
            </div>
            {tab === "buildings" && !selected ? (
              <nav aria-label="주요 건물" data-city-blocker className="pointer-events-auto absolute right-2 bottom-2 grid gap-2.5">
                {shortcuts.map(([key, label]) => (
                  <button key={key} type="button" aria-label={label} onClick={() => selectBuilding(key)} className="relative grid justify-items-center active:scale-90">
                    <span className="gx-round"><BuildingIcon kind={key} level={key === "gyeongdang" ? 1 : s.buildings[key]} size={50} /></span>
                    <span aria-hidden="true" className="gx-round-label">{label}</span>
                  </button>
                ))}
              </nav>
            ) : null}
            {tab === "buildings" && selected === "gyeongdang" && (
              <section aria-label="경당" data-city-surface="sheet" data-city-blocker data-city-scroll className={PANEL_CLASS}>
                <header className="gx-title">
                  <span className="gx-slot size-[4.5rem]"><BuildingIcon kind="gyeongdang" size={68} /></span>
                  <h2>경당</h2>
                  <HelpTip>부대를 지휘할 부하를 기르는 곳입니다.</HelpTip>
                  <CloseButton onClick={() => setSelected(null)} />
                </header>
                {offices.gyeongdang}
              </section>
            )}
            {tab === "buildings" && selectedShip && townKey ? (
              <section key={selectedShip} aria-label={`${SHIP_LABEL[selectedShip]} 부두`} data-city-surface="sheet" data-city-blocker data-city-scroll className={PANEL_CLASS}>
                <header className="gx-title">
                  <span className="gx-slot size-[4.5rem]"><UiImage src={SHIP_IMAGE[selectedShip]} size={66} /></span>
                  <h2>{SHIP_LABEL[selectedShip]} 부두</h2>
                  <HelpTip>{SHIP_HELP[selectedShip]}</HelpTip>
                  <CloseButton onClick={() => setSelected(null)} />
                </header>
                {selectedShip === "war" ? <Warships crew={crew} harborKey={townKey} docked={docked("war")} busy={busy} onCrew={onCrew} /> : (
                  <Voyages ship={selectedShip} harborKey={townKey} voyages={s.voyages ?? []} docked={docked(selectedShip)} buildings={s.buildings}
                    stock={liveRes} now={now} busy={busy} progress={progress} onSend={(body) => void act(body)} />
                )}
                {shipCard(selectedShip)}
              </section>
            ) : null}
            {tab === "buildings" && selected === "ship-ferry" && ferries ? (
              <section aria-label="여객선 부두" data-city-surface="sheet" data-city-blocker data-city-scroll className={PANEL_CLASS}>
                <header className="gx-title">
                  <span className="gx-slot size-[4.5rem]"><UiImage src="/ui/units/ship.webp" size={66} /></span>
                  <h2>여객선 부두</h2>
                  <HelpTip>시간표대로 다니는 여객선이 서는 곳입니다. 부대를 섬으로 보내면 여기서 배를 탑니다. 운임은 5금에 10km마다 1금을 더합니다.</HelpTip>
                  <CloseButton onClick={() => setSelected(null)} />
                </header>
                <div className="gx-card p-2.5 text-base">
                  <h3 className="text-[#7a5a34]">다음 배</h3>
                  <ul>
                    {ferries.next.map(({ name, stops, departAt }) => (
                      <li key={`${name}-${departAt}`} className="flex justify-between gap-2 py-1">
                        <span className="min-w-0">{stops.join(" · ")}<span className="block text-sm text-[#7a5a34]">{name}</span></span>
                        <span className="shrink-0">{whenLabel(departAt, now)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            ) : null}
            {tab === "buildings" && selected && !selectedShip && isBuildingSpot(selected) ? (
              <BuildingSheet
                key={selected}
                footer={selected === "keep" ? keepFooter : null}
                services={selected === "keep" || selected === "storehouse" || selected === "wall" ? offices[selected] : null}
                k={selected}
                ships={selected === "camp" && s.ships && s.buildings.camp > 0 ? SHIP_KINDS.map((ship) => shipCard(ship,
                  <GameButton size="sm" tone="blue" disabled={!s.ships?.[ship]} onClick={() => selectBuilding(`ship-${ship}`)}><Sailboat aria-hidden="true" size={20} />{ship === "war" ? "부대 태우기" : "보내기"}</GameButton>)) : null}
                view={view}
                now={now}
                busy={busy}
                affordable={affordable}
                costLine={costLine}
                progress={progress}
                onClose={() => setSelected(null)}
                onUpgrade={() => void act({ type: "upgrade", building: selected })}
                onRepair={() => void act({ type: "repair" })}
                onBuildChi={() => void act({ type: "chi" })}
                onGoTo={(key, why) => {
                  selectBuilding(key);
                  show(why);
                }}
                onTrain={(troop, count) => void act({ type: "train", troop, count })}
                onResearch={() => {
                  setTab("research");
                  setSelected(null);
                }}
              />
            ) : null}
            {tab !== "buildings" ? (
              <section key={tab} aria-label={DISTRICT_NAMES[tab]} data-city-surface="sheet" data-city-blocker data-city-scroll className={PANEL_CLASS}>
                <header className="gx-title">
                  <h2>{DISTRICT_NAMES[tab]}</h2>
                  {tab === "research" ? <LevelBadge level={s.buildings.academy} /> : null}
                  {tab === "workers" ? <span className="gx-pill"><UnitImage kind="farmer" size={34} />{s.gathers.length}/{gatherParties(s.buildings.camp)}</span> : null}
                  <HelpTip>
                    {tab === "research" ? "한 번에 하나씩 연구합니다. 기술은 학당 레벨까지 올릴 수 있습니다." :
                      tab === "troops" ? `영주는 레벨마다 ${LORD_TROOPS_PER_LEVEL}명을 거느립니다. 전투에서 입은 피해만큼 병력을 잃습니다.` :
                      `지도에서 자원지를 눌러 일꾼을 보냅니다. 성에서 4km 안, 길이 이어진 곳만 갈 수 있습니다. 한 번에 ${fmtNum(gatherLoad(s.buildings.camp))}까지 나릅니다.`}
                  </HelpTip>
                  <CloseButton onClick={() => setTab("buildings")} />
                </header>
                {tab === "research" ? (
                  <div className="gx-stagger grid gap-2">
                    {TECHS.map((t) => {
                      const lv = s.tech[t.key];
                      const maxed = lv >= MAX_TECH_LEVEL;
                      const cost = researchCost(t.key, lv);
                      const blocked = lv + 1 > s.buildings.academy;
                      const job = s.research?.key === t.key ? s.research : null;
                      const Icon = TECH_ICON[t.key];
                      return (
                        <div key={t.key} className="gx-card flex items-center gap-3 p-2">
                          <span className="gx-slot relative size-16 text-[#8a5a1c]">
                            <Icon aria-hidden="true" size={38} strokeWidth={2.2} />
                            <LevelBadge level={lv} className="absolute -right-2 -bottom-2" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-base" title={t.desc}>{t.name}</p>
                            <p className="text-sm text-[#7a5a34]">
                              {t.desc} {lv * t.perLevel}%{maxed ? "" : <span className="gx-up"> ➜ {(lv + 1) * t.perLevel}%</span>}
                            </p>
                            {job ? (
                              <GameBar value={progress(job.startedAt, job.endsAt)} label="연구 진행률" tone="blue" busy className="mt-1">{fmtRemain(job.endsAt - now)}</GameBar>
                            ) : maxed ? null : costLine(cost, researchMs(t.key, lv))}
                          </div>
                          {job ? null : maxed ? <span className="gx-pill px-2.5">최고</span> : (
                            <GameButton size="sm" disabled={busy || !!s.research || blocked || !affordable(cost)}
                              onClick={() => void act({ type: "research", tech: t.key as TechKey })}
                              aria-label={blocked ? `${t.name}: 학당 레벨 ${lv + 1} 필요` : `${t.name} 연구`}>
                              {blocked ? <><Lock aria-hidden="true" size={18} />Lv.{lv + 1}</> : <><BookOpen aria-hidden="true" size={20} />연구</>}
                            </GameButton>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : tab === "troops" ? (
                  <>
                    <div className="gx-card mb-2 p-2.5">
                      <p className="mb-1.5 text-base">병사는 건물에서 훈련합니다</p>
                      <div className="flex flex-wrap gap-2">
                        {buildingsOf(town).filter((b) => b.trains).map((b) => (
                          <GameButton key={b.key} size="sm" tone="paper" onClick={() => selectBuilding(b.key)}>{b.name}</GameButton>
                        ))}
                      </div>
                    </div>
                    <TroopsTab view={view} busy={busy} onAssign={(id, troops) => act({ type: "assign", commanderId: id, troops })} />
                  </>
                ) : <><SendWorkers view={view} />{s.gathers.length === 0 ? (
                  <div className="grid justify-items-center gap-1 py-3 text-base text-[#7a5a34]">
                    <UnitImage kind="farmer" size={92} className="gx-bob" />모두 성에서 쉬는 중
                  </div>
                ) : (
                  <div className="gx-stagger grid gap-2">
                    {s.gathers.map((g) => {
                      const ph = gatherPhase(g, now);
                      const label = WORKER_PHASE_LABEL[ph.phase];
                      const until = ph.phase === "going" ? g.arriveAt : ph.phase === "gathering" || ph.phase === "building" ? g.doneAt : g.returnAt;
                      return (
                        <div key={g.id} className="gx-card flex items-center gap-3 p-2">
                          <span className="gx-slot size-14"><UnitImage kind={g.order === "build" ? "builder" : g.kind === "wood" ? "woodcutter" : g.kind === "stone" ? "stonemason" : "farmer"} size={52} /></span>
                          <div className="min-w-0 flex-1">
                            <p className="flex items-center gap-1 text-base">
                              {g.order && !g.amount ? "일꾼 부대" : <><ResourceIcon kind={g.kind} size={30} /><span className="sr-only">{RESOURCE_LABEL[g.kind]}</span>{fmtNum(g.amount)}</>}
                              <span className="ml-auto text-sm text-[#7a5a34]">{label}</span>
                            </p>
                            {ph.phase !== "waiting" && (
                              <GameBar value={progress(g.startedAt, g.order === "move" && ph.phase === "going" ? g.arriveAt : g.returnAt)} label="일꾼 일정 진행률" busy>{fmtRemain(until - now)}</GameBar>
                            )}
                          </div>
                          {ph.phase !== "returning" && !isBuildingFortress(g, now) ? (
                            <GameButton size="sm" tone="paper" disabled={busy} onClick={() => void act({ type: "recall", gatherId: g.id })}>
                              <Undo2 aria-hidden="true" size={20} />귀환
                            </GameButton>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}</>}
              </section>
            ) : null}
          </>
        )}
      </main>

      {/* 연구·병력 배치·일꾼은 영주성에서 한다 */}
      {townKey ? null : <nav aria-label="성 내부" data-city-blocker className="gx-dock relative z-10 mx-2 mt-5 mb-[max(0.5rem,env(safe-area-inset-bottom))] shrink-0 sm:mx-auto sm:w-[30rem]">
        {CITY_TABS.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={tab === key}
            onClick={() => {
              setTab(key);
              setSelected(null);
            }}>
            {key === "buildings" ? <BuildingIcon kind="keep" level={s?.buildings.keep} size={60} /> :
              <UnitImage kind={key === "research" ? "scholar" : key === "troops" ? "soldier" : "farmer"} size={60} />}
            {label}
          </button>
        ))}
      </nav>}

      {view?.home && (
        <aside aria-label="성내 테스트 도구" className="absolute bottom-[calc(env(safe-area-inset-bottom)+6.6rem)] left-2 z-10 [@media(max-height:500px)]:bottom-[calc(env(safe-area-inset-bottom)+0.5rem)]">
          {testPanelOpen ? (
            <div id="city-test-jobs" data-city-blocker className="gx-panel w-[min(21rem,calc(100vw_-_1rem))] p-3">
              <div className="gx-title"><h3>테스트 작업</h3><CloseButton onClick={() => setTestPanelOpen(false)} /></div>
              <GameButton tone="gold" size="sm" className="w-full" disabled={busy} onClick={() => void testAction({ type: "grantResources" })}>모든 자원 최대로</GameButton>
              {testRows.length ? <ul className="mt-2 grid max-h-[30dvh] gap-1.5 overflow-y-auto overscroll-contain">
                {testRows.map((row) => (
                  <li key={row.id} className="gx-card flex items-center justify-between gap-2 px-2.5 py-1">
                    <div className="min-w-0 text-sm"><p className="truncate">{row.label}</p><p className="text-[#7a5a34]">{fmtRemain(row.endsAt - now)}</p></div>
                    <GameButton size="sm" tone="blue" disabled={busy} aria-label={`${row.label} 즉시 완료`} onClick={() => void testAction(row.action)}><FastForward aria-hidden="true" size={22} /></GameButton>
                  </li>
                ))}
              </ul> : null}
            </div>
          ) : !selected && tab === "buildings" ? (
            <button type="button" aria-label={`테스트 작업 ${testRows.length}건`} aria-expanded={false} onClick={() => setTestPanelOpen(true)} className="gx-round">
              <Wrench aria-hidden="true" size={26} />
              {testRows.length ? <span className="absolute -top-1 -right-1 grid size-6 place-items-center rounded-full bg-[#dc4632] text-sm">{testRows.length}</span> : null}
            </button>
          ) : null}
        </aside>
      )}
      {notice || toast ? (
        <div className="pointer-events-none absolute inset-x-4 top-1/3 z-20 grid place-items-center">
          <div role="status" className="gx-toast">{notice || toast}</div>
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

const isBuildingSpot = (key: CitySpotKey): key is BuildingKey => key !== "gyeongdang" && !key.startsWith("ship-");

export const SHIP_IMAGE: Readonly<Record<ShipKind, string>> = { fishing: "/ui/units/fishing.webp", trade: "/ui/units/trade.webp", war: "/ui/units/warship.webp" };
const SHIP_HELP: Readonly<Record<ShipKind, string>> = {
  fishing: "바다에 나가 식량을 잡아 옵니다. 그만 보낼 때까지 조업을 되풀이합니다. 일꾼 부대 수만큼 만들 수 있습니다.",
  trade: "자원을 싣고 다른 항구에 가서 원하는 자원으로 바꿔 옵니다. 먼 항구일수록 많이 받습니다. 그만 보낼 때까지 같은 양을 되풀이해 바꾸며, 줄 자원이 모자라거나 받을 자원의 창고가 가득 차면 항구에서 기다립니다. 돌아왔을 때 창고 한도를 넘는 자원은 버려집니다.",
  war: "한 척에 부대 하나를 태웁니다. 탄 부대는 지도에서 바다로 움직이며 다른 군선과 항구를 공격합니다. 해상전에서 대포병은 배를 가라앉히고, 보병은 건너가 배를 빼앗습니다. 아무 항구 앞바다나 도로가 가까운 바닷가에서 내릴 수 있습니다. 바다에 둔 빈 배는 다른 영주의 군선이 싸우지 않고 빼앗거나 가라앉힙니다.",
};

/** 배 한 종류: 가진 수와 새로 만들기 */
function ShipCard({ ship, owned, docked, level, job, now, busy, affordable, costLine, progress, onBuild, action }: {
  ship: ShipKind;
  owned: number;
  docked: number;
  level: number;
  job: ShipJob | null;
  now: number;
  busy: boolean;
  affordable: (c: Cost) => boolean;
  costLine: (c: Cost, ms?: number) => ReactElement;
  progress: (a: number, b: number) => number;
  onBuild: () => void;
  action?: ReactNode;
}): ReactElement {
  const limit = shipLimit(ship, level);
  const price = shipCost(ship, owned);
  const making = job?.kind === ship ? job : null;
  return (
    <div className="gx-card mb-2 p-2.5">
      <div className="flex items-center gap-3">
        <span className="gx-slot size-16"><UiImage src={SHIP_IMAGE[ship]} size={60} /></span>
        <div className="min-w-0 flex-1">
          <p className="text-base">{SHIP_LABEL[ship]} <strong className="text-xl font-normal tabular-nums">{owned}/{limit}척</strong></p>
          <p className="text-sm text-[#7a5a34]">항구에 {docked}척</p>
        </div>
        {action}
      </div>
      {making ? (
        <GameBar value={progress(making.startedAt, making.endsAt)} label={`${SHIP_LABEL[ship]} 제조 진행률`} tone="blue" busy className="mt-1.5">{fmtRemain(making.endsAt - now)}</GameBar>
      ) : owned < limit ? (
        <div className="mt-1.5 flex items-center justify-between gap-2">
          {costLine(price, shipMs(ship, owned))}
          <GameButton className="shrink-0" disabled={busy || !!job || !affordable(price)} onClick={onBuild} aria-label={`${SHIP_LABEL[ship]} 만들기`}>
            <Hammer aria-hidden="true" size={22} />{job ? "제조 중" : "만들기"}
          </GameButton>
        </div>
      ) : <p className="mt-1.5 text-sm text-[#7a5a34]">조선소를 올리면 더 만들 수 있습니다.</p>}
    </div>
  );
}

/** 어선·무역선 보내기와 바다에 나간 배 */
function Voyages({ ship, harborKey, voyages, docked, buildings, stock, now, busy, progress, onSend }: {
  ship: Voyage["ship"];
  harborKey: string;
  voyages: Voyage[];
  docked: number;
  buildings: CityViewData["state"]["buildings"];
  stock: (kind: ResourceKind) => number;
  now: number;
  busy: boolean;
  progress: (a: number, b: number) => number;
  onSend: (body: Parameters<typeof cityAction>[0]) => void;
}): ReactElement {
  const [goods, setGoods] = useState<ResourceKind>("wood");
  const [wanted, setWanted] = useState<ResourceKind>("gold");
  const resource = ship === "fishing" ? "food" : goods;
  const [ports] = useState(() => {
    const here = HARBOR_BY_KEY.get(harborKey);
    return here ? HARBORS.filter((h) => h.key !== harborKey && h.berth).map((h) => ({ key: h.key, name: h.name, away: distanceM(here, h) })).sort((a, b) => a.away - b.away) : [];
  });
  const [to, setTo] = useState(ports[0]?.key ?? "");
  const load = (kind: ResourceKind): number => ship === "fishing" ? voyageIncome(ship, gatherLoad(buildings.camp), buildings) : Math.min(tradeLoad(buildings.camp), Math.floor(stock(kind)));
  // 팔 자원과 같은 자원은 받을 수 없으니 금으로 되돌린다
  const want = wanted === resource ? "gold" : wanted;
  const income = (kind: ResourceKind, away: number): number => voyageIncome("trade", tradeFor(resource, load(resource), kind, away), buildings);
  // 자원을 기다리는 배는 항구에 있어도 이미 맡은 일이 있다
  const idle = docked - voyages.filter((v) => v.ship === ship && v.waitUntil).length;
  const away = ports.find((port) => port.key === to)?.away ?? 0;
  const pick = (kind: ResourceKind, amount: number, on: boolean, onPick: () => void): ReactElement => (
    <button key={kind} type="button" aria-pressed={on} aria-label={`${RESOURCE_LABEL[kind]} ${fmtNum(amount)}`} data-on={on}
      onClick={onPick} className={`gx-card grid min-w-0 flex-1 justify-items-center p-1 text-base tabular-nums ${on ? "outline-3 outline-[#e38a10]" : ""}`}>
      <ResourceIcon kind={kind} size={38} />{fmtNum(amount)}
    </button>
  );
  return (
    <>
      <div className="gx-card mb-2 p-2.5">
        {ship === "trade" ? <p className="mb-1 text-base">줄 자원</p> : null}
        <div role="group" aria-label={ship === "fishing" ? "잡아 올 식량" : "줄 자원"} className="flex gap-2">
          {RESOURCE_KINDS.filter((kind) => ship === "fishing" ? kind === "food" : kind !== "gold").map((kind) => pick(kind, load(kind), resource === kind, () => setGoods(kind)))}
        </div>
        {ship === "trade" ? (<>
          <p className="mt-2 mb-1 text-base">받을 자원</p>
          <div role="group" aria-label="받을 자원" className="flex gap-2">
            {RESOURCE_KINDS.filter((kind) => kind !== resource).map((kind) => pick(kind, income(kind, away), want === kind, () => setWanted(kind)))}
          </div>
          <label className="mt-2 block text-base">
            <span className="sr-only">거래할 항구</span>
            <select value={to} onChange={(e) => setTo(e.target.value)} className="min-h-11 w-full rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-3 text-base">
              {ports.map((port) => <option key={port.key} value={port.key}>{port.name} · {Math.round(port.away / 1000)}km · {RESOURCE_LABEL[want]} {fmtNum(income(want, port.away))} 이상</option>)}
            </select>
          </label>
        </>) : null}
        <GameButton shine className="mt-2 w-full" disabled={busy || idle < 1 || load(resource) < 1}
          onClick={() => onSend(ship === "fishing" ? { type: "voyage", ship } : { type: "voyage", ship, resource, want, to })}>
          <Sailboat aria-hidden="true" size={24} />{idle < 1 ? (docked < 1 ? "항구에 배가 없습니다" : "쉬는 배가 없습니다") : ship === "fishing" ? "조업 보내기" : "바꾸러 보내기"}
        </GameButton>
      </div>
      <p className="mb-2 px-1 text-sm text-[#7a5a34]">한 번 보낸 배는 「그만 보내기」를 누를 때까지 같은 일을 되풀이합니다.</p>
      {voyages.filter((v) => v.ship === ship).map((v) => {
        const status = !v.waitUntil ? `${v.to ? `${v.to} · ` : ""}${VOYAGE_PHASE_LABEL[ship][gatherPhase(v, now).phase]}`
          : v.sold && stock(v.sold.kind) < v.sold.amount ? `${RESOURCE_LABEL[v.sold.kind]} ${fmtNum(v.sold.amount)} 모으는 중` : "창고 자리를 기다리는 중";
        return (
          <div key={v.id} className="gx-card mb-2 flex items-center gap-3 p-2">
            <span className="gx-slot size-14"><UiImage src={SHIP_IMAGE[ship]} size={50} /></span>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1 text-base">
                <ResourceIcon kind={v.kind} size={30} /><span className="sr-only">{RESOURCE_LABEL[v.kind]}</span>{fmtNum(v.amount)}
                <span className="ml-auto truncate text-sm text-[#7a5a34]">{status}</span>
              </p>
              {v.waitUntil ? null : <GameBar value={progress(v.startedAt, v.returnAt)} label="항해 진행률" tone="blue" busy>{fmtRemain(v.returnAt - now)}</GameBar>}
            </div>
            <GameButton size="sm" tone={v.once ? "green" : "red"} disabled={busy} onClick={() => onSend({ type: "voyageRepeat", id: v.id, on: !!v.once })}>
              {v.once ? "계속 보내기" : "그만 보내기"}
            </GameButton>
          </div>
        );
      })}
    </>
  );
}

/** 군선에 부대 태우기. 한 척에 부대 하나. */
export function Warships({ crew, harborKey, docked, busy, onCrew }: {
  crew: CityCrewUnit[];
  harborKey: string;
  docked: number;
  busy: boolean;
  onCrew: CityViewProps["onCrew"];
}): ReactElement {
  const listed = crew.filter((unit) => unit.ship === harborKey || unit.ready);
  return (
    <div className="mb-2 grid gap-2">
      {listed.map((unit) => (
        <div key={unit.id} className="gx-card flex items-center gap-2 p-2">
          <UnitImage kind="soldier" size={44} />
          <p className="min-w-0 flex-1 truncate text-base">{unit.name}<span className="block text-sm text-[#7a5a34]">{unit.ship ? (unit.ready ? "군선에 탐 · 항구 앞" : "군선에 타고 바다에 있음") : "항구에서 대기"}</span></p>
          {unit.ship && !unit.ready ? null : (
            <GameButton size="sm" tone={unit.ship ? "paper" : "blue"} disabled={busy || (!unit.ship && docked < 1)} onClick={() => onCrew(unit.id, unit.ship ? "land" : "board")}>
              <Sailboat aria-hidden="true" size={20} />{unit.ship ? "내리기" : "태우기"}
            </GameButton>
          )}
        </div>
      ))}
      {listed.some((unit) => !unit.ship) ? null : <p className="gx-card p-2.5 text-base text-[#7a5a34]">태울 부대가 없습니다. 부대를 이 항구로 보내거나 주둔시켜 주세요.</p>}
    </div>
  );
}

/** 건물 효과 한 줄: 이름과 값 */
type Effect = readonly [label: string, value: string];

function BuildingSheet({
  services,
  footer,
  ships,
  k,
  view,
  now,
  busy,
  affordable,
  costLine,
  progress,
  onClose,
  onUpgrade,
  onBuildChi,
  onRepair,
  onGoTo,
  onTrain,
  onResearch,
}: {
  services: ReactNode;
  footer: ReactNode;
  /** 조선소에서 만드는 배 */
  ships: ReactNode;
  k: BuildingKey;
  view: CityViewData;
  now: number;
  busy: boolean;
  affordable: (c: Cost) => boolean;
  costLine: (c: Cost, ms?: number) => ReactElement;
  progress: (a: number, b: number) => number;
  onClose: () => void;
  onUpgrade: () => void;
  onBuildChi: () => void;
  onRepair: () => void;
  /** 다른 건물 업그레이드가 먼저 필요할 때 그 건물로 이동 */
  onGoTo: (key: BuildingKey, why: string) => void;
  onTrain: (troop: TroopKind, count: number) => void;
  onResearch: () => void;
}) {
  const s = view.state;
  const town = s.town;
  const def = buildingDef(k, town);
  const keepName = buildingDef("keep", town).name;
  const lv = s.buildings[k];
  const maxed = lv >= MAX_BUILDING_LEVEL;
  const chiMax = chiLimit(s.buildings.wall);
  const cost = upgradeCost(k, lv);
  const keepBlock = k !== "keep" && lv + 1 > s.buildings.keep;
  const [count, setCount] = useState(10);
  const effects = (level: number): Effect[] => {
    const at = { ...s, buildings: { ...s.buildings, [k]: level } };
    if (def.produces) {
      const made: Effect = [`시간당 ${RESOURCE_LABEL[def.produces]}`, `+${fmtNum(productionPerHour(at)[def.produces])}`];
      return k === "forge" ? [made, ["병력 공격", `+${level * FORGE_ATK_PCT}%`]] : [made];
    }
    if (k === "storehouse") return [["저장 한도", fmtNum(storageCap(level))]];
    // 연구와 지휘 병력·강화 효과는 영주성 건물만 준다
    if (town && k === "camp") return SHIP_KINDS.map((ship) => [`${SHIP_LABEL[ship]} 최대`, `${shipLimit(ship, level)}척`]);
    if (town && k === "academy") return [["어선·무역선 빠르기", `+${level * HARBOR_BOOST_PCT}%`]];
    if (town && k === "sawmill") return [["어선이 잡는 식량", `+${level * VOYAGE_BOOST_PCT}%`]];
    if (town && k === "quarry") return [["무역선이 받는 자원", `+${level * VOYAGE_BOOST_PCT}%`]];
    if (town && k === "keep") return [["건물 최대 레벨", `${level}`]];
    if (k === "camp") return [["일꾼 부대", `${gatherParties(level)}`], ["운반량", fmtNum(gatherLoad(level))]];
    if (k === "keep") return [["건물 최대 레벨", `${level}`], ["부하 지휘 병력", `+${Math.max(0, level - 1) * 30}`], ["병력 체력", `+${Math.max(0, level - 1) * KEEP_HP_PCT}%`]];
    if (k === "wall") {
      const w = wallDefense(level);
      return [["수비 체력", `+${w.hp}`], ["수비 공격", `+${w.atk}`]];
    }
    if (k === "academy") return [["기술 최대 레벨", `${Math.min(level, MAX_TECH_LEVEL)}`]];
    if (def.trains) {
      return [
        ...(town ? [] : [[`${TROOP_LABEL[def.trains]} 강화`, `+${level * TROOP_BUILDING_PCT}%`] as const]),
        ["한 번에", `${trainBatchMax(level)}명`],
        ["1명 훈련", `${(troopTrainMs(def.trains, Math.max(1, level)) / 1000).toFixed(1)}초`],
      ];
    }
    return [];
  };
  const current = effects(lv);
  const next = maxed ? null : effects(lv + 1);
  const trainJob = def.trains ? s.training[def.trains] : undefined;
  const batchMax = trainBatchMax(lv);
  const amount = Math.min(count, batchMax);
  const trainCost = def.trains ? multiplyCost(TROOP_COST[def.trains], amount) : {};
  const chiNext = chiCost(s.chi);
  const damagePct = k === "wall" && view.damage ? wallDamagePct(view.damage) : 0;
  const repair = repairCost(lv, damagePct);

  return (
    <section data-city-surface="sheet" data-city-blocker data-city-scroll className={PANEL_CLASS} aria-label={def.name}>
      <header className="gx-title">
        <span className="gx-slot relative size-[5.5rem]">
          <BuildingIcon kind={k} town={town} level={Math.max(1, lv)} size={84} className={lv > 0 ? "" : "opacity-50 grayscale"} />
          {lv > 0 ? <LevelBadge level={lv} className="absolute -right-2 -bottom-1" /> : null}
        </span>
        <h2>{def.name}</h2>
        <HelpTip>{def.desc}</HelpTip>
        <CloseButton onClick={onClose} className="self-start" />
      </header>

      {damagePct > 0 ? (
        <div className="gx-card mb-2 p-2.5">
          <p className="mb-1.5 flex items-center gap-2 text-base">
            <Flame aria-hidden="true" size={26} className="text-[#d9480f]" />불타는 성벽
            <HelpTip>공격받을 때마다 성벽 피해가 쌓이고, 100%가 되면 성이 무너집니다. 수리하면 불이 꺼지고 피해가 모두 사라집니다.</HelpTip>
          </p>
          <GameBar value={damagePct} tone="red" label="성벽 피해">피해 {damagePct}%</GameBar>
          <div className="mt-2 flex items-center justify-between gap-2">
            {costLine(repair)}
            <GameButton className="shrink-0" shine disabled={busy || !affordable(repair)} onClick={onRepair}>
              <BrickWall aria-hidden="true" size={22} />수리
            </GameButton>
          </div>
        </div>
      ) : null}

      {ships}

      {def.trains && lv > 0 ? (
        <div className="gx-card mb-2 p-2.5">
          <div className="flex items-center gap-3">
            <span className="gx-slot size-16"><TroopIcon kind={def.trains} size={60} /></span>
            {trainJob ? (
              <div className="min-w-0 flex-1">
                <p className="text-base">{TROOP_LABEL[def.trains]} {trainJob.count}명 훈련 중</p>
                <GameBar value={progress(trainJob.startedAt, trainJob.endsAt)} label="훈련 진행률" tone="blue" busy>{fmtRemain(trainJob.endsAt - now)}</GameBar>
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <p className="flex items-baseline justify-between text-base">
                  <span>{TROOP_LABEL[def.trains]}</span><strong className="text-xl font-normal tabular-nums">{amount}명</strong>
                </p>
                <input type="range" min={1} max={batchMax} value={amount} onChange={(e) => setCount(Number(e.target.value))} className="gx-range" aria-label="훈련 인원" />
              </div>
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            {trainJob ? <span className="text-sm text-[#7a5a34]">대기 {s.reserve[def.trains].toLocaleString("ko-KR")}명</span> : (
              <>
                {costLine(trainCost, troopTrainMs(def.trains, lv) * amount)}
                <GameButton tone="red" disabled={busy || !affordable(trainCost)} onClick={() => def.trains && onTrain(def.trains, amount)}>
                  <Swords aria-hidden="true" size={22} />훈련
                </GameButton>
              </>
            )}
          </div>
        </div>
      ) : null}

      <div className="gx-card px-3 py-2">
        <dl className="grid gap-1">
          {(lv > 0 ? current : next ?? []).map(([label, value], i) => {
            const after = lv > 0 ? next?.[i]?.[1] : null;
            return (
              <div key={label} className="flex items-baseline gap-2 text-base">
                <dt className="min-w-0 flex-1 text-sm text-[#7a5a34]">{label}</dt>
                <dd className="tabular-nums">{value}</dd>
                {after && after !== value ? <dd className="gx-up tabular-nums">➜ {after}</dd> : null}
              </div>
            );
          })}
        </dl>
        {maxed ? <p className="pt-1 text-center text-base text-[#c27a0c]">★ 최고 레벨 ★</p> : (
          <div className="mt-2 flex items-center justify-between gap-2 border-t-2 border-dashed border-[#e0bd80] pt-2">
            {costLine(cost, upgradeMs(k, lv))}
            <GameButton
              className="shrink-0"
              shine={!keepBlock && !s.build}
              tone={keepBlock ? "blue" : "green"}
              // 본관 레벨이 모자라면 눌러서 본관으로 이동한다
              disabled={keepBlock ? false : busy || !!s.build || !affordable(cost)}
              onClick={keepBlock ? () => onGoTo("keep", `${town ? `${keepName}를` : "본관을"} Lv.${lv + 1}로 먼저 올려 주세요`) : onUpgrade}
              aria-label={keepBlock ? `${keepName} 레벨 ${lv + 1} 필요` : undefined}
            >
              {keepBlock ? <><Lock aria-hidden="true" size={20} />{town ? "관아" : "본관"} Lv.{lv + 1}</> :
                <><Hammer aria-hidden="true" size={22} />{s.build ? "공사 중" : lv === 0 ? "건설" : "올리기"}</>}
            </GameButton>
          </div>
        )}
      </div>

      {k === "wall" ? (
        <div className="gx-card mt-2 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-base">
            <span>치</span>
            <span role="img" aria-label={`${s.chi}/${chiMax}개`} className="flex gap-1">
              {Array.from({ length: 2 }, (_, i) => (
                <Castle key={i} aria-hidden="true" size={30} strokeWidth={2.4} className={i < s.chi ? "text-[#d8850c]" : i < chiMax ? "text-[#cbb28a]" : "text-[#cbb28a] opacity-35"} />
              ))}
            </span>
            <HelpTip>성벽에서 튀어나온 방어 시설입니다. 성벽에 붙은 적을 활로 쏩니다. 토성(Lv.4)에 1개, 석성(Lv.7)부터 2개를 세웁니다.</HelpTip>
            {s.chi >= chiMax && chiMax < 2 ? <span className="ml-auto flex items-center gap-1 text-sm text-[#7a5a34]"><Lock aria-hidden="true" size={18} />성벽 {chiMax === 0 ? 4 : 7}</span> : null}
          </div>
          {s.chi < chiMax ? (
            <div className="mt-1 flex items-center justify-between gap-2">
              {costLine(chiNext, chiMs(s.chi))}
              <GameButton disabled={busy || !!s.build || !affordable(chiNext)} onClick={onBuildChi}>
                <Hammer aria-hidden="true" size={22} />{s.build ? "공사 중" : "세우기"}
              </GameButton>
            </div>
          ) : null}
        </div>
      ) : null}
      {k === "academy" && lv > 0 && !town ? (
        <GameButton tone="blue" onClick={onResearch} className="mt-2 w-full"><BookOpen aria-hidden="true" size={24} />연구하기</GameButton>
      ) : null}
      {services ? <div className="mt-2">{services}</div> : null}
      {footer}
    </section>
  );
}

/** 펼친 배치 막대가 화면 아래로 가려지지 않게 한다 */
const scrollIntoSight = (element: HTMLElement | null): void => element?.scrollIntoView({ block: "nearest" });

/** 병력 탭: 예비 병력과 지휘관별 배치 */
function TroopsTab({
  view,
  busy,
  onAssign,
}: {
  view: CityViewData;
  busy: boolean;
  onAssign: (commanderId: string, troops: TroopCounts) => Promise<boolean>;
}) {
  const s = view.state;
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<TroopCounts>(emptyTroops());

  return (
    <div className="gx-stagger grid gap-2">
      <div className="gx-card p-2">
        <p className="mb-1 text-center text-sm text-[#7a5a34]">성에서 대기 중</p>
        <div className="grid grid-cols-5 gap-1">
          {TROOP_KINDS.map((k) => (
            <div key={k} className="grid justify-items-center text-base">
              <TroopIcon kind={k} size={52} />
              <span className="sr-only">{TROOP_LABEL[k]}</span>
              <span className="tabular-nums">{s.reserve[k].toLocaleString("ko-KR")}</span>
            </div>
          ))}
        </div>
      </div>
      {view.commanders.map((c) => {
        const open = editing === c.id;
        const troops = open ? draft : c.troops;
        const total = troopTotal(troops);
        const power = armyStats(c.id, troops, s.tech, s.buildings);
        const plus = c.id === "lord" ? "" : "+";
        // 남은 자리를 대기 중인 병사로 병종마다 고루 채운다
        const fill = (d: TroopCounts): TroopCounts => {
          const next = { ...d };
          const spare = (k: TroopKind): number => c.far ? 0 : s.reserve[k] + c.troops[k] - next[k];
          for (let left = c.cap - troopTotal(next), kinds = TROOP_KINDS.filter((k) => spare(k) > 0); left > 0 && kinds.length; kinds = kinds.filter((k) => spare(k) > 0)) {
            const share = Math.max(1, Math.floor(left / kinds.length));
            for (const k of kinds) {
              const n = Math.min(share, spare(k), left);
              next[k] += n;
              left -= n;
            }
          }
          return next;
        };
        return (
          <div key={c.id} className="gx-card p-2.5">
            <div className="flex items-center gap-2">
              <LevelBadge level={c.level} />
              <p className="min-w-0 flex-1 truncate text-base">{c.name}</p>
              {open ? <GameButton size="sm" tone="blue" onClick={() => setDraft(fill)}>모두 채우기</GameButton> : null}
              {open ? <CloseButton label="배치 닫기" onClick={() => setEditing(null)} className="ml-0" /> : (
                <GameButton size="sm" onClick={() => { setEditing(c.id); setDraft({ ...c.troops }); }}><Users aria-hidden="true" size={20} />배치</GameButton>
              )}
            </div>
            <GameBar value={c.cap ? total / c.cap * 100 : 0} tone="gold" label="지휘 병력" className="my-1.5">{total.toLocaleString("ko-KR")}/{c.cap.toLocaleString("ko-KR")}</GameBar>
            <div className="flex flex-wrap items-center gap-x-3 text-base tabular-nums">
              {open ? null : TROOP_KINDS.filter((k) => c.troops[k] > 0).map((k) => (
                <span key={k} className="flex items-center"><TroopIcon kind={k} size={34} /><span className="sr-only">{TROOP_LABEL[k]}</span>{c.troops[k]}</span>
              ))}
              {total > 0 ? (
                <span className="ml-auto flex items-center gap-1 text-sm">
                  <Heart aria-label="체력" size={20} className="fill-[#e2503c] text-[#8d2217]" />{plus}{power.hp}
                  <Swords aria-label="공격력" size={20} className="ml-1 text-[#8a5a1c]" />{plus}{power.atk}
                </span>
              ) : null}
            </div>
            {open ? (
              <div className="mt-1" ref={scrollIntoSight}>
                {c.far ? <p className="mb-1 text-base text-[#b3401f]">성에서 멀리 있어 병사를 더 받을 수 없습니다. 내 성 500m 안으로 데려오세요. 줄이는 것은 됩니다.</p> : null}
                {TROOP_KINDS.map((k: TroopKind) => {
                  const available = s.reserve[k] + c.troops[k];
                  const remaining = available - draft[k];
                  const max = c.far ? c.troops[k] : Math.min(available, draft[k] + Math.max(0, c.cap - total));
                  return (
                    <label key={k} className="grid grid-cols-[3rem_minmax(0,1fr)_4.5rem] items-center gap-x-2 text-base">
                      <TroopIcon kind={k} size={46} />
                      <input type="range" min={0} max={Math.max(0, max)} value={draft[k]} disabled={max <= 0 && draft[k] === 0}
                        onChange={(e) => setDraft((d) => ({ ...d, [k]: Number(e.target.value) }))}
                        aria-label={`${TROOP_LABEL[k]} 배치 인원`} className="gx-range" />
                      <span className="text-right leading-tight tabular-nums">
                        {draft[k].toLocaleString("ko-KR")}
                        <span className={`block text-[13px] ${remaining < 0 ? "gx-lack" : "text-[#7a5a34]"}`}>{remaining < 0 ? `${(-remaining).toLocaleString("ko-KR")} 부족` : `남음 ${remaining.toLocaleString("ko-KR")}`}</span>
                      </span>
                    </label>
                  );
                })}
                <GameButton disabled={busy} className="mt-2 w-full" onClick={async () => { if (await onAssign(c.id, draft)) setEditing(null); }}>
                  <Check aria-hidden="true" size={24} strokeWidth={4} />배치 완료
                </GameButton>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
