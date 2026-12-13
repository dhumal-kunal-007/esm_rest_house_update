import { Router, type Request } from "express";
import { pool } from "../config/db.js";
import {
  emailKeyAvailable, gmailTransport, isApplicantEmail, loadMailSettings, openPassword,
  protectPassword, publicSettings, recordConnection, testMessage, type MailFactory,
  type MailSettings,
} from "../services/checkoutMailer.js";
import { wakeCheckoutMailer } from "../services/checkoutEmailQueue.js";

const validId = (value: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const secureRequest = (req: Request) => {
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
  return req.secure || (local && (req.header("x-forwarded-proto") === "https" ||
    (!req.header("x-forwarded-for") && ["localhost", "127.0.0.1", "[::1]"].includes(req.hostname))));
};
const unavailable = { message: "Email settings are unavailable. Check the central server configuration." };

export function checkoutEmailRouter(connect: MailFactory = gmailTransport) {
  const router = Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!req.authUser) return res.sendStatus(401);
    return next();
  });

  router.get("/status/:bookingId", async (req, res) => {
    if (!["ADMIN", "RECEPTIONIST"].includes(req.authUser!.role)) return res.sendStatus(403);
    if (!validId(req.params.bookingId)) return res.status(400).json({ message: "Invalid booking ID." });
    const result = await pool.query(
      "SELECT status FROM checkout_email_queue WHERE booking_id = $1", [req.params.bookingId]
    );
    return res.json({ status: result.rows[0]?.status ?? null });
  });

  router.use((req, res, next) => {
    if (req.authUser!.role !== "ADMIN") {
      return res.status(403).json({ message: "Administrator access required." });
    }
    return next();
  });

  router.get("/settings", async (_req, res) => {
    const settings = await loadMailSettings();
    return res.json({ settings: publicSettings(settings) });
  });

  router.put("/settings", async (req, res) => {
    const { enabled, sender_name, sender_email, attach_bill, app_password } = req.body ?? {};
    const sender = typeof sender_email === "string" ? sender_email.trim().toLowerCase() : "";
    const name = typeof sender_name === "string" ? sender_name.trim() : "";
    const password = typeof app_password === "string" ? app_password.replace(/ /g, "") : "";
    if (typeof enabled !== "boolean" || typeof attach_bill !== "boolean" ||
        !name || name.length > 80 || /[\r\n\0]/.test(name) ||
        (sender && (!isApplicantEmail(sender) || !/^[a-z0-9.]+@gmail\.com$/.test(sender))) ||
        (password && !/^[a-z0-9]{16}$/i.test(password))) {
      return res.status(400).json({ message: "Check the sender name, Gmail address and 16-character app password." });
    }

    const current = await loadMailSettings();
    const replacing = sender !== current.sender_email || !!password;
    if (replacing && !secureRequest(req)) {
      return res.status(403).json({ message: "Change Gmail credentials over HTTPS or on the server itself." });
    }
    if ((replacing || enabled) && (!sender || (!password && (replacing || !current.password_cipher)))) {
      return res.status(400).json({ message: "Enter the Gmail address and its app password." });
    }
    const verify = replacing || (enabled && (!current.enabled || current.connection_status !== "VERIFIED"));
    if (verify) {
      if (!emailKeyAvailable()) return res.status(503).json(unavailable);
      try {
        await connect(sender, password || openPassword(current)).verify();
      } catch {
        return res.status(422).json({ message: "Gmail verification failed. Check your connection and app password. Existing settings are unchanged." });
      }
    }
    const encrypted = password ? protectPassword(password) : null;
    const changed = await pool.query<MailSettings>(
      `UPDATE checkout_email_settings
       SET enabled = $1, sender_name = $2, sender_email = $3, attach_bill = $4,
           password_cipher = $5, password_iv = $6, password_tag = $7,
           connection_status = CASE WHEN $8 THEN 'VERIFIED' ELSE connection_status END,
           verified_at = CASE WHEN $8 THEN now() ELSE verified_at END,
           updated_by = $9, revision = gen_random_uuid()
       WHERE id = 1 AND revision = $10 RETURNING *`,
      [enabled, name, sender, attach_bill, encrypted?.encryptedContent ?? current.password_cipher,
        encrypted?.iv ?? current.password_iv, encrypted?.authTag ?? current.password_tag,
        verify, req.authUser!.id, current.revision]
    );
    if (!changed.rowCount) return res.status(409).json({ message: "Settings changed. Reload before saving." });
    if (enabled) wakeCheckoutMailer();
    return res.json({ settings: publicSettings(changed.rows[0]), message: "Email notification settings saved." });
  });

  router.post("/test", async (_req, res) => {
    const settings = await loadMailSettings();
    if (!settings.password_cipher) return res.status(400).json({ message: "Save a verified Gmail sender first." });
    if (!emailKeyAvailable()) return res.status(503).json(unavailable);
    try {
      await connect(settings.sender_email, openPassword(settings)).sendMail(testMessage(settings));
    } catch {
      await recordConnection(settings, false);
      return res.status(502).json({ message: "Gmail test failed. Check the connection and saved credentials." });
    }
    await recordConnection(settings, true);
    return res.json({ message: "Test email sent to the saved Gmail address." });
  });

  router.get("/queue", async (_req, res) => {
    const result = await pool.query(
      `SELECT q.booking_id, b.booking_reference, q.status, q.attempts, q.last_error,
              q.delivery_uncertain, q.updated_at
       FROM checkout_email_queue q JOIN bookings b ON b.id = q.booking_id
       ORDER BY (q.status = 'FAILED') DESC, (q.status = 'PENDING') DESC, q.updated_at DESC
       LIMIT 50`
    );
    return res.json({ emails: result.rows });
  });

  router.post("/queue/:bookingId/retry", async (req, res) => {
    if (!validId(req.params.bookingId)) return res.status(400).json({ message: "Invalid booking ID." });
    const result = await pool.query(
      `UPDATE checkout_email_queue SET status = 'PENDING', last_error = NULL,
          delivery_uncertain = false, updated_at = now(), next_attempt_at = now(), locked_at = NULL
       WHERE booking_id = $1 AND status = 'FAILED' AND (NOT delivery_uncertain OR $2)
         AND EXISTS (SELECT 1 FROM checkout_email_settings WHERE enabled)`,
      [req.params.bookingId, req.body?.confirm_unsent === true]
    );
    if (!result.rowCount) return res.status(409).json({
      message: "Retry requires enabled automation and a failed email. Check Gmail Sent first if delivery is uncertain.",
    });
    wakeCheckoutMailer();
    return res.json({ message: "Email queued for retry." });
  });

  // Never return or log SMTP errors, SQL parameters or request bodies.
  router.use((_err: unknown, _req: Request, res: import("express").Response, _next: import("express").NextFunction) =>
    res.status(503).json(unavailable)
  );
  return router;
}

export default checkoutEmailRouter();
