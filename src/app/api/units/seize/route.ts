import { NextResponse } from "next/server";

import { isSameHousehold } from "@/lib/allegiance";
import { ATTACK_RANGE_M, ATTACK_RANGE_SLACK_M } from "@/lib/auto-battle";
import { BattleError, resolveCommander, toJsonObject } from "@/lib/battle-server";
import { troopTotal } from "@/lib/city";
import { CityError, readTroopBonuses } from "@/lib/city-server";
import { seizeWarship } from "@/lib/mass-battle/sea-settle";
import { SEA_FLEET_M } from "@/lib/mass-battle/ships";
import { approvedNation, canAttack, siegeFaction } from "@/lib/nations";
import { acquirePgLock } from "@/lib/pg-advisory-lock";
import { haversineM, requireSessionUserId, resolveTerritoryContext, territoryDisabledResponse, withNamedLock } from "@/lib/territory";
import { isDefeatReturning, isUnitInjured, loadUnits, loadWarships, positionAtMoveTarget, type Unit } from "@/lib/units";

/** 다른 영주의 빈 군선을 잡는다: 군선에 탄 내 부대가 다가가면 싸우지 않고 빼앗거나(보병) 가라앉힌다. */
export async function POST(request: Request) {
  const userId = await requireSessionUserId();
  if (!userId) return NextResponse.json({ ok: false, code: "login" }, { status: 401 });
  const ctx = await resolveTerritoryContext(userId);
  if (!ctx) return territoryDisabledResponse();
  let body: { unitId?: unknown; targetOwnerId?: unknown; targetId?: unknown };
  try {
    body = ((await request.json()) ?? {}) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const { unitId, targetOwnerId: ownerId, targetId } = body;
  if (typeof unitId !== "string" || typeof ownerId !== "string" || typeof targetId !== "string" || !ownerId || ownerId === userId) {
    return NextResponse.json({ ok: false, code: "invalid" }, { status: 400 });
  }
  try {
    const taken = await withNamedLock([`unit:${userId}`, `unit:${ownerId}`], async (tx) => {
      const now = Date.now();
      const read = (id: string) => tx.missionUser.findUnique({ where: { userId: id }, select: { data: true, nickname: true, ARMissionKey: true } });
      const [me, owner] = [await read(userId), await read(ownerId)];
      if (!me || !owner || (owner.ARMissionKey ?? "").trim() !== ctx.missionKey) throw new BattleError("not_found", 404, "상대를 찾을 수 없습니다.");
      const posOf = (unit: Unit): { lat: number; lon: number } => (unit.moveTarget ? positionAtMoveTarget(unit.moveTarget, now) : unit);

      const crew = loadUnits(me.data).find((unit) => unit.id === unitId);
      if (!crew?.ship) throw new BattleError("aboard_ship", 409, "바다 위의 군선은 군선에 탄 부대만 공격할 수 있습니다.");
      if (isDefeatReturning(me.data, unitId, now)) throw new BattleError("defeat_return", 409, "져서 귀환 중인 부대는 출전할 수 없습니다.");
      const at = resolveCommander(toJsonObject(me.data), unitId, { nickname: me.nickname, lat: null, lon: null, updatedAt: null }, now);

      const ship = loadWarships(owner.data, now).find((s) => s.id === targetId);
      if (!ship?.ship) throw new BattleError("target_unavailable", 409, "그 군선은 이미 떠났거나 부대가 탔습니다.");
      const spot = posOf(ship);
      const dist = haversineM(at.lat, at.lon, spot.lat, spot.lon);
      if (dist > ATTACK_RANGE_M + ATTACK_RANGE_SLACK_M) throw new BattleError("too_far", 400, `대상과 너무 멉니다 (${Math.round(dist)}m, 최대 ${ATTACK_RANGE_M}m).`);
      const guarded = loadUnits(owner.data).some((unit) => {
        if (!unit.ship || unit.state !== "field" || isUnitInjured(unit, now)) return false;
        const pos = posOf(unit);
        return haversineM(pos.lat, pos.lon, spot.lat, spot.lon) <= SEA_FLEET_M;
      });
      if (guarded) throw new BattleError("guarded", 409, "가까이에 부대가 탄 적 군선이 있습니다. 그 군선을 먼저 물리쳐야 합니다.");

      if (await isSameHousehold(tx, ctx.missionKey, userId, ownerId)) throw new BattleError("same_household", 409, "같은 주군 아래 있는 사람은 공격할 수 없습니다.");
      const nation = await tx.territoryNationMember.findFirst({ where: { userId: ownerId, nation: approvedNation(ctx.missionKey) }, select: { nationId: true } });
      if (nation && !(await canAttack(tx, ctx.missionKey, (await siegeFaction(tx, userId, ctx.missionKey)).id, nation.nationId)).ok) {
        throw new BattleError("blocked", 409, "외교 관계상 공격할 수 없습니다.");
      }
      for (const key of [...new Set([crew.ship, ship.ship])].sort()) await acquirePgLock(tx, `castle:${key}`);
      const troops = (await readTroopBonuses(tx, userId, ctx.missionKey)).troops[unitId];
      if (!troops || !troopTotal(troops)) throw new BattleError("no_troops", 409, "병사가 없는 부대는 군선을 잡을 수 없습니다.");
      const boarded = troops.infantry > 0;
      if (!(await seizeWarship(tx, ctx.missionKey, [userId, ownerId], me.nickname?.trim() || "다른", targetId, boarded ? crew.ship : null, now))) {
        throw new BattleError("target_unavailable", 409, "그 군선은 이미 떠났거나 부대가 탔습니다.");
      }
      return boarded;
    });
    return NextResponse.json({ ok: true, taken, message: taken ? "보병이 건너가 빈 군선을 빼앗았습니다." : "포를 쏘아 빈 군선을 가라앉혔습니다." });
  } catch (error) {
    if (error instanceof BattleError || error instanceof CityError) {
      return NextResponse.json({ ok: false, code: error.code, message: error.message }, { status: error.status });
    }
    console.error("[units/seize] failed", error);
    return NextResponse.json({ ok: false, code: "seize_failed" }, { status: 500 });
  }
}
