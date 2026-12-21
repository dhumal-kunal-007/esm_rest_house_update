import assert from "node:assert/strict";
import test from "node:test";

import {
  allocateAmountByRoomCharges,
  aggregateRoomFinancialMovements,
  compareRoomFinancialOrder,
  countGuestRelationships,
  countOccupiedRoomDays,
  getReceiptMethodBucket,
  getRoomFinancialReport,
  getRoomFinancialPeriodRange,
  isReportableRefund,
  isSuccessfulPaymentStatus,
  normalizeGuestRelationship,
} from "../src/services/roomFinancialReport.js";

test("financial reports use the requested natural room order", () => {
  const requestedOrder = [
    "AC 1", "AC 2", "AC 3", "AC 4", "AC 5",
    "AC 11", "AC 12", "AC 13", "AC 14", "AC 15", "AC 16", "AC 17",
    "AC 18", "AC 19", "AC 20", "AC 21", "AC 22", "AC 23", "AC 24",
    "NAC 1", "NAC 2", "NAC 3", "NAC 4", "NAC 6", "NAC 7", "NAC 8",
    "DM 1", "DM 2", "DM 3", "DM 4", "DM 5", "DM 6", "DM 7", "DM 8",
    "DM 9", "DM 10", "DM 11", "DM 12", "DM 13", "DM 14", "DM 15",
    "HALL",
  ];
  const sorted = [...requestedOrder, "OTHER 1"].reverse().sort(compareRoomFinancialOrder);

  assert.deepEqual(sorted.slice(0, requestedOrder.length), requestedOrder);
  assert.equal(sorted[sorted.length - 1], "OTHER 1");
});

test("weekly reports use Monday through Sunday boundaries", () => {
  assert.deepEqual(
    getRoomFinancialPeriodRange("WEEKLY", "2026-03-04"),
    {
      periodStart: "2026-03-02",
      periodEnd: "2026-03-08",
      endExclusive: "2026-03-09",
      periodDays: 7,
    }
  );
});

test("monthly and financial-year denominators handle leap-year February", () => {
  assert.equal(getRoomFinancialPeriodRange("MONTHLY", "2028-02-14").periodDays, 29);
  assert.deepEqual(
    getRoomFinancialPeriodRange("ANNUAL", undefined, 2027),
    {
      periodStart: "2027-04-01",
      periodEnd: "2028-03-31",
      endExclusive: "2028-04-01",
      periodDays: 366,
    }
  );
});

test("period ranges reject invalid dates and missing annual years", () => {
  assert.throws(
    () => getRoomFinancialPeriodRange("MONTHLY", "2026-02-30"),
    /valid report date/i
  );
  assert.throws(
    () => getRoomFinancialPeriodRange("ANNUAL"),
    /financial-year start year/i
  );
});

test("occupied room-days are deduplicated and exclude cancelled and no-show stays", () => {
  const range = getRoomFinancialPeriodRange("WEEKLY", "2026-03-04");
  const occupiedDays = countOccupiedRoomDays(
    ["room-1", "room-2"],
    [
      { roomId: "room-1", checkInDate: "2026-03-01", checkOutDate: "2026-03-04", bookingStatus: "CHECKED_OUT" },
      { roomId: "room-1", checkInDate: "2026-03-03", checkOutDate: "2026-03-05", bookingStatus: "CHECKED_OUT" },
      { roomId: "room-1", checkInDate: "2026-03-06", checkOutDate: "2026-03-06", bookingStatus: "CHECKED_OUT" },
      { roomId: "room-1", checkInDate: "2026-03-02", checkOutDate: "2026-03-08", bookingStatus: "CANCELLED" },
      { roomId: "room-2", checkInDate: "2026-03-02", checkOutDate: "2026-03-08", bookingStatus: "NO_SHOW" },
      { roomId: "room-2", checkInDate: "2026-03-03", checkOutDate: null, bookingStatus: "CHECKED_IN" },
      { roomId: "inactive-room", checkInDate: "2026-03-02", checkOutDate: "2026-03-08", bookingStatus: "CHECKED_OUT" },
    ],
    range
  );

  assert.equal(occupiedDays.get("room-1"), 4);
  assert.equal(occupiedDays.get("room-2"), 0);
});

test("relationship totals count each checked-in guest once using guest-detail relationships", () => {
  const counts = countGuestRelationships([
    { guestId: "self-1", relationship: "SELF" },
    { guestId: "self-1", relationship: "SELF" },
    { guestId: "spouse-1", relationship: "WIFE" },
    { guestId: "mother-1", relationship: "MOTHER" },
    { guestId: "father-1", relationship: "FATHER" },
    { guestId: "child-1", relationship: "DAUGHTER" },
    { guestId: "guest-1", relationship: "OTHER" },
  ]);

  assert.deepEqual(counts, {
    self: 1,
    spouse: 1,
    mother: 1,
    father: 1,
    child: 1,
    guest: 1,
  });
  assert.equal(normalizeGuestRelationship("HUSBAND"), "spouse");
  assert.equal(normalizeGuestRelationship("SON"), "child");
});

test("UPI and ONLINE are both counted as online; unknown methods stay visible", () => {
  assert.equal(getReceiptMethodBucket(" UPI "), "online");
  assert.equal(getReceiptMethodBucket("online"), "online");
  assert.equal(getReceiptMethodBucket("CASH"), "cash");
  assert.equal(getReceiptMethodBucket("CHEQUE"), "cheque");
  assert.equal(getReceiptMethodBucket("BANK_TRANSFER"), "other");
});

