import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bookingBedStatus,
  bookingRoomStatus,
  isCheckoutOverdue,
  isRoomCheckoutOverdue,
} from "../src/checkoutOverdue.ts";

const assignment = {
  actual_check_in_at: "2026-12-17T10:00:00",
  expected_check_out_date: "2026-12-18",
  expected_check_out_time: "13:00",
  check_in_status: "CHECKED_IN",
  booking_status: "CHECKED_IN",
  allotment_status: "ALLOTTED",
};

test("does not mark a checked-in booking overdue before its scheduled IST checkout time", () => {
  assert.equal(isCheckoutOverdue(assignment, new Date("2026-12-18T07:29:59.999Z")), false);
});

test("marks a checked-in booking overdue after its scheduled IST checkout time", () => {
  assert.equal(isCheckoutOverdue(assignment, new Date("2026-12-18T07:30:00.001Z")), true);
});

test("marks a booking overdue after a past checkout date using the default time when absent", () => {
  assert.equal(isCheckoutOverdue({
    ...assignment,
    expected_check_out_date: "2026-12-17",
    expected_check_out_time: undefined,
  }, new Date("2026-12-18T07:30:00.001Z")), true);
});

test("does not mark completed, cancelled, or rejected bookings overdue", () => {
  const now = new Date("2026-12-18T08:00:00Z");
  assert.equal(isCheckoutOverdue({ ...assignment, booking_status: "CHECKED_OUT" }, now), false);
  assert.equal(isCheckoutOverdue({ ...assignment, booking_status: "CANCELLED" }, now), false);
  assert.equal(isCheckoutOverdue({ ...assignment, approval_status: "REJECTED" }, now), false);
  assert.equal(isCheckoutOverdue({ ...assignment, acceptance_status: "REJECTED" }, now), false);
});

test("marks only the occupied room with an overdue active assignment", () => {
  const now = new Date("2026-12-18T08:00:00Z");
  const rooms = [
    { id: "overdue", room_status: "OCCUPIED", assignments: [assignment] },
    { id: "departing-overdue", room_status: "OCCUPIED", assignments: [], departing_assignments: [assignment] },
    { id: "not-due", room_status: "OCCUPIED", assignments: [{ ...assignment, expected_check_out_time: "14:00" }] },
    { id: "available", room_status: "AVAILABLE", assignments: [assignment] },
  ];

  assert.deepEqual(
    rooms.filter((room) => isRoomCheckoutOverdue(room, now)).map((room) => room.id),
    ["overdue", "departing-overdue"]
  );
});

test("keeps a checked-in room occupied on its scheduled checkout date until checkout is recorded", () => {
  const room = {
    room_status: "OCCUPIED",
    departing_assignments: [{
      ...assignment,
      expected_check_out_date: "2026-12-25",
      expected_check_out_time: "13:00",
    }],
  };

  assert.equal(bookingRoomStatus(room, true), "OCCUPIED");
  assert.equal(bookingRoomStatus({ ...room, room_status: "AVAILABLE" }, true), "OCCUPIED");
});

test("keeps a checked-in bed occupied on its scheduled checkout date until checkout is recorded", () => {
  assert.equal(bookingBedStatus({
    bed_status: "OCCUPIED",
    actual_check_in_at: assignment.actual_check_in_at,
  }, true), "OCCUPIED");
  assert.equal(bookingBedStatus({
    bed_status: "AVAILABLE",
    actual_check_in_at: assignment.actual_check_in_at,
  }, true), "OCCUPIED");
  assert.equal(bookingBedStatus({ bed_status: "CLEANING" }, true), "CLEANING");
});
