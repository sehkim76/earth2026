import { changeCastleGarrison, GarrisonError } from "@/lib/castle-garrison";
import { setRasterBaseUrl, snapToWalkableServer } from "@/lib/server-walkable";
import { loadCastle, type Tx } from "@/lib/territory";
import type { Unit } from "@/lib/units";

interface FinishContext {
  userId: string;
  missionKey: string;
  origin: string;
  lordCastle: string | null;
}

/**
 * 육성이 끝난 부하를 육성한 성에 바로 주둔시키고, 바뀐 부대 명단을 돌려준다.
 * 성을 잃었거나 주둔 정원이 찼으면 예전처럼 성 앞 야전에 배치한다.
 * 호출자는 영주의 부대 잠금을 잡고 있어야 하며, 돌려받은 명단을 같은 트랜잭션에서 저장한다.
 */
export async function finishUnitTraining(tx: Tx, units: Unit[], unitId: string, ctx: FinishContext): Promise<Unit[]> {
  const unit = units.find((item) => item.id === unitId);
  if (!unit) return units;
  const replace = (next: Unit) => units.map((item) => (item.id === unitId ? next : item));
  const trained: Unit = { ...unit, state: "field", castleKey: null, trainingCompleteAt: null };
  if (!unit.castleKey) return replace(trained);

  let { lat, lon, hq } = unit;
  try {
    const castle = await loadCastle(tx, unit.castleKey, ctx.missionKey);
    if (castle) {
      try {
        // 입성 거리 검사를 통과하도록 성 좌표에 세운 뒤 주둔시킨다.
        const atCastle = { ...trained, lat: castle.lat, lon: castle.lon, hq: { lat: castle.lat, lon: castle.lon } };
        const change = await changeCastleGarrison(tx, {
          userId: ctx.userId, missionKey: ctx.missionKey, castleKey: unit.castleKey, unitId, mode: "in",
          units: replace(atCastle), warships: [], lordCastle: ctx.lordCastle,
        });
        return change.units;
      } catch (error) {
        if (!(error instanceof GarrisonError)) throw error;
      }
      setRasterBaseUrl(ctx.origin);
      const snapped = await snapToWalkableServer(castle.meta.dong, castle.lat, castle.lon, 500);
      if (snapped) {
        lat = snapped.lat;
        lon = snapped.lon;
        hq = { lat, lon };
      }
    }
  } catch { /* 성이나 길 데이터를 읽지 못하면 육성 시작 시 정한 위치에 배치한다. */ }
  return replace({ ...trained, lat, lon, hq });
}
