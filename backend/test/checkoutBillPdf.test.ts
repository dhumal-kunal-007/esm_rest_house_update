import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { pool } from "../src/config/db.js";
import bills from "../src/routes/billRoutes.js";
import { getCheckoutBillPdf, isCheckoutBillPdf } from "../src/services/checkoutBillPdf.js";

test("only an admin can supply the existing checkout PDF, stored encrypted for the worker", async (t) => {
  const bookingId = randomUUID();
  const number = "26270001";
  const pdf = Buffer.from("%PDF-1.7\n" + " ".repeat(1100) + "%%EOF\n");
  assert.equal(isCheckoutBillPdf(pdf.subarray(0, -8)), false);
  assert.equal(isCheckoutBillPdf(Buffer.alloc(5 * 1024 * 1024 + 1)), false);
  const oldKey = process.env.DOCUMENT_ENCRYPTION_KEY;
  process.env.DOCUMENT_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  t.after(() => {
    if (oldKey === undefined) delete process.env.DOCUMENT_ENCRYPTION_KEY;
    else process.env.DOCUMENT_ENCRYPTION_KEY = oldKey;
  });
  let encrypted: Buffer[] | undefined;
  t.mock.method(pool, "query", async (sql: string, args: unknown[]) => {
    if (sql.includes("UPDATE checkout_email_queue")) {
      encrypted = args.slice(3) as Buffer[];
      return { rows: [] };
    }
    if (sql.includes("SELECT 1")) return { rows: encrypted ? [] : [{}] };
    return { rows: encrypted ? [{
      bill_number: number, bill_pdf_encrypted: encrypted[0],
      bill_pdf_iv: encrypted[1], bill_pdf_auth_tag: encrypted[2],
    }] : [] };
  });
  const app = express();
  let role = "RECEPTIONIST";
  app.use((req, _res, next) => {
    req.authUser = { id: randomUUID(), username: "test", role };
    next();
  });
  app.use(bills);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/${randomUUID()}/email-pdf?booking_id=${bookingId}&bill_number=${number}`;
  const upload = (body: Buffer) => fetch(url, {
    method: "PUT", headers: { "Content-Type": "application/pdf" }, body: new Uint8Array(body),
  });
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await upload(pdf)).status, 403);
  role = "ADMIN";
  assert.equal((await upload(Buffer.from("invalid"))).status, 400);
  assert.equal(await getCheckoutBillPdf(bookingId), null);
  assert.deepEqual(await (await fetch(url)).json(), { needed: true });
  assert.equal((await upload(pdf)).status, 204);
  assert.ok(encrypted && !encrypted[0].equals(pdf));
  assert.deepEqual(await (await fetch(url)).json(), { needed: false });
  assert.deepEqual(await getCheckoutBillPdf(bookingId), { filename: `Checkout-Bill-${number}.pdf`, content: pdf });
});
