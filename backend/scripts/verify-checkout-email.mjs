// Run after npm run build. All network traffic is loopback, tables are temporary.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import net from "node:net";
import { once } from "node:events";
import express from "express";
import nodemailer from "nodemailer";
import { pool } from "../dist/config/db.js";
import { checkoutEmailRouter } from "../dist/routes/checkoutEmailRoutes.js";
import checkouts from "../dist/routes/checkOutRoutes.js";
import bills from "../dist/routes/billRoutes.js";
import { deliverNextCheckoutEmail, queueCheckoutEmail } from "../dist/services/checkoutEmailQueue.js";

process.env.CHECKOUT_EMAIL_KEY = randomBytes(32).toString("hex");
process.env.DOCUMENT_ENCRYPTION_KEY = randomBytes(32).toString("hex");
const password = randomBytes(8).toString("hex");
const actor = randomUUID();
const received = [];
let mode = "ok";
const smtp = net.createServer(socket => {
  let input = "", data = null;
  socket.setEncoding("utf8");
  const reply = value => socket.write(value + "\r\n");
  reply("220 loopback ESMTP");
  socket.on("data", chunk => {
    input += chunk;
    while (input.includes("\r\n")) {
      const end = input.indexOf("\r\n");
      const line = input.slice(0, end);
      input = input.slice(end + 2);
      if (data !== null) {
        if (line !== ".") { data += line + "\n"; continue; }
        if (mode === "uncertain") return socket.destroy();
        received.push(data);
        data = null;
        reply("250 Accepted");
      } else if (line.startsWith("EHLO")) reply("250-loopback\r\n250 AUTH PLAIN");
      else if (line.startsWith("AUTH PLAIN ")) {
        const valid = Buffer.from(line.slice(11), "base64").toString().endsWith("\0" + password);
        reply(valid ? "235 OK" : "535 Authentication failed");
      } else if (line.startsWith("RCPT") && mode === "reject") reply("550 Address rejected");
      else if (line.startsWith("RCPT") && mode === "offline") reply("451 Temporarily unavailable");
      else if (line === "DATA") { data = ""; reply("354 Send mail"); }
      else if (line === "QUIT") return socket.end("221 Bye\r\n");
      else reply("250 OK");
    }
  });
});
const mock = (user, pass) => nodemailer.createTransport({
  host: "127.0.0.1", port: smtp.address().port, secure: false,
  ignoreTLS: true, auth: { user, pass }, connectionTimeout: 2000, socketTimeout: 3000,
});
const conn = await pool.connect();
const sql = conn.query.bind(conn);
const row = async (...args) => (await sql(...args)).rows[0];
let http;
try {
  await sql("BEGIN");
  await sql("SET LOCAL search_path TO pg_temp, pg_catalog");
  await sql("SET LOCAL TIME ZONE 'Asia/Kolkata'");
  await sql("SET LOCAL statement_timeout='6s'");
  for (const table of ["bookings", "booking_service_members", "rooms", "beds", "allotments", "payments",
    "check_ins", "check_outs", "bills", "housekeeping_tasks", "checkout_email_settings", "checkout_email_queue"]) {
    await sql(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
  }
  await sql("INSERT INTO checkout_email_settings DEFAULT VALUES");
  await sql("CREATE TEMP TABLE users AS SELECT $1::uuid AS id, 'Test' AS full_name, true AS is_active", [actor]);
  await sql("CREATE TEMP TABLE room_categories AS SELECT 1 AS id, 'DORMITORY' AS category_name");
  await sql("CREATE TEMP TABLE delayed_checkout_rate_cards (rate_category text, hourly_rate numeric)");
  await sql("CREATE TEMP TABLE booking_checkout_feedback (booking_id uuid, feedback_status text)");
  await sql("CREATE TEMP TABLE booking_workflow_progress (booking_id uuid, progress_data jsonb)");
  const query = (statement, ...params) => {
    if (statement === "BEGIN") return sql("SAVEPOINT api");
    if (statement === "COMMIT") return sql("RELEASE SAVEPOINT api");
    if (statement === "ROLLBACK") return sql("ROLLBACK TO SAVEPOINT api");
    assert.doesNotMatch(statement, /\b(COMMIT|ROLLBACK(?! TO SAVEPOINT)|public\.)/i);
    return sql(statement, ...params);
  };
  pool.connect = async () => ({ query, release() {} });
  pool.query = query;
  smtp.listen(0, "127.0.0.1");
  await once(smtp, "listening");
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.authUser = { id: actor, role: req.get("role") };
    next();
  });
  app.use("/mail", checkoutEmailRouter(mock));
  app.use("/checkout", checkouts);
  app.use("/bills", bills);
  http = app.listen(0, "127.0.0.1");
  await once(http, "listening");
  async function api(path, method = "GET", body, status = 200, role = "ADMIN") {
    const pdf = Buffer.isBuffer(body);
    const result = await fetch("http://127.0.0.1:" + http.address().port + path, {
      method, headers: { role, "content-type": pdf ? "application/pdf" : "application/json" },
      body: pdf ? body : JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    const raw = await result.text();
    assert.ok(!raw.includes(password) && !raw.includes("password_cipher"));
    assert.equal(result.status, status, path + " returned " + result.status);
    return raw.startsWith("{") ? JSON.parse(raw) : null;
  }
  const save = (changes, status = 200) => api("/mail/settings", "PUT", {
    sender_name: "Rest House", sender_email: "sender@gmail.com", enabled: true, attach_bill: false, ...changes,
  }, status);
  const flush = () => deliverNextCheckoutEmail(mock);
  const statusOf = async id => (await api("/mail/status/" + id, "GET", undefined, 200, "RECEPTIONIST")).status;
  let serial = 0;
  const add = async (email = "visitor@example.org", groups = 1, bed = false, failQueue = false) => {
    const reference = "MAIL-" + ++serial;
    const { id } = await row(`INSERT INTO bookings
      (booking_reference,booking_type,check_in_date,expected_check_out_date,created_by,booking_status)
      VALUES ($1,'ADVANCE',CURRENT_DATE-1,CURRENT_DATE,$2,'CHECKED_IN') RETURNING id`, [reference, actor]);
    await sql(`INSERT INTO booking_service_members(booking_id,service_number,rank,full_name,address,email)
      VALUES ($1,$2,'Test','Sample Applicant','Test',$3)`, [id, reference, email]);
    await sql("INSERT INTO booking_checkout_feedback VALUES ($1,'SKIPPED')", [id]);
    await sql(`INSERT INTO booking_workflow_progress VALUES ($1,'{"expected_check_out_time":"23:59"}')`, [id]);
    await sql(`INSERT INTO payments (booking_id,amount,payment_method,received_by,payment_status)
      VALUES ($1,200,'CASH',$2,'PAID'),($1,50,'CASH',$2,'PARTIAL'),($1,100,'CASH',$2,'FAILED')`, [id, actor]);
    for (let n = 0; n < groups; n++) {
      const { id: room } = await row(`INSERT INTO rooms (room_number,category_id,room_status)
        VALUES ($1,1,'OCCUPIED') RETURNING id`, [reference + "-" + n]);
      const guest = randomUUID();
      const { id: allot } = await row(`INSERT INTO allotments (booking_id,guest_id,room_id,allotted_by,allotment_status)
        VALUES ($1,$2,$3,$4,'ALLOTTED') RETURNING id`, [id, guest, room, actor]);
      if (bed) {
        const unit = await row("INSERT INTO beds (room_id,bed_number,bed_status) VALUES ($1,1,'OCCUPIED') RETURNING id", [room]);
        await sql("UPDATE allotments SET bed_id=$1 WHERE id=$2", [unit.id, allot]);
      }
      await sql(`INSERT INTO check_ins (booking_id,guest_id,allotment_id,checked_in_by,check_in_time)
        VALUES ($1,$2,$3,$4,now()-interval '1 day')`, [id, guest, allot, actor]);
    }
    const rooms = (await sql("SELECT id,guest_id,room_id FROM allotments WHERE booking_id=$1", [id])).rows;
    for (const [index, item] of rooms.entries()) {
      const data = await api(bed ? "/checkout" : "/checkout/room","POST", {
        booking_id: id, room_id: item.room_id, guest_id: item.guest_id, allotment_id: item.id,
        checked_out_by: actor, checkout_type: "SCHEDULED",
      }, 201, "RECEPTIONIST");
      if (index + 1 < groups) {
        assert.equal(data.email_status, null);
        assert.equal(await statusOf(id), null);
      } else if (failQueue) {
        assert.equal(data.email_status, "SKIPPED");
        assert.equal((await row("SELECT booking_status FROM bookings WHERE id=$1", [id])).booking_status, "CHECKED_OUT");
      } else assert.equal(data.email_status, await statusOf(id));
    }
    return id;
  };
  assert.equal(await statusOf(await add()), "SKIPPED");
  await api("/mail/settings","GET",undefined,403,"RECEPTIONIST");
  await api("/mail/settings","PUT",{},403,"RECEPTIONIST");
  await api("/mail/test","POST",{},403,"RECEPTIONIST");
  const saved = await save({ app_password: password });
  assert.equal(saved.settings.connection_status, "VERIFIED");
  const stored = await row("SELECT password_cipher FROM checkout_email_settings");
  assert.ok(!stored.password_cipher.includes(password));
  await save({ sender_email: "other@gmail.com", app_password: randomBytes(8).toString("hex") }, 422);
  assert.equal((await api("/mail/settings")).settings.sender_email, "sender@gmail.com");
  await api("/mail/test", "POST", {});
  assert.equal(received.length, 1);
  assert.match(received[0], /To: sender@gmail.com/);
  console.log("PASS admin restriction, credential verification, encrypted storage and test email");

  for (const address of [null, "bad", "a@example.com,b@example.com", "guest@example.net\r\nBcc:test@example.net"]) {
    assert.equal(await statusOf(await add(address)), "SKIPPED");
  }
  const id = await add("visitor@example.org", 2);
  assert.equal(await statusOf(id), "PENDING");
  mode = "offline";
  await flush();
  assert.equal(await statusOf(id), "PENDING");
  mode = "ok";
  await sql("UPDATE checkout_email_queue SET next_attempt_at=now() WHERE booking_id=$1", [id]);
  await flush();
  assert.equal(await statusOf(id), "SENT");
  assert.equal(await queueCheckoutEmail(conn, id), "SENT");
  await flush();
  assert.equal(received.length, 2);
  const body = received.at(-1).replace(/=\n/g, "");
  assert.match(body, /To: visitor@example.org/);
  for (const part of [id, "Sample Applicant", "MAIL-6-0", "MAIL-6-1", "250.00", "Check-in", "Check-out"]) {
    assert.ok(body.includes(part), "Missing email detail " + part);
  }
  assert.ok(!body.includes("application/pdf"));
  await api("/mail/queue/" + id + "/retry","POST",{},409);
  console.log("PASS disabled, invalid recipients, partial/final checkout, offline retry and deduplication");

  mode = "reject";
  const failed = await add();
  await flush();
  assert.equal(await statusOf(failed), "FAILED");
  const retry = "/mail/queue/" + failed + "/retry";
  await api(retry,"POST",{},403,"RECEPTIONIST");
  await api(retry,"POST",{});
  await api(retry,"POST",{},409);
  mode = "ok";
  await flush();
  assert.equal(await statusOf(failed), "SENT");
  mode = "uncertain";
  const uncertain = await add();
  await flush();
  assert.equal(await statusOf(uncertain), "FAILED");
  const uncertainRetry = "/mail/queue/" + uncertain + "/retry";
  await api(uncertainRetry,"POST",{},409);
  await api(uncertainRetry,"POST",{confirm_unsent:true});
  mode = "ok";
  await flush();
  assert.equal(await statusOf(uncertain), "SENT");
  console.log("PASS admin retries and uncertain delivery protection");

  await save({ sender_email: "updated@gmail.com", app_password: password, attach_bill: true });
  const attached = await add();
  await flush();
  assert.equal(await statusOf(attached), "PENDING");
  const bill = await row(`INSERT INTO bills (booking_id,guest_id,check_out_id,bill_number,generated_by)
    SELECT booking_id,guest_id,id,'12345678',$2 FROM check_outs WHERE booking_id=$1 RETURNING id`, [attached, actor]);
  const url = "/bills/" + bill.id + "/email-pdf?booking_id=" + attached + "&bill_number=12345678";
  assert.equal((await api(url)).needed, true);
  const pdf = Buffer.from("%PDF-1.7\n" + "sample".repeat(200) + "\n%%EOF");
  await api(url, "PUT", pdf, 403, "RECEPTIONIST");
  await api(url, "PUT", pdf, 204);
  assert.equal((await api(url)).needed, false);
  await Promise.all([flush(), flush()]);
  assert.equal(received.length, 5);
  assert.equal(await statusOf(attached), "SENT");
  assert.match(received.at(-1), /From: .*updated@gmail.com/);
  assert.ok(received.at(-1).replaceAll("\n", "").includes(pdf.toString("base64")));
  assert.equal((await row("SELECT bill_pdf_encrypted FROM checkout_email_queue WHERE booking_id=$1",[attached])).bill_pdf_encrypted, null);
  console.log("PASS sender rotation, exact bill PDF, simultaneous workers and PDF cleanup");
  await save({ sender_email: "updated@gmail.com" });
  const guest = await add("visitor@example.org", 1, true);
  await flush();
  assert.equal(await statusOf(guest), "SENT");
  await sql("ALTER TABLE pg_temp.checkout_email_queue ADD CONSTRAINT simulate_failure CHECK (false) NOT VALID");
  await add("visitor@example.org", 1, false, true);
  console.log("PASS individual bed checkout and nonblocking queue failure");
} finally {
  smtp.close();
  http?.close();
  await sql("ROLLBACK");
  conn.release();
  await pool.end();
}
