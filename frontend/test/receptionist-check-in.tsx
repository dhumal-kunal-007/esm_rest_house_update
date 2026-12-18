import { createRoot } from "react-dom/client";
import "../src/index.css";
import ReceptionistDashboard from "../src/pages/ReceptionistDashboard";
import CheckOut from "../src/pages/CheckOut";
import { LanguageProvider } from "../src/i18n/LanguageContext";
import type { User } from "../src/App";

const scheduled = {
  booking_person_mobile: "9999999999",
  check_in_date: "2026-01-01",
  expected_check_out_date: "2026-01-02",
  expected_check_in_time: "09:15",
  expected_check_out_time: "11:40",
  check_in_available: true,
};
const wholeRoom = {
  ...scheduled,
  check_in_available: true,
  pre_check_in_available: true,
  room_id: "ac",
  room_number: "AC 1",
  category_name: "AC",
  booking_id: "room-booking",
  booking_reference: "ROOM-001",
  booking_person_name: "Room Applicant",
};
const dorm = {
  ...scheduled,
  room_id: "dm",
  room_number: "DM 1",
  category_name: "DORMITORY",
  allowed_gender: "MALE",
};
const guests = [
  { ...wholeRoom, allotment_id: "ac1", guest_id: "guest1", guest_name: "First Room Guest" },
  { ...wholeRoom, allotment_id: "ac2", guest_id: "guest2", guest_name: "Second Room Guest" },
  { ...dorm, allotment_id: "dm1", guest_id: "guest3", guest_name: "First Bed Guest", bed_id: "bed1", bed_number: 1, booking_id: "bed-booking1", booking_reference: "BED-001" },
  { ...dorm, allotment_id: "dm2", guest_id: "guest4", guest_name: "Second Bed Guest", bed_id: "bed2", bed_number: 2, booking_id: "bed-booking2", booking_reference: "BED-002", blocking_booking_reference: "PRIOR-002", pre_check_in_available: true,
    blocking_reservation: { booking_reference: "PRIOR-002", guest_name: "Previous Guest", actual_check_in_at: "2026-01-01T05:46:23" } },
];
const occupiedRoom = {
  id: "dm", room_number: "DM 1", category_name: "DORMITORY",
  room_status: "OCCUPIED", total_beds: 3, available_beds: 1,
  assignments: [{ guest_name: "Room Summary Guest" }],
};
const departingGuest = { booking_reference: "PRIOR-STAY", guest_name: "Departing Guest", actual_check_in_at: "2026-12-13T11:00:00", expected_check_out_date: "2026-12-14", expected_check_out_time: "13:00" };
const occupiedBeds = [
  { id: "bed1", bed_number: 1, bed_status: "RESERVED", guest_name: "Bed One Occupant",
    booking_id: "bed-booking1", allotment_id: "dm1", booking_reference: "BED-001",
    mobile_number: "9876543210", payment_status: "Partially paid",
    check_in_date: "2026-12-11", expected_check_out_date: "2026-12-14",
    expected_check_out_time: "13:00", actual_check_in_at: "2026-12-12T18:10:46" },
  { id: "bed2", bed_number: 2, bed_status: "RESERVED", guest_name: "Bed Two Occupant",
    booking_id: "bed-booking2", allotment_id: "dm2", booking_reference: "BED-002",
    mobile_number: "9876543211", payment_status: "Paid",
    check_in_date: "2026-12-12", expected_check_out_date: "2026-12-15",
    expected_check_out_time: "13:00" },
  { id: "bed3", bed_number: 3, bed_status: "AVAILABLE" },
  { id: "bed4", bed_number: 4, bed_status: "AVAILABLE", departing_on_arrival: true, ...departingGuest },
  ...Array.from({ length: 13 }, (_, index) => ({ id: `bed${index + 5}`, bed_number: index + 5, bed_status: "AVAILABLE" })),
  { id: "bed18", bed_number: 18, bed_status: "BOOKED", guest_name: "Late Row Guest" },
];
const hallBeds = Array.from({ length: 30 }, (_, index) => ({
  id: `hall-bed${index + 1}`, bed_number: index + 1,
  bed_status: index === 3 ? "RESERVED" : index === 18 ? "OCCUPIED" : "AVAILABLE",
  guest_name: index === 3 ? "Hall Left Guest" : index === 18 ? "Hall Right Guest" : undefined,
  actual_check_in_at: index === 18 ? "2026-01-01T18:10:46" : undefined,
}));
const checkedInGuests = guests.map((item) => ({
  ...item,
  actual_check_in_at: "2026-01-01T18:10:46",
  expected_check_out_time: "14:15",
  booking_total: "800.00",
  amount_paid: "750.00",
  is_early_checkout: item.room_id === "ac",
  feedback_recorded: item.room_id === "ac",
  is_late_checkout: item.room_id === "dm",
  is_final_checkout_group: item.room_id === "ac" || item.allotment_id === "dm2",
  has_prior_early_checkout: item.allotment_id === "dm2",
  delayed_checkout_estimate: item.room_id === "dm" ? { amount: 120, billableHours: 2 } : null,
}));
checkedInGuests.push({
  ...checkedInGuests[2], room_id: "hall", room_number: "HALL", category_name: "HALL",
  is_final_checkout_group: true, has_prior_early_checkout: true, feedback_recorded: true,
  allotment_id: "hall1", bed_id: "hall-bed1", booking_id: "hall-booking", booking_reference: "HALL-001",
  is_early_checkout: true, is_late_checkout: false, delayed_checkout_estimate: null,
});
const checkoutRequests: Array<{ route: string; body: Record<string, unknown> }> = [];
let roomCheckedIn = false;
let bedCheckedIn = false;
let cycleState = "PENDING_ASSIGNMENT";
const released = new Set<string>();
let bedFetches = 0;
const today = new Date().toLocaleDateString("sv-SE");
const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate() + 1);
const futureDate = tomorrow.toLocaleDateString("sv-SE");
const checkInGuests = [
  ...guests.map((guest) => ({ ...guest, check_in_date: today, expected_check_out_date: futureDate })),
  { ...guests[0], room_id: "acf", room_number: "AC 3", booking_id: "future", booking_reference: "FUTURE-001",
    allotment_id: "future-ac", check_in_date: futureDate, check_in_available: false, pre_check_in_available: false },
];

