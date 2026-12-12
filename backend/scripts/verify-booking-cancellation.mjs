// Run after migrations and npm run build: node scripts/verify-booking-cancellation.mjs
// Clones schema only. The router sees temporary tables and all writes roll back.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import { pool } from "../dist/config/db.js";
import cancellations from "../dist/routes/bookingCancellationRoutes.js";
import refunds from "../dist/routes/refundRoutes.js";
import checkIns from "../dist/routes/checkInRoutes.js";
import allotments from "../dist/routes/allotmentRoutes.js";

process.env.AUTH_TOKEN_SECRET = randomBytes(32).toString("hex");
process.env.DOCUMENT_ENCRYPTION_KEY = randomBytes(32).toString("hex");
const { createAuthToken, requireAuth } = await import("../dist/auth/authMiddleware.js");
const actor = randomUUID();
const conn = await pool.connect();
const sql = conn.query.bind(conn);
const row = async (...args) => (await sql(...args)).rows[0];
const first = "2026-12-15T07:30:00.000Z"; // 13:00 IST
let hours = 48;
let server;
try {
  await sql("BEGIN");
  await sql("SET LOCAL TIME ZONE 'UTC'");
  await sql("SET LOCAL search_path TO pg_temp, pg_catalog");
  await sql("SET LOCAL statement_timeout TO '6s'");
  for (const table of [
    "bookings", "booking_service_members", "booking_pricing", "booking_cancellations",
    "booking_acceptances", "payments", "refunds", "refund_memos", "allotments",
    "rooms", "beds", "check_ins", "check_outs", "housekeeping_tasks",
  ]) {
    await sql(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
  }
  await sql("CREATE TEMP TABLE roles AS SELECT 1 AS id, 'RECEPTIONIST' AS role_name");
  await sql("CREATE TEMP TABLE users AS SELECT $1::uuid AS id, 'test' AS username, 1 AS role_id, true AS is_active", [actor]);

  // Keep router transactions inside the rollback-only fixture. Only the test
  // connection substitutes a deterministic instant for the PostgreSQL clock.
  const query = (statement, ...args) => {
    if (statement === "BEGIN") return sql("SAVEPOINT request");
    if (statement === "COMMIT") return sql("RELEASE SAVEPOINT request");
    if (statement === "ROLLBACK") return sql("ROLLBACK TO SAVEPOINT request");
    assert.doesNotMatch(statement, /\b(COMMIT|ROLLBACK|public\.)/i);
    const instant = new Date(Date.parse(first) - hours * 3600000).toISOString();
    return sql(statement.replaceAll("statement_timestamp()", `timestamptz '${instant}'`), ...args);
  };
  pool.connect = async () => ({ query, release() {} });
  pool.query = query;

  const app = express();
  app.use(express.json(), requireAuth);
  app.use("/cancel", cancellations);
  app.use("/refunds", refunds);
  app.use("/check-ins", checkIns);
  app.use("/allotments", allotments);
  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", resolve);
    server.on("error", reject);
  });
  const request = async (path, status, body) => {
    const multipart = body instanceof FormData;
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + createAuthToken(actor),
        ...(multipart ? {} : { "Content-Type": "application/json" }),
      },
      body: multipart ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(9000),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + " " + JSON.stringify(data));
    return data;
  };

  async function addBooking(reference, days = 3) {
    const { id } = await row(`INSERT INTO bookings (
      booking_reference, booking_type, check_in_date, expected_check_out_date,
      created_by, booking_status, approval_status, acceptance_status, number_of_guests
    ) VALUES ($1, 'ADVANCE', '2026-12-15', date '2026-12-15' + $2::int, $3,
      'CONFIRMED', 'APPROVED', 'ACCEPTED', 1) RETURNING id`, [reference, days, actor]);
    await sql(`INSERT INTO booking_service_members (booking_id, service_number, rank, full_name, address)
      VALUES ($1, $2, 'Test', 'Test Applicant', 'Test')`, [id, reference]);
    await sql(`INSERT INTO booking_pricing (booking_id, guest_type, accommodation_category,
      accommodation_rate, accommodation_days, accommodation_amount, additional_member_amount,
      total_amount, calculated_by)
      VALUES ($1, 'ESM', 'AC', 300, $2, $3, 0, $3, $4)`, [id, days, days * 300, actor]);
    return id;
  }
  const receive = async (booking, amount, status) => (await row(
    `INSERT INTO payments (booking_id, amount, payment_method, received_by, payment_status)
     VALUES ($1,$2,'CASH',$3,$4) RETURNING id`, [booking, amount, actor, status])).id;
  const assign = async (booking, room, bed = null) => {
    const guest = randomUUID();
    await sql(`INSERT INTO booking_acceptances (booking_id,room_id,bed_id,guest_id,acceptance_status)
      VALUES ($1,$2,$3,$4,'ACCEPTED')`, [booking, room, bed, guest]);
    return row(`INSERT INTO allotments (booking_id,room_id,bed_id,guest_id,allotted_by,allotment_status)
      VALUES ($1,$2,$3,$4,$5,'ALLOTTED') RETURNING id, guest_id`, [booking, room, bed, guest, actor]);
  };
  const confirm = (id, quote, status) => {
    const data = new FormData();
    data.set("payload", JSON.stringify({
      booking_id: id, reason: "Change of plans", cancelled_by: randomUUID(),
      quote_key: quote.quote_key, refund_amount: 9999,
      bank_details: { accountHolder: "Test", bankName: "Bank", branch: "Branch",
        ifsc: "TEST0123456", accountNumber: "123456789" },
    }));
    for (const key of ["application", "passbook"]) {
      data.set(key, new Blob(["%PDF-1.4 synthetic"], { type: "application/pdf" }), key + ".pdf");
    }
    return request("/cancel", status, data);
  };

  const booking = await addBooking("TEST-01");
  const { id: room } = await row(`INSERT INTO rooms (room_number, category_id, room_status)
    VALUES ('TEST ROOM',1,'BOOKED') RETURNING id`);
  const { id: bed } = await row(`INSERT INTO beds (room_id,bed_number,bed_status)
    VALUES ($1,1,'BOOKED') RETURNING id`, [room]);
  await assign(booking, room);
  const payment = await receive(booking, 350, "PAID");
  await receive(booking, 900, "FAILED");
  const preview = async (id) => (await request("/cancel/" + id + "/quote", 200)).quote;
  const original = await preview(booking);
  assert.equal(original.scheduled_check_in_at, first);
  assert.equal(original.amount_paid, 350);
  assert.equal(original.room_details, "TEST ROOM");
  assert.equal(original.cancellation_charge, 225);
  assert.equal(original.refund_amount, 125);
  await receive(booking, 200, "PARTIAL");
  const changed = (await confirm(booking, original, 409)).quote;
  assert.equal(changed.amount_paid, 550);
  assert.equal(changed.refund_amount, 325);
  for (hours of [48, 25, 24, 12, 1]) {
    const quote = await preview(booking);
    assert.equal(quote.rule_code, hours > 24 ? "PERCENT_25" : "ONE_DAY");
    assert.equal(quote.refund_amount, hours > 24 ? 325 : 250);
  }
  hours = 24;
  const late = (await confirm(booking, changed, 409)).quote;
  assert.equal(late.cancellation_charge, 300);
  assert.equal((await request("/cancel/history", 200)).cancellations.length, 0);
  const { cancellation } = await confirm(booking, late, 201);
  assert.equal(cancellation.cancelled_by, actor);
  assert.equal(cancellation.cancelled_at, late.cancelled_at);
  assert.equal(cancellation.refund_status, "PENDING");
  assert.equal(Number(cancellation.refund_amount), 250);
  assert.equal((await row("SELECT cardinality(payment_ids) AS n FROM booking_cancellations")).n, 2);
  assert.equal((await row("SELECT room_status FROM rooms")).room_status, "AVAILABLE");
  assert.equal((await row("SELECT bed_status FROM beds")).bed_status, "AVAILABLE");
  assert.equal((await row("SELECT allotment_status FROM allotments")).allotment_status, "RELEASED");
  assert.equal((await row("SELECT acceptance_status FROM booking_acceptances")).acceptance_status, "REJECTED");
  const memoPath = "/refunds/" + cancellation.refund_id + "/memo";
  const [memo] = (await request(memoPath, 200)).refund_memos;
  assert.equal(memo.memo_number, cancellation.memo_number);
  assert.equal(memo.cancellation_rule, late.cancellation_rule);
  assert.equal(memo.remarks, late.cancellation_rule);
  assert.equal(Number(memo.deduction_amount), 300);
  assert.equal(Number(memo.refund_amount), 250);
  await confirm(booking, late, 409);
  await request("/cancel/" + booking + "/quote", 409);
  await request("/refunds/calculate", 409, { booking_id: booking, payment_id: payment, original_amount: 350 });
  await request(memoPath, 409, { memo_number: "DUPLICATE", amount: 250 });
  await request("/check-ins/room", 409, { booking_id: booking, room_id: room });
  const selection = { guest_id: randomUUID(), room_id: room };
  await request("/allotments", 409, { booking_id: booking, ...selection });
  await request("/allotments/bulk", 409, { booking_id: booking, selections: [selection] });
  assert.equal((await request("/cancel/eligible", 200)).bookings.length, 0);
  assert.deepEqual((await request("/cancel/history", 200)).cancellations, [cancellation]);
  console.log("PASS IST, split receipts, stale quotes, duplicate guards, room release and memo history");

  // The second bed has a checked-in occupant. Only the cancelled bed may be released.
  const single = await addBooking("TEST-02", 1);
  const other = await addBooking("TEST-03");
  await receive(single, 50, "PARTIAL");
  await sql("UPDATE rooms SET room_status = 'OCCUPIED'");
  await sql("UPDATE beds SET bed_status = 'BOOKED'");
  const { id: occupied } = await row(`INSERT INTO beds (room_id,bed_number,bed_status)
    VALUES ($1,2,'OCCUPIED') RETURNING id`, [room]);
  await assign(single, room, bed);
  const otherStay = await assign(other, room, occupied);
  await sql(`INSERT INTO check_ins (booking_id, guest_id, allotment_id, checked_in_by)
    VALUES ($1,$2,$3,$4)`, [other, otherStay.guest_id, otherStay.id, actor]);
  await request("/cancel/" + other + "/quote", 409);
  hours = 1;
  const zero = (await confirm(single, await preview(single), 201)).cancellation;
  assert.equal(zero.refund_status, "NOT_REQUIRED");
  assert.equal(zero.refund_id, null);
  assert.equal(Number(zero.refund_amount), 0);
  assert.equal((await row("SELECT count(*)::int AS n FROM refunds")).n, 1);
  assert.equal((await row("SELECT count(*)::int AS n FROM refund_memos")).n, 1);
  assert.equal((await row("SELECT bed_status FROM beds WHERE id=$1", [bed])).bed_status, "AVAILABLE");
  assert.equal((await row("SELECT bed_status FROM beds WHERE id=$1", [occupied])).bed_status, "OCCUPIED");
  assert.equal((await row("SELECT room_status FROM rooms")).room_status, "OCCUPIED");
  console.log("PASS zero refund, shared beds and checked-in guest protection");

  // The existing checkout workflow still supports an ordinary refund and
  // approval. Neither a second calculation nor cancellation can replace it.
  const regular = await addBooking("TEST-04");
  const paid = await receive(regular, 900, "PAID");
  const input = { booking_id: regular, payment_id: paid, original_amount: 900, used_amount: 600 };
  const { refund } = await request("/refunds/calculate", 200, input);
  await request("/cancel/" + regular + "/quote", 409);
  const regularMemo = await request("/refunds/" + refund.id + "/memo", 201,
    { amount: 300, memo_number: "CHECKOUT-01" });
  assert.equal(regularMemo.refund.refund_status, "APPROVED");
  await request("/refunds/calculate", 409, input);
  console.log("PASS ordinary checkout refund, approval and existing refund protection");
} finally {
  server?.close();
  await sql("ROLLBACK");
  conn.release();
  await pool.end();
}
