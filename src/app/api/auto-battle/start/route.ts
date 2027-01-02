import { NextResponse } from "next/server";
import { settleReturnArrivalOf } from "@/lib/unit-returns";

import {
  BATTLE_PROXIMITY_M,
  BattleError,
  OUTLAW_HOLD_MS,
  claimedByOther,
  listCommanders,
  makeBattleId,
  makeBattleSeed,
  makeClaim,
  outlawPositionAt,
  readCommanders,
  resolveCommander,
  toJsonObject,
} from "@/lib/battle-server";
import { levelFromXp } from "@/lib/battle";
import { ATTACK_RANGE_M, ATTACK_RANGE_SLACK_M, SIEGE_ADJACENT_M } from "@/lib/auto-battle";
import { haversineM } from "@/lib/geo";
import { HARBOR_BY_KEY } from "@/lib/harbors";
import { isSameHousehold } from "@/lib/allegiance";
import { unitTravelMs } from "@/lib/map-movement";
import { extractMapUserSettingsFromData } from "@/lib/map-settings";
import { buildAttackerFormation, formationFromList, outlawTierForId, OUTLAW_TIER_LABEL, toAutoBattleKind } from "@/lib/auto-battle-server";
import { parseTownCity, settleCity, troopTotal } from "@/lib/city";
import { CityError, findHomeCastle, readTroopBonuses, spendFoodInTx } from "@/lib/city-server";
import {
  allyCommanderId,
  battleScale,
  buildArmy,
  castleWallLevel,
  defaultCastleLook,
  type CastleLook,
  commandersTroops,
  garrisonCommanders,
  militiaCommanders,
  outlawArmy,
  outlawTroops,
  seaScale,
  wallSpec,
  type ArmyCommander,
  type CommanderKind,
} from "@/lib/mass-battle/armies";
import { beginMassEncounter, resumeMassEncounter, cancelUnbegunEncounter, settleExpiredEncounter, type MassSetup } from "@/lib/mass-battle/server";
import type { SeaCrew } from "@/lib/mass-battle/sea-settle";
import { SEA_FLEET_M, shipSpecs } from "@/lib/mass-battle/ships";
import { SIEGE_SAFETY_SECONDS, type MassBattleSpec } from "@/lib/mass-battle/sim";
import { weatherAt } from "@/lib/sea-weather";
import { loadSeaWeather } from "@/lib/sea-weather-server";
import { approvedNation, canAttack, siegeFaction, siegeWait } from "@/lib/nations";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import prisma from "@/lib/prismadb";
import { setGraphBaseUrl } from "@/lib/server-graph";
import { setRasterBaseUrl } from "@/lib/server-walkable";
import { CASTLE_DEFENDER_CAP, castleDefenderIds, loadUnits, lordGarrisonCastle, positionAtMoveTarget, readLordVoyage, stationedCommanderIds, type Unit } from "@/lib/units";
import {
  loadCastle,
  ensureTownRow,
  listReinforcements,
  requireSessionUserId,
  resolveTerritoryContext,
  territoryDisabledResponse,
  withNamedLock,
  type Tx,
} from "@/lib/territory";

type TargetInput =
  | { type: "outlaw"; wildId: number }
  | { type: "unit"; targetId: string; targetOwnerId: string }
  | { type: "lord"; targetId: string; targetOwnerId: string }
  | { type: "castle"; castleKey: string };

function parseTarget(v: unknown): TargetInput | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (r.type === "outlaw" && (typeof r.wildId === "number" || typeof r.wildId === "string")) {
    const id = Number(r.wildId);
    if (Number.isInteger(id)) return { type: "outlaw", wildId: id };
    return null;
  }
  if ((r.type === "unit" || r.type === "lord") && typeof r.targetOwnerId === "string") {
    const targetId = r.type === "lord" ? "lord" : typeof r.targetId === "string" ? r.targetId.trim() : "";
    if (targetId && r.targetOwnerId.trim()) {
      return { type: r.type, targetId, targetOwnerId: r.targetOwnerId.trim() };
    }
    return null;
  }
  if (r.type === "castle" && typeof r.castleKey === "string" && r.castleKey.trim()) {
    return { type: "castle", castleKey: r.castleKey.trim() };
  }
  return null;
}