window.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/check-outs/pending-bills")) return Response.json([{
    ...checkedInGuests.at(-1), checkout_id: "hall-checkout", check_out_time: "2026-01-02T12:00:00+05:30",
  }]);
  if (url.endsWith("/bills/generate")) return Response.json({
    bill: { id: "hall-bill", booking_id: "hall-booking", bill_number: "00123456", generated_at: "2026-01-02T07:06:39.000Z", room_charges: 100, total_amount: 100 },
    details: { booking_reference: "HALL-001", room_number: "HALL", accommodation_type: "HALL", accommodation_units: 2,
      accommodation_rate_details: [
        { room_number: "HALL", bed_number: 1, guest_name: "Hall guest one", check_in_at: "01/01/2026 09:05:12 AM", check_out_at: "02/01/2026 10:25:20 AM" },
        { room_number: "HALL", bed_number: 2, guest_name: "Hall guest two", check_in_at: "01/01/2026 09:35:23 AM", check_out_at: "02/01/2026 11:05:11 AM" },
      ] },
  });
  if (url.endsWith("/check-ins/eligible")) return Response.json({ guests: checkInGuests.filter(guest =>
    (!roomCheckedIn || guest.booking_id !== "room-booking") &&
    (!bedCheckedIn || guest.allotment_id !== "dm1")) });
  if (url.endsWith("/check-outs/eligible")) return Response.json(checkedInGuests.filter(guest =>
    !released.has(guest.allotment_id) &&
    (guest.room_id !== "ac" || roomCheckedIn) &&
    (guest.allotment_id !== "dm1" || bedCheckedIn)));
  if (url.endsWith("/housekeeping/pending")) return Response.json({ pending: [] });
  if (url.includes("/housekeeping/cycle")) {
    if (url.endsWith("/assign")) cycleState = "CLEANING";
    return Response.json({ cycle: { id: "cycle", state: cycleState, room_number: "AC 1", booking_reference: "ROOM-001" } });
  }
  if (url.endsWith("/payments/booking/room-booking")) return Response.json({
    payments: [{ id: "room-payment", amount: 750, payment_method: "CASH", payment_status: "PAID" }],
  });
  if (url.endsWith("/payments/booking/hall-booking")) return Response.json({
    payments: [{ id: "hall-payment", amount: 750, payment_method: "CASH", payment_status: "PAID" }],
  });
  if (url.endsWith("/refunds/calculate")) {
    const body = JSON.parse(String(init?.body));
    if (body.booking_id !== "hall-booking" || body.payment_id !== "hall-payment") throw new Error("Wrong refund");
    return Response.json({ refund: { id: "hall-refund", original_amount: 750, deduction_amount: 0, refund_amount: 750, used_amount: 0 } });
  }
  if (url.endsWith("/refunds/hall-refund/memo")) return Response.json({ refund_memo: { id: "memo" } });
  if (url.endsWith("/checkout-email/status/room-booking")) return Response.json({ status: "SENT" });
  if (url.includes("/api/check-outs") && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    const route = url.split("/api/")[1];
    checkoutRequests.push({ route, body });
    const whole = route.endsWith("/room");
    if (whole) for (const id of ["ac1", "ac2"]) released.add(id);
    else released.add(body.allotment_id);
    const guest = checkedInGuests.find(item => whole ? item.room_id === "ac" : item.allotment_id === body.allotment_id);
    return Response.json({
      checkout: { id: whole ? "room-checkout" : "bed-checkout", guest_id: guest?.guest_id },
      booking_complete: whole, email_status: whole ? "PENDING" : null,
      housekeeping_cycle: whole ? { id: "cycle", state: cycleState } : null,
    }, { status: 201 });
  }
  if (url.endsWith("/check-ins/room") && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    if (body.booking_id !== "room-booking" || body.room_id !== "ac" || !body.pre_check_in) {
      return Response.json({ message: "Wrong room booking or check-in type" }, { status: 400 });
    }
    roomCheckedIn = true;
    return Response.json({ checkIns: [{ actual_check_in_at: "2026-01-01T05:46:23" }] });
  }
  if (url.endsWith("/check-ins") && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    if (body.allotment_id !== "dm1" || body.bed_id !== "bed1") {
      return Response.json({ message: "Wrong bed" }, { status: 400 });
    }
    bedCheckedIn = true;
    return Response.json({ checkIn: { actual_check_in_at: "2026-01-01T06:00:12" } });
  }
  if (url.includes("/api/rooms/") && url.includes("/beds")) {
    bedFetches++;
    return Response.json({ beds: url.includes("/hall/") ? hallBeds : occupiedBeds.map(bed => bed.id === "bed1"
      ? { ...bed, bed_status: released.has("dm1") ? "AVAILABLE" : bedCheckedIn ? "OCCUPIED" : "RESERVED" }
      : bed) });
  }
  if (url.includes("/api/rooms?")) return Response.json({ rooms: [
    occupiedRoom,
    { id: "hall", room_number: "HALL", category_name: "HALL", room_status: "RESERVED", total_beds: 30, available_beds: 28 },
    { id: "ac", room_number: "AC 1", category_name: "AC",
      room_status: released.has("ac1") ? "NEEDS_CLEANING" : roomCheckedIn ? "OCCUPIED" : "BOOKED",
      assignments: [{ booking_reference: "ROOM-001", guest_name: "Booked Room Guest" }] },
    { id: "acf", room_number: "AC 3", category_name: "AC", room_status: "BOOKED",
      assignments: [{ booking_reference: "FUTURE-001", guest_name: "Future Guest", check_in_date: futureDate }] },
    { id: "ac2", room_number: "AC 2", category_name: "AC", room_status: "AVAILABLE", total_beds: 2,
      departing_assignments: [departingGuest] },
  ] });
  return Response.json({});
};

