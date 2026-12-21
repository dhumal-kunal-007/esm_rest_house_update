import { Router, Request, Response, type RequestHandler } from "express";
import multer from "multer";
import { pool } from "../config/db.js";
import { isFinalBookingReference } from "../services/bookingReference.js";
import {
  decryptBookingDocument,
  encryptBookingDocument,
  getDocumentEncryptionKey,
} from "../services/bookingDocuments.js";
import {
  calculatePreCheckoutRefund,
  createPreCheckoutMemoNumber,
  isSupportedPassbookDocument,
  validatePreCheckoutRefundInput,
} from "../services/preCheckoutRefund.js";

const router = Router();
const preCheckoutPassbookUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 1, parts: 3 },
}).single("passbook");

const parsePreCheckoutUpload: RequestHandler = (req, res, next) => {
  preCheckoutPassbookUpload(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
        success: false,
        message: error.code === "LIMIT_FILE_SIZE"
          ? "The passbook file must be 5 MB or smaller."
          : "The refund upload request is invalid.",
      });
    }
    if (error) return next(error);
    return next();
  });
};

const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const isRefundManager = (req: Request): boolean =>
  ["ADMIN", "RECEPTIONIST"].includes(String(req.authUser?.role ?? "").toUpperCase());

router.get("/log", async (req: Request, res: Response) => {
  if (!isRefundManager(req)) {
    return res.status(403).json({ success: false, message: "Refund access is not allowed." });
  }
  try {
    const result = await pool.query(
      `
      SELECT
        refund.id,
        booking.booking_reference,
        COALESCE(NULLIF(member.full_name, ''), cancellation.booking_person_name, '') AS booking_person_name,
        CASE WHEN cancellation.id IS NOT NULL THEN 'CANCELLATION' ELSE 'REFUND' END AS entry_type,
        COALESCE(accommodation.accommodation_type,
          CASE WHEN cancellation.room_details ILIKE '%DM%' OR cancellation.room_details ILIKE '%bed%'
            THEN 'DM' ELSE 'ROOM' END) AS accommodation_type,
        COALESCE(accommodation.accommodation_details, cancellation.room_details, 'Not recorded') AS accommodation_details,
        COALESCE(accommodation.guest_names, '') AS guest_names,
        refund.original_amount,
        refund.deduction_amount,
        refund.refund_amount,
        COALESCE(cancellation.cancellation_reason, refund.refund_reason) AS refund_reason,
        CASE
          WHEN cancellation.id IS NULL THEN refund.refund_status
          WHEN UPPER(refund.refund_status) = 'PROCESSED' THEN 'PROCESSED'
          WHEN UPPER(refund.refund_status) = 'CANCELLED' THEN 'FAILED'
          ELSE cancellation.refund_status
        END AS refund_status,
        COALESCE(refund.processed_at, cancellation.cancelled_at) AS entry_date,
        memo.memo_number
      FROM refunds refund
      INNER JOIN bookings booking ON booking.id = refund.booking_id
      LEFT JOIN booking_service_members member ON member.booking_id = booking.id
      LEFT JOIN booking_cancellations cancellation ON cancellation.refund_id = refund.id
      LEFT JOIN LATERAL (
        SELECT
          CASE WHEN COUNT(*) = 0 THEN NULL
            WHEN BOOL_OR(
              allocation.bed_id IS NOT NULL OR UPPER(COALESCE(category.category_name, '')) IN ('DM', 'DORMITORY', 'HALL')
            ) THEN 'DM' ELSE 'ROOM' END AS accommodation_type,
          STRING_AGG(DISTINCT CASE
            WHEN allocation.bed_id IS NOT NULL OR UPPER(COALESCE(category.category_name, '')) IN ('DM', 'DORMITORY', 'HALL')
              THEN CONCAT('DM ', room.room_number, CASE WHEN bed.bed_number IS NULL THEN '' ELSE CONCAT(' · Bed ', bed.bed_number) END)
            ELSE CONCAT('Room ', room.room_number)
          END, ', ') AS accommodation_details,
          STRING_AGG(DISTINCT guest.guest_name, ', ') AS guest_names
        FROM allotments allocation
        INNER JOIN rooms room ON room.id = allocation.room_id
        LEFT JOIN room_categories category ON category.id = room.category_id
        LEFT JOIN beds bed ON bed.id = allocation.bed_id
        LEFT JOIN guests guest ON guest.id = allocation.guest_id
        WHERE allocation.booking_id = booking.id
      ) accommodation ON TRUE
      LEFT JOIN LATERAL (
        SELECT memo_number
        FROM refund_memos
        WHERE refund_id = refund.id
        ORDER BY created_at DESC
        LIMIT 1
      ) memo ON TRUE
      WHERE (
        (UPPER(refund.refund_status) = 'PROCESSED'
          AND refund.processed_at IS NOT NULL
          AND memo.memo_number IS NOT NULL)
        OR (cancellation.id IS NOT NULL AND cancellation.refund_amount > 0)
      )
      ORDER BY COALESCE(refund.processed_at, cancellation.cancelled_at) DESC, refund.id
      `,
    );
    return res.json({ success: true, refunds: result.rows });
  } catch (error) {
    console.error("Get processed refund log error:", error);
    return res.status(500).json({ success: false, message: "Unable to load processed refund log." });
  }
});

