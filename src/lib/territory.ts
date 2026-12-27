import { acquirePgLock, acquireUserLocks } from "@/lib/pg-advisory-lock";
import { capturedTownCity, STORAGE_BASE, STORAGE_PER_LEVEL } from "@/lib/city";
import { HARBOR_KEY_PREFIX } from "@/lib/harbors";
import { TOWN_BY_KEY, TOWNS, type TownSite } from "@/lib/towns";

import { getServerSession } from "next-auth";

import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prismadb";
import { levelFromXp } from "@/lib/battle/commanders";
import { recordConquest } from "@/lib/records";
import {
  CASTLE_DEFENDER_CAP,
  lordGarrisonCastle,
  loadUnits,
  withUnits,
} from "@/lib/units";
import {
  getUserMissionKey,
  isCastleEventKey,
  isTerritoryEnabled,
  territoryDisabledResponse,
} from "@/lib/territory-gate";

export { isCastleEventKey, territoryDisabledResponse };

// ---------------------------------------------------------------------------
// 상수 (기획 확정안)
// ---------------------------------------------------------------------------

export type CastleClass = "slave" | "commoner" | "knight" | "noble" | "lord";

const CLASS_ORDER: Record<CastleClass, number> = {
  slave: 0,
  commoner: 1,
  knight: 2,
  noble: 3,
  lord: 4,
};

export const TRANSFER_COST = 100;
export const UNIT_TRAINING_COST = 50;

const CASTLE_HP: Record<CastleKind, number> = { lord: 5, noble: 3, harbor: 3, station: 3 };

/** 신하는 요새·항구·역참에만 둔다: 영주성은 그 영주 한 사람의 본거지다. */
export const CASTLE_MEMBER_CAP: Record<CastleKind, number> = {
  lord: 0,
  noble: 15,
  harbor: 15,
  station: 15,
};

export const JOIN_RADIUS_M = 100;
export const TRANSFER_COOLDOWN_DAYS = 30;
export const JOIN_APPROVAL_EXPIRE_HOURS = 48;
export const INACTIVITY_DEMOTE_DAYS = 7;
export const CONQUEST_INFLUENCE_SHARE = 0.2;

// 시즌: 4주. 시작일은 운영 확정 전까지 상수.
export const SEASON_START_MS = Date.parse("2026-11-02T00:00:00+09:00");
export const SEASON_MS = 28 * 24 * 3600 * 1000;

export function currentSeasonId(now = Date.now()): number {
  if (!Number.isFinite(SEASON_START_MS)) {
    return 1;
  }
  return Math.max(1, Math.floor((now - SEASON_START_MS) / SEASON_MS) + 1);
}

/** 이번 시즌이 끝나는 시각. 그때 요새는 주인 없는 성이 된다. */
export const seasonEndsAt = (): number => SEASON_START_MS + currentSeasonId() * SEASON_MS;

// ---------------------------------------------------------------------------
// 트랜잭션/락
// ---------------------------------------------------------------------------

export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * pg_advisory_xact_lock 기반 이름 락. fn 내부는 전부 tx로 수행한다.
 * MissionUser.data(부대·부상·경험치·설정)를 고칠 때는 누구의 것이든 `unit:<userId>`를 잡고 읽은 뒤 쓴다.
 * 잡는 순서: unit → castle → city.
 */
export async function withNamedLock<T>(name: string | readonly string[], fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      for (const one of [...new Set([name].flat())].sort()) await acquirePgLock(tx, one);
      return fn(tx as Tx);
    },
    { maxWait: 10000, timeout: 20000 },
  );
}

export const withCastleLock = <T>(castleKey: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  withNamedLock(`castle:${castleKey.trim()}`, fn);

// ---------------------------------------------------------------------------
// 세션/게이트
// ---------------------------------------------------------------------------

export async function requireSessionUserId(): Promise<string | null> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id?.trim() ?? "";
  return userId.length > 0 ? userId : null;
}

export async function resolveTerritoryContext(
  userId: string,
): Promise<{ missionKey: string } | null> {
  const missionKey = await getUserMissionKey(userId);
  if (!missionKey) {
    return null;
  }
  if (!(await isTerritoryEnabled(missionKey))) {
    return null;
  }
  return { missionKey };
}

// ---------------------------------------------------------------------------
// 좌표
// ---------------------------------------------------------------------------

export function parseLatLon(raw: string | null | undefined): { lat: number; lon: number } | null {
  if (!raw) {
    return null;
  }
  const matches = raw.match(/-?\d+(?:\.\d+)?/g);
  if (!matches || matches.length < 2) {
    return null;
  }
  const lat = Number(matches[0]);
  const lon = Number(matches[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  return { lat, lon };
}

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number): number => (deg * Math.PI) / 180;
  const earth = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * earth * Math.asin(Math.sqrt(a));
}

// ---------------------------------------------------------------------------
// 금 (옛 영향력, MissionUser.score 재활용, atomic). 함수 이름은 호환을 위해 유지.
// ---------------------------------------------------------------------------

export async function getInfluence(db: Tx | typeof prisma, userId: string): Promise<number> {
  const row = await (db as typeof prisma).missionUser.findUnique({
    where: { userId },
    select: { score: true },
  });
  const score = typeof row?.score === "bigint" ? Number(row.score) : Number(row?.score ?? 0);
  return Number.isFinite(score) ? Math.max(0, Math.trunc(score)) : 0;
}

