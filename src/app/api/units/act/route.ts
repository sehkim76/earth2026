import { NextResponse } from "next/server";
import { SHIP_SPEED_MPS, unitTravelMs } from "@/lib/map-movement";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import prisma from "@/lib/prismadb";

import { castleOnPath } from "@/lib/castle-blocks";
import { loadFerryNetwork, scheduleVoyage } from "@/lib/ferries";
import { joinCastle, lockAllegiance, proclamationLock } from "@/lib/allegiance";
import { loadCastleBlocks } from "@/lib/castle-blocks-server";
import { isSeaPath } from "@/lib/sea-route";
import { isRoadWalk, setGraphBaseUrl } from "@/lib/server-graph";
import { setRasterBaseUrl } from "@/lib/server-walkable";
import { FASTEST_SAIL, voyageTimeFactor } from "@/lib/sea-weather";
import { loadSeaWeather } from "@/lib/sea-weather-server";
import {
  UNIT_SPEED_MPS,
  isAboardFerry,
  isDefeatReturning,
  isWarshipId,
  loadUnits,
  loadWarships,
  movePathLengthM,
  positionAtMoveTarget,
  settleExpiredMoveTarget,
  totalFare,
  unusedFare,
  withUnits,
  withWarships,
  type Unit,
} from "@/lib/units";
import { parseOrderPath, parseVoyage } from "@/lib/order-path";
import { loadTrainRiders } from "@/lib/train-riders";
import {
  loadCastle,
  grantInfluence,
  haversineM,
  isCastleEventKey,
  parseLatLon,
  refreshUserClass,
  requireSessionUserId,
  resolveTerritoryContext,
  spendInfluence,
  territoryDisabledResponse,
  withNamedLock,
  type Tx,
} from "@/lib/territory";

const parseNumber = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

type ActAction = "move" | "scout" | "defend" | "join";

/** 단말·서버 시계 오차 유예 (stale 판정용). */
const STALE_SKEW_MS = 30_000;

type ActBody = {
  unitId?: unknown;
  toLat?: unknown;
  toLon?: unknown;
  destLat?: unknown;
  destLon?: unknown;
  returnCastleKey?: unknown;
  durationMs?: unknown;
  orderStartedAt?: unknown;
  reorder?: unknown;
  via?: unknown;
  path?: unknown;
  /** 배를 타는 이동 {walks, rides}. 시각은 서버가 시간표로 계산한다 */
  voyage?: unknown;
  action?: unknown;
  castleKey?: unknown;
};

/** 만료된 주문서를 정산한다 (서버 권위: 위치는 시각의 함수).
 *  반환 null = 정산 불필요. path 주문서는 정확히 도착, 구 주문서는 500m 규칙 유지. */
function settleExpiredMove(
  unit: Unit,
  now: number,
): { lat: number; lon: number; lastMoveAt: number; moveTarget: Unit["moveTarget"] } | null {
  if (!unit.moveTarget) {
    return null;
  }
  return settleExpiredMoveTarget(unit.moveTarget, unit.lat, unit.lon, now);
}

