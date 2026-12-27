import { NextResponse } from "next/server";

import { isBuildingKey, isShipKind, RESOURCE_KINDS, STORED_KINDS, isTechKey, TROOP_KINDS, type TroopCounts, type TroopKind } from "@/lib/city";
import { CityError, runCity, runHarbor, type CityAction } from "@/lib/city-server";
import { setGraphBaseUrl } from "@/lib/server-graph";
import { setRasterBaseUrl } from "@/lib/server-walkable";
import { requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse } from "@/lib/territory";

export const dynamic = "force-dynamic";

const isTroopKind = (v: unknown): v is TroopKind => typeof v === "string" && (TROOP_KINDS as readonly string[]).includes(v);

function parseAction(body: unknown): CityAction | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  switch (b.type) {
    case "upgrade":
      return isBuildingKey(b.building) ? { type: "upgrade", building: b.building } : null;
    case "chi":
      return { type: "chi" };
    case "repair":
      return { type: "repair" };
    case "ship":
      return isShipKind(b.ship) ? { type: "ship", ship: b.ship } : null;
    case "voyage": {
      if (b.ship === "fishing") return { type: "voyage", ship: "fishing" };
      const resource = STORED_KINDS.find((kind) => kind === b.resource);
      // 이 기능이 생기기 전에 연 화면은 want를 보내지 않는다
      const want = RESOURCE_KINDS.find((kind) => kind === (b.want ?? "gold"));
      return b.ship === "trade" && resource && want && want !== resource && typeof b.to === "string" ? { type: "voyage", ship: "trade", resource, want, to: b.to.slice(0, 64) } : null;
    }
    case "voyageRepeat":
      return typeof b.id === "string" && typeof b.on === "boolean" ? { type: "voyageRepeat", id: b.id.slice(0, 64), on: b.on } : null;
    case "research":
      return isTechKey(b.tech) ? { type: "research", tech: b.tech } : null;
    case "train":
      return isTroopKind(b.troop) && typeof b.count === "number" ? { type: "train", troop: b.troop, count: b.count } : null;
    case "assign": {
      if (typeof b.commanderId !== "string" || typeof b.troops !== "object" || b.troops === null) return null;
      const t = b.troops as Record<string, unknown>;
      const troops = Object.fromEntries(
        TROOP_KINDS.map((k) => [k, typeof t[k] === "number" && Number.isFinite(t[k]) ? Math.max(0, Math.floor(t[k] as number)) : 0]),
      ) as TroopCounts;
      return { type: "assign", commanderId: b.commanderId.slice(0, 64), troops };
    }
    case "gather": {
      if (typeof b.nodeId !== "string") return null;
      const nodeId = b.nodeId.slice(0, 64);
      if (b.worker === undefined) return { type: "gather", nodeId };
      if (!b.worker || typeof b.worker !== "object") return null;
      const { slot, gatherId } = b.worker as Record<string, unknown>;
      if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot < 0 ||
          !(gatherId === null || typeof gatherId === "string" && gatherId.length > 0 && gatherId.length <= 64)) return null;
      return { type: "gather", nodeId, worker: { slot, gatherId } };
    }
    case "workerMove":
      if (typeof b.slot !== "number" || !Number.isSafeInteger(b.slot) || b.slot < 0 ||
          !(b.gatherId === null || typeof b.gatherId === "string" && b.gatherId.length > 0 && b.gatherId.length <= 64) ||
          typeof b.lat !== "number" || !Number.isFinite(b.lat) || Math.abs(b.lat) > 90 ||
          typeof b.lon !== "number" || !Number.isFinite(b.lon) || Math.abs(b.lon) > 180) return null;
      return { type: "workerMove", slot: b.slot, gatherId: b.gatherId, lat: b.lat, lon: b.lon };
    case "fortress": {
      const name = typeof b.name === "string" ? b.name.trim().slice(0, 30) : "";
      const dong = typeof b.dong === "string" ? b.dong.trim().slice(0, 64) : "";
      if (!name || !dong || typeof b.lat !== "number" || !Number.isFinite(b.lat) || Math.abs(b.lat) > 90 ||
          typeof b.lon !== "number" || !Number.isFinite(b.lon) || Math.abs(b.lon) > 180) return null;
      return { type: "fortress", name, dong, lat: b.lat, lon: b.lon };
    }
    case "recall":
      return typeof b.gatherId === "string" ? { type: "recall", gatherId: b.gatherId.slice(0, 64) } : null;
    default:
      return null;
  }
}

/** POST /api/city/action — 건설·치 세우기·성벽 수리·배 만들기·출항·연구·훈련·병력 배치·일꾼 파견·회수·요새 짓기. */
export async function POST(request: Request): Promise<NextResponse> {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const action = parseAction(body);
  if (!action) return NextResponse.json({ ok: false, code: "invalid", message: "잘못된 요청입니다." }, { status: 400 });
  try {
    if (action.type === "gather" || action.type === "workerMove" || action.type === "fortress") {
      // 일꾼은 도로로만 다닌다 — 잠금 밖에서 경로를 먼저 찾는다 (클라이언트가 보낸 경로는 받지 않는다)
      const origin = new URL(request.url).origin;
      setGraphBaseUrl(origin);
      setRasterBaseUrl(origin);
    }
    const harborKey = (body as { castleKey?: unknown }).castleKey;
    const v = typeof harborKey === "string" ? await runHarbor(userId, ctx.missionKey, harborKey, action) : await runCity(userId, ctx.missionKey, action);
    return NextResponse.json({ ok: true, ...v });
  } catch (error) {
    if (error instanceof CityError) {
      return NextResponse.json({ ok: false, code: error.code, message: error.message }, { status: error.status });
    }
    console.error("[city] action failed", error);
    return NextResponse.json({ ok: false, code: "city_failed" }, { status: 500 });
  }
}
