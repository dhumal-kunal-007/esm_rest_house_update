import assert from "node:assert/strict";
import test from "node:test";
import {
  diffBookingAuditSnapshots,
  getActivityType,
  sanitizeActivityDetails,
  type BookingAuditSnapshot,
} from "../src/services/receptionistAudit.js";

test("receptionist audit activity mapping identifies workflow actions", () => {
  assert.equal(getActivityType("POST", "/api/bookings"), "BOOKING_CREATED");
  assert.equal(getActivityType("PUT", "/api/bookings/11111111-1111-4111-8111-111111111111"), "BOOKING_MODIFIED");
  assert.equal(getActivityType("POST", "/api/check-ins/room"), "CHECK_IN");
  assert.equal(getActivityType("POST", "/api/check-ins/bed"), "BED_WISE_CHECK_IN");
  assert.equal(getActivityType("POST", "/api/refunds/pre-checkout"), "REFUND_MEMO_SAVED");
  assert.equal(getActivityType("POST", "/api/refunds/11111111-1111-4111-8111-111111111111/process"), "REFUND_PROCESSED");
});

test("receptionist audit details exclude credentials and unrelated payload fields", () => {
  const details = sanitizeActivityDetails({
    booking_id: "11111111-1111-4111-8111-111111111111",
    password: "do-not-store",
    auth_token: "do-not-store",
    payment_method: "CASH",
  }, 201);

  assert.deepEqual(details, {
    booking_id: "11111111-1111-4111-8111-111111111111",
    payment_method: "CASH",
    http_status: 201,
  });
});

test("booking audit diff includes only changed fields", () => {
  const before: BookingAuditSnapshot = {
    booking_reference: "ESM-TEST",
    booking_person_name: "ABC",
    check_in_date: "2026-12-20",
    expected_check_out_date: "2026-12-21",
    booking_status: "APPROVED",
    approval_status: "APPROVED",
  };
  const after: BookingAuditSnapshot = {
    ...before,
    booking_person_name: "XYZ",
  };

  assert.deepEqual(diffBookingAuditSnapshots(before, after), {
    "Applicant Name": { previous: "ABC", updated: "XYZ" },
  });
});
