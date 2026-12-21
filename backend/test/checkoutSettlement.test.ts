import assert from "node:assert/strict";
import test from "node:test";
import { calculateCheckoutSettlement } from "../src/services/checkoutSettlement.js";

test("collects original balance and approved late charges before checkout", () => {
  const quote = calculateCheckoutSettlement(2000, 500, 0, 150);
  assert.equal(quote.original_paid, 500);
  assert.equal(quote.delayed_checkout_charges, 150);
  assert.equal(quote.total_payable, 2150);
  assert.equal(quote.amount_due, 1650);
});

test("settlement payments are not double counted", () => {
  const quote = calculateCheckoutSettlement(2000, 500, 300, 0);
  assert.equal(quote.original_paid, 500);
  assert.equal(quote.amount_due, 1200);
});

test("Credit Memo principal is excluded from checkout due while late charges remain payable", () => {
  const noLateCharge = calculateCheckoutSettlement(50, 0, 0, 0, true);
  assert.equal(noLateCharge.is_credit_memo, true);
  assert.equal(noLateCharge.total_payable, 0);
  assert.equal(noLateCharge.amount_due, 0);

  const lateCharge = calculateCheckoutSettlement(50, 0, 5, 20, true);
  assert.equal(lateCharge.original_paid, 0);
  assert.equal(lateCharge.total_payable, 20);
  assert.equal(lateCharge.amount_due, 15);
});
