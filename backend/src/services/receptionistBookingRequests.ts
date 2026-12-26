import type { Request, Response } from "express";
import type { Pool, PoolClient } from "pg";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRequestId = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

const guestTypes = ["ESM", "SERVING", "CIVILIAN"];
const roomCategories = ["AC", "NON_AC", "VIP", "DORMITORY", "HALL"];

export function parseReceptionistBookingIntent(value: unknown, guestCount: number) {
  if (!value || typeof value !== "object") return null;
  const intent = value as Record<string, unknown>;
  const { guestType, category, paymentMethod, transactionNumber, requiresAuthorityApproval, selections, permissionTakenFrom,
    cashAmountReceived, paymentDate, chequeDate, invoiceType, invoiceDate,
    creditAdvanceMethod, creditAdvanceAmount, creditAdvanceReference } = intent;
  const date = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (typeof guestType !== "string" || !guestTypes.includes(guestType) ||
      typeof category !== "string" || !roomCategories.includes(category) ||
      typeof paymentMethod !== "string" || !["CASH", "UPI", "CHEQUE", "ONLINE", "CREDIT_MEMO"].includes(paymentMethod) ||
      typeof transactionNumber !== "string" || transactionNumber.length > 200 ||
      (requiresAuthorityApproval !== undefined && requiresAuthorityApproval !== false) ||
      (permissionTakenFrom !== undefined && typeof permissionTakenFrom !== "string") ||
      (cashAmountReceived !== null && (typeof cashAmountReceived !== "number" ||
        !Number.isFinite(cashAmountReceived) || cashAmountReceived <= 0)) ||
      (creditAdvanceAmount !== undefined && creditAdvanceAmount !== null &&
        (typeof creditAdvanceAmount !== "number" || !Number.isFinite(creditAdvanceAmount) || creditAdvanceAmount <= 0)) ||
      (creditAdvanceMethod !== undefined && !["CASH", "UPI", "CHEQUE"].includes(String(creditAdvanceMethod))) ||
      (creditAdvanceReference !== undefined && (typeof creditAdvanceReference !== "string" || creditAdvanceReference.length > 200)) ||
      !date(paymentDate) || (chequeDate !== null && !date(chequeDate)) ||
      (invoiceType !== "CASH_MEMO" && invoiceType !== "CREDIT_MEMO") || !date(invoiceDate) ||
      !Array.isArray(selections) || selections.length !== guestCount || !selections.length) {
    return null;
  }

  const cleanSelections = [];
  for (const selection of selections) {
    if (!selection || !isRequestId(selection.roomId) ||
        (selection.bedId !== null && !isRequestId(selection.bedId)) ||
        !guestTypes.includes(selection.guestType)) return null;
    cleanSelections.push({ roomId: selection.roomId, bedId: selection.bedId, guestType: selection.guestType });
  }
  return { guestType, category, paymentMethod, transactionNumber, requiresAuthorityApproval: false, permissionTakenFrom,
    selections: cleanSelections, cashAmountReceived, paymentDate, chequeDate, invoiceType, invoiceDate,
    creditAdvanceMethod, creditAdvanceAmount, creditAdvanceReference };
}

// Use the same transaction as the operation. A failed operation rolls back its
// claim, and a committed operation can be acknowledged even if its reply was lost.
export async function acknowledgeOrClaimDirectStep(
  client: PoolClient, req: Request, res: Response, bookingId: string, step: string,
): Promise<boolean> {
  const key = req.get("Idempotency-Key");
  if (key === undefined) return false;

  const userId = req.authUser?.id;
  if (!isRequestId(key) || !isRequestId(bookingId) || !userId) {
    await client.query("ROLLBACK");
    res.status(400).json({ message: "Invalid booking request key." });
    return true;
  }
  const { rowCount } = await client.query(
    `SELECT 1 FROM receptionist_booking_requests
     WHERE request_key = $1 AND booking_id = $2 AND created_by = $3`,
    [key, bookingId, userId],
  );
  if (!rowCount) {
    await client.query("ROLLBACK");
    res.status(404).json({ message: "Booking request not found." });
    return true;
  }
  const claim = await client.query(
    `INSERT INTO receptionist_booking_steps (request_key, step)
     VALUES ($1, $2) ON CONFLICT (request_key, step) DO NOTHING RETURNING step`,
    [key, step],
  );
  if (!claim.rowCount) {
    await client.query("ROLLBACK");
    res.json({ success: true, replayed: true });
    return true;
  }
  return false;
}

export async function loadDirectBookingProgress(db: Pool, userId: string, identifier: string) {
  const { rows: [progress] } = await db.query(
    `SELECT r.request_key AS key, r.booking_id AS id, r.intent, r.guest_ids,
            b.booking_reference, b.booking_status, b.approval_status,
            price.total_amount, payment.id AS payment_id, payment.amount AS payment_amount,
            payment.total_paid AS payment_total_paid,
            invoice.id AS invoice_id,
            COALESCE(acceptances.accepted_guest_ids, '{}'::uuid[]) AS accepted_guest_ids,
            COALESCE(acceptances.requires_authority_approval, false) AS requires_authority_approval,
            (SELECT count(*) = cardinality(r.guest_ids) FROM allotments a
             WHERE a.booking_id = b.id AND a.allotment_status = 'ALLOTTED') AS allotted
     FROM receptionist_booking_requests r
     LEFT JOIN bookings b ON b.id = r.booking_id
     LEFT JOIN booking_pricing price ON price.booking_id = b.id
     LEFT JOIN LATERAL (
       SELECT array_agg(DISTINCT ba.guest_id) AS accepted_guest_ids,
              bool_or(ba.approval_authority_role <> 'RECEPTIONIST') AS requires_authority_approval
       FROM booking_acceptances ba WHERE ba.booking_id = b.id AND ba.acceptance_status = 'ACCEPTED'
     ) acceptances ON true
     LEFT JOIN LATERAL (
       SELECT p.id, p.amount, SUM(p.amount) OVER () AS total_paid FROM payments p
       WHERE p.booking_id = b.id AND upper(p.payment_status) IN ('SUCCESS','COMPLETED','PAID','RECEIVED')
       ORDER BY p.created_at DESC, p.id DESC LIMIT 1
     ) payment ON true
     LEFT JOIN LATERAL (
       SELECT i.id FROM booking_invoices i WHERE i.payment_id = payment.id AND i.booking_id = b.id LIMIT 1
     ) invoice ON true
     WHERE r.created_by = $1 AND (r.request_key = $2 OR r.booking_id = $2)
     ORDER BY (r.request_key = $2) DESC LIMIT 1`,
    [userId, identifier],
  );
  return progress;
}
