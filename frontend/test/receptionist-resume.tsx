import { Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "../src/App";
import type { BookingProgress } from "../src/receptionistBookingRequest";
import "../src/index.css";

localStorage.setItem("esm-auth-token", "test-session");
sessionStorage.setItem("esm-receptionist-menu-page", JSON.stringify({ userId: "receptionist", page: "recent-bookings" }));
let savedInvoiceNumber = "";
let pdfAttempts = 0;
let lastCopyId: string | undefined;
Object.defineProperty(window, "electronAPI", { value: {
  saveBookingDocuments: async () => ({ files: [] }),
  saveInvoicePdf: async (number: string, reference: string, copyId?: string) => {
    if (++pdfAttempts === 1) throw new Error("Test output folder unavailable");
    assert(document.querySelector(".receptionist-resume-invoice-print")?.textContent?.includes("12:15:23 IST"),
      "Saved invoice is missing the actual issuance time");
    savedInvoiceNumber = number;
    lastCopyId = copyId;
    return { filePath: `C:/test/${number}${copyId ? `-${copyId}` : ""}.pdf` };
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
const authorityReference = "ESM-202612150001";
const references = { CURRENT: "ESM-202612150002", ADVANCE: "ESM-202612150003" };
const issuedAt = "2026-12-15T06:45:23.000Z";
const invoice = { invoice_number: "00001234", invoice_type: "CASH_MEMO", invoice_date: dates.check_in_date, amount: 125 };
const savedPayment = { id: "payment-1", amount: 125, total_paid: 200, payment_method: "UPI", payment_date: dates.check_in_date, transaction_number: "TX-123" };
let stage = "PAYMENT";
let invoiceAttempts = 0;
const posts: { path: string; body: Record<string, unknown> }[] = [];
const confirmedReferences = new Map<string, string>();
const availabilityQueries: URLSearchParams[] = [];
const direct = new Map<string, {
  type: string; checkInTime: string; checkOutTime: string;
  key: string; intent: BookingProgress["intent"]; accepted?: boolean; priced?: boolean; approved?: boolean;
  payment?: typeof savedPayment; invoice?: typeof invoice;
}>();
let loseDirectPaymentReply = true;
let failDirectLock = true;

window.fetch = async (input, options) => {
  const url = new URL(String(input), location.href);
  const path = url.pathname;
  if (path.includes("/bookings/direct/")) {
    const identifier = path.split("/").at(-1)!;
    const entry = [...direct].find(([id, booking]) => id === identifier || booking.key === identifier);
    if (!entry) return Response.json({ message: "Not found" }, { status: 404 });
    const [id, booking] = entry;
    const progress: BookingProgress = {
      key: booking.key, id, intent: booking.intent, booking_reference: id,
      booking_status: confirmedReferences.has(id) ? "ALLOTTED" : "PENDING_APPROVAL",
      approval_status: booking.approved ? "APPROVED" : "PENDING", guest_ids: [guest.id],
      accepted_guest_ids: booking.accepted ? [guest.id] : [], requires_authority_approval: false,
      total_amount: booking.priced ? pricing.totalAmount : null, payment_id: booking.payment?.id ?? null,
      payment_amount: booking.payment?.amount ?? null, payment_total_paid: booking.payment?.total_paid ?? null,
      invoice_id: booking.invoice?.invoice_number ?? null, allotted: confirmedReferences.has(id),
    };
    return Response.json(progress);
  }
  if (path.endsWith("/auth/me")) return Response.json({ success: true, user: { id: "receptionist", full_name: "Receptionist", username: "test", role_name: "RECEPTIONIST" } });
  if (path.endsWith("/dashboard/summary")) return Response.json({ success: true, recentBookings: [
    { id: "authority-booking", booking_reference: "ESM-AUTH", guest_name: guest.guest_name, booking_status: "PENDING_APPROVAL", approval_status: "APPROVED", booking_type: "ADVANCE", room_number: "AC 22", resume_step: "PAYMENT", ...dates, expected_check_out_date: dates.check_out_date },
    { id: "dorm-booking", booking_reference: "ESM-DM", guest_name: guestTwo.guest_name, booking_status: "PENDING_APPROVAL", approval_status: "APPROVED", booking_type: "CURRENT", room_number: "DM 7, DM 4", resume_step: "ROOM_LOCKED", ...dates, expected_check_out_date: dates.check_out_date },
  ] });
  if (path.endsWith("/resume")) {
    const id = path.split("/").at(-2)!;
    const reference = confirmedReferences.get(id);
    const booking = direct.get(id);
    if (booking) return Response.json({ success: true,
      current_step: reference ? "CONFIRMED" : (booking.payment?.total_paid ?? 0) < 200 ? "PAYMENT" : "ROOM_LOCKED",
      booking: { ...dates, booking_reference: reference ?? id, booking_type: booking.type, approval_status: "APPROVED", service_member: applicant, guests: [guest] },
      accepted_accommodation: [{ ...wholeRoom, room_id: "ac", room_number: "AC 1" }],
      progress_data: { check_in_time: booking.checkInTime, expected_check_out_time: booking.checkOutTime },
      pricing, payment: booking.payment, invoice: reference ? { ...booking.invoice, invoice_number: reference, generated_at: issuedAt } : booking.invoice,
      invoice_copies: reference && booking.invoice?.amount === 125 ? [
        { ...invoice, ...savedPayment, id: "latest-copy", payment_id: booking.payment?.id, invoice_number: reference, generated_at: issuedAt },
        { ...invoice, ...savedPayment, id: "previous-copy", payment_id: "previous-payment", invoice_number: reference, amount: 75, generated_at: issuedAt },
      ] : [],
    });
    const dorm = path.includes("dorm-booking");
    return Response.json({ success: true, current_step: reference ? "CONFIRMED" : dorm ? "ROOM_LOCKED" : stage,
      booking: { ...dates, booking_reference: reference ?? (dorm ? "ESM-DM" : "ESM-AUTH"), booking_type: dorm ? "CURRENT" : "ADVANCE", approval_status: "APPROVED", service_member: applicant, guests: dorm ? [guest, guestTwo] : [guest] },
      accepted_accommodation: dorm ? dormBeds : [wholeRoom], pricing,
      payment: dorm || stage !== "PAYMENT" ? savedPayment : { ...savedPayment, id: "prior-payment", amount: 75, total_paid: 75 },
      invoice: reference ? { ...invoice, invoice_number: reference, generated_at: issuedAt } : dorm || stage === "ROOM_LOCKED" ? invoice : null,
    });
  }
  if (options?.method === "POST") {
    const body = JSON.parse(options.body instanceof FormData ? String(options.body.get("booking_payload")) : String(options.body));
    posts.push({ path, body });
    if (path.endsWith("/bookings")) {
      const id = `ESM-TEST-${body.booking_type}`;
      const key = new Headers(options.headers).get("Idempotency-Key");
      if (!key || direct.has(id)) throw new Error("Booking must be created once with an idempotency key.");
      direct.set(id, { type: body.booking_type, checkInTime: body.check_in_time, checkOutTime: body.expected_check_out_time,
        key, intent: body.direct_booking_intent });
      return Response.json({ booking: { id, booking_reference: id }, guests: [guest] });
    }
    const directBooking = direct.get(body.booking_id ?? path.split("/").at(-2));
    if (directBooking && new Headers(options.headers).get("Idempotency-Key") !== directBooking.key) {
      throw new Error("A direct booking step used a different request key.");
    }
    if (directBooking && path.endsWith("/acceptances")) directBooking.accepted = true;
    if (directBooking && path.endsWith("/approve")) directBooking.approved = true;
    if (path.endsWith("/pricing")) {
      if (directBooking) directBooking.priced = true;
      return Response.json({ pricing });
    }
    if (directBooking && path.endsWith("/payments")) {
      directBooking.payment = { ...savedPayment, id: `direct-payment-${posts.length}`, payment_method: "CASH", amount: body.amount,
        total_paid: (directBooking.payment?.total_paid ?? 0) + body.amount };
      if (loseDirectPaymentReply) {
        loseDirectPaymentReply = false;
        throw new TypeError("Simulated LAN failure after payment commit");
      }
      return Response.json({ payment: directBooking.payment });
    }
    if (directBooking && path.endsWith("/invoices")) {
      directBooking.invoice = { ...invoice, invoice_number: String(11110000 + posts.length), amount: body.amount };
      return Response.json({ invoice: directBooking.invoice });
    }
    if (directBooking && path.endsWith("/allotments/lock") && failDirectLock) {
      failDirectLock = false;
      return Response.json({ message: "Simulated allotment failure" }, { status: 500 });
    }
    if (path.endsWith("/allotments/lock")) {
      const reference = directBooking ? references[directBooking.type as keyof typeof references] : authorityReference;
      confirmedReferences.set(String(body.booking_id), reference);
      return Response.json({ booking: { booking_reference: reference }, invoice: { invoice_number: reference, generated_at: issuedAt } });
    }
    if (path.endsWith("/payments")) {
      stage = "INVOICE";
      return Response.json({ success: true, payment: savedPayment });
    }
    if (path.endsWith("/invoices")) {
      if (++invoiceAttempts === 1) return Response.json({ success: false, message: "Test invoice failure" }, { status: 500 });
      stage = "ROOM_LOCKED";
    }
    return Response.json({ success: true });
  }
  if (path.endsWith("/rooms")) availabilityQueries.push(url.searchParams);
  return Response.json({ success: true, rooms: [
    { id: "ac", room_number: "AC 1", category_name: "AC", room_status: "AVAILABLE", total_beds: 2 },
    { id: "ac2", room_number: "AC 2", category_name: "AC", room_status: "BOOKED", total_beds: 2 },
  ],
    capacities: [{ room_id: "ac", room_capacity: 2, esm_room_rate: 200 }], records: [], serviceNumbers: [] });
};

createRoot(document.getElementById("root")!).render(<Suspense fallback={null}><App /></Suspense>);

const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
async function until<T>(find: () => T | undefined | null, description: string) {
  for (let i = 0; i < 100; i++) {
    const result = find();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  const state = document.querySelector(".receptionist-static-status, .receptionist-resume-status")?.textContent;
  const actions = [...document.querySelectorAll(".receptionist-static-actions button, .receptionist-resume button")]
    .map((item) => item.textContent?.trim()).filter(Boolean).join(", ");
  throw new Error(`Timed out waiting for ${description}. ${state ?? ""} [${actions}]`);
}
const button = (label: string) => until(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label && !item.disabled), label);
const panel = (label: string) => until(() => document.querySelector<HTMLElement>(`.receptionist-resume-payment[aria-label="${label}"]`), label);
const field = (label: string) => document.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`)!;
const applicantField = (label: string) => [...document.querySelectorAll(".applicant-grid > label")]
  .find((item) => item.textContent?.startsWith(label))!.querySelector<HTMLInputElement>("input")!;
const enter = (element: HTMLInputElement | HTMLSelectElement, value: string) => {
  const select = element instanceof HTMLSelectElement;
  Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true }));
};
const upload = (element: HTMLInputElement) => {
  const files = new DataTransfer();
  files.items.add(new File(["%PDF-1.4\n%%EOF"], "synthetic.pdf", { type: "application/pdf" }));
  element.files = files.files;
  element.dispatchEvent(new Event("change", { bubbles: true }));
};

async function testDirectBooking(type: "CURRENT" | "ADVANCE", partial = false) {
  (await button(type === "CURRENT" ? "Current Booking" : "Advance Booking")).click();
  const [arrivalDate, departureDate] = await until(() => {
    const fields = [...document.querySelectorAll<HTMLInputElement>('.receptionist-booking-date-time input[type="date"]')];
    return fields.length === 2 ? fields : null;
  }, "booking dates");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format();
  const laterDate = new Date(`${today}T00:00:00Z`);
  laterDate.setUTCDate(laterDate.getUTCDate() + 3);
  const checkout = laterDate.toISOString().slice(0, 10);
  assert(!document.querySelector(".receptionist-date-mode"), "Booking still shows the Today / Select Date toggle");
  assert(arrivalDate.disabled === (type === "CURRENT") && !departureDate.disabled, "Unexpected booking date editability");
  if (type === "ADVANCE") {
    assert(arrivalDate.min === today, "Advance Booking does not allow today");
    enter(arrivalDate, today);
  }
  enter(departureDate, checkout);
  await until(() => availabilityQueries.at(-1)?.get("check_in_date") === today &&
    availabilityQueries.at(-1)?.get("expected_check_out_date") === checkout, "availability for the full selected stay");
  await until(() => document.querySelector(".receptionist-room-card-grid"), "room cards");
  await until(() => [...document.querySelectorAll<HTMLButtonElement>('.receptionist-room-card')]
    .some((item) => item.getAttribute("aria-label") === "AC 2: Booked"), "overlapping room marked Booked");
  (await until(() => [...document.querySelectorAll<HTMLButtonElement>('.receptionist-room-card')]
    .find((item) => item.textContent?.includes("AC 1")), "AC 1")).click();
  await until(() => !applicantField("Full Name").disabled, "applicant form");
  const arrivalTime = field("Expected Check-in Time");
  const departureTime = field("Expected Check-out Time");
  assert(arrivalTime.value === "13:00" && departureTime.value === "13:00", "Expected time defaults were not 13:00");
  enter(arrivalTime, "09:15");
  enter(departureTime, "11:40");
  enter(applicantField("Service / Registration"), "TEST001");
  enter(applicantField("Rank"), "Test");
  enter(applicantField("Full Name"), "Test Applicant");
  enter(applicantField("Mobile"), "9000000001");
  enter(applicantField("Aadhaar"), "100000004321");
  upload(applicantField("Applicant ID Document"));
  enter(field("Applicant PIN Code"), "411001");
  await until(() => !field("Applicant locality or post office").hasAttribute("disabled"), "manual address");
  enter(field("Applicant locality or post office"), "Test locality");
  enter(field("Applicant district"), "Pune");
  enter(field("Applicant state or union territory"), "Maharashtra");
  enter(field("Occupant 1 relationship"), "SELF");
  enter(field("Occupant 1 age"), "30");
  enter(field("Occupant 1 gender"), "MALE");
  upload(field("Occupant 1 ID document") as HTMLInputElement);
  const cash = [...document.querySelectorAll(".receptionist-payment-panel label")]
    .find((item) => item.textContent?.startsWith("Amount Received"))!.querySelector("input")!;
  enter(cash, partial ? "75" : "200");
  const firstPost = posts.length;
  const previousPdfAttempts = pdfAttempts;
  const generate = await button("Generate Invoice");
  generate.click();
  generate.click();
  if (partial) {
    (await button("OK")).click();
    (await until(() => document.querySelector<HTMLButtonElement>('button[aria-label="More options"]'), "More options")).click();
    (await button("Recent Bookings")).click();
    (await button("Resume Pending Submission")).click();
  } else {
    (await button("OK")).click();
    (await button("Book")).click();
    await until(() => document.body.textContent?.includes("Simulated allotment failure"), "automatic allotment retry");
    (await button("OK")).click();
    (await button("Book")).click();
  }
  const closePopup = async () => {
    const popup = await until(() => document.querySelector<HTMLDialogElement>(".receptionist-invoice-saved[open]"), "direct invoice saved popup");
    assert(popup.textContent?.includes(`C:/test/${references[type]}.pdf`), "Invoice was not saved directly in the configured folder");
    popup.querySelector("button")!.click();
  };
  if (partial) {
    await panel("Payment");
    const savedStay = document.querySelector('.receptionist-resume-summary')?.textContent;
    assert(savedStay?.includes("09:15") && savedStay.includes("11:40"), "Saved booking is showing a different expected time");
  } else {
    await until(() => document.querySelector(".receptionist-static-status")?.textContent?.includes("Booking completed successfully."),
      "direct booking completion");
  }
  assert(posts.slice(firstPost).map(({ path }) => path.split("/").at(-1)).join(",") ===
    (partial
      ? "bookings,acceptances,pricing,approve,payments,invoices"
      : "bookings,acceptances,pricing,approve,payments,invoices,lock,lock"),
    "A fully paid direct booking must retry and complete its allotment lock after invoicing");
  if (partial) {
    assert(![...document.querySelectorAll<HTMLButtonElement>("button")].some((item) => item.textContent === "Book" && !item.disabled),
      "Book became available with an outstanding balance");
    (await button("Generate Invoice")).click();
    await panel("Booking Confirmation");
  }
  if (partial) {
    assert(previousPdfAttempts === pdfAttempts, "Invoice was saved before booking confirmation");
    (await button("Book")).click();
    await until(() => document.body.textContent?.includes("Simulated allotment failure"), "allotment failure");
    (await button("Book")).click();
    await closePopup();
    await button("Print Invoice");
    assert(pdfAttempts > previousPdfAttempts, "Booking confirmation did not trigger invoice PDF saving.");
  } else {
    assert(pdfAttempts > previousPdfAttempts, "Direct booking confirmation did not save the invoice PDF.");
  }
  if (partial) {
    const picker = await until(() => [...document.querySelectorAll("label")].find((label) => label.textContent?.startsWith("Invoice payment"))?.querySelector("select"), "earlier invoice picker");
    enter(picker, "previous-copy");
    const earlier = await until(() => document.querySelector<HTMLDialogElement>(".receptionist-invoice-saved[open]"), "earlier invoice saved");
    assert(lastCopyId === "previous-copy" && earlier.textContent?.includes(`C:/test/${references[type]}-previous-copy.pdf`), "The earlier invoice overwrote the latest copy");
    earlier.querySelector("button")!.click();
  }
  if (partial) {
    (await button("New Booking")).click();
  }
  await until(() => document.querySelector(".receptionist-static-status")?.textContent?.includes(`Booking ${references[type]} confirmed.`), `${type} booking confirmation`);
}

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
  (await button("Generate Invoice")).click();
  await panel("Invoice");
  assert(posts[0]?.body.booking_id === "authority-booking" && posts[0].body.amount === 125, "Payment did not use the saved booking and outstanding amount");
  assert(posts[1]?.body.payment_id === "payment-1", "One click did not attempt to generate an invoice for the saved payment");
  (await button("Generate Invoice")).click();
  await panel("Booking Confirmation");
  assert(posts[2]?.body.payment_id === "payment-1", "Invoice retry did not use the saved payment");
  assert(pdfAttempts === 0 && ![...document.querySelectorAll("button")].some((item) => item.textContent === "Print Invoice"), "Invoice could print before Book");
  (await button("Preview Invoice")).click();
  assert(document.querySelector(".receptionist-invoice-preview[open]")?.textContent?.includes("Pending confirmation"), "Draft preview is missing");
  (await button("Close")).click();
  (await button("Book")).click();
  const retryPdf = await button("Retry PDF Save");
  assert(posts.length === 4 && ![...document.querySelectorAll("button")].some((item) => item.textContent === "Print Invoice"), "Printing became available after a failed PDF save");
  retryPdf.click();
  const popup = await until(() => document.querySelector<HTMLDialogElement>(".receptionist-invoice-saved[open]"), "invoice saved popup");
  assert(popup.textContent?.includes(`C:/test/${authorityReference}.pdf`), "Saved popup did not show the full PDF path");
  const printedReferences = [...document.querySelectorAll(".receptionist-resume-invoice-print .invoice-document-meta > div")]
    .filter((field) => field.querySelector("span")?.textContent === "Booking Reference");
  assert(printedReferences.length > 0 && printedReferences.every((field) => field.querySelector("strong")?.textContent === authorityReference),
    "Saved invoice printed a pending or incorrect booking reference");
  popup.querySelector("button")!.click();
  await button("Print Invoice");
  assert(savedInvoiceNumber === authorityReference && posts.length === 4, "Saving the invoice PDF unexpectedly re-confirmed the booking");
  (await button("New Booking")).click();
  await until(() => document.querySelector(".receptionist-static-status")?.textContent?.includes(`Booking ${authorityReference} confirmed.`), "confirmation on the main dashboard");
  assert(posts[3]?.body.booking_id === "authority-booking", "Room lock did not use the saved booking");
  assert(!document.querySelector(".receptionist-resume"), "The completed booking stayed open");
  assert(document.querySelector("nav.receptionist-static-tabs:not(.receptionist-booking-view-tabs) .active")?.textContent === "Current Booking", "The dashboard did not start a Current Booking");
  assert(document.querySelector<HTMLInputElement>('.applicant-grid input')?.value === "", "The new applicant form is not empty");
  (await until(() => document.querySelector<HTMLButtonElement>('button[aria-label="More options"]'), "More options")).click();
  (await button("Recent Bookings")).click();
  (await button("Continue to Room Lock")).click();
  await panel("Booking Confirmation");
  assert(workspace !== document.querySelector(".receptionist-resume"), "Old booking workspace was retained");
  const details = document.querySelector(".receptionist-resume-details")?.textContent;
  for (const text of ["DM 7 · Bed 7", "DM 4 · Bed 2", "Second Guest", "Serving"]) assert(details?.includes(text), `Missing dorm assignment ${text}`);
  assert(posts.length === 4, "Opening a saved booking unexpectedly wrote records");
  (await button("Back to Recent Bookings")).click();
  (await button("Back to Dashboard")).click();
  await testDirectBooking("CURRENT", true);
  await testDirectBooking("ADVANCE");
}

void run().then(
  () => { document.getElementById("result")!.textContent = "PASS"; },
  (error: unknown) => { document.getElementById("result")!.textContent = `FAIL: ${String(error)}`; }
);
