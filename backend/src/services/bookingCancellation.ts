export interface CancellationChargeInput {
  amountPaid: number;
  totalAmount: number;
  accommodationAmount: number;
  accommodationDays: number;
  scheduledCheckInAt: Date;
  cancelledAt: Date;
}

export const disciplinaryCancellationReason =
  "Disciplinary / Misbehavioural Reason";

export const cancellationRefundAmount = (
  reason: string,
  calculatedRefund: number,
): number => reason === disciplinaryCancellationReason ? 0 : calculatedRefund;

const paise = (amount: number): number => {
  const rounded = Math.round(amount * 100);
  if (!Number.isSafeInteger(rounded) || amount < 0) {
    throw new Error("Invalid cancellation amount.");
  }
  return rounded;
};

export function calculateCancellationCharge({
  amountPaid,
  totalAmount,
  accommodationAmount,
  accommodationDays,
  scheduledCheckInAt,
  cancelledAt,
}: CancellationChargeInput) {
  const remainingMs = scheduledCheckInAt.getTime() - cancelledAt.getTime();
  if (!Number.isFinite(remainingMs)) throw new Error("Invalid cancellation timestamp.");
  if (!Number.isInteger(accommodationDays) || accommodationDays < 1) {
    throw new Error("Invalid accommodation duration.");
  }

  const paid = paise(amountPaid);
  const total = paise(totalAmount);
  // The stored rate is an average per unit. Use all rooms/beds, excluding extras.
  const daily = Math.round(paise(accommodationAmount) / accommodationDays);
  const early = remainingMs > 24 * 60 * 60 * 1000;
  const fee = early ? Math.round(total / 4) : daily;

  return {
    ruleCode: early ? "PERCENT_25" : "ONE_DAY",
    cancellationRule: early
      ? "More than 24 hours before check-in · 25% of the booking total"
      : "24 hours or less before check-in · One day’s room charges",
    oneDayCharge: daily / 100,
    cancellationCharge: fee / 100,
    refundAmount: Math.max(0, paid - fee) / 100,
  };
}
