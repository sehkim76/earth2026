// 월드 지도에서 게임 개체가 이동하는 시간에만 적용한다.
export const MAP_MOVEMENT_SPEED_MULTIPLIER = 2;

export const UNIT_SPEED_MPS = (10 / 3.6) * MAP_MOVEMENT_SPEED_MULTIPLIER;
export const NEUTRAL_UNIT_SPEED_MPS = (4 / 3.6) * MAP_MOVEMENT_SPEED_MULTIPLIER;
export const WORKER_BASE_SPEED_MPS = 4 * MAP_MOVEMENT_SPEED_MULTIPLIER;

export function unitTravelMs(distanceM: number): number {
  return Math.max(1000 / MAP_MOVEMENT_SPEED_MULTIPLIER, distanceM / UNIT_SPEED_MPS * 1000);
}

export function neutralTravelMs(distanceM: number): number {
  return Math.max(10_000 / MAP_MOVEMENT_SPEED_MULTIPLIER, distanceM / NEUTRAL_UNIT_SPEED_MPS * 1000);
}

export function reinforcementTravelMs(distanceM: number): number {
  return Math.min(8500, 3400 + distanceM * 8) / MAP_MOVEMENT_SPEED_MULTIPLIER;
}
