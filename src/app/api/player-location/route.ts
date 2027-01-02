import { NextResponse } from "next/server";

import { checkLordPosition } from "@/lib/lord-position";
import prisma from "@/lib/prismadb";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

type PlayerLocationBody = {
  lat?: unknown;
  lon?: unknown;
};

const parseNumber = (value: unknown): number | null => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }

    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
};

/** 영주 위치 저장. 좌표 없이 부르면 그 자리에 있다는 것만 알린다. 제시간에 갈 수 없는 곳이면 영주가 있어야 할 이동을 돌려준다. */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();

  let body: PlayerLocationBody;
  try {
    body = ((await request.json()) ?? {}) as PlayerLocationBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (body.lat === undefined && body.lon === undefined) {
    await prisma.$executeRaw`
      UPDATE "MissionUser"
      SET location_updated_at = GREATEST(location_updated_at, ${new Date()}::timestamp(0))
      WHERE "userId" = ${userId} AND lat IS NOT NULL
    `;
    return NextResponse.json({ ok: true });
  }

  const lat = parseNumber(body.lat);
  const lon = parseNumber(body.lon);
  if (lat === null || lon === null) {
    return NextResponse.json({ error: "invalid_coordinates" }, { status: 400 });
  }

  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "invalid_coordinates" }, { status: 400 });
  }

  const check = await checkLordPosition(userId, ctx.missionKey, { lat, lon });
  if ("order" in check) return NextResponse.json({ ok: false, code: "too_fast", order: check.order }, { status: 409 });
  const latString = lat.toFixed(6);
  const lonString = lon.toFixed(6);

  await prisma.$executeRaw`
    UPDATE "MissionUser"
    SET lat = ${lat},
        lon = ${lon},
        location = ${`${latString},${lonString}`},
        location_updated_at = ${check.at}
    WHERE "userId" = ${userId}
  `;

  return NextResponse.json({ ok: true });
}
