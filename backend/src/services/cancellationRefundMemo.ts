import type { PoolClient } from "pg";

interface CancellationRefund {
  bookingId: string;
  paymentId: string;
  amountPaid: number;
  cancellationCharge: number;
  refundAmount: number;
  cancellationRule: string;
  reason: string;
  cancelledBy: string;
  cancelledAt: Date;
}

// The caller holds the booking lock and has checked for existing refunds.
// A printable memo records the calculation. It does not disburse money.
export async function createCancellationRefundMemo(
  client: PoolClient,
  data: CancellationRefund
): Promise<{ refundId: string; memoNumber: string }> {
  if (!(data.refundAmount > 0 && data.refundAmount <= data.amountPaid)) {
    throw new Error("A cancellation refund must be positive and within the amount paid.");
  }

  const result = await client.query(
    `WITH calculation AS (
       INSERT INTO refunds (
         booking_id, payment_id, original_amount, used_amount, deduction_amount,
         refund_amount, refund_reason, refund_status, calculated_by, calculated_at
       ) VALUES (
         $1, $2, $3, 0, $4, $5, $6, 'CALCULATED', $7,
         $8::timestamptz AT TIME ZONE 'Asia/Kolkata'
       )
       RETURNING id, booking_id, refund_amount, calculated_by, calculated_at
     )
     INSERT INTO refund_memos (
       refund_id, memo_number, memo_date, amount, generated_by, remarks, created_at
     )
     SELECT c.id, CASE WHEN b.booking_reference ~ '^ESM-[0-9]{12,}$'
              THEN 'RM_' || b.booking_reference ELSE 'RM_' || UPPER(c.id::text) END,
            calculated_at::date, refund_amount, calculated_by, $9, calculated_at
     FROM calculation c JOIN bookings b ON b.id = c.booking_id
     RETURNING refund_id, memo_number`,
    [
      data.bookingId, data.paymentId, data.amountPaid, data.cancellationCharge,
      data.refundAmount, data.reason, data.cancelledBy, data.cancelledAt,
      data.cancellationRule,
    ]
  );
  const memo = result.rows[0];
  return { refundId: memo.refund_id, memoNumber: memo.memo_number };
}
