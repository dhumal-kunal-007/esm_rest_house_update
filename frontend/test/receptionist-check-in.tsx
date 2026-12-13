import { createRoot } from "react-dom/client";
import "../src/index.css";
import ReceptionistDashboard from "../src/pages/ReceptionistDashboard";
import type { User } from "../src/App";

const scheduled = {
  booking_person_mobile: "9999999999",
  check_in_date: "2026-01-01",
  expected_check_out_date: "2026-01-02",
  check_in_available: true,
};
const wholeRoom = {
  ...scheduled,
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
  { ...dorm, allotment_id: "dm2", guest_id: "guest4", guest_name: "Second Bed Guest", bed_id: "bed2", bed_number: 2, booking_id: "bed-booking2", booking_reference: "BED-002" },
];
const occupiedRoom = {
  id: "dm", room_number: "DM 1", category_name: "DORMITORY",
  room_status: "OCCUPIED", total_beds: 3, available_beds: 1,
  assignments: [{ guest_name: "Room Summary Guest" }],
};
const occupiedBeds = [
  { id: "bed1", bed_number: 1, bed_status: "OCCUPIED", guest_name: "Bed One Occupant",
    check_in_date: "2026-12-11", actual_check_in_at: "2026-12-12T18:10:46" },
  { id: "bed2", bed_number: 2, bed_status: "RESERVED", guest_name: "Bed Two Occupant",
    check_in_date: "2026-12-12" },
  { id: "bed3", bed_number: 3, bed_status: "AVAILABLE" },
  ...Array.from({ length: 14 }, (_, index) => ({ id: `bed${index + 4}`, bed_number: index + 4, bed_status: "AVAILABLE" })),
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
  is_early_checkout: false,
  is_late_checkout: item.room_id === "dm",
  is_final_checkout_group: item.allotment_id === "dm2",
  has_prior_early_checkout: item.allotment_id === "dm2",
  delayed_checkout_estimate: item.room_id === "dm" ? { amount: 120, billableHours: 2 } : null,
}));
checkedInGuests.push({
  ...checkedInGuests[2], room_id: "hall", room_number: "HALL", category_name: "HALL",
  allotment_id: "hall1", bed_id: "hall-bed1", booking_id: "hall-booking", booking_reference: "HALL-001",
  is_early_checkout: true, is_late_checkout: false, delayed_checkout_estimate: null,
});
const checkoutRequests: Array<{ route: string; body: Record<string, string> }> = [];
let checkoutRefundAllotmentId = "";
let bedFetches = 0;

window.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/check-ins/eligible")) return Response.json({ guests });
  if (url.endsWith("/check-outs/eligible")) return Response.json(checkedInGuests);
  if (url.includes("/api/check-outs") && init?.method === "POST") {
    checkoutRequests.push({ route: url.split("/api/")[1], body: JSON.parse(String(init.body)) });
    return Response.json({}, { status: 201 });
  }
  if (url.endsWith("/check-ins/room") && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    return body.booking_id === "room-booking" && body.room_id === "ac"
      ? Response.json({}) : Response.json({ message: "Wrong room booking" }, { status: 400 });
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
  ] });
  return Response.json({});
};