const noop = () => {};
const root = createRoot(document.getElementById("root")!);
root.render(
  <LanguageProvider>
  <ReceptionistDashboard
    user={{ id: "test", name: "Test", role: "RECEPTIONIST" } as User}
    onLogout={noop}
    onLostAndFound={noop}
    onDailyReport={noop}
    onBookingCancellation={noop}
    onRecentBookings={noop}
    onDirectContinue={() => true}
  />
  </LanguageProvider>
);

const pause = () => new Promise((resolve) => setTimeout(resolve, 80));
const findButton = (selector: string, label: string) => {
  const button = [...document.querySelectorAll<HTMLButtonElement>(selector)]
    .find((item) => item.textContent?.trim().startsWith(label));
  if (!button || button.disabled) throw new Error(`Unavailable button: ${label}`);
  return button;
};
const click = async (selector: string, label: string) => {
  const button = findButton(selector, label);
  button.click();
  await pause();
};
const status = () => document.querySelector(".receptionist-static-status")?.textContent ?? "";
const card = () => document.querySelector(".receptionist-occupancy-details");
const action = ".receptionist-static-actions button";
const roomCards = ".receptionist-room-card";
const view = ".receptionist-booking-view-tabs button";
const beds = ".receptionist-dormitory-bed-card";
const bedRows = ".unified-bed-number";
async function waitFor(check: () => boolean, label: string) {
  for (let retry = 0; retry < 35; retry += 1) {
    if (check()) return;
    await pause();
  }
  throw new Error(label + ": " + status());
}
async function selectDormitory(name: string) {
  const picker = [...document.querySelectorAll<HTMLButtonElement>(".receptionist-room-picker button")].at(-1)!;
  picker.click();
  await pause();
  await click(".receptionist-room-options button", name);
  await waitFor(() => Boolean(document.querySelector(beds) || document.querySelector(bedRows)),
    "Dormitory beds unavailable");
}

