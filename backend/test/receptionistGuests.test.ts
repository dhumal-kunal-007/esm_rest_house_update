import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BOOKING_GUESTS, removeGuestAt, roomGuestCapacity } from "../../frontend/src/pages/receptionistGuests.js";

test("uses the smallest configured capacity and remaining dormitory beds", () => {
  const room = { total_beds: 12, room_capacity: 10, bed_capacity: 11, available_beds: 7 };
  assert.equal(roomGuestCapacity(room, false), 10);
  assert.equal(roomGuestCapacity(room, true), 7);
  assert.equal(roomGuestCapacity({ ...room, available_beds: 0 }, true), 0);
  assert.equal(roomGuestCapacity(null, false), 0);
  assert.equal(MAX_BOOKING_GUESTS, 30);
});

test("removing a middle guest retains each remaining guest and bed assignment", () => {
  const firstFile = { name: "first.pdf" }, thirdFile = { name: "third.pdf" };
  const guests = [{ name: "first", file: firstFile }, { name: "second" }, { name: "third", file: thirdFile }];
  const result = removeGuestAt(guests, { 0: "bed-a", 1: "bed-b", 2: "bed-c" }, 1);
  assert.deepEqual(result.guests.map((guest) => guest.name), ["first", "third"]);
  assert.strictEqual(result.guests[0].file, firstFile);
  assert.strictEqual(result.guests[1].file, thirdFile);
  assert.deepEqual(result.bedIds, { 0: "bed-a", 1: "bed-c" });
});
