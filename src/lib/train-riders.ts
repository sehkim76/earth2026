import { TRAIN_UNIT_CAP } from "@/lib/ferries";
import type prisma from "@/lib/prismadb";
import type { Tx } from "@/lib/territory";
import { storedUnitArray } from "@/lib/unit-query";
import { isFerryRide, type FerryRide } from "@/lib/units";

/** 자리가 찰 수 있는 역마차에 탄 부대들의 구간 (서버 전용). except는 지금 주문하는 부대로, 세지 않는다. */
export async function loadTrainRiders(db: Tx | typeof prisma, missionKey: string, now: number, except?: { userId: string; unitId: string }): Promise<FerryRide[]> {
  const rows = await db.$queryRaw<{ ride: unknown }[]>`
    SELECT ride FROM "MissionUser"
    CROSS JOIN LATERAL jsonb_array_elements(${storedUnitArray}) AS u
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(u #> '{moveTarget,rides}') = 'array' THEN u #> '{moveTarget,rides}' ELSE '[]'::jsonb END) AS ride
    WHERE "ARMissionKey" = ${missionKey} AND u->>'state' = 'field'
      AND NOT ("userId" = ${except?.userId ?? ""} AND u->>'id' = ${except?.unitId ?? ""})
      AND ride ? 'stops' AND (ride->>'arriveAt')::float8 > ${now}::float8
  `;
  const rides = rows.map(({ ride }) => ride).filter(isFerryRide);
  const count = new Map<string, number>();
  for (const { ship } of rides) count.set(ship, (count.get(ship) ?? 0) + 1);
  return rides.filter(({ ship }) => count.get(ship)! >= TRAIN_UNIT_CAP);
}
