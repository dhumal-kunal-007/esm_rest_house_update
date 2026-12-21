import assert from "node:assert/strict";
import test from "node:test";
import { checkBedDateConflict } from "../src/services/bedDateConflict.js";

type AllotmentFixture = {
  room_id: string;
  bed_id: string | null;
  booking_id: string;
  allotment_status: string;
  booking_status: string;
  booking_reference: string;
  check_in_date: string;
  expected_check_out_date: string;
  has_active_check_in?: boolean;
};

function createClient(
  roomId: string,
  allotments: AllotmentFixture[]
) {
  return {
    async query(sql: string, values?: any[]) {
      if (sql.includes("FOR UPDATE OF r")) {
        return { rows: [{ room_id: roomId }] };
      }

      assert.match(sql, /a\.room_id\s*=\s*\$3/);
      const [bedId, bookingId, requestedRoomId] = values ?? [];

      return {
        rows: allotments
          .filter(
            (allotment) =>
              allotment.room_id === requestedRoomId &&
              (allotment.bed_id === bedId ||
                allotment.bed_id === null) &&
              allotment.booking_id !== bookingId &&
              allotment.allotment_status === "ALLOTTED" &&
              !["CANCELLED", "REJECTED"].includes(
                allotment.booking_status
              )
          )
          .map(
            ({
              booking_reference,
              check_in_date,
              expected_check_out_date,
              has_active_check_in,
            }) => ({
              booking_reference,
              check_in_date,
              expected_check_out_date,
              has_active_check_in: has_active_check_in ?? false,
            })
          ),
      };
    },
  };
}

const stay = {
  check_in_date: "2026-10-15",
  expected_check_out_date: "2026-10-16",
};

test("a whole-room allotment in another room does not block a DM bed", async () => {
  const conflict = await checkBedDateConflict(
    createClient("dm-room", [
      {
        room_id: "nac-room",
        bed_id: null,
        booking_id: "existing-booking",
        allotment_status: "ALLOTTED",
        booking_status: "CONFIRMED",
        booking_reference: "ESM-2026-00004",
        ...stay,
      },
    ]),
    "dm-bed",
    "new-booking",
    "2026-10-15",
    "2026-10-16"
  );

  assert.deepEqual(conflict, { conflict: false });
});

test("a whole-room allotment in the same room blocks a DM bed", async () => {
  const conflict = await checkBedDateConflict(
    createClient("dm-room", [
      {
        room_id: "dm-room",
        bed_id: null,
        booking_id: "existing-booking",
        allotment_status: "ALLOTTED",
        booking_status: "CONFIRMED",
        booking_reference: "ESM-2026-00004",
        ...stay,
      },
    ]),
    "dm-bed",
    "new-booking",
    "2026-10-15",
    "2026-10-16"
  );

  assert.equal(conflict.conflict, true);
  assert.equal(conflict.bookingReference, "ESM-2026-00004");
});

test("an overlapping allotment of the same bed still blocks the bed", async () => {
  const conflict = await checkBedDateConflict(
    createClient("dm-room", [
      {
        room_id: "dm-room",
        bed_id: "dm-bed",
        booking_id: "existing-booking",
        allotment_status: "ALLOTTED",
        booking_status: "CONFIRMED",
        booking_reference: "ESM-2026-00004",
        ...stay,
      },
    ]),
    "dm-bed",
    "new-booking",
    "2026-10-15",
    "2026-10-16"
  );

  assert.equal(conflict.conflict, true);
  assert.equal(conflict.bookingReference, "ESM-2026-00004");
});

test("a same-day allotment blocks another same-day reservation", async () => {
  const conflict = await checkBedDateConflict(
    createClient("dm-room", [
      {
        room_id: "dm-room",
        bed_id: "dm-bed",
        booking_id: "existing-booking",
        allotment_status: "ALLOTTED",
        booking_status: "CONFIRMED",
        booking_reference: "ESM-2026-00005",
        check_in_date: "2026-10-15",
        expected_check_out_date: "2026-10-15",
      },
    ]),
    "dm-bed",
    "new-booking",
    "2026-10-15",
    "2026-10-15"
  );

  assert.equal(conflict.conflict, true);
  assert.equal(conflict.bookingReference, "ESM-2026-00005");
});

test("another bed's overlapping allotment does not block the selected bed", async () => {
  const conflict = await checkBedDateConflict(
    createClient("dm-room", [
      {
        room_id: "dm-room",
        bed_id: "another-bed",
        booking_id: "existing-booking",
        allotment_status: "ALLOTTED",
        booking_status: "CONFIRMED",
        booking_reference: "ESM-2026-00004",
        ...stay,
      },
    ]),
    "dm-bed",
    "new-booking",
    "2026-10-15",
    "2026-10-16"
  );

  assert.deepEqual(conflict, { conflict: false });
});

test("a released bed allotment no longer blocks a future booking", async () => {
  const conflict = await checkBedDateConflict(
    createClient("dm-room", [
      {
        room_id: "dm-room",
        bed_id: "dm-bed",
        booking_id: "existing-booking",
        allotment_status: "RELEASED",
        booking_status: "CHECKED_OUT",
        booking_reference: "ESM-2026-00004",
        ...stay,
      },
    ]),
    "dm-bed",
    "new-booking",
    "2026-10-15",
    "2026-10-16"
  );

  assert.deepEqual(conflict, { conflict: false });
});

test("a checked-in bed remains occupied after its expected checkout until actually checked out", async () => {
  const conflict = await checkBedDateConflict(
    createClient("dm-room", [
      {
        room_id: "dm-room",
        bed_id: "dm-bed",
        booking_id: "existing-booking",
        allotment_status: "ALLOTTED",
        booking_status: "CHECKED_IN",
        booking_reference: "ESM-2026-00006",
        check_in_date: "2026-12-15",
        expected_check_out_date: "2026-12-16",
        has_active_check_in: true,
      },
    ]),
    "dm-bed",
    "new-booking",
    "2026-12-19",
    "2026-12-20"
  );

  assert.equal(conflict.conflict, true);
  assert.equal(conflict.bookingReference, "ESM-2026-00006");
});
