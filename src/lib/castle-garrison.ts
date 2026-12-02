import { acquirePgLock } from "@/lib/pg-advisory-lock";
import { classAtLeast, countReinforced, ensureCastleSeason, getUserClass, haversineM, JOIN_RADIUS_M, serializeCastleMeta, type Tx } from "@/lib/territory";
import { castleDefenderIds, stationedCommanderIds, CASTLE_DEFENDER_CAP, positionAtMoveTarget, UNIT_GARRISON_CAP_PER_CASTLE, type Unit } from "@/lib/units";

interface GarrisonChange {
  userId: string;
  missionKey: string;
  castleKey: string;
  unitId: string;
  mode: "in" | "out" | "defend" | "reserve";
  units: Unit[];
  lordCastle: string | null;
  lordPosition?: { lat: number; lon: number } | null;
}

export class GarrisonError extends Error {}

// Caller holds the player's unit lock and saves the returned roster in the same transaction.
export async function changeCastleGarrison(tx: Tx, input: GarrisonChange) {
  const { castleKey, unitId, mode, units, lordCastle } = input;
  await acquirePgLock(tx, `castle:${castleKey}`);
  const castle = await ensureCastleSeason(tx, castleKey, input.missionKey);
  if (!castle) throw new GarrisonError("castle_not_found");
  if (castle.meta.owner !== input.userId) throw new GarrisonError("not_owner");
  const isLord = unitId === "lord";
  const unit = units.find((item) => item.id === unitId);
  if (!isLord && !unit) throw new GarrisonError("unit_not_found");
  if (mode === "in" && castle.meta.kind !== "lord" && !classAtLeast(await getUserClass(tx, input.userId), "noble")) {
    throw new GarrisonError("class_ineligible");
  }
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
  const entering = mode === "in";
  if (entering && current !== castleKey) {
    if (current || (unit && unit.state !== "field")) throw new GarrisonError("unit_unavailable");
    const now = Date.now();
    if (unit?.moveTarget && unit.moveTarget.endsAt > now) throw new GarrisonError("still_moving");
    const pos = unit ? (unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : unit) : input.lordPosition;
    if (!pos || haversineM(pos.lat, pos.lon, castle.lat, castle.lon) > JOIN_RADIUS_M) throw new GarrisonError("out_of_range");
    if (stationed.length + await countReinforced(tx, input.missionKey, castleKey) >= UNIT_GARRISON_CAP_PER_CASTLE) throw new GarrisonError("garrison_full");
  }
  if (!entering && current !== castleKey) throw new GarrisonError("not_garrisoned");
  const nextCastle = entering ? castleKey : null;
  const nextLord = isLord ? nextCastle : lordCastle;
  const nextUnits = units.map((item): Unit => item.id === unitId ? {
    ...item, state: entering ? "garrisoned" : "field", castleKey: nextCastle,
    lat: castle.lat, lon: castle.lon, moveTarget: null, lastMoveAt: Date.now(),
  } : item);
  const garrison = stationedCommanderIds(nextUnits, nextLord, castleKey).length;
  if (entering && current !== castleKey && defenderIds.length < CASTLE_DEFENDER_CAP) defenderIds.push(unitId);
  if (!entering) defenderIds = defenderIds.filter(id => id !== unitId);
  await tx.aRMissionEvent.updateMany({
    where: { EventKey: castleKey, ARMissionKey: input.missionKey },
    data: { string_param1: serializeCastleMeta({ ...castle.meta, garrison, defenderIds }) },
  });
  return { units: nextUnits, lordCastle: nextLord, garrison, defenderIds, lat: castle.lat, lon: castle.lon };
}
