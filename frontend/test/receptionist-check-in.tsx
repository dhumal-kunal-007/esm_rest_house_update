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
  { id: "bed1", bed_number: 1, bed_status: "OCCUPIED", guest_name: "Bed One Occupant",
    check_in_date: "2026-12-11", actual_check_in_at: "2026-12-12T18:10:46" },
  { id: "bed2", bed_number: 2, bed_status: "RESERVED", guest_name: "Bed Two Occupant",
    check_in_date: "2026-12-12" },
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
let bedFetches = 0;
const today = new Date().toLocaleDateString("sv-SE");
const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate() + 1);
const futureDate = tomorrow.toLocaleDateString("sv-SE");
const checkInGuests = [
  ...guests.map((guest) => ({ ...guest, check_in_date: today, expected_check_out_date: futureDate })),
  { ...guests[0], booking_id: "future", allotment_id: "future-ac", check_in_date: futureDate, check_in_available: false, pre_check_in_available: false },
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
  if (url.endsWith("/check-ins/eligible")) return Response.json({ guests: checkInGuests });
  if (url.endsWith("/check-outs/eligible")) return Response.json(checkedInGuests);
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
    checkoutRequests.push({ route: url.split("/api/")[1], body: JSON.parse(String(init.body)) });
    const email_status = ["PENDING", null, "SKIPPED"][checkoutRequests.length - 1];
    return Response.json({ booking_complete: email_status !== null, email_status }, { status: 201 });
  }
  if (url.endsWith("/check-ins/room") && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    return body.booking_id === "room-booking" && body.room_id === "ac" && body.pre_check_in === true
      ? Response.json({ checkIns: [{ actual_check_in_at: "2026-01-01T05:46:23" }] })
      : Response.json({ message: "Wrong room booking or check-in type" }, { status: 400 });
  }
  if (url.includes("/api/rooms/") && url.includes("/beds")) {
    bedFetches++;
    return Response.json({ beds: url.includes("/hall/") ? hallBeds : occupiedBeds });
  }
  if (url.includes("/api/rooms?")) return Response.json({ rooms: [
    occupiedRoom,
    { id: "hall", room_number: "HALL", category_name: "HALL", room_status: "RESERVED", total_beds: 30, available_beds: 28 },
    { id: "ac", room_number: "AC 1", category_name: "AC", room_status: "BOOKED",
      assignments: [{ booking_reference: "ROOM-001", guest_name: "Booked Room Guest" }] },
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
    onHousekeeping={noop}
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
const details = () => document.querySelector(".receptionist-check-in")?.textContent ?? "";
const status = () => document.querySelector(".receptionist-static-status")?.textContent ?? "";
const occupancyCard = () => document.querySelector(".receptionist-occupancy-details")?.textContent ?? "";
const expectCardPlacement = (anchor: HTMLButtonElement, alignWithRow: boolean) => {
  const card = document.querySelector(".receptionist-occupancy-details")!.getBoundingClientRect();
  const menu = anchor.closest(".receptionist-room-options")!.getBoundingClientRect();
  if (card.left < 0 || card.right > innerWidth || card.top < 0 || card.bottom > innerHeight) {
    throw new Error("Reservation card is clipped by the viewport");
  }
  if (card.right > menu.left && card.left < menu.right) {
    throw new Error("Reservation card overlaps the dropdown");
  }
  const rowTop = anchor.getBoundingClientRect().top;
  if (alignWithRow ? Math.abs(card.top - rowTop) > 1 : card.top >= rowTop) {
    throw new Error("Reservation card did not align or move up as expected");
  }
};
const expectDetails = (expected: string[], excluded: string[] = []) => {
  for (const item of expected) if (!details().includes(item)) throw new Error(`Missing ${item}`);
  for (const item of excluded) if (details().includes(item)) throw new Error(`Unexpected ${item}`);
};

async function run() {
  await pause();
  const operationTabs = [...document.querySelectorAll<HTMLButtonElement>("nav.receptionist-static-tabs:not(.receptionist-booking-view-tabs) button")];
  if (operationTabs.length !== 2 ||
      operationTabs.map((button) => button.textContent?.trim()).join("|") !== "Current Booking|Advance Booking") {
    throw new Error("Dashboard top tabs must contain only Current Booking and Advance Booking");
  }
  const viewTabs = [...document.querySelectorAll<HTMLButtonElement>(".receptionist-booking-view-tabs button")];
  if (viewTabs.length !== 2 ||
      viewTabs.map((button) => button.textContent?.trim()).join("|") !== "Rooms|Dormitory" ||
      viewTabs[0].getAttribute("class") !== "active") {
    throw new Error("Dashboard view tabs must default to Rooms");
  }
  viewTabs[1].click(); await pause();
  const dormitoryLabels = [...document.querySelectorAll(".receptionist-room-picker > span")].map((item) => item.textContent?.trim());
  if (dormitoryLabels.join("|") !== "Female DM|Male DM / Hall") {
    throw new Error("Dormitory view exposed room selections");
  }
  operationTabs[1].click(); await pause();
  if (!operationTabs[1].classList.contains("active") ||
      !viewTabs[1].classList.contains("active")) {
    throw new Error("Advance + Dormitory combination was not retained");
  }
  viewTabs[0].click(); await pause();
  const roomLabels = [...document.querySelectorAll(".receptionist-room-picker > span")].map((item) => item.textContent?.trim());
  if (roomLabels.join("|") !== "AC Rooms|VIP Rooms|Non-AC Rooms") {
    throw new Error("Rooms view exposed dormitory selections");
  }
  operationTabs[0].click(); await pause();
  if (!operationTabs[0].classList.contains("active") || !viewTabs[0].classList.contains("active")) {
    throw new Error("Current + Rooms combination was not retained");
  }
  const outside = document.querySelector<HTMLElement>(".receptionist-static-header h1")!;
  const escape = () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  const more = document.querySelector<HTMLButtonElement>('button[aria-label="More options"]')!;
  more.click(); await pause();
  outside.click(); await pause();
  if (more.getAttribute("aria-expanded") !== "false") throw new Error("Outside click did not close More Options");
  more.click(); await pause();
  document.querySelector<HTMLButtonElement>(".receptionist-more-options-menu button")!.focus();
  escape(); await pause();
  if (more.getAttribute("aria-expanded") !== "false" || document.activeElement !== more) throw new Error("Escape did not close More Options and restore focus");
  await click(".receptionist-room-picker:first-child button", "Select room");
  const bookedRoom = findButton("button[role='option']", "AC 1");
  bookedRoom.focus();
  await pause();
  if (!occupancyCard().includes("Booked Room Guest")) throw new Error("Missing booked room details");
  expectCardPlacement(bookedRoom, true);
  const availableRoom = findButton("button[role='option']", "AC 2");
  availableRoom.focus();
  await pause();
  if (availableRoom.getAttribute("aria-disabled") === "true" || !availableRoom.textContent?.includes("Available") ||
    !occupancyCard().includes("Departing Guest") || !document.querySelector(".receptionist-expected-checkout-highlight")?.textContent?.includes("13:00")) {
    throw new Error("The available room did not show its departing guest and checkout time");
  }
  outside.click(); await pause();
  if (occupancyCard() || document.querySelector(".receptionist-room-options")) throw new Error("Outside click left the room dropdown or its detail card open");
  await click(".receptionist-room-picker:last-child button", "Select room");
  const room = findButton("button[role='option']", "DM 1");
  room.focus();
  room.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await pause();
  if (occupancyCard()) throw new Error("Occupancy card shown on dormitory room");
  await click("button[role='option']", "DM 1");
  await click(".receptionist-bed-picker > button", "Select bed");
  const bedPicker = document.querySelector<HTMLButtonElement>(".receptionist-bed-picker > button")!;
  findButton("button[role='option']", "Bed 1").focus();
  escape(); await pause();
  if (bedPicker.getAttribute("aria-expanded") !== "false" || document.activeElement !== bedPicker || !findButton(".receptionist-room-picker:last-child button", "DM 1")) {
    throw new Error("Escape did not close the bed dropdown while preserving the room selection");
  }
  await click(".receptionist-bed-picker > button", "Select bed");
  const bedOne = findButton("button[role='option']", "Bed 1");
  bedOne.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await pause();
  if (!occupancyCard().includes("Bed One Occupant") || occupancyCard().includes("Bed Two Occupant")) {
    throw new Error("Occupied bed hover did not show its own occupant");
  }
  if (!occupancyCard().includes("Actual Check-in12-12-2026 · 18:10:46")) {
    throw new Error("Occupied bed did not show the actual check-in date and time");
  }
  expectCardPlacement(bedOne, true);
  bedOne.click();
  await pause();
  if (bedOne.getAttribute("aria-disabled") !== "true" || bedOne.getAttribute("aria-selected") !== "false") {
    throw new Error("Occupied bed became selectable for a new booking");
  }
  const bedTwo = findButton("button[role='option']", "Bed 2");
  bedTwo.focus();
  await pause();
  if (!occupancyCard().includes("Bed Two Occupant") || occupancyCard().includes("Bed One Occupant")) {
    throw new Error("Reserved bed focus did not show its own occupant");
  }
  if (!occupancyCard().includes("Expected Check-in12-12-2026 · 13:00") ||
    occupancyCard().includes("Actual Check-in")) {
    throw new Error("Reserved bed should show only the expected check-in");
  }
  expectCardPlacement(bedTwo, true);
  findButton("button[role='option']", "Bed 3").focus();
  await pause();
  if (occupancyCard()) throw new Error("Vacant bed is showing an occupancy card");
  const availableBed = findButton("button[role='option']", "Bed 4");
  availableBed.focus();
  await pause();
  if (availableBed.getAttribute("aria-disabled") === "true" || !occupancyCard().includes("Departing Guest") ||
    !document.querySelector(".receptionist-expected-checkout-highlight")?.textContent?.includes("13:00")) {
    throw new Error("The available bed did not show its departing guest and checkout time");
  }
  const lateRow = findButton("button[role='option']", "Bed 18");
  lateRow.focus({ preventScroll: true });
  await pause();
  if (!occupancyCard().includes("Late Row Guest")) throw new Error("Missing late row details");
  expectCardPlacement(lateRow, false);
  if (bedFetches !== 1) throw new Error("Expected one inventory request for the selected dormitory");
  await click(".receptionist-room-picker:last-child button", "DM 1");
  await click("button[role='option']", "HALL");
  await click(".receptionist-bed-picker > button", "Select bed");
  const hallMenu = document.querySelector<HTMLElement>('[aria-label="Hall beds"]')!;
  const columns = [...hallMenu.querySelectorAll(".receptionist-bed-option-column")];
  for (const [index, column] of columns.entries()) {
    const bedNumbers = [...column.querySelectorAll("strong")].map((name) => Number(name.textContent?.replace("Bed ", "")));
    if (bedNumbers.length !== 15 || bedNumbers.some((number, row) => number !== index * 15 + row + 1)) {
      throw new Error("Hall beds did not split into columns 1–15 and 16–30");
    }
  }
  if (columns.length !== 2 || columns[1].getBoundingClientRect().left <= columns[0].getBoundingClientRect().right ||
    hallMenu.getBoundingClientRect().bottom > innerHeight) {
    throw new Error("Hall columns are clipped or not side by side");
  }
  for (const [bedNumber, name] of [[4, "Hall Left Guest"], [19, "Hall Right Guest"]]) {
    const hallBed = findButton('[aria-label="Hall beds"] [role="option"]', `Bed ${bedNumber}`);
    hallBed.focus();
    await pause();
    if (!occupancyCard().includes(String(name))) throw new Error(`Incorrect card for Hall bed ${bedNumber}`);
    expectCardPlacement(hallBed, true);
  }
  const lastHallBed = findButton('[aria-label="Hall beds"] [role="option"]', "Bed 30");
  lastHallBed.focus();
  await pause();
  if (lastHallBed.getBoundingClientRect().bottom > hallMenu.getBoundingClientRect().bottom + 1) {
    throw new Error("Hall bed 30 could not be reached");
  }
  if (bedFetches !== 2) throw new Error("Expected a Hall inventory request");
  await click(".receptionist-static-actions button", "Check-in");
  await click(".receptionist-date-mode button", "SELECT DATE");
  const date = document.querySelector<HTMLInputElement>(".receptionist-date-field input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(date, futureDate);
  date.dispatchEvent(new Event("input", { bubbles: true }));
  await pause();
  await click(".receptionist-room-picker:first-child button", "Select room");
  await click("button[role='option']", "AC 1");
  const actions = document.querySelector(".receptionist-static-actions")!;
  const checkIn = [...actions.querySelectorAll("button")].find((button) => button.textContent === "Check-in");
  if (!checkIn?.disabled || !actions.textContent?.includes("scheduled arrival date")) {
    throw new Error("Future check-in must remain disabled with an arrival date reminder");
  }
  await click(".receptionist-date-mode button", "TODAY");
  await click(".receptionist-room-picker:last-child button", "Select room");
  await click("button[role='option']", "DM 1");
  await click(".receptionist-bed-picker > button", "Select bed");
  await click("button[role='option']", "Bed 1");
  expectDetails(["BED-001", "First Bed Guest", "DM 1 · Bed 1"], ["Second Bed Guest"]);
  await click(".receptionist-bed-picker > button", "Bed 1");
  const previousStayBed = findButton("button[role='option']", "Bed 2");
  previousStayBed.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await pause();
  if (!previousStayBed.classList.contains("occupied") || !occupancyCard().includes("Previous Guest")) {
    throw new Error("An occupied bed must show the previous guest in the details card");
  }
  await click("button[role='option']", "Bed 2");
  expectDetails(["BED-002", "Second Bed Guest", "DM 1 · Bed 2"], ["First Bed Guest"]);
  const blockedActions = [...document.querySelectorAll<HTMLButtonElement>(".receptionist-static-actions button")]
    .filter((button) => ["Pre Check-in", "Check-in"].includes(button.textContent ?? ""));
  if (!document.querySelector(".receptionist-static-actions")?.textContent?.includes("PRIOR-002") ||
    blockedActions.length !== 2 || blockedActions.some((button) => !button.disabled)) {
    throw new Error("The active occupant did not block check-in with their booking reference");
  }
  await click(".receptionist-room-picker:first-child button", "Select room");
  await click("button[role='option']", "AC 1");
  expectDetails(["ROOM-001", "Room Applicant", "First Room Guest", "Second Room Guest", "09:15", "11:40"], ["BED-002"]);
  const scheduledCheckIn = [...document.querySelectorAll<HTMLButtonElement>(".receptionist-static-actions button")]
    .find((button) => button.textContent === "Check-in");
  if (scheduledCheckIn?.disabled !== false) throw new Error("Check-in must be available on the scheduled arrival date");
  await click(".receptionist-static-actions button", "Pre Check-in");
  const checkInMessage = document.querySelector(".receptionist-static-status")?.textContent;
  if (!checkInMessage?.includes("completed successfully") || !checkInMessage.includes("05:46:23 IST")) {
    throw new Error("Whole-room Pre Check-in did not show the actual arrival time");
  }
  await click(".receptionist-room-picker:first-child button", "Select room");
  if (document.querySelector(".receptionist-room-options")?.textContent?.includes("AC 1")) {
    throw new Error("Checked-in room still appears in the eligible list");
  }
  if (bedFetches !== 2) throw new Error("Check-in should use eligible allotments to list beds");
  await click(".receptionist-static-actions button", "Check-out");
  await click(".receptionist-room-picker:first-child button", "Select room");
  await click("button[role='option']", "AC 1");
  expectDetails(["ROOM-001", "First Room Guest", "Second Room Guest", "18:10:46", "14:15", "₹50.00"]);
  const chooseRefund = async (value: string) => {
    const select = document.querySelectorAll<HTMLSelectElement>(".receptionist-payment-panel select")[0];
    if (!select) throw new Error("Missing final early checkout refund choice");
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await pause();
  };
  await click(".receptionist-static-actions button", "Check-out");
  if (checkoutRequests.length || !status().includes("Choose No refund")) {
    throw new Error("Early checkout proceeded without a refund decision");
  }
  await chooseRefund("YES");
  await click(".receptionist-static-actions button", "Process refund");
  for (let n = 0; n < 40 && !document.body.textContent?.includes("Refund Calculation"); n++) await pause();
  if (!document.body.textContent?.includes("Refund Calculation") ||
      !document.body.textContent.includes("ROOM-001") || checkoutRequests.length) {
    throw new Error("Refund calculation did not open for the selected stay");
  }
  await click("button", "BACK TO DASHBOARD");
  await chooseRefund("NO");
  await click(".receptionist-static-actions button", "Check-out");
  if (checkoutRequests[0]?.route !== "check-outs/room" || checkoutRequests[0]?.body.room_id !== "ac" ||
      checkoutRequests[0].body.checkout_type !== "PRE_CHECKOUT" || checkoutRequests[0].body.skip_refund !== true) {
    throw new Error("AC checkout did not use the room endpoint");
  }
  if (!status().includes("Email · Pending")) throw new Error("Missing queued checkout status");
  for (let i = 0; i < 45 && !status().includes("Email · Sent"); i++) await pause();
  if (!status().includes("Email · Sent")) throw new Error("Checkout status did not refresh");
  await click(".receptionist-room-picker:first-child button", "Select room");
  if (document.querySelector(".receptionist-room-options")?.textContent?.includes("AC 1")) {
    throw new Error("Room checkout did not remove all occupants in the room");
  }
  await click(".receptionist-room-picker:last-child button", "Select room");
  await click("button[role='option']", "DM 1");
  await click(".receptionist-bed-picker > button", "Select bed");
  await click("button[role='option']", "Bed 1");
  expectDetails(["BED-001", "First Bed Guest", "₹120.00", "₹170.00"], ["Second Bed Guest"]);
  await click(".receptionist-static-actions button", "Check-out");
  if (checkoutRequests[1]?.route !== "check-outs" || checkoutRequests[1]?.body.allotment_id !== "dm1" ||
      checkoutRequests[1]?.body.checkout_type !== "DELAYED_CHECKOUT" || checkoutRequests[1]?.body.skip_refund === true) {
    throw new Error("DM checkout did not use the selected bed and delayed checkout type");
  }
  if (status().includes("Email")) throw new Error("Partial checkout showed an email status");
  await click(".receptionist-room-picker:last-child button", "Select room");
  await click("button[role='option']", "DM 1");
  await click(".receptionist-bed-picker > button", "Select bed");
  await click("button[role='option']", "Bed 2");
  expectDetails(["BED-002", "Second Bed Guest"], ["First Bed Guest"]);
  await click(".receptionist-static-actions button", "Check-out");
  if (!status().includes("Choose No refund") || checkoutRequests.length !== 2) {
    throw new Error("The final DM bed should require a refund choice after a prior early departure");
  }
  await click(".receptionist-room-picker:last-child button", "DM 1");
  await click("button[role='option']", "HALL");
  await click(".receptionist-bed-picker > button", "Select bed");
  await click("button[role='option']", "Bed 1");
  expectDetails(["HALL-001"]);
  await chooseRefund("YES");
  await click(".receptionist-static-actions button", "Process refund");
  await click("button", "CALCULATE REFUND");
  await click("button", "I confirm that the refund memo");
  let savedMemoText: string | undefined;
  Object.defineProperty(window, "electronAPI", { configurable: true, value: {
    saveRefundMemoPdf: async () => {
      savedMemoText = document.querySelector(".refund-memo-print-document")?.textContent ?? undefined;
    },
  } });
  await click("button", "SAVE REFUND MEMO & CONTINUE");
  Reflect.deleteProperty(window, "electronAPI");
  if (!savedMemoText?.includes("Generated at") || !savedMemoText.includes("IST")) {
    throw new Error("Saved checkout refund memo is missing the generation time");
  }
  if (!status().includes("Refund memo approved") || checkoutRequests.length !== 2) {
    throw new Error("Memo approval should return to the selected bed before checkout");
  }
  await click(".receptionist-static-actions button", "Check-out");
  if (checkoutRequests[2]?.route !== "check-outs" || checkoutRequests[2]?.body.allotment_id !== "hall1" ||
    checkoutRequests[2]?.body.checkout_type !== "PRE_CHECKOUT" || checkoutRequests[2]?.body.skip_refund !== false) {
    throw new Error("Hall checkout did not use the selected bed and pre checkout type");
  }
  if (!status().includes("Email · Skipped")) throw new Error("Missing skipped checkout status");

  root.render(<LanguageProvider><CheckOut userId="test" userName="Admin" userRole="ADMIN" onBack={noop} /></LanguageProvider>);
  await pause();
  await click("button", "RESUME BILL");
  await pause();
  if (!document.querySelector(".final-bill-title")?.textContent?.includes("12:36:39 IST")) {
    throw new Error("The printable final bill is missing the generation time");
  }
  const bedStays = [...document.querySelectorAll(".final-bill-stay-entry")].map((entry) => entry.textContent ?? "");
  if (bedStays.length !== 2 || !bedStays[0].includes("Bed 1") || !bedStays[0].includes("10:25:20 AM") ||
      !bedStays[1].includes("Bed 2") || !bedStays[1].includes("09:35:23 AM") || !bedStays[1].includes("11:05:11 AM")) {
    throw new Error("The printable Hall bill does not show each bed’s actual arrival and departure");
  }
}

void run().then(
  () => { document.getElementById("result")!.textContent = "PASS"; },
  (error: unknown) => { document.getElementById("result")!.textContent = `FAIL: ${String(error)}`; }
);
