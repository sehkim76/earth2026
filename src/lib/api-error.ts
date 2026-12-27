/** 규칙에 걸린 오류("forbidden" 등)는 그 이름을 돌려주고, 예상하지 못한 오류는 기록만 남기고 "failed"로 감춘다. */
export function errorCode(error: unknown, where: string): string {
  if (error instanceof Error && /^[a-z_]+$/.test(error.message)) return error.message;
  console.error(`[${where}] failed`, error);
  return "failed";
}
