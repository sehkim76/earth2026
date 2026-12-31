import { changeCastleGarrison, GarrisonError } from "@/lib/castle-garrison";
import { loadCastle, type Tx } from "@/lib/territory";
import type { Unit } from "@/lib/units";

interface FinishContext {
  userId: string;
  missionKey: string;
  lordCastle: string | null;
}

/**
 * 육성이 끝난 부하를 육성한 성에 바로 주둔시키고, 바뀐 부대 명단을 돌려준다.
 * 성을 잃었거나 주둔 정원이 찼으면 육성을 시작할 때 정한 성 앞 길 위에 배치한다.
 * 호출자는 영주의 부대 잠금을 잡고 있어야 하며, 돌려받은 명단을 같은 트랜잭션에서 저장한다.
 */
export async function finishUnitTraining(tx: Tx, units: Unit[], unitId: string, ctx: FinishContext): Promise<Unit[]> {
  const unit = units.find((item) => item.id === unitId);
  if (!unit) return units;
  const replace = (next: Unit) => units.map((item) => (item.id === unitId ? next : item));
  const trained: Unit = { ...unit, state: "field", castleKey: null, trainingCompleteAt: null };
  if (!unit.castleKey) return replace(trained);

  const castle = await loadCastle(tx, unit.castleKey, ctx.missionKey);
  if (!castle) return replace(trained);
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
    return replace(trained);
  }
}