const parseRefundPayload = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
};

router.get("/pre-checkout/booking/:bookingId", async (req: Request, res: Response) => {
  if (!isRefundManager(req)) {
    return res.status(403).json({ success: false, message: "Refund access is not allowed." });
  }
  const bookingId = String(req.params.bookingId ?? "");
  if (!isUuid(bookingId)) {
    return res.status(400).json({ success: false, message: "A valid booking ID is required." });
  }
  try {
    const result = await pool.query(
      `
      SELECT refund.id, refund.booking_id, refund.payment_id,
             refund.original_amount, refund.deduction_amount, refund.refund_amount,
             refund.refund_reason, refund.refund_status, refund.remarks,
             refund.bank_details_encrypted, refund.bank_details_iv, refund.bank_details_auth_tag,
             refund.passbook_document_name, booking.booking_date::text AS booking_date,
             memo.memo_number, memo.memo_date::text AS memo_date, memo.created_at AS memo_created_at
      FROM refunds refund
      INNER JOIN bookings booking ON booking.id = refund.booking_id
      INNER JOIN refund_memos memo ON memo.refund_id = refund.id
      WHERE refund.booking_id = $1
        AND refund.refund_workflow = 'PRE_CHECKOUT'
        AND refund.refund_status <> 'CANCELLED'
      ORDER BY memo.created_at DESC
      LIMIT 1
      `,
      [bookingId],
    );
    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ success: false, message: "No saved pre-checkout refund memo exists." });
    }
    const bankDetails = JSON.parse(
      decryptBookingDocument(
        Buffer.from(row.bank_details_encrypted),
        Buffer.from(row.bank_details_iv),
        Buffer.from(row.bank_details_auth_tag),
        getDocumentEncryptionKey(),
      ).toString("utf8"),
    ) as Record<string, unknown>;
    return res.json({
      success: true,
      refund: {
        id: row.id,
        original_amount: row.original_amount,
        deduction_amount: row.deduction_amount,
        refund_amount: row.refund_amount,
        refund_reason: row.refund_reason,
        refund_status: row.refund_status,
        remarks: row.remarks,
        passbook_document_name: row.passbook_document_name,
      },
      refund_memo: {
        memo_number: row.memo_number,
        memo_date: row.memo_date,
        created_at: row.memo_created_at,
      },
      booking: { booking_date: row.booking_date },
      bank_details: bankDetails,
    });
  } catch (error) {
    console.error("Pre-checkout refund memo lookup error:", error);
    return res.status(500).json({ success: false, message: "Unable to load the saved refund memo." });
  }
});