/**
 * 부대 조작. 행군 속도 검증 후 행동 수행 (목적지 거리 제한 없음, 행동력 없음).
 * - move: 이동만 / scout: 500m 내 성 정찰
 * - defend: 소속성 수성 가담(시간당 1회, 공헌 +10) / join: 부대 위치로 입성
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

  let body: ActBody;
  try {
    body = (await request.json()) as ActBody;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const unitId = typeof body.unitId === "string" ? body.unitId.trim() : "";
  const toLat = parseNumber(body.toLat);
  const toLon = parseNumber(body.toLon);
  const action: ActAction | null =
    body.action === "move" ||
    body.action === "scout" ||
    body.action === "defend" ||
    body.action === "join"
      ? body.action
      : null;
  const castleKey = typeof body.castleKey === "string" ? body.castleKey.trim() : "";
  const returnCastleKey = typeof body.returnCastleKey === "string" && isCastleEventKey(body.returnCastleKey) && body.returnCastleKey.length <= 255 ? body.returnCastleKey : null;
  if (!unitId || toLat === null || toLon === null || !action) {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }
  if (Math.abs(toLat) > 90 || Math.abs(toLon) > 180) {
    return NextResponse.json({ ok: false, code: "invalid_coordinates" }, { status: 400 });
  }
  const destLat = parseNumber(body.destLat) ?? toLat;
  const destLon = parseNumber(body.destLon) ?? toLon;
  if (Math.abs(destLat) > 90 || Math.abs(destLon) > 180) {
    return NextResponse.json({ ok: false, code: "invalid_coordinates" }, { status: 400 });
  }
  if ((action === "defend" || action === "join") && !castleKey) {
    return NextResponse.json({ ok: false, code: "castle_required" }, { status: 400 });
  }

  // 새 이동 명령만 성 막힘을 검사한다 (도착·중지 확정은 to==dest). 잠금 밖에서 읽는다.
  const newOrder = action === "move" && haversineM(toLat, toLon, destLat, destLon) >= 1;
  const castles = newOrder ? await loadCastleBlocks(userId, ctx.missionKey).catch(() => null) : [];
  if (!castles) return NextResponse.json({ ok: false, code: "act_failed" }, { status: 500 });

  // 배의 빠르기는 떠날 때의 조류와 날씨로 정한다. 자료를 받는 데 시간이 걸릴 수 있어 이것도 잠금 밖에서 받는다.
  const byShip = newOrder && (isWarshipId(unitId) ||
    loadUnits((await prisma.missionUser.findUnique({ where: { userId }, select: { data: true } }).catch(() => null))?.data).some((u) => u.id === unitId && u.ship));
  const seaWeather = byShip ? await loadSeaWeather() : null;

  const voyage = parseVoyage(body.voyage);
  const ferries = voyage ? await loadFerryNetwork(new URL(request.url).origin).catch(() => null) : null;
  if (body.voyage && !ferries) return NextResponse.json({ ok: false, code: "act_failed" }, { status: 500 });

  // 뭍의 부대가 바다나 산을 곧장 건너지 못하게 걷는 길을 본다. 지도 파일을 받을 수 있어 잠금 밖에서 본다.
  const sentPath = parseOrderPath(body.via, body.path);
  if (newOrder && !byShip && (voyage || sentPath)) {
    const origin = new URL(request.url).origin;
    setGraphBaseUrl(origin);
    setRasterBaseUrl(origin);
    const walks = voyage ? voyage.walks : [[...sentPath!, { lat: destLat, lon: destLon }]];
    const onRoads = await Promise.all(walks.map((walk, i) => isRoadWalk(walk, i < walks.length - 1)));
    if (onRoads.includes(false)) {
      console.error(`[unit-act] off_road unit=${unitId} dest=${destLat.toFixed(4)},${destLon.toFixed(4)}`);
      return NextResponse.json({ ok: false, code: "off_road" }, { status: 400 });
    }
  }

  let lastMoveDistM = -1;
  let lastMoveDtSec = -1;

  try {
    const result = await withNamedLock(action === "join" ? proclamationLock(ctx.missionKey) : `unit:${userId}`, async (tx: Tx) => {
      if (action === "join") await lockAllegiance(tx, ctx.missionKey, userId);
      const row = await tx.missionUser.findUnique({
        where: { userId },
        select: { data: true },
      });
      // 빈 군선도 부대와 같은 길로 움직인다. 이동 말고 다른 행동은 없다.
      const empty = isWarshipId(unitId);
      const units = empty ? loadWarships(row?.data, Date.now()) : loadUnits(row?.data);
      const save = empty ? withWarships : withUnits;
      const unit = units.find((s) => s.id === unitId);
      if (!unit || (empty && action !== "move")) {
        throw new Error("unit_not_found");
      }
      if (unit.state === "dead") {
        throw new Error("unit_dead");
      }
      if (unit.state === "garrisoned") {
        throw new Error("unit_garrisoned");
      }

      const now = Date.now();
      // 져서 돌아가는 부대는 성에 도착할 때까지 어떤 명령도 받지 않는다 (귀환 행군은 서버가 건다).
      if (isDefeatReturning(row?.data, unitId, now)) {
        throw new Error("defeat_return");
      }
      // 만료 주문서 먼저 정산 (서버 권위 위치의 기준점 확정).
      const settled = settleExpiredMove(unit, now);
      if (settled) {
        unit.lat = settled.lat;
        unit.lon = settled.lon;
        unit.lastMoveAt = settled.lastMoveAt;
        unit.moveTarget = settled.moveTarget;
        await tx.missionUser.update({
          where: { userId },
          data: { data: save(row?.data, units) },
        });
      }
      // 권위 위치: 이동 중이면 시각 보간, 아니면 마지막 확정 위치.
      // 클라이언트 주장(toLat/toLon)은 신규 주문의 목적지로만 쓰고 위치로는 신뢰하지 않는다.
      const activeTarget =
        unit.moveTarget && unit.moveTarget.endsAt > now ? unit.moveTarget : null;
      if (isAboardFerry(activeTarget, now)) {
        throw new Error("aboard");
      }
      const effPos = activeTarget
        ? positionAtMoveTarget(activeTarget, now)
        : { lat: unit.lat, lon: unit.lon, arrived: false };
      const dist = haversineM(effPos.lat, effPos.lon, toLat, toLon);
      const dtSec = Math.max(1, (now - unit.lastMoveAt) / 1000);
      lastMoveDistM = dist;
      lastMoveDtSec = dtSec;
      // 진행 중인 이동의 하트비트(위치 전진 없음)는 순간이동 감시 대상이 아니다.
      const hasActiveMove = action === "move" && !!activeTarget;
      // 지연된 이동 동기화가 취소된 주문서를 되살리는 것을 막는다.
      // (주문 없음 + 도착/중지 확정 아님 + 주문 시작이 마지막 기록보다 이전 = 무효)
      // 도착/중지 확정 호출은 orderStartedAt을 보내지 않으므로 영향 없다.
      // 단말·서버 시계 오차를 감안해 30초 유예를 둔다 (신규 주문의 오인 거부 방지).
      const orderStartedAt = parseNumber(body.orderStartedAt);
      if (
        !hasActiveMove &&
        orderStartedAt !== null &&
        orderStartedAt < unit.lastMoveAt - STALE_SKEW_MS
      ) {
        console.error(`[unit-act] stale_order unit=${unitId} action=${action} orderStartedAt=${orderStartedAt} lastMoveAt=${unit.lastMoveAt}`);
        return { stale: true as const, code: "stale_order" };
      }
      // 도착·이동중지 확정은 서버 위치를 그대로 쓰므로 속도를 보지 않는다.
      const arrivedNoMove = action === "move" && !newOrder;
      // 30m 이내 미세 이동은 허용 (파견 직후·GPS 지터). 그 이상은 행군 속도 검증.
      if (!hasActiveMove && !arrivedNoMove && dist > 30 && dist / dtSec > (unit.ship ? SHIP_SPEED_MPS * FASTEST_SAIL : UNIT_SPEED_MPS)) {
        console.error(`[unit-act] too_fast unit=${unitId} action=${action} dist=${Math.round(dist)} dtSec=${Math.round(dtSec)}`);
        throw new Error("too_fast");
      }
      // HQ 반경 제한은 폐지했다. 반경을 넘긴 행군·주둔도 정상으로 취급한다.
      // 순간이동 치트는 위 속도 검증이 막는다.

      // 이 명령으로 지금 이동이 끝나면, 아직 타지 않은 편의 운임을 돌려준다
      const refund = unusedFare(activeTarget?.rides, now);

      const persist = async (): Promise<void> => {
        await grantInfluence(tx, userId, refund);
        // 행동 위치는 권위 위치로 확정하고 이동 주문은 종료한다 (기존 의미 유지).
        const next = units.map((s) =>
          s.id === unitId
            ? { ...s, lat: effPos.lat, lon: effPos.lon, lastMoveAt: now, moveTarget: null }
            : s,
        );
        await tx.missionUser.update({
          where: { userId },
          data: { data: save(row?.data, next) },
        });
      };

      if (action === "move") {
        // 서버 권위 이동: 주문서만 저장하고 위치 전진은 positionAtMoveTarget()이 담당한다.
        // - 신규/재지시: from=권위위치, 경로는 클라이언트 제출 검증 후 저장, 소요=경로길이/속도.
        // - 하트비트(진행 중 + 같은 목적지 + reorder 없음): 위치 전진 없이 권위위치 반환.
        // - 도착/중지(to==dest): 지금 권위위치에 선다. 화면이 보낸 자리는 쓰지 않는다.
        const tripDist = haversineM(effPos.lat, effPos.lon, destLat, destLon);
        const arrived = !newOrder;
        // 진행 중 주문과 다른 목적지를 가진 호출은 이전 행군의 지연 도착분이다.
        // 목적지 납치를 막기 위해 버린다 (명시적 재지시 reorder만 목적지 변경 허용).
        // 중지/도착 확정(to==dest)은 항상 인정한다.
        if (
          hasActiveMove &&
          activeTarget &&
          !arrived &&
          body.reorder !== true &&
          haversineM(destLat, destLon, activeTarget.lat, activeTarget.lon) >= 1
        ) {
          console.error(`[unit-act] stale_order_hijack unit=${unitId} action=${action} reorder=${String(body.reorder)}`);
          return { stale: true as const, code: "stale_order" };
        }
        if (arrived) {
          // 단말 시계가 빨라 도착을 먼저 알리면 행군을 끊지 않는다. 서버 시각에 스스로 도착한다.
          if (activeTarget && haversineM(destLat, destLon, activeTarget.lat, activeTarget.lon) < 1) {
            return { action, lat: effPos.lat, lon: effPos.lon, moveEndsAt: activeTarget.endsAt, moveTarget: activeTarget };
          }
          await grantInfluence(tx, userId, refund);
          const moved = units.map((s) =>
            s.id === unitId
              ? { ...s, lat: effPos.lat, lon: effPos.lon, lastMoveAt: now, moveTarget: null }
              : s,
          );
          await tx.missionUser.update({
            where: { userId },
            data: { data: save(row?.data, moved) },
          });
          return { action, lat: effPos.lat, lon: effPos.lon, moveEndsAt: null, moveTarget: null };
        }
        const sameDest =
          hasActiveMove &&
          !!activeTarget &&
          haversineM(destLat, destLon, activeTarget.lat, activeTarget.lon) < 1;
        if (voyage && unit.ship) throw new Error("no_sea");
        // 동시에 주문해도 역마차 정원을 넘지 않게 저장이 끝날 때까지 잠근다 (늘 마지막에 잡는 잠금)
        if (voyage) await acquirePgLock(tx, `train:${ctx.missionKey}`);
        const sailing = voyage && ferries ? scheduleVoyage(ferries, voyage, now, await loadTrainRiders(tx, ctx.missionKey, now, { userId, unitId })) : null;
        if (voyage && !sailing) throw new Error("no_ferry");
        const submittedPath = sailing ? sailing.path : sentPath;
        // path(확정 경로)와 via(구 경유점 joints)를 구분해 저장한다.
        const submittedVia = Array.isArray(body.via)
          ? body.via
              .filter(
                (point): point is { lat: number; lon: number } =>
                  typeof point === "object" &&
                  point !== null &&
                  Number.isFinite((point as { lat?: unknown }).lat) &&
                  Number.isFinite((point as { lon?: unknown }).lon),
              )
              .slice(0, 200)
              .map((point) => ({ lat: point.lat, lon: point.lon }))
          : null;
        if (sameDest && body.reorder !== true && !submittedPath) {
          // 하트비트: 주문 변경 없이 현재 권위위치만 반환한다.
          return {
            action,
            lat: effPos.lat,
            lon: effPos.lon,
            moveEndsAt: activeTarget ? activeTarget.endsAt : null,
            moveTarget: activeTarget,
          };
        }
        // 신규 주문 (또는 경로 승격). 출발지는 항상 현재 권위위치.
        const fromLat = effPos.lat;
        const fromLon = effPos.lon;
        // 제출 경로 검증: 양 끝이 출발지·목적지 근처(100m)여야 채택한다. 새 목적지로는 길 없이 갈 수 없다.
        let orderPath = submittedPath;
        let hasRealPath = !!sailing || Array.isArray(body.path);
        if (orderPath && orderPath.length > 0) {
          const first = orderPath[0];
          const last = orderPath[orderPath.length - 1];
          const endsOk =
            !!first &&
            !!last &&
            haversineM(fromLat, fromLon, first.lat, first.lon) <= 100 &&
            haversineM(destLat, destLon, last.lat, last.lon) <= 100;
          if (!endsOk && sailing) throw new Error("no_ferry");
          if (!endsOk) {
            orderPath = null;
            hasRealPath = false;
          }
        }
        // 군선은 바다로만 다닌다 (성에 막히지 않는다)
        if (unit.ship && !(orderPath ? await isSeaPath([{ lat: fromLat, lon: fromLon }, ...orderPath, { lat: destLat, lon: destLon }]) : sameDest)) {
          throw new Error("no_sea");
        }
        if (!unit.ship && !orderPath && !sameDest) throw new Error("off_road");
        // 다른 나라 성을 지나는 경로는 받지 않는다. 이미 승인된 같은 목적지 행군을 잇는 경우는 그대로 둔다.
        // 배나 역마차를 탄 동안에는 성에 막히지 않아 걷는 길만 본다.
        const walked = sailing && voyage ? voyage.walks : [[...(orderPath ?? []), { lat: destLat, lon: destLon }]];
        if (!unit.ship && (orderPath || !sameDest) &&
            walked.some((walk, i) => castleOnPath(i ? walk : [{ lat: fromLat, lon: fromLon }, ...walk], castles))) {
          throw new Error("castle_blocked");
        }
        // 같은 목적지 재주문인데 새 경로가 없으면 기존 확정 경로를 계승한다 (버리지 않음).
        if (!orderPath && sameDest && activeTarget?.path && activeTarget.path.length > 0) {
          orderPath = activeTarget.path;
          hasRealPath = true;
        }
        const straightFloorMs = unitTravelMs(tripDist, false, !!unit.ship);
        const pathFloorMs = orderPath
          ? unitTravelMs(
              movePathLengthM({
                fromLat,
                fromLon,
                lat: destLat,
                lon: destLon,
                via: null,
                path: orderPath,
              }),
              false,
              !!unit.ship,
            )
          : 0;
        const clientDurationRaw = parseNumber(body.durationMs);
        const clientDurationMs =
          clientDurationRaw !== null && Number.isFinite(clientDurationRaw)
            ? Math.min(Math.max(clientDurationRaw, 0), 3 * 24 * 3600 * 1000)
            : null;
        // 지름길 치트 방지: 소요시간은 경로 길이 하한보다 짧을 수 없다.
        // 검증된 경로가 없으면 클라이언트 주장 소요시간은 직선의 3배로 상한을 둔다
        // (쓰레기 경로 기반 47시간 주문 같은 폭주 방지 — 실제 우회는 3배 안에 든다).
        const clientCappedMs =
          hasRealPath && orderPath
            ? (clientDurationMs ?? 0)
            : Math.min(clientDurationMs ?? 0, 3 * straightFloorMs);
        // 배는 조류를 타면 하한보다 빠를 수도 있어, 서버가 잰 뱃길과 날씨로만 정한다
        const durationMs = unit.ship
          ? (pathFloorMs || straightFloorMs) * voyageTimeFactor(seaWeather, [{ lat: fromLat, lon: fromLon }, ...(orderPath ?? []), { lat: destLat, lon: destLon }])
          : Math.max(straightFloorMs, pathFloorMs, clientCappedMs);
        const startedAt = now;
        const endsAt = sailing ? sailing.endsAt : now + durationMs;
        const due = totalFare(sailing?.rides) - refund;
        if (!(await spendInfluence(tx, userId, due))) throw new Error("fare");
        await grantInfluence(tx, userId, -due);
        const newTarget = {
          ...(returnCastleKey ? { returnCastleKey } : {}),
          fromLat,
          fromLon,
          lat: destLat,
          lon: destLon,
          startedAt,
          endsAt,
          via: hasRealPath ? null : (submittedVia ?? activeTarget?.via ?? null),
          path: hasRealPath ? orderPath : null,
          ...(sailing ? { rides: sailing.rides } : {}),
        };
        const moved = units.map((s) =>
          s.id === unitId
            ? { ...s, lat: fromLat, lon: fromLon, lastMoveAt: now, moveTarget: newTarget }
            : s,
        );
        await tx.missionUser.update({
          where: { userId },
          data: { data: save(row?.data, moved) },
        });
        return {
          action,
          lat: fromLat,
          lon: fromLon,
          moveEndsAt: newTarget ? newTarget.endsAt : null,
          moveTarget: newTarget,
        };
      }

      if (action === "scout") {
        const gpsRows = await tx.aRMissionGPS.findMany({
          where: { ARMissionKey: ctx.missionKey, EventKey: { startsWith: "castle-" } },
          select: { EventKey: true, location: true, locationname: true },
        });
        const events = await tx.aRMissionEvent.findMany({
          where: { ARMissionKey: ctx.missionKey, EventKey: { startsWith: "castle-" } },
          select: { EventKey: true, string_param1: true },
        });
        const ownerByKey = new Map<string, string | null>();
        for (const e of events) {
          try {
            const meta = JSON.parse(e.string_param1 ?? "") as { owner?: unknown };
            ownerByKey.set(
              e.EventKey ?? "",
              typeof meta.owner === "string" ? meta.owner : null,
            );
          } catch {
            ownerByKey.set(e.EventKey ?? "", null);
          }
        }
        const found = gpsRows.flatMap((g) => {
          const coords = parseLatLon(g.location);
          if (!coords) {
            return [];
          }
          const d = haversineM(effPos.lat, effPos.lon, coords.lat, coords.lon);
          if (d > 500) {
            return [];
          }
          const owner = ownerByKey.get(g.EventKey ?? "");
          return [
            {
              castleKey: g.EventKey ?? "",
              name: g.locationname?.trim() || (g.EventKey ?? ""),
              distance: Math.round(d),
              mine: owner === userId,
            },
          ];
        });
        await persist();
        return {
          action,
          castles: found,
        };
      }

      // 직접 가입 및 승인과 같은 성 잠금 안에서 신하 정원을 검사한다.
      if (action === "join") await acquirePgLock(tx, `castle:${castleKey}`);
      // defend / join: 성 필요
      const castle = await loadCastle(tx, castleKey, ctx.missionKey);
      if (!castle) {
        throw new Error("castle_not_found");
      }
      if (castle.meta.status !== "active") {
        throw new Error("castle_pending");
      }
      if (haversineM(effPos.lat, effPos.lon, castle.lat, castle.lon) > 100) {
        throw new Error("out_of_range");
      }

      if (action === "defend") {
        const membership = castle.meta.owner === userId || await tx.missionTeam.findFirst({
          where: { userId, teamId: castleKey },
          select: { id: true },
        });
        if (!membership) {
          throw new Error("not_member");
        }
        const lastDefend = await tx.aRMissionUserScore.findFirst({
          where: {
            UserId: userId,
            EventKey: castleKey,
            answer: { startsWith: `defend:${castleKey}:${unitId}` },
          },
          orderBy: { scoredate: "desc" },
          select: { scoredate: true },
        });
        if (
          lastDefend?.scoredate instanceof Date &&
          now - lastDefend.scoredate.getTime() < 3600 * 1000
        ) {
          throw new Error("defend_cooldown");
        }
        await tx.aRMissionUserScore.create({
          data: {
            UserId: userId,
            EventKey: castleKey,
            ARMissionKey: ctx.missionKey,
            answer: `defend:${castleKey}:${unitId}`.slice(0, 120),
            score: 10,
            scoredate: new Date(),
            islastscore: 1,
          },
        });
        await persist();
        return {
          action,
          contribution: 10,
        };
      }

      // join: 부대 위치로 입성 (소속 없을 때만. 이적은 지도 join UI에서)
      const klass = await refreshUserClass(tx, userId, ctx.missionKey);
      if (klass === "slave") {
        throw new Error("class_ineligible");
      }
      const joined = await joinCastle(tx, ctx.missionKey, userId, klass, castle, { transfer: false, abdicate: false });
      await persist();
      return {
        action,
        ...joined,
      };
    });

    // 무효 동기화(stale)도 성공으로 응답해 실패 카운터를 올리지 않는다 (이동 재개 없음).
    return NextResponse.json({ ok: true, unitId, ...result });
  } catch (error) {
    const code =
      error instanceof Error &&
      [
        "unit_not_found",
        "unit_dead",
        "unit_garrisoned",
        "defeat_return",
        "aboard",
        "no_ferry",
        "fare",
        "no_sea",
        "off_road",
        "too_fast",
        "castle_not_found",
        "castle_pending",
        "castle_blocked",
        "out_of_range",
        "not_member",
        "defend_cooldown",
        "class_ineligible",
        "already_member",
        "own_castle_membership",
        "no_owner",
        "own_vassal",
        "king_join",
        "transfer_cooldown",
        "funds",
        "capacity",
      ].includes(error.message)
        ? error.message
        : "act_failed";
    const status =
      code === "unit_not_found" || code === "castle_not_found"
        ? 404
        : code === "funds" || code === "fare"
          ? 402
          : ["defeat_return", "aboard", "already_member", "own_vassal", "king_join", "defend_cooldown", "transfer_cooldown"].includes(code)
            ? 409
            : 400;
    if (code === "act_failed") {
      console.error("[units/act] failed", error);
    } else {
      console.warn("[units/act] rejected", {
        action,
        code,
        unitId,
        distM: Math.round(lastMoveDistM * 10) / 10,
        dtSec: Math.round(lastMoveDtSec * 10) / 10,
      });
    }
    return NextResponse.json({ ok: false, code }, { status });
  }
}
