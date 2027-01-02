import { NextResponse } from "next/server";

import { Prisma } from "@/generated/prisma/client";
import { changedRows } from "@/lib/changed-rows";
import { RESOURCE_KINDS, type GatherJob, type VisibleWorker } from "@/lib/city";
import prisma from "@/lib/prismadb";
import { storedUnitArray, storedWarshipArray } from "@/lib/unit-query";
import { isWarshipId, loadUnits, loadWarships, positionAtMoveTarget } from "@/lib/units";
import { hasArrivedReturn, settleReturnArrivalsFor } from "@/lib/unit-returns";
import {
  parseLatLon,
  requireSessionUserId,
  resolveTerritoryContext,
  territoryDisabledResponse,
} from "@/lib/territory";

/** 화면에서 너무 가까이만 받으면 조금 옮겨도 비어 보이므로 적어도 이만큼은 보낸다 */
const MIN_RADIUS_M = 5_000;

/** 보는 곳 둘레. reach가 null이면 거리를 따지지 않는다. */
interface ViewArea { lat: number; lon: number; lonScale: number; reach: number | null }

/** 두 점을 잇는 네모가 보는 곳 둘레에 걸치는지. 멀리서 떠나 이곳을 지나는 이동도 들어온다. */
const crosses = ({ lat, lon, lonScale, reach }: ViewArea, row: Prisma.Sql, from: [string, string], to: [string, string]): Prisma.Sql => {
  if (reach === null) return Prisma.sql`TRUE`;
  const at = (path: string): Prisma.Sql => Prisma.sql`(${row} #>> ${path.split(".")}::text[])::float8`;
  const span = (a: string, b: string, center: number, half: number): Prisma.Sql =>
    Prisma.sql`LEAST(${at(a)}, ${at(b)}) <= ${center + half}::float8 AND GREATEST(${at(a)}, ${at(b)}) >= ${center - half}::float8`;
  return Prisma.sql`${span(from[0], to[0], lat, reach)} AND ${span(from[1], to[1], lon, reach / lonScale)}`;
};

async function readVisibleWorkers(userId: string, missionKey: string, now: number, area: ViewArea): Promise<VisibleWorker[]> {
  const rows = await changedRows<{ userId: string; nickname: string; job: GatherJob }>(prisma, `workers:${userId}`, Prisma.sql`
    SELECT c."userId", u.nickname, active.job
    FROM "TerritoryCity" c
    JOIN "MissionUser" u ON u."userId" = c."userId" AND u."ARMissionKey" = c."missionKey"
    CROSS JOIN LATERAL jsonb_array_elements(c."activeGathers") AS active(job)
    WHERE c."missionKey" = ${missionKey} AND c."userId" <> ${userId}
      AND c."gathersUntil" > ${now}::bigint
      AND (active.job ->> 'returnAt')::float8 > ${now}::float8
      AND ${crosses(area, Prisma.sql`active.job`, ["fromLat", "fromLon"], ["lat", "lon"])}
    ORDER BY c."userId", active.job ->> 'id'
  `);
  return rows.flatMap(({ userId: ownerId, nickname, job }) => {
    const { kind, lat, lon, fromLat, fromLon, startedAt, arriveAt, doneAt, returnAt, path } = job;
    const coordinatesAndTimes = [lat, lon, fromLat, fromLon, startedAt, arriveAt, doneAt, returnAt];
    if (!RESOURCE_KINDS.includes(kind) || !coordinatesAndTimes.every(Number.isFinite)) {
      return [];
    }
    const validPath = (points: unknown): points is Array<[number, number]> => Array.isArray(points) && points.every((point) =>
      Array.isArray(point) && point.length === 2 && point.every(Number.isFinite));
    return [{
      id: job.id, order: job.order, ownerId, ownerNickname: nickname, kind, lat, lon, fromLat, fromLon, startedAt, arriveAt, doneAt, returnAt,
      path: validPath(path) ? path : undefined,
      homeTrail: validPath(job.homeTrail) ? job.homeTrail : undefined,
    }];
  });
}

