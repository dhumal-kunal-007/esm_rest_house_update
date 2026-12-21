import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { checkRoomDateConflict } from "../src/services/roomDateConflict.js";

type ConflictRow = {
  booking_reference: string;
  check_in_date: string;
  expected_check_out_date: string;
};

function clientWith(rows: ConflictRow[]) {
  const queries: string[] = [];
  const client = {
    async query(sql: string) {
      queries.push(sql);
      if (sql.includes("receptionist_bed_holds")) return { rows: [] };
      if (sql.includes("FROM allotments a")) return { rows };
      return { rows: [{ id: "room-id" }] };
    },
  } as unknown as PoolClient;
  return { client, queries };
}

test("room conflict validation locks the room before reading reservations", async () => {
  const { client, queries } = clientWith([]);
  await checkRoomDateConflict(client, "room-id", "booking-id", "2030-04-11", "2030-04-13");

  assert.match(queries[0], /FOR UPDATE/);
  assert.match(queries[2], /FROM booking_acceptances/);
});

test("overlapping accepted room reservations block whole-room allotment", async () => {
  const { client } = clientWith([{
    booking_reference: "ESM-2030-00001",
    check_in_date: "2030-04-11",
    expected_check_out_date: "2030-04-13",
  }]);

  const result = await checkRoomDateConflict(
    client,
    "room-id",
    "new-booking",
    "2030-04-12",
    "2030-04-14",
  );

  assert.equal(result.conflict, true);
  assert.equal(result.bookingReference, "ESM-2030-00001");
});

test("released room allotments do not block a new stay after checkout", async () => {
  const { client } = clientWith([]);
  const result = await checkRoomDateConflict(
    client,
    "room-id",
    "new-booking",
    "2030-04-13",
    "2030-04-15",
  );

  assert.deepEqual(result, { conflict: false });
});
