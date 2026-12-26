import assert from "node:assert/strict";
import test from "node:test";
import { isLateCheckoutChargeable } from "../src/services/lateCheckoutPolicy.js";

test("late checkout charges apply to whole-room categories but never DM or Hall beds", () => {
  for (const category of ["AC", "NAC", "NON_AC", "VIP"]) {
    assert.equal(isLateCheckoutChargeable(category), true);
  }
  for (const category of ["DM", "DORMITORY", "HALL"]) {
    assert.equal(isLateCheckoutChargeable(category), false);
  }
});
