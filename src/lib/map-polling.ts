const IDLE_AFTER_MS = 2 * 60_000;
const inputEvents = ["pointerdown", "pointermove", "keydown", "wheel", "click"] as const;

/**
 * map: 지도 화면 조회. 입력이 없거나 지도가 가려지면(성 관리 화면 등) 멈춘다.
 * travel: map과 같지만 내 부대·영주가 이동 중이면 입력이 없어도 계속한다.
 * input: 지도를 가려도 멈추지 않는다 (성 관리 화면 자체, 접근 유지 갱신 등). 입력이 없으면 멈춘다.
 */
export type PollScope = "map" | "travel" | "input";

interface Poll {
  scope: PollScope;
  /** 비활성이라 쉬는 중이면 다시 활성이 될 때 한 번 새로 불러온다. */
  sleeping: boolean;
  run: () => void;
}

const polls = new Set<Poll>();
let lastActivity = 0;
let lastTravel = 0;
let mapCovered = 0;

export function mapPollingActive(scope: PollScope = "map"): boolean {
  if (document.hidden) return false;
  const now = Date.now();
  if (scope === "input") return now - lastActivity < IDLE_AFTER_MS;
  if (mapCovered > 0) return false;
  return now - lastActivity < IDLE_AFTER_MS || (scope === "travel" && now - lastTravel < IDLE_AFTER_MS);
}

function wakeSleepers(): void {
  for (const poll of polls) {
    if (poll.sleeping && mapPollingActive(poll.scope)) poll.run();
  }
}

/** Called for user input. Passive marker animations never renew activity. */
export function noteMapActivity(): void {
  if (document.hidden) return;
  lastActivity = Date.now();
  wakeSleepers();
}

/** 내 부대·영주가 실제로 이동 중일 때. 이동 관련(travel) 조회만 깨워 둔다. */
export function noteMapTravel(): void {
  if (document.hidden) return;
  lastTravel = Date.now();
  wakeSleepers();
}

/**
 * 지도를 가리는 화면(성 관리 등)이 열린 동안 map·travel 조회를 멈춘다.
 * 돌려준 함수로 해제하면 멈췄던 조회가 한 번 새로 불러온다.
 */
export function coverMap(): () => void {
  mapCovered += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mapCovered -= 1;
    wakeSleepers();
  };
}

function visibilityChanged(): void {
  lastActivity = 0;
  lastTravel = 0;
  if (!document.hidden) noteMapActivity();
}

/** Pause recurring requests when hidden, idle or covered. Re-enter with one fresh snapshot. */
export function pollActiveMap(
  refresh: () => Promise<unknown> | void,
  interval: number,
  immediate = true,
  scope: PollScope = "map",
): () => void {
  if (!polls.size) {
    lastActivity = Date.now();
    for (const event of inputEvents) window.addEventListener(event, noteMapActivity, { capture: true, passive: true });
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pageshow", visibilityChanged);
  }
  let timer: number | undefined;
  let disposed = false;
  let pending = false;
  let refreshAgain = false;
  const poll: Poll = { scope, sleeping: false, run: () => void run() };
  const run = async (): Promise<void> => {
    window.clearTimeout(timer);
    if (disposed) return;
    if (!mapPollingActive(scope)) {
      poll.sleeping = true;
      return;
    }
    poll.sleeping = false;
    if (pending) {
      refreshAgain = true;
      return;
    }
    pending = true;
    try {
      await refresh();
    } finally {
      pending = false;
      if (!disposed) {
        if (mapPollingActive(scope)) timer = window.setTimeout(run, refreshAgain ? 0 : interval);
        else poll.sleeping = true;
      }
      refreshAgain = false;
    }
  };
  polls.add(poll);
  timer = window.setTimeout(run, immediate ? 0 : interval);
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    polls.delete(poll);
    if (!polls.size) {
      for (const event of inputEvents) window.removeEventListener(event, noteMapActivity, true);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pageshow", visibilityChanged);
    }
  };
}
