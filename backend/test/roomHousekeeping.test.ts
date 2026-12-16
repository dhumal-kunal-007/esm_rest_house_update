import assert from "node:assert/strict";
import test from "node:test";
import { isHousekeepingApplicableCategory } from "../src/services/roomHousekeeping.js";

test("room housekeeping excludes dormitory and hall accommodations", () => {
  for (const category of ["DM", "MALE_DM", "Female DM", "Dormitory", "Female Dormitory", "Hall"]) {
    assert.equal(isHousekeepingApplicableCategory(category), false, category);
  }
});

test("room housekeeping applies to room categories", () => {
  for (const category of ["AC", "NAC", "VIP", "VIP Room"]) {
    assert.equal(isHousekeepingApplicableCategory(category), true, category);
  }
});
