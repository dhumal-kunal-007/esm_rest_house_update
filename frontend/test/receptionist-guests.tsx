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
const savedApplicant = {
  id: "test-profile", full_name: "Saved Applicant", mobile_number: "9000000000",
  email: "applicant@example.test", rank: "Test Rank", aadhaar_number: "100000000001",
  structured_address: { pincode: "411001", locality: "Pune", district: "Pune", state: "Maharashtra" },
};
window.fetch = async (input, init) => {
  const url = String(input);
  let result: unknown = {};
  if (url.includes("/rooms/capacities")) result = { capacities: rooms.map((room) => ({ room_id: room.id, room_capacity: room.total_beds, bed_capacity: room.total_beds, esm_room_rate: 100, serving_room_rate: 150, civilian_room_rate: 220 })) };
  else if (url.includes("/api/rooms?")) result = { rooms };
  else if (url.includes("/rooms/") && url.includes("/beds?")) {
    const room = rooms.find((item) => url.includes(`/${item.id}/`))!;
    result = { beds: Array.from({ length: room.total_beds }, (_, i) => ({ id: `${room.id}-${i}`, bed_number: i + 1, bed_status: i < room.available_beds ? "AVAILABLE" : "OCCUPIED" })) };
  } else if (url.endsWith("/rooms/dormitory/bed-holds") && init?.method === "PUT") {
    result = { held: JSON.parse(String(init.body)).selections.length };
  } else if (url.includes("/address/pincode/")) result = { records: [] };
  else if (url.includes("/suggestions")) result = { serviceNumbers: url.includes("WIDOW-TEST") ? ["WIDOW-TEST"] : [] };
  else if (url.endsWith("/family-profiles/by-aadhaar")) {
    const matched = init?.method === "POST" && JSON.parse(String(init.body)).aadhaar_number === savedApplicant.aadhaar_number;
    result = { serviceMember: matched ? savedApplicant : null, guests: [] };
  } else if (url.endsWith("/family-profiles?service_number=WIDOW-TEST")) {
    result = { serviceMember: { ...savedApplicant, service_number: "WIDOW-TEST" }, guests: [{
      id: "legacy-wife", guest_name: "Saved Spouse", guest_category: "FEMALE", gender: "FEMALE", relationship: "WIFE",
    }] };
  }
  return new Response(JSON.stringify(result), { status: 200, headers: { "Content-Type": "application/json" } });
};
let submitted: { booking: BookingDraft; details: DirectBookingDetails } | undefined;
let submissions = 0;
let holdSubmission: Promise<void> | undefined;
let scanCount = 0;
Object.defineProperty(window, "electronAPI", { value: {
  scanBookingDocument: async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const jpeg = canvas.toDataURL("image/jpeg").split(",")[1];
    return { fileName: `scan-${++scanCount}.jpg`, mimeType: "image/jpeg", content: Uint8Array.from(atob(jpeg), (byte) => byte.charCodeAt(0)) };
  },
} });
createRoot(document.getElementById("root")!).render(<ReceptionistDashboard user={{ id: "test", name: "Test", role: "RECEPTIONIST" } as User} onLogout={() => {}} onDirectContinue={async (booking, details) => {
  submissions += 1;
  submitted = { booking, details };
  await holdSubmission;
  return false;
}} />);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const add = () => document.querySelector<HTMLButtonElement>(".receptionist-add-guest")!;
const guestCount = () => document.querySelectorAll('.receptionist-occupant-row:not(.header)').length;
const noCapacityWarning = () => !/Maximum room capacity reached|Maximum \d+ guests per booking/.test(document.querySelector(".receptionist-guest-limit")?.textContent ?? "");
const field = (name: string) => document.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${name}"]`)!;
const value = (element: HTMLInputElement | HTMLSelectElement, next: string) => {
  if (!element) throw new Error("Expected form field is missing");
  const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, next);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
};
const upload = (element: HTMLInputElement, name: string) => {
  const transfer = new DataTransfer(); transfer.items.add(new File(["%PDF-1.4\n%%EOF"], name, { type: "application/pdf" }));
  element.files = transfer.files; element.dispatchEvent(new Event("change", { bubbles: true }));
};
const applicant = (label: string) => Array.from(document.querySelectorAll<HTMLLabelElement>(".applicant-grid label")).find((item) => item.textContent?.trim().startsWith(label))!.querySelector<HTMLInputElement>("input")!;
const selectRoom = async (group: number, room: string) => {
  const view = group >= 3 ? "Dormitory" : "Rooms";
  const tab = [...document.querySelectorAll<HTMLButtonElement>(".receptionist-booking-view-tabs button")]
    .find((button) => button.textContent === view)!;
  if (!tab.classList.contains("active")) {
    tab.click();
    await pause(100);
  }
  if (group >= 3) {
    document.querySelectorAll<HTMLButtonElement>(".receptionist-room-picker button")[group - 3].click();
    await pause(40);
  }
  const selector = group >= 3 ? ".receptionist-room-options [role=option]" : ".receptionist-room-card";
  const button = [...document.querySelectorAll<HTMLButtonElement>(selector)].find(
    (option) => option.textContent?.trim().startsWith(room)
  );
  if (!button) throw new Error(`Missing ${view} selection for ${room}`);
  button.click();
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
  checks.locked = !add() && guestCount() === 1;
  const guestTable = document.querySelector<HTMLElement>(".receptionist-occupant-table")!;
  const firstGuest = guestTable.querySelector<HTMLElement>(".receptionist-occupant-row:not(.header)")!;
  const scanButton = firstGuest.querySelector<HTMLButtonElement>(".booking-scan-button")!;
  checks.scanFitsWithoutScrolling = guestTable.scrollHeight <= guestTable.clientHeight &&
    scanButton.getBoundingClientRect().bottom <= firstGuest.getBoundingClientRect().bottom + 1;
  add()?.click(); await pause(25);
  checks.lockedClickIgnored = guestCount() === 1;
  await selectRoom(0, "AC 1");
  checks.roomRowsMatchCapacity = !add() && guestCount() === 3 && !field("Occupant 1 name").disabled;
  const relationship = (index: number) => field(`Occupant ${index} relationship`) as HTMLSelectElement;
  const unavailable = (index: number, option: string) => relationship(index).querySelector<HTMLOptionElement>(`option[value="${option}"]`)?.disabled;
  checks.relationshipOrder = Array.from(relationship(1).options).slice(1).map((option) => option.text).join(",") === "Self,Spouse,Mother,Father,Child,Guest";
  let uniqueRelationships = true;
  for (const option of ["SELF", "SPOUSE", "MOTHER", "FATHER"]) {
    value(relationship(1), option); await pause(20);
    uniqueRelationships &&= unavailable(2, option) === true && unavailable(1, option) === false;
    value(relationship(1), ""); await pause(20);
    uniqueRelationships &&= unavailable(2, option) === false;
  }
  checks.uniqueRelationshipsReleaseOnChange = uniqueRelationships;
  document.querySelector<HTMLButtonElement>('[aria-label="Clear occupant 1"]')?.click();
  await pause(20);
  const invoiceAction = () => [...document.querySelectorAll<HTMLButtonElement>(".receptionist-static-actions button")]
    .find((button) => button.textContent === "Generate Invoice")!;
  const book = invoiceAction();
  const paymentControl = (label: string) => [...document.querySelectorAll<HTMLLabelElement>(".receptionist-payment-panel label")]
    .find((item) => item.textContent?.startsWith(label))!.querySelector<HTMLInputElement | HTMLSelectElement>("input,select")!;
  checks.cashAmountIsRequired = book.disabled;
  checks.bookWaitsForInvoice = [...document.querySelectorAll<HTMLButtonElement>(".receptionist-static-actions button")]
    .find((button) => button.textContent === "Book")?.disabled === true;
  value(paymentControl("Amount Received"), "75"); await pause(35);
  book.click();
  await pause(40);
  const validation = document.querySelector<HTMLDialogElement>(".receptionist-booking-validation[open]")!;
  checks.missingBookingFieldsShowPopup = Boolean(validation?.textContent?.includes("Fill Mandatory Information !!!")) &&
    applicant("Full Name").getAttribute("aria-invalid") === "true" && field("Occupant 1 age").getAttribute("aria-invalid") === "true" && !submitted;
  validation.querySelector("button")!.click();
  await pause(30);
  checks.roomBookingUsesApplicantCategory = !field("Occupant 1 occupancy category");
  value(field("Occupant 1 name"), "Alpha"); value(field("Occupant 2 name"), "Gamma"); value(field("Occupant 3 name"), "Temporary");
  upload(field("Occupant 1 ID document") as HTMLInputElement, "alpha.pdf"); upload(field("Occupant 2 ID document") as HTMLInputElement, "gamma.pdf");
  await pause(30);
  document.querySelector<HTMLButtonElement>('[aria-label="Clear occupant 3"]')!.click(); await pause(60);
  checks.clearPreservesRoomCapacityAndOtherDocuments = guestCount() === 3 && !field("Occupant 3 name").value &&
    (field("Occupant 1 ID document") as HTMLInputElement).files?.[0]?.name === "alpha.pdf" &&
    (field("Occupant 2 ID document") as HTMLInputElement).files?.[0]?.name === "gamma.pdf";

  value(applicant("Service / Registration"), "TEST123"); value(applicant("Rank"), "Test"); value(applicant("Full Name"), "Applicant"); value(applicant("Mobile"), "9876543210"); value(applicant("Aadhaar"), "123456789012");
  await pause(20);
  checks.fixedBookingFieldClearsError = !applicant("Full Name").hasAttribute("aria-invalid");
  upload(applicant("Applicant ID Document"), "applicant.pdf");
  await pause(30);
  const uploadIcon = document.querySelector<HTMLButtonElement>('[aria-label="Upload applicant ID document"]')!;
  const viewIcon = document.querySelector<HTMLButtonElement>('[aria-label="View applicant ID document"]')!;
  let pickerClicked = false;
  applicant("Applicant ID Document").addEventListener("click", (event) => { event.preventDefault(); pickerClicked = true; }, { once: true });
  uploadIcon.click();
  let openedUrl = "";
  const originalOpen = window.open;
  window.open = () => ({ location: { replace: (url: string) => { openedUrl = url; } } } as Window);
  try { viewIcon.click(); } finally { window.open = originalOpen; }
  checks.documentIconsOpenPickerAndPreview = pickerClicked && openedUrl.startsWith("blob:") &&
    uploadIcon.offsetWidth === viewIcon.offsetWidth && uploadIcon.offsetHeight === viewIcon.offsetHeight;
  value(field("Applicant PIN Code"), "411001"); await pause(50);
  value(field("Applicant locality or post office"), "Test locality"); value(field("Applicant district"), "Pune"); value(field("Applicant state or union territory"), "Maharashtra");
  value(field("Occupant 1 relationship"), "SELF"); await pause(30); value(field("Occupant 1 age"), "30"); value(field("Occupant 1 gender"), "MALE");
  value(field("Occupant 2 relationship"), "GUEST"); value(field("Occupant 2 age"), "25"); value(field("Occupant 2 gender"), "MALE"); value(field("Occupant 2 aadhaar"), "123456789013"); value(field("Occupant 2 mobile"), "9876543211");
  await pause(100);
  const paymentMethod = paymentControl("Payment Method");
  value(paymentMethod, "CHEQUE"); await pause(30);
  const chequeNeedsNumber = book.disabled;
  value(paymentControl("Cheque No."), "123456");
  await pause(30);
  checks.chequeNumberAndDateAreRequired = chequeNeedsNumber && book.disabled && !submitted;
  value(paymentControl("Cheque Date"), "2026-12-14");
  book.click(); await pause(50);
  checks.chequeDetailsAreSubmitted = submitted?.details.transactionNumber === "123456" && submitted?.details.chequeDate === "2026-12-14";
  const chequeSubmission = submitted;
  value(paymentMethod, "UPI"); await pause(30);
  checks.upiStillRequiresItsOwnTransactionNumber = book.disabled && submitted === chequeSubmission;
  value(paymentMethod, "CASH"); await pause(35);
  value(paymentControl("Amount Received"), "75"); await pause(30);
  checks.bookEnabled = !book.disabled;
  checks.noApplicationVerification = !/Verify Application|Application verified|Verification pending/i.test(document.body.textContent ?? "");
  book.click(); await pause(100);
  checks.bookingPayload = submitted?.booking.guests.length === 2 && submitted.booking.guests[1].name === "Gamma" && submitted.booking.guests[1].document?.name === "gamma.pdf" && submitted.booking.guests[1].relationshipProofType === "AADHAAR CARD" && submitted.booking.guests[1].relationshipProofNumber === "123456789013";
  checks.cashAmountIsSubmitted = submitted?.details.cashAmountReceived === 75;
  value(applicant("Children Below 12"), "1"); await pause(45);
  checks.childCountAddsDedicatedRow = guestCount() === 4 && field("Occupant 4 relationship").value === "CHILD";
  value(relationship(1), "CHILD"); value(relationship(2), "CHILD"); await pause(25);
  checks.extraChildDoesNotConsumeRelationshipSlot = unavailable(3, "CHILD") === false;
  value(relationship(1), "SELF"); value(relationship(2), "GUEST"); await pause(25);
  value(field("Occupant 4 name"), "Child Guest"); value(field("Occupant 4 age"), "12");
  value(field("Occupant 4 gender"), "FEMALE"); value(field("Occupant 4 aadhaar"), "123456789014");
  value(field("Occupant 4 mobile"), "9876543210");
  upload(field("Occupant 4 ID document") as HTMLInputElement, "child.pdf");
  await pause(35);
  book.click(); await pause(60);
  checks.childAgeMustBeUnderTwelve = field("Occupant 4 age").getAttribute("aria-invalid") === "true" && submitted?.booking.guests.length === 2;
  document.querySelector<HTMLButtonElement>(".receptionist-booking-validation[open] button")!.click();
  value(field("Occupant 4 age"), "11"); await pause(35);
  book.click(); await pause(60);
  checks.childIsSubmittedAlongsideOccupiedRows = submitted?.booking.guests.length === 3 &&
    submitted.booking.guests[2].gender === "CHILD" && submitted.booking.guests[2].actualGender === "FEMALE";
  value(applicant("Children Below 12"), "0"); await pause(35);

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
  checks.roomAndDormitoryDraftsAreSeparate = guestCount() === 1 && !applicant("Full Name").value;
  for (const [label, text] of [["Service / Registration", "DM-TEST"], ["Rank", "Test Rank"],
    ["Full Name", "Dormitory Applicant"], ["Mobile", "9876543210"], ["Aadhaar", "123456789012"]]) {
    value(applicant(label), text);
  }
  value(field("Applicant PIN Code"), "411001");
  value(field("Applicant locality or post office"), "Pune");
  value(field("Applicant district"), "Pune");
  value(field("Applicant state or union territory"), "Maharashtra");
  upload(applicant("Applicant ID Document"), "dm-applicant.pdf");
  document.querySelector<HTMLButtonElement>(".receptionist-dormitory-bed-card.available")!.click();
  await pause(80);
  await appendUntil(2);
  value(relationship(1), "SELF");
  value(relationship(2), "GUEST");
  value(field("Occupant 2 name"), "DM Guest");
  for (const i of [1, 2]) {
    value(field(`Occupant ${i} age`), "32");
    value(field(`Occupant ${i} gender`), "MALE");
    upload(field(`Occupant ${i} ID document`) as HTMLInputElement, `dm-guest-${i}.pdf`);
  }
  value(field("Occupant 2 aadhaar"), "123456789013");
  value(field("Occupant 2 mobile"), "9876543211");
  await pause(150);
  const applicantCategory = document.querySelector<HTMLSelectElement>(".applicant-grid > label:has(select option[value='ESM']) select")!;
  const dailyRent = () => document.querySelector(".receptionist-payment-summary strong")?.textContent;
  checks.dormGuestsDefaultToApplicant = field("Occupant 1 occupancy category").value === "ESM" &&
    field("Occupant 2 occupancy category").value === "ESM";
  checks.dormRentWaitsForAllBeds = dailyRent() === "Pending";
  value(field("Occupant 1 bed"), "dm-0");
  value(field("Occupant 2 bed"), "dm-1");
  await pause(60);
  checks.dormRentAfterAssigningBeds = dailyRent() === "₹200";
  value(field("Occupant 2 occupancy category"), "CIVILIAN");
  value(applicantCategory, "SERVING");
  await pause(50);
  checks.dormRentUsesEachCategory = field("Occupant 1 occupancy category").value === "SERVING" &&
    field("Occupant 2 occupancy category").value === "CIVILIAN" && dailyRent() === "₹370";
  value(field("Occupant 1 bed"), "dm-0");
  value(field("Occupant 2 bed"), "dm-1");
  await pause(100);
  value(paymentControl("Amount Received"), "200");
  await pause(60);
  const beforeDoubleClick = submissions;
  let releaseSubmission!: () => void;
  holdSubmission = new Promise<void>((resolve) => { releaseSubmission = resolve; });
  invoiceAction().click();
  invoiceAction().click();
  await pause(30);
  checks.doubleClickSubmitsOnce = submissions === beforeDoubleClick + 1 && invoiceAction().disabled;
  releaseSubmission();
  holdSubmission = undefined;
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
  invoiceAction().click();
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
  const controls = Array.from(panel.querySelectorAll<HTMLElement>(".receptionist-occupant-row:not(.header) input:not([hidden]),.receptionist-occupant-row:not(.header) select,.receptionist-remove-guest"));
  checks.rowsReachable = controls.every((control) => {
    control.scrollIntoView({ block: "nearest", inline: "nearest" });
    const rect = control.getBoundingClientRect();
    return rect.top >= panelRect.top - 1 && rect.bottom <= panelRect.bottom + 1 &&
      rect.right <= panelRect.right + 1 && rect.height >= 18;
  });
  checks.noPageScroll = noPageScroll();
  await selectRoom(4, "DM 2");
  document.querySelector<HTMLButtonElement>(".receptionist-dormitory-bed-card.available")!.click();
  await pause(70);
  await appendUntil(13);
  const fullDormCount = guestCount();
  checks.beyondFullDormCapacity = fullDormCount === 13 && !add().disabled && noCapacityWarning();
  await selectRoom(4, "HALL");
  document.querySelector<HTMLButtonElement>(".receptionist-dormitory-bed-card.available")!.click();
  await pause(70);
  const hallPanelRects = panelRects();
  for (let index = 1; index <= guestCount(); index++) {
    value(field(`Occupant ${index} gender`), "MALE");
    await pause(10);
    value(field(`Occupant ${index} room`), "hall");
    await pause(10);
    value(field(`Occupant ${index} bed`), "");
    await pause(10);
  }
  for (let index = 1; index <= guestCount(); index++) {
    value(field(`Occupant ${index} bed`), `hall-${index - 1}`);
    await pause(10);
  }
  value(field("Occupant 1 occupancy category"), "ESM");
  value(field("Occupant 2 occupancy category"), "CIVILIAN");
  await pause(50);
  checks.hallRentUsesEachCategory = dailyRent() === `₹${100 + 220 + (guestCount() - 2) * 150}`;
  await appendUntil(35);
  const hallCount = guestCount();
  let limitedRelationships = true;
  for (const option of ["CHILD", "GUEST"]) {
    for (const index of [9, 10, 11, 12]) value(relationship(index), "");
    await pause(20);
    for (const index of [9, 10, 11]) value(relationship(index), option);
    await pause(25);
    limitedRelationships &&= [9, 10, 11].every((index) => relationship(index).value === option) && unavailable(12, option) === true;
    value(relationship(12), option); await pause(20);
    limitedRelationships &&= relationship(12).value === "";
    value(relationship(9), ""); await pause(20);
    limitedRelationships &&= unavailable(12, option) === false;
  }
  checks.relationshipLimitsApplyToHall = limitedRelationships;
  checks.beyondThirtyGuests = hallCount === 35 && !add().disabled && noCapacityWarning();
  checks.everyClickAddsOne = everyClickAddsOne;
  checks.noPageScrollWithThirtyFiveGuests = noPageScroll();
  checks.panelsStayFixed = panelRects().every((rect, panelIndex) => rect.every((dimension, index) => Math.abs(dimension - hallPanelRects[panelIndex][index]) <= 1));
  const compressedRowHeight = field("Occupant 35 name")?.getBoundingClientRect().height ?? 0;
  checks.layoutAdvisoryDoesNotBlockAdding = compressedRowHeight >= 18 || (document.querySelector(".receptionist-guest-limit")?.textContent?.includes("compressed") === true && !add().disabled);
  const panelHeight = panel.clientHeight;
  Array.from(document.querySelectorAll<HTMLButtonElement>(".receptionist-static-actions button")).find((button) => button.textContent === "Cancel")!.click(); await pause(80);
  checks.resetRestoresLockedSingleRow = !add() && guestCount() === 1 && !field("Occupant 1 name").value && (field("Occupant 1 ID document") as HTMLInputElement).files?.length === 0;
  await selectRoom(0, "AC 1");
  const applicantType = [...document.querySelectorAll(".applicant-grid > label")]
    .find((label) => label.textContent?.trim().startsWith("Applicant Type"))!.querySelector("select")!;
  checks.applicantTypeOrder = [...applicantType.options].map((option) => option.text).join(",") ===
    "Ex-Serviceman,Widow,Serving,Govt. Employee";
  value(applicantType, "GOVT_EMPLOYEE"); await pause(30);
  value(applicant("Aadhaar"), savedApplicant.aadhaar_number); await pause(450);
  checks.govtProfileAutofillsFromAadhaar = applicant("Service / Registration").disabled && applicant("Rank").disabled &&
    !applicant("Rank").value && applicant("Full Name").value === savedApplicant.full_name &&
    applicant("Mobile").value === savedApplicant.mobile_number && applicant("Email").value === savedApplicant.email &&
    field("Applicant PIN Code").value === savedApplicant.structured_address.pincode;
  value(applicant("Aadhaar"), "100000000002"); await pause(450);
  value(applicant("Full Name"), "Manual Applicant");
  checks.govtNoMatchAllowsManualEntry = applicant("Full Name").value === "Manual Applicant" && !applicant("Email").value;
  value(applicantType, "WIDOW"); await pause(30);
  const serviceNumberField = applicant("Service / Registration");
  serviceNumberField.focus();
  value(serviceNumberField, "WIDOW-TEST");
  await pause(30);
  document.querySelector<HTMLElement>(".receptionist-static-header h1")!.click();
  await pause(550);
  checks.suggestionsStayClosedAfterOutsideClick = !document.querySelector(".receptionist-service-suggestions");
  serviceNumberField.click(); await pause(30);
  checks.suggestionsReopenOnInputClick = Boolean(document.querySelector(".receptionist-service-suggestions"));
  serviceNumberField.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await pause(30);
  checks.escapeClosesSuggestions = !document.querySelector(".receptionist-service-suggestions") && serviceNumberField.value === "WIDOW-TEST";
  checks.widowProfileUsesRegistration = !applicant("Service / Registration").disabled &&
    applicant("Rank").value === savedApplicant.rank && applicant("Aadhaar").value === savedApplicant.aadhaar_number;
  const savedSpouse = document.querySelector<HTMLInputElement>(".receptionist-saved-guests input")!;
  value(relationship(1), "SPOUSE"); await pause(25);
  checks.savedSpouseUsesSameLimit = savedSpouse.disabled;
  value(relationship(1), ""); await pause(25);
  const clearFirst = document.querySelector<HTMLButtonElement>('[aria-label="Clear occupant 1"]');
  clearFirst?.click();
  await pause(35);
  savedSpouse.click();
  await pause(35);
  const spouseRow = [...document.querySelectorAll<HTMLInputElement>('input[aria-label^="Occupant "][aria-label$=" name"]')]
    .findIndex(input => input.value === "Saved Spouse") + 1;
  checks.legacyWifeRestoresAsSpouse = spouseRow > 0 &&
    relationship(spouseRow).value === "SPOUSE" && unavailable(spouseRow === 1 ? 2 : 1, "SPOUSE") === true;
  if (location.search.includes("showhall")) {
    document.querySelectorAll<HTMLButtonElement>("nav.receptionist-static-tabs:not(.receptionist-booking-view-tabs) button")[0].click(); await pause(80);
    document.querySelectorAll<HTMLButtonElement>(".receptionist-booking-view-tabs button")[1].click(); await pause(80);
    const maleHallPicker = document.querySelectorAll<HTMLButtonElement>(".receptionist-room-picker button")[1];
    maleHallPicker.click(); await pause(30);
    const hallOption = Array.from(document.querySelectorAll<HTMLButtonElement>('.receptionist-room-options [role="option"]'))
      .find((button) => button.textContent?.includes("HALL"));
    hallOption?.click(); await pause(80);
    await appendUntil(35);
  }
  const failed = Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name);
  if (failed.length) throw new Error(failed.join(", "));
  document.title = `GUEST_TEST:${JSON.stringify({ checks, fullDormCount, hallCount, compressedRowHeight, panelHeight, viewport: [innerWidth, innerHeight] })}`;
}
run().catch((error) => { document.title = `GUEST_ERROR:${error instanceof Error ? error.stack : error}`; });
