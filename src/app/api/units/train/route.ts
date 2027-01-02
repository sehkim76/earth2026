import { NextResponse } from "next/server";

import {
  activeUnits,
  loadUnits,
  makeUnitId,
  UNIT_CAP_BY_CLASS,
  unitTrainingMs,
  withUnits,
  type Unit,
} from "@/lib/units";
import {
  refreshUserClass,
  requireSessionUserId,
  resolveTerritoryContext,
  spendInfluence,
  loadCastle,
  territoryDisabledResponse,
  UNIT_TRAINING_COST,
  withNamedLock,
} from "@/lib/territory";
import prisma from "@/lib/prismadb";
import { randomHistoricalName } from "@/lib/historical-names";
import { setRasterBaseUrl, snapToWalkableServer } from "@/lib/server-walkable";

type TrainingBody = {
  name?: unknown;
  castleKey?: unknown;
};

export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) {
    return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  }
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) {
    return territoryDisabledResponse();
  }

  let body: TrainingBody;
  try {
    body = ((await request.json()) ?? {}) as TrainingBody;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }

  const castleKey = typeof body.castleKey === "string" ? body.castleKey.trim().slice(0, 255) : "";
  // 이름을 비우면 역사 인물 이름을 무작위로 붙인다(아래에서 보유 부하와 겹치지 않게 고른다).
  const typedName = typeof body.name === "string" ? body.name.trim().slice(0, 12) : "";
  if (!castleKey || castleKey.includes("\0")) {
    return NextResponse.json({ ok: false, code: "training_castle_required" }, { status: 400 });
  }

  try {
    // 생성 위치 보정: 성 좌표가 이동가능영역 밖이면 가장 가까운 이동가능영역 위로. 실패하면 성 좌표 그대로 둔다.
    // 지도 파일을 받는 동안 DB 연결을 잡고 있지 않게 잠금 밖에서 한다.
    setRasterBaseUrl(new URL(request.url).origin);
    const site = await loadCastle(prisma, castleKey, ctx.missionKey);
    const spawn = site ? await snapToWalkableServer(site.meta.dong, site.lat, site.lon, 500).catch(() => null) : null;
    const unit = await withNamedLock(`unit:${userId}`, async (tx) => {
      const castle = await loadCastle(tx, castleKey, ctx.missionKey);
      if (!castle) {
        throw new Error("castle_not_found");
      }
      if (castle.meta.owner !== userId) {
        throw new Error("training_castle_not_owned");
      }
      if (castle.meta.status !== "active") {
        throw new Error("training_castle_unavailable");
      }

      const unitClass = await refreshUserClass(tx, userId, ctx.missionKey);
      const cap = UNIT_CAP_BY_CLASS[unitClass];
      if (cap <= 0) {
        throw new Error("class_ineligible");
      }

      const row = await tx.missionUser.findUnique({
        where: { userId },
        select: { data: true },
      });
      const units = loadUnits(row?.data);
      if (units.some((candidate) => candidate.state === "training")) {
        throw new Error("training_active");
      }
      if (activeUnits(units).length >= cap) {
        throw new Error("unit_full");
      }
      if (!(await spendInfluence(tx, userId, UNIT_TRAINING_COST))) {
        throw new Error("funds");
      }

      const now = Date.now();
      const { lat, lon } = spawn ?? castle;
      const nextUnit: Unit = {
        id: makeUnitId(),
        name: typedName || randomHistoricalName(units.map((candidate) => candidate.name)),
        lat,
        lon,
        state: "training",
        hq: { lat, lon },
        castleKey,
        reviveAt: null,
        lastMoveAt: now,
        trainingCompleteAt: now + unitTrainingMs(units),
        moveTarget: null,
      };
      await tx.missionUser.update({
        where: { userId },
        data: { data: withUnits(row?.data, [...units, nextUnit]) },
      });
      return nextUnit;
    });

    return NextResponse.json({
      ok: true,
      unit,
      trainingCompleteAt: unit.trainingCompleteAt,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code = [
      "class_ineligible",
      "training_active",
      "unit_full",
      "funds",
      "castle_not_found",
      "training_castle_not_owned",
      "training_castle_unavailable",
    ].includes(message)
      ? message
      : "training_failed";
    const status =
      code === "funds"
        ? 402
        : code === "unit_full" || code === "training_active"
          ? 409
          : code === "class_ineligible" || code === "training_castle_not_owned"
            ? 403
            : code === "castle_not_found" || code === "training_castle_required"
              ? 400
              : code === "training_castle_unavailable"
                ? 409
                : 500;
    if (status === 500) {
      console.error("[units/train] failed", error);
    }
    return NextResponse.json({ ok: false, code }, { status });
  }
}
