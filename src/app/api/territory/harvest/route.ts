import { NextResponse } from "next/server";

import { grantFoodInTx } from "@/lib/city-server";
import { acquireUserLocks } from "@/lib/pg-advisory-lock";
import {
  CLASS_HARVEST_MULT,
  DONG_BUFFS,
  HARVEST_BASE,
  HARVEST_SHARE,
  getUserClass,
  loadCastle,
  parseCastleThisSeason,
  requireSessionUserId,
  resolveTerritoryContext,
  territoryDisabledResponse,
  withNamedLock,
  type CastleClass,
} from "@/lib/territory";

type HarvestBody = {
  castleKey?: unknown;
};

/** 한국 날짜 (YYYY-MM-DD). 서버 시계는 UTC다. */
const dayString = (d: Date): string => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

const readHarvestBook = (
  data: unknown,
): { days: Record<string, string>; streaks: Record<string, { lastDay: string; streak: number }> } => {
  const days: Record<string, string> = {};
  const streaks: Record<string, { lastDay: string; streak: number }> = {};
  if (typeof data === "object" && data !== null) {
    const record = data as Record<string, unknown>;
    if (typeof record.harvestDays === "object" && record.harvestDays !== null) {
      for (const [k, v] of Object.entries(record.harvestDays as Record<string, unknown>)) {
        if (typeof v === "string") {
          days[k] = v;
        }
      }
    }
    if (typeof record.harvestStreaks === "object" && record.harvestStreaks !== null) {
      for (const [k, v] of Object.entries(record.harvestStreaks as Record<string, unknown>)) {
        if (typeof v === "object" && v !== null) {
          const r = v as Record<string, unknown>;
          if (typeof r.lastDay === "string" && typeof r.streak === "number") {
            streaks[k] = { lastDay: r.lastDay, streak: Math.max(0, Math.trunc(r.streak)) };
          }
        }
      }
    }
  }
  return { days, streaks };
};

/**
 * 일일 수확 (lazy). 보유 성마다 1일 1회.
 * - 조건: 해당 주 1회 이상 GPS 체크인 (location_updated_at 7일 이내)
 * - 식량 200 × 동버프 × 계급배율 × 연속보유 (3일 +10%, 7일 +25%)
 * - 30%는 소속원 균등 분배, 나머지는 영주
 */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  let body: HarvestBody;
  try {
    body = (await request.json()) as HarvestBody;
  } catch {
    body = {};
  }
  const onlyCastle = typeof body.castleKey === "string" ? body.castleKey.trim() : "";

  const result = await withNamedLock(`unit:${userId}`, async (tx) => {
    const me = await tx.missionUser.findUnique({
      where: { userId },
      select: { location_updated_at: true, data: true },
    });
    if (
      !(me?.location_updated_at instanceof Date) ||
      Date.now() - me.location_updated_at.getTime() > 7 * 24 * 3600 * 1000
    ) {
      // 방치 계정 자동 수확 방지: 주 1회 GPS 체크인 필요
      return null;
    }

    const klass: CastleClass = await getUserClass(tx, userId);
    const today = dayString(new Date());
    const yesterday = dayString(new Date(Date.now() - 24 * 3600 * 1000));
    const book = readHarvestBook(me?.data);

    const events = await tx.aRMissionEvent.findMany({
      where: { ARMissionKey: ctx.missionKey, EventKey: { startsWith: "castle-" } },
      select: { EventKey: true, string_param1: true },
    });
    const targets = events.filter((e) => {
      const meta = parseCastleThisSeason(e.string_param1);
      return (
        meta &&
        meta.owner === userId &&
        meta.status === "active" &&
        (!onlyCastle || (e.EventKey ?? "") === onlyCastle)
      );
    });

    const harvested: Array<{
      castleKey: string;
      yield: number;
      ownerShare: number;
      memberShare: number;
      members: number;
    }> = [];
    const skipped: string[] = [];
    const gains = new Map<string, number>();

    for (const target of targets) {
      const castleKey = target.EventKey ?? "";
      if (book.days[castleKey] === today) {
        skipped.push(castleKey);
        continue;
      }
      const castle = await loadCastle(tx, castleKey, ctx.missionKey);
      if (!castle) {
        skipped.push(castleKey);
        continue;
      }

      const prev = book.streaks[castleKey];
      const streak = prev && prev.lastDay === yesterday ? Math.min(7, prev.streak + 1) : 1;
      const streakMult = streak >= 7 ? 1.25 : streak >= 3 ? 1.1 : 1;
      const buff = DONG_BUFFS[castle.meta.dong] ?? 1.0;
      const mult = CLASS_HARVEST_MULT[klass] ?? 1.0;
      const total = Math.floor(HARVEST_BASE * buff * mult * streakMult);

      const members = await tx.missionTeam.findMany({
        where: { teamId: castleKey },
        select: { userId: true, Features: true },
      });
      const activeMembers = members.filter(
        (m) =>
          m.userId &&
          m.userId !== userId &&
          !(typeof m.Features === "string" && m.Features.startsWith("join-pending:")),
      );

      const each = activeMembers.length > 0 ? Math.floor((total * HARVEST_SHARE) / activeMembers.length) : 0;
      const ownerShare = total - each * activeMembers.length;

      gains.set(userId, (gains.get(userId) ?? 0) + ownerShare);
      for (const m of activeMembers) {
        if (m.userId) gains.set(m.userId, (gains.get(m.userId) ?? 0) + each);
      }

      book.days[castleKey] = today;
      book.streaks[castleKey] = { lastDay: today, streak };
      harvested.push({
        castleKey,
        yield: total,
        ownerShare,
        memberShare: each,
        members: activeMembers.length,
      });
    }

    // 서로의 성에 신하로 있는 두 사람이 동시에 수확해도 막히지 않게 늘 같은 순서로 준다.
    await acquireUserLocks(tx, "city", [...gains.keys()]);
    for (const [id, food] of gains) gains.set(id, await grantFoodInTx(tx, id, ctx.missionKey, food));

    if (harvested.length > 0) {
      const base = typeof me.data === "object" && me.data !== null && !Array.isArray(me.data) ? me.data : {};
      await tx.missionUser.update({
        where: { userId },
        data: { data: { ...base, harvestDays: book.days, harvestStreaks: book.streaks } },
      });
    }
    return { harvested, skipped, gained: gains.get(userId) ?? 0 };
  });
  if (!result) return NextResponse.json({ ok: false, code: "checkin_required" }, { status: 403 });
  return NextResponse.json({ ok: true, ...result });
}
