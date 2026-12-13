import { Readable } from "node:stream";
import type { PoolClient } from "pg";
import { pool } from "../config/db.js";
import { getCheckoutBillPdf } from "./checkoutBillPdf.js";
import {
  emailKeyAvailable, gmailTransport, isApplicantEmail, loadMailSettings,
  openPassword, recordConnection, type MailFactory,
} from "./checkoutMailer.js";

type Status = "PENDING" | "SENT" | "FAILED" | "SKIPPED";

// Called only on the final check-out, before commit. A mail subsystem problem
// rolls back to the savepoint without losing check-out or housekeeping records.
export async function queueCheckoutEmail(client: PoolClient, bookingId: string): Promise<Status> {
  await client.query("SAVEPOINT checkout_email");
  try {
    const { rows } = await client.query(
      `SELECT s.enabled, s.attach_bill, sm.email
       FROM checkout_email_settings s
       LEFT JOIN booking_service_members sm ON sm.booking_id = $1
       WHERE s.id = 1`, [bookingId]
    );
    const config = rows[0];
    const skip = !config?.enabled ? "Automation disabled."
      : !isApplicantEmail(config.email?.trim()) ? "No valid applicant email." : null;
    const status = skip ? "SKIPPED" : "PENDING";
    const result = await client.query(
      `INSERT INTO checkout_email_queue(booking_id, status, attach_bill, last_error)
       VALUES ($1,$2,$3,$4) ON CONFLICT (booking_id) DO NOTHING RETURNING status`,
      [bookingId, status, !!config?.attach_bill,
        skip ?? (config.attach_bill ? "Waiting for the checkout bill PDF." : null)]
    );
    const stored = result.rows[0] ?? (await client.query(
      "SELECT status FROM checkout_email_queue WHERE booking_id = $1", [bookingId]
    )).rows[0];
    await client.query("RELEASE SAVEPOINT checkout_email");
    return stored.status;
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT checkout_email");
    await client.query("RELEASE SAVEPOINT checkout_email");
    console.warn("Check-out completed without email scheduling. Check the email migration.");
    return "SKIPPED";
  }
}

async function bookingSummary(bookingId: string) {
  const result = await pool.query(
    `SELECT b.booking_reference, sm.full_name, sm.email,
        (SELECT string_agg(DISTINCT r.room_number, ', ' ORDER BY r.room_number)
         FROM check_outs co JOIN allotments a ON a.id = co.allotment_id
         JOIN rooms r ON r.id = a.room_id WHERE co.booking_id = b.id) AS rooms,
        (SELECT to_char(min(ci.check_in_time), 'DD Mon YYYY, HH24:MI')
         FROM check_ins ci WHERE ci.booking_id = b.id) AS arrival,
        (SELECT to_char(max(co.check_out_time), 'DD Mon YYYY, HH24:MI')
         FROM check_outs co WHERE co.booking_id = b.id) AS departure,
        (SELECT coalesce(sum(p.amount),0) FROM payments p WHERE p.booking_id = b.id
         AND upper(p.payment_status) IN ('PAID','PARTIAL','SUCCESS','COMPLETED','RECEIVED')) AS paid
     FROM bookings b JOIN booking_service_members sm ON sm.booking_id = b.id
     WHERE b.id = $1 AND b.booking_status = 'CHECKED_OUT'`, [bookingId]
  );
  return result.rows[0];
}

type Job = {booking_id: string; attempts: number; attach_bill: boolean};

async function claimJob(): Promise<Job | undefined> {
  // A crash after SMTP acceptance cannot be distinguished from a lost reply.
  // Never automatically send a second copy in that case.
  await pool.query(
    `UPDATE checkout_email_queue SET status = 'FAILED', delivery_uncertain = true,
      last_error = 'Delivery interrupted. Check Gmail Sent before retrying.',
      locked_at = NULL, updated_at = now()
     WHERE status = 'PENDING' AND locked_at < now() - interval '10 minutes'`
  );
  const result = await pool.query<Job>(
    `UPDATE checkout_email_queue q SET locked_at = now(), updated_at = now(),
        attempts = attempts + 1, last_error = NULL
     WHERE q.booking_id = (
       SELECT booking_id FROM checkout_email_queue
       WHERE status = 'PENDING' AND locked_at IS NULL AND next_attempt_at <= now()
         AND (NOT attach_bill OR bill_pdf_encrypted IS NOT NULL)
         AND EXISTS (SELECT 1 FROM checkout_email_settings WHERE enabled)
       ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 1
     ) RETURNING booking_id, attempts, attach_bill`
  );
  return result.rows[0];
}

