import { Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "../src/App";
import "../src/index.css";

localStorage.setItem("esm-auth-token", "test-session");
sessionStorage.setItem("esm-receptionist-menu-page", JSON.stringify({ userId: "receptionist", page: "recent-bookings" }));
let savedInvoiceNumber = "";
Object.defineProperty(window, "electronAPI", { value: {
  saveInvoicePdf: async (number: string, reference: string) => {
    savedInvoiceNumber = number;
    return { filePath: `C:/test/${reference}/${number}.pdf` };
  },
} });

const dates = { check_in_date: "2026-12-13", check_out_date: "2026-12-15" };
const applicant = { full_name: "Test Applicant", applicant_type: "EX_SERVICEMAN", mobile: "9000000001", aadhaar_last4: "4321", has_document: true };
const guest = { id: "guest-1", guest_name: "Test Guest", gender: "MALE", relationship: "SELF", age: 50, has_document: true };
const guestTwo = { ...guest, id: "guest-2", guest_name: "Second Guest", gender: "FEMALE", relationship: "SPOUSE" };
const wholeRoom = { guest_id: guest.id, guest_name: guest.guest_name, room_id: "authority", room_number: "AC 22", category_name: "AC", guest_type: "ESM" };
const dormBeds = [
  { ...wholeRoom, room_id: "dm-7", room_number: "DM 7", category_name: "DORMITORY", bed_id: "bed-7", bed_number: 7 },
  { ...wholeRoom, guest_id: guestTwo.id, guest_name: guestTwo.guest_name, room_id: "dm-4", room_number: "DM 4", category_name: "DORMITORY", bed_id: "bed-2", bed_number: 2, guest_type: "SERVING" },
];
const pricing = { totalAmount: 200, guestType: "ESM", accommodationDays: 2 };
const invoice = { invoice_number: "00001234", invoice_type: "CASH_MEMO", invoice_date: dates.check_in_date, amount: 125 };
const savedPayment = { id: "payment-1", amount: 125, total_paid: 200, payment_method: "UPI", payment_date: dates.check_in_date, transaction_number: "TX-123" };
let stage = "PAYMENT";
const posts: { path: string; body: Record<string, unknown> }[] = [];

window.fetch = async (input, options) => {
  const url = new URL(String(input), location.href);
  const path = url.pathname;
  if (path.endsWith("/auth/me")) return Response.json({ success: true, user: { id: "receptionist", full_name: "Receptionist", username: "test", role_name: "RECEPTIONIST" } });
  if (path.endsWith("/dashboard/summary")) return Response.json({ success: true, recentBookings: [
    { id: "authority-booking", booking_reference: "ESM-AUTH", guest_name: guest.guest_name, booking_status: "PENDING_APPROVAL", approval_status: "APPROVED", booking_type: "ADVANCE", room_number: "AC 22", resume_step: "PAYMENT", ...dates, expected_check_out_date: dates.check_out_date },
    { id: "dorm-booking", booking_reference: "ESM-DM", guest_name: guestTwo.guest_name, booking_status: "PENDING_APPROVAL", approval_status: "APPROVED", booking_type: "CURRENT", room_number: "DM 7, DM 4", resume_step: "ROOM_LOCKED", ...dates, expected_check_out_date: dates.check_out_date },
  ] });
  if (path.endsWith("/resume")) {
    const dorm = path.includes("dorm-booking");
    return Response.json({ success: true, current_step: dorm ? "ROOM_LOCKED" : stage,
      booking: { ...dates, booking_reference: dorm ? "ESM-DM" : "ESM-AUTH", booking_type: dorm ? "CURRENT" : "ADVANCE", approval_status: "APPROVED", service_member: applicant, guests: dorm ? [guest, guestTwo] : [guest] },
      accepted_accommodation: dorm ? dormBeds : [wholeRoom], pricing,
      payment: dorm || stage !== "PAYMENT" ? savedPayment : { ...savedPayment, id: "prior-payment", amount: 75, total_paid: 75 },
      invoice: dorm || stage === "ROOM_LOCKED" ? invoice : null,
    });
  }
  if (options?.method === "POST") {
    posts.push({ path, body: JSON.parse(String(options.body)) });
    if (path.endsWith("/payments")) stage = "INVOICE";
    if (path.endsWith("/invoices")) stage = "ROOM_LOCKED";
    return Response.json({ success: true });
  }
  return Response.json({ success: true, rooms: [], capacities: [] });
};

createRoot(document.getElementById("root")!).render(<Suspense fallback={null}><App /></Suspense>);

const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
async function until<T>(find: () => T | undefined | null, description: string) {
  for (let i = 0; i < 100; i++) {
    const result = find();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out waiting for ${description}`);
}
const button = (label: string) => until(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label && !item.disabled), label);
const panel = (label: string) => until(() => document.querySelector<HTMLElement>(`.receptionist-resume-payment[aria-label="${label}"]`), label);

async function run() {
  (await button("Continue to Payment")).click();
  const paymentPanel = await panel("Payment");
  const dashboard = document.querySelector<HTMLElement>(".receptionist-static-dashboard");
  assert(dashboard?.contains(paymentPanel), "Payment escaped the current receptionist dashboard");
  for (const text of ["ESM-AUTH", "Test Applicant", "Test Guest", "AC 22", "XXXX XXXX 4321"]) {
    assert(dashboard?.textContent?.includes(text), `Missing saved detail ${text}`);
  }
  const workspace = document.querySelector<HTMLElement>(".receptionist-resume")!;
  assert(workspace.clientHeight > 400, "Resumed layout is clipped to the room controls row");
  assert(!workspace.querySelector(".receptionist-resume-details input"), "Approved guest details are editable");
  assert(paymentPanel.querySelector<HTMLInputElement>("input[type=number]")?.value === "125", "Outstanding balance was not prefilled");
  (await button("Record Payment")).click();
  await panel("Invoice");
  assert(posts[0]?.body.booking_id === "authority-booking" && posts[0].body.amount === 125, "Payment did not use the saved booking and outstanding amount");
  (await button("Generate Invoice")).click();
  await panel("Booking Confirmation");
  assert(posts[1]?.body.payment_id === "payment-1", "Invoice did not use the saved payment");
  assert(document.querySelector(".receptionist-resume-invoice-print")?.textContent?.includes("00001234"), "Generated invoice is unavailable for printing");
  await button("Confirm Booking");
  await button("Print Invoice");
  await until(() => dashboard?.textContent?.includes("C:/test/ESM-AUTH/00001234.pdf"), "saved invoice PDF");
  assert(savedInvoiceNumber === "00001234" && posts.length === 2, "Saving the invoice PDF unexpectedly confirmed the booking");
  (await button("Confirm Booking")).click();
  await until(() => document.querySelector(".receptionist-static-status")?.textContent?.includes("Booking ESM-AUTH confirmed."), "confirmation on the main dashboard");
  assert(posts[2]?.body.booking_id === "authority-booking", "Room lock did not use the saved booking");
  assert(!document.querySelector(".receptionist-resume"), "The completed booking stayed open");
  assert(document.querySelector(".receptionist-static-tabs .active")?.textContent === "Current Booking", "The dashboard did not start a Current Booking");
  assert(document.querySelector<HTMLInputElement>('.applicant-grid input')?.value === "", "The new applicant form is not empty");
  (await until(() => document.querySelector<HTMLButtonElement>('button[aria-label="More options"]'), "More options")).click();
  (await button("Recent Bookings")).click();
  (await button("Continue to Room Lock")).click();
  await panel("Booking Confirmation");
  assert(workspace !== document.querySelector(".receptionist-resume"), "Old booking workspace was retained");
  const details = document.querySelector(".receptionist-resume-details")?.textContent;
  for (const text of ["DM 7 · Bed 7", "DM 4 · Bed 2", "Second Guest", "Serving"]) assert(details?.includes(text), `Missing dorm assignment ${text}`);
  assert(posts.length === 3, "Opening a saved booking unexpectedly wrote records");
}

void run().then(
  () => { document.getElementById("result")!.textContent = "PASS"; },
  (error: unknown) => { document.getElementById("result")!.textContent = `FAIL: ${String(error)}`; }
);
