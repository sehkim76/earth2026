type Connection = "ok" | "offline" | "login";

let state: Connection = "ok";
let failures = 0;
const listeners = new Set<() => void>();

/** 서버 응답의 상태 번호를 알린다. 통신이 끊겨 답이 없으면 null. */
export function noteResponse(status: number | null): void {
  failures = status === null ? failures + 1 : 0;
  // 화면을 다시 켠 순간 요청 하나가 끊기는 일은 흔해서 두 번 이어져야 알린다
  const next: Connection = status === 401 ? "login" : failures > 1 ? "offline" : status === null ? state : "ok";
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

export const connectionState = (): Connection => state;

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