function tooFarMessage(d: number, max = BATTLE_PROXIMITY_M): string {
  return `대상과 너무 멉니다 (${Math.round(d)}m, 최대 ${max}m).`;
}

/** 대인전 수비 측 확인 (락 없이 읽기 — 스냅샷). 연결을 하나 더 빌리지 않게 전투 시작의 tx로 읽는다. */
async function resolveDefenderSnapshot(
  tx: Tx,
  attackerId: string,
  ownerId: string,
  targetId: string,
  now: number,
): Promise<{ defender: { id: string; kind: string; name: string; level: number; lat: number; lon: number; ship?: boolean }; ownerName: string | null; ownerData: ReturnType<typeof toJsonObject>; ownerNickname: string | null }> {
  if (!ownerId || ownerId === attackerId) throw new BattleError("invalid", 400, "공격할 수 없는 대상입니다.");
  const [me, owner] = await Promise.all([
    tx.missionUser.findUnique({ where: { userId: attackerId }, select: { ARMissionKey: true } }),
    tx.missionUser.findUnique({
      where: { userId: ownerId },
      select: { ARMissionKey: true, data: true, nickname: true, lat: true, lon: true, location_updated_at: true },
    }),
  ]);
  if (!owner || !me || (owner.ARMissionKey ?? "").trim() !== (me.ARMissionKey ?? "").trim()) {
    throw new BattleError("not_found", 404, "상대를 찾을 수 없습니다.");
  }
  try {
    const defender = resolveCommander(
      toJsonObject(owner.data),
      targetId,
      {
        nickname: owner.nickname,
        lat: owner.lat === null ? null : Number(owner.lat),
        lon: owner.lon === null ? null : Number(owner.lon),
        updatedAt: owner.location_updated_at ? owner.location_updated_at.getTime() : null,
      },
      now,
    );
    return {
      defender,
      ownerName: owner.nickname?.trim() || null,
      ownerData: toJsonObject(owner.data),
      ownerNickname: owner.nickname,
    };
  } catch (error) {
    if (error instanceof BattleError) {
      if (error.code === "injured") throw new BattleError("target_injured", 409, "상대가 부상 중이라 공격할 수 없습니다.");
      throw new BattleError("target_unavailable", 409, "지금은 이 상대를 공격할 수 없습니다.");
    }
    throw error;
  }
}