router.post("/pre-checkout", parsePreCheckoutUpload, async (req: Request, res: Response) => {
  if (!isRefundManager(req)) {
    return res.status(403).json({ success: false, message: "Refund access is not allowed." });
  }
  const payload = parseRefundPayload(req.body?.payload);
  if (!payload) {
    return res.status(400).json({ success: false, message: "Refund details are required." });
  }
  const bookingId = String(payload.booking_id ?? "");
  const paymentId = String(payload.payment_id ?? "");
  if (!isUuid(bookingId) || !isUuid(paymentId)) {
    return res.status(400).json({ success: false, message: "A valid booking and payment are required." });
  }
  const passbook = req.file;
  const validationErrors = validatePreCheckoutRefundInput({
    originalAmount: payload.original_amount,
    refundAmount: payload.refund_amount,
    reason: payload.reason,
    bankDetails: payload.bank_details,
    confirmAccountNumber: payload.confirm_account_number,
    passbookProvided: Boolean(passbook),
  });
  if (validationErrors.length) {
    return res.status(400).json({ success: false, message: validationErrors[0], errors: validationErrors });
  }
  if (!passbook || !isSupportedPassbookDocument(passbook.mimetype, passbook.buffer)) {
    return res.status(400).json({
      success: false,
      message: "Passbook must be a valid PDF, JPG or PNG file.",
    });
  }
  const bankDetails = payload.bank_details as Record<string, unknown>;
  const normalizedBankDetails = {
    accountHolder: String(bankDetails.accountHolder).trim(),
    bankName: String(bankDetails.bankName).trim(),
    branch: String(bankDetails.branch).trim(),
    accountNumber: String(bankDetails.accountNumber).trim(),
    ifsc: String(bankDetails.ifsc).trim().toUpperCase(),
  };
  const refundAmounts = calculatePreCheckoutRefund(
    payload.original_amount,
    payload.refund_amount,
  );
  if (!refundAmounts) {
    return res.status(400).json({
      success: false,
      message: "Enter a refund amount greater than zero and no more than the original payment.",
    });
  }
  const reason = String(payload.reason).trim();
  const remarks = typeof payload.remarks === "string" ? payload.remarks.trim() : "";
  if (reason.length > 500 || remarks.length > 2000) {
    return res.status(400).json({ success: false, message: "Refund reason or remarks are too long." });
  }

  const client = await pool.connect();
  try {
    const documentKey = getDocumentEncryptionKey();
    const encryptedBankDetails = encryptBookingDocument(
      Buffer.from(JSON.stringify(normalizedBankDetails), "utf8"),
      documentKey,
    );
    const encryptedPassbook = encryptBookingDocument(passbook.buffer, documentKey);
    await client.query("BEGIN");

    const bookingResult = await client.query(
      `
      SELECT booking.id, booking.booking_reference, booking.booking_status,
             booking.booking_date::text AS booking_date,
             booking.check_in_date::text AS check_in_date,
             booking.expected_check_out_date::text AS expected_check_out_date,
             COALESCE(member.full_name, '') AS booking_person_name,
             EXISTS (
               SELECT 1
               FROM allotments allotment
               INNER JOIN check_ins checkin ON checkin.allotment_id = allotment.id
               WHERE allotment.booking_id = booking.id
                 AND allotment.allotment_status = 'ALLOTTED'
                 AND NOT EXISTS (
                   SELECT 1 FROM check_outs checkout
                   WHERE checkout.allotment_id = allotment.id
                 )
             ) AS has_active_checkin
      FROM bookings booking
      LEFT JOIN booking_service_members member ON member.booking_id = booking.id
      WHERE booking.id = $1
      FOR UPDATE OF booking
      `,
      [bookingId],
    );
    const booking = bookingResult.rows[0];
    if (!booking) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Booking not found." });
    }
    if (
      ["CANCELLED", "REJECTED", "CHECKED_OUT"].includes(String(booking.booking_status ?? "").toUpperCase()) ||
      !booking.has_active_checkin
    ) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "A pre-checkout refund requires a booking with an active checked-in stay.",
      });
    }

    const paymentResult = await client.query(
      `
      SELECT id, booking_id, amount, payment_status
      FROM payments
      WHERE id = $1 AND booking_id = $2
      FOR UPDATE
      `,
      [paymentId, bookingId],
    );
    const payment = paymentResult.rows[0];
    if (!payment) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Payment not found for this booking." });
    }
    const successfulStatuses = ["SUCCESS", "COMPLETED", "PAID", "RECEIVED"];
    if (!successfulStatuses.includes(String(payment.payment_status).toUpperCase())) {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "Only a successful payment can be refunded." });
    }
    if (Number(payment.amount) !== refundAmounts.originalAmount) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "The original payment amount changed. Reload the refund form and try again.",
      });
    }

    const duplicate = await client.query(
      `
      SELECT id FROM refunds
      WHERE booking_id = $1 AND payment_id = $2
        AND refund_status <> 'CANCELLED'
      LIMIT 1
      `,
      [bookingId, paymentId],
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "A refund already exists for this payment." });
    }

    const refundResult = await client.query(
      `
      INSERT INTO refunds (
        booking_id, payment_id, original_amount, used_amount, deduction_amount,
        refund_amount, refund_reason, refund_status, calculated_by, remarks,
        refund_workflow, bank_details_encrypted, bank_details_iv, bank_details_auth_tag,
        passbook_document_name, passbook_document_type, passbook_document_encrypted,
        passbook_document_iv, passbook_document_auth_tag
      )
      VALUES (
        $1, $2, $3, 0, $4, $5, $6, 'APPROVED', $7, $8, 'PRE_CHECKOUT',
        $9, $10, $11, $12, $13, $14, $15, $16
      )
      RETURNING id, booking_id, payment_id, original_amount, deduction_amount,
                refund_amount, refund_reason, refund_status, calculated_at
      `,
      [
        bookingId, paymentId, refundAmounts.originalAmount,
        refundAmounts.deductionAmount, refundAmounts.refundAmount, reason,
        req.authUser!.id, remarks || null,
        encryptedBankDetails.encryptedContent, encryptedBankDetails.iv, encryptedBankDetails.authTag,
        passbook.originalname, passbook.mimetype,
        encryptedPassbook.encryptedContent, encryptedPassbook.iv, encryptedPassbook.authTag,
      ],
    );
    const refund = refundResult.rows[0];
    const memoNumber = isFinalBookingReference(booking.booking_reference)
      ? `RM_${booking.booking_reference}`
      : createPreCheckoutMemoNumber(bookingId, refund.id, new Date());
    const memoResult = await client.query(
      `
      INSERT INTO refund_memos (refund_id, memo_number, memo_date, amount, generated_by, remarks)
      VALUES ($1, $2, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date, $3, $4, $5)
      RETURNING id, refund_id, memo_number, memo_date::text AS memo_date, amount, generated_by, created_at
      `,
      [refund.id, memoNumber, refundAmounts.refundAmount, req.authUser!.id, remarks || reason],
    );
    await client.query("COMMIT");
    return res.status(201).json({
      success: true,
      refund,
      refund_memo: memoResult.rows[0],
      booking: {
        booking_reference: booking.booking_reference,
        booking_date: booking.booking_date,
        check_in_date: booking.check_in_date,
        expected_check_out_date: booking.expected_check_out_date,
        booking_person_name: booking.booking_person_name,
      },
      passbook_attachment_reference: passbook.originalname,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if ((error as { code?: string }).code === "23505") {
      return res.status(409).json({ success: false, message: "A refund already exists for this payment." });
    }
    console.error("Pre-checkout refund memo save error:", error);
    return res.status(500).json({ success: false, message: "Unable to save the pre-checkout refund memo." });
  } finally {
    client.release();
  }
});

