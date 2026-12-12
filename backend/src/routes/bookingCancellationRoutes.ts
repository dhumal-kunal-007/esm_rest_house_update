import { Router, type RequestHandler } from "express";
import multer from "multer";
import { pool } from "../config/db.js";
import {
  encryptBookingDocument,
  getDocumentEncryptionKey,
} from "../services/bookingDocuments.js";
import { cancellationCandidates, cancellationHistory, getCancellationQuote } from "../services/cancellationQuote.js";
import { createCancellationRefundMemo } from "../services/cancellationRefundMemo.js";
import { releaseCancelledBooking } from "../services/releaseCancelledBooking.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 2,
    fields: 1,
    parts: 4,
  },
}).fields([
  { name: "application", maxCount: 1 },
  { name: "passbook", maxCount: 1 },
]);

const parseCancellationFiles: RequestHandler = (req, res, next) => {
  upload(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
        success: false,
        message:
          error.code === "LIMIT_FILE_SIZE"
            ? "Each cancellation document must be 5 MB or smaller."
            : "The cancellation upload request is invalid.",
      });
    }
    if (error) return next(error);
    return next();
  });
};

const isSupportedDocument = (file: Express.Multer.File): boolean => {
  if (file.mimetype === "application/pdf") {
    return file.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  if (file.mimetype === "image/jpeg") {
    return file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[2] === 0xff;
  }
  if (file.mimetype === "image/png") {
    return file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  return false;
};

const parsePayload = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
};

const isBookingId = (id: string) =>
  /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);

router.use((req, res, next) => {
  if (!req.authUser || !["RECEPTIONIST", "ADMIN"].includes(req.authUser.role)) {
    return res.status(403).json({ success: false, message: "Cancellation access is required." });
  }
  res.set("Cache-Control", "no-store");
  return next();
});

router.get("/eligible", async (_req, res) => {
  try {
    const bookings = await cancellationCandidates(pool);
    return res.json({ success: true, bookings });
  } catch (error) {
    console.error("Eligible cancellation booking load error:", error);
    return res.status(500).json({ success: false, message: "Unable to load cancellable bookings." });
  }
});

router.get("/history", async (_req, res) => {
  try {
    const cancellations = await cancellationHistory(pool);
    return res.json({ success: true, cancellations });
  } catch (error) {
    console.error("Cancellation history load error:", error);
    return res.status(500).json({ success: false, message: "Unable to load cancellation history." });
  }
});

router.get("/:bookingId/quote", async (req, res) => {
  const { bookingId } = req.params;
  if (!isBookingId(bookingId)) {
    return res.status(400).json({ success: false, message: "Invalid booking ID." });
  }
  try {
    const result = await getCancellationQuote(pool, bookingId);
    if (!result.quote) return res.status(409).json({ success: false, message: result.error });
    return res.json({ success: true, quote: result.quote });
  } catch (error) {
    console.error("Cancellation quote error:", error);
    return res.status(500).json({ success: false, message: "Unable to calculate the cancellation charges." });
  }
});

