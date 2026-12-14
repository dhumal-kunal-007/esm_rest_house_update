// Local, synthetic-data-only dashboard smoke test.
import { createRoot } from "react-dom/client";
import "../src/index.css";
import ReceptionistDashboard from "../src/pages/ReceptionistDashboard";
import type { User } from "../src/App";
import type { BookingDraft, DirectBookingDetails } from "../src/pages/Booking";

const rooms = [
  { id: "ac", room_number: "AC 1", category_name: "AC", room_status: "AVAILABLE", total_beds: 3, available_beds: 0 },
  { id: "vip", room_number: "AC 22", category_name: "VIP", room_status: "AVAILABLE", total_beds: 3, available_beds: 3, can_book: false, is_other_authority_room: true },
  { id: "dm", room_number: "DM 1", category_name: "DORMITORY", gender_restriction: "MALE", room_status: "AVAILABLE", total_beds: 12, available_beds: 7 },
  { id: "dmfull", room_number: "DM 2", category_name: "DORMITORY", gender_restriction: "MALE", room_status: "AVAILABLE", total_beds: 12, available_beds: 12 },
  { id: "hall", room_number: "HALL", category_name: "HALL", room_status: "AVAILABLE", total_beds: 30, available_beds: 30 },
  { id: "female", room_number: "DM 4", category_name: "DORMITORY", gender_restriction: "FEMALE", room_status: "AVAILABLE", total_beds: 12, available_beds: 12 },
];
window.fetch = async (input) => {
  const url = String(input);
  let result: unknown = {};
  if (url.includes("/rooms/capacities")) result = { capacities: rooms.map((room) => ({ room_id: room.id, room_capacity: room.total_beds, bed_capacity: room.total_beds, esm_room_rate: 100, serving_room_rate: 150, civilian_room_rate: 220 })) };
  else if (url.includes("/api/rooms?")) result = { rooms };
  else if (url.includes("/rooms/") && url.includes("/beds?")) {
    const room = rooms.find((item) => url.includes(`/${item.id}/`))!;
    result = { beds: Array.from({ length: room.total_beds }, (_, i) => ({ id: `${room.id}-${i}`, bed_number: i + 1, bed_status: i < room.available_beds ? "AVAILABLE" : "OCCUPIED" })) };
  } else if (url.includes("/address/pincode/")) result = { records: [] };
  else if (url.includes("/suggestions")) result = { serviceNumbers: [] };
  return new Response(JSON.stringify(result), { status: 200, headers: { "Content-Type": "application/json" } });
};
let submitted: { booking: BookingDraft; details: DirectBookingDetails } | undefined;
let scanCount = 0;
Object.defineProperty(window, "electronAPI", { value: {
  scanBookingDocument: async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const jpeg = canvas.toDataURL("image/jpeg").split(",")[1];
    return { fileName: `scan-${++scanCount}.jpg`, mimeType: "image/jpeg", content: Uint8Array.from(atob(jpeg), (byte) => byte.charCodeAt(0)) };
  },
} });
createRoot(document.getElementById("root")!).render(<ReceptionistDashboard user={{ id: "test", name: "Test", role: "RECEPTIONIST" } as User} onLogout={() => {}} onDirectContinue={(booking, details) => { submitted = { booking, details }; return false; }} />);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const add = () => document.querySelector<HTMLButtonElement>(".receptionist-add-guest")!;
const guestCount = () => document.querySelectorAll('.receptionist-occupant-row:not(.header)').length;
const noCapacityWarning = () => !/Maximum room capacity reached|Maximum \d+ guests per booking/.test(document.querySelector(".receptionist-guest-limit")?.textContent ?? "");
const field = (name: string) => document.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${name}"]`)!;
const value = (element: HTMLInputElement | HTMLSelectElement, next: string) => {
  const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, next);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
};
const upload = (element: HTMLInputElement, name: string) => {
  const transfer = new DataTransfer(); transfer.items.add(new File(["%PDF-1.4\n%%EOF"], name, { type: "application/pdf" }));
  element.files = transfer.files; element.dispatchEvent(new Event("change", { bubbles: true }));
};
const applicant = (label: string) => Array.from(document.querySelectorAll<HTMLLabelElement>(".applicant-grid > label")).find((item) => item.textContent?.trim().startsWith(label))!.querySelector<HTMLInputElement>("input")!;
const selectRoom = async (group: number, room: string) => {
  document.querySelectorAll<HTMLButtonElement>(".receptionist-room-picker button")[group].click();
  await pause(30);
  Array.from(document.querySelectorAll<HTMLButtonElement>('.receptionist-room-options [role="option"]')).find((button) => button.textContent?.includes(room))!.click();
  await pause(150);
};

