// Read-only integration check. Run after npm run build and the import.
require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const express = require("express");

async function main() {
  const { pool } = await import("../dist/config/db.js");
  const { requireAuth, createAuthToken } = await import("../dist/auth/authMiddleware.js");
  const { default: addressRoutes } = await import("../dist/routes/addressRoutes.js");
  let server;
  try {
    const prerequisites = await pool.query(`SELECT to_regclass('public.booking_service_members')::text AS bookings, to_regclass('public.service_member_profiles')::text AS profiles`);
    console.log("Booking schema prerequisites:", prerequisites.rows[0]);
    const user = await pool.query("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.is_active = TRUE LIMIT 1");
    assert.ok(user.rowCount, "An active user is needed for the authenticated API check");
    const app = express();
    app.use("/api", requireAuth);
    app.use("/api/address", addressRoutes);
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    const base = `http://127.0.0.1:${server.address().port}/api/address/pincode/`;
    const headers = { Authorization: `Bearer ${createAuthToken(user.rows[0].id)}` };
    assert.equal((await fetch(base + "411001")).status, 401);
    for (const pin of ["411001", "110001", "560001"]) {
      const response = await fetch(base + pin, { headers });
      assert.equal(response.status, 200);
      const data = await response.json();
      const expected = await pool.query("SELECT count(*)::int AS n FROM postal_address_master WHERE pincode = $1", [pin]);
      assert.equal(data.records.length, expected.rows[0].n);
      assert.ok(data.records.length > 1, `${pin} should have multiple post offices`);
      console.log(`${pin}: ${data.records.length} records`);
    }
    for (const pin of ["012345", "12345", "1234567", "abcdef"]) assert.equal((await fetch(base + pin, { headers })).status, 400);
    const missing = await (await fetch(base + "999999", { headers })).json();
    assert.deepEqual(missing.records, []);
    console.log("Authentication, PIN validation, multi-office lookup and empty results passed.");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