const noop = () => {};
createRoot(document.getElementById("root")!).render(
  <ReceptionistDashboard
    user={{ id: "test", name: "Test", role: "RECEPTIONIST" } as User}
    onLogout={noop}
    onHousekeeping={noop}
    onLostAndFound={noop}
    onDailyReport={noop}
    onBookingCancellation={noop}
    onRecentBookings={noop}
    onCheckoutRefund={(allotmentId) => { checkoutRefundAllotmentId = allotmentId; }}
    onDirectContinue={() => true}
  />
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
  await click(".receptionist-room-picker:first-child button", "Select room");
  const bookedRoom = findButton("button[role='option']", "AC 1");
  bookedRoom.focus();
  await pause();
  if (!occupancyCard().includes("Booked Room Guest")) throw new Error("Missing booked room details");
  expectCardPlacement(bookedRoom, true);
  await click(".receptionist-room-picker:last-child button", "Select room");
  const room = findButton("button[role='option']", "DM 1");
  room.focus();
  room.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await pause();
  if (occupancyCard()) throw new Error("Occupancy card shown on dormitory room");
  await click("button[role='option']", "DM 1");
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
  await click(".receptionist-static-tabs button", "Check-in");
  await click(".receptionist-room-picker:last-child button", "Select room");
  await click("button[role='option']", "DM 1");
  await click(".receptionist-bed-picker > button", "Select bed");
  await click("button[role='option']", "Bed 1");
  expectDetails(["BED-001", "First Bed Guest", "DM 1 · Bed 1"], ["Second Bed Guest"]);
  await click(".receptionist-bed-picker > button", "Bed 1");
  await click("button[role='option']", "Bed 2");
  expectDetails(["BED-002", "Second Bed Guest", "DM 1 · Bed 2"], ["First Bed Guest"]);
  await click(".receptionist-room-picker:first-child button", "Select room");
  await click("button[role='option']", "AC 1");
  expectDetails(["ROOM-001", "Room Applicant", "First Room Guest", "Second Room Guest"], ["BED-002"]);
  await click(".receptionist-static-actions button", "Check-in");
  if (!document.querySelector(".receptionist-static-status")?.textContent?.includes("completed successfully")) {
    throw new Error("Whole-room check-in did not complete");
  }
  await click(".receptionist-room-picker:first-child button", "Select room");
  if (document.querySelector(".receptionist-room-options")?.textContent?.includes("AC 1")) {
    throw new Error("Checked-in room still appears in the eligible list");
  }
  if (bedFetches !== 2) throw new Error("Check-in should use eligible allotments to list beds");
  await click(".receptionist-static-tabs button", "Check-out");
  await click(".receptionist-room-picker:first-child button", "Select room");
  await click("button[role='option']", "AC 1");
  expectDetails(["ROOM-001", "First Room Guest", "Second Room Guest", "18:10:46", "14:15", "₹50.00"]);
  await click(".receptionist-static-actions button", "Check-out");
  if (checkoutRequests[0]?.route !== "check-outs/room" || checkoutRequests[0]?.body.room_id !== "ac" ||
    checkoutRequests[0]?.body.checkout_type !== "SCHEDULED") {
    throw new Error("AC checkout did not use the room endpoint and scheduled checkout type");
  }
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
    checkoutRequests[1]?.body.checkout_type !== "DELAYED_CHECKOUT") {
    throw new Error("DM checkout did not use the selected bed and delayed checkout type");
  }
  await click(".receptionist-room-picker:last-child button", "Select room");
  await click("button[role='option']", "DM 1");
  await click(".receptionist-bed-picker > button", "Select bed");
  await click("button[role='option']", "Bed 2");
  expectDetails(["BED-002", "Second Bed Guest"], ["First Bed Guest"]);
  await click(".receptionist-static-actions button", "Check-out");
  if (checkoutRefundAllotmentId !== "dm2" || checkoutRequests.length !== 2) {
    throw new Error("The final DM bed should open the refund workflow after a prior early departure");
  }
  await click(".receptionist-room-picker:last-child button", "DM 1");
  await click("button[role='option']", "HALL");
  await click(".receptionist-bed-picker > button", "Select bed");
  await click("button[role='option']", "Bed 1");
  expectDetails(["HALL-001"]);
  await click(".receptionist-static-actions button", "Check-out");
  if (checkoutRequests[2]?.route !== "check-outs" || checkoutRequests[2]?.body.allotment_id !== "hall1" ||
    checkoutRequests[2]?.body.checkout_type !== "PRE_CHECKOUT") {
    throw new Error("Hall checkout did not use the selected bed and pre checkout type");
  }
}

void run().then(
  () => { document.getElementById("result")!.textContent = "PASS"; },
  (error: unknown) => { document.getElementById("result")!.textContent = `FAIL: ${String(error)}`; }
);
