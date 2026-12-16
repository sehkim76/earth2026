// 전투 공용 서버 유틸 (지휘관 성장·부상, 무법자 붙잡기 표식, MissionUser.data 읽기). 서버 전용.
//
// - data.commanders   지휘관 성장: { [commanderId]: { xp, kind, wins, battles } } ("lord" = 영주)
// - data.lordInjuredUntil 영주 부상 해제 시각(ms) / 부대 부상은 units[].injuredUntil
// - 무법자 붙잡기: 전투 중에는 사용하지 않는 quizKey 열에 "battle:<userId>:<battleId>:<만료ms>" 표식을 남긴다.

import { randomInt } from "node:crypto";

import {
  commanderLevelCap,
  levelFromXp,
  xpForLevel,
} from "@/lib/battle";
import type {
  BattleCommanderInfo,
  CommanderKind,
  CommanderListItem,
  CommandersResponse,
} from "@/lib/battle";
import { NEUTRAL_PATH_SNAP_MAX_M, neutralPositionAt, projectOntoPath } from "@/lib/neutral-leg";
import prisma from "@/lib/prismadb";
import { withNamedLock } from "@/lib/territory";
import type { Tx } from "@/lib/territory";
import { isUnitInjured, loadUnits, positionAtMoveTarget } from "@/lib/units";

// ---------------------------------------------------------------------------
// 상수
// ---------------------------------------------------------------------------

/** 지휘관 ↔ 무법자 최대 거리 */
export const BATTLE_PROXIMITY_M = 150;
/** 영주 위치(하트비트) 허용 지연 */
export const LORD_POSITION_STALE_MS = 120_000;
/** 패배 부상 시간 (30분) */
export const INJURY_MS = 30 * 60_000;
/** 전투 중 무법자 고정 시간 (요청마다 연장) */
export const OUTLAW_HOLD_MS = 10 * 60_000;
const CLAIM_PREFIX = "battle:";

const UNIT_KINDS: ReadonlyArray<CommanderKind> = ["infantry", "archer", "cavalry", "mage"];

// ---------------------------------------------------------------------------
// 공용 타입
// ---------------------------------------------------------------------------

type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export class BattleError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message?: string) {
    super(message ?? code);
    this.code = code;
    this.status = status;
  }
}

export interface CommanderProgress {
  xp: number;
  kind: CommanderKind;
  wins: number;
  battles: number;
}

