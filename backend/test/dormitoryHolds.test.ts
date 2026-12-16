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

function fixture(mine: boolean) {
  const writes: unknown[][] = [];
  const client = {
    async query(sql: string, values: unknown[]) {
      if (sql.includes(" AS mine")) return { rows: [
        { id: dm.bedId, room_id: dm.roomId, gender_restriction: "FEMALE", category_name: "DORMITORY", mine: true },
        { id: hall.bedId, room_id: hall.roomId, gender_restriction: "ANY", category_name: "HALL", mine },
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
