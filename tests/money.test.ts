// 금이 틀어지면 이용자가 손해를 본 뒤에야 알게 되는 계산만 지킨다. 실행: npm test
import assert from "node:assert/strict";
import { test } from "node:test";

import { newCityState, productionPerHour, settleCity, storageCap } from "@/lib/city";
import { totalFare, unusedFare } from "@/lib/units";

const HOUR = 3600_000;

test("나눠서 정산해도 한 번에 정산한 것과 금이 같다", () => {
  const state = newCityState(0);
  state.buildings.mint = 3;
  const rate = productionPerHour(state).gold;
  assert.ok(rate > 0);
  const once = settleCity(state, 7 * HOUR).goldGain;
  let split = 0;
  let step = state;
  for (let i = 1; i <= 70; i += 1) {
    const result = settleCity(step, (i * HOUR) / 10);
    split += result.goldGain;
    step = result.state;
  }
  assert.ok(Math.abs(split - once) <= 1);
  assert.equal(once, Math.floor(rate * 7));
});

test("시계가 뒤로 가거나 같은 때 다시 정산하면 아무것도 늘지 않는다", () => {
  const { state } = settleCity(newCityState(0), HOUR);
  for (const now of [HOUR, 0]) {
    const again = settleCity(state, now);
    assert.equal(again.goldGain, 0);
    assert.deepEqual(again.state.res, state.res);
  }
});

test("창고 한도까지만 쌓이고, 한도를 넘게 받은 자원은 깎이지 않는다", () => {
  const state = newCityState(0);
  const cap = storageCap(state.buildings.storehouse);
  state.res.stone = cap + 100;
  const { res } = settleCity(state, 10_000 * HOUR).state;
  assert.equal(res.wood, cap);
  assert.equal(res.stone, cap + 100);
});

test("아직 타지 않은 편의 운임만 돌려준다", () => {
  const rides = [{ fare: 5, departAt: 100 }, { fare: 7, departAt: 200 }, { departAt: 300 }];
  assert.equal(totalFare(rides), 12);
  assert.equal(unusedFare(rides, 0), 12);
  assert.equal(unusedFare(rides, 100), 7);
  assert.equal(unusedFare(rides, 200), 0);
  assert.equal(unusedFare(undefined, 0), 0);
});
