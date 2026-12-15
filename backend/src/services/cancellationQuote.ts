import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { calculateCancellationCharge } from "./bookingCancellation.js";
import { BOOKING_CHECK_IN_TIME, BOOKING_TIME_ZONE } from "./bookingSchedule.js";

type Database = Pick<PoolClient, "query">;

// Use the same eligibility and receipt set for the list, preview and locked write.
// payment_id links the existing single-payment refund schema to the latest receipt.
// The audit record also keeps every receipt ID included in the sum.
export async function cancellationCandidates(db: Database, bookingId?: string) {
  const result = await db.query(
    `
    SELECT b.id AS booking_id, b.booking_reference, b.booking_type,
           b.check_in_date::text, b.expected_check_out_date::text AS check_out_date,
           b.number_of_guests, b.booking_status, b.approval_status,
           sm.service_number, sm.rank, sm.full_name AS booking_person_name,
           sm.mobile_number, sm.address AS booking_person_address,
           COALESCE(bp.guest_type, b.guest_type) AS guest_type, bp.accommodation_category,
           bp.total_amount, bp.accommodation_amount, bp.accommodation_days,
           receipts.payment_ids, receipts.payment_ids[1] AS payment_id,
           COALESCE(receipts.amount_paid, 0) AS amount_paid, assigned.room_details,
           (b.check_in_date + NULLIF($1, '')::time) AT TIME ZONE $2 AS scheduled_check_in_at,
           date_trunc('milliseconds', statement_timestamp()) AS quoted_at
    FROM bookings b
    LEFT JOIN booking_service_members sm ON sm.booking_id = b.id
    LEFT JOIN booking_pricing bp ON bp.booking_id = b.id
    LEFT JOIN LATERAL (
      SELECT SUM(p.amount) AS amount_paid,
             array_agg(p.id ORDER BY p.payment_date DESC NULLS LAST, p.created_at DESC, p.id) AS payment_ids
      FROM payments p
      WHERE p.booking_id = b.id AND p.amount > 0
        AND UPPER(p.payment_status) IN ('PAID','PARTIAL','SUCCESS','COMPLETED','RECEIVED')
    ) receipts ON TRUE
    LEFT JOIN LATERAL (
      SELECT string_agg(location, ', ' ORDER BY location) AS room_details
      FROM (
        SELECT DISTINCT r.room_number || COALESCE(' / Bed ' || bed.bed_number, '') AS location
        FROM (
          SELECT room_id, bed_id FROM booking_acceptances
          WHERE booking_id = b.id AND acceptance_status <> 'REJECTED'
          UNION
          SELECT room_id, bed_id FROM allotments
          WHERE booking_id = b.id AND allotment_status = 'ALLOTTED'
        ) units
        JOIN rooms r ON r.id = units.room_id
        LEFT JOIN beds bed ON bed.id = units.bed_id
      ) locations
    ) assigned ON TRUE
    WHERE ($3::uuid IS NULL OR b.id = $3)
      AND b.booking_status NOT IN ('CANCELLED','CHECKED_IN','CHECKED_OUT','REJECTED')
      AND b.check_in_date >= (statement_timestamp() AT TIME ZONE $2)::date
      AND NOT EXISTS (SELECT 1 FROM check_ins WHERE booking_id = b.id)
      AND NOT EXISTS (SELECT 1 FROM booking_cancellations WHERE booking_id = b.id)
      AND NOT EXISTS (
        SELECT 1 FROM refunds WHERE booking_id = b.id AND refund_status <> 'CANCELLED'
      )
    ORDER BY b.check_in_date, b.booking_reference
    `,
    [BOOKING_CHECK_IN_TIME, BOOKING_TIME_ZONE, bookingId ?? null]
  );
  return result.rows;
}

export async function getCancellationQuote(db: Database, bookingId: string) {
  if (!BOOKING_CHECK_IN_TIME?.trim()) {
    return { error: "Check-in time is not configured. A cancellation cannot be calculated." };
  }
  const [booking] = await cancellationCandidates(db, bookingId);
  if (!booking) {
    return { error: "This booking is no longer eligible for cancellation or already has a refund." };
  }
  const amountPaid = Number(booking.amount_paid);
  if (amountPaid > 0 && (booking.total_amount == null || booking.accommodation_amount == null ||
      !booking.accommodation_days)) {
    return { error: "The original room charges are missing. Verify the booking price before cancelling." };
  }
  // Unpriced, unpaid requests have no room charges or receipts to refund.
  const totalAmount = Number(booking.total_amount ?? 0);
  const charges = calculateCancellationCharge({
    amountPaid,
    totalAmount,
    accommodationAmount: Number(booking.accommodation_amount ?? 0),
    accommodationDays: booking.accommodation_days ?? 1,
    scheduledCheckInAt: booking.scheduled_check_in_at,
    cancelledAt: booking.quoted_at,
  });
  const details = {
    booking_id: booking.booking_id,
    booking_reference: booking.booking_reference,
    booking_person_name: booking.booking_person_name,
    room_details: booking.room_details,
    scheduled_check_in_at: booking.scheduled_check_in_at,
    total_amount: totalAmount,
    amount_paid: amountPaid,
    one_day_charge: charges.oneDayCharge,
    rule_code: charges.ruleCode,
    cancellation_rule: charges.cancellationRule,
    cancellation_charge: charges.cancellationCharge,
    refund_amount: charges.refundAmount,
  };
  // Time advances between preview and confirmation. Reconfirm only when it
  // changes the rule, or the underlying booking, price or receipts have changed.
  const quoteKey = createHash("sha256")
    .update(JSON.stringify([details, booking.payment_ids]))
    .digest("hex");
  return {
    booking,
    quote: { ...details, cancelled_at: booking.quoted_at, quote_key: quoteKey },
  };
}

export async function cancellationHistory(db: Database, bookingId?: string) {
  const result = await db.query(
    `
    SELECT bc.id, bc.booking_id, b.booking_reference, b.booking_type,
           b.check_in_date::text, b.expected_check_out_date::text AS check_out_date,
           b.number_of_guests, sm.service_number, sm.rank, sm.mobile_number,
           COALESCE(bc.booking_person_name, sm.full_name) AS booking_person_name,
           COALESCE(bp.guest_type, b.guest_type) AS guest_type, bp.accommodation_category,
           bc.room_details, bc.scheduled_check_in_at, bc.cancelled_at, bc.cancelled_by,
           bc.cancellation_reason, bc.total_amount, bc.amount_paid, bc.one_day_charge,
           bc.rule_code, bc.cancellation_rule, bc.cancellation_charge, bc.refund_amount,
           bc.refund_id, memo.memo_number,
           memo.created_at AT TIME ZONE 'Asia/Kolkata' AS memo_generated_at,
           CASE WHEN rf.refund_status = 'PROCESSED' THEN 'PROCESSED'
                WHEN rf.refund_status = 'CANCELLED' THEN 'FAILED'
                ELSE bc.refund_status END AS refund_status
    FROM booking_cancellations bc
    JOIN bookings b ON b.id = bc.booking_id
    LEFT JOIN booking_service_members sm ON sm.booking_id = bc.booking_id
    LEFT JOIN booking_pricing bp ON bp.booking_id = bc.booking_id
    LEFT JOIN refunds rf ON rf.id = bc.refund_id
    LEFT JOIN refund_memos memo ON memo.refund_id = rf.id
    WHERE ($1::uuid IS NULL OR bc.booking_id = $1)
    ORDER BY bc.cancelled_at DESC, bc.id
    `,
    [bookingId ?? null]
  );
  return result.rows;
}
