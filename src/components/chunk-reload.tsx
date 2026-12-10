"use client";

import { useEffect } from "react";

const RELOAD_KEY = "chunk-reload-at";
/** 같은 오류로 새로고침을 되풀이하지 않도록, 한 번 새로고침한 뒤 이 시간 동안은 다시 하지 않는다 */
const RELOAD_COOLDOWN_MS = 60_000;

const isChunkError = (value: unknown): boolean => {
  const text = value instanceof Error ? `${value.name} ${value.message}` : typeof value === "string" ? value : "";
  return /ChunkLoadError|Failed to load chunk|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module/i.test(text);
};

/**
 * 배포 중이나 배포 직후에는 열려 있던 페이지가 지워진 옛 코드 조각을 받으려다 실패한다(403).
 * 이때 새 버전으로 한 번 새로고침해 이어서 쓸 수 있게 한다.
 */
export function ChunkReload(): null {
  useEffect(() => {
    const recover = (reason: unknown): void => {
      if (!isChunkError(reason)) return;
      try {
        const last = Number(window.sessionStorage.getItem(RELOAD_KEY) ?? 0);
        if (Date.now() - last < RELOAD_COOLDOWN_MS) return;
        window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      } catch {
        // 저장소를 못 쓰면 그래도 한 번은 새로고침한다
      }
      window.location.reload();
    };
    const onError = (event: ErrorEvent): void => recover(event.error ?? event.message);
    const onRejection = (event: PromiseRejectionEvent): void => recover(event.reason);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
