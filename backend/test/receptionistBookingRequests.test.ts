import assert from "node:assert/strict";
import test from "node:test";
import {
  beginBookingRequest, continueBookingRequest, saveBookingRequest, type BookingProgress,
} from "../../frontend/src/receptionistBookingRequest.js";

const user = "receptionist";
const bookingKey = "00000000-0000-4000-8000-000000000001";
function fixture(failures: Record<string, "before" | "after"> = {}) {
  const state: BookingProgress = {
    key: bookingKey, id: "booking", booking_reference: "ESM-TEST", booking_status: "PENDING_APPROVAL",
    approval_status: "PENDING", guest_ids: ["guest"], accepted_guest_ids: [],
    requires_authority_approval: false, total_amount: null, payment_id: null,
    payment_amount: null, payment_total_paid: null, invoice_id: null, allotted: false,
    intent: {
      guestType: "ESM", category: "AC", requiresAuthorityApproval: false,
      selections: [{ roomId: "room", bedId: null, guestType: "ESM" }],
      paymentMethod: "CASH", cashAmountReceived: null, transactionNumber: "", chequeDate: null,
      paymentDate: "2026-12-15", invoiceType: "CASH_MEMO", invoiceDate: "2026-12-15",
    },
  };
  const submitted: string[] = [];
  const committed: string[] = [];
  const read = async (key: string) => {
    assert.equal(key, bookingKey);
    return structuredClone(state);
  };
  const post = async (path: string, key: string, body: Record<string, unknown>) => {
    assert.equal(key, bookingKey);
    const step = path.split("/").at(-1)!;
    submitted.push(step);
    const failure = failures[step];
    delete failures[step];
    if (failure === "before") throw new Error("Server error before commit");

    if (step === "acceptances") state.accepted_guest_ids = ["guest"];
    if (step === "pricing") state.total_amount = "50.00";
    if (step === "approve") state.approval_status = "APPROVED";
    if (step === "payments") {
      assert.equal(body.amount, 50);
      assert.equal(state.payment_id, null, "payment must be recorded only once");
      state.payment_id = "payment";
      state.payment_amount = "50.00";
      state.payment_total_paid = "50.00";
    }
    if (step === "invoices") {
      assert.equal(body.payment_id, "payment");
      assert.equal(state.invoice_id, null, "invoice must be recorded only once");
      state.invoice_id = "invoice";
    }
    if (step === "lock") state.allotted = true;
    committed.push(step);
    if (failure === "after") throw new Error("Response lost after commit");
  };
  const submit = async () => continueBookingRequest(await read(bookingKey), user, read, post);
  return { state, submitted, committed, submit };
}

test("retries and reloads retain the same request key and server booking id", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const stored = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => stored.set(name, value),
  } });
  try {
    const scope = "server:" + user;
    const first = beginBookingRequest(scope);
    assert.match(first.key, /^[0-9a-f-]{36}$/);
    assert.deepEqual(beginBookingRequest(scope), first);
    saveBookingRequest(scope, { ...first, bookingId: "booking" });
    assert.deepEqual(beginBookingRequest(scope), { ...first, bookingId: "booking" });
    assert.notEqual(beginBookingRequest("another-receptionist").key, first.key);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("a lost payment response retries the payment, invoice and allotment without charging twice", async () => {
  const { submit, state, submitted } = fixture({ payments: "after" });
  await assert.rejects(submit(), /Response lost/);
  assert.equal(state.payment_id, "payment");
  assert.equal((await submit()).next, "COMPLETE");
  assert.equal(state.allotted, true);
  assert.deepEqual(submitted, ["acceptances", "pricing", "approve", "payments", "invoices", "lock"]);
});

test("a failed invoice retries only the invoice with the saved payment", async () => {
  const { submit, submitted, committed } = fixture({ invoices: "before" });
  await assert.rejects(submit(), /Server error/);
  assert.equal((await submit()).next, "COMPLETE");
  assert.deepEqual(submitted.slice(-4), ["payments", "invoices", "invoices", "lock"]);
  assert.equal(committed.filter((step) => step === "invoices").length, 1);
});

test("a lost invoice response opens the saved invoice without regenerating it", async () => {
  const { submit, submitted } = fixture({ invoices: "after" });
  await assert.rejects(submit(), /Response lost/);
  assert.equal((await submit()).next, "COMPLETE");
  assert.equal(submitted.filter((step) => step === "invoices").length, 1);
});

test("a failed allotment lock retries without repeating the paid invoice", async () => {
  const { submit, state, submitted } = fixture({ lock: "before" });
  await assert.rejects(submit(), /Server error/);
  assert.equal(state.invoice_id, "invoice");
  assert.equal(state.allotted, false);
  assert.equal((await submit()).next, "COMPLETE");
  assert.equal(submitted.filter((step) => step === "invoices").length, 1);
  assert.equal(submitted.filter((step) => step === "lock").length, 2);
});

test("partial payment leaves allotment for the resumed payment workflow", async () => {
  const { submit, state, submitted } = fixture();
  state.accepted_guest_ids = ["guest"];
  state.total_amount = "50.00";
  state.approval_status = "APPROVED";
  state.payment_id = "partial-payment";
  state.payment_amount = "20.00";
  state.payment_total_paid = "20.00";
  state.invoice_id = "partial-invoice";
  assert.equal((await submit()).next, "RESUME");
  assert.equal(state.allotted, false);
  assert.equal(submitted.includes("lock"), false);
});

test("retired authority requests stay blocked until approved, then use payment review", async () => {
  const pending = fixture();
  pending.state.requires_authority_approval = true;
  await assert.rejects(pending.submit(), /retired approval workflow/);
  assert.deepEqual(pending.submitted, []);

  const approved = fixture();
  approved.state.requires_authority_approval = true;
  approved.state.approval_status = "APPROVED";
  assert.equal((await approved.submit()).next, "RESUME");
  assert.deepEqual(approved.submitted, ["acceptances", "pricing"]);
});
