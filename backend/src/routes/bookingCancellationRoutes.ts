import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import { pool } from "../config/db.js";
import {
  encryptBookingDocument,
  getDocumentEncryptionKey,
} from "../services/bookingDocuments.js";
import { calculateCancellationCharge } from "../services/bookingCancellation.js";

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

const money = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

router.get("/eligible", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        b.id AS booking_id,
        b.booking_reference,
        b.booking_type,
        b.check_in_date::TEXT AS check_in_date,
        b.expected_check_out_date::TEXT AS check_out_date,
        b.number_of_guests,
        b.booking_status,
        b.approval_status,
        sm.service_number,
        sm.rank,
        sm.full_name AS booking_person_name,
        sm.mobile_number,
        sm.address AS booking_person_address,
        COALESCE(bp.total_amount, 0)::NUMERIC(12, 2) AS total_amount,
        latest_payment.id AS payment_id,
        COALESCE(latest_payment.amount, 0)::NUMERIC(12, 2) AS amount_paid,
        STRING_AGG(
          DISTINCT CASE
            WHEN bd.bed_number IS NULL THEN r.room_number
            ELSE r.room_number || ' / Bed ' || bd.bed_number
          END,
          ', '
          ORDER BY CASE
            WHEN bd.bed_number IS NULL THEN r.room_number
            ELSE r.room_number || ' / Bed ' || bd.bed_number
          END
        ) FILTER (WHERE r.id IS NOT NULL) AS room_details,
        bc.refund_status,
        bc.refund_amount,
        bc.cancellation_charge
      FROM bookings b
      LEFT JOIN booking_service_members sm ON sm.booking_id = b.id
      LEFT JOIN booking_pricing bp ON bp.booking_id = b.id
      LEFT JOIN LATERAL (
        SELECT p.id, p.amount
        FROM payments p
        WHERE p.booking_id = b.id
          AND UPPER(p.payment_status) IN ('SUCCESS', 'COMPLETED', 'PAID', 'RECEIVED')
        ORDER BY p.payment_date DESC NULLS LAST, p.created_at DESC
        LIMIT 1
      ) latest_payment ON TRUE
      LEFT JOIN booking_acceptances ba ON ba.booking_id = b.id
      LEFT JOIN rooms r ON r.id = ba.room_id
      LEFT JOIN beds bd ON bd.id = ba.bed_id
      LEFT JOIN booking_cancellations bc ON bc.booking_id = b.id
      WHERE b.booking_status NOT IN ('CANCELLED', 'CHECKED_OUT', 'REJECTED')
        AND b.check_in_date >= CURRENT_DATE
        AND NOT EXISTS (
          SELECT 1
          FROM check_ins ci
          INNER JOIN allotments a ON a.id = ci.allotment_id
          WHERE a.booking_id = b.id
        )
      GROUP BY
        b.id, sm.service_number, sm.rank, sm.full_name, sm.mobile_number,
        sm.address, bp.total_amount, latest_payment.id, latest_payment.amount,
        bc.refund_status, bc.refund_amount, bc.cancellation_charge
      ORDER BY b.check_in_date ASC, b.booking_reference ASC
    `);

    return res.json({ success: true, bookings: result.rows });
  } catch (error) {
    console.error("Eligible cancellation booking load error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to load cancellable bookings.",
    });
  }
});

router.post("/", parseCancellationFiles, async (req, res) => {
  const payload = parsePayload(req.body.payload);
  if (!payload) {
    return res.status(400).json({
      success: false,
      message: "Cancellation details are required.",
    });
  }

  const bookingId = String(payload.booking_id || "");
  const reason = String(payload.reason || "").trim();
  const cancelledBy = String(payload.cancelled_by || "");
  const bankDetails = payload.bank_details;
  if (!bookingId || !reason || !cancelledBy) {
    return res.status(400).json({
      success: false,
      message: "booking_id, reason and cancelled_by are required.",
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
    await client.query("BEGIN");
    const bookingResult = await client.query(
      `
      SELECT
        b.id,
        b.booking_reference,
        b.check_in_date,
        b.expected_check_out_date,
        b.booking_status,
        COALESCE(bp.total_amount, 0)::NUMERIC(12, 2) AS total_amount,
        p.id AS payment_id,
        COALESCE(p.amount, 0)::NUMERIC(12, 2) AS amount_paid
      FROM bookings b
      LEFT JOIN booking_pricing bp ON bp.booking_id = b.id
      LEFT JOIN LATERAL (
        SELECT p.id, p.amount
        FROM payments p
        WHERE p.booking_id = b.id
          AND UPPER(p.payment_status) IN ('SUCCESS', 'COMPLETED', 'PAID', 'RECEIVED')
        ORDER BY p.payment_date DESC NULLS LAST, p.created_at DESC
        LIMIT 1
      ) p ON TRUE
      WHERE b.id = $1
        AND b.booking_status NOT IN ('CANCELLED', 'CHECKED_OUT', 'REJECTED')
        AND NOT EXISTS (
          SELECT 1
          FROM check_ins ci
          INNER JOIN allotments a ON a.id = ci.allotment_id
          WHERE a.booking_id = b.id
        )
      FOR UPDATE OF b
      `,
      [bookingId]
    );
    if (bookingResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "This booking cannot be cancelled.",
      });
    }

    const booking = bookingResult.rows[0];
    const checkInAt = new Date(
      `${String(booking.check_in_date).slice(0, 10)}T13:00:00+05:30`
    );
    const hoursUntilCheckIn =
      (checkInAt.getTime() - Date.now()) / 3_600_000;
    const paidAmount = money(booking.amount_paid);
    const totalAmount = money(booking.total_amount);
    const stayDays = Math.max(
      1,
      Math.ceil(
        (new Date(`${String(booking.expected_check_out_date).slice(0, 10)}T12:00:00`)
          .getTime() -
          new Date(`${String(booking.check_in_date).slice(0, 10)}T12:00:00`)
            .getTime()) /
          86_400_000
      )
    );
    const { cancellationCharge, refundAmount } =
      calculateCancellationCharge({
        amountPaid: paidAmount,
        totalAmount,
        stayDays,
        hoursUntilCheckIn,
      });

    const documentKey = getDocumentEncryptionKey();
    const encryptedApplication = encryptBookingDocument(application.buffer, documentKey);
    const encryptedPassbook = encryptBookingDocument(passbook.buffer, documentKey);
    const encryptedBankDetails = encryptBookingDocument(
      Buffer.from(JSON.stringify(bankDetails), "utf8"),
      documentKey
    );

    await client.query(
      `
      INSERT INTO booking_cancellations (
        id, booking_id, payment_id, cancellation_reason,
        amount_paid, cancellation_charge, refund_amount,
        application_document_name, application_document_type,
        application_document_encrypted, application_document_iv,
        application_document_auth_tag,
        passbook_document_name, passbook_document_type,
        passbook_document_encrypted, passbook_document_iv,
        passbook_document_auth_tag,
        bank_details_encrypted, bank_details_iv, bank_details_auth_tag,
        cancelled_by
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17, $18, $19, $20, $21
      )
      ON CONFLICT (booking_id) DO UPDATE SET
        payment_id = EXCLUDED.payment_id,
        cancellation_reason = EXCLUDED.cancellation_reason,
        amount_paid = EXCLUDED.amount_paid,
        cancellation_charge = EXCLUDED.cancellation_charge,
        refund_amount = EXCLUDED.refund_amount,
        refund_status = 'PENDING',
        application_document_name = EXCLUDED.application_document_name,
        application_document_type = EXCLUDED.application_document_type,
        application_document_encrypted = EXCLUDED.application_document_encrypted,
        application_document_iv = EXCLUDED.application_document_iv,
        application_document_auth_tag = EXCLUDED.application_document_auth_tag,
        passbook_document_name = EXCLUDED.passbook_document_name,
        passbook_document_type = EXCLUDED.passbook_document_type,
        passbook_document_encrypted = EXCLUDED.passbook_document_encrypted,
        passbook_document_iv = EXCLUDED.passbook_document_iv,
        passbook_document_auth_tag = EXCLUDED.passbook_document_auth_tag,
        bank_details_encrypted = EXCLUDED.bank_details_encrypted,
        bank_details_iv = EXCLUDED.bank_details_iv,
        bank_details_auth_tag = EXCLUDED.bank_details_auth_tag,
        cancelled_by = EXCLUDED.cancelled_by,
        cancelled_at = CURRENT_TIMESTAMP
      `,
      [
        randomUUID(),
        bookingId,
        booking.payment_id,
        reason,
        paidAmount,
        cancellationCharge,
        refundAmount,
        application.originalname,
        application.mimetype,
        encryptedApplication.encryptedContent,
        encryptedApplication.iv,
        encryptedApplication.authTag,
        passbook.originalname,
        passbook.mimetype,
        encryptedPassbook.encryptedContent,
        encryptedPassbook.iv,
        encryptedPassbook.authTag,
        encryptedBankDetails.encryptedContent,
        encryptedBankDetails.iv,
        encryptedBankDetails.authTag,
        cancelledBy,
      ]
    );

    await client.query(
      "UPDATE bookings SET booking_status = 'CANCELLED' WHERE id = $1",
      [bookingId]
    );
    await client.query(
      "UPDATE allotments SET allotment_status = 'RELEASED', released_at = CURRENT_TIMESTAMP WHERE booking_id = $1 AND allotment_status = 'ALLOTTED'",
      [bookingId]
    );
    await client.query(
      "UPDATE booking_acceptances SET acceptance_status = 'REJECTED' WHERE booking_id = $1",
      [bookingId]
    );

    await client.query("COMMIT");
    return res.status(201).json({
      success: true,
      cancellation: {
        booking_id: bookingId,
        booking_reference: booking.booking_reference,
        amount_paid: paidAmount,
        cancellation_charge: cancellationCharge,
        refund_amount: refundAmount,
        refund_status: "PENDING",
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Booking cancellation error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to cancel the booking.",
    });
  } finally {
    client.release();
  }
});

export default router;