/** POST /api/auto-battle/start — 대규모 전투 시작 (무법자·대인·공성). 명세를 저장하고 전투 id를 돌려준다. */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();

  let body: { requestId?: unknown; slots?: unknown; target?: unknown; lordArrivesAt?: unknown; marched?: unknown };
  try {
    body = ((await request.json()) ?? {}) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const slots = Array.isArray(body.slots) ? body.slots : [];
  const target = parseTarget(body.target);
  if (slots.length === 0 || slots.length > 5 || !target) {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }

  try {
    // 지난 전투에서 진 부대를 귀환시킬 때 서버 길찾기가 그래프 파일을 받아 온다
    const origin = new URL(request.url).origin;
    setGraphBaseUrl(origin);
    setRasterBaseUrl(origin);
    const requestId = typeof body.requestId === "string" ? body.requestId.slice(0, 64) : "";
    // 준비 화면에서 그냥 나온 전투는 취소하고, 고른 부대로 새로 싸운다
    // 기한이 지난 전투는 자동으로 싸운 결과가 먼저다
    await settleExpiredEncounter(userId, ctx.missionKey);
    await cancelUnbegunEncounter(userId, ctx.missionKey, { notRequestId: requestId });
    // 영주성 귀환을 마친 상대 부대는 먼저 주둔시킨다 (성에 들어간 부대는 들판에서 공격할 수 없다)
    if (target.type === "unit") await settleReturnArrivalOf(target.targetOwnerId, ctx.missionKey, target.targetId);
    // 바다 위의 싸움이면 그 바다의 날씨를 잠금 밖에서 먼저 받아 둔다
    const foe = target.type === "unit" ? await prisma.missionUser.findUnique({ where: { userId: target.targetOwnerId }, select: { data: true } }) : null;
    const seaWeather = foe && target.type === "unit" && loadUnits(foe.data).some((u) => u.id === target.targetId && u.ship) ? await loadSeaWeather() : null;
    const battleId = await withNamedLock(`autobattle:${userId}`, async (tx: Tx) => {
      const now = Date.now();
      const previous = await resumeMassEncounter(tx, userId, ctx.missionKey, requestId);
      if (previous) return previous.battleId;
      const user = await tx.missionUser.findUnique({
        where: { userId },
        select: { data: true, nickname: true, lat: true, lon: true, location_updated_at: true },
      });
      if (!user) throw new BattleError("not_found", 404, "사용자를 찾을 수 없습니다.");
      const data = toJsonObject(user.data);
      const atk = buildAttackerFormation(
        data,
        { slots: slots as Array<string | null> },
        {
          nickname: user.nickname,
          lat: user.lat === null ? null : Number(user.lat),
          lon: user.lon === null ? null : Number(user.lon),
          updatedAt: user.location_updated_at ? user.location_updated_at.getTime() : null,
        },
        now,
      );
      const myTroops = await readTroopBonuses(tx, userId, ctx.missionKey);
      if (atk.resolved.some((r) => r.commanderId === "lord") && !troopTotal(myTroops.troops.lord)) {
        throw new BattleError("no_troops", 409, "영주에게 훈련된 병사를 배치해야 출전할 수 있습니다.");
      }
      // 군선에 탄 부대는 다른 군선과 항구만, 뭍의 부대는 뭍의 상대만 공격한다
      const aboard = loadUnits(data).filter((u) => u.ship && atk.resolved.some((r) => r.commanderId === u.id)).length;
      const berth = target.type === "castle" ? HARBOR_BY_KEY.get(target.castleKey)?.berth : undefined;
      if (aboard && (target.type === "outlaw" || target.type === "lord" || (target.type === "castle" && !berth))) {
        throw new BattleError("aboard_ship", 409, "군선에 탄 부대는 다른 군선과 항구만 공격할 수 있습니다.");
      }
      const attackers: ArmyCommander[] = atk.resolved.map((r) => ({
        commanderId: r.commanderId,
        name: r.commanderId === "lord" ? `영주 ${r.name}` : r.name,
        kind: r.kind as CommanderKind,
        level: r.level,
        troops: myTroops.troops[r.commanderId] ?? null,
        mult: myTroops.mult,
        ...(r.commanderId === "lord" ? { lordId: selectedLordId(data) } : {}),
      }));
      const seed = makeBattleSeed();
      const id = makeBattleId();
      const begin = async (
        defenders: ArmyCommander[] | { tier: 1 | 2 | 3 },
        walls: MassBattleSpec["walls"],
        meta: Omit<MassSetup, "target" | "resolved" | "sources">,
      ): Promise<{ battleId: string }> => {
        const foeTotal = "tier" in defenders ? outlawTroops(defenders.tier) : commandersTroops(defenders);
        const sea = meta.sea && !("tier" in defenders) ? defenders : null;
        const weather = sea && meta.at && seaWeather ? weatherAt(seaWeather, meta.at.lat, meta.at.lon) : null;
        const scale = sea ? seaScale(attackers, sea) : battleScale(commandersTroops(attackers), foeTotal);
        const mine = buildArmy(attackers, scale);
        const foe = "tier" in defenders ? outlawArmy(defenders.tier, scale) : buildArmy(defenders, scale);
        const spec: MassBattleSpec = { seed, walls, armies: [mine.army, foe.army], ...(sea ? { ships: shipSpecs([attackers.map((c) => c.name), sea.map((c) => c.name)]), ...(weather ? { weather } : {}) } : {}) };
        // 사냥에는 식량이 들지 않는다. 식량이 떨어져도 사냥으로 다시 모을 수 있어야 한다.
        const food = "tier" in defenders ? 0 : commandersTroops(attackers);
        if (food) await spendFoodInTx(tx, userId, ctx.missionKey, food);
        return beginMassEncounter(tx, userId, ctx.missionKey, id, requestId, now, {
          target,
          resolved: atk.resolved,
          sources: [mine.sources, foe.sources],
          food,
          ...meta,
        }, spec);
      };

      if (target.type === "outlaw") {
        const peek = await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId }, select: { dong: true } });
        if (!peek) throw new BattleError("not_found", 404, "무법자를 찾을 수 없습니다.");
        await acquirePgLock(tx, `neutral:${peek.dong.trim()}`);
        const row = await tx.territoryNeutralUnit.findUnique({ where: { id: target.wildId } });
        if (!row) throw new BattleError("not_found", 404, "무법자를 찾을 수 없습니다.");
        if (claimedByOther(row.quizKey, userId, now)) {
          throw new BattleError("outlaw_busy", 409, "다른 영주가 이 무법자와 싸우고 있습니다.");
        }
        const pos = outlawPositionAt(row, now);
        const dist = haversineM(atk.leadPos.lat, atk.leadPos.lon, pos.lat, pos.lon);
        if (dist > ATTACK_RANGE_M + ATTACK_RANGE_SLACK_M) {
          throw new BattleError("too_far", 400, tooFarMessage(dist, ATTACK_RANGE_M));
        }
        const tier = outlawTierForId(row.id);
        // 전투가 끝날 때까지 무법자를 붙잡아 둔다.
        await tx.territoryNeutralUnit.update({
          where: { id: row.id },
          data: {
            lat: pos.lat,
            lon: pos.lon,
            destLat: pos.lat,
            destLon: pos.lon,
            legStartedAt: BigInt(now),
            legEndsAt: BigInt(now + OUTLAW_HOLD_MS),
            updatedAt: BigInt(now),
            quizKey: makeClaim({ userId, battleId: id, until: now + OUTLAW_HOLD_MS }),
          },
        });
        return (await begin({ tier }, null, {
          defenderName: OUTLAW_TIER_LABEL[tier],
          tier,
          at: { lat: pos.lat, lon: pos.lon },
          defOwner: null,
          defLead: null,
          reinforced: [],
          home: false,
        })).battleId;
      }

      if (target.type === "unit" || target.type === "lord") {
        const snap = await resolveDefenderSnapshot(tx, userId, target.targetOwnerId, target.targetId, now);
        const sea = !!snap.defender.ship;
        if (aboard !== (sea ? atk.resolved.length : 0)) {
          throw new BattleError("aboard_ship", 409, sea ? "바다 위의 군선은 군선에 탄 부대만 공격할 수 있습니다." : "군선에 탄 부대는 뭍의 부대를 공격할 수 없습니다.");
        }
        const dist = haversineM(atk.leadPos.lat, atk.leadPos.lon, snap.defender.lat, snap.defender.lon);
        if (dist > ATTACK_RANGE_M + ATTACK_RANGE_SLACK_M) {
          throw new BattleError("too_far", 400, tooFarMessage(dist, ATTACK_RANGE_M));
        }
        if (await isSameHousehold(tx, ctx.missionKey, userId, target.targetOwnerId)) throw new BattleError("same_household", 409, "같은 주군 아래 있는 사람은 공격할 수 없습니다.");
        const ownerNation = await tx.territoryNationMember.findFirst({
          where: { userId: target.targetOwnerId, nation: approvedNation(ctx.missionKey) },
          select: { nationId: true },
        });
        if (ownerNation) {
          const mine = await siegeFaction(tx, userId, ctx.missionKey);
          const gate = await canAttack(tx, ctx.missionKey, mine.id, ownerNation.nationId);
          if (!gate.ok) throw new BattleError("blocked", 409, "외교 관계상 공격할 수 없습니다.");
        }
        const ownerTroops = await readTroopBonuses(tx, target.targetOwnerId, ctx.missionKey);
        const hasLordArmy = troopTotal(ownerTroops.troops.lord) > 0;
        if (target.type === "lord" && !hasLordArmy) throw new BattleError("target_unavailable", 409, "상대 영주에게 출전 병력이 없습니다.");
        // 해상전에는 싸움터 가까이 있는 군선만 함께한다 (먼 바다의 배가 가라앉거나 빼앗기지 않게)
        const mineAfloat = loadUnits(data), theirs = loadUnits(snap.ownerData);
        const nearFight = (units: Unit[], id: string | null): boolean => {
          const unit = units.find((u) => u.id === id);
          if (!unit) return false;
          const at = unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : unit;
          return haversineM(at.lat, at.lon, snap.defender.lat, snap.defender.lon) <= SEA_FLEET_M;
        };
        if (sea) {
          const far = new Set(attackers.filter((c) => !nearFight(mineAfloat, c.commanderId)).map((c) => c.commanderId));
          attackers.splice(0, attackers.length, ...attackers.filter((c) => !far.has(c.commanderId)));
          atk.resolved.splice(0, atk.resolved.length, ...atk.resolved.filter((r) => !far.has(r.commanderId)));
        }
        const built = formationFromList(
          listCommanders(snap.ownerData, snap.ownerNickname, now)
            // 공격받은 지휘관은 귀환 중이어도 싸우지만, 귀환 중인 다른 지휘관은 도우러 오지 않는다
            .filter((c) => !!c.ship === sea && (!sea || nearFight(theirs, c.id)) && (c.id !== "lord" || hasLordArmy) && (c.id === target.targetId || !c.returning)),
          target.targetId,
        );
        if (!built.leadId) throw new BattleError("target_unavailable", 409, "상대 편성을 구성할 수 없습니다.");
        const defenders = commandersFrom(built, ownerTroops, snap.ownerData);
        const isLord = target.type === "lord";
        const crew = (side: 0 | 1, list: ArmyCommander[], units: Unit[]): SeaCrew[] => list.flatMap((c) => {
          const ship = units.find((u) => u.id === c.commanderId)?.ship;
          return ship ? [{ side, unitId: c.commanderId!, harborKey: ship }] : [];
        });
        return (await begin(defenders, null, {
          defenderName: isLord || !snap.ownerName ? snap.defender.name : `${snap.ownerName}의 ${snap.defender.name}`,
          tier: null,
          at: { lat: snap.defender.lat, lon: snap.defender.lon },
          ...(sea ? { sea: true as const, crews: [...crew(0, attackers, mineAfloat), ...crew(1, defenders, theirs)] } : {}),
          defOwner: target.targetOwnerId,
          defLead: built.leadId,
          reinforced: [],
          home: false,
        })).battleId;
      }

      // 성벽 배치와 같은 시점의 주둔 명단으로 공성을 시작한다.
      await acquirePgLock(tx, `castle:${target.castleKey}`);
      await ensureTownRow(tx, ctx.missionKey, target.castleKey);
      const castle = await loadCastle(tx, target.castleKey, ctx.missionKey);
      if (!castle) throw new BattleError("not_found", 404, "성을 찾을 수 없습니다.");
      if (castle.meta.status !== "active") throw new BattleError("castle_pending", 409, "아직 짓고 있는 성입니다.");
      if (castle.meta.owner === userId) throw new BattleError("own_castle", 409, "내 성은 공격할 수 없습니다.");
      if (castle.meta.owner && await isSameHousehold(tx, ctx.missionKey, userId, castle.meta.owner)) throw new BattleError("same_household", 409, "같은 주군 아래 있는 사람은 공격할 수 없습니다.");
      const mine = await siegeFaction(tx, userId, ctx.missionKey);
      const ownerId = castle.meta.owner ?? null;
      const wait = await siegeWait(tx, ctx.missionKey, castle, mine.id);
      if (wait) {
        const minutes = Math.ceil((wait.until - now) / 60_000);
        if (wait.reason === "home") throw new BattleError("siege_home", 409, `새로 세운 영주성이라 ${minutes < 60 ? `${minutes}분` : `${Math.ceil(minutes / 60)}시간`} 동안 보호받고 있습니다.`);
        throw new BattleError(`siege_${wait.reason}`, 409, wait.reason === "shield" ? `갓 지은 요새라 ${minutes}분 동안 공격할 수 없습니다.` : `방금 공성한 성입니다. ${minutes}분 뒤에 다시 공격할 수 있습니다.`);
      }
      // 배로 온 부대는 항구 앞바다까지의 거리로 본다
      const front = berth && loadUnits(data).some((u) => u.ship && u.id === atk.leadId) ? berth : castle;
      const dist = haversineM(atk.leadPos.lat, atk.leadPos.lon, front.lat, front.lon);
      // 인접하지 않으면 too_far로 돌려보내 지도에서 먼저 행군하게 한다. 길이 성 바로 앞까지 없을 수 있어 행군을 마친 뒤에는 넉넉히 본다.
      const reach = body.marched === true ? BATTLE_PROXIMITY_M : SIEGE_ADJACENT_M;
      if (dist > reach) throw new BattleError("too_far", 400, tooFarMessage(dist, reach));
      // 먼저 도착한 선두가 전투를 열고, 이 성으로 행군 중인 지휘관은 도착하는 시각에 전장에 들어온다
      const myUnits = loadUnits(data);
      const isNear = (at: { lat: number; lon: number }): boolean =>
        Math.min(...[castle, ...(berth ? [berth] : [])].map((gate) => haversineM(at.lat, at.lon, gate.lat, gate.lon))) <= BATTLE_PROXIMITY_M * 2;
      for (const c of [...attackers]) {
        if (!c.commanderId || c.commanderId === atk.leadId) continue;
        let arrivesAt: number | null = null;
        if (c.commanderId === "lord") {
          // 영주 행군은 지도(브라우저)가 들고 있어 도착 시각을 함께 보내 준다
          const at = typeof body.lordArrivesAt === "number" && Number.isFinite(body.lordArrivesAt) ? body.lordArrivesAt : null;
          const here = { lat: Number(user.lat), lon: Number(user.lon) };
          const voyage = readLordVoyage(data);
          // 저장된 자리에서 걸어서(배나 역마차를 탔으면 시간표대로) 올 수 있는 시각보다 이를 수는 없다
          const soonest = voyage && voyage.endsAt > now && isNear(voyage) ? voyage.endsAt
            : (user.location_updated_at?.getTime() ?? now) + unitTravelMs(haversineM(here.lat, here.lon, castle.lat, castle.lon));
          if (at !== null && at > now) arrivesAt = Math.max(at, soonest);
          else if (!isNear(here)) arrivesAt = Infinity;
        } else {
          const unit = myUnits.find((u) => u.id === c.commanderId);
          const mt = unit?.moveTarget ?? null;
          if (mt && mt.endsAt > now && isNear(mt)) arrivesAt = mt.endsAt;
          else if (!unit || !isNear(mt ? positionAtMoveTarget(mt, now) : unit)) arrivesAt = Infinity;
        }
        if (arrivesAt === null) continue;
        const sec = (arrivesAt - now) / 1000;
        if (sec >= SIEGE_SAFETY_SECONDS - 60) {
          // 이 성으로 오고 있지 않거나 전투가 끝날 때까지 못 오는 부대는 이번 전투에 넣지 않는다
          attackers.splice(attackers.indexOf(c), 1);
          const slot = atk.resolved.findIndex((r) => r.commanderId === c.commanderId);
          if (slot >= 0) atk.resolved.splice(slot, 1);
          continue;
        }
        c.arriveIn = sec;
      }
      const worn = ownerId ? (await tx.territorySiege.aggregate({ where: { missionKey: ctx.missionKey, castleKey: target.castleKey }, _max: { gauge: true } }))._max.gauge ?? 0 : 0;
      const home = ownerId && castle.meta.kind === "lord" ? await findHomeCastle(tx, ownerId, ctx.missionKey) : null;
      const isHome = !!home && home.castleKey === target.castleKey;
      let defenders: ArmyCommander[] = garrisonCommanders(castle.meta.kind, target.castleKey);
      let homeWall: number | null = null;
      let homeChi = 0;
      let castleLook: CastleLook;
      if (castle.meta.kind === "harbor" || castle.meta.kind === "station") {
        const town = settleCity(parseTownCity(castle.townCity, now, castle.meta.kind), now).state;
        homeWall = town.buildings.wall;
        homeChi = town.chi;
        castleLook = { [castle.meta.kind]: true, buildings: town.buildings };
      } else castleLook = defaultCastleLook(castle.meta.kind);
      const reinforced: Array<{ lenderUserId: string; unitId: string }> = [];
      if (ownerId) {
        const ownerRow = await tx.missionUser.findUnique({ where: { userId: ownerId }, select: { data: true, nickname: true } });
        if (ownerRow) {
          const holder = await tx.territoryNationMember.findFirst({
            where: { userId: ownerId, nation: approvedNation(ctx.missionKey) },
            select: { nationId: true },
          });
          if (holder) {
            const gate = await canAttack(tx, ctx.missionKey, mine.id, holder.nationId);
            if (!gate.ok) throw new BattleError("blocked", 409, "외교 관계상 공격할 수 없습니다.");
          }
          const ownerTroops = await readTroopBonuses(tx, ownerId, ctx.missionKey);
          const stationed = stationedCommanderIds(loadUnits(ownerRow.data), lordGarrisonCastle(ownerRow.data), target.castleKey);
          const ids = castleDefenderIds(stationed, castle.meta.defenderIds);
          const ready = listCommanders(toJsonObject(ownerRow.data), ownerRow.nickname, now)
            .filter((c) => ids.includes(c.id) && !c.injuredUntil && (c.id !== "lord" || troopTotal(ownerTroops.troops.lord) > 0))
            .map((c) => ({ ...c, available: true }));
          const built = formationFromList(ready);
          defenders = commandersFrom(built, ownerTroops, ownerRow.data);
          if (isHome) {
            homeWall = ownerTroops.wallLevel;
            homeChi = ownerTroops.chi;
            castleLook = { buildings: { ...ownerTroops.buildings } };
          }
          // 원군: 성주의 방어 부대가 차지하지 않은 자리만 쓴다.
          if (defenders.length < CASTLE_DEFENDER_CAP) {
            for (const rec of await listReinforcements(tx, ctx.missionKey, target.castleKey)) {
              if (defenders.length >= CASTLE_DEFENDER_CAP) break;
              const lender = await lenderCommander(tx, rec.lenderUserId, ctx.missionKey, rec.unitId, target.castleKey);
              if (!lender) continue;
              defenders.push(lender);
              reinforced.push({ lenderUserId: rec.lenderUserId, unitId: rec.unitId });
            }
          }
          if (defenders.length === 0) defenders = militiaCommanders(worn);
        }
      }
      return (await begin(defenders, wallSpec(castleWallLevel(castle.meta.kind, homeWall), homeChi, worn), {
        defenderName: castle.name,
        tier: null,
        defOwner: ownerId,
        defLead: null,
        reinforced,
        home: isHome,
        castleLook,
        at: { lat: castle.lat, lon: castle.lon },
      })).battleId;
    });
    return NextResponse.json({ ok: true, battleId });
  } catch (error) {
    if (error instanceof BattleError || error instanceof CityError) {
      return NextResponse.json({ ok: false, code: error.code, message: error.message }, { status: error.status });
    }
    console.error("[mass-battle] start failed", error);
    return NextResponse.json({ ok: false, code: "battle_failed" }, { status: 500 });
  }
}

