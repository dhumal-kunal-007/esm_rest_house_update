import { pool } from "../config/db.js";
import type { PoolClient, QueryResultRow } from "pg";
import { successfulPaymentStatuses } from "./roomFinancialReport.js";

type ReportDbConnection = Pick<PoolClient, "query">;

const monthNames = [
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
  "January",
  "February",
  "March",
] as const;

export interface FinancialYearMonth {
  month: string;
  year: number;
  monthStart: string;
  cash: string;
  online: string;
  cheque: string;
  regularCash: string;
  regularOnline: string;
  regularCheque: string;
  regularTotalAmount: string;
  creditMemoSettlementCash: string;
  creditMemoSettlementOnline: string;
  creditMemoSettlementCheque: string;
  creditMemoSettlementTotal: string;
  additionalAmount: string;
  totalAmount: string;
  refundAmount: string;
  actualAmount: string;
}

export interface FinancialYearReport {
  financialYearStart: number;
  periodStart: string;
  periodEnd: string;
  months: FinancialYearMonth[];
  totals: Omit<FinancialYearMonth, "month" | "year" | "monthStart">;
}

interface FinancialYearMovementRow extends QueryResultRow {
  month_start: string;
  cash: string;
  online: string;
  cheque: string;
  regular_cash?: string;
  regular_online?: string;
  regular_cheque?: string;
  credit_memo_settlement_cash?: string;
  credit_memo_settlement_online?: string;
  credit_memo_settlement_cheque?: string;
  additional_amount?: string;
  refunds: string;
  unsupported_method_count: number | string;
  unsupported_methods: string[] | null;
}

const financialYearMovementsQuery = `
  WITH months AS (
    SELECT generate_series(
      $1::DATE,
      ($2::DATE - INTERVAL '1 month')::DATE,
      INTERVAL '1 month'
    )::DATE AS month_start
  ),
  receipts AS (
    SELECT
      DATE_TRUNC('month', p.payment_date)::DATE AS month_start,
      SUM(p.amount) FILTER (WHERE UPPER(p.payment_method) = 'CASH') AS cash,
      SUM(p.amount) FILTER (WHERE UPPER(p.payment_method) IN ('ONLINE', 'UPI')) AS online,
      SUM(p.amount) FILTER (WHERE UPPER(p.payment_method) = 'CHEQUE') AS cheque,
      SUM(p.amount) FILTER (WHERE csp.payment_id IS NOT NULL) AS additional_amount,
      COUNT(*) FILTER (
        WHERE COALESCE(UPPER(p.payment_method), '') NOT IN ('CASH', 'ONLINE', 'UPI', 'CHEQUE', 'CREDIT_MEMO')
      ) AS unsupported_method_count,
      ARRAY_AGG(DISTINCT COALESCE(UPPER(p.payment_method), '(MISSING)')) FILTER (
        WHERE COALESCE(UPPER(p.payment_method), '') NOT IN ('CASH', 'ONLINE', 'UPI', 'CHEQUE', 'CREDIT_MEMO')
      ) AS unsupported_methods
    FROM payments p
    LEFT JOIN checkout_settlement_payments csp ON csp.payment_id = p.id
    WHERE p.payment_date >= $1::DATE
      AND p.payment_date < $2::DATE
      AND UPPER(p.payment_status) = ANY($3::TEXT[])
    GROUP BY DATE_TRUNC('month', p.payment_date)::DATE
  ),
  credit_memo_receipts AS (
    SELECT
      DATE_TRUNC('month', payment_date)::DATE AS month_start,
      SUM(amount) FILTER (WHERE UPPER(payment_mode) = 'CASH') AS cash,
      SUM(amount) FILTER (WHERE UPPER(payment_mode) = 'UPI') AS online,
      SUM(amount) FILTER (WHERE UPPER(payment_mode) = 'CHEQUE') AS cheque
    FROM credit_memo_settlement_transactions
    WHERE payment_date >= $1::DATE AND payment_date < $2::DATE
    GROUP BY DATE_TRUNC('month', payment_date)::DATE
  ),
  refund_totals AS (
    SELECT
      DATE_TRUNC(
        'month',
        r.processed_at::TIMESTAMPTZ AT TIME ZONE 'Asia/Kolkata'
      )::DATE AS month_start,
      SUM(r.refund_amount) AS refunds
    FROM refunds r
    WHERE UPPER(r.refund_status) = 'PROCESSED'
      AND r.processed_at IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM refund_memos memo
        WHERE memo.refund_id = r.id
      )
      AND r.processed_at::TIMESTAMPTZ >= ($1::DATE::TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
      AND r.processed_at::TIMESTAMPTZ < ($2::DATE::TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
    GROUP BY DATE_TRUNC(
      'month',
      r.processed_at::TIMESTAMPTZ AT TIME ZONE 'Asia/Kolkata'
    )::DATE
  )
  SELECT
    months.month_start::TEXT AS month_start,
    (COALESCE(receipts.cash, 0) + COALESCE(credit_memo_receipts.cash, 0))::TEXT AS cash,
    (COALESCE(receipts.online, 0) + COALESCE(credit_memo_receipts.online, 0))::TEXT AS online,
    (COALESCE(receipts.cheque, 0) + COALESCE(credit_memo_receipts.cheque, 0))::TEXT AS cheque,
    COALESCE(receipts.cash, 0)::TEXT AS regular_cash,
    COALESCE(receipts.online, 0)::TEXT AS regular_online,
    COALESCE(receipts.cheque, 0)::TEXT AS regular_cheque,
    COALESCE(credit_memo_receipts.cash, 0)::TEXT AS credit_memo_settlement_cash,
    COALESCE(credit_memo_receipts.online, 0)::TEXT AS credit_memo_settlement_online,
    COALESCE(credit_memo_receipts.cheque, 0)::TEXT AS credit_memo_settlement_cheque,
    COALESCE(receipts.additional_amount, 0)::TEXT AS additional_amount,
    COALESCE(refund_totals.refunds, 0)::TEXT AS refunds,
    COALESCE(receipts.unsupported_method_count, 0)::INTEGER AS unsupported_method_count,
    COALESCE(receipts.unsupported_methods, ARRAY[]::TEXT[]) AS unsupported_methods
  FROM months
  LEFT JOIN receipts ON receipts.month_start = months.month_start
  LEFT JOIN credit_memo_receipts ON credit_memo_receipts.month_start = months.month_start
  LEFT JOIN refund_totals ON refund_totals.month_start = months.month_start
  ORDER BY months.month_start
`;