/** 잔액 부족 시 false (차감 없음). 단일 UPDATE라 원자적이다. */
export async function spendInfluence(
  db: Tx | typeof prisma,
  userId: string,
  amount: number,
): Promise<boolean> {
  const cost = Math.max(0, Math.trunc(amount));
  if (cost <= 0) {
    return true;
  }
  const affected = await (db as typeof prisma).$executeRaw`
    UPDATE "MissionUser"
    SET score = COALESCE(score, 0) - ${cost}
    WHERE "userId" = ${userId} AND COALESCE(score, 0) >= ${cost}
  `;
  return Number(affected) === 1;
}

/** 받는 사람의 창고 한도까지만 적립한다 (성 기록이 없으면 시작 창고 Lv.1). 이미 한도를 넘긴 금은 줄이지 않는다. */
export async function grantInfluence(
  db: Tx | typeof prisma,
  userId: string,
  amount: number,
): Promise<void> {
  const gain = Math.max(0, Math.trunc(amount));
  if (gain <= 0) {
    return;
  }
  await (db as typeof prisma).$executeRaw`
    UPDATE "MissionUser"
    SET score = GREATEST(COALESCE(score, 0), LEAST(
      ${STORAGE_BASE}::int + ${STORAGE_PER_LEVEL}::int * COALESCE((
        SELECT (c.data #>> '{buildings,storehouse}')::int FROM "TerritoryCity" c WHERE c."userId" = ${userId}
      ), 1),
      COALESCE(score, 0) + ${gain}::int
    ))
    WHERE "userId" = ${userId}
  `;
}

/** 잔액이 모자라도 바닥(0)까지 차감한다 (패자 부담금 등). */
export async function loseInfluence(
  db: Tx | typeof prisma,
  userId: string,
  amount: number,
): Promise<void> {
  const loss = Math.max(0, Math.trunc(amount));
  if (loss <= 0) {
    return;
  }
  await (db as typeof prisma).$executeRaw`
    UPDATE "MissionUser"
    SET score = GREATEST(0, COALESCE(score, 0) - ${loss})
    WHERE "userId" = ${userId}
  `;
}

// ---------------------------------------------------------------------------
// 계급
// ---------------------------------------------------------------------------

export function normalizeClass(value: unknown): CastleClass {
  if (value === "commoner" || value === "knight" || value === "noble" || value === "lord") {
    return value;
  }
  return "slave";
}

export function classAtLeast(actual: CastleClass, required: CastleClass): boolean {
  return CLASS_ORDER[actual] >= CLASS_ORDER[required];
}

export async function getUserClass(db: Tx | typeof prisma, userId: string): Promise<CastleClass> {
  const row = await (db as typeof prisma).missionTeam.findFirst({
    where: { userId },
    orderBy: { id: "desc" },
    select: { classId: true },
  });
  return normalizeClass(row?.classId);
}

interface UserStats {
  /** 모든 지휘관(영주·부대)의 전투 승리 합계 */
  wins: number;
  /** 지휘관 중 최고 레벨 (전투 기록이 없으면 1) */
  maxCommanderLevel: number;
  lastActiveAt: number | null;
}

/** MissionUser.data.commanders(지휘관 성장 기록)에서 승리 합계·최고 레벨을 읽는다. */
export function readBattleProgress(data: unknown): { wins: number; maxCommanderLevel: number; lastBattleAt: number | null } {
  let wins = 0;
  let maxCommanderLevel = 1;
  let lastBattleAt: number | null = null;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    const commanders = record.commanders;
    if (commanders && typeof commanders === "object" && !Array.isArray(commanders)) {
      for (const [id, value] of Object.entries(commanders as Record<string, unknown>)) {
        if (!value || typeof value !== "object") {
          continue;
        }
        const entry = value as { wins?: unknown; xp?: unknown };
        if (typeof entry.wins === "number" && Number.isFinite(entry.wins)) {
          wins += Math.max(0, Math.floor(entry.wins));
        }
        if (typeof entry.xp === "number" && Number.isFinite(entry.xp)) {
          maxCommanderLevel = Math.max(maxCommanderLevel, levelFromXp(Math.max(0, entry.xp), id));
        }
      }
    }
    if (typeof record.lastBattleAt === "number" && Number.isFinite(record.lastBattleAt)) {
      lastBattleAt = record.lastBattleAt;
    }
  }
  return { wins, maxCommanderLevel, lastBattleAt };
}

export async function getUserStats(
  db: Tx | typeof prisma,
  userId: string,
  missionKey: string,
): Promise<UserStats> {
  const client = db as typeof prisma;
  // 활동 시각: 점수 기록(공성·수비·이적 기록 등)과 마지막 전투 중 늦은 쪽.
  const [aggRows, userRow] = await Promise.all([
    client.$queryRaw<Array<{ lastActive: Date | null }>>`
      SELECT MAX(s.scoredate) AS "lastActive"
      FROM "ARMissionUserScore" s
      WHERE s."UserId" = ${userId}
        AND TRIM(COALESCE(s."ARMissionKey", '')) = ${missionKey}
    `,
    client.missionUser.findUnique({ where: { userId }, select: { data: true } }),
  ]);
  const progress = readBattleProgress(userRow?.data);
  const scoreActive = aggRows[0]?.lastActive instanceof Date ? aggRows[0].lastActive.getTime() : null;
  const lastActiveAt =
    scoreActive === null ? progress.lastBattleAt : progress.lastBattleAt === null ? scoreActive : Math.max(scoreActive, progress.lastBattleAt);
  return {
    wins: progress.wins,
    maxCommanderLevel: progress.maxCommanderLevel,
    lastActiveAt,
  };
}

/** 계급 승급·영주성 창시 조건 (전투 기록 기준). */
export const PROMOTION_RULES = {
  commoner: { wins: 3, level: 2 },
  knight: { wins: 10, castles: 1 },
  noble: { wins: 30, level: 5, castles: 3 },
} as const;