async function run() {
  const checks: Record<string, boolean> = {};
  let everyClickAddsOne = true;
  const appendUntil = async (target: number) => {
    // Bounded even when the Add Guest button deliberately has no row limit.
    const clicks = Math.max(0, target - guestCount());
    for (let index = 0; index < clicks; index++) {
      const before = guestCount();
      everyClickAddsOne &&= !add().disabled;
      add().click();
      await pause(25);
      everyClickAddsOne &&= guestCount() === before + 1;
    }
  };
  const panelRects = () => [".receptionist-applicant-panel", ".receptionist-occupants-panel", ".receptionist-payment-panel", ".receptionist-static-actions"].map((selector) => {
    const rect = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
    return [rect.x, rect.y, rect.width, rect.height];
  });
  const noPageScroll = () => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight;
  await pause(400);
  checks.locked = add().disabled && guestCount() === 1;
  const guestTable = document.querySelector<HTMLElement>(".receptionist-occupant-table")!;
  const firstGuest = guestTable.querySelector<HTMLElement>(".receptionist-occupant-row:not(.header)")!;
  const scanButton = firstGuest.querySelector<HTMLButtonElement>(".booking-scan-button")!;
  checks.scanFitsWithoutScrolling = guestTable.scrollHeight <= guestTable.clientHeight &&
    scanButton.getBoundingClientRect().bottom <= firstGuest.getBoundingClientRect().bottom + 1;
  add().click(); await pause(25);
  checks.lockedClickIgnored = guestCount() === 1;
  await selectRoom(0, "AC 1");
  checks.unlocked = !add().disabled;
  checks.roomBookingUsesApplicantCategory = !field("Occupant 1 occupancy category");
  const initialPanelRects = panelRects();
  await appendUntil(3);
  value(field("Occupant 1 name"), "Alpha"); value(field("Occupant 2 name"), "Beta"); value(field("Occupant 3 name"), "Gamma");
  upload(field("Occupant 1 ID document") as HTMLInputElement, "alpha.pdf"); upload(field("Occupant 3 ID document") as HTMLInputElement, "gamma.pdf");
  await pause(30);
  await appendUntil(4);
  checks.beyondRoomCapacity = guestCount() === 4 && !add().disabled && noCapacityWarning();
  checks.addPreservesDetailsAndDocuments = field("Occupant 1 name").value === "Alpha" && field("Occupant 2 name").value === "Beta" && field("Occupant 3 name").value === "Gamma" && (field("Occupant 1 ID document") as HTMLInputElement).files?.[0]?.name === "alpha.pdf" && (field("Occupant 3 ID document") as HTMLInputElement).files?.[0]?.name === "gamma.pdf";
  document.querySelector<HTMLButtonElement>('[aria-label="Remove occupant 4"]')!.click(); await pause(30);
  document.querySelector<HTMLButtonElement>('[aria-label="Remove occupant 2"]')!.click(); await pause(60);
  checks.removalPreservesDocuments = guestCount() === 2 && field("Occupant 2 name").value === "Gamma" && (field("Occupant 1 ID document") as HTMLInputElement).files?.[0]?.name === "alpha.pdf" && (field("Occupant 2 ID document") as HTMLInputElement).files?.[0]?.name === "gamma.pdf";
  checks.canAddAfterRemoval = !add().disabled;

  value(applicant("Service / Registration"), "TEST123"); value(applicant("Rank"), "Test"); value(applicant("Full Name"), "Applicant"); value(applicant("Mobile"), "9876543210"); value(applicant("Aadhaar"), "123456789012");
  upload(applicant("Applicant ID Document"), "applicant.pdf");
  value(field("Applicant PIN Code"), "411001"); await pause(50);
  value(field("Applicant locality or post office"), "Test locality"); value(field("Applicant district"), "Pune"); value(field("Applicant state or union territory"), "Maharashtra");
  value(field("Occupant 1 relationship"), "SELF"); await pause(30); value(field("Occupant 1 age"), "30"); value(field("Occupant 1 gender"), "MALE");
  value(field("Occupant 2 relationship"), "GUEST"); value(field("Occupant 2 age"), "25"); value(field("Occupant 2 gender"), "MALE"); value(field("Occupant 2 aadhaar"), "123456789013"); value(field("Occupant 2 mobile"), "9876543211");
  await pause(100);
  const book = Array.from(document.querySelectorAll<HTMLButtonElement>(".receptionist-static-actions button")).find((button) => button.textContent === "Book")!;
  checks.bookEnabled = !book.disabled;
  book.click(); await pause(100);
  checks.bookingPayload = submitted?.booking.guests.length === 2 && submitted.booking.guests[1].name === "Gamma" && submitted.booking.guests[1].document?.name === "gamma.pdf" && submitted.booking.guests[1].relationshipProofType === "AADHAAR CARD" && submitted.booking.guests[1].relationshipProofNumber === "123456789013";

  const openScan = async (target: string) => {
    document.querySelector<HTMLButtonElement>(`[aria-label="Scan ${target}"]`)!.click();
    await pause(80);
    return document.querySelector<HTMLDialogElement>(".booking-scan-dialog[open]")!;
  };
  const scanAction = (dialog: HTMLDialogElement, label: string) =>
    [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label)!.click();
  let scanDialog = await openScan("applicant ID");
  checks.scanShowsPreviewBeforeAttach = Boolean(scanDialog.querySelector("img")) &&
    Boolean(document.querySelector(".receptionist-document-field small")?.textContent?.includes("applicant.pdf"));
  scanAction(scanDialog, "Cancel");
  await pause(40);
  checks.scanCancelPreservesDocument = !document.querySelector(".booking-scan-dialog") &&
    Boolean(document.querySelector(".receptionist-document-field small")?.textContent?.includes("applicant.pdf"));
  scanDialog = await openScan("applicant ID");
  scanAction(scanDialog, "Confirm Scan");
  await pause(40);
  scanDialog = await openScan("occupant 2 ID");
  scanAction(scanDialog, "Confirm Scan");
  await pause(50);
  book.click();
  await pause(80);
  checks.confirmedScansUseCorrectApplicantAndGuest = submitted?.booking.serviceman.document?.name === "scan-2.jpg" &&
    submitted?.booking.guests[1].document?.name === "scan-3.jpg";

  await selectRoom(1, "AC 22");
  const requestApproval = [...document.querySelectorAll<HTMLButtonElement>(".receptionist-static-actions button")]
    .find((button) => button.textContent === "Request Approval");
  checks.authorityRoomSelectable = Boolean(requestApproval && !requestApproval.disabled);
  checks.authorityPaymentHidden = !document.querySelector(".receptionist-payment-panel select");
  requestApproval?.click();
  await pause(80);
  checks.authorityRequestWithoutPayment = submitted?.details.roomId === "vip" &&
    submitted.details.requiresAuthorityApproval === true && submitted.details.paymentReceived === false;

  await selectRoom(4, "DM 1");
  const applicantCategory = document.querySelector<HTMLSelectElement>(".applicant-grid > label:has(select option[value='ESM']) select")!;
  const dailyRent = () => document.querySelector(".receptionist-payment-summary strong")?.textContent;
  checks.dormGuestsDefaultToApplicant = field("Occupant 1 occupancy category").value === "ESM" &&
    field("Occupant 2 occupancy category").value === "ESM" && dailyRent() === "₹200";
  value(field("Occupant 2 occupancy category"), "CIVILIAN");
  value(applicantCategory, "SERVING");
  await pause(50);
  checks.dormRentUsesEachCategory = field("Occupant 1 occupancy category").value === "SERVING" &&
    field("Occupant 2 occupancy category").value === "CIVILIAN" && dailyRent() === "₹370";
  value(field("Occupant 1 bed"), "dm-0");
  value(field("Occupant 2 bed"), "dm-1");
  await pause(50);
  book.click();
  await pause(80);
  checks.submittedBedCategories = submitted?.details.guestTypesByIndex?.join(",") === "SERVING,CIVILIAN";
  const assignedRooms = (guest: number) => [...(field(`Occupant ${guest} room`) as HTMLSelectElement).options]
    .map((option) => option.value).filter(Boolean);
  checks.maleRoomChoices = assignedRooms(1).join(",") === "dm,dmfull,hall";
  const bedTwo = field("Occupant 2 bed") as HTMLSelectElement;
  checks.duplicateBedDisabled = [...bedTwo.options].some((option) => option.value === "dm-0" && option.disabled);
  value(field("Occupant 2 gender"), "FEMALE");
  await pause(50);
  checks.genderChangeResetsBed = !field("Occupant 2 bed").value && assignedRooms(2).join(",") === "female";
  value(field("Occupant 2 room"), "female");
  await pause(100);
  value(field("Occupant 2 bed"), "female-0");
  await pause(50);
  book.click();
  await pause(80);
  checks.mixedBooking = submitted?.details.roomIdsByIndex?.join(",") === "dm,female" &&
    submitted?.details.bedIds["1"] === "female-0";
  const printedBeds = [...document.querySelectorAll(".receptionist-application-print tbody tr td:last-child")];
  checks.printShowsEachGuestsRoomAndBed = printedBeds[0]?.textContent === "DM 1 · Bed 1" &&
    printedBeds[1]?.textContent === "DM 4 · Bed 1";
  value(field("Occupant 2 gender"), "MALE");
  await pause(50);
  await appendUntil(8);
  checks.newGuestInheritsApplicantCategory = field("Occupant 8 occupancy category").value === "SERVING";
  value(field("Occupant 3 gender"), "MALE");
  await pause(25);
  checks.beyondDormRemainingCapacity = guestCount() === 8 && !add().disabled && noCapacityWarning();
  const bedSelect = field("Occupant 1 bed") as HTMLSelectElement;
  checks.occupiedBedsDisabled = Array.from(bedSelect.options).some((option) => option.value === "dm-7" && option.disabled);
  value(field("Occupant 1 bed"), "dm-0"); value(field("Occupant 2 bed"), "dm-1"); value(field("Occupant 3 bed"), "dm-2");
  document.querySelector<HTMLButtonElement>('[aria-label="Remove occupant 2"]')!.click(); await pause(50);
  checks.bedReindexed = (field("Occupant 2 bed") as HTMLSelectElement).value === "dm-2";
  const panel = document.querySelector<HTMLElement>(".receptionist-occupants-panel")!, panelRect = panel.getBoundingClientRect();
  const controls = Array.from(panel.querySelectorAll<HTMLElement>(".receptionist-occupant-row:not(.header) input,.receptionist-occupant-row:not(.header) select,.receptionist-remove-guest"));
  checks.rowsVisible = controls.every((control) => { const rect = control.getBoundingClientRect(); return rect.bottom <= panelRect.bottom + 1 && rect.right <= panelRect.right + 1 && rect.height >= 18; });
  checks.noPageScroll = noPageScroll();
  await selectRoom(4, "DM 2");
  await appendUntil(13);
  const fullDormCount = guestCount();
  checks.beyondFullDormCapacity = fullDormCount === 13 && !add().disabled && noCapacityWarning();
  await selectRoom(4, "HALL");
  for (let index = 1; index <= guestCount(); index++) {
    value(field(`Occupant ${index} gender`), "MALE");
    await pause(10);
    value(field(`Occupant ${index} room`), "hall");
    await pause(10);
  }
  value(field("Occupant 1 occupancy category"), "ESM");
  value(field("Occupant 2 occupancy category"), "CIVILIAN");
  await pause(50);
  checks.hallRentUsesEachCategory = dailyRent() === `₹${100 + 220 + (guestCount() - 2) * 150}`;
  await appendUntil(35);
  const hallCount = guestCount();
  checks.beyondThirtyGuests = hallCount === 35 && !add().disabled && noCapacityWarning();
  checks.everyClickAddsOne = everyClickAddsOne;
  checks.noPageScrollWithThirtyFiveGuests = noPageScroll();
  checks.panelsStayFixed = panelRects().every((rect, panelIndex) => rect.every((dimension, index) => Math.abs(dimension - initialPanelRects[panelIndex][index]) <= 1));
  const compressedRowHeight = field("Occupant 35 name").getBoundingClientRect().height;
  checks.layoutAdvisoryDoesNotBlockAdding = compressedRowHeight >= 18 || (document.querySelector(".receptionist-guest-limit")?.textContent?.includes("compressed") === true && !add().disabled);
  const panelHeight = panel.clientHeight;
  Array.from(document.querySelectorAll<HTMLButtonElement>(".receptionist-static-actions button")).find((button) => button.textContent === "Cancel")!.click(); await pause(80);
  checks.resetRestoresLockedSingleRow = add().disabled && guestCount() === 1 && !field("Occupant 1 name").value && (field("Occupant 1 ID document") as HTMLInputElement).files?.length === 0;
  await selectRoom(0, "AC 1");
  await appendUntil(2);
  document.querySelectorAll<HTMLButtonElement>(".receptionist-static-tabs button")[2].click(); await pause(80);
  checks.readOnlyLocked = !add() && !field("Occupant 1 name") &&
    Boolean(document.querySelector(".receptionist-check-in"));
  if (location.search.includes("showhall")) {
    document.querySelectorAll<HTMLButtonElement>(".receptionist-static-tabs button")[0].click(); await pause(80);
    await selectRoom(4, "HALL");
    await appendUntil(35);
  }
  document.title = `GUEST_TEST:${JSON.stringify({ checks, fullDormCount, hallCount, compressedRowHeight, panelHeight, viewport: [innerWidth, innerHeight] })}`;
}
run().catch((error) => { document.title = `GUEST_ERROR:${error}`; });
