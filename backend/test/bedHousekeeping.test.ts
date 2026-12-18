import assert from "node:assert/strict";
import test from "node:test";
import { isBedAwaitingHousekeeping, isBedHousekeepingCategory } from "../src/services/bedHousekeeping.js";

test("bed-specific housekeeping is limited to DM, dormitory, and hall categories", () => {
  for (const category of ["DM", "MALE_DM", "Female DM", "Dormitory", "Female Dormitory", "Hall"]) {
    assert.equal(isBedHousekeepingCategory(category), true, category);
  }
  for (const category of ["AC", "NAC", "VIP", "VIP Room"]) {
    assert.equal(isBedHousekeepingCategory(category), false, category);
  }
});

test("only beds marked needs cleaning can be assigned to bed housekeeping", () => {
  assert.equal(isBedAwaitingHousekeeping("NEEDS_CLEANING"), true);
  assert.equal(isBedAwaitingHousekeeping("Needs Cleaning"), true);
  assert.equal(isBedAwaitingHousekeeping("AVAILABLE"), false);
  assert.equal(isBedAwaitingHousekeeping("CLEANING"), false);
});
