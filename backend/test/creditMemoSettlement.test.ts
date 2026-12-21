import assert from "node:assert/strict";
import test from "node:test";
import {
  parseSettlementAmount,
  settlementStatus,
} from "../src/services/creditMemoSettlement.js";
import {
  canAccessCreditMemoSettlements,
  formatCreditMemoReceiptNumber,
} from "../src/routes/creditMemoSettlementRoutes.js";
import {
  withCreditMemoSettlementReceipts,
  type DailyReportSnapshot,
} from "../src/services/dailyReport.js";

test("Credit Memo amounts accept currency precision and reject invalid or non-positive values", () => {
  assert.equal(parseSettlementAmount("5000"), 500000n);
  assert.equal(parseSettlementAmount("0.01"), 1n);
  assert.equal(parseSettlementAmount(25.5), 2550n);
  assert.equal(parseSettlementAmount("0"), 0n);
  assert.equal(parseSettlementAmount("-1"), null);
  assert.equal(parseSettlementAmount("1.001"), null);
  assert.equal(parseSettlementAmount("1e3"), null);
});

test("settlement status progresses from pending through partial to settled", () => {
  assert.equal(settlementStatus(500000n, 0n), "PENDING");
  assert.equal(settlementStatus(500000n, 200000n), "PARTIALLY_PAID");
  assert.equal(settlementStatus(500000n, 500000n), "SETTLED");
});

test("receipt numbers keep at least eight digits without truncating large sequence values", () => {
  assert.equal(formatCreditMemoReceiptNumber("1"), "CMR-00000001");
  assert.equal(formatCreditMemoReceiptNumber("99999999"), "CMR-99999999");
  assert.equal(formatCreditMemoReceiptNumber("100000000"), "CMR-100000000");
});

test("Credit Memo Settlement access is limited to admins and receptionists", () => {
  assert.equal(canAccessCreditMemoSettlements("ADMIN"), true);
  assert.equal(canAccessCreditMemoSettlements("RECEPTIONIST"), true);
  assert.equal(canAccessCreditMemoSettlements("DY_DIRECTOR"), false);
  assert.equal(canAccessCreditMemoSettlements(undefined), false);
});

test("daily reports add date-filtered Credit Memo settlements once to regular receipts", async () => {
  let query = "";
  let values: unknown[] = [];
  const snapshot = {
    reportType: "DAILY",
    reportDate: "2026-12-20",
    periodStart: "2026-12-19T15:30:00.000Z",
    periodEnd: "2026-12-20T15:30:00.000Z",
    generatedAt: "2026-12-20T15:30:00.000Z",
    rooms: [],
    totals: { male: 0, female: 0, children: 0, otherGuests: 0, guests: 0, amount: 0 },
    summaries: {
      acVacantRooms: 0,
      nonAcVacantRooms: 0,
      acOccupancy: { male: 0, female: 0, children: 0, otherGuests: 0, guests: 0, amount: 0 },
      dormitoryOccupancy: { male: 0, female: 0, children: 0, otherGuests: 0, guests: 0, amount: 0 },
    },
    activity: [],
    feedback: [],
    payments: { cash: 100, upi: 50, online: 0, cheque: 0, total: 150 },
  } as DailyReportSnapshot;
  const db = {
    query: async (sql: string, params: unknown[]) => {
      query = sql;
      values = params;
      return { rows: [
        { payment_mode: "CASH", total: "25.00" },
        { payment_mode: "UPI", total: "10.00" },
        { payment_mode: "CHEQUE", total: "5.00" },
      ] };
    },
  };

  const result = await withCreditMemoSettlementReceipts(snapshot, db);
  assert.deepEqual(values, [snapshot.periodStart, snapshot.periodEnd]);
  assert.match(query, /credit_memo_settlement_transactions/);
  assert.deepEqual(result.payments.regular, {
    cash: 100, upi: 50, online: 0, cheque: 0, total: 150,
  });
  assert.deepEqual(result.payments.creditMemoSettlement, {
    cash: 25, upi: 10, online: 0, cheque: 5, total: 40,
  });
  assert.equal(result.payments.total, 190);
});