export async function countOwnedCastles(
  db: Tx | typeof prisma,
  userId: string,
  missionKey: string,
): Promise<number> {
  const rows = await (db as typeof prisma).aRMissionEvent.findMany({
    where: { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" } },
    select: { string_param1: true },
  });
  return rows.filter((row) => parseCastleThisSeason(row.string_param1)?.owner === userId).length;
}

/**
 * Lazy 승급/강등. 액션 시점에 호출한다. 조건은 전투 기록 기준 (PROMOTION_RULES).
 * - commoner: 승리 3 + 지휘관 2레벨 / knight: 성 1 + 승리 10
 * - noble: 승리 30 + 지휘관 5레벨 + (성 3 or 승리 상위 10%)
 * - lord는 정복 경로로만 부여, 여기서는 유지조건(보유 1+) 미달 시 noble로
 * - 7일 무활동 시 1단계 강등 (slave 제외)
 */
export async function refreshUserClass(
  db: Tx | typeof prisma,
  userId: string,
  missionKey: string,
): Promise<CastleClass> {
  const client = db as typeof prisma;
  const current = await getUserClass(client, userId);
  const stats = await getUserStats(client, userId, missionKey);
  const owned = await countOwnedCastles(client, userId, missionKey);

  let next: CastleClass = current;

  const inactive =
    stats.lastActiveAt !== null &&
    Date.now() - stats.lastActiveAt > INACTIVITY_DEMOTE_DAYS * 24 * 3600 * 1000;
  if (inactive && current !== "slave") {
    const order: CastleClass[] = ["slave", "commoner", "knight", "noble", "lord"];
    next = order[Math.max(0, CLASS_ORDER[current] - 1)];
  } else if (
    current === "slave" &&
    stats.wins >= PROMOTION_RULES.commoner.wins &&
    stats.maxCommanderLevel >= PROMOTION_RULES.commoner.level
  ) {
    next = "commoner";
  } else if (
    current === "commoner" &&
    owned >= PROMOTION_RULES.knight.castles &&
    stats.wins >= PROMOTION_RULES.knight.wins
  ) {
    next = "knight";
  } else if (
    current === "knight" &&
    stats.wins >= PROMOTION_RULES.noble.wins &&
    stats.maxCommanderLevel >= PROMOTION_RULES.noble.level &&
    (owned >= PROMOTION_RULES.noble.castles || (await isTopByWins(client, userId, missionKey, stats.wins)))
  ) {
    next = "noble";
  }

  // 유지조건
  if (next === "noble" && owned < 1) {
    next = "knight";
  }
  if (next === "lord" && owned < 1) {
    next = "noble";
  }

  if (next !== current) {
    await client.missionTeam.updateMany({
      where: { userId },
      data: { classId: next },
    });
  }
  return next;
}

/** 같은 미션 사용자 중 전투 승리 상위 10% 인지. */
async function isTopByWins(
  db: typeof prisma,
  userId: string,
  missionKey: string,
  myWins: number,
): Promise<boolean> {
  if (myWins <= 0) {
    return false;
  }
  const rows = await db.missionUser.findMany({
    where: { ARMissionKey: missionKey },
    select: { userId: true, data: true },
  });
  if (rows.length === 0) {
    return false;
  }
  const higher = rows.filter((r) => r.userId !== userId && readBattleProgress(r.data).wins > myWins).length;
  return higher + 1 <= Math.max(1, Math.ceil(rows.length * 0.1));
}

// ---------------------------------------------------------------------------
// 성 메타/설정
// ---------------------------------------------------------------------------

/** lord 영주성, noble 요새, harbor 항구·station 역참 (전국 고정 자리, 점령만 할 수 있다) */
export type CastleKind = "lord" | "noble" | "harbor" | "station";

export interface CastleMeta {
  owner: string | null;
  kind: CastleKind;
  dong: string;
  hp: number;
  maxHp: number;
  garrison: number;
  defenderIds?: string[];
  siegeWins: number;
  seasonId: number;
  /** 공사가 끝나는 시각(ms). 공사 없이 세운 성에는 없다. */
  readyAt?: number;
  /** readyAt에서 정해진다: 공사 중이면 pending */
  status: "active" | "pending";
  createdAt: string;
}

/** 성 설정 (string_param2 JSON). 옛 퀴즈 필드(pool/game/difficulty/cutline)는 읽을 때 무시한다. */
export interface CastleSettings {
  joinMode: "auto" | "manual";
}

export function parseCastleMeta(raw: string | null | undefined): CastleMeta | null {
  if (!raw) {
    return null;
  }
  try {
    const v = JSON.parse(raw) as Partial<CastleMeta>;
    if (v.kind !== "lord" && v.kind !== "noble" && v.kind !== "harbor" && v.kind !== "station") {
      return null;
    }
    if (typeof v.dong !== "string" || v.dong.trim().length === 0) {
      return null;
    }
    const hp = Math.max(0, Math.trunc(Number(v.hp)));
    const maxHp = Math.max(1, Math.trunc(Number(v.maxHp)));
    const readyAt = typeof v.readyAt === "number" && Number.isFinite(v.readyAt) ? v.readyAt : undefined;
    return {
      owner: typeof v.owner === "string" && v.owner.trim() ? v.owner : null,
      kind: v.kind,
      dong: v.dong.trim(),
      hp: Math.min(hp, maxHp),
      maxHp,
      garrison: Math.max(0, Math.trunc(Number(v.garrison ?? 0))),
      defenderIds: Array.isArray(v.defenderIds) ? v.defenderIds.filter((id): id is string => typeof id === "string").slice(0, CASTLE_DEFENDER_CAP) : undefined,
      siegeWins: Math.max(0, Math.trunc(Number(v.siegeWins ?? 0))),
      seasonId: Math.max(1, Math.trunc(Number(v.seasonId ?? currentSeasonId()))),
      readyAt,
      status: readyAt !== undefined && readyAt > Date.now() ? "pending" : "active",
      createdAt: typeof v.createdAt === "string" ? v.createdAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/** 영주성은 다음 시즌에도 같은 소유권과 주둔 상태로 존속한다. */
export function isCastleInSeason(meta: CastleMeta, seasonId: number): boolean {
  return meta.kind === "lord" || meta.seasonId === seasonId;
}

/** 지난 시즌의 요새와 항구는 주인 없는 성이 된다. */
const abandonedCastle = (meta: CastleMeta, seasonId: number): CastleMeta => ({
  ...meta, owner: null, hp: meta.maxHp, garrison: 0, defenderIds: [], siegeWins: 0, seasonId, readyAt: undefined, status: "active",
});

/** 지난 시즌의 요새를 주인 없는 성으로 읽는다 (저장은 ensureCastleSeason이 한다). */
export function parseCastleThisSeason(raw: string | null | undefined): CastleMeta | null {
  const meta = parseCastleMeta(raw);
  const seasonId = currentSeasonId();
  return !meta || isCastleInSeason(meta, seasonId) ? meta : abandonedCastle(meta, seasonId);
}

export function serializeCastleMeta(meta: CastleMeta): string {
  return JSON.stringify(meta).slice(0, 1200);
}

export function parseCastleSettings(raw: string | null | undefined): CastleSettings {
  const fallback: CastleSettings = {
    joinMode: "auto",
  };
  if (!raw) {
    return fallback;
  }
  try {
    const v = JSON.parse(raw) as Partial<CastleSettings> | null;
    return {
      joinMode: v?.joinMode === "manual" ? "manual" : "auto",
    };
  } catch {
    return fallback;
  }
}

const newCastleMeta = (owner: string | null, kind: CastleKind, dong: string, readyAt?: number): CastleMeta => ({
  owner, kind, dong, hp: CASTLE_HP[kind], maxHp: CASTLE_HP[kind], garrison: 0, siegeWins: 0, seasonId: currentSeasonId(),
  readyAt, status: readyAt ? "pending" : "active", createdAt: new Date().toISOString(),
});
const neutralTownMeta = (town: TownSite): CastleMeta => newCastleMeta(null, town.kind, town.dong);

export interface LoadedCastle {
  castleKey: string;
  lat: number;
  lon: number;
  name: string;
  hpMirrored: number;
  meta: CastleMeta;
  settings: CastleSettings;
  /** 항구·역참의 내정 (parseTownCity로 읽는다) */
  townCity?: string | null;
}

export async function loadCastle(
  db: Tx | typeof prisma,
  castleKey: string,
  missionKey: string,
): Promise<LoadedCastle | null> {
  const client = db as typeof prisma;
  const key = castleKey.trim();
  if (!isCastleEventKey(key)) {
    return null;
  }
  const [gps, event] = await Promise.all([
    client.aRMissionGPS.findFirst({
      where: { EventKey: key, ARMissionKey: missionKey },
    }),
    client.aRMissionEvent.findFirst({
      where: { EventKey: key, ARMissionKey: missionKey },
    }),
  ]);
  const town = TOWN_BY_KEY.get(key);
  if (town && !event) {
    const meta = neutralTownMeta(town);
    return { castleKey: key, lat: town.lat, lon: town.lon, name: town.name, hpMirrored: meta.hp, meta, settings: { joinMode: "manual" }, townCity: null };
  }
  if (!gps || !event) {
    return null;
  }
  const meta = parseCastleMeta(event.string_param1);
  if (!meta) {
    return null;
  }
  const coords = town ?? parseLatLon(gps.location);
  if (!coords) {
    return null;
  }
  return {
    castleKey: key,
    lat: coords.lat,
    lon: coords.lon,
    name: gps.locationname?.trim() || key,
    hpMirrored: event.int_param1 ?? meta.hp,
    meta,
    settings: parseCastleSettings(event.string_param2),
    ...(town ? { townCity: event.string_param3 } : {}),
  };
}

/** 성의 주인이 바뀌거나 사라지면 신하와 신청자의 소속을 푼다: 새 주인의 신하로 저절로 넘어가지 않는다. */
const releaseVassals = (tx: Tx, castleKey: string): Promise<unknown> =>
  tx.missionTeam.updateMany({ where: { teamId: castleKey }, data: { teamId: null, Features: "" } });

/** 이전 시즌의 요새는 처음 조회할 때 중립화한다. */
export async function ensureCastleSeason(
  tx: Tx,
  castleKey: string,
  missionKey: string,
): Promise<LoadedCastle | null> {
  const castle = await loadCastle(tx, castleKey, missionKey);
  if (!castle) {
    return null;
  }
  const seasonId = currentSeasonId();
  if (isCastleInSeason(castle.meta, seasonId)) {
    return castle;
  }
  const reset = abandonedCastle(castle.meta, seasonId);
  await tx.aRMissionEvent.updateMany({
    where: { EventKey: castleKey, ARMissionKey: missionKey },
    data: { int_param1: reset.maxHp, string_param1: serializeCastleMeta(reset) },
  });
  if (castle.meta.owner && castle.meta.garrison > 0) await returnGarrisonedUnitsHome(tx, castle.meta.owner, castleKey);
  await releaseVassals(tx, castleKey);
  return { ...castle, meta: reset, hpMirrored: reset.maxHp };
}

// ---------------------------------------------------------------------------
// 축성 (본거지 영주성·요새 공통)
// ---------------------------------------------------------------------------

export interface CastleSite {
  key: string;
  meta: CastleMeta;
  lat: number;
  lon: number;
}

/** 이미 있는 모든 성의 자리. 두 사람이 동시에 가까운 자리를 잡지 않게 미션 단위로 잠근다 (city 잠금 뒤에 잡는다). */
export async function lockCastleSites(tx: Tx, missionKey: string): Promise<CastleSite[]> {
  await acquirePgLock(tx, `castle-create:${missionKey}`);
  const where = { ARMissionKey: missionKey, EventKey: { startsWith: "castle-" } };
  const [events, gps] = await Promise.all([
    tx.aRMissionEvent.findMany({ where, select: { EventKey: true, string_param1: true } }),
    tx.aRMissionGPS.findMany({ where, select: { EventKey: true, location: true } }),
  ]);
  const placed = new Map(gps.map((row) => [row.EventKey, parseLatLon(row.location)]));
  const sites = events.flatMap((row): CastleSite[] => {
    const meta = parseCastleThisSeason(row.string_param1);
    const at = placed.get(row.EventKey);
    return row.EventKey && meta && at ? [{ key: row.EventKey, meta, ...at }] : [];
  });
  const stored = new Set(sites.map(({ key }) => key));
  // 아직 아무도 공격하지 않은 항구와 역참도 자리를 차지한다
  return [...sites, ...TOWNS.filter(({ key }) => !stored.has(key)).map((h) => ({ key: h.key, meta: neutralTownMeta(h), lat: h.lat, lon: h.lon }))];
}

/** 공성을 시작하기 전에 중립 항구·역참의 줄을 만든다. castle 잠금을 잡은 상태에서 부른다. */
export async function ensureTownRow(tx: Tx, missionKey: string, castleKey: string): Promise<void> {
  const town = TOWN_BY_KEY.get(castleKey);
  if (!town || await tx.aRMissionEvent.findFirst({ where: { EventKey: castleKey, ARMissionKey: missionKey }, select: { id: true } })) return;
  await placeCastle(tx, missionKey, castleKey, town, neutralTownMeta(town), null);
}

/** 성 하나를 지도에 올린다. lockCastleSites로 잠근 트랜잭션 안에서 부른다. */
export async function createCastle(
  tx: Tx,
  missionKey: string,
  sites: readonly CastleSite[],
  castle: { owner: string; kind: CastleKind; dong: string; name: string; lat: number; lon: number; readyAt?: number },
): Promise<string> {
  const prefix = `castle-${castle.dong}-`;
  const last = Math.max(0, ...sites.flatMap(({ key }) => key.startsWith(prefix) ? [Number(key.slice(prefix.length)) || 0] : []));
  const castleKey = `${prefix}${last + 1}`;
  await placeCastle(tx, missionKey, castleKey, castle, newCastleMeta(castle.owner, castle.kind, castle.dong, castle.readyAt), castle.dong);
  return castleKey;
}

/** 성의 지도 자리와 성 정보 줄을 만든다. param3은 항구·역참이면 내정, 그 밖은 동 번호다. */
async function placeCastle(
  tx: Tx, missionKey: string, castleKey: string, castle: { name: string; lat: number; lon: number }, meta: CastleMeta, param3: string | null,
): Promise<void> {
  // 요새는 길목을 막는 성이라, 지나가던 사람이 바로 신하가 되어 통과하지 못하게 승인제로 시작한다
  const settings: CastleSettings = { joinMode: meta.kind === "lord" ? "auto" : "manual" };
  await tx.aRMissionGPS.create({
    data: {
      EventKey: castleKey,
      ARMissionKey: missionKey,
      location: `${castle.lat.toFixed(6)},${castle.lon.toFixed(6)}`,
      locationname: castle.name,
      SpotPrefab: "castle",
      SpotVisitedPrefab: "castle-visited",
      MinimapMarkerPrefab: "castle-mini",
    },
  });
  await tx.aRMissionEvent.create({
    data: {
      EventKey: castleKey,
      ARMissionKey: missionKey,
      // 성은 EventKey의 castle- prefix로 식별한다 (EventType은 표시용 "castle").
      EventType: "castle",
      EventURI: "",
      QuizCount: 0,
      int_param1: meta.hp,
      string_param1: serializeCastleMeta(meta),
      string_param2: JSON.stringify(settings),
      string_param3: param3,
      string_param4: "",
      string_param5: "",
      string_param6: "",
    },
  });
}

// ---------------------------------------------------------------------------
// 입성 공통 (join route + 부대 join action 공용)
// ---------------------------------------------------------------------------

/** 승인된 플레이어만 한 명씩 집계한다. 신하 정원을 셀 때는 성주를 제외한다. */
export function activeCastleMembers<T extends { userId: string | null; Features: string | null }>(
  rows: readonly T[], excludeUserId?: string | null,
): T[] {
  const seen = new Set<string>();
  return rows.filter(({ userId, Features }) => {
    if (!userId || userId === excludeUserId || Features?.startsWith("join-pending:") || seen.has(userId)) return false;
    seen.add(userId);
    return true;
  });
}

/** 남의 성에 신하로 들어간다. fromCastle은 지금 섬기는 성(이적). 승인제 성이면 성주가 받아 줄 때까지 기다린다. */
export async function performJoin(
  tx: Tx,
  missionKey: string,
  userId: string,
  klass: CastleClass,
  castle: LoadedCastle,
  fromCastle: string | null,
): Promise<{ pending: boolean }> {
  if (!castle.meta.owner) throw new Error("no_owner");
  if (castle.meta.owner === userId) throw new Error("own_castle_membership");
  if (fromCastle) {
    const lastMove = await tx.aRMissionUserScore.findFirst({
      where: {
        UserId: userId,
        ARMissionKey: missionKey,
        answer: { startsWith: "moved:" },
      },
      orderBy: { scoredate: "desc" },
      select: { scoredate: true },
    });
    if (
      lastMove?.scoredate instanceof Date &&
      Date.now() - lastMove.scoredate.getTime() < TRANSFER_COOLDOWN_DAYS * 24 * 3600 * 1000
    ) {
      throw new Error("transfer_cooldown");
    }
    const paid = await spendInfluence(tx, userId, TRANSFER_COST);
    if (!paid) {
      throw new Error("funds");
    }
    await tx.aRMissionUserScore.create({
      data: {
        UserId: userId,
        EventKey: castle.castleKey,
        ARMissionKey: missionKey,
        answer: `moved:${fromCastle}->${castle.castleKey}`.slice(0, 255),
        score: 0,
        scoredate: new Date(),
        islastscore: 0,
      },
    });
  }

  const members = await tx.missionTeam.findMany({
    where: { teamId: castle.castleKey },
    select: { userId: true, Features: true },
  });
  const active = activeCastleMembers(members, castle.meta.owner).length;
  if (active >= CASTLE_MEMBER_CAP[castle.meta.kind]) {
    throw new Error("capacity");
  }

  const pending = castle.settings.joinMode === "manual";
  const membership = { teamId: castle.castleKey, classId: klass, Features: pending ? `join-pending:${Date.now()}` : "" };
  const { count } = await tx.missionTeam.updateMany({ where: { userId }, data: membership });
  if (count === 0) await tx.missionTeam.create({ data: { ARMissionKey: missionKey, userId, ...membership } });
  return { pending };
}

// ---------------------------------------------------------------------------
// 성 데미지 공통 (부대 공성 touch 공용)
// ---------------------------------------------------------------------------

export interface CastleDamageResult {
  hp: number;
  maxHp: number;
  conquered: boolean;
  /** 영주성은 차지하지 않고 무너뜨린다 (한 사람당 영주성 1개). 무너졌으면 true */
  razed?: boolean;
  prevOwner: string | null;
}

/** 내가 점령한 항구와 그 내정 자료 */
export async function ownedHarbors(db: Pick<Tx, "aRMissionEvent">, userId: string, missionKey: string): Promise<Array<{ key: string; city: string | null }>> {
  const rows = await db.aRMissionEvent.findMany({
    where: { ARMissionKey: missionKey, EventKey: { startsWith: HARBOR_KEY_PREFIX }, string_param1: { contains: userId } },
    select: { EventKey: true, string_param1: true, string_param3: true },
  });
  return rows.flatMap((row) => row.EventKey && parseCastleMeta(row.string_param1)?.owner === userId ? [{ key: row.EventKey, city: row.string_param3 }] : []);
}

/** 정복 시 이전 주인의 해당 성 주둔 부대를 본거지로 자동 귀환시킨다. */
export async function returnGarrisonedUnitsHome(tx: Tx, ownerId: string, castleKey: string): Promise<void> {
  await acquirePgLock(tx, `unit:${ownerId}`);
  const prev = await tx.missionUser.findUnique({
    where: { userId: ownerId },
    select: { data: true },
  });
  const units = loadUnits(prev?.data);
  const releaseLord = lordGarrisonCastle(prev?.data) === castleKey;
  let changed = releaseLord;
  const next = units.map((s) => {
    if (s.state === "garrisoned" && s.castleKey === castleKey) {
      changed = true;
      return {
        ...s,
        state: "field" as const,
        castleKey: null,
        lat: s.hq.lat,
        lon: s.hq.lon,
        lastMoveAt: Date.now(),
      };
    }
    return s;
  });
  if (changed) {
    await tx.missionUser.update({
      where: { userId: ownerId },
      data: { data: { ...withUnits(prev?.data, next), ...(releaseLord ? { lordGarrisonCastle: null } : {}) } },
    });
  }
}

/** 원군 기록 파싱 (동맹 payload JSON). */
function parseReinforcements(raw: string | null | undefined): Array<{ castleKey: string; unitId: string; lenderUserId: string }> {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as { reinforcements?: unknown };
    if (!Array.isArray(v?.reinforcements)) return [];
    return v.reinforcements
      .filter(
        (r): r is { castleKey: string; unitId: string; lenderUserId: string } =>
          typeof r === "object" &&
          r !== null &&
          typeof (r as { castleKey?: unknown }).castleKey === "string" &&
          typeof (r as { unitId?: unknown }).unitId === "string" &&
          typeof (r as { lenderUserId?: unknown }).lenderUserId === "string",
      )
      .map((r) => ({ castleKey: r.castleKey, unitId: r.unitId, lenderUserId: r.lenderUserId }));
  } catch {
    return [];
  }
}

/** 정복·할양 시 해당 성의 원군을 본거지로 귀환시키고 기록을 지운다. */
async function returnReinforcedUnitsHome(tx: Tx, missionKey: string, castleKey: string): Promise<void> {
  const rows = await tx.territoryDiplomacy.findMany({
    where: { missionKey, type: "alliance", status: "active" },
    select: { id: true, payload: true },
  });
  for (const row of rows) {
    const all = parseReinforcements(row.payload);
    const mine = all.filter((r) => r.castleKey === castleKey);
    if (mine.length === 0) continue;
    const rest = all.filter((r) => r.castleKey !== castleKey);
    await acquireUserLocks(tx, "unit", mine.map((r) => r.lenderUserId));
    for (const rec of mine) {
      const lender = await tx.missionUser.findUnique({
        where: { userId: rec.lenderUserId },
        select: { data: true },
      });
      const units = loadUnits(lender?.data);
      let changed = false;
      const next = units.map((u) => {
        if (u.id === rec.unitId && u.state === "garrisoned" && u.castleKey === castleKey) {
          changed = true;
          return { ...u, state: "field" as const, castleKey: null, lat: u.hq.lat, lon: u.hq.lon, lastMoveAt: Date.now() };
        }
        return u;
      });
      if (changed) {
        await tx.missionUser.update({
          where: { userId: rec.lenderUserId },
          data: { data: withUnits(lender?.data, next) },
        });
      }
    }
    await tx.territoryDiplomacy.update({
      where: { id: row.id },
      data: { payload: JSON.stringify({ reinforcements: rest }).slice(0, 2000) },
    });
  }
}

/** 동맹 해체·파기 시 원군 전원 귀환 + 기록 초기화. 파기 페널티와 함께 호출. */
export async function clearAllianceReinforcements(tx: Tx, allianceId: string): Promise<void> {
  const row = await tx.territoryDiplomacy.findUnique({ where: { id: allianceId }, select: { payload: true } });
  if (!row) return;
  const all = parseReinforcements(row.payload);
  await acquireUserLocks(tx, "unit", all.map((r) => r.lenderUserId));
  for (const rec of all) {
    const lender = await tx.missionUser.findUnique({
      where: { userId: rec.lenderUserId },
      select: { data: true },
    });
    const units = loadUnits(lender?.data);
    let changed = false;
    const next = units.map((u) => {
      if (u.id === rec.unitId && u.state === "garrisoned" && u.castleKey === rec.castleKey) {
        changed = true;
        return { ...u, state: "field" as const, castleKey: null, lat: u.hq.lat, lon: u.hq.lon, lastMoveAt: Date.now() };
      }
      return u;
    });
    if (changed) {
      await tx.missionUser.update({
        where: { userId: rec.lenderUserId },
        data: { data: withUnits(lender?.data, next) },
      });
    }
  }
  await tx.territoryDiplomacy.update({
    where: { id: allianceId },
    data: { payload: JSON.stringify({ reinforcements: [] }).slice(0, 2000) },
  });
}

/** 해당 성의 원군 목록 (활성 동맹 한정). 수비 편성 합류용. */
export interface ReinforcementRecord {
  allianceId: string;
  castleKey: string;
  unitId: string;
  lenderUserId: string;
}

export async function listReinforcements(
  db: Tx | typeof prisma,
  missionKey: string,
  castleKey: string,
): Promise<ReinforcementRecord[]> {
  const rows = await (db as typeof prisma).territoryDiplomacy.findMany({
    where: { missionKey, type: "alliance", status: "active", payload: { contains: JSON.stringify(castleKey) } },
    orderBy: { id: "asc" },
    select: { id: true, payload: true },
  });
  const out: ReinforcementRecord[] = [];
  for (const row of rows) {
    for (const r of parseReinforcements(row.payload)) {
      if (r.castleKey === castleKey) out.push({ allianceId: row.id, ...r });
    }
  }
  return out;
}

/** 이 성에 부대를 둘 수 있는 사람들(주인·신하·원군). 성을 빼앗기 전에, 성 잠금보다 먼저 이들의 unit 잠금을 잡는다. */
export async function castleTroopOwners(db: Tx | typeof prisma, missionKey: string, castleKey: string): Promise<string[]> {
  const client = db as typeof prisma;
  const [castle, members, lenders] = await Promise.all([
    loadCastle(db, castleKey, missionKey),
    client.missionTeam.findMany({ where: { teamId: castleKey }, select: { userId: true } }),
    listReinforcements(db, missionKey, castleKey),
  ]);
  return [castle?.meta.owner, ...members.map((m) => m.userId), ...lenders.map((r) => r.lenderUserId)].filter((id): id is string => !!id);
}

/** 해당 성에 주둔 중인 원군 수 (공성 쿨다운 가산용). */
export async function countReinforced(db: Tx | typeof prisma, missionKey: string, castleKey: string): Promise<number> {
  return (await listReinforcements(db, missionKey, castleKey)).length;
}

/** 해당 성의 모든 공성 게이지 초기화 (정복·시즌 리셋용). */
export async function clearSiegeGauges(tx: Tx, missionKey: string, castleKey: string): Promise<void> {
  await tx.territorySiege.deleteMany({ where: { missionKey, castleKey } });
}

/**
 * 영주성 함락: 한 사람당 영주성은 1개라서 차지하지 않고 무너뜨린다.
 * 성(지도 위치·성 정보)을 지우고, 그 성에 있던 부대는 모두 돌려보내며, 소속도 풀어 준다.
 * 이전 주인은 다시 영주성을 지어야 내정을 이어 갈 수 있다 (새 본거지는 무료).
 */
async function razeLordCastle(
  tx: Tx,
  missionKey: string,
  castle: LoadedCastle,
  attackerId: string,
): Promise<CastleDamageResult> {
  const prevOwner = castle.meta.owner;
  const key = castle.castleKey;
  // 성 소속(주인·신하)의 주둔 부대와 동맹 원군을 먼저 돌려보낸다.
  const members = await tx.missionTeam.findMany({
    where: { teamId: key },
    select: { userId: true },
  });
  const holders = new Set<string>(members.map((m) => m.userId ?? "").filter(Boolean));
  if (prevOwner) holders.add(prevOwner);
  for (const holder of holders) await returnGarrisonedUnitsHome(tx, holder, key);
  await returnReinforcedUnitsHome(tx, missionKey, key);

  await tx.aRMissionGPS.deleteMany({ where: { ARMissionKey: missionKey, EventKey: key } });
  await tx.aRMissionEvent.deleteMany({ where: { ARMissionKey: missionKey, EventKey: key } });

  // 소속 정리: 성 소속 귀족은 기사로, 성을 모두 잃은 영주는 귀족으로 내려가고, 소속은 풀린다.
  await tx.missionTeam.updateMany({
    where: { teamId: key, classId: "noble", userId: { not: attackerId } },
    data: { classId: "knight" },
  });
  if (prevOwner && prevOwner !== attackerId) {
    const prevOwned = await countOwnedCastles(tx, prevOwner, missionKey);
    if (prevOwned === 0) {
      await tx.missionTeam.updateMany({
        where: { userId: prevOwner, classId: "lord" },
        data: { classId: "noble" },
      });
    }
  }
  await releaseVassals(tx, key);

  // 시즌 전적: 정복 1회. 영주성을 함락한 공격자는 영주 계급을 얻는다 (소속 성은 그대로).
  await recordConquest(tx, missionKey, currentSeasonId(), attackerId);
  const attackerRow = await tx.missionTeam.findFirst({ where: { userId: attackerId }, select: { id: true } });
  if (attackerRow) {
    await tx.missionTeam.updateMany({ where: { userId: attackerId }, data: { classId: "lord" } });
  } else {
    await tx.missionTeam.create({
      data: { ARMissionKey: missionKey, userId: attackerId, teamId: null, classId: "lord", Features: "" },
    });
  }
  return { hp: 0, maxHp: castle.meta.maxHp, conquered: true, razed: true, prevOwner };
}

/**
 * 성 정복/할양 본체. 소유권 이전 + 주둔 귀환 + 영향력 배분 + 계급 정산을 수행한다.
 * - 게이지 100 도달, 조공 할양, 기존 HP 공성 모두 이 경로로 수렴한다.
 * - skipShare: 조공처럼 영향력을 별도 이전했을 때 20% 추가 징수를 생략한다.
 */
export async function conquerCastle(
  tx: Tx,
  missionKey: string,
  castle: LoadedCastle,
  attackerId: string,
  opts?: { skipShare?: boolean },
): Promise<CastleDamageResult> {
  const prevOwner = castle.meta.owner;
  if (!opts?.skipShare && prevOwner && prevOwner !== attackerId) {
    const defenderInfluence = await getInfluence(tx, prevOwner);
    const share = Math.floor(defenderInfluence * CONQUEST_INFLUENCE_SHARE);
    if (share > 0 && (await spendInfluence(tx, prevOwner, share))) {
      await grantInfluence(tx, attackerId, share);
    }
  }

  if (castle.meta.kind === "lord") {
    return razeLordCastle(tx, missionKey, castle, attackerId);
  }

  const meta = {
    ...castle.meta,
    owner: attackerId,
    hp: castle.meta.maxHp,
    garrison: 0,
    defenderIds: [],
    siegeWins: 0,
    seasonId: currentSeasonId(),
    status: "active" as const,
  };
  await tx.aRMissionEvent.updateMany({
    where: { EventKey: castle.castleKey, ARMissionKey: missionKey },
    data: {
      int_param1: meta.maxHp,
      string_param1: serializeCastleMeta(meta),
      ...(meta.kind === "harbor" || meta.kind === "station" ? { string_param3: capturedTownCity(castle.townCity, Date.now(), meta.kind) } : {}),
    },
  });

  if (prevOwner && prevOwner !== attackerId) {
    await returnGarrisonedUnitsHome(tx, prevOwner, castle.castleKey);
    const prevOwned = await countOwnedCastles(tx, prevOwner, missionKey);
    const prevRow = await tx.missionTeam.findFirst({
      where: { userId: prevOwner },
      select: { classId: true },
    });
    if (prevOwned === 0 && prevRow?.classId === "lord") {
      await tx.missionTeam.updateMany({
        where: { userId: prevOwner },
        data: { classId: "noble" },
      });
    }
    await tx.missionTeam.updateMany({
      where: { teamId: castle.castleKey, classId: "noble", userId: { not: attackerId } },
      data: { classId: "knight" },
    });
  }
  await releaseVassals(tx, castle.castleKey);
  await returnReinforcedUnitsHome(tx, missionKey, castle.castleKey);
  // 시즌 전적: 정복 1회 (HP 공성·게이지·조공 공통).
  await recordConquest(tx, missionKey, currentSeasonId(), attackerId);

  const attackerClass = await getUserClass(tx, attackerId);
  // 여기까지 오는 성은 요새와 항구뿐이다 (영주성은 razeLordCastle에서 무너뜨린다).
  const granted: CastleClass = classAtLeast(attackerClass, "noble") ? attackerClass : "noble";
  const attackerRow = await tx.missionTeam.findFirst({
    where: { userId: attackerId },
    select: { id: true },
  });
  // 성을 얻어도 섬기던 성과의 관계는 그대로다
  if (attackerRow) {
    await tx.missionTeam.updateMany({ where: { userId: attackerId }, data: { classId: granted } });
  } else {
    await tx.missionTeam.create({
      data: { ARMissionKey: missionKey, userId: attackerId, teamId: null, classId: granted, Features: "" },
    });
  }

  return { hp: meta.maxHp, maxHp: meta.maxHp, conquered: true, prevOwner };
}

// ---------------------------------------------------------------------------
// 수확 (일일 정산 lazy)
// ---------------------------------------------------------------------------

/** 성 하나가 하루에 내는 식량 */
export const HARVEST_BASE = 200;
export const HARVEST_SHARE = 0.3;

/** 동 버프. 운영이 직접 편집한다 (기본 1.0). 상업 2.0 / 요새 1.0 */
export const DONG_BUFFS: Record<string, number> = {
  // 예: "11260105": 2.0,
};

export const CLASS_HARVEST_MULT: Record<CastleClass, number> = {
  slave: 0,
  commoner: 1.0,
  knight: 1.0,
  noble: 1.2,
  lord: 1.5,
};
