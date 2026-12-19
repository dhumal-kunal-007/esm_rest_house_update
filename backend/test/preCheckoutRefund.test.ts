import assert from "node:assert/strict";
import test from "node:test";

import {
  calculatePreCheckoutRefund,
  createPreCheckoutMemoNumber,
  isSupportedPassbookDocument,
  validatePreCheckoutRefundInput,
} from "../src/services/preCheckoutRefund.js";

const validInput = {
  originalAmount: "2000.00",
  refundAmount: "1500.00",
  reason: "Early departure",
  bankDetails: {
    accountHolder: "Applicant Name",
    bankName: "State Bank",
    branch: "Pune",
    accountNumber: "123456789012",
    ifsc: "SBIN0001234",
  },
  confirmAccountNumber: "123456789012",
  passbookProvided: true,
};

test("full and partial refunds calculate exact deduction amounts", () => {
  assert.deepEqual(calculatePreCheckoutRefund("2000.00", "2000"), {
    originalAmount: 2000,
    refundAmount: 2000,
    deductionAmount: 0,
  });
  assert.deepEqual(calculatePreCheckoutRefund("2000.00", "1500.25"), {
    originalAmount: 2000,
    refundAmount: 1500.25,
    deductionAmount: 499.75,
  });
});

test("invalid refund amounts are rejected without negative deductions", () => {
  for (const amount of ["0", "-1", "2000.01", "abc", "1.999"]) {
    assert.equal(calculatePreCheckoutRefund("2000.00", amount), null, amount);
  }
});

test("required bank details, account confirmation, and passbook are validated", () => {
  assert.deepEqual(validatePreCheckoutRefundInput(validInput), []);
  assert.ok(validatePreCheckoutRefundInput({
    ...validInput,
    bankDetails: { ...validInput.bankDetails, bankName: "" },
  }).some((error) => error.includes("bank details")));
  assert.ok(validatePreCheckoutRefundInput({
    ...validInput,
    confirmAccountNumber: "123456789999",
  }).some((error) => error.includes("do not match")));
  assert.ok(validatePreCheckoutRefundInput({
    ...validInput,
    passbookProvided: false,
  }).some((error) => error.includes("Passbook")));
});

test("passbook uploads must match supported PDF or image signatures", () => {
  assert.equal(isSupportedPassbookDocument("application/pdf", Buffer.from("%PDF-1.7")), true);
  assert.equal(isSupportedPassbookDocument("application/pdf", Buffer.from("not pdf")), false);
  assert.equal(isSupportedPassbookDocument("image/jpeg", Buffer.from([0xff, 0xd8, 0xff])), true);
  assert.equal(isSupportedPassbookDocument("image/png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), true);
  assert.equal(isSupportedPassbookDocument("image/gif", Buffer.from("GIF89a")), false);
});

test("memo numbers keep the existing prefix and are unique per refund", () => {
  const generatedAt = new Date("2026-12-19T12:00:00.000Z");
  const first = createPreCheckoutMemoNumber(
    "12345678-1234-4234-8234-123456789abc",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    generatedAt,
  );
  const second = createPreCheckoutMemoNumber(
    "12345678-1234-4234-8234-123456789abc",
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    generatedAt,
  );
  assert.match(first, /^RM-\d{8}-[A-F0-9]{12}-[A-F0-9]{8}$/);
  assert.notEqual(first, second);
});