/** 같은 미션에 배치된 다른 플레이어의 부대(보는 곳 ?lat=&lon=에서 ?r=m 안의 가까운 200개)와 채집 일꾼. */
export async function GET(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  try {
    const now = Date.now();
    const params = new URL(request.url).searchParams;
    const near = parseLatLon(`${params.get("lat")},${params.get("lon")}`) ?? { lat: 0, lon: 0 };
    const lonScale = Math.cos((near.lat * Math.PI) / 180);
    const radius = Number(params.get("r"));
    const area: ViewArea = { ...near, lonScale, reach: radius > 0 ? Math.max(MIN_RADIUS_M, radius) / 111_320 : null };
    const readUnits = () =>
      changedRows<{ userId: string; nickname: string; units: unknown }>(prisma, `units:${userId}`, Prisma.sql`
        SELECT "userId", nickname,
               jsonb_agg(jsonb_build_object(
                 'id', u->'id', 'name', u->'name', 'state', u->'state',
                 'lat', u->'lat', 'lon', u->'lon', 'hq', u->'hq',
                 'lastMoveAt', u->'lastMoveAt', 'moveTarget', CASE WHEN (u #>> '{moveTarget,endsAt}')::float8 <= ${now}::float8
                   THEN (u->'moveTarget') - '{path,via,rides}'::text[] ELSE u->'moveTarget' END,
                 'injuredUntil', u->'injuredUntil', 'ship', u->'ship'
               ) ORDER BY slot) AS units
        FROM (SELECT "userId", nickname, u, slot
              FROM "MissionUser" CROSS JOIN LATERAL jsonb_array_elements((${storedUnitArray}) || (${storedWarshipArray})) WITH ORDINALITY AS roster(u, slot)
              WHERE "ARMissionKey" = ${ctx.missionKey} AND "userId" <> ${userId} AND u->>'state' = 'field'
                AND jsonb_typeof(u->'lat') = 'number' AND jsonb_typeof(u->'lon') = 'number'
                AND ${crosses(area, Prisma.sql`u`, ["lat", "lon"], ["moveTarget.lat", "moveTarget.lon"])}
              ORDER BY ((u->>'lat')::float8 - ${near.lat}::float8) ^ 2
                + (((u->>'lon')::float8 - ${near.lon}::float8) * ${lonScale}::float8) ^ 2, "userId", slot
              LIMIT 200) nearest
        GROUP BY "userId", nickname ORDER BY "userId"
      `);
    const [firstRows, workers] = await Promise.all([readUnits(), readVisibleWorkers(userId, ctx.missionKey, now, area)]);
    let rows = firstRows;
    // 영주성 귀환을 마친 다른 플레이어 부대는 주인이 접속하지 않아도 여기서 주둔시킨다
    const arrivedOwners = rows.filter((row) => loadUnits(row).some((unit) => !isWarshipId(unit.id) && hasArrivedReturn(unit, now))).map((row) => row.userId);
    if (arrivedOwners.length) {
      await settleReturnArrivalsFor(arrivedOwners, ctx.missionKey);
      rows = await readUnits();
    }
    const units = rows.flatMap((row) =>
      // 항구로 돌아가 정박한 빈 군선은 loadWarships가 뺀다
      [...loadUnits(row).filter((unit) => !isWarshipId(unit.id)), ...loadWarships({ warships: row.units }, now).filter((unit) => isWarshipId(unit.id))]
        .filter(
          (unit) =>
            Number.isFinite(unit.lat) &&
            Number.isFinite(unit.lon) &&
            Math.abs(unit.lat) <= 90 &&
            Math.abs(unit.lon) <= 180,
        )
        .map((unit) => {
          // 서버 권위 보간 위치 (쓰기 없이 계산만 — 만료 정산은 소유자 조회 시).
          const live =
            unit.moveTarget && unit.moveTarget.endsAt > now
              ? positionAtMoveTarget(unit.moveTarget, now)
              : unit.moveTarget && unit.moveTarget.endsAt <= now
                ? { lat: unit.moveTarget.lat, lon: unit.moveTarget.lon }
                : null;
          return {
            id: unit.id,
            name: unit.name,
            lat: live ? live.lat : unit.lat,
            lon: live ? live.lon : unit.lon,
            state: unit.state,
            ownerId: row.userId,
            ownerNickname: row.nickname ?? "",
            injuredUntil: unit.injuredUntil ?? null,
            ship: unit.ship,
            moveTarget: unit.moveTarget,
          };
        }),
    );
    return NextResponse.json({ ok: true, units, workers, serverNow: Date.now() });
  } catch (error) {
    console.error("[units/visible] failed", error);
    return NextResponse.json({ ok: false, code: "units_visible_failed" }, { status: 500 });
  }
}
