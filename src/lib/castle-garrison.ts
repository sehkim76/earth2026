import { parseHarborCity, settleCity } from "@/lib/city";
import { HARBOR_BY_KEY } from "@/lib/harbors";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import { countReinforced, ensureCastleSeason, haversineM, JOIN_RADIUS_M, serializeCastleMeta, type Tx } from "@/lib/territory";
import { castleDefenderIds, stationedCommanderIds, CASTLE_DEFENDER_CAP, positionAtMoveTarget, UNIT_GARRISON_CAP_PER_CASTLE, type Unit } from "@/lib/units";

interface GarrisonChange {
  userId: string;
  missionKey: string;
  castleKey: string;
  unitId: string;
  /** board: 항구에서 군선에 탄다. land: 항구에 배를 대고 내린다 (남의 항구여도 된다). */
  mode: "in" | "out" | "defend" | "reserve" | "board" | "land";
  units: Unit[];
  lordCastle: string | null;
  lordPosition?: { lat: number; lon: number } | null;
}

export class GarrisonError extends Error {}

// Caller holds the player's unit lock and saves the returned roster in the same transaction.
export async function changeCastleGarrison(tx: Tx, input: GarrisonChange) {
  const { castleKey, unitId, mode, units, lordCastle } = input;
  const harbor = HARBOR_BY_KEY.get(castleKey);
  const near = (unit: Unit, at: { lat: number; lon: number }): boolean => {
    const now = Date.now();
    if (unit.moveTarget && unit.moveTarget.endsAt > now) throw new GarrisonError("still_moving");
    const pos = unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : unit;
    return haversineM(pos.lat, pos.lon, at.lat, at.lon) <= JOIN_RADIUS_M;
  };
  if (mode === "land") {
    const sailor = units.find((item) => item.id === unitId);
    if (!sailor?.ship || !harbor?.berth) throw new GarrisonError("unit_unavailable");
    if (!near(sailor, harbor.berth)) throw new GarrisonError("out_of_range");
    const { lat, lon } = harbor;
    const ashore: Unit = { ...sailor, ship: null, lat, lon, moveTarget: null, lastMoveAt: Date.now() };
    return { units: units.map((item) => (item.id === unitId ? ashore : item)), lordCastle, garrison: 0, defenderIds: [], lat, lon };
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
    return { units, lordCastle, garrison: stationed.length, defenderIds, lat: castle.lat, lon: castle.lon };
  }
  if (mode === "board") {
    if (isLord || !unit) throw new GarrisonError("lord_ashore");
    if (!harbor?.berth) throw new GarrisonError("no_ship");
    if (current !== castleKey && (current || unit.state !== "field" || unit.ship || !near(unit, castle))) throw new GarrisonError("out_of_range");
    const built = settleCity(parseHarborCity(castle.harborCity, Date.now()), Date.now()).state.ships?.war ?? 0;
    if (units.filter((item) => item.ship === castleKey).length >= built) throw new GarrisonError("no_ship");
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
  const garrison = stationedCommanderIds(nextUnits, nextLord, castleKey).length;
  if (entering && current !== castleKey && defenderIds.length < CASTLE_DEFENDER_CAP) defenderIds.push(unitId);
  if (!entering) defenderIds = defenderIds.filter(id => id !== unitId);
  await tx.aRMissionEvent.updateMany({
    where: { EventKey: castleKey, ARMissionKey: input.missionKey },
    data: { string_param1: serializeCastleMeta({ ...castle.meta, garrison, defenderIds }) },
  });
  return { units: nextUnits, lordCastle: nextLord, garrison, defenderIds, lat: castle.lat, lon: castle.lon, ...(mode === "board" ? harbor?.berth : {}) };
}
