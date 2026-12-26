import { Router } from "express";
import { pool } from "../config/db.js";
import { parseSettlementAmount, settlementStatus } from "../services/creditMemoSettlement.js";

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const formatCreditMemoReceiptNumber = (sequenceValue: string): string =>
  `CMR-${sequenceValue.padStart(8, "0")}`;

export const canAccessCreditMemoSettlements = (role: string | undefined): boolean =>
  role === "ADMIN" || role === "RECEPTIONIST";

const requireSettlementAccess = (req: { authUser?: { role: string } }, res: { status: (code: number) => { json: (body: unknown) => unknown } }) => {
  if (!canAccessCreditMemoSettlements(req.authUser?.role)) {
    res.status(403).json({ success: false, message: "Credit Memo Settlement access is required." });
    return false;
  }
  return true;
};

const registerQuery = `
  SELECT
    memo.id,
    memo.booking_id,
    ('CM_' || booking.booking_reference) AS credit_memo_reference,
    booking.booking_reference,
    booking.booking_date::TEXT AS booking_date,
    booking.check_in_date::TEXT AS check_in_date,
    booking.expected_check_out_date::TEXT AS expected_check_out_date,
    COALESCE(stay.room_numbers, acceptance_stay.room_numbers, '') AS room_numbers,
    COALESCE(applicant.full_name, primary_guest.guest_name, '') AS applicant_name,
    memo.original_amount::TEXT AS original_amount,
    totals.total_settled::TEXT AS total_settled,
    (memo.original_amount - totals.total_settled)::TEXT AS outstanding_balance,
    memo.status
  FROM credit_memo_settlements memo
  INNER JOIN bookings booking ON booking.id = memo.booking_id
  LEFT JOIN booking_service_members applicant ON applicant.booking_id = booking.id
  LEFT JOIN LATERAL (
    SELECT guest.guest_name
    FROM booking_guests booking_guest
    INNER JOIN guests guest ON guest.id = booking_guest.guest_id
    WHERE booking_guest.booking_id = booking.id
    ORDER BY booking_guest.is_primary_guest DESC, booking_guest.created_at, booking_guest.id
    LIMIT 1
  ) primary_guest ON TRUE
  LEFT JOIN LATERAL (
    SELECT STRING_AGG(DISTINCT room.room_number, ', ' ORDER BY room.room_number) AS room_numbers
    FROM allotments allotment
    INNER JOIN rooms room ON room.id = allotment.room_id
    WHERE allotment.booking_id = booking.id
  ) stay ON TRUE
  LEFT JOIN LATERAL (
    SELECT STRING_AGG(DISTINCT room.room_number, ', ' ORDER BY room.room_number) AS room_numbers
    FROM booking_acceptances acceptance
    INNER JOIN rooms room ON room.id = acceptance.room_id
    WHERE acceptance.booking_id = booking.id
      AND acceptance.acceptance_status = 'ACCEPTED'
  ) acceptance_stay ON TRUE
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(settlement_transaction.amount), 0)::NUMERIC(12, 2) AS total_settled
    FROM credit_memo_settlement_transactions settlement_transaction
    WHERE settlement_transaction.settlement_id = memo.id
  ) totals
`;

