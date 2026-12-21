import assert from "node:assert/strict";
import test from "node:test";

import {
  buildFinancialYearReport,
  getCurrentIndianFinancialYearStart,
  getFinancialYearRange,
  getFinancialYearReport,
} from "../src/services/financialYearReport.js";

const monthRows = (year: number) => {
  const starts = [
    "04", "05", "06", "07", "08", "09",
    "10", "11", "12", "01", "02", "03",
  ];
  return starts.map((month, index) => {
    const rowYear = year + (index >= 9 ? 1 : 0);
    return {
      month_start: `${rowYear}-${month}-01`,
      cash: "0",
      online: "0",
      cheque: "0",
      refunds: "0",
      unsupported_method_count: 0,
      unsupported_methods: [] as string[],
    };
  });
};

test("Indian financial years use April through March and leap-year February", () => {
  assert.deepEqual(getFinancialYearRange(2026), {
    periodStart: "2026-04-01",
    endExclusive: "2027-04-01",
    periodEnd: "2027-03-31",
  });
  assert.equal(
    (Date.parse("2028-04-01T00:00:00Z") - Date.parse("2027-04-01T00:00:00Z")) /
      (24 * 60 * 60 * 1000),
    366
  );

  const report = buildFinancialYearReport(2027, monthRows(2027));
  assert.deepEqual(
    report.months.map(({ month, year }) => `${month} ${year}`),
    [
      "April 2027", "May 2027", "June 2027", "July 2027",
      "August 2027", "September 2027", "October 2027", "November 2027",
      "December 2027", "January 2028", "February 2028", "March 2028",
    ]
  );
  assert.equal(report.months.length, 12);
});

test("current financial year switches at April 1 in India time", () => {
  assert.equal(
    getCurrentIndianFinancialYearStart(new Date("2026-03-31T18:29:59.000Z")),
    2025
  );
  assert.equal(
    getCurrentIndianFinancialYearStart(new Date("2026-03-31T18:30:00.000Z")),
    2026
  );
});

test("monthly and annual totals reconcile exactly, including negative actual amounts", () => {
  const rows = monthRows(2026);
  rows[0] = {
    ...rows[0],
    cash: "20000.10",
    online: "30000.20",
    cheque: "10000.30",
    additionalAmount: "0.00",
  };
  rows[1] = { ...rows[1], refunds: "60000.61" };

  const report = buildFinancialYearReport(2026, rows);
  assert.deepEqual(report.months[0], {
    month: "April",
    year: 2026,
    monthStart: "2026-04-01",
    cash: "20000.10",
    online: "30000.20",
    cheque: "10000.30",
    regularCash: "20000.10",
    regularOnline: "30000.20",
    regularCheque: "10000.30",
    regularTotalAmount: "60000.60",
    creditMemoSettlementCash: "0.00",
    creditMemoSettlementOnline: "0.00",
    creditMemoSettlementCheque: "0.00",
    creditMemoSettlementTotal: "0.00",
    additionalAmount: "0.00",
    totalAmount: "60000.60",
    refundAmount: "0.00",
    actualAmount: "60000.60",
  });
  assert.equal(report.months[1].actualAmount, "-60000.61");
  assert.equal(report.totals.totalAmount, "60000.60");
  assert.equal(report.totals.refundAmount, "60000.61");
  assert.equal(report.totals.actualAmount, "-0.01");
});

test("empty future financial years still return twelve zero months", () => {
  const report = buildFinancialYearReport(2030, monthRows(2030));
  assert.equal(report.months.length, 12);
  assert.ok(report.months.every((month) =>
    month.cash === "0.00" &&
    month.online === "0.00" &&
    month.cheque === "0.00" &&
    month.totalAmount === "0.00" &&
    month.refundAmount === "0.00" &&
    month.actualAmount === "0.00"
  ));
});

test("invalid years, missing months and unsupported payment methods fail explicitly", () => {
  assert.throws(() => getFinancialYearRange(9999), /valid financial-year/i);
  assert.throws(() => buildFinancialYearReport(2026, monthRows(2026).slice(1)), /all 12 months/i);

  const rows = monthRows(2026);
  rows[0] = { ...rows[0], unsupported_method_count: 1, unsupported_methods: ["BANK_TRANSFER"] };
  assert.throws(() => buildFinancialYearReport(2026, rows), /BANK_TRANSFER/);
});

test("report query uses exact selected-year bounds and successful payment statuses", async () => {
  const rows = monthRows(2024);
  let query = "";
  let values: unknown[] = [];
  const db = {
    query: async (sql: string, params: unknown[]) => {
      query = sql;
      values = params;
      return { rows };
    },
  };

  await getFinancialYearReport(2024, db);
  assert.deepEqual(values, [
    "2024-04-01",
    "2025-04-01",
    ["SUCCESS", "COMPLETED", "PAID", "RECEIVED"],
  ]);
  assert.match(query, /UPPER\(r\.refund_status\) = 'PROCESSED'/);
  assert.match(query, /memo\.refund_id = r\.id/);
  assert.match(query, /r\.processed_at::TIMESTAMPTZ AT TIME ZONE 'Asia\/Kolkata'/);
  assert.match(query, /UPPER\(p\.payment_status\) = ANY\(\$3::TEXT\[\]\)/);
  assert.match(query, /payment_method\) = 'CASH'/);
  assert.match(query, /payment_method\) IN \('ONLINE', 'UPI'\)/);
  assert.match(query, /payment_method\) = 'CHEQUE'/);
  assert.match(query, /FROM credit_memo_settlement_transactions/);
  assert.match(query, /payment_date >= \$1::DATE AND payment_date < \$2::DATE/);
});

test("Credit Memo collections are included once and remain separately categorized", () => {
  const rows = monthRows(2026);
  rows[0] = {
    ...rows[0],
    cash: "125.00",
    online: "35.00",
    cheque: "40.00",
    regular_cash: "100.00",
    regular_online: "10.00",
    regular_cheque: "0.00",
    credit_memo_settlement_cash: "25.00",
    credit_memo_settlement_online: "25.00",
    credit_memo_settlement_cheque: "40.00",
  };
  const report = buildFinancialYearReport(2026, rows);
  assert.equal(report.months[0].totalAmount, "200.00");
  assert.equal(report.months[0].regularTotalAmount, "110.00");
  assert.equal(report.months[0].creditMemoSettlementTotal, "90.00");
  assert.equal(report.totals.totalAmount, "200.00");
});
