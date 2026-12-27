import { parseTownCity, settleCity } from "@/lib/city";
import { BOARD_REACH_M, HARBOR_BY_KEY, HARBORS } from "@/lib/harbors";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import { countReinforced, ensureCastleSeason, grantInfluence, haversineM, JOIN_RADIUS_M, serializeCastleMeta, type Tx } from "@/lib/territory";
import { castleDefenderIds, makeWarship, stationedCommanderIds, CASTLE_DEFENDER_CAP, positionAtMoveTarget, UNIT_GARRISON_CAP_PER_CASTLE, unusedFare, type Unit } from "@/lib/units";

interface GarrisonChange {
  userId: string;
  missionKey: string;
  castleKey: string;
  unitId: string;
  /** board: 항구에서 군선에 탄다. land: 항구(남의 항구여도 된다)나 바닷가 도로(shore)에 내린다. */
  mode: "in" | "out" | "defend" | "reserve" | "board" | "land";
  units: Unit[];
  /** 부대 없이 바다에 나와 있는 군선. 내린 배는 여기에 남고, 다시 타면 빠진다. */
  warships: Unit[];
  /** 항구가 아니라 바다에 세워 둔 이 군선에 탄다 */
  shipId?: string;
  lordCastle: string | null;
  shore?: { lat: number; lon: number } | null;
  lordPosition?: { lat: number; lon: number } | null;
}

export class GarrisonError extends Error {}

/** 이 항구에서 만들어 지금 항구에 대 놓은 군선 수 */
export function dockedWarships(harborCity: string | null | undefined, harborKey: string, units: Unit[], warships: Unit[]): number {
  const now = Date.now();
  const built = settleCity(parseTownCity(harborCity, now, "harbor"), now).state.ships?.war ?? 0;
  return Math.max(0, built - [...units, ...warships].filter((item) => item.ship === harborKey).length);
}

/** 부대가 내린 자리에 남는 배. 만든 항구에 내렸으면 그 항구에 정박한다. */
function leftShip(sailor: Unit, harborKey: string): Unit[] {
  if (!sailor.ship || sailor.ship === harborKey) return [];
  const now = Date.now();
  return [makeWarship(sailor.ship, sailor.moveTarget ? positionAtMoveTarget(sailor.moveTarget, now) : sailor, now)];
}

/** 항구에 대 놓은 군선을 부대 없이 앞바다로 내보낸다. 부대 잠금을 잡고 부른다. */
export async function launchWarship(tx: Tx, input: { userId: string; missionKey: string; castleKey: string; units: Unit[]; warships: Unit[] }): Promise<Unit> {
  const { castleKey, units, warships } = input;
  const berth = HARBOR_BY_KEY.get(castleKey)?.berth;
  if (!berth) throw new GarrisonError("no_ship");
  await acquirePgLock(tx, `castle:${castleKey}`);
  const castle = await ensureCastleSeason(tx, castleKey, input.missionKey);
  if (castle?.meta.owner !== input.userId) throw new GarrisonError("not_owner");
  if (dockedWarships(castle.townCity, castleKey, units, warships) < 1) throw new GarrisonError("no_ship");
  return makeWarship(castleKey, berth, Date.now());
}