async function finish(job: Job, status: Status, error: string | null = null, uncertain = false) {
  const delay = Math.min(900, 15 * 2 ** Math.min(6, job.attempts - 1));
  await pool.query(
    `UPDATE checkout_email_queue SET status = $3, last_error = $4, delivery_uncertain = $5,
       locked_at = NULL, updated_at = now(), next_attempt_at = now() + $6 * interval '1 second',
       sent_at = CASE WHEN $3 = 'SENT' THEN now() END,
       bill_pdf_encrypted = CASE WHEN $3 IN ('PENDING','FAILED') THEN bill_pdf_encrypted END,
       bill_pdf_iv = CASE WHEN $3 IN ('PENDING','FAILED') THEN bill_pdf_iv END,
       bill_pdf_auth_tag = CASE WHEN $3 IN ('PENDING','FAILED') THEN bill_pdf_auth_tag END
     WHERE booking_id = $1 AND attempts = $2 AND status = 'PENDING' AND locked_at IS NOT NULL`,
    [job.booking_id, job.attempts, status, error, uncertain, delay]
  );
}

export async function deliverNextCheckoutEmail(connect: MailFactory = gmailTransport): Promise<boolean> {
  if (!emailKeyAvailable()) return false;
  const job = await claimJob();
  if (!job) return false;
  const id = job.booking_id;
  let settings, booking, bill, password;
  try {
    settings = await loadMailSettings();
    booking = await bookingSummary(id);
    password = openPassword(settings);
    bill = job.attach_bill ? await getCheckoutBillPdf(id) : null;
    if (job.attach_bill && !bill) throw new Error("Bill unavailable");
  } catch {
    await finish(job, "FAILED", "Check the server email key, booking details and bill PDF.");
    return true;
  }
  if (!settings.enabled) {
    await finish(job, "PENDING", "Automation paused.");
    return false;
  }
  const recipient = booking?.email?.trim();
  if (!isApplicantEmail(recipient)) {
    await finish(job, "SKIPPED", "No valid applicant email.");
    return true;
  }
  const paid = Number(booking.paid).toLocaleString("en-IN", {
    style: "currency", currency: "INR",
  });
  const text = [
    `Dear ${booking.full_name},`,
    "",
    "Your check-out at ESM Rest House, Pune is complete.",
    "",
    `Booking ID: ${id}`,
    `Booking reference: ${booking.booking_reference}`,
    `Room: ${booking.rooms ?? "Not recorded"}`,
    `Check-in: ${booking.arrival} IST`,
    `Check-out: ${booking.departure} IST`,
    `Total amount paid: ${paid}`,
    "",
    "Thank you for staying with us.",
    settings.sender_name,
  ].join("\n");
  let bodyStarted = false;
  try {
    await connect(settings.sender_email, password).sendMail({
      messageId: `<checkout-${id}@gmail.com>`,
      from: { address: settings.sender_email, name: settings.sender_name },
      to: recipient,
      subject: "ESM Rest House | Check-out confirmation",
      // SMTP reads the message body only after accepting the envelope.
      text: Readable.from((function* () { bodyStarted = true; yield text; })()),
      attachments: bill ? [{ ...bill, contentType: "application/pdf" }] : [],
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  } catch (error) {
    const { code, responseCode } = (error ?? {}) as {code?: string; responseCode?: number};
    const uncertain = bodyStarted && !responseCode;
    const permanent = code === "EAUTH" || code === "EENVELOPE" && !responseCode ||
      (responseCode ?? 0) >= 500;
    if (uncertain) {
      await finish(job, "FAILED", "Delivery uncertain. Check Gmail Sent before retrying.", true);
    } else if (permanent) {
      await finish(job, "FAILED", code === "EAUTH"
        ? "Gmail authentication failed. Verify sender settings."
        : "Gmail rejected the message. Check the recipient and sender.");
    } else {
      await finish(job, "PENDING", "Temporary connection or SMTP failure. Automatic retry scheduled.");
    }
    if (code !== "EENVELOPE") await recordConnection(settings, false);
    return false;
  }
  // Persistence failures after acceptance must never enter the normal SMTP retry path.
  await finish(job, "SENT");
  await recordConnection(settings, true);
  return true;
}

let running = false;
let started = false;

export function wakeCheckoutMailer() {
  if (!started || running) return;
  running = true;
  void (async () => {
    try {
      for (let i = 0; i < 20; i++) {
        if (!(await deliverNextCheckoutEmail())) break;
      }
    } catch {
      console.warn("Checkout email worker unavailable. Check server configuration and database.");
    } finally {
      running = false;
    }
  })();
}

export function startCheckoutMailer() {
  if (started || !emailKeyAvailable()) return;
  started = true;
  setInterval(wakeCheckoutMailer, 15_000).unref();
  wakeCheckoutMailer();
}