router.post("/", parseCancellationFiles, async (req, res) => {
  const payload = parsePayload(req.body?.payload);
  if (!payload) {
    return res.status(400).json({
      success: false,
      message: "Cancellation details are required.",
    });
  }

  const bookingId = String(payload.booking_id || "");
  const reason = String(payload.reason || "").trim();
  const cancelledBy = req.authUser!.id;
  const bankDetails = payload.bank_details;
  if (!isBookingId(bookingId) || !reason || !payload.quote_key) {
    return res.status(400).json({
      success: false,
      message: "Select a booking, review its cancellation charges and enter a reason.",
    });
  }
  if (!bankDetails || typeof bankDetails !== "object" || Array.isArray(bankDetails)) {
    return res.status(400).json({
      success: false,
      message: "Refund bank details are required.",
    });
  }

  const files = req.files as
    | Record<string, Express.Multer.File[]>
    | undefined;
  const application = files?.application?.[0];
  const passbook = files?.passbook?.[0];
  if (!application || !passbook) {
    return res.status(400).json({
      success: false,
      message: "Cancellation application and passbook documents are required.",
    });
  }
  if (!isSupportedDocument(application) || !isSupportedDocument(passbook)) {
    return res.status(400).json({
      success: false,
      message: "Cancellation documents must be PDF, JPG or PNG files.",
    });
  }

  const client = await pool.connect();
  try {
    const documentKey = getDocumentEncryptionKey();
    const encryptedApplication = encryptBookingDocument(application.buffer, documentKey);
    const encryptedPassbook = encryptBookingDocument(passbook.buffer, documentKey);
    const encryptedBankDetails = encryptBookingDocument(
      Buffer.from(JSON.stringify(bankDetails), "utf8"),
      documentKey
    );

    await client.query("BEGIN");
    // Serialize with payments, check-in, refund calculation and other cancellations.
    // Re-read receipts and the clock in a separate statement after acquiring the lock.
    await client.query("SELECT id FROM bookings WHERE id = $1 FOR UPDATE", [bookingId]);
    const { booking, quote, error } = await getCancellationQuote(client, bookingId);
    if (!quote || quote.quote_key !== payload.quote_key) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: error ?? "The cancellation details changed. Review them and confirm again.",
        quote,
      });
    }

    const memo = quote.refund_amount > 0
      ? await createCancellationRefundMemo(client, {
          bookingId,
          paymentId: booking.payment_id,
          amountPaid: quote.amount_paid,
          cancellationCharge: quote.cancellation_charge,
          refundAmount: quote.refund_amount,
          cancellationRule: quote.cancellation_rule,
          reason,
          cancelledBy,
          cancelledAt: quote.cancelled_at,
        })
      : null;

    await client.query(
      `
      INSERT INTO booking_cancellations (
        booking_id, payment_id, payment_ids, cancellation_reason, cancelled_by,
        scheduled_check_in_at, cancelled_at, booking_person_name, room_details,
        total_amount, amount_paid, one_day_charge, rule_code, cancellation_rule,
        cancellation_charge, refund_amount, refund_status, refund_id,
        application_document_name, application_document_type,
        application_document_encrypted, application_document_iv, application_document_auth_tag,
        passbook_document_name, passbook_document_type,
        passbook_document_encrypted, passbook_document_iv, passbook_document_auth_tag,
        bank_details_encrypted, bank_details_iv, bank_details_auth_tag
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
        $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31
      )
      `,
      [
        bookingId, booking.payment_id, booking.payment_ids, reason, cancelledBy,
        quote.scheduled_check_in_at, quote.cancelled_at, quote.booking_person_name, quote.room_details,
        quote.total_amount, quote.amount_paid, quote.one_day_charge, quote.rule_code, quote.cancellation_rule,
        quote.cancellation_charge, quote.refund_amount, memo ? "PENDING" : "NOT_REQUIRED", memo?.refundId,
        application.originalname, application.mimetype,
        encryptedApplication.encryptedContent, encryptedApplication.iv, encryptedApplication.authTag,
        passbook.originalname, passbook.mimetype,
        encryptedPassbook.encryptedContent, encryptedPassbook.iv, encryptedPassbook.authTag,
        encryptedBankDetails.encryptedContent, encryptedBankDetails.iv, encryptedBankDetails.authTag,
      ]
    );

    await client.query(
      `UPDATE bookings SET booking_status = 'CANCELLED', acceptance_status = 'REJECTED',
       updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [bookingId]
    );
    await releaseCancelledBooking(client, bookingId, quote.cancelled_at);
    const [cancellation] = await cancellationHistory(client, bookingId);
    await client.query("COMMIT");
    return res.status(201).json({ success: true, cancellation });
  } catch (error) {
    await client.query("ROLLBACK");
    if ((error as { code?: string }).code === "23505") {
      return res.status(409).json({ success: false, message: "A cancellation or refund already exists." });
    }
    console.error("Booking cancellation error:", error);
    return res.status(500).json({ success: false, message: "Unable to cancel the booking." });
  } finally {
    client.release();
  }
});

export default router;
