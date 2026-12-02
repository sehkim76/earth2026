import type { PlayStep } from "@/lib/play-milestones";

interface Journey {
  id: string;
  started: number;
  device: "mobile" | "desktop";
  seen: Partial<Record<PlayStep, boolean>>;
  pending?: Partial<Record<PlayStep, { elapsed: number; active: number; at: number }>>;
}
const POINTER = "tribes:first-play:current";
let key = "";
let journey: Journey | null = null;
let activeMs = 0;
let activeFrom: number | null = null;
let lastInput = 0;
const IDLE_MS = 120_000;

function save(): void {
  if (journey && key) localStorage.setItem(key, JSON.stringify(journey));
}
function read(key: string): Journey | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const value: Journey = JSON.parse(raw);
  return value?.id && Number.isFinite(value.started) && value.seen ? value : null;
}
const sending = new Set<string>();

function sendPending(): void {
  if (!journey?.pending) return;
  const { id, device } = journey;
  for (const [step, timing] of Object.entries(journey.pending)) {
    const token = id + step;
    if (sending.has(token)) continue;
    sending.add(token);
    void fetch("/api/play-milestones", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, device, step, ...timing }) }).then(response => {
      if (!response.ok || journey?.id !== id || !journey.pending) return;
      delete journey.pending[step as PlayStep];
      save();
    }).catch(() => {}).finally(() => sending.delete(token));
  }
}
function checkpoint(persist = true): void {
  if (activeFrom !== null) {
    activeMs += Math.max(0, Math.min(Date.now(), lastInput + IDLE_MS) - activeFrom);
    activeFrom = null;
  }
  if (persist && journey) { try { sessionStorage.setItem("tribes:active:" + journey.id, String(activeMs)); } catch {} }
}
function calendarDay(time: number): number {
  return Math.floor((time + 9 * 3600_000) / 86400_000);
}
function input(): void {
  if (document.hidden || !journey) return;
  checkpoint(false);
  lastInput = Date.now();
  activeFrom = lastInput;
  if (calendarDay(lastInput) === calendarDay(journey.started) + 1) milestone("next_day");

}
// Only game input starts an active interval. No heartbeat or location polling writes analytics.
export function watchFirstPlay(scope?: string, landing = false, mission?: string): () => void {
  try {
    const pending = "tribes:incoming:" + (scope ?? "");
    key = landing ? pending : scope ? "tribes:player:" + scope : sessionStorage.getItem(POINTER) ?? "";
    if (!key) return () => {};
    journey = read(key);
    const previous = sessionStorage.getItem(POINTER);
    if (!journey && !landing && scope && previous === "tribes:incoming:" + mission) journey = read(previous);
    if (!journey) journey = { id: crypto.randomUUID(), started: landing ? Math.round(performance.timeOrigin) : Date.now(),
      device: matchMedia("(pointer: coarse)").matches ? "mobile" : "desktop", seen: {} };
    save();
    if (!landing && scope && previous === "tribes:incoming:" + mission) localStorage.removeItem(previous);
    sessionStorage.setItem(POINTER, key);
    activeMs = Number(sessionStorage.getItem("tribes:active:" + journey.id)) || 0;
    activeFrom = null;
    lastInput = Date.now();
    sendPending();
    // Accounts that arrive directly on the map do not enter the new-visitor cohort.
    if (landing) milestone("visit");
    const visibility = (): void => { if (document.hidden) checkpoint(); else sendPending(); };
    const events = ["pointerdown", "keydown", "wheel"] as const;
    events.forEach(e => window.addEventListener(e, input, { passive: true, capture: true }));
    document.addEventListener("visibilitychange", visibility);
    const leaving = (): void => checkpoint();
    window.addEventListener("pagehide", leaving);
    return () => {
      checkpoint();
      events.forEach(e => window.removeEventListener(e, input, true));
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", leaving);
    };
  } catch { return () => {}; }
}
export function milestone(step: PlayStep): void {
  try {
    if (!journey || document.hidden) return;
    if (journey.seen.loss && ["sortie", "command", "castle", "gather"].includes(step)) milestone("after_loss");
    if (journey.seen[step]) return;
    const now = Date.now();
    const elapsed = now - journey.started;
    const active = activeMs + (activeFrom === null ? 0 : Math.max(0, Math.min(now, lastInput + IDLE_MS) - activeFrom));
    journey.seen[step] = true;
    (journey.pending ??= {})[step] = { elapsed, active: Math.min(active, elapsed), at: now };
    save();
    sendPending();
  } catch { /* Tracking must never interrupt play. */ }
}
