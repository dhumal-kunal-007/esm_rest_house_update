export type CreditMemoSettlementStatus = "PENDING" | "PARTIALLY_PAID" | "SETTLED";

export const parseSettlementAmount = (value: unknown): bigint | null => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0");
};

export const settlementStatus = (
  originalAmount: bigint,
  settledAmount: bigint
): CreditMemoSettlementStatus => {
  if (settledAmount >= originalAmount) return "SETTLED";
  return settledAmount > 0n ? "PARTIALLY_PAID" : "PENDING";
};