const toMinorUnits = (value: string | number): bigint => {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) {
    throw new Error("The financial report query returned an invalid currency amount.");
  }
  const minor = BigInt(match[2]) * 100n + BigInt((match[3] ?? "").padEnd(2, "0") || "0");
  return match[1] === "-" ? -minor : minor;
};

const fromMinorUnits = (value: bigint): string => {
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
};

const expectedMonths = (financialYearStart: number) =>
  monthNames.map((month, index) => {
    const monthNumber = (index + 3) % 12 + 1;
    const year = financialYearStart + (index >= 9 ? 1 : 0);
    return {
      month,
      year,
      monthStart: `${year}-${String(monthNumber).padStart(2, "0")}-01`,
    };
  });

export const getFinancialYearRange = (financialYearStart: number) => {
  if (
    !Number.isInteger(financialYearStart) ||
    financialYearStart < 1900 ||
    financialYearStart > 9998
  ) {
    throw new Error("A valid financial-year start year is required.");
  }
  return {
    periodStart: `${financialYearStart}-04-01`,
    endExclusive: `${financialYearStart + 1}-04-01`,
    periodEnd: `${financialYearStart + 1}-03-31`,
  };
};

export const getCurrentIndianFinancialYearStart = (now = new Date()): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  return month >= 4 ? year : year - 1;
};