router.post("/:refundId/process", async (req: Request, res: Response) => {
  if (!isRefundManager(req)) {
    return res.status(403).json({ success: false, message: "Refund access is not allowed." });
  }
  const refundId = String(req.params.refundId ?? "");
  if (!isUuid(refundId)) {
    return res.status(400).json({ success: false, message: "A valid refund ID is required." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const bookingResult = await client.query(
      `SELECT booking.id FROM bookings booking
       JOIN refunds refund ON refund.booking_id = booking.id
       WHERE refund.id = $1 FOR UPDATE OF booking`,
      [refundId],
    );
    if (!bookingResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Refund not found." });
    }
    const refundResult = await client.query(
      `SELECT id, refund_workflow, refund_status FROM refunds WHERE id = $1 FOR UPDATE`,
      [refundId],
    );
    const refund = refundResult.rows[0];
    if (refund.refund_workflow !== "PRE_CHECKOUT") {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "Only a pre-checkout refund can be confirmed here." });
    }
    if (refund.refund_status === "PROCESSED") {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "This refund has already been processed." });
    }
    if (refund.refund_status !== "APPROVED") {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "Save the refund memo before processing the refund." });
    }
    const memoResult = await client.query(
      "SELECT 1 FROM refund_memos WHERE refund_id = $1 LIMIT 1",
      [refundId],
    );
    if (!memoResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "A saved refund memo is required before processing." });
    }
    const result = await client.query(
      `
      UPDATE refunds
      SET refund_status = 'PROCESSED',
          processed_at = CURRENT_TIMESTAMP,
          processed_by = $2
      WHERE id = $1 AND refund_status = 'APPROVED'
      RETURNING id, booking_id, payment_id, refund_amount, deduction_amount,
                refund_status, processed_at, processed_by
      `,
      [refundId, req.authUser!.id],
    );
    await client.query("COMMIT");
    return res.json({ success: true, refund: result.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Pre-checkout refund processing error:", error);
    return res.status(500).json({ success: false, message: "Unable to process the refund." });
  } finally {
    client.release();
  }
});

