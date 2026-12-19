export interface PreCheckoutRefundAmounts {
  originalAmount: number;
  refundAmount: number;
  deductionAmount: number;
}

export interface PreCheckoutRefundInput {
  originalAmount: unknown;
  refundAmount: unknown;
  reason: unknown;
  bankDetails: unknown;
  confirmAccountNumber: unknown;
  passbookProvided: boolean;
}

const parseMoneyInMinorUnits = (value: unknown): number | null => {
  const text = typeof value === "number" ? String(value) : String(value ?? "").trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  const amount = whole * 100 + fraction;
  return Number.isSafeInteger(amount) ? amount : null;
};

export const calculatePreCheckoutRefund = (
  originalAmountValue: unknown,
  refundAmountValue: unknown,
): PreCheckoutRefundAmounts | null => {
  const originalAmount = parseMoneyInMinorUnits(originalAmountValue);
  const refundAmount = parseMoneyInMinorUnits(refundAmountValue);
  if (
    originalAmount === null ||
    originalAmount <= 0 ||
    refundAmount === null ||
    refundAmount <= 0 ||
    refundAmount > originalAmount
  ) {
    return null;
  }
  return {
    originalAmount: originalAmount / 100,
    refundAmount: refundAmount / 100,
    deductionAmount: (originalAmount - refundAmount) / 100,
  };
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

export const validatePreCheckoutRefundInput = (
  input: PreCheckoutRefundInput,
): string[] => {
  const errors: string[] = [];
  const amounts = calculatePreCheckoutRefund(input.originalAmount, input.refundAmount);
  if (!amounts) errors.push("Enter a refund amount greater than zero and no more than the original payment.");
  if (typeof input.reason !== "string" || !input.reason.trim()) {
    errors.push("Refund reason is required.");
  }
  const bank = asRecord(input.bankDetails);
  if (!bank) {
    errors.push("Complete all applicant bank details.");
  } else {
    const requiredFields = ["accountHolder", "bankName", "branch", "accountNumber", "ifsc"];
    if (requiredFields.some((field) => typeof bank[field] !== "string" || !String(bank[field]).trim())) {
      errors.push("Complete all applicant bank details.");
    }
    const accountNumber = typeof bank.accountNumber === "string" ? bank.accountNumber.trim() : "";
    if (accountNumber && !/^[0-9]{9,18}$/.test(accountNumber)) {
      errors.push("Enter a valid account number.");
    }
    const confirmAccountNumber = typeof input.confirmAccountNumber === "string"
      ? input.confirmAccountNumber.trim()
      : "";
    if (accountNumber && accountNumber !== confirmAccountNumber) {
      errors.push("Account number and confirmation do not match.");
    }
    const ifsc = typeof bank.ifsc === "string" ? bank.ifsc.trim() : "";
    if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(ifsc)) {
      errors.push("Enter a valid IFSC code.");
    }
  }
  if (!input.passbookProvided) errors.push("Passbook upload or scan is required.");
  return errors;
};

export const isSupportedPassbookDocument = (
  mimetype: string,
  content: Uint8Array,
): boolean => {
  if (mimetype === "application/pdf") {
    return Buffer.from(content).subarray(0, 5).toString("ascii") === "%PDF-";
  }
  if (mimetype === "image/jpeg") {
    return content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff;
  }
  if (mimetype === "image/png") {
    return Buffer.from(content).subarray(0, 8).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  }
  return false;
};

export const createPreCheckoutMemoNumber = (
  bookingId: string,
  refundId: string,
  generatedAt: Date,
): string => {
  const dateParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(generatedAt);
  const date = `${dateParts.find((part) => part.type === "year")?.value ?? ""}` +
    `${dateParts.find((part) => part.type === "month")?.value ?? ""}` +
    `${dateParts.find((part) => part.type === "day")?.value ?? ""}`;
  const bookingToken = bookingId.replace(/[^a-z0-9]/gi, "").slice(-12).toUpperCase();
  const refundToken = refundId.replace(/[^a-z0-9]/gi, "").slice(0, 8).toUpperCase();
  return `RM-${date}-${bookingToken}-${refundToken}`;
};
