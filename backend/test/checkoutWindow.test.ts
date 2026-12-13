import assert from "node:assert/strict";
import { test } from "node:test";
import { getCheckoutWindow } from "../src/services/checkoutWindow.js";
import { calculateDelayedCheckoutFine } from "../src/services/delayedCheckoutFine.js";

test("checkout changes from pre checkout to scheduled at midnight in India", () => {
  const beforeMidnight = getCheckoutWindow("2026-12-13", new Date("2026-12-12T18:29:59.999Z"));
  const atMidnight = getCheckoutWindow("2026-12-13", new Date("2026-12-12T18:30:00.000Z"));

  assert.equal(beforeMidnight.type, "PRE_CHECKOUT");
  assert.equal(atMidnight.type, "SCHEDULED");
});

test("checkout observes a 1 PM IST deadline followed by the existing 20-minute grace period", () => {
  const atDeadline = new Date("2026-12-13T13:00:00+05:30");
  const inGrace = new Date("2026-12-13T13:20:00+05:30");
  const afterGrace = new Date("2026-12-13T13:20:00.001+05:30");
  const scheduled = getCheckoutWindow("2026-12-13", atDeadline);
  const grace = getCheckoutWindow("2026-12-13", inGrace);
  const delayed = getCheckoutWindow("2026-12-13", afterGrace);

  assert.equal(scheduled.type, "SCHEDULED");
  assert.equal(scheduled.inGracePeriod, false);
  assert.equal(grace.inGracePeriod, true);
  assert.equal(calculateDelayedCheckoutFine(grace.dueAt, inGrace, 100).amount, 0);
  assert.equal(delayed.type, "DELAYED_CHECKOUT");
  assert.equal(calculateDelayedCheckoutFine(delayed.dueAt, afterGrace, 100).amount, 100);
});
