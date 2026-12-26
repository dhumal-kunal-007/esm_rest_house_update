import assert from "node:assert/strict";
import test from "node:test";
import { canReassignPaidBed, type PaidBedReassignment } from "../src/services/paidBedReassignment.js";

const valid: PaidBedReassignment = {
  previousRoomId: "dm-2",
  previousBedId: "bed-3",
  roomId: "dm-2",
  bedId: "bed-10",
  previousGuestType: "ESM",
  guestType: "ESM",
  approvalStatus: "APPROVED",
  category: "DORMITORY",
  acceptedGuestCount: 2,
  requiredGuestCount: 2,
  totalPaid: 160,
};

test("a paid booking may change only to another bed in the same approved dormitory room", () => {
  assert.equal(canReassignPaidBed(valid), true);
  assert.equal(canReassignPaidBed({ ...valid, roomId: "dm-13" }), false);
  assert.equal(canReassignPaidBed({ ...valid, guestType: "CIVILIAN" }), false);
  assert.equal(canReassignPaidBed({ ...valid, category: "AC" }), false);
  assert.equal(canReassignPaidBed({ ...valid, acceptedGuestCount: 1 }), false);
  assert.equal(canReassignPaidBed({ ...valid, totalPaid: 0 }), false);
});