export interface ResolvedCommander {
  id: string;
  kind: CommanderKind;
  name: string;
  level: number;
  lat: number;
  lon: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function toJsonObject(data: unknown): JsonObject {
  return isRecord(data) ? { ...(data as JsonObject) } : {};
}

// ---------------------------------------------------------------------------
// data 읽기
// ---------------------------------------------------------------------------

const isCommanderKind = (v: unknown): v is CommanderKind =>
  v === "lord" ||
  v === "infantry" ||
  v === "archer" ||
  v === "cavalry" ||
  v === "mage" ||
  v === "outlaw" ||
  v === "garrison";

export function readCommanders(data: JsonObject): Record<string, CommanderProgress> {
  const raw = data.commanders;
  const out: Record<string, CommanderProgress> = {};
  if (!isRecord(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (!isRecord(v)) continue;
    out[id] = {
      xp: isFiniteNumber(v.xp) ? Math.max(0, Math.floor(v.xp)) : 0,
      kind: isCommanderKind(v.kind) ? v.kind : id === "lord" ? "lord" : "infantry",
      wins: isFiniteNumber(v.wins) ? Math.max(0, Math.floor(v.wins)) : 0,
      battles: isFiniteNumber(v.battles) ? Math.max(0, Math.floor(v.battles)) : 0,
    };
  }
  return out;
}

export function readCardCollection(data: JsonObject): Record<string, number> {
  const raw = data.cardCollection;
  const out: Record<string, number> = {};
  if (!isRecord(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (isFiniteNumber(v) && v > 0) out[id] = Math.floor(v);
  }
  return out;
}

export function commanderInfo(id: string, name: string, xp: number): BattleCommanderInfo {
  const level = levelFromXp(xp, id);
  return {
    id,
    name,
    level,
    xp,
    levelXpStart: xpForLevel(level),
    nextLevelXp: level >= commanderLevelCap(id) ? null : xpForLevel(level + 1),
  };
}

// ---------------------------------------------------------------------------
// 지휘관 확인 (순수)
// ---------------------------------------------------------------------------

export interface LordSnapshot {
  nickname: string | null;
  lat: number | null;
  lon: number | null;
  /** location_updated_at (ms) */
  updatedAt: number | null;
}

/** 지휘관 가능 여부·위치·레벨. 불가하면 BattleError. */
export function resolveCommander(
  data: JsonObject,
  commanderId: string,
  lord: LordSnapshot,
  now: number,
): ResolvedCommander {
  const progress = readCommanders(data)[commanderId];
  const level = levelFromXp(progress?.xp ?? 0, commanderId);
  if (commanderId === "lord") {
    if (typeof data.lordGarrisonCastle === "string") {
      throw new BattleError("commander_unavailable", 409, "영주가 성에 주둔 중입니다.");
    }
    const injuredUntil = data.lordInjuredUntil;
    if (isFiniteNumber(injuredUntil) && injuredUntil > now) {
      throw new BattleError("injured", 409, "영주가 부상 중입니다.");
    }
    if (
      lord.lat === null ||
      lord.lon === null ||
      lord.updatedAt === null ||
      now - lord.updatedAt > LORD_POSITION_STALE_MS
    ) {
      throw new BattleError("location_stale", 400, "현재 위치를 확인할 수 없습니다.");
    }
    return {
      id: "lord",
      kind: "lord",
      name: lord.nickname?.trim() || "영주",
      level,
      lat: lord.lat,
      lon: lord.lon,
    };
  }
  const unit = loadUnits(data).find((u) => u.id === commanderId);
  if (!unit) {
    throw new BattleError("commander_unavailable", 404, "부대를 찾을 수 없습니다.");
  }
  if (unit.state !== "field") {
    throw new BattleError("commander_unavailable", 400, "출전할 수 없는 부대입니다.");
  }
  if (isUnitInjured(unit, now)) {
    throw new BattleError("injured", 409, "부대가 부상 중입니다.");
  }
  const pos = unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : { lat: unit.lat, lon: unit.lon };
  const kind = progress && UNIT_KINDS.includes(progress.kind) ? progress.kind : "infantry";
  return { id: unit.id, kind, name: unit.name, level, lat: pos.lat, lon: pos.lon };
}

// ---------------------------------------------------------------------------
// 무법자 (순수)
// ---------------------------------------------------------------------------

// 무법자 등급 계산은 화면과 공유하도록 @/lib/battle/outlaw 로 옮겼다.
export { outlawTierForId } from "@/lib/battle/outlaw";

export interface OutlawRowLike {
  id: number;
  dong: string;
  lat: number;
  lon: number;
  destLat: number;
  destLon: number;
  legStartedAt: bigint | number;
  legEndsAt: bigint | number;
  path: string | null;
  pathIdx: number;
  quizKey: string;
}

export function parseNeutralPath(raw: string | null): Array<{ lat: number; lon: number }> | null {
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr) || arr.length < 2) return null;
    const pts: Array<{ lat: number; lon: number }> = [];
    for (const p of arr) {
      if (!isRecord(p) || !isFiniteNumber(p.lat) || !isFiniteNumber(p.lon)) return null;
      pts.push({ lat: p.lat, lon: p.lon });
    }
    return pts;
  } catch {
    return null;
  }
}

/** 무법자 현재 위치 (경로 보간) + 경로 위로 붙인 pathIdx — hold 라우트와 같은 계산 */
export function outlawPositionAt(row: OutlawRowLike, now: number): { lat: number; lon: number; pathIdx: number } {
  const path = parseNeutralPath(row.path);
  const pos = neutralPositionAt(
    {
      fromLat: row.lat,
      fromLon: row.lon,
      destLat: row.destLat,
      destLon: row.destLon,
      startedAt: Number(row.legStartedAt),
      endsAt: Number(row.legEndsAt),
      path,
      pathIdx: row.pathIdx,
    },
    now,
  );
  let pathIdx = row.pathIdx;
  let lat = pos.lat;
  let lon = pos.lon;
  const onPath = projectOntoPath(lat, lon, path, row.pathIdx >= 1 ? row.pathIdx - 1 : null);
  if (onPath && onPath.distM > 1 && onPath.distM <= NEUTRAL_PATH_SNAP_MAX_M) {
    lat = onPath.lat;
    lon = onPath.lon;
    pathIdx = onPath.pathIdx;
  }
  return { lat, lon, pathIdx };
}

export interface OutlawClaim {
  userId: string;
  battleId: string;
  until: number;
}

export function makeClaim(c: OutlawClaim): string {
  return `${CLAIM_PREFIX}${c.userId}:${c.battleId}:${c.until}`.slice(0, 255);
}

/** quizKey 의 전투 표식. userId 에 ':' 가 있어도 되도록 뒤에서부터 자른다. */
export function parseClaim(raw: string | null | undefined): OutlawClaim | null {
  if (!raw || !raw.startsWith(CLAIM_PREFIX)) return null;
  const body = raw.slice(CLAIM_PREFIX.length);
  const lastColon = body.lastIndexOf(":");
  const until = Number(body.slice(lastColon + 1));
  const rest = body.slice(0, lastColon);
  const mid = rest.lastIndexOf(":");
  if (lastColon < 0 || mid < 0 || !Number.isFinite(until)) return null;
  return { userId: rest.slice(0, mid), battleId: rest.slice(mid + 1), until };
}

/** 다른 사용자가 아직 유효하게 붙잡고 있는가 */
export function claimedByOther(raw: string | null | undefined, userId: string, now: number): boolean {
  const c = parseClaim(raw);
  return !!c && c.userId !== userId && c.until > now;
}