test("payment status policy includes successful states and excludes partial or failed states", () => {
  assert.equal(isSuccessfulPaymentStatus("paid"), true);
  assert.equal(isSuccessfulPaymentStatus("COMPLETED"), true);
  assert.equal(isSuccessfulPaymentStatus("PARTIAL"), false);
  assert.equal(isSuccessfulPaymentStatus("FAILED"), false);
});

test("room charge allocation is proportional and reconciles every cent", () => {
  assert.deepEqual(
    allocateAmountByRoomCharges("10.00", [
      { roomId: "room-1", charge: "25.00" },
      { roomId: "room-2", charge: "75.00" },
    ]),
    [
      { roomId: "room-1", amount: 2.5 },
      { roomId: "room-2", amount: 7.5 },
    ]
  );
  assert.deepEqual(
    allocateAmountByRoomCharges("0.01", [
      { roomId: "room-1", charge: "1.00" },
      { roomId: "room-2", charge: "1.00" },
      { roomId: "room-3", charge: "1.00" },
    ]),
    [
      { roomId: "room-1", amount: 0.01 },
      { roomId: "room-2", amount: 0 },
      { roomId: "room-3", amount: 0 },
    ]
  );
});

test("processed refunds with a memo count in-period regardless of refund workflow", () => {
  const range = getRoomFinancialPeriodRange("MONTHLY", "2026-03-18");
  const eligible = {
    refundStatus: "PROCESSED",
    processedDate: "2026-03-12",
    hasMemo: true,
  };

  assert.equal(isReportableRefund(eligible, range), true);
  assert.equal(isReportableRefund({ ...eligible, refundStatus: "APPROVED" }, range), false);
  assert.equal(isReportableRefund({ ...eligible, refundStatus: "CALCULATED" }, range), false);
  assert.equal(isReportableRefund({ ...eligible, hasMemo: false }, range), false);
  assert.equal(isReportableRefund({ ...eligible, processedDate: "2026-04-01" }, range), false);
});

test("room totals reconcile receipts, cancellation refunds, and unallocated amounts", () => {
  const result = aggregateRoomFinancialMovements(["room-1"], [
    { roomId: "room-1", movementType: "RECEIPT", paymentMethod: "UPI", amount: "12.10" },
    { roomId: "room-1", movementType: "RECEIPT", paymentMethod: "ONLINE", amount: "3.20" },
    { roomId: "room-1", movementType: "RECEIPT", paymentMethod: "CASH", amount: "5.00" },
    { roomId: "room-1", movementType: "RECEIPT", paymentMethod: "CHEQUE", amount: "2.00" },
    { roomId: "room-1", movementType: "REFUND", paymentMethod: null, amount: "4.30" },
    { roomId: null, movementType: "RECEIPT", paymentMethod: "CASH", amount: "7.00" },
    { roomId: "inactive-room", movementType: "REFUND", paymentMethod: null, amount: "1.00" },
  ]);

  assert.deepEqual(result.byRoom.get("room-1"), {
    online: 15.3,
    cash: 5,
    cheque: 2,
    other: 0,
    totalReceipts: 22.3,
    cancellationRefunds: 4.3,
    netReceipts: 18,
  });

  test("weekly, monthly and annual collections include separate Credit Memo receipts exactly once", async () => {
    const queries: string[] = [];
    const db = {
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes("GROUP BY UPPER(payment_mode)")) {
          return { rows: [{ payment_mode: "CASH", total: "25.00" }] };
        }
        if (sql.includes("FROM payments p")) {
          return { rows: [
            { movement_id: "payment-1", room_id: null, movement_type: "RECEIPT", payment_method: "CASH", amount: "100.00", charge_weight: null },
            { movement_id: "CM-settlement-1", room_id: null, movement_type: "RECEIPT", payment_method: "CASH", amount: "25.00", charge_weight: null },
          ] };
        }
        return { rows: [] };
      },
    };
    for (const period of [
      { type: "WEEKLY" as const, year: undefined },
      { type: "MONTHLY" as const, year: undefined },
      { type: "ANNUAL" as const, year: 2026 },
    ]) {
      const report = await getRoomFinancialReport(period.type, "2026-12-20", period.year, db);
      assert.equal(report.totals.totalReceipts, 125);
      assert.equal(report.collectionBreakdown.regularBooking.totalReceipts, 100);
      assert.equal(report.collectionBreakdown.creditMemoSettlement.cash, 25);
      assert.equal(report.collectionBreakdown.creditMemoSettlement.totalReceipts, 25);
    }
    assert.ok(queries.some((sql) => sql.includes("UNION ALL") && sql.includes("credit_memo_settlement_transactions")));
  });
  assert.equal(result.unallocated.cash, 7);
  assert.equal(result.unallocated.cancellationRefunds, 1);
  assert.equal(result.totals.totalReceipts, 29.3);
  assert.equal(result.totals.cancellationRefunds, 5.3);
  assert.equal(result.totals.netReceipts, 24);
  assert.equal(
    result.totals.netReceipts,
    result.totals.totalReceipts - result.totals.cancellationRefunds
  );
});