/**
 * POST /api/refunds/calculate
 *
 * Creates or updates a refund calculation for a booking/payment.
 *
 * Body:
 * {
 *   booking_id: string,
 *   payment_id: string,
 *   original_amount: number,
 *   used_amount?: number,
 *   deduction_amount?: number,
 *   refund_reason?: string,
 *   calculated_by: string,
 *   remarks?: string
 * }
 */
router.post(
  "/calculate",
  async (req: Request, res: Response) => {
    const client = await pool.connect();

    try {
      const {
        booking_id,
        payment_id,
        original_amount,
        used_amount = 0,
        deduction_amount = 0,
        refund_reason = null,
        calculated_by,
        remarks = null,
      } = req.body;

      // ----------------------------------------------------
      // VALIDATION
      // ----------------------------------------------------

      if (
        !booking_id ||
        !payment_id ||
        original_amount === undefined ||
        original_amount === null ||
        !calculated_by
      ) {
        return res.status(400).json({
          success: false,
          message:
            "booking_id, payment_id, original_amount and calculated_by are required.",
        });
      }

      const originalAmount = Number(original_amount);
      const usedAmount = Number(used_amount);
      const deductionAmount = Number(deduction_amount);

      if (
        !Number.isFinite(originalAmount) ||
        originalAmount < 0
      ) {
        return res.status(400).json({
          success: false,
          message:
            "original_amount must be a valid non-negative number.",
        });
      }

      if (
        !Number.isFinite(usedAmount) ||
        usedAmount < 0
      ) {
        return res.status(400).json({
          success: false,
          message:
            "used_amount must be a valid non-negative number.",
        });
      }

      if (
        !Number.isFinite(deductionAmount) ||
        deductionAmount < 0
      ) {
        return res.status(400).json({
          success: false,
          message:
            "deduction_amount must be a valid non-negative number.",
        });
      }

      if (
        usedAmount + deductionAmount >
        originalAmount
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Used amount plus deduction amount cannot exceed original amount.",
        });
      }

      const refundAmount =
        originalAmount -
        usedAmount -
        deductionAmount;

      await client.query("BEGIN");

      // ----------------------------------------------------
      // VERIFY BOOKING
      // ----------------------------------------------------

      const bookingResult = await client.query(
        `
        SELECT
          id,
          booking_reference,
          booking_status,
          approval_status
        FROM bookings
        WHERE id = $1
        FOR UPDATE
        `,
        [booking_id]
      );

      if (bookingResult.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          success: false,
          message: "Booking not found.",
        });
      }

      // Cancellation uses the same booking lock and calculates its own refund.
      if (bookingResult.rows[0].booking_status === "CANCELLED") {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message: "A cancelled booking cannot be recalculated through checkout.",
        });
      }

      // ----------------------------------------------------
      // VERIFY PAYMENT
      // ----------------------------------------------------

      const paymentResult = await client.query(
        `
        SELECT
          id,
          booking_id,
          amount,
          payment_status,
          payment_method,
          transaction_number
        FROM payments
        WHERE id = $1
          AND booking_id = $2
        LIMIT 1
        `,
        [payment_id, booking_id]
      );

      if (paymentResult.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          success: false,
          message:
            "Payment not found for the specified booking.",
        });
      }

      const payment = paymentResult.rows[0];

      // ----------------------------------------------------
      // PREVENT REFUND AGAINST AN UNPAID PAYMENT
      // ----------------------------------------------------

      const paymentStatus =
        String(
          payment.payment_status || ""
        ).toUpperCase();

      const successfulStatuses = [
        "SUCCESS",
        "COMPLETED",
        "PAID",
        "RECEIVED",
      ];

      if (
        !successfulStatuses.includes(
          paymentStatus
        )
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message:
            "Refund can only be calculated against a successful payment.",
          payment_status:
            payment.payment_status,
        });
      }

      // ----------------------------------------------------
      // VERIFY ORIGINAL AMOUNT
      // ----------------------------------------------------

      const paymentAmount = Number(
        payment.amount
      );

      if (
        Number.isFinite(paymentAmount) &&
        originalAmount > paymentAmount
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message:
            "Original refund amount cannot exceed the payment amount.",
          payment_amount: paymentAmount,
          original_amount: originalAmount,
        });
      }

      // ----------------------------------------------------
      // CHECK EXISTING REFUND
      // ----------------------------------------------------

      const existingRefundResult =
        await client.query(
          `
          SELECT
            id,
            booking_id,
            payment_id,
            original_amount,
            used_amount,
            deduction_amount,
            refund_amount,
            refund_reason,
            refund_status,
            calculated_by,
            calculated_at,
            processed_at,
            remarks,
            EXISTS (
              SELECT 1 FROM refund_memos m WHERE m.refund_id = refunds.id
            ) AS has_memo
          FROM refunds
          WHERE booking_id = $1
            AND payment_id = $2
          ORDER BY calculated_at DESC
          LIMIT 1
          FOR UPDATE
          `,
          [booking_id, payment_id]
        );

      let refund;

      if (
        existingRefundResult.rows.length > 0
      ) {
        // --------------------------------------------------
        // UPDATE EXISTING CALCULATION
        // --------------------------------------------------

        const existing = existingRefundResult.rows[0];
        if (existing.refund_status !== "CALCULATED" || existing.has_memo) {
          await client.query("ROLLBACK");
          return res.status(409).json({
            success: false,
            message: "This refund is no longer editable.",
          });
        }
        const refundId = existing.id;

        const updateResult =
          await client.query(
            `
            UPDATE refunds
            SET
              original_amount = $1,
              used_amount = $2,
              deduction_amount = $3,
              refund_amount = $4,
              refund_reason = $5,
              refund_status = 'CALCULATED',
              calculated_by = $6,
              calculated_at = CURRENT_TIMESTAMP,
              processed_at = NULL,
              remarks = $7
            WHERE id = $8
            RETURNING
              id,
              booking_id,
              payment_id,
              original_amount,
              used_amount,
              deduction_amount,
              refund_amount,
              refund_reason,
              refund_status,
              calculated_by,
              calculated_at,
              processed_at,
              remarks
            `,
            [
              originalAmount,
              usedAmount,
              deductionAmount,
              refundAmount,
              refund_reason,
              calculated_by,
              remarks,
              refundId,
            ]
          );

        refund =
          updateResult.rows[0];
      } else {
        // --------------------------------------------------
        // CREATE NEW CALCULATION
        // --------------------------------------------------

        const insertResult =
          await client.query(
            `
            INSERT INTO refunds (
              booking_id,
              payment_id,
              original_amount,
              used_amount,
              deduction_amount,
              refund_amount,
              refund_reason,
              refund_status,
              calculated_by,
              remarks
            )
            VALUES (
              $1,
              $2,
              $3,
              $4,
              $5,
              $6,
              $7,
              'CALCULATED',
              $8,
              $9
            )
            RETURNING
              id,
              booking_id,
              payment_id,
              original_amount,
              used_amount,
              deduction_amount,
              refund_amount,
              refund_reason,
              refund_status,
              calculated_by,
              calculated_at,
              processed_at,
              remarks
            `,
            [
              booking_id,
              payment_id,
              originalAmount,
              usedAmount,
              deductionAmount,
              refundAmount,
              refund_reason,
              calculated_by,
              remarks,
            ]
          );

        refund =
          insertResult.rows[0];
      }

      await client.query("COMMIT");

      return res.status(200).json({
        success: true,
        message:
          "Refund calculation saved successfully.",
        refund,
        calculation: {
          original_amount:
            originalAmount,
          used_amount:
            usedAmount,
          deduction_amount:
            deductionAmount,
          refund_amount:
            refundAmount,
        },
        next_stage:
          "REFUND_MEMO",
      });
    } catch (error: any) {
      await client.query("ROLLBACK");

      console.error(
        "Refund calculation error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to calculate refund.",
        error:
          error?.message ||
          "Unknown server error.",
      });
    } finally {
      client.release();
    }
  }
);

