import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PoolClient } from "pg";
import { BedHoldConflict, syncBedHolds, validBedSelections } from "../src/services/dormitoryHolds.js";

const userId = randomUUID();
const holdId = randomUUID();
const dm = { bedId: randomUUID(), roomId: randomUUID() };
const hall = { bedId: randomUUID(), roomId: randomUUID() };
const stay = ["2030-04-11", "2030-04-13"] as const;

test("a draft may span dormitories but cannot reuse a bed or submit a malformed ID", () => {
  assert.ok(validBedSelections([dm, hall]));
  assert.ok(validBedSelections([]));
  assert.ok(!validBedSelections([dm, { ...hall, bedId: dm.bedId.toUpperCase() }]));
  assert.ok(!validBedSelections([{ ...dm, roomId: "" }]));
  assert.ok(!validBedSelections([null]));
});

function fixture(mine: boolean, dmState: Record<string, unknown> = {}) {
  const writes: unknown[][] = [];
  const client = {
    async query(sql: string, values: unknown[]) {
      if (sql.includes(" AS mine")) return { rows: [
        { id: dm.bedId, room_id: dm.roomId, gender_restriction: "FEMALE", category_name: "DORMITORY", bed_status: "AVAILABLE", mine: true, ...dmState },
        { id: hall.bedId, room_id: hall.roomId, gender_restriction: "ANY", category_name: "HALL", bed_status: "AVAILABLE", mine },
      ] };
      if (/DELETE FROM|INSERT INTO/.test(sql)) writes.push(values);
      return { rows: [] };
    },
  } as unknown as PoolClient;
  return { client, writes };
}

test("expired hold or incompatible Hall guest stops the entire handoff before any writes", async () => {
  for (const mine of [false, true]) {
    const { client, writes } = fixture(mine);
    await assert.rejects(syncBedHolds(client, userId, holdId, [dm, hall], ...stay, {
      bookingId: randomUUID(), requireHold: true, genders: ["FEMALE", mine ? "FEMALE" : "MALE"],
    }), (error: unknown) => error instanceof BedHoldConflict && error.bedIds[0] === hall.bedId);
    assert.equal(writes.length, 0);
  }
});

test("a successful handoff binds both selected beds to the committed booking", async () => {
  const { client, writes } = fixture(true);
  const bookingId = randomUUID();
  await syncBedHolds(client, userId, holdId, [dm, hall], ...stay, {
    bookingId, requireHold: true, genders: ["FEMALE", "MALE"],
  });
  assert.deepEqual(writes[1], [holdId, userId, ...stay, bookingId, [dm.bedId, hall.bedId]]);
});

test("a stale OCCUPIED status without an active check-in can be held for non-overlapping dates", async () => {
  const { client, writes } = fixture(true, { bed_status: "OCCUPIED" });
  await syncBedHolds(client, userId, holdId, [dm], ...stay);
  assert.deepEqual(writes[1], [holdId, userId, ...stay, null, [dm.bedId]]);
});

test("an active check-in blocks a bed hold even after its scheduled checkout date", async () => {
  const { client, writes } = fixture(true, {
    bed_status: "OCCUPIED",
    reserved: true,
  });
  await assert.rejects(
    syncBedHolds(client, userId, holdId, [dm], ...stay),
    /occupied or reserved/,
  );
  assert.equal(writes.length, 0);
});

test("an overlapping reservation or competing hold prevents changes to existing holds", async () => {
  for (const [state, message] of [
    [{ reserved: true }, /overlapping stay/],
    [{ held: true }, /holding the bed/],
  ] as const) {
    const { client, writes } = fixture(true, { bed_status: "OCCUPIED", has_occupying_stay: true, ...state });
    await assert.rejects(syncBedHolds(client, userId, holdId, [dm], ...stay), message);
    assert.equal(writes.length, 0);
  }
});