// Caller holds the player's unit lock and saves the returned roster in the same transaction.
export async function changeCastleGarrison(tx: Tx, input: GarrisonChange) {
  const { castleKey, unitId, mode, units, lordCastle, warships } = input;
  const harbor = HARBOR_BY_KEY.get(castleKey);
  const near = (unit: Unit, at: { lat: number; lon: number }, reachM = JOIN_RADIUS_M): boolean => {
    const now = Date.now();
    if (unit.moveTarget && unit.moveTarget.endsAt > now) throw new GarrisonError("still_moving");
    const pos = unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : unit;
    return haversineM(pos.lat, pos.lon, at.lat, at.lon) <= reachM;
  };
  if (mode === "land") {
    const sailor = units.find((item) => item.id === unitId);
    if (!sailor?.ship || sailor.state !== "field") throw new GarrisonError("unit_unavailable");
    if (!castleKey && !input.shore) throw new GarrisonError("no_shore_road");
    const ground = input.shore ?? harbor;
    if (!ground || (!input.shore && !harbor?.berth)) throw new GarrisonError("unit_unavailable");
    if (!near(sailor, input.shore ?? harbor!.berth!, BOARD_REACH_M)) throw new GarrisonError("out_of_range");
    const { lat, lon } = ground;
    const ashore: Unit = { ...sailor, ship: null, lat, lon, moveTarget: null, lastMoveAt: Date.now() };
    return { units: units.map((item) => (item.id === unitId ? ashore : item)), warships: [...warships, ...leftShip(sailor, castleKey)], lordCastle, garrison: 0, defenderIds: [], lat, lon };
  }
  if (mode === "board" && input.shipId) {
    const ship = warships.find((item) => item.id === input.shipId);
    const boarder = units.find((item) => item.id === unitId);
    if (!ship) throw new GarrisonError("no_ship");
    if (!boarder || boarder.state !== "field" || boarder.ship) throw new GarrisonError("unit_unavailable");
    if (ship.moveTarget) throw new GarrisonError("still_moving");
    // 항구에 내린 부대는 그 선착장에 둔 배에 다시 탄다 (항구와 선착장은 떨어져 있다)
    if (!near(boarder, ship, BOARD_REACH_M) && !HARBORS.some((port) => port.berth && near(boarder, port, BOARD_REACH_M) && near(ship, port.berth, BOARD_REACH_M))) throw new GarrisonError("out_of_range");
    const { lat, lon } = ship;
    const aboard: Unit = { ...boarder, ship: ship.ship, lat, lon, moveTarget: null, lastMoveAt: Date.now() };
    return { units: units.map((item) => (item.id === unitId ? aboard : item)), warships: warships.filter((item) => item !== ship), lordCastle, garrison: 0, defenderIds: [], lat, lon };
  }
  await acquirePgLock(tx, `castle:${castleKey}`);
  const castle = await ensureCastleSeason(tx, castleKey, input.missionKey);
  if (!castle) throw new GarrisonError("castle_not_found");
  if (castle.meta.owner !== input.userId) throw new GarrisonError("not_owner");
  const isLord = unitId === "lord";
  const unit = units.find((item) => item.id === unitId);
  if (!isLord && !unit) throw new GarrisonError("unit_not_found");
  if (castle.meta.status !== "active") throw new GarrisonError("castle_pending");
  const current = isLord ? lordCastle : unit?.state === "garrisoned" ? unit.castleKey : null;
  const stationed = stationedCommanderIds(units, lordCastle, castleKey);
  let defenderIds = castleDefenderIds(stationed, castle.meta.defenderIds);
  if (mode === "defend" || mode === "reserve") {
    if (current !== castleKey) throw new GarrisonError("not_garrisoned");
    if (mode === "reserve") defenderIds = defenderIds.filter(id => id !== unitId);
    else if (!defenderIds.includes(unitId)) {
      if (defenderIds.length >= CASTLE_DEFENDER_CAP) throw new GarrisonError("defense_full");
      defenderIds.push(unitId);
    }
    await tx.aRMissionEvent.updateMany({
      where: { EventKey: castleKey, ARMissionKey: input.missionKey },
      data: { string_param1: serializeCastleMeta({ ...castle.meta, garrison: stationed.length, defenderIds }) },
    });
    return { units, warships, lordCastle, garrison: stationed.length, defenderIds, lat: castle.lat, lon: castle.lon };
  }
  if (mode === "board") {
    if (isLord || !unit) throw new GarrisonError("lord_ashore");
    if (!harbor?.berth) throw new GarrisonError("no_ship");
    if (current !== castleKey && (current || unit.state !== "field" || unit.ship || !near(unit, castle, BOARD_REACH_M))) throw new GarrisonError("out_of_range");
    if (dockedWarships(castle.townCity, castleKey, units, warships) < 1) throw new GarrisonError("no_ship");
  }
  const entering = mode === "in";
  if (entering && current !== castleKey) {
    if (current || (unit && unit.state !== "field")) throw new GarrisonError("unit_unavailable");
    const pos = input.lordPosition;
    // 배를 탄 부대는 항구 앞바다에서 들어간다
    if (unit ? !near(unit, (unit.ship && harbor?.berth) || castle) : !pos || haversineM(pos.lat, pos.lon, castle.lat, castle.lon) > JOIN_RADIUS_M) throw new GarrisonError("out_of_range");
    if (stationed.length + await countReinforced(tx, input.missionKey, castleKey) >= UNIT_GARRISON_CAP_PER_CASTLE) throw new GarrisonError("garrison_full");
  }
  if (mode === "out" && current !== castleKey) throw new GarrisonError("not_garrisoned");
  const nextCastle = entering ? castleKey : null;
  const nextLord = isLord ? nextCastle : lordCastle;
  const nextUnits = units.map((item): Unit => item.id === unitId ? {
    ...item, state: entering ? "garrisoned" : "field", castleKey: nextCastle,
    lat: castle.lat, lon: castle.lon, ...(mode === "board" ? harbor?.berth : {}), ship: mode === "board" ? castleKey : null, moveTarget: null, lastMoveAt: Date.now(),
  } : item);
  // 타려던 배나 역마차를 두고 성에 들어가면 운임을 돌려준다
  await grantInfluence(tx, input.userId, unusedFare(unit?.moveTarget?.rides, Date.now()));
  const garrison = stationedCommanderIds(nextUnits, nextLord, castleKey).length;
  if (entering && current !== castleKey && defenderIds.length < CASTLE_DEFENDER_CAP) defenderIds.push(unitId);
  if (!entering) defenderIds = defenderIds.filter(id => id !== unitId);
  await tx.aRMissionEvent.updateMany({
    where: { EventKey: castleKey, ARMissionKey: input.missionKey },
    data: { string_param1: serializeCastleMeta({ ...castle.meta, garrison, defenderIds }) },
  });
  return { units: nextUnits, warships: entering && unit ? [...warships, ...leftShip(unit, castleKey)] : warships, lordCastle: nextLord, garrison, defenderIds, lat: castle.lat, lon: castle.lon, ...(mode === "board" ? harbor?.berth : {}) };
}
