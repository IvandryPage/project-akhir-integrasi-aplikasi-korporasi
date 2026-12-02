import assert from "node:assert/strict";
import test from "node:test";
import { canTransition, transition } from "../../src/modules/orders/state-machine.js";
import { calculateRewards } from "../../src/modules/loyalty/rewards.js";
import { retryDelayMs } from "../../src/messaging/retry.js";

test("order state machine accepts the pickup flow and rejects illegal transitions", () => {
  assert.equal(canTransition("READY", "POSTED_TO_POS"), true);
  assert.equal(transition("POSTED_TO_POS", "COMPLETED"), "COMPLETED");
  assert.equal(canTransition("PENDING_STOCK", "READY"), false);
  assert.throws(() => transition("PENDING_STOCK", "READY"), /Illegal order status transition/);
});

test("loyalty awards exactly two coupons and eight points at Rp88.626", () => {
  assert.deepEqual(calculateRewards(88_626), { pointsEarned: 8, couponsEarned: 2 });
  assert.throws(() => calculateRewards(-1), RangeError);
});

test("retry backoff grows exponentially and applies inclusive 30 percent jitter", () => {
  assert.equal(retryDelayMs(1, () => 0), 700);
  assert.equal(retryDelayMs(1, () => 1), 1300);
  assert.equal(retryDelayMs(2, () => 0.5), 2000);
  assert.equal(retryDelayMs(7, () => 0.5), 32_000);
  assert.equal(retryDelayMs(1, () => 0.5, 0.1), 100);
});