/** 상대 지휘관 편성 → 부대 재료 (병력·건물 보정 포함) */
function commandersFrom(
  built: ReturnType<typeof formationFromList>,
  army: Awaited<ReturnType<typeof readTroopBonuses>>,
  ownerData: unknown,
): ArmyCommander[] {
  const out: ArmyCommander[] = [];
  built.formation.forEach((slot, i) => {
    const id = built.ids[i];
    if (!slot || !id) return;
    out.push({
      commanderId: id, name: slot.name, kind: slot.kind as CommanderKind, level: slot.level, troops: army.troops[id] ?? null, mult: army.mult,
      ...(id === "lord" ? { lordId: selectedLordId(ownerData) } : {}),
    });
  });
  return out;
}

/** 지도에서 고른 영주 모델 (전투 화면에 그대로 나온다) */
function selectedLordId(data: unknown): string {
  return extractMapUserSettingsFromData(data).selectedCharacter;
}

/** 원군 부대 (주둔 상태·성이 일치할 때만). 보낸 사람의 실제 병력과 연구로 싸우고, 잃은 병력은 보낸 사람에게서 뺀다. */
async function lenderCommander(tx: Tx, lenderUserId: string, missionKey: string, unitId: string, castleKey: string): Promise<ArmyCommander | null> {
  const lender = await tx.missionUser.findUnique({ where: { userId: lenderUserId }, select: { data: true } });
  if (!lender) return null;
  const data = toJsonObject(lender.data);
  const unit = loadUnits(data).find((u) => u.id === unitId);
  if (!unit || unit.state !== "garrisoned" || unit.castleKey !== castleKey) return null;
  const { troops, mult } = await readTroopBonuses(tx, lenderUserId, missionKey);
  // 보낸 뒤에 병력을 모두 빼낸 부대는 싸우지 않는다
  if (!troopTotal(troops[unitId])) return null;
  const progress = readCommanders(data)[unitId];
  return {
    commanderId: allyCommanderId({ lenderUserId, unitId }),
    name: `원군 ${unit.name}`,
    kind: toAutoBattleKind(typeof progress?.kind === "string" ? progress.kind : "infantry"),
    level: levelFromXp(typeof progress?.xp === "number" ? progress.xp : 0),
    troops: troops[unitId]!,
    mult,
  };
}