/**
 * GET /api/refunds/booking/:bookingId
 *
 * Gets the latest refund calculation
 * for a booking.
 */
router.get(
  "/booking/:bookingId",
  async (
    req: Request,
    res: Response
  ) => {
    try {
      const bookingId = String(
        req.params.bookingId
      );

      const result = await pool.query(
        `
        SELECT
          r.id,
          r.booking_id,
          r.payment_id,
          r.original_amount,
          r.used_amount,
          r.deduction_amount,
          r.refund_amount,
          r.refund_reason,
          r.refund_status,
          r.refund_workflow,
          r.calculated_by,
          r.calculated_at,
          r.processed_at,
          r.remarks,
          p.amount AS payment_amount,
          p.payment_method,
          p.payment_status
        FROM refunds r
        LEFT JOIN payments p
          ON p.id = r.payment_id
        WHERE r.booking_id = $1
        ORDER BY r.calculated_at DESC
        `,
        [bookingId]
      );

      return res.status(200).json({
        success: true,
        refunds: result.rows,
      });
    } catch (error: any) {
      console.error(
        "Get refunds error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to fetch refunds.",
        error:
          error?.message ||
          "Unknown server error.",
      });
    }
  }
);

/**
 * POST /api/refunds/:refundId/memo
 *
 * Creates a refund memo for an existing
 * calculated refund.
 *
 * Body:
 * {
 *   memo_number: string,
 *   amount: number,
 *   generated_by: string,
 *   memo_date?: string,
 *   remarks?: string
 * }
 */