router.post("/bookings/:bookingId", async (req, res) => {
  if (!["ADMIN", "RECEPTIONIST"].includes(req.authUser?.role ?? "")) {
    return res.status(403).json({ success: false, message: "Credit Memo booking access is required." });
  }
  const { bookingId } = req.params;
  const userId = req.authUser?.id;
  if (!UUID.test(bookingId) || !userId) {
    return res.status(400).json({ success: false, message: "A valid booking and authenticated user are required." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const bookingResult = await client.query(
      `SELECT booking.id, booking.created_by, booking.approval_status, booking.acceptance_status,
              pricing.total_amount::TEXT AS total_amount
       FROM bookings booking
       INNER JOIN booking_pricing pricing ON pricing.booking_id = booking.id
       WHERE booking.id = $1
       FOR UPDATE OF booking`,
      [bookingId]
    );
    if (!bookingResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Approved booking pricing was not found." });
    }
    const booking = bookingResult.rows[0];
    if (req.authUser?.role !== "ADMIN" && booking.created_by !== userId) {
      await client.query("ROLLBACK");
      return res.status(403).json({ success: false, message: "Only the booking creator or an ADMIN can use Credit Memo payment." });
    }
    if (booking.approval_status !== "APPROVED" || booking.acceptance_status !== "ACCEPTED") {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "The booking must be approved and accepted before Credit Memo payment." });
    }
    const originalAmount = parseSettlementAmount(String(booking.total_amount));
    if (originalAmount === null || originalAmount <= 0n) {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "The approved booking amount is invalid." });
    }

    const existing = await client.query(
      "SELECT id, original_amount::TEXT AS original_amount FROM credit_memo_settlements WHERE booking_id = $1",
      [bookingId]
    );
    if (existing.rowCount) {
      if (parseSettlementAmount(existing.rows[0].original_amount) !== originalAmount) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, message: "The existing Credit Memo amount does not match the booking." });
      }
      await client.query("COMMIT");
      return res.status(200).json({ success: true, settlementId: existing.rows[0].id, replayed: true });
    }

    const priorFinancialRecords = await client.query(
      `SELECT EXISTS (SELECT 1 FROM payments WHERE booking_id = $1)
           OR EXISTS (SELECT 1 FROM booking_invoices WHERE booking_id = $1) AS exists`,
      [bookingId]
    );
    if (priorFinancialRecords.rows[0].exists) {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "This booking already has payment or invoice records and cannot be converted to Credit Memo." });
    }

    const bookingReferenceResult = await client.query(
      "SELECT booking_reference FROM bookings WHERE id = $1",
      [bookingId],
    );
    const bookingReference = bookingReferenceResult.rows[0]?.booking_reference;
    if (typeof bookingReference !== "string" || !bookingReference.trim()) {
      await client.query("ROLLBACK");
      return res.status(409).json({ success: false, message: "Booking reference was not found." });
    }
    const result = await client.query(
      `INSERT INTO credit_memo_settlements
         (booking_id, credit_memo_reference, original_amount, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [bookingId, `CM_${bookingReference}`, booking.total_amount, userId],
    );
    await client.query("COMMIT");
    return res.status(201).json({ success: true, settlementId: result.rows[0].id });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Credit Memo creation error:", error);
    return res.status(500).json({ success: false, message: "Unable to create the Credit Memo settlement record." });
  } finally {
    client.release();
  }
});

router.get("/", async (req, res) => {
  if (!requireSettlementAccess(req, res)) return;
  try {
    const result = await pool.query(`${registerQuery} WHERE booking.booking_status NOT IN ('CANCELLED','REJECTED') AND booking.booking_reference NOT LIKE 'DRAFT-%' ORDER BY (SELECT MAX(cmt.created_at) FROM credit_memo_settlement_transactions cmt WHERE cmt.settlement_id = memo.id) DESC NULLS LAST, booking.booking_date DESC, booking.booking_reference DESC`);
    return res.json({
      success: true,
      settlements: result.rows.map((row) => ({
        ...row,
        credit_memo_reference: `CM_${row.booking_reference}`,
      })),
    });
  } catch (error) {
    console.error("Credit Memo register load error:", error);
    return res.status(500).json({ success: false, message: "Unable to load Credit Memo settlements." });
  }
});

router.get("/:settlementId", async (req, res) => {
  if (!requireSettlementAccess(req, res)) return;
  if (!UUID.test(req.params.settlementId)) {
    return res.status(400).json({ success: false, message: "Invalid Credit Memo settlement ID." });
  }
  try {
    const result = await pool.query(
      `${registerQuery} WHERE memo.id = $1 AND booking.booking_reference NOT LIKE 'DRAFT-%'`,
      [req.params.settlementId]
    );
    if (!result.rowCount) {
      return res.status(404).json({ success: false, message: "Credit Memo settlement was not found." });
    }
    const history = await pool.query(
      `SELECT cmt.id, cmt.payment_date::TEXT AS payment_date, cmt.payment_mode,
              cmt.amount::TEXT AS amount, cmt.receipt_number,
              cmt.transaction_reference, cmt.created_at,
              users.full_name AS created_by
       FROM credit_memo_settlement_transactions cmt
       INNER JOIN users ON users.id = cmt.created_by
        WHERE cmt.settlement_id = $1
        ORDER BY cmt.created_at DESC, cmt.id DESC`,
      [req.params.settlementId]
    );
    return res.json({
      success: true,
      settlement: {
        ...result.rows[0],
        credit_memo_reference: `CM_${result.rows[0].booking_reference}`,
      },
      history: history.rows,
    });
  } catch (error) {
    console.error("Credit Memo history load error:", error);
    return res.status(500).json({ success: false, message: "Unable to load Credit Memo payment history." });
  }
});

router.post("/:settlementId/payments", async (req, res) => {
  if (!requireSettlementAccess(req, res)) return;
  const { settlementId } = req.params;
  const { payment_date, payment_mode, amount, transaction_reference } = req.body ?? {};
  const idempotencyKey = req.get("Idempotency-Key");
  const paymentAmount = parseSettlementAmount(amount);
  const paymentDateIsValid = typeof payment_date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(payment_date) &&
    Number.isFinite(Date.parse(`${payment_date}T00:00:00Z`)) &&
    new Date(`${payment_date}T00:00:00Z`).toISOString().slice(0, 10) === payment_date;
  const mode = typeof payment_mode === "string" ? payment_mode.toUpperCase() : "";
  const reference = typeof transaction_reference === "string" ? transaction_reference.trim() : "";
  if (!UUID.test(settlementId) || !UUID.test(idempotencyKey ?? "") || !paymentDateIsValid ||
      paymentAmount === null || paymentAmount <= 0n || !["CASH", "UPI", "CHEQUE"].includes(mode) ||
      reference.length > 200 || (mode !== "CASH" && !reference)) {
    return res.status(400).json({ success: false, message: "Enter a valid payment date, positive amount, supported mode and required transaction reference." });
  }
  const userId = req.authUser?.id;
  if (!userId) return res.status(401).json({ success: false, message: "Authentication is required." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const settlementResult = await client.query(
      `SELECT id, booking_id, original_amount::TEXT AS original_amount, status
       FROM credit_memo_settlements WHERE id = $1 FOR UPDATE`,
      [settlementId]
    );
    if (!settlementResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Credit Memo settlement was not found." });
    }
    const settlement = settlementResult.rows[0];
    const duplicate = await client.query(
      `SELECT settlement_id, payment_date::TEXT AS payment_date, payment_mode, amount::TEXT AS amount,
              transaction_reference, receipt_number
       FROM credit_memo_settlement_transactions WHERE idempotency_key = $1`,
      [idempotencyKey]
    );
    if (duplicate.rowCount) {
      const saved = duplicate.rows[0];
      const sameSubmission = saved.settlement_id === settlementId &&
        saved.payment_date === payment_date && saved.payment_mode === mode &&
        parseSettlementAmount(saved.amount) === paymentAmount &&
        (saved.transaction_reference ?? "") === reference;
      if (!sameSubmission) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, message: "This submission key was already used for a different payment." });
      }
      await client.query("COMMIT");
      return res.status(200).json({ success: true, receiptNumber: saved.receipt_number, replayed: true });
    }

    const totals = await client.query(
      `SELECT COALESCE(SUM(amount), 0)::TEXT AS settled_amount
       FROM credit_memo_settlement_transactions WHERE settlement_id = $1`,
      [settlementId]
    );
    const originalAmount = parseSettlementAmount(settlement.original_amount);
    const settledAmount = parseSettlementAmount(totals.rows[0].settled_amount);
    if (originalAmount === null || settledAmount === null) {
      throw new Error("Credit Memo balance could not be calculated.");
    }
    const outstanding = originalAmount - settledAmount;
    if (paymentAmount > outstanding) {
      await client.query("ROLLBACK");
      return res.status(400).json({ success: false, message: "Payment cannot exceed the outstanding balance." });
    }

    const receiptResult = await client.query(
      `SELECT NEXTVAL('credit_memo_settlement_receipt_seq')::TEXT AS sequence_value`
    );
    const receiptNumber = formatCreditMemoReceiptNumber(String(receiptResult.rows[0].sequence_value));
    await client.query(
      `INSERT INTO credit_memo_settlement_transactions
         (settlement_id, booking_id, payment_date, payment_mode, amount,
          receipt_number, transaction_reference, idempotency_key, created_by)
       VALUES ($1, $2, $3::DATE, $4, $5, $6, NULLIF($7, ''), $8, $9)`,
      [settlementId, settlement.booking_id, payment_date, mode, amount, receiptNumber, reference, idempotencyKey, userId]
    );
    const nextStatus = settlementStatus(originalAmount, settledAmount + paymentAmount);
    await client.query(
      "UPDATE credit_memo_settlements SET status = $2 WHERE id = $1",
      [settlementId, nextStatus]
    );
    await client.query("COMMIT");
    return res.status(201).json({ success: true, receiptNumber, status: nextStatus });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Credit Memo settlement payment error:", error);
    return res.status(500).json({ success: false, message: "Unable to record the Credit Memo settlement payment." });
  } finally {
    client.release();
  }
});

export default router;