// ---------------------------------------------------------------------------
// 전투 생성·진행 (순수)
// ---------------------------------------------------------------------------

export function makeBattleId(): string {
  return `b-${Date.now().toString(36)}${randomInt(0, 36 ** 6).toString(36)}`;
}

export function makeBattleSeed(): number {
  return randomInt(0, 2 ** 31 - 1);
}

async function loadUserData(tx: Tx, userId: string): Promise<JsonObject> {
  const row = await tx.missionUser.findUnique({ where: { userId }, select: { data: true } });
  if (!row) throw new BattleError("not_found", 404, "사용자를 찾을 수 없습니다.");
  return toJsonObject(row.data);
}

async function saveUserData(tx: Tx, userId: string, data: JsonObject): Promise<void> {
  await tx.missionUser.update({ where: { userId }, data: { data } });
}

/**
 * 영주 부상 치료: lordInjuredUntil 을 지운다. 오토배틀 정산과 겹치지 않게 같은 잠금을 쓴다.
 * 부상 중이 아니었으면 false.
 */
export async function healLordForUser(userId: string): Promise<boolean> {
  return withNamedLock(`autobattle:${userId}`, async (tx) => {
    const data = await loadUserData(tx, userId);
    const until = data.lordInjuredUntil;
    if (typeof until !== "number" || until <= Date.now()) {
      if ("lordInjuredUntil" in data) {
        const { lordInjuredUntil: _drop, ...rest } = data;
        void _drop;
        await saveUserData(tx, userId, rest);
      }
      return false;
    }
    const { lordInjuredUntil: _drop, ...rest } = data;
    void _drop;
    await saveUserData(tx, userId, rest);
    return true;
  });
}

/** 무법자를 현재 위치에 고정하고 전투 표식을 남긴다 (neutral 락 안에서 호출). */
export async function holdOutlawTx(tx: Tx, row: OutlawRowLike, userId: string, battleId: string, now: number, pos = outlawPositionAt(row, now)): Promise<void> {
  await tx.territoryNeutralUnit.update({
    where: { id: row.id },
    data: {
      lat: pos.lat,
      lon: pos.lon,
      destLat: pos.lat,
      destLon: pos.lon,
      pathIdx: pos.pathIdx,
      legStartedAt: BigInt(now),
      legEndsAt: BigInt(now + OUTLAW_HOLD_MS),
      updatedAt: BigInt(now),
      quizKey: makeClaim({ userId, battleId, until: now + OUTLAW_HOLD_MS }),
    },
  });
}

/** 지휘관 선택창 목록에 쓰는 순수 계산 (영주 + 부대). */
export function listCommanders(data: JsonObject, nickname: string | null, now: number): CommanderListItem[] {
  const progress = readCommanders(data);
  const lordInjured = isFiniteNumber(data.lordInjuredUntil) && data.lordInjuredUntil > now ? data.lordInjuredUntil : null;
  // 선택 창 정보 표시용 경험치·전적
  const extra = (id: string): Pick<CommanderListItem, "xp" | "levelXpStart" | "nextLevelXp" | "wins" | "battles"> => {
    const p = progress[id];
    const xp = p?.xp ?? 0;
    const level = levelFromXp(xp, id);
    return {
      xp,
      levelXpStart: xpForLevel(level),
      nextLevelXp: level >= commanderLevelCap(id) ? null : xpForLevel(level + 1),
      wins: p?.wins ?? 0,
      battles: p?.battles ?? 0,
    };
  };
  const out: CommanderListItem[] = [
    {
      id: "lord",
      name: nickname?.trim() || "영주",
      kind: "lord",
      level: levelFromXp(progress.lord?.xp ?? 0, "lord"),
      state: typeof data.lordGarrisonCastle === "string" ? "garrisoned" : "field",
      injuredUntil: lordInjured,
      available: lordInjured === null && typeof data.lordGarrisonCastle !== "string",
      ...extra("lord"),
    },
  ];
  for (const unit of loadUnits(data)) {
    const p = progress[unit.id];
    const injured = isUnitInjured(unit, now) && isFiniteNumber(unit.injuredUntil) ? unit.injuredUntil : null;
    out.push({
      id: unit.id,
      name: unit.name,
      kind: p && UNIT_KINDS.includes(p.kind) ? p.kind : "infantry",
      level: levelFromXp(p?.xp ?? 0),
      state: unit.state,
      injuredUntil: injured,
      available: unit.state === "field" && injured === null,
      ...extra(unit.id),
    });
  }
  return out;
}

/** GET /api/battle/commanders */
export async function commandersForUser(userId: string): Promise<CommandersResponse> {
  const now = Date.now();
  const row = await prisma.missionUser.findUnique({ where: { userId }, select: { data: true, nickname: true } });
  if (!row) throw new BattleError("not_found", 404, "사용자를 찾을 수 없습니다.");
  return { ok: true, serverNow: now, commanders: listCommanders(toJsonObject(row.data), row.nickname, now) };
}
