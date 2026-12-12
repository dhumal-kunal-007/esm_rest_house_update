// Run through Vite at /test/booking-cancellation.html. Only synthetic data is used.
import { createRoot } from "react-dom/client";
import "../src/index.css";
import BookingCancellation from "../src/pages/BookingCancellation";
import type { User } from "../src/App";

const booking = {
  booking_id: "00000000-0000-0000-0000-000000000001",
  booking_reference: "TEST-01",
  booking_type: "ADVANCE",
  booking_person_name: "Sample Applicant",
  room_details: "NAC 4",
  number_of_guests: 1,
  check_in_date: "2026-12-15",
  check_out_date: "2026-12-17",
};
const quote = {
  ...booking,
  total_amount: "800.00", amount_paid: "500.00",
  scheduled_check_in_at: "2026-12-15T07:30:00.000Z",
  cancelled_at: "2026-12-14T07:29:59.999Z",
  cancellation_rule: "More than 24 hours before check-in · 25% of the booking amount",
  rule_code: "PERCENT_25", cancellation_charge: "200.00", refund_amount: "300.00",
  quote_key: "first",
};
const changed = {
  ...quote,
  cancelled_at: "2026-12-14T07:30:00.000Z",
  cancellation_rule: "24 hours or less before check-in · one day’s room charges",
  rule_code: "ONE_DAY", cancellation_charge: 400, refund_amount: 100,
  quote_key: "updated",
};
const cancellation = {
  ...changed,
  id: "cancel-1", refund_id: "refund-1", memo_number: "TEST-MEMO-1", refund_status: "PENDING",
  cancellation_reason: "Travel plans changed", cancelled_at: "2026-12-14T07:30:15.000Z",
};
const legacy = {
  ...cancellation, booking_id: "older", booking_reference: "OLD",
  total_amount: null, scheduled_check_in_at: null, cancellation_rule: null, rule_code: null,
};
const other = { ...booking, booking_id: "other", booking_reference: "TEST-02" };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(condition: () => unknown) {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await pause(25);
  }
  throw new Error("Timed out waiting for " + String(condition));
}
const posts: string[] = [];
const response = (result: unknown, status = 200) => Response.json(result, { status });
window.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/eligible")) return response({ bookings: [booking, other] });
  if (url.endsWith("/history")) return response({ cancellations: [cancellation, legacy] });
  if (url.endsWith("/other/quote")) return response({ message: "Check-in time is not configured." }, 422);
  if (url.endsWith("/quote")) return response({ quote });
  if (init?.method === "POST" && init.body instanceof FormData) {
    const payload = JSON.parse(String(init.body.get("payload")));
    posts.push(payload.quote_key);
    await pause(100);
    return posts.length === 1
      ? response({ message: "Review the changed deduction and confirm again.", quote: changed }, 409)
      : response({ cancellation });
  }
  throw new Error("Unexpected request");
};

const form = () => document.querySelector<HTMLElement>(".booking-cancellation-form")!;
const confirmButton = () => document.querySelector<HTMLButtonElement>(".booking-cancellation-actions .primary-action");
const select = (index: number) => document.querySelectorAll<HTMLButtonElement>(".booking-cancellation-list button")[index].click();
const verify = (value: unknown, name: string) => { if (!value) throw new Error(name); };
const fits = () => {
  const bounds = form().getBoundingClientRect();
  const action = confirmButton()!.getBoundingClientRect();
  verify(action.bottom <= bounds.bottom && action.right <= bounds.right, "actions outside form");
  verify(document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth, "page scroll");
};
const fill = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
};
async function run() {
  createRoot(document.getElementById("root")!).render(<BookingCancellation
    user={{ id: "test", name: "Test", role: "RECEPTIONIST" } as User}
    initialBookingId={booking.booking_id}
    onBack={() => {}}
  />);
  await waitFor(confirmButton);
  const shown = form().textContent!;
  for (const expected of ["Sample Applicant", "NAC 4", "13:00:00 IST", "12:59:59 IST", "₹800.00", "₹500.00", "₹200.00", "₹300.00", "25%"]) {
    verify(shown.includes(expected), "Missing " + expected);
  }
  fits();
  confirmButton()!.click();
  await pause(20);
  verify(!posts.length && form().textContent?.includes("Enter the cancellation reason"), "missing reason accepted");
  fill(form().querySelector("textarea")!, cancellation.cancellation_reason);
  for (const file of form().querySelectorAll<HTMLInputElement>('input[type="file"]')) {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["test"], "sample.pdf", { type: "application/pdf" }));
    file.files = transfer.files;
    file.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const inputs = form().querySelectorAll<HTMLInputElement>(".booking-cancellation-bank input");
  ["Test", "Bank", "Branch", "TEST0123456", "123456789"].forEach((value, index) => fill(inputs[index], value));
  await pause(50);
  confirmButton()!.click();
  confirmButton()!.click();
  await waitFor(() => form().textContent?.includes("Review"));
  verify(posts.join(",") === "first" && form().textContent?.includes("₹100.00") && form().textContent?.includes("Review"), "reconfirmation or duplicate prevention");
  fits();
  confirmButton()!.click();
  await waitFor(() => form().textContent?.includes("Booking Cancelled"));
  verify(posts.join(",") === "first,updated" && !confirmButton(), "stale quote or document loss");
  verify(form().textContent?.includes("13:00:15 IST") && form().textContent?.includes(cancellation.cancellation_reason), "final receipt");
  verify(form().querySelector(".booking-cancellation-actions button"), "missing print action");
  const printable = document.querySelector(".cancellation-refund-printable")!;
  for (const field of ["TEST-MEMO-1", "one day", "₹400.00", "₹100.00", "Travel plans changed"]) {
    verify(printable.textContent?.includes(field), "memo missing " + field);
  }
  select(0);
  await pause(60);
  verify(form().textContent?.includes("not configured") && !confirmButton(), "unconfigured check-in");
  document.querySelectorAll<HTMLButtonElement>(".cancellation-list-tabs button")[1].click();
  await pause(60);
  select(0);
  await pause(60);
  verify(!confirmButton() && form().textContent?.includes("₹100.00"), "history is not read-only");
  select(1);
  await pause(60);
  verify(!confirmButton() && form().textContent?.includes("Not recorded"), "legacy history");
  document.title = `CANCELLATION_PASS ${innerWidth}x${innerHeight}`;
}
run().catch((error) => { document.title = `CANCELLATION_ERROR ${error}`; });
