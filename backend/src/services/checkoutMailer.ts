import nodemailer, { type SendMailOptions } from "nodemailer";
import { pool } from "../config/db.js";
import { decryptBookingDocument, encryptBookingDocument } from "./bookingDocuments.js";

export type MailTransport = {
  verify(): Promise<unknown>;
  sendMail(message: SendMailOptions): Promise<unknown>;
};
export type MailFactory = (user: string, password: string) => MailTransport;

export const gmailTransport: MailFactory = (user, password) =>
  nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    auth: { user, pass: password },
    connectionTimeout: 12_000,
    greetingTimeout: 12_000,
    socketTimeout: 30_000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  });

export function emailKeyAvailable() {
  return /^[0-9a-f]{64}$/i.test(process.env.CHECKOUT_EMAIL_KEY ?? "");
}

function mailKey() {
  if (!emailKeyAvailable()) throw new Error("Email key is not configured.");
  return Buffer.from(process.env.CHECKOUT_EMAIL_KEY!, "hex");
}

export type MailSettings = {
  enabled: boolean;
  sender_name: string;
  sender_email: string;
  attach_bill: boolean;
  password_cipher: Buffer | null;
  password_iv: Buffer | null;
  password_tag: Buffer | null;
  connection_status: "VERIFIED" | "FAILED" | "NOT_CONFIGURED";
  verified_at: Date | null;
  revision: string;
};

export async function loadMailSettings(): Promise<MailSettings> {
  const { rows } = await pool.query<MailSettings>(
    "SELECT * FROM checkout_email_settings WHERE id = 1"
  );
  if (!rows[0]) throw new Error("Email settings are not initialized.");
  return rows[0];
}

// Only explicitly public fields are sent to the admin dashboard.
export function publicSettings(s: MailSettings) {
  return {
    enabled: s.enabled,
    sender_name: s.sender_name,
    sender_email: s.sender_email,
    attach_bill: s.attach_bill,
    has_password: !!s.password_cipher,
    connection_status: s.connection_status,
    verified_at: s.verified_at,
  };
}

export function protectPassword(password: string) {
  return encryptBookingDocument(Buffer.from(password, "utf8"), mailKey());
}

export function openPassword(s: MailSettings) {
  if (!s.password_cipher || !s.password_iv || !s.password_tag) {
    throw new Error("Gmail is not configured.");
  }
  return decryptBookingDocument(s.password_cipher, s.password_iv, s.password_tag, mailKey())
    .toString("utf8");
}

export async function recordConnection(settings: MailSettings, connected: boolean) {
  // An in-flight job for an old sender must not change a new sender's status.
  await pool.query(
    `UPDATE checkout_email_settings
       SET connection_status = CASE WHEN $2 THEN 'VERIFIED' ELSE 'FAILED' END,
           verified_at = CASE WHEN $2 THEN now() ELSE verified_at END
     WHERE id = 1 AND revision = $1`,
    [settings.revision, connected]
  );
}

// Accept one plain mailbox only. Do not let a form value expand into a list of recipients.
export function isApplicantEmail(input: unknown): input is string {
  if (typeof input !== "string" || input.length > 254 || input.includes("..")) return false;
  const [local, domain, extra] = input.split("@");
  if (extra !== undefined || !local || !domain || local.length > 64 ||
      local.startsWith(".") || local.endsWith(".") || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local)) {
    return false;
  }
  const labels = domain.split(".");
  return labels.length >= 2 && labels.every(part =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)
  ) && /^[a-z]{2,63}$/i.test(labels.at(-1)!);
}

export function testMessage(settings: MailSettings): SendMailOptions {
  return {
    from: { name: settings.sender_name, address: settings.sender_email },
    to: settings.sender_email,
    subject: "ESM Rest House | Checkout email test",
    text: "This test confirms that ESM Rest House can send checkout emails from this account.",
  };
}