async function run() {
  await waitFor(() => Boolean(document.querySelector(roomCards)), "Room cards missing");
  const tabs = [...document.querySelectorAll(".receptionist-static-tabs:not(.receptionist-booking-view-tabs) button")];
  if (tabs.map(tab => tab.textContent?.trim()).join("|") !== "Current Booking|Advance Booking") {
    throw new Error("Booking tabs changed");
  }
  const booked = findButton(roomCards, "AC 1");
  booked.focus();
  booked.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await waitFor(() => Boolean(card()?.textContent?.includes("Booked Room Guest")), "Missing reserved-room details");
  const bounds = card()!.getBoundingClientRect();
  if (bounds.left < 0 || bounds.right > innerWidth || bounds.top < 0 || bounds.bottom > innerHeight) {
    throw new Error("The reserved-room details are clipped");
  }
  await click(view, "Dormitory");
  if (document.querySelector(roomCards)) throw new Error("Dormitory view exposed room cards");
  await selectDormitory("DM 1");
  const dmBed = findButton(bedRows, "Bed 2");
  dmBed.focus();
  dmBed.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await waitFor(() => Boolean(card()?.textContent?.includes("Bed Two Occupant")),
    "DM bed occupancy card omitted the assigned guest");
  const dmBedCard = card()?.textContent ?? "";
  if (!["BED-002", "DM 1", "Bed 2", "9876543211", "Paid"].every(value => dmBedCard.includes(value))) {
    throw new Error("DM bed occupancy card omitted booking, room, contact, or payment details");
  }
  dmBed.blur();
  const vacantDmBed = findButton(bedRows, "Bed 3");
  vacantDmBed.focus();
  vacantDmBed.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await waitFor(() => Boolean(card()?.textContent?.includes("Vacant")),
    "DM bed status card did not identify a vacant bed");
  if (card()?.textContent?.includes("Current guest")) {
    throw new Error("A vacant DM bed was shown as having a current guest");
  }
  vacantDmBed.blur();
  await pause();
  await click(view, "Rooms");
  await click(view, "Dormitory");
  await selectDormitory("HALL");
  await click(".unified-bed-pagination button", "Next");
  const hallBed = findButton(bedRows, "Bed 19");
  hallBed.focus();
  hallBed.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await waitFor(() => Boolean(card()?.textContent?.includes("Hall Right Guest")), "Incorrect Hall bed details");
  await click(view, "Rooms");

  await click(roomCards, "AC 1");
  await waitFor(() => status().includes("before check-in"), "Reserved room did not open check-in");
  const details = document.querySelector(".receptionist-check-in")?.textContent ?? "";
  if (!["First Room Guest", "Second Room Guest"].every(name => details.includes(name))) {
    throw new Error("Whole-room check-in omitted a guest");
  }
  if (document.querySelector(".receptionist-check-in input[aria-label^='Occupant']")) {
    throw new Error("A saved arrival exposed editable guest fields");
  }
  await click(action, "Pre Check-in");
  await waitFor(() => roomCheckedIn && status().includes("05:46:23"), "Pre Check-in omitted actual arrival time");

  await click(roomCards, "AC 1");
  await waitFor(() => status().includes("before check-out"), "Occupied room did not open checkout");
  await click(action, "Check-out");
  if (checkoutRequests.length || !status().includes("Choose No refund")) throw new Error("Checkout skipped the refund decision");
  const refund = document.querySelector<HTMLSelectElement>(".receptionist-payment-panel select")!;
  refund.value = "YES";
  refund.dispatchEvent(new Event("change", { bubbles: true }));
  await pause();
  await click(action, "Process refund");
  await waitFor(() => document.body.textContent?.includes("Refund Calculation") === true, "Refund calculation did not open");
  if (checkoutRequests.length || !document.body.textContent?.includes("ROOM-001")) {
    throw new Error("Refund calculation lost its stay or submitted an early checkout");
  }
  await click("button", "BACK TO DASHBOARD");
  const noRefund = document.querySelector<HTMLSelectElement>(".receptionist-payment-panel select")!;
  noRefund.value = "NO";
  noRefund.dispatchEvent(new Event("change", { bubbles: true }));
  await pause();
  await click(action, "Check-out");
  await waitFor(() => Boolean(document.querySelector(".checkout-followup-card")), "Required housekeeping did not open");
  if (checkoutRequests[0]?.route !== "check-outs/room" || checkoutRequests[0].body.room_id !== "ac" ||
      checkoutRequests[0].body.checkout_type !== "PRE_CHECKOUT" || checkoutRequests[0].body.skip_refund !== true) {
    throw new Error("Room checkout did not record the whole-room action");
  }
  const continueButton = [...document.querySelectorAll<HTMLButtonElement>(".checkout-followup-card button")]
    .find(item => item.textContent?.trim() === "Continue to Bill");
  if (!continueButton?.disabled) throw new Error("Room billing skipped housekeeping");
  await click(".checkout-followup-card button", "Assign to Housekeeping");
  await click(".checkout-followup-card button", "Continue to Bill");
  await waitFor(() => Boolean(document.querySelector("#checkout-bill-title")), "Final bill did not open");
  const printedBill = document.querySelector(".checkout-followup-bill-printable")?.textContent ?? "";
  if (!printedBill.includes("12:36:39 IST") || !printedBill.includes("02/01/2026 11:05:11 AM")) {
    throw new Error("Static final bill omitted issuance or actual checkout time");
  }
  await click(".checkout-followup-bill-toolbar button", "Done");
  await click(roomCards, "AC 3");
  await waitFor(() => Boolean(document.querySelector(".receptionist-check-in")?.textContent?.includes("FUTURE-001")),
    "Future room booking details did not open");
  const futureActions = [...document.querySelectorAll<HTMLButtonElement>(action)]
    .filter(item => ["Pre Check-in", "Check-in"].includes(item.textContent?.trim() ?? ""));
  if (futureActions.length !== 2 || futureActions.some(item => !item.disabled)) {
    throw new Error("A future booking allowed check-in before its arrival date");
  }
  await click(".receptionist-static-tabs:not(.receptionist-booking-view-tabs) button", "Current Booking");
  await click(view, "Dormitory");
  await selectDormitory("DM 1");
  await click(beds, "Bed 2");
  await waitFor(() => Boolean(document.querySelector(".receptionist-static-actions")?.textContent?.includes("PRIOR-002")),
    "Prior occupant was not shown as a check-in blocker");
  const blocked = [...document.querySelectorAll<HTMLButtonElement>(action)].filter(
    item => ["Pre Check-in", "Check-in"].includes(item.textContent?.trim() ?? "")
  );
  if (blocked.length !== 2 || blocked.some(item => !item.disabled)) {
    throw new Error("An occupied bed still permitted a second check-in");
  }
  await click(beds, "Bed 1");
  await waitFor(() => Boolean(document.querySelector(".receptionist-dormitory-stay-workspace")?.textContent?.includes("BED-001")),
    "Selected bed did not open check-in");
  await click(action, "Check-in");
  await waitFor(() => bedCheckedIn && status().includes("06:00:12"), "Bed check-in did not report actual time");
  await selectDormitory("DM 1");
  await click(beds, "Bed 1");
  await waitFor(() => status().includes("before check-out"), "Occupied bed did not open checkout");
  await click(action, "Check-out");
  if (checkoutRequests[1]?.route !== "check-outs" || checkoutRequests[1].body.allotment_id !== "dm1" ||
      checkoutRequests[1].body.checkout_type !== "DELAYED_CHECKOUT" || released.has("dm2") ||
      document.querySelector(".checkout-followup-card")) {
    throw new Error("Dormitory checkout changed another bed or opened room housekeeping");
  }
  if (bedFetches < 2) throw new Error("Dormitory and Hall inventory were not fetched");

  root.render(<LanguageProvider><CheckOut userId="test" userName="Admin" userRole="ADMIN" onBack={noop} /></LanguageProvider>);
  await pause();
  await click("button", "RESUME BILL");
  await waitFor(() => Boolean(document.querySelector(".final-bill-title")?.textContent?.includes("12:36:39 IST")), "Printable final bill omitted issue time");
  const bedStays = [...document.querySelectorAll(".final-bill-stay-entry")].map((entry) => entry.textContent ?? "");
  if (bedStays.length !== 2 || !bedStays[0].includes("Bed 1") || !bedStays[0].includes("10:25:20 AM") ||
      !bedStays[1].includes("Bed 2") || !bedStays[1].includes("09:35:23 AM") || !bedStays[1].includes("11:05:11 AM")) {
    throw new Error("The printable Hall bill does not show each bed's actual arrival and departure");
  }
}

void run().then(
  () => { document.getElementById("result")!.textContent = "PASS"; },
  (error: unknown) => { document.getElementById("result")!.textContent = `FAIL: ${String(error)}`; }
);
