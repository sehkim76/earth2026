// 해상전 정산 (서버 전용): 침몰한 배를 없애고, 점령한 배의 주인을 바꾼다.
// 군선 수는 만든 항구(ships.war)에 적혀 있어, 주인이 바뀌면 옛 항구에서 빼고 이긴 부대가 떠나온 항구에 더한다.

import { adjustHarborWarships } from "@/lib/city";
import { HARBOR_BY_KEY, HARBORS } from "@/lib/harbors";
import type { MassShipFate } from "@/lib/mass-battle/ships";
import { haversineM, loadCastle, type Tx } from "@/lib/territory";
import { loadUnits, loadWarships, makeWarship, positionAtMoveTarget, withShipLosses, withUnits, withWarships, type Unit } from "@/lib/units";

/** 전투를 시작할 때 배마다 탄 부대와 그 배의 항구 (spec.ships와 같은 순서) */
export interface SeaCrew {
  side: 0 | 1;
  unitId: string;
  harborKey: string;
}

interface Fleet {
  units: Unit[];
  warships: Unit[];
}

interface FleetChange {
  side: 0 | 1;
  harborKey: string;
  delta: 1 | -1;
  /** 잃은 배가 가라앉았는지. 아니면 빼앗긴 것이다. */
  sunk?: boolean;
}

/**
 * 두 주인의 부대·군선 목록을 고친다 (순수). 항구마다 더하고 뺄 군선 수를 돌려준다.
 * 전투하는 사이 배에서 내렸거나 다른 전투에서 배를 잃은 부대는 건너뛴다.
 */
export function applyShipFates(crews: readonly SeaCrew[], fates: readonly MassShipFate[], fleets: [Fleet, Fleet], now: number): FleetChange[] {
  const changes: FleetChange[] = [];
  const prizes: Array<{ side: 0 | 1; at: { lat: number; lon: number } }> = [];
  crews.forEach((crew, i) => {
    const fate = fates[i];
    if (!fate || (!fate.sunk && fate.side === crew.side)) return;
    const fleet = fleets[crew.side];
    const unit = fleet.units.find((u) => u.id === crew.unitId);
    if (!unit || unit.ship !== crew.harborKey) return;
    const at = unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : { lat: unit.lat, lon: unit.lon };
    // 배를 잃은 부대는 가장 가까운 항구로 헤엄쳐 나온다
    const near = HARBORS.reduce((a, b) => (haversineM(at.lat, at.lon, b.lat, b.lon) < haversineM(at.lat, at.lon, a.lat, a.lon) ? b : a));
    fleet.units = fleet.units.map((u) => (u === unit ? { ...u, ship: null, lat: near.lat, lon: near.lon, moveTarget: null, lastMoveAt: now } : u));
    changes.push({ side: crew.side, harborKey: crew.harborKey, delta: -1, sunk: fate.sunk });
    if (!fate.sunk) prizes.push({ side: fate.side, at });
  });
  for (const { side, at } of prizes) {
    const harborKey = crews.find((crew) => crew.side === side)!.harborKey;
    fleets[side].warships = [...fleets[side].warships, makeWarship(harborKey, at, now)];
    changes.push({ side, harborKey, delta: 1 });
  }
  return changes;
}

/** 부대·항구(castle)·도시 잠금을 모두 잡고 부른다. by는 공격한 영주의 이름으로, 배를 잃은 수비 측에게 알린다. */
export async function settleShips(tx: Tx, missionKey: string, owners: [string, string], by: string, crews: readonly SeaCrew[], fates: readonly MassShipFate[], now: number): Promise<void> {
  const rows = await Promise.all(owners.map((userId) => tx.missionUser.findUnique({ where: { userId }, select: { data: true } })));
  const fleets = rows.map((row) => ({ units: loadUnits(row?.data), warships: loadWarships(row?.data, now) })) as [Fleet, Fleet];
  const changes = applyShipFates(crews, fates, fleets, now);
  if (changes.length) await saveFleets(tx, missionKey, owners, by, rows, fleets, changes, now);
}

/**
 * 부대가 타지 않은 군선을 싸우지 않고 잡는다. 보병이 있으면 빼앗고, 없으면 가라앉힌다.
 * 두 사람의 부대 잠금과 두 배의 항구(castle) 잠금을 잡고 부른다. 배가 이미 사라졌으면 false.
 */
export async function seizeWarship(tx: Tx, missionKey: string, owners: [string, string], by: string, shipId: string, prizeHarbor: string | null, now: number): Promise<boolean> {
  const rows = await Promise.all(owners.map((userId) => tx.missionUser.findUnique({ where: { userId }, select: { data: true } })));
  const fleets = rows.map((row) => ({ units: loadUnits(row?.data), warships: loadWarships(row?.data, now) })) as [Fleet, Fleet];
  const ship = fleets[1].warships.find((s) => s.id === shipId);
  if (!ship?.ship) return false;
  fleets[1].warships = fleets[1].warships.filter((s) => s !== ship);
  const changes: FleetChange[] = [{ side: 1, harborKey: ship.ship, delta: -1, sunk: !prizeHarbor }];
  if (prizeHarbor) {
    const at = ship.moveTarget ? positionAtMoveTarget(ship.moveTarget, now) : ship;
    fleets[0].warships = [...fleets[0].warships, makeWarship(prizeHarbor, at, now)];
    changes.push({ side: 0, harborKey: prizeHarbor, delta: 1 });
  }
  await saveFleets(tx, missionKey, owners, by, rows, fleets, changes, now);
  return true;
}

async function saveFleets(tx: Tx, missionKey: string, owners: [string, string], by: string, rows: Array<{ data: unknown } | null>, fleets: [Fleet, Fleet], changes: readonly FleetChange[], now: number): Promise<void> {
  for (const side of [0, 1] as const) {
    if (!rows[side]) continue;
    const losses = side === 0 ? [] : changes.filter((c) => c.side === 1 && c.delta < 0).map(({ harborKey, sunk }) => ({
      at: now, message: `${by} 영주가 ${HARBOR_BY_KEY.get(harborKey)?.name ?? "내"} 군선을 ${sunk ? "가라앉혔습니다" : "빼앗아 갔습니다"}.`,
    }));
    const data = withShipLosses(withWarships(withUnits(rows[side].data, fleets[side].units), fleets[side].warships), losses);
    await tx.missionUser.update({ where: { userId: owners[side] }, data: { data }, select: { userId: true } });
  }
  for (const { side, harborKey, delta } of changes) {
    // 그사이 빼앗긴 항구의 군선 수는 새 주인 것이라 건드리지 않는다
    const harbor = await loadCastle(tx, harborKey, missionKey);
    if (harbor?.meta.owner !== owners[side]) continue;
    await tx.aRMissionEvent.updateMany({
      where: { EventKey: harborKey, ARMissionKey: missionKey },
      data: { string_param3: adjustHarborWarships(harbor.townCity, delta, now) },
    });
  }
}
