import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import test from "node:test";
import type { PoolClient } from "pg";

import { pool } from "../src/config/db.js";
import refundRoutes from "../src/routes/refundRoutes.js";

const bookingId = "11111111-1111-4111-8111-111111111111";
const paymentId = "22222222-2222-4222-8222-222222222222";
const refundId = "33333333-3333-4333-8333-333333333333";
const userId = "44444444-4444-4444-8444-444444444444";

test("saving a refund memo is separate from processing and checkout", async () => {
  const statements: string[] = [];
  const queryValues: unknown[][] = [];
  let duplicateExists = false;
  let refundStatus = "APPROVED";
  const fakeClient = {
    query: async (sql: string, values?: unknown[]) => {
      statements.push(sql);
      queryValues.push(values ?? []);
      if (sql.includes("SELECT booking.id, booking.booking_reference")) {
        return {
          rows: [{
            id: bookingId,
            booking_reference: "ESM-BOOKING-1",
            booking_status: "APPROVED",
            booking_date: "2026-12-01",
            check_in_date: "2026-12-10",
            expected_check_out_date: "2026-12-20",
            booking_person_name: "Applicant Name",
            has_active_checkin: true,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("SELECT id, booking_id, amount, payment_status")) {
        return {
          rows: [{ id: paymentId, booking_id: bookingId, amount: "2000.00", payment_status: "SUCCESS" }],
          rowCount: 1,
        };
      }
      if (sql.includes("SELECT id FROM refunds")) {
        return duplicateExists
          ? { rows: [{ id: refundId }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO refunds")) {
        return {
          rows: [{
            id: refundId,
            booking_id: bookingId,
            payment_id: paymentId,
            original_amount: "2000.00",
            deduction_amount: "500.00",
            refund_amount: "1500.00",
            refund_reason: "Early departure",
            refund_status: "APPROVED",
            calculated_at: "2026-12-19T10:00:00.000Z",
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("INSERT INTO refund_memos")) {
        return {
          rows: [{
            id: "55555555-5555-4555-8555-555555555555",
            refund_id: refundId,
            memo_number: "RM-20261219-111141118111-33333333",
            memo_date: "2026-12-19",
            created_at: "2026-12-19T10:00:00.000Z",
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("JOIN refunds refund ON refund.booking_id")) {
        return { rows: [{ id: bookingId }], rowCount: 1 };
      }
      if (sql.includes("SELECT id, refund_workflow, refund_status")) {
        return { rows: [{ id: refundId, refund_workflow: "PRE_CHECKOUT", refund_status: refundStatus }], rowCount: 1 };
      }
      if (sql.includes("SELECT 1 FROM refund_memos")) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }
      if (sql.includes("UPDATE refunds")) {
        refundStatus = "PROCESSED";
        return {
          rows: [{
            id: refundId,
            booking_id: bookingId,
            payment_id: paymentId,
            refund_amount: "1500.00",
            deduction_amount: "500.00",
            refund_status: refundStatus,
            processed_at: "2026-12-19T10:01:00.000Z",
            processed_by: userId,
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined,
  };
  const hadOwnConnect = Object.prototype.hasOwnProperty.call(pool, "connect");
  const originalConnect = pool.connect;
  const previousEncryptionKey = process.env.DOCUMENT_ENCRYPTION_KEY;
  Object.defineProperty(pool, "connect", {
    configurable: true,
    value: async () => fakeClient as unknown as PoolClient,
  });
  process.env.DOCUMENT_ENCRYPTION_KEY = "a".repeat(64);

  const app = express();
  app.use((req, _res, next) => {
    req.authUser = { id: userId, role: "RECEPTIONIST" };
    next();
  });
  app.use("/api/refunds", refundRoutes);
  const server = createServer(app);

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/refunds`;
    const formData = new FormData();
    formData.append("payload", JSON.stringify({
      booking_id: bookingId,
      payment_id: paymentId,
      original_amount: "2000.00",
      refund_amount: "1500.00",
      reason: "Early departure",
      bank_details: {
        accountHolder: "Applicant Name",
        bankName: "State Bank",
        branch: "Pune",
        accountNumber: "123456789012",
        ifsc: "SBIN0001234",
      },
      confirm_account_number: "123456789012",
    }));
    formData.append("passbook", new Blob(["%PDF-1.7"], { type: "application/pdf" }), "passbook.pdf");

    const saveResponse = await fetch(`${baseUrl}/pre-checkout`, { method: "POST", body: formData });
    const saved = await saveResponse.json() as { refund: { refund_status: string }; refund_memo: { id: string } };
    assert.equal(saveResponse.status, 201);
    assert.equal(saved.refund.refund_status, "APPROVED");
    assert.ok(saved.refund_memo.id);
    const saveStatements = statements.slice();
    const refundInsert = saveStatements.find((sql) => sql.includes("INSERT INTO refunds"));
    assert.ok(refundInsert);
    assert.match(refundInsert, /'APPROVED'/);
    assert.doesNotMatch(refundInsert, /processed_at/i);
    const paymentLookupIndex = saveStatements.findIndex((sql) => sql.includes("SELECT id, booking_id, amount, payment_status"));
    const refundInsertIndex = saveStatements.findIndex((sql) => sql.includes("INSERT INTO refunds"));
    assert.deepEqual(queryValues[paymentLookupIndex], [paymentId, bookingId]);
    assert.deepEqual(queryValues[refundInsertIndex].slice(0, 2), [bookingId, paymentId]);

    duplicateExists = true;
    const duplicateResponse = await fetch(`${baseUrl}/pre-checkout`, { method: "POST", body: formData });
    assert.equal(duplicateResponse.status, 409);
    assert.equal(statements.filter((sql) => sql.includes("INSERT INTO refunds")).length, 1);

    const processStart = statements.length;
    const processResponse = await fetch(`${baseUrl}/${refundId}/process`, { method: "POST" });
    const processed = await processResponse.json() as { refund: { refund_status: string } };
    assert.equal(processResponse.status, 200);
    assert.equal(processed.refund.refund_status, "PROCESSED");
    const processStatements = statements.slice(processStart);
    assert.ok(processStatements.some((sql) => sql.includes("UPDATE refunds")));
    assert.ok(processStatements.every((sql) => !/check_outs|UPDATE bookings/i.test(sql)));
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    if (hadOwnConnect) {
      Object.defineProperty(pool, "connect", { configurable: true, value: originalConnect });
    } else {
      delete (pool as unknown as { connect?: unknown }).connect;
    }
    if (previousEncryptionKey === undefined) delete process.env.DOCUMENT_ENCRYPTION_KEY;
    else process.env.DOCUMENT_ENCRYPTION_KEY = previousEncryptionKey;
  }
});