router.post(
  "/:refundId/memo",
  async (
    req: Request,
    res: Response
  ) => {
    const client = await pool.connect();

    try {
      const refundId = String(
        req.params.refundId
      );

      const {
        memo_number: requestedMemoNumber,
        amount,
        generated_by,
        memo_date,
        remarks = null,
      } = req.body;

      if (
        !requestedMemoNumber ||
        amount === undefined ||
        amount === null ||
        !generated_by
      ) {
        return res.status(400).json({
          success: false,
          message:
            "memo_number, amount and generated_by are required.",
        });
      }

      const memoAmount =
        Number(amount);

      if (
        !Number.isFinite(
          memoAmount
        ) ||
        memoAmount < 0
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Memo amount must be a valid non-negative number.",
        });
      }

      await client.query("BEGIN");

      // ----------------------------------------------------
      // GET REFUND
      // ----------------------------------------------------

      // Always take the booking lock before the refund lock, as in /calculate.
      const booking = await client.query(
        `SELECT booking_status, booking_reference FROM bookings
         WHERE id = (SELECT booking_id FROM refunds WHERE id = $1)
         FOR UPDATE`,
        [refundId]
      );
      if (booking.rows[0]?.booking_status === "CANCELLED") {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message: "Use the saved cancellation record to reprint the refund memo.",
        });
      }
      const reference = booking.rows[0]?.booking_reference;
      const usesBookingReference = isFinalBookingReference(reference);
      const memo_number = usesBookingReference ? `RM_${reference}` : requestedMemoNumber;

      const refundResult =
        await client.query(
          `
          SELECT
            id,
            booking_id,
            payment_id,
            original_amount,
            used_amount,
            deduction_amount,
            refund_amount,
            refund_reason,
            refund_status
          FROM refunds
          WHERE id = $1
          FOR UPDATE
          `,
          [refundId]
        );

      if (
        refundResult.rows.length === 0
      ) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          success: false,
          message:
            "Refund calculation not found.",
        });
      }

      const refund =
        refundResult.rows[0];

      // ----------------------------------------------------
      // REFUND MUST BE CALCULATED
      // ----------------------------------------------------

      if (
        String(
          refund.refund_status
        ).toUpperCase() !==
        "CALCULATED"
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message:
            "Only a CALCULATED refund can generate a refund memo.",
          refund_status:
            refund.refund_status,
        });
      }

      const calculatedRefund =
        Number(
          refund.refund_amount
        );

      // ----------------------------------------------------
      // MEMO AMOUNT VALIDATION
      // ----------------------------------------------------

      if (
        memoAmount >
        calculatedRefund
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message:
            "Refund memo amount cannot exceed calculated refund amount.",
          calculated_refund:
            calculatedRefund,
          memo_amount:
            memoAmount,
        });
      }

      // ----------------------------------------------------
      // PREVENT DUPLICATE MEMOS, INCLUDING A NEW NUMBER FOR THE SAME REFUND
      // ----------------------------------------------------

      const duplicateMemoResult =
        await client.query(
          `
          SELECT id
          FROM refund_memos
          WHERE (NOT $3::boolean AND memo_number = $1) OR refund_id = $2
          LIMIT 1
          `,
          [memo_number, refundId, usesBookingReference]
        );

      if (
        duplicateMemoResult.rows.length > 0
      ) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          success: false,
          message:
            "A memo already exists for this number or refund.",
        });
      }

      // ----------------------------------------------------
      // CREATE REFUND MEMO
      // ----------------------------------------------------

      const memoResult =
        await client.query(
          `
          INSERT INTO refund_memos (
            refund_id,
            memo_number,
            memo_date,
            amount,
            generated_by,
            remarks
          )
          VALUES (
            $1,
            $2,
            COALESCE($3::date, CURRENT_DATE),
            $4,
            $5,
            $6
          )
          RETURNING
            id,
            refund_id,
            memo_number,
            memo_date,
            amount,
            generated_by,
            remarks,
            created_at
          `,
          [
            refundId,
            memo_number,
            memo_date || null,
            memoAmount,
            generated_by,
            remarks,
          ]
        );

      // ----------------------------------------------------
      // UPDATE REFUND STATUS
      // ----------------------------------------------------

      const statusUpdate =
        await client.query(
          `
          UPDATE refunds
          SET
            refund_status = 'APPROVED'
          WHERE id = $1
          RETURNING
            id,
            booking_id,
            payment_id,
            original_amount,
            used_amount,
            deduction_amount,
            refund_amount,
            refund_reason,
            refund_status,
            calculated_by,
            calculated_at,
            processed_at,
            remarks
          `,
          [refundId]
        );

      await client.query("COMMIT");

      return res.status(201).json({
        success: true,
        message:
          "Refund memo created successfully.",
        refund:
          statusUpdate.rows[0],
        refund_memo:
          memoResult.rows[0],
        next_stage:
          "WHATSAPP_FEEDBACK",
      });
    } catch (error: any) {
      await client.query("ROLLBACK");

      console.error(
        "Refund memo error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to create refund memo.",
        error:
          error?.message ||
          "Unknown server error.",
      });
    } finally {
      client.release();
    }
  }
);

/**
 * GET /api/refunds/:refundId/memo
 *
 * Gets refund memo(s) for a refund.
 */
router.get(
  "/:refundId/memo",
  async (
    req: Request,
    res: Response
  ) => {
    try {
      const refundId = String(
        req.params.refundId
      );

      const result = await pool.query(
        `
        SELECT
          m.id,
          m.refund_id,
          m.memo_number,
          m.memo_date,
          m.amount,
          m.generated_by,
          m.remarks,
          m.created_at,
          bc.cancellation_rule,
          bc.rule_code,
          r.deduction_amount,
          r.refund_amount,
          r.refund_status
        FROM refund_memos m
        JOIN refunds r ON r.id = m.refund_id
        LEFT JOIN booking_cancellations bc ON bc.refund_id = r.id
        WHERE m.refund_id = $1
        ORDER BY m.created_at DESC
        `,
        [refundId]
      );

      return res.status(200).json({
        success: true,
        refund_memos:
          result.rows,
      });
    } catch (error: any) {
      console.error(
        "Get refund memo error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to fetch refund memo.",
        error:
          error?.message ||
          "Unknown server error.",
      });
    }
  }
);

export default router;
