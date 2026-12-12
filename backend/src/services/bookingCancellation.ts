export interface CancellationChargeInput {
  amountPaid: number;
  totalAmount: number;
  stayDays: number;
  hoursUntilCheckIn: number;
}

export interface CancellationChargeResult {
  cancellationCharge: number;
  refundAmount: number;
}

export const calculateCancellationCharge = ({
  amountPaid,
  totalAmount,
  stayDays,
  hoursUntilCheckIn,
}: CancellationChargeInput): CancellationChargeResult => {
  const safePaid = Math.max(0, Number.isFinite(amountPaid) ? amountPaid : 0);
  const safeTotal = Math.max(0, Number.isFinite(totalAmount) ? totalAmount : 0);
  const safeStayDays = Math.max(1, Math.floor(stayDays) || 1);
  const oneDayCharge = safeTotal / safeStayDays;
  const cancellationCharge =
    hoursUntilCheckIn >= 24
      ? safePaid * 0.25
      : Math.min(safePaid, oneDayCharge);

  return {
    cancellationCharge,
    refundAmount: Math.max(0, safePaid - cancellationCharge),
  };
};
