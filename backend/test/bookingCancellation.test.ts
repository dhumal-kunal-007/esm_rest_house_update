import assert from "node:assert/strict";
import test from "node:test";
import { calculateCancellationCharge } from "../src/services/bookingCancellation.js";

test("charges 25 percent when cancellation is at least 24 hours before check-in", () => {
  assert.deepEqual(
    calculateCancellationCharge({
      amountPaid: 100,
      totalAmount: 400,
      stayDays: 4,
      hoursUntilCheckIn: 24,
    }),
    {
      cancellationCharge: 25,
      refundAmount: 75,
    }
  );
});

test("charges one day when cancellation is less than 24 hours before check-in", () => {
  assert.deepEqual(
    calculateCancellationCharge({
      amountPaid: 100,
      totalAmount: 400,
      stayDays: 4,
      hoursUntilCheckIn: 23.99,
    }),
    {
      cancellationCharge: 100,
      refundAmount: 0,
    }
  );
});

test("never returns a negative refund or exceeds the amount paid", () => {
  assert.deepEqual(
    calculateCancellationCharge({
      amountPaid: 50,
      totalAmount: 500,
      stayDays: 2,
      hoursUntilCheckIn: 1,
    }),
    {
      cancellationCharge: 50,
      refundAmount: 0,
    }
  );
});
