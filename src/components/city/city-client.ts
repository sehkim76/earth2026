// 영주성 내정 API 호출 + 갱신 알림 (상황판·지도·성 화면이 같은 값을 쓰도록).

import { noteResponse } from "@/lib/connection";
import type { CityTestAction } from "@/lib/city-test-tasks";
import type { BattlePlace } from "@/lib/mass-battle/terrain";
import type { CastleDamage, CityState, GatherWorker, LordReinforcement, ResourceKind, ShipKind, TroopCounts } from "@/lib/city";

export interface CityHome {
  castleKey: string;
  name: string;
  lat: number;
  lon: number;
}

export interface CityCommander {
  id: string;
  name: string;
  kind: string;
  level: number;
  state: string;
  troops: TroopCounts;
  cap: number;
  /** 성에서 멀어 병사를 더 받을 수 없다 */
  far?: boolean;
}

export interface CityViewData {
  reinforcement?: LordReinforcement;
  now: number;
  home: CityHome | null;
  gold: number;
  /** 자원 창고 한도 (항구에서도 영주성 창고) */
  storage: number;
  state: CityState;
  /** 항구 둘레의 실제 지형 */
  place?: BattlePlace;
  commanders: CityCommander[];
  events: string[];
  damage: CastleDamage | null;
  /** 받은 시각(내 기기) - 서버 시각 */
  skew: number;
}

export const CITY_EVENT = "tribes:city";

const HARBOR_EVENT = "tribes:harbor";

let last: CityViewData | null = null;
/** 마지막으로 연 항구. 지도가 쓰는 영주성 값(last)과 섞지 않는다. */
let lastHarbor: CityViewData | null = null;
export const lastHarborView = (castleKey: string): CityViewData | null => lastHarbor?.home?.castleKey === castleKey ? lastHarbor : null;
export const lastCityView = (): CityViewData | null => last;

export function subscribeCityView(listener: () => void): () => void {
  window.addEventListener(CITY_EVENT, listener);
  window.addEventListener(HARBOR_EVENT, listener);
  return () => {
    window.removeEventListener(CITY_EVENT, listener);
    window.removeEventListener(HARBOR_EVENT, listener);
  };
}

function publish(v: CityViewData): void {
  if (v.state.town) {
    if (lastHarbor && lastHarbor.home?.castleKey === v.home?.castleKey && lastHarbor.now > v.now) return;
    lastHarbor = v;
    window.dispatchEvent(new Event(HARBOR_EVENT));
    return;
  }
  if (last && last.now > v.now) return;
  last = v;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<CityViewData>(CITY_EVENT, { detail: v }));
}

async function call(url: string, init?: RequestInit): Promise<{ ok: true; view: CityViewData } | { ok: false; message: string; code: string }> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "include", cache: "no-store", ...init });
  } catch {
    noteResponse(null);
    return { ok: false, code: "network", message: "네트워크 오류입니다." };
  }
  noteResponse(res.status);
  const body = (await res.json().catch(() => null)) as (Record<string, unknown> & { ok?: boolean }) | null;
  if (!body || body.ok !== true) {
    return {
      ok: false,
      code: typeof body?.code === "string" ? body.code : `http_${res.status}`,
      message: typeof body?.message === "string" ? body.message : "요청을 처리하지 못했습니다.",
    };
  }
  const view = { ...(body as unknown as Omit<CityViewData, "skew">), skew: Date.now() - Number(body.now) } as CityViewData;
  publish(view);
  return { ok: true, view };
}

/** castleKey를 주면 점령한 항구, 없으면 영주성 */
export const fetchCity = (castleKey?: string): ReturnType<typeof call> =>
  call(castleKey ? `/api/city?castle=${encodeURIComponent(castleKey)}` : "/api/city");

export type CityActionBody =
  | { type: "upgrade"; building: string }
  | { type: "chi" }
  | { type: "repair" }
  | { type: "ship"; ship: ShipKind }
  | { type: "voyage"; ship: "fishing" }
  | { type: "voyage"; ship: "trade"; resource: ResourceKind; want: ResourceKind; to: string }
  | { type: "voyageRepeat"; id: string; on: boolean }
  | { type: "research"; tech: string }
  | { type: "train"; troop: string; count: number }
  | { type: "assign"; commanderId: string; troops: TroopCounts }
  | { type: "gather"; nodeId: string; worker?: GatherWorker }
  | { type: "workerMove"; slot: number; gatherId: string | null; lat: number; lon: number }
  | { type: "fortress"; name: string; dong: string; lat: number; lon: number }
  | { type: "recall"; gatherId: string };

export const cityAction = (action: CityActionBody, castleKey?: string): ReturnType<typeof call> =>
  call("/api/city/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...action, castleKey }),
  });

export const cityTestAction = (action: CityTestAction, castleKey?: string): ReturnType<typeof call> =>
  call("/api/city/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...action, castleKey }),
  });

/** 숫자 줄임 표기 (1.2만) */
export function fmtNum(n: number): string {
  const v = Math.floor(n);
  if (v >= 100_000) return `${(v / 10_000).toFixed(0)}만`;
  if (v >= 10_000) return `${(v / 10_000).toFixed(1)}만`;
  return v.toLocaleString("ko-KR");
}

/** 남은 시간 표기 */
export function fmtRemain(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h >= 24) return `${Math.floor(h / 24)}일 ${h % 24}시간`;
  if (h > 0) return `${h}시간 ${m}분`;
  if (m > 0) return `${m}분 ${sec}초`;
  return `${sec}초`;
}

/** 시각: "오후 3:20", "내일 오전 9:05", "12월 28일 오전 9:05" */
export const whenLabel = (at: number, now: number): string => {
  const clock = new Date(at).toLocaleTimeString("ko-KR", { timeStyle: "short" });
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return clock;
  return `${days === 1 ? "내일" : new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" })} ${clock}`;
};
