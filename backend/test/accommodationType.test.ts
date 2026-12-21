import assert from "node:assert/strict";
import test from "node:test";
import {
  accommodationConflictPredicate,
  accommodationUnit,
  isBedwiseAccommodation,
  isReservableBedStatus,
  validateAccommodationSelection,
} from "../src/services/accommodationType.js";

const bedId = "deadbeef-0000-4000-8000-000000000001";

test("AC, NAC and VIP are room units; DM, dormitory and HALL are bed units", () => {
  for (const category of ["AC", "NAC", "NON-AC", "VIP"]) {
    assert.equal(accommodationUnit(category), "ROOM");
  }
  for (const category of ["DM", "DORMITORY", "HALL", "Male DM", "Dormitory Room"]) {
    assert.equal(accommodationUnit(category), "BED");
    assert.equal(isBedwiseAccommodation(category), true);
  }
});

test("whole-room booking does not require or validate individual bed state", () => {
  assert.equal(validateAccommodationSelection("AC", null), null);
  assert.equal(validateAccommodationSelection("NAC", null), null);
  assert.equal(validateAccommodationSelection("VIP", null), null);
  assert.match(validateAccommodationSelection("AC", bedId) ?? "", /whole/);
});

test("DM and HALL require one valid selected bed", () => {
  for (const category of ["DM", "DORMITORY", "HALL"]) {
    assert.match(validateAccommodationSelection(category, null) ?? "", /Select a bed/);
    assert.match(validateAccommodationSelection(category, "not-a-uuid") ?? "", /invalid/);
    assert.equal(validateAccommodationSelection(category, bedId), null);
  }
});

test("only explicit availability states may be reserved; restriction states remain blocked", () => {
  for (const status of ["AVAILABLE", "BOOKED", "RESERVED", "OCCUPIED"]) {
    assert.equal(isReservableBedStatus(status), true);
  }
  for (const status of ["CLEANING", "NEEDS_CLEANING", "OUT_OF_SERVICE", "MAINTENANCE", "BLOCKED"]) {
    assert.equal(isReservableBedStatus(status), false);
  }
});

test("room-level and bed-level conflict predicates use one unit rule", () => {
  assert.equal(
    accommodationConflictPredicate("a.bed_id", "$1::uuid"),
    "($1::uuid IS NULL OR a.bed_id IS NULL OR a.bed_id = $1::uuid)",
  );
  assert.equal(
    accommodationConflictPredicate("a.bed_id", "b.id"),
    "(b.id IS NULL OR a.bed_id IS NULL OR a.bed_id = b.id)",
  );
});
