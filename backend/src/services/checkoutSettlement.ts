export interface CheckoutSettlementQuote {
  original_amount: number;
  original_paid: number;
  is_credit_memo: boolean;
  delayed_checkout_charges: number;
  total_additional_charges: number;
  total_payable: number;
  settlement_paid: number;
  amount_due: number;
}

export function roundCheckoutMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateCheckoutSettlement(
  originalAmount: number,
  originalPaid: number,
  settlementPaid: number,
  delayedCheckoutCharges: number,
  isCreditMemo = false,
): CheckoutSettlementQuote {
  const original = roundCheckoutMoney(originalAmount);
  const paid = roundCheckoutMoney(originalPaid);
  const late = roundCheckoutMoney(Math.max(0, delayedCheckoutCharges));
  const totalPayable = roundCheckoutMoney((isCreditMemo ? 0 : original) + late);
  const amountDue = Math.max(0, roundCheckoutMoney(totalPayable - (isCreditMemo ? 0 : paid) - settlementPaid));
  return {
    original_amount: original,
    original_paid: paid,
    is_credit_memo: isCreditMemo,
    delayed_checkout_charges: late,
    total_additional_charges: late,
    total_payable: totalPayable,
    settlement_paid: roundCheckoutMoney(settlementPaid),
    amount_due: amountDue,
  };
}
