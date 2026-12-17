import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateCancellationCharge,
  cancellationRefundAmount,
  disciplinaryCancellationReason,
} from "../src/services/bookingCancellation.js";

const scheduledCheckInAt = new Date("2026-12-15T13:00:00+05:30");
const quote = (hours: number, overrides = {}) =>
  calculateCancellationCharge({
    scheduledCheckInAt,
    cancelledAt: new Date(scheduledCheckInAt.getTime() - hours * 3_600_000),
    accommodationAmount: 900,
    accommodationDays: 3,
    totalAmount: 1000, // Includes 100 in additional member fees.
    amountPaid: 600,
    ...overrides,
  });

for (const hours of [48, 25, 24, 12, 1]) {
  test(`partial payment, three days, ${hours} hours before check-in`, () => {
    const result = quote(hours);
    assert.equal(result.ruleCode, hours > 24 ? "PERCENT_25" : "ONE_DAY");
    assert.equal(result.cancellationCharge, hours > 24 ? 250 : 300);
    assert.equal(result.refundAmount, hours > 24 ? 350 : 300);
    assert.equal(result.oneDayCharge, 300);
  });
}

test("one millisecond either side of exactly 24 hours", () => {
  const before = new Date("2026-12-14T07:29:59.999Z");
  const after = new Date("2026-12-14T07:30:00.001Z");
  assert.equal(quote(24, { cancelledAt: before }).ruleCode, "PERCENT_25");
  assert.equal(quote(24, { cancelledAt: after }).ruleCode, "ONE_DAY");
});

test("one day booking, full payment, and fees larger than partial receipts", () => {
  const single = { totalAmount: 450, accommodationAmount: 450, accommodationDays: 1, amountPaid: 450 };
  assert.equal(quote(48, single).refundAmount, 337.5);
  assert.equal(quote(24, single).refundAmount, 0);
  for (const hours of [25, 24, 1]) {
    for (const amountPaid of [0, 20, 111.99, 450]) {
      const result = quote(hours, { ...single, amountPaid });
      assert.ok(result.refundAmount >= 0 && result.refundAmount <= amountPaid);
      if (amountPaid < 112) assert.equal(result.refundAmount, 0);
      assert.equal(result.cancellationCharge, hours > 24 ? 112.5 : 450);
    }
  }
});

test("round once to paise before subtracting from actual receipts", () => {
  const result = quote(25, { totalAmount: 1000.02, amountPaid: 270.01 });
  assert.equal(result.cancellationCharge, 250.01);
  assert.equal(result.refundAmount, 20);
});

test("invalid pricing and timestamps cannot silently select a fee", () => {
  for (const bad of [{ amountPaid: -1 }, { totalAmount: NaN }, { accommodationDays: 0 },
    { scheduledCheckInAt: new Date(NaN) }]) {
    assert.throws(() => quote(24, bad));
  }
});

test("disciplinary cancellation has no refund and no memo requirement", () => {
  assert.equal(
    cancellationRefundAmount(disciplinaryCancellationReason, 350),
    0,
  );
  assert.equal(cancellationRefundAmount("Administrative Reason", 350), 350);
});
