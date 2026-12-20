// 대규모 전투 시작 (POST /api/auto-battle/start) → /battle/<id> 로 간다.

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  not_found: "대상을 찾을 수 없습니다. 이미 사라졌을 수 있습니다.",
  too_far: "너무 멉니다. 대상에게 더 가까이 가세요.",
  commander_unavailable: "이 지휘관은 지금 출전할 수 없습니다.",
  injured: "부상 중인 지휘관입니다. 회복한 뒤 출전하세요.",
  battle_active: "이미 진행 중인 전투가 있습니다.",
  outlaw_busy: "다른 영주가 이 무법자와 싸우고 있습니다.",
  target_injured: "상대가 부상 중이라 공격할 수 없습니다.",
  target_unavailable: "지금은 이 상대를 공격할 수 없습니다 (성에 주둔 중이거나 위치 확인 불가).",
  location_stale: "위치 확인 중입니다. 잠시 뒤 다시 시도하세요.",
  invalid: "잘못된 요청입니다.",
  battle_failed: "전투 처리 중 오류가 발생했습니다.",
  login: "로그인이 필요합니다.",
  network: "서버에 연결할 수 없습니다. 연결을 확인하세요.",
};

/** 오류 코드 → 한국어 안내 */
export function battleErrorMessage(code: string, fallback?: string): string {
  return ERROR_MESSAGES[code] ?? fallback ?? "오류가 발생했습니다.";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export async function startFieldBattle(req: {
  slots: Array<string | null>;
  target:
    | { type: "outlaw"; wildId: number }
    | { type: "unit"; targetId: string; targetOwnerId: string }
    | { type: "lord"; targetId: string; targetOwnerId: string }
    | { type: "castle"; castleKey: string };
  requestId: string;
  /** 공성: 영주가 성으로 행군 중이면 도착 예정 시각(ms) — 늦게 전장에 들어온다 */
  lordArrivesAt?: number;
  /** 공성: 성 앞까지 행군을 마쳤다 */
  marched?: boolean;
}): Promise<{ ok: boolean; battleId?: string; code?: string; message: string }> {
  let res: Response;
  try {
    res = await fetch("/api/auto-battle/start", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
  } catch {
    return { ok: false, code: "network", message: battleErrorMessage("network") };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (isRecord(body) && body.ok === true && typeof body.battleId === "string") {
    return { ok: true, battleId: body.battleId, message: "" };
  }
  const code = isRecord(body) && typeof body.code === "string" ? body.code : `http_${res.status}`;
  const serverMsg = isRecord(body) && typeof body.message === "string" ? body.message : undefined;
  return { ok: false, code, message: battleErrorMessage(code, serverMsg) };
}
