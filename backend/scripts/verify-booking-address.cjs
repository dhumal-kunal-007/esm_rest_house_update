// Exercises the real booking POST with synthetic data and rolls its transaction back.
require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");

async function main() {
  const count = Number(process.argv[2] || 1);
  assert.ok(Number.isInteger(count) && count >= 1 && count <= 30, "Guest count must be between 1 and 30");
  const { pool } = await import("../dist/config/db.js");
  const { requireAuth, createAuthToken } = await import("../dist/auth/authMiddleware.js");
  const { default: bookingRoutes } = await import("../dist/routes/bookingRoutes.js");
  const originalConnect = pool.connect.bind(pool);
  let server, snapshot;
  try {
    const actor = await pool.query("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.is_active = TRUE AND r.role_name IN ('ADMIN','RECEPTIONIST') LIMIT 1");
    assert.ok(actor.rowCount, "An active ADMIN or RECEPTIONIST is required");
    const day = await pool.query("SELECT CURRENT_DATE::text AS today, (CURRENT_DATE + 1)::text AS tomorrow");
    const serviceNumber = "PIN-TEST-" + crypto.randomUUID();
    const address = { pincode: "411001", locality: "Test locality", taluka: "Test taluka", district: "Pune", state: "MAHARASHTRA", postalRecordId: "" };
    pool.connect = function(callback) {
      if (callback) return originalConnect(callback);
      return originalConnect().then((client) => {
        const originalQuery = client.query;
        const originalRelease = client.release;
        client.query = async function(query, ...args) {
          if (typeof query === "string" && query.trim() === "COMMIT") {
            snapshot = await originalQuery.call(client, `SELECT sm.structured_address AS booking_address, p.structured_address AS profile_address, (SELECT COUNT(*)::int FROM booking_guests bg WHERE bg.booking_id = sm.booking_id) AS guest_count, (SELECT COUNT(*)::int FROM booking_documents bd WHERE bd.booking_id = sm.booking_id) AS document_count FROM booking_service_members sm JOIN service_member_profiles p ON p.service_number = UPPER(sm.service_number) WHERE sm.service_number = $1`, [serviceNumber]);
            return originalQuery.call(client, "ROLLBACK");
          }
          return originalQuery.call(client, query, ...args);
        };
        client.release = function(...args) { client.query = originalQuery; client.release = originalRelease; return originalRelease.apply(client, args); };
        return client;
      });
    };
    const app = express(); app.use(express.json()); app.use("/api", requireAuth); app.use("/api/bookings", bookingRoutes);
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    const guests = Array.from({ length: count }, (_, index) => ({ name: `Synthetic Test ${index + 1}`, gender: "MALE", relationship: index === 0 ? "SELF" : "GUEST", mobile: "9999999999", address: "Test locality", aadhaar: String(999999999999 - index), age: 30, relationshipProofType: "AADHAAR CARD", relationshipProofNumber: String(999999999999 - index) }));
    const payload = { booking_type: "CURRENT", check_in_date: day.rows[0].today, expected_check_out_date: day.rows[0].tomorrow, number_of_guests: count, service_member: { service_number: serviceNumber, rank: "Test", full_name: "Synthetic Test", mobile_number: "9999999999", address: "Test locality, Test taluka, Pune, MAHARASHTRA, 411001", structured_address: address, aadhaar_number: "999999999999", applicant_type: "EX_SERVICEMAN" }, guests };
    const form = new FormData();
    form.append("booking_payload", JSON.stringify(payload));
    form.append("booking_person_document", new Blob(["%PDF-1.4\nSynthetic test\n%%EOF"], { type: "application/pdf" }), "test.pdf");
    for (let index = 0; index < count; index++) form.append(`occupant_document_${index}`, new Blob(["%PDF-1.4\nSynthetic test\n%%EOF"], { type: "application/pdf" }), `test-${index}.pdf`);
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/bookings`, { method: "POST", headers: { Authorization: `Bearer ${createAuthToken(actor.rows[0].id)}` }, body: form });
    const result = await response.json();
    assert.equal(response.status, 201, JSON.stringify(result));
    assert.equal(snapshot?.rowCount, 1);
    assert.deepEqual(snapshot.rows[0].booking_address, address);
    assert.deepEqual(snapshot.rows[0].profile_address, address);
    assert.equal(snapshot.rows[0].guest_count, count);
    assert.equal(snapshot.rows[0].document_count, count + 1);
    const after = await pool.query("SELECT count(*)::int AS n FROM booking_service_members WHERE service_number = $1", [serviceNumber]);
    assert.equal(after.rows[0].n, 0, "Synthetic booking must not persist");
    console.log(`Booking POST saved ${count} guests and ${count + 1} documents with the structured address; transaction rolled back and no synthetic booking remains.`);
  } finally {
    pool.connect = originalConnect;
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