export const buildFinancialYearReport = (
  financialYearStart: number,
  rows: FinancialYearMovementRow[]
): FinancialYearReport => {
  const range = getFinancialYearRange(financialYearStart);
  const expected = expectedMonths(financialYearStart);
  const rowsByMonth = new Map(rows.map((row) => [row.month_start, row]));
  const missingMonth = expected.some((month) => !rowsByMonth.has(month.monthStart));
  if (rows.length !== 12 || rowsByMonth.size !== 12 || missingMonth) {
    throw new Error("The financial report query did not return all 12 months.");
  }

  const months = expected.map((month) => {
    const row = rowsByMonth.get(month.monthStart);
    if (!row) {
      throw new Error(`Financial report data is missing ${month.monthStart}.`);
    }
    const unsupportedMethodCount = Number(row.unsupported_method_count);
    if (unsupportedMethodCount > 0) {
      const methods = (row.unsupported_methods ?? []).join(", ") || "unknown";
      throw new Error(`Unsupported payment method(s) in financial records: ${methods}.`);
    }
    const cash = toMinorUnits(row.cash);
    const online = toMinorUnits(row.online);
    const cheque = toMinorUnits(row.cheque);
    const regularCash = toMinorUnits(row.regular_cash ?? row.cash);
    const regularOnline = toMinorUnits(row.regular_online ?? row.online);
    const regularCheque = toMinorUnits(row.regular_cheque ?? row.cheque);
    const creditMemoSettlementCash = toMinorUnits(row.credit_memo_settlement_cash ?? "0");
    const creditMemoSettlementOnline = toMinorUnits(row.credit_memo_settlement_online ?? "0");
    const creditMemoSettlementCheque = toMinorUnits(row.credit_memo_settlement_cheque ?? "0");
    const additionalAmount = toMinorUnits(row.additional_amount ?? "0");
    const refundAmount = toMinorUnits(row.refunds);
    const totalAmount = cash + online + cheque;
    const regularTotalAmount = regularCash + regularOnline + regularCheque;
    const creditMemoSettlementTotal = creditMemoSettlementCash +
      creditMemoSettlementOnline + creditMemoSettlementCheque;
    return {
      ...month,
      cash: fromMinorUnits(cash),
      online: fromMinorUnits(online),
      cheque: fromMinorUnits(cheque),
      regularCash: fromMinorUnits(regularCash),
      regularOnline: fromMinorUnits(regularOnline),
      regularCheque: fromMinorUnits(regularCheque),
      regularTotalAmount: fromMinorUnits(regularTotalAmount),
      creditMemoSettlementCash: fromMinorUnits(creditMemoSettlementCash),
      creditMemoSettlementOnline: fromMinorUnits(creditMemoSettlementOnline),
      creditMemoSettlementCheque: fromMinorUnits(creditMemoSettlementCheque),
      creditMemoSettlementTotal: fromMinorUnits(creditMemoSettlementTotal),
      additionalAmount: fromMinorUnits(additionalAmount),
      totalAmount: fromMinorUnits(totalAmount),
      refundAmount: fromMinorUnits(refundAmount),
      actualAmount: fromMinorUnits(totalAmount - refundAmount),
    };
  });

  const sum = (field: "cash" | "online" | "cheque" | "regularCash" | "regularOnline" | "regularCheque" |
    "regularTotalAmount" | "creditMemoSettlementCash" | "creditMemoSettlementOnline" |
    "creditMemoSettlementCheque" | "creditMemoSettlementTotal" | "additionalAmount" | "totalAmount" |
    "refundAmount" | "actualAmount") =>
    months.reduce((total, month) => total + toMinorUnits(month[field]), 0n);
  const totals = {
    cash: fromMinorUnits(sum("cash")),
    online: fromMinorUnits(sum("online")),
    cheque: fromMinorUnits(sum("cheque")),
    regularCash: fromMinorUnits(sum("regularCash")),
    regularOnline: fromMinorUnits(sum("regularOnline")),
    regularCheque: fromMinorUnits(sum("regularCheque")),
    regularTotalAmount: fromMinorUnits(sum("regularTotalAmount")),
    creditMemoSettlementCash: fromMinorUnits(sum("creditMemoSettlementCash")),
    creditMemoSettlementOnline: fromMinorUnits(sum("creditMemoSettlementOnline")),
    creditMemoSettlementCheque: fromMinorUnits(sum("creditMemoSettlementCheque")),
    creditMemoSettlementTotal: fromMinorUnits(sum("creditMemoSettlementTotal")),
    additionalAmount: fromMinorUnits(sum("additionalAmount")),
    totalAmount: fromMinorUnits(sum("totalAmount")),
    refundAmount: fromMinorUnits(sum("refundAmount")),
    actualAmount: fromMinorUnits(sum("actualAmount")),
  };

  return {
    financialYearStart,
    periodStart: range.periodStart,
    periodEnd: range.periodEnd,
    months,
    totals,
  };
};

export const getFinancialYearReport = async (
  financialYearStart: number,
  db: ReportDbConnection = pool
): Promise<FinancialYearReport> => {
  const range = getFinancialYearRange(financialYearStart);
  const result = await db.query<FinancialYearMovementRow>(financialYearMovementsQuery, [
    range.periodStart,
    range.endExclusive,
    successfulPaymentStatuses,
  ]);
  return buildFinancialYearReport(financialYearStart, result.rows);
};
