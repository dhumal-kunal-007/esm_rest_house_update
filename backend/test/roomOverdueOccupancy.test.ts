import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import test from "node:test";

import { pool } from "../src/config/db.js";
import roomRoutes from "../src/routes/roomRoutes.js";

const roomId = "11111111-1111-4111-8111-111111111111";

test("overdue checked-in rooms stay occupied until a checkout record exists", async () => {
  let hasCheckoutRecord = false;
  const requestedCheckInDate = "2026-12-20";
  const expectedCheckOutDate = "2026-12-19";
  const fakeQuery = async (sql: string, values?: readonly unknown[]) => {
    if (sql.includes("UPDATE room_housekeeping_cycles")) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT pg_get_constraintdef")) {
      return { rows: [{ definition: "CHECK (payment_status IN ('SUCCESS', 'FAILED'))" }], rowCount: 1 };
    }
    if (sql.includes("FROM rooms r") && sql.includes("INNER JOIN room_categories rc")) {
      return {
        rows: [{
          id: roomId,
          room_number: "AC 3",
          total_beds: 1,
          room_status: "AVAILABLE",
          current_status: "AVAILABLE",
          is_under_maintenance: false,
          is_active: true,
          is_bookable: true,
          category_name: "AC",
          can_book: true,
        }],
        rowCount: 1,
      };
    }
    if (sql.includes("COUNT(*) FILTER (WHERE pending_authority)")) {
      return { rows: [{ count: 0, pending_count: 0 }], rowCount: 1 };
    }
    if (sql.includes("a.room_id = ANY($1::uuid[])") && sql.includes("UNION ALL")) {
      return {
        rows: hasCheckoutRecord ? [] : [{
          room_id: roomId,
          bed_id: null,
          allotment_id: "22222222-2222-4222-8222-222222222222",
          allotment_status: "ALLOTTED",
          booking_reference: "ESM-202612180005",
          booking_id: "33333333-3333-4333-8333-333333333333",
          guest_id: "44444444-4444-4444-8444-444444444444",
          guest_name: "SS",
          check_in_date: "2026-12-18",
          expected_check_out_date: expectedCheckOutDate,
          expected_check_out_time: "20:00",
          actual_check_in_at: "2026-12-18T19:51:16",
          check_in_status: "CHECKED_IN",
          booking_status: "APPROVED",
        }],
        rowCount: hasCheckoutRecord ? 0 : 1,
      };
    }
    if (sql.includes("FROM room_housekeeping_cycles cycle")) return { rows: [], rowCount: 0 };
    if (sql.includes("COUNT(*)::INTEGER AS count") && sql.includes("FROM check_ins ci")) {
      assert.doesNotMatch(sql, /GREATEST\(b\.expected_check_out_date/);
      assert.deepEqual(values, [roomId]);
      return {
        rows: [{ count: hasCheckoutRecord ? 0 : 1 }],
        rowCount: 1,
      };
    }
    if (sql.includes("COUNT(*)::INTEGER AS count") && sql.includes("FROM allotments a")) {
      return { rows: [{ count: 0, pending_count: 0 }], rowCount: 1 };
    }
    if (sql.includes("FROM beds b") && !sql.includes("LEFT JOIN LATERAL")) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM beds b")) {
      assert.match(sql, /FROM check_ins active_ci/);
      return {
        rows: hasCheckoutRecord ? [] : [{
          id: "66666666-6666-4666-8666-666666666666",
          bed_number: 3,
          bed_status: "OCCUPIED",
          booking_reference: "ESM-202612180005",
          guest_name: "SS",
        }],
        rowCount: hasCheckoutRecord ? 0 : 1,
      };
    }
    return { rows: [], rowCount: 0 };
  };
  const hadOwnQuery = Object.prototype.hasOwnProperty.call(pool, "query");
  const originalQuery = pool.query;
  Object.defineProperty(pool, "query", { configurable: true, value: fakeQuery });

  const app = express();
  app.use((req, _res, next) => {
    req.authUser = { id: "55555555-5555-4555-8555-555555555555", role: "RECEPTIONIST" };
    next();
  });
  app.use("/api/rooms", roomRoutes);
  const server = createServer(app);

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/rooms?check_in_date=${requestedCheckInDate}&expected_check_out_date=2026-12-21`;

    const overdueResponse = await fetch(url);
    const overdueData = await overdueResponse.json() as { rooms: Array<{ room_number: string; room_status: string; checked_in_count: number }> };
    assert.equal(overdueData.rooms[0].room_number, "AC 3");
    assert.equal(overdueData.rooms[0].room_status, "OCCUPIED");
    assert.equal(overdueData.rooms[0].checked_in_count, 1);

    const bedsResponse = await fetch(
      `http://127.0.0.1:${address.port}/api/rooms/${roomId}/beds?check_in_date=${requestedCheckInDate}&expected_check_out_date=2026-12-21`
    );
    const bedsData = await bedsResponse.json() as {
      beds: Array<{ bed_status: string; booking_reference: string; guest_name: string }>;
    };
    assert.equal(bedsData.beds[0].bed_status, "OCCUPIED");
    assert.equal(bedsData.beds[0].booking_reference, "ESM-202612180005");
    assert.equal(bedsData.beds[0].guest_name, "SS");

    hasCheckoutRecord = true;
    const checkedOutResponse = await fetch(url);
    const checkedOutData = await checkedOutResponse.json() as { rooms: Array<{ room_status: string; checked_in_count: number }> };
    assert.equal(checkedOutData.rooms[0].room_status, "AVAILABLE");
    assert.equal(checkedOutData.rooms[0].checked_in_count, 0);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    if (hadOwnQuery) {
      Object.defineProperty(pool, "query", { configurable: true, value: originalQuery });
    } else {
      delete (pool as unknown as { query?: unknown }).query;
    }
  }
});
