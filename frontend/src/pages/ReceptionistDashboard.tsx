import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "../App.css";
import { apiFetch } from "../api";
import { checkoutTypeFor, checkoutTypeLabels, needsCheckoutRefundDecision } from "../checkoutTiming";
import BookingApplicationPrint from "../components/BookingApplicationPrint";
import CheckoutEmailStatus from "../components/CheckoutEmailStatus";
import BookingDocumentScan from "../components/BookingDocumentScan";
import ReceptionistBookingResume from "./ReceptionistBookingResume";
import type { User } from "../App";
import type { BookingDraft, DirectBookingDetails, Guest } from "./Booking";
import { isBedRoom, MAX_BOOKING_GUESTS, roomGuestCapacity } from "./receptionistGuests";
import CheckoutFeedback, {
  type CheckoutFeedbackContext,
  type CheckoutFeedbackValues,
} from "./CheckoutFeedback";

const CheckOut = lazy(() => import("./CheckOut"));
type Operation = "CURRENT" | "ADVANCE" | "CHECK_IN" | "CHECK_OUT";

interface RoomOption {
  id: string;
  room_number: string;
  category_name: string;
  room_status: string;
  total_beds: number;
  available_beds: number;
  room_capacity?: number | null;
  bed_capacity?: number | null;
  can_book?: boolean;
  can_approve?: boolean;
  is_other_authority_room?: boolean;
  esm_room_rate?: number | null;
  serving_room_rate?: number | null;
  civilian_room_rate?: number | null;
  allowed_gender?: string | null;
  gender_restriction?: string | null;
  assignments?: RoomAssignment[];
  departing_assignments?: RoomAssignment[];
}

interface RoomAssignment {
  booking_reference?: string;
  booking_person_name?: string;
  booking_person_mobile?: string;
  guest_name?: string;
  mobile_number?: string;
  guest_address?: string;
  check_in_date?: string;
  expected_check_out_date?: string;
  actual_check_in_at?: string | null;
  expected_check_out_time?: string;
  check_in_status?: string;
}

interface BedOption {
  id: string;
  bed_number: number;
  bed_status: string;
  departing_on_arrival?: boolean;
  booking_reference?: string;
  booking_person_name?: string;
  booking_person_mobile?: string;
  guest_name?: string;
  mobile_number?: string;
  guest_address?: string;
  check_in_date?: string;
  expected_check_out_date?: string;
  actual_check_in_at?: string | null;
  expected_check_out_time?: string;
}

interface Reservation {
  allotment_id: string;
  booking_id: string;
  booking_reference: string;
  booking_person_name?: string | null;
  booking_person_mobile?: string | null;
  guest_id: string;
  guest_name: string;
  mobile_number?: string | null;
  relationship?: string | null;
  room_id: string;
  room_number: string;
  category_name?: string;
  gender_restriction?: string;
  allowed_gender?: string;
  bed_id?: string | null;
  bed_number?: number | null;
  check_in_date: string;
  expected_check_out_date: string;
  actual_check_in_at?: string | null;
  check_in_available?: boolean;
  pre_check_in_available?: boolean;
  blocking_booking_reference?: string | null;
  blocking_reservation?: RoomAssignment;
  housekeeping_incomplete?: boolean;
  expected_check_out_time?: string | null;
  booking_person_address?: string | null;
  booking_total?: number | string | null;
  amount_paid?: number | string | null;
  is_early_checkout?: boolean;
  is_late_checkout?: boolean;
  is_checkout_grace_period?: boolean;
  has_prior_early_checkout?: boolean;
  delayed_checkout_estimate?: { billableHours: number; amount: number } | null;
  is_final_checkout_group?: boolean;
  feedback_recorded?: boolean;
  has_approved_refund_memo?: boolean;
}

interface PostalRecord {
  id: string | number;
  post_office_name: string;
  locality?: string | null;
  taluka?: string | null;
  district?: string | null;
  state?: string | null;
}

const postalLocality = (record: PostalRecord) =>
  [record.locality, record.post_office_name !== record.locality ? record.post_office_name : null]
    .filter(Boolean).join(", ");

const postalLabel = (record: PostalRecord) =>
  [postalLocality(record), record.taluka, record.district, record.state].filter(Boolean).join(" — ");

const uniquePostalLabel = (record: PostalRecord, records: PostalRecord[]) => {
  const label = postalLabel(record);
  return records.filter((item) => postalLabel(item) === label).length > 1
    ? `${label} — ${record.id}` : label;
};

interface SavedGuestProfile {
  id: string;
  guest_name: string;
  gender: string;
  guest_category: string;
  relationship: string;
  mobile_number: string;
  address: string | null;
  aadhaar_number: string;
  has_document: boolean;
}

interface SavedServiceMemberProfile {
  id: string;
  service_number: string;
  rank: string;
  full_name: string;
  mobile_number: string;
  address: string;
  structured_address?: NonNullable<BookingDraft["serviceman"]["structuredAddress"]> | null;
  aadhaar_number: string;
  has_document: boolean;
}

interface ReceptionistDashboardProps {
  user: User;
  onLogout: () => void;
  onHousekeeping: () => void;
  onLostAndFound: () => void;
  onDailyReport: () => void;
  onBookingCancellation: () => void;
  onRecentBookings: () => void;
  resumeBookingId?: string;
  onLeaveResume?: () => void;
  onDirectContinue: (
    booking: BookingDraft,
    details: DirectBookingDetails
  ) => boolean | void | Promise<boolean | void>;
}

const today = () => {
  const date = new Date();
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
};

const addDays = (dateValue: string, days: number) => {
  const date = new Date(`${dateValue}T12:00:00`);
  date.setDate(date.getDate() + days);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
};

type OccupancyCategory = DirectBookingDetails["guestType"];
type OccupantRow = Guest & {
  rowKey: number;
  occupancyCategory?: OccupancyCategory;
  roomId?: string;
  bedId?: string;
};
let nextOccupantKey = 0;

const formatDateDisplay = (value: string) => {
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}-${month}-${year}` : "";
};

const formatScheduledDateTime = (
  dateValue?: string,
  timeValue?: string
) => {
  if (!dateValue) return "Not available";
  const date = formatDateDisplay(dateValue.slice(0, 10));
  const time = String(timeValue || "13:00").slice(0, 5);
  return `${date} · ${time}`;
};

const formatActualCheckIn = (value: string) => {
  const [date, time] = value.split("T");
  return `${formatDateDisplay(date)} · ${time}`;
};

const formatCheckoutMoney = (amount: number | string | null | undefined) =>
  amount == null ? "Not available" : `₹${Number(amount).toFixed(2)}`;

function ReceptionistDateField({
  value,
  disabled,
  min,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  min?: string;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="receptionist-date-field">
      <span>{formatDateDisplay(value)}</span>
      <input
        ref={inputRef}
        type="date"
        value={value}
        disabled={disabled}
        min={min}
        aria-label="Date in DD-MM-YYYY format"
        onChange={(event) => onChange(event.target.value)}
      />
      <button
        type="button"
        className="receptionist-date-picker-button"
        aria-label="Open calendar"
        disabled={disabled}
        onClick={() => inputRef.current?.showPicker()}
      >
        <span aria-hidden="true" />
      </button>
    </div>
  );
}

const emptyGuest = (): OccupantRow => ({
  rowKey: ++nextOccupantKey,
  name: "",
  gender: "",
  actualGender: "",
  relationship: "",
  mobile: "",
  address: "",
  relationshipProofType: "",
  relationshipProofNumber: "",
  aadhaar: "",
  age: "",
  email: "",
});

const operationLabels: Record<Operation, string> = {
  CURRENT: "Current Booking",
  ADVANCE: "Advance Booking",
  CHECK_IN: "Check-in",
  CHECK_OUT: "Check-out",
};

const categoryForRoom = (category: string) => {
  const normalized = category.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (["DM", "DORMITORY", "HALL"].includes(normalized)) return "DORMITORY";
  if (normalized === "VIP") return "VIP";
  if (normalized === "AC") return "AC";
  return "NON_AC";
};

const roomCategoryKey = (category: string, roomNumber = "") => {
  const normalized = category.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (normalized === "AC") return "AC";
  if (normalized === "VIP") return "VIP";
  if (["DM", "DORMITORY", "HALL"].includes(normalized)) return "DM_HALL";
  const normalizedRoomNumber = roomNumber.trim().toUpperCase();
  if (/^AC(?:\s|$)/.test(normalizedRoomNumber)) return "AC";
  if (/^(?:NAC|NON(?:[\s_-]?AC))(?:\s|$)/.test(normalizedRoomNumber)) {
    return "NON_AC";
  }
  return "NON_AC";
};

const roomGroupKey = (room: RoomOption) => {
  const categoryKey = roomCategoryKey(
    room.category_name,
    room.room_number
  );
  if (categoryKey !== "DM_HALL") return categoryKey;
  return roomGender(room) === "FEMALE"
    ? "FEMALE_DM"
    : "MALE_DM_HALL";
};

const roomGender = (room: RoomOption) =>
  room.category_name.trim().toUpperCase() === "HALL"
    ? "MALE"
    : [room.gender_restriction, room.allowed_gender]
        .map((value) => value?.trim().toUpperCase())
        .find((value) => value && value !== "ANY") ?? "ANY";

const matchesBedRoomGender = (room: RoomOption, gender: string) =>
  Boolean(gender) && (roomGender(room) === gender) &&
  (!room.allowed_gender || room.allowed_gender === "ANY" || room.allowed_gender === gender);

const roomStatusLabel = (status: string) => {
  status = status.toUpperCase();
  if (status === "BOOKED") return "Booked";
  if (status === "PENDING_APPROVAL") return "Pending Approval";
  if (status === "NEEDS_CLEANING") return "Needs cleaning";
  if (status === "CLEANING") return "Cleaning";
  if (status === "RESERVED") return "Reserved";
  if (status === "OCCUPIED") return "Occupied";
  if (status === "MAINTENANCE") return "Maintenance";
  if (status === "OUT_OF_SERVICE") return "Out of service";
  return "Available";
};

const hasReservationStatus = (status: string) =>
  ["BOOKED", "RESERVED", "OCCUPIED", "PENDING_APPROVAL"].includes(status);

const statusClass = (status: string) => {
  const value = status.toLowerCase().replaceAll("_", "-");
  return value === "pending-approval" ? "booked" : value === "cleaning" ? "needs-cleaning" : value;
};

const reservationAssignment = (item: Reservation): RoomAssignment => ({
  booking_reference: item.booking_reference,
  booking_person_name: item.booking_person_name ?? undefined,
  booking_person_mobile: item.booking_person_mobile ?? undefined,
  guest_name: item.guest_name,
  mobile_number: item.mobile_number ?? undefined,
  check_in_date: item.check_in_date,
  expected_check_out_date: item.expected_check_out_date,
  expected_check_out_time: item.expected_check_out_time ?? undefined,
  actual_check_in_at: item.actual_check_in_at,
});

const dmSortOrder = (room: RoomOption) => {
  const normalizedCategory = room.category_name
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (normalizedCategory === "HALL") return 3;
  const gender = roomGender(room);
  if (gender === "FEMALE") return 0;
  if (gender === "MALE") return 1;
  return 2;
};

function ReceptionistDashboard({
  user,
  onLogout,
  onHousekeeping,
  onLostAndFound,
  onDailyReport,
  onBookingCancellation,
  onRecentBookings,
  resumeBookingId,
  onLeaveResume,
  onDirectContinue,
}: ReceptionistDashboardProps) {
  const currentDate = today();
  const [operation, setOperation] = useState<Operation>("CURRENT");
  const [dateMode, setDateMode] = useState<"TODAY" | "SELECT">("TODAY");
  const [selectedDate, setSelectedDate] = useState(currentDate);
  const [checkOutDate, setCheckOutDate] = useState(addDays(currentDate, 1));
  const [rooms, setRooms] = useState<RoomOption[]>([]);
  const [inventoryRevision, setInventoryRevision] = useState(0);
  const [bedInventory, setBedInventory] = useState<{ dates: string; rooms: Record<string, BedOption[]> }>();
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState("");
  const [selectedReservationId, setSelectedReservationId] = useState("");
  const [selectedDetailsBedId, setSelectedDetailsBedId] = useState("");
  const [openRoomGroup, setOpenRoomGroup] = useState<string | null>(null);
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false);
  const [hoverDetails, setHoverDetails] = useState<{
    anchor: HTMLButtonElement;
    status: string;
    room: RoomOption | null;
    bed: BedOption | null;
  } | null>(null);
  const occupancyCardRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<ReactNode>("");
  const [verified, setVerified] = useState(false);

  const [applicantType, setApplicantType] = useState("EX_SERVICEMAN");
  const [serviceNumber, setServiceNumber] = useState("");
  const [rank, setRank] = useState("");
  const [applicantName, setApplicantName] = useState("");
  const [mobile, setMobile] = useState("");
  const [aadhaar, setAadhaar] = useState("");
  const [applicantPincode, setApplicantPincode] = useState("");
  const [applicantLocality, setApplicantLocality] = useState("");
  const [applicantTaluka, setApplicantTaluka] = useState("");
  const [applicantDistrict, setApplicantDistrict] = useState("");
  const [applicantState, setApplicantState] = useState("");
  const [postalRecordId, setPostalRecordId] = useState("");
  const [postalRecords, setPostalRecords] = useState<PostalRecord[]>([]);
  const [postalStatus, setPostalStatus] = useState("");
  const postalRequest = useRef(0);
  const [email, setEmail] = useState("");
  const [applicantDocument, setApplicantDocument] = useState<File | null>(null);
  const [serviceNumberSuggestions, setServiceNumberSuggestions] = useState<string[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [savedGuestProfiles, setSavedGuestProfiles] = useState<SavedGuestProfile[]>([]);
  const [loadedProfileNumber, setLoadedProfileNumber] = useState("");
  const [guestType, setGuestType] = useState<OccupancyCategory>("ESM");
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "UPI" | "CHEQUE">("CASH");
  const [transactionNumber, setTransactionNumber] = useState("");
  const [refundChoice, setRefundChoice] = useState<"" | "YES" | "NO">("");
  const [processingRefund, setProcessingRefund] = useState(false);
  const [checkoutFeedbackContext, setCheckoutFeedbackContext] =
    useState<CheckoutFeedbackContext | null>(null);
  const [checkoutFeedbackOpen, setCheckoutFeedbackOpen] = useState(false);
  const [checkoutFeedbackDraft, setCheckoutFeedbackDraft] =
    useState<CheckoutFeedbackValues | null>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [childrenBelowTwelve, setChildrenBelowTwelve] = useState("0");
  const [occupants, setOccupants] = useState<OccupantRow[]>(() => [emptyGuest()]);

  const openMoreOption = (
    event: React.MouseEvent<HTMLButtonElement>,
    action: () => void
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setMoreOptionsOpen(false);
    action();
  };

  const applicantAddress = [
    applicantLocality.trim(),
    applicantTaluka.trim(),
    applicantDistrict.trim(),
    applicantState.trim(),
    applicantPincode.trim(),
  ]
    .filter(Boolean)
    .join(", ");
  const selectedReservation =
    reservations.find((item) => item.allotment_id === selectedReservationId) ?? null;
  const blockingBooking = selectedReservation?.blocking_booking_reference;
  const isCheckIn = operation === "CHECK_IN";
  const isCheckOut = operation === "CHECK_OUT";
  const showStayDetails = isCheckIn || isCheckOut;
  const stayReservations = isCheckIn
    ? reservations.filter((item) => {
        const arrival = item.check_in_date.slice(0, 10);
        return dateMode === "TODAY" ? arrival <= selectedDate : arrival === selectedDate;
      })
    : isCheckOut ? reservations : [];
  const stayRooms = new Map<string, RoomOption>();
  for (const reservation of stayReservations) {
    const existing = stayRooms.get(reservation.room_id);
    const status = isCheckOut || reservation.blocking_booking_reference || existing?.room_status === "OCCUPIED"
      ? "OCCUPIED" : reservation.housekeeping_incomplete || existing?.room_status === "NEEDS_CLEANING"
      ? "NEEDS_CLEANING" : "RESERVED";
    const assignment = reservation.blocking_reservation ?? reservationAssignment(reservation);
    const assignments = existing?.assignments ?? [];
    if (reservation.blocking_reservation) assignments.unshift(assignment);
    else assignments.push(assignment);
    stayRooms.set(reservation.room_id, {
      id: reservation.room_id, room_number: reservation.room_number,
      category_name: reservation.category_name || (reservation.bed_id ? "DORMITORY" : "ROOM"),
      gender_restriction: reservation.gender_restriction, allowed_gender: reservation.allowed_gender,
      room_status: status, total_beds: 1, available_beds: 0, assignments,
    });
  }
  const selectableRooms = showStayDetails ? [...stayRooms.values()] : rooms;
  const selectedRoom = selectableRooms.find((room) => room.id === selectedRoomId) ?? null;
  const isHallSelected = selectedRoom?.category_name.trim().toUpperCase() === "HALL";
  const roomReservations = stayReservations.filter((item) => item.room_id === selectedRoomId);
  const stayReservationsByBooking = new Map<string, Reservation>();
  for (const item of roomReservations) {
    if ((item.bed_id ?? "") === selectedDetailsBedId && !stayReservationsByBooking.has(item.booking_id)) {
      stayReservationsByBooking.set(item.booking_id, item);
    }
  }
  const stayChoices = [...stayReservationsByBooking.values()];
  const stayOccupants = selectedReservation
    ? roomReservations.filter((item) =>
        item.booking_id === selectedReservation.booking_id &&
        (item.bed_id ?? null) === (selectedReservation.bed_id ?? null)
      )
    : [];
  const stayBeds = [...new Map<string, BedOption>(
    roomReservations.flatMap((item) => item.bed_id && item.bed_number != null
      ? [[item.bed_id, { ...(item.blocking_reservation ?? reservationAssignment(item)), id: item.bed_id, bed_number: item.bed_number,
          bed_status: isCheckOut || item.blocking_booking_reference ? "OCCUPIED" : item.housekeeping_incomplete ? "NEEDS_CLEANING" : "RESERVED" }]]
      : [])
  ).values()].sort((first, second) => first.bed_number - second.bed_number);
  const roomUsesBedSelection = showStayDetails ? stayBeds.length > 0 : isBedRoom(selectedRoom);
  const isBookingOperation = operation === "CURRENT" || operation === "ADVANCE";
  const isBedBooking = isBookingOperation && isBedRoom(selectedRoom);
  const requiresAuthorityApproval = isBookingOperation && Boolean(selectedRoom?.is_other_authority_room);
  const bedDates = `${selectedDate}:${checkOutDate}`;
  const bedsByRoom = bedInventory?.dates === bedDates ? bedInventory.rooms : undefined;
  const displayedBeds = showStayDetails ? stayBeds : bedsByRoom?.[selectedRoomId] ?? [];
  const hallBedMenuRef = useRef<HTMLDivElement>(null);
  const bedColumns = isHallSelected
    ? [displayedBeds.filter((bed) => bed.bed_number <= 15), displayedBeds.filter((bed) => bed.bed_number > 15)]
    : [displayedBeds];
  const selectableBedRooms = isBedBooking ? rooms.filter((room) =>
    isBedRoom(room) && room.can_book !== false && !room.is_other_authority_room &&
    ["AVAILABLE", "RESERVED", "OCCUPIED"].includes(room.room_status.toUpperCase())
  ) : [];
  const occupantRooms = occupants.map((guest) =>
    selectableBedRooms.find((room) =>
      room.id === (guest.roomId ?? selectedRoomId) && matchesBedRoomGender(room, guest.gender)
    )
  );
  const requestedBedRooms = isBedBooking
    ? [...new Set([selectedRoomId, ...occupantRooms.flatMap((room) => room ? [room.id] : [])])].sort().join(",")
    : "";
  const isRoomLocked =
    !selectedRoomId ||
    (showStayDetails && !selectedReservationId) ||
    (isBookingOperation && !isBedBooking &&
      selectedRoom?.room_status.toUpperCase() !== "AVAILABLE");
  useEffect(() => {
    if (isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)) return;
    const controller = new AbortController();
    const request = ++postalRequest.current;
    let current = true;
    const lookup = async () => {
      setPostalStatus("Searching…");
      try {
        const response = await apiFetch(
          "http://localhost:5000/api/address/pincode/" + applicantPincode,
          { signal: controller.signal }
        );
        if (!response.ok) throw new Error("Lookup unavailable");
        const data = await response.json();
        if (!current || request !== postalRequest.current) return;
        const records = Array.isArray(data.records) ? data.records as PostalRecord[] : [];
        setPostalRecords(records);
        setPostalStatus(records.length ? records.length + " post office(s)" : "No records; enter manually");
      } catch {
        if (current && request === postalRequest.current) {
          setPostalRecords([]);
          setPostalStatus("Lookup unavailable; enter manually");
        }
      }
    };
    void lookup();
    return () => { current = false; controller.abort(); };
  }, [applicantPincode, isRoomLocked, isBookingOperation]);

  const needsRefundChoice = isCheckOut && Boolean(selectedReservation &&
    needsCheckoutRefundDecision(selectedReservation) && !selectedReservation.has_approved_refund_memo);
  const feedbackRequired =
    isCheckOut &&
    Boolean(selectedReservation?.is_final_checkout_group) &&
    !selectedReservation?.feedback_recorded &&
    !(checkoutFeedbackContext?.booking_reference === selectedReservation?.booking_reference &&
      checkoutFeedbackContext?.feedback);
  const checkoutType = selectedReservation ? checkoutTypeFor(selectedReservation) : "SCHEDULED";
  const checkoutEstimate = selectedReservation?.delayed_checkout_estimate;
  const checkoutBookingTotal = selectedReservation?.booking_total;
  const checkoutAmountPaid = selectedReservation?.amount_paid;
  const missingLateRate = isCheckOut && Boolean(selectedReservation?.is_late_checkout) && !checkoutEstimate;
  const estimatedCheckoutDue =
    checkoutBookingTotal != null && checkoutAmountPaid != null && !missingLateRate
      ? Math.max(0, Number(checkoutBookingTotal) + (checkoutEstimate?.amount ?? 0) - Number(checkoutAmountPaid))
      : null;
  const selectedDetailsBed =
    displayedBeds.find((bed) => bed.id === selectedDetailsBedId) ?? null;
  const hoverAssignments = hoverDetails?.bed
    ? [hoverDetails.bed]
    : hoverDetails?.status === "AVAILABLE"
    ? hoverDetails.room?.departing_assignments ?? []
    : hoverDetails?.room?.assignments ?? [];
  const hoverAssignment = hoverAssignments[0];
  const showingDepartingGuest = hoverDetails?.status === "AVAILABLE" && Boolean(hoverAssignment);
  const hoverOccupants = [...new Set(hoverAssignments.flatMap((assignment) =>
    assignment.booking_reference === hoverAssignment?.booking_reference && assignment.guest_name
      ? [assignment.guest_name]
      : []
  ))];

  useLayoutEffect(() => {
    const menu = hallBedMenuRef.current;
    if (!isHallSelected || openRoomGroup !== "BEDS" || !menu) return;

    const fitMenu = () => {
      const availableHeight = document.documentElement.clientHeight - menu.getBoundingClientRect().top - 8;
      menu.style.maxHeight = `${Math.max(0, availableHeight)}px`;
    };
    fitMenu();
    window.addEventListener("resize", fitMenu);
    return () => window.removeEventListener("resize", fitMenu);
  }, [isHallSelected, openRoomGroup]);

  useLayoutEffect(() => {
    const card = occupancyCardRef.current;
    const anchor = hoverDetails?.anchor;
    const dropdown = anchor?.closest(".receptionist-room-options");
    if (!card || !anchor || !dropdown) return;

    const placeCard = () => {
      const margin = 8;
      const gap = 10;
      const preferredWidth = 440;
      const minimumSideWidth = 240;
      const { clientWidth, clientHeight } = document.documentElement;
      const menu = dropdown.getBoundingClientRect();
      const row = anchor.getBoundingClientRect();
      const leftSpace = menu.left - gap - margin;
      const rightSpace = clientWidth - menu.right - gap - margin;
      const useRight = rightSpace >= preferredWidth || (leftSpace < preferredWidth && rightSpace >= leftSpace);
      const sideWidth = useRight ? rightSpace : leftSpace;
      const fitsBeside = sideWidth >= minimumSideWidth;
      const width = Math.min(preferredWidth, fitsBeside ? sideWidth : clientWidth - 2 * margin);
      card.style.width = `${width}px`;

      const height = card.getBoundingClientRect().height;
      const left = fitsBeside
        ? useRight ? menu.right + gap : menu.left - gap - width
        : Math.min(row.left, clientWidth - width - margin);
      let top = row.top;
      if (!fitsBeside) {
        const below = menu.bottom + gap;
        const above = menu.top - gap - height;
        top = below + height <= clientHeight - margin ? below : above >= margin ? above : row.top;
      }
      card.style.left = `${Math.max(margin, left)}px`;
      card.style.top = `${Math.max(margin, Math.min(top, clientHeight - height - margin))}px`;
    };

    placeCard();
    const observer = new ResizeObserver(placeCard);
    observer.observe(card);
    window.addEventListener("resize", placeCard);
    window.addEventListener("scroll", placeCard, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", placeCard);
      window.removeEventListener("scroll", placeCard, true);
    };
  }, [hoverDetails]);

  const showHoverDetails = (
    event: React.MouseEvent<HTMLButtonElement> | React.FocusEvent<HTMLButtonElement>,
    status: string,
    room: RoomOption | null,
    bed: BedOption | null
  ) => {
    const relatedRoom = room && showStayDetails
      ? {
          ...room,
          assignments: stayReservations
            .filter((item) => item.room_id === room.id && !item.bed_id)
            .map(reservationAssignment),
        }
      : room;
    setHoverDetails({
      anchor: event.currentTarget,
      status,
      room: relatedRoom,
      bed,
    });
  };
  const roomCapacity = roomGuestCapacity(selectedRoom, isBedRoom(selectedRoom));
  const guestEditingDisabled = isRoomLocked || !isBookingOperation || busy;
  const stayDays = Math.max(1, Math.ceil(
    (new Date(`${checkOutDate}T12:00:00`).getTime() -
      new Date(`${selectedDate}T12:00:00`).getTime()) /
      86_400_000
  ));
  const occupantCategories = occupants.map((guest) => guest.occupancyCategory ?? guestType);
  const rateFor = (room: RoomOption | null | undefined, category: OccupancyCategory) => Number(
    category === "ESM" ? room?.esm_room_rate
      : category === "SERVING" ? room?.serving_room_rate
      : room?.civilian_room_rate
  );
  const bedRates = isBedBooking ? occupantCategories.map((category, index) => rateFor(occupantRooms[index], category)) : [];
  const rate = isBedBooking ? bedRates.reduce((sum, amount) => sum + amount, 0) : rateFor(selectedRoom, guestType);
  const total = rate * stayDays;

  const fetchSavedProfileDocument = useCallback(
    async (profileId: string, isServiceMember = false): Promise<File> => {
      const endpoint = isServiceMember
        ? `http://localhost:5000/api/bookings/family-profiles/member/${profileId}/document`
        : `http://localhost:5000/api/bookings/family-profiles/${profileId}/document`;
      const response = await apiFetch(endpoint);
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.message || "Unable to retrieve the saved ID document.");
      }
      const blob = await response.blob();
      const extension =
        blob.type === "application/pdf"
          ? "pdf"
          : blob.type === "image/png"
          ? "png"
          : "jpg";
      return new File([blob], `saved-document-${profileId}.${extension}`, {
        type: blob.type,
      });
    },
    []
  );

  const loadSavedProfiles = useCallback(
    async (number: string) => {
      const normalized = number.trim().toUpperCase();
      if (!normalized || loadedProfileNumber === normalized) return;
      try {
        const response = await apiFetch(
          `http://localhost:5000/api/bookings/family-profiles?service_number=${encodeURIComponent(normalized)}`
        );
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.message || "Unable to load saved family profiles.");
        }
        const member = data.serviceMember as SavedServiceMemberProfile | null;
        const profiles = (data.guests ?? []) as SavedGuestProfile[];
        setSavedGuestProfiles(profiles);
        setLoadedProfileNumber(normalized);
        if (member) {
          setServiceNumber(member.service_number);
          setRank(member.rank);
          setApplicantName(member.full_name);
          setMobile(member.mobile_number ?? "");
          const savedAddress = member.structured_address;
          setApplicantPincode(savedAddress?.pincode ?? "");
          setApplicantLocality(savedAddress?.locality ?? member.address ?? "");
          setApplicantTaluka(savedAddress?.taluka ?? "");
          setApplicantDistrict(savedAddress?.district ?? "");
          setApplicantState(savedAddress?.state ?? "");
          setPostalRecordId(savedAddress?.postalRecordId ?? "");
          setPostalRecords([]);
          setPostalStatus("");
          setAadhaar(member.aadhaar_number ?? "");
          if (member.has_document) {
            try {
              setApplicantDocument(
                await fetchSavedProfileDocument(member.id, true)
              );
            } catch (error) {
              console.error("Saved applicant document retrieval failed:", error);
              setMessage(
                error instanceof Error
                  ? error.message
                  : "Unable to retrieve the saved applicant document."
              );
            }
          }
        } else {
          setSavedGuestProfiles([]);
        }
      } catch (error) {
        setLoadedProfileNumber("");
        setSavedGuestProfiles([]);
        setMessage(
          error instanceof Error
            ? error.message
            : "Unable to load saved family profiles."
        );
      }
    },
    [fetchSavedProfileDocument, loadedProfileNumber]
  );

  const resetDependentState = () => {
    setSelectedRoomId("");
    setSelectedReservationId("");
    setOccupants((current) => current.map((guest) => ({ ...guest, roomId: undefined, bedId: undefined })));
    setSelectedDetailsBedId("");
    setOpenRoomGroup(null);
    setHoverDetails(null);
    setCheckoutFeedbackContext(null);
    setCheckoutFeedbackDraft(null);
    setCheckoutFeedbackOpen(false);
    setVerified(false);
    setMessage("");
  };

  const resetBookingFields = () => {
    postalRequest.current += 1;
    setApplicantType("EX_SERVICEMAN");
    setServiceNumber("");
    setRank("");
    setApplicantName("");
    setMobile("");
    setAadhaar("");
    setApplicantPincode("");
    setApplicantLocality("");
    setApplicantTaluka("");
    setApplicantDistrict("");
    setApplicantState("");
    setPostalRecordId("");
    setPostalRecords([]);
    setPostalStatus("");
    setEmail("");
    setApplicantDocument(null);
    setSavedGuestProfiles([]);
    setLoadedProfileNumber("");
    setServiceNumberSuggestions([]);
    setSuggestionsOpen(false);
    setGuestType("ESM");
    setPaymentMethod("CASH");
    setTransactionNumber("");
    setRefundChoice("");
    setChildrenBelowTwelve("0");
    setOccupants([emptyGuest()]);
  };

  useEffect(() => {
    if (resumeBookingId) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        if (operation === "CHECK_IN" || operation === "CHECK_OUT") {
          const endpoint =
            operation === "CHECK_IN"
              ? "http://localhost:5000/api/check-ins/eligible"
              : "http://localhost:5000/api/check-outs/eligible";
          const response = await apiFetch(endpoint, { cache: "no-store" });
          const data = await response.json();
          if (!response.ok) throw new Error(data.message || "Unable to load reservations.");
          const list = Array.isArray(data)
            ? data
            : Array.isArray(data.guests)
            ? data.guests
            : Array.isArray(data.value)
            ? data.value
            : [];
          if (!cancelled) {
            setReservations(list);
          }
        } else {
          const endDate = operation === "CURRENT" ? addDays(selectedDate, 1) : checkOutDate;
          const query = `check_in_date=${encodeURIComponent(selectedDate)}&expected_check_out_date=${encodeURIComponent(endDate)}`;
          const [roomResponse, capacityResponse] = await Promise.all([
            apiFetch(`http://localhost:5000/api/rooms?${query}`, { cache: "no-store" }),
            apiFetch("http://localhost:5000/api/rooms/capacities", { cache: "no-store" }),
          ]);
          const [roomData, capacityData] = await Promise.all([
            roomResponse.json(),
            capacityResponse.json(),
          ]);
          if (!roomResponse.ok || !capacityResponse.ok) {
            throw new Error(roomData.message || capacityData.message || "Unable to load rooms.");
          }
          const capacities = new Map<string, Record<string, number | null>>(
            (capacityData.capacities ?? []).map((item: Record<string, unknown>) => [
              String(item.room_id),
              {
                room_capacity: item.room_capacity == null ? null : Number(item.room_capacity),
                bed_capacity: item.bed_capacity == null ? null : Number(item.bed_capacity),
                esm_room_rate: item.esm_room_rate == null ? null : Number(item.esm_room_rate),
                serving_room_rate: item.serving_room_rate == null ? null : Number(item.serving_room_rate),
                civilian_room_rate: item.civilian_room_rate == null ? null : Number(item.civilian_room_rate),
              },
            ])
          );
          const nextRooms = Array.from(
            new Map<string, RoomOption>(
              (roomData.rooms ?? [])
                .filter((room: RoomOption) => room.room_status !== "STORE")
                .map((room: RoomOption) => [
                  room.id,
                  { ...room, ...capacities.get(room.id) },
                ])
            ).values()
          );
          if (!cancelled) setRooms(nextRooms);
        }
      } catch (error) {
        if (!cancelled) {
          setRooms([]);
          setReservations([]);
          setMessage(error instanceof Error ? error.message : "Unable to load data.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [operation, selectedDate, checkOutDate, inventoryRevision, resumeBookingId]);

  useEffect(() => {
    const normalized = serviceNumber.trim();
    if (isRoomLocked || normalized.length < 2) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const response = await apiFetch(
          `http://localhost:5000/api/bookings/family-profiles/suggestions?service_number=${encodeURIComponent(normalized)}`
        );
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.message || "Unable to load Service Number suggestions.");
        }
        const suggestions = (data.serviceNumbers ?? []) as string[];
        if (!cancelled) {
          setServiceNumberSuggestions(suggestions);
          setSuggestionsOpen(true);
          if (suggestions.includes(normalized.toUpperCase())) {
            void loadSavedProfiles(normalized);
          }
        }
      } catch (error) {
        if (!cancelled) {
          setServiceNumberSuggestions([]);
          setMessage(
            error instanceof Error
              ? error.message
              : "Unable to load Service Number suggestions."
          );
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isRoomLocked, loadSavedProfiles, serviceNumber]);

  useEffect(() => {
    if (!requestedBedRooms) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ check_in_date: selectedDate, expected_check_out_date: checkOutDate });
    for (const roomId of requestedBedRooms.split(",")) {
      void apiFetch(`http://localhost:5000/api/rooms/${roomId}/beds?${query}`, { signal: controller.signal })
        .then(async (response) => {
          const data = await response.json();
          if (!response.ok) throw new Error(data.message || "Unable to load beds.");
          if (controller.signal.aborted) return;
          setBedInventory((current) => ({
            dates: bedDates,
            rooms: { ...(current?.dates === bedDates ? current.rooms : {}), [roomId]: data.beds ?? [] },
          }));
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Unable to load beds.");
        });
    }
    return () => controller.abort();
  }, [requestedBedRooms, bedDates, selectedDate, checkOutDate]);

  const selectOperation = (next: Operation) => {
    if (next === operation && !resumeBookingId) {
      if (next === "CHECK_IN") setInventoryRevision((revision) => revision + 1);
      return;
    }
    setOperation(next);
    setReservations([]);
    setRooms([]);
    if (next === "ADVANCE") {
      const tomorrow = addDays(currentDate, 1);
      setDateMode("SELECT");
      setSelectedDate(tomorrow);
      setCheckOutDate(addDays(tomorrow, 1));
    } else {
      setDateMode("TODAY");
      setSelectedDate(currentDate);
      setCheckOutDate(addDays(currentDate, 1));
    }
    resetBookingFields();
    resetDependentState();
  };

  const updateOccupant = (index: number, field: keyof Guest, value: string) => {
    setOccupants((current) =>
      current.map((guest, guestIndex) => {
        if (guestIndex !== index) return guest;
        if (field === "relationship" && value === "SELF") {
          return {
            ...guest,
            relationship: value,
            name: applicantName,
            mobile,
            aadhaar,
            address: applicantAddress,
            document: applicantDocument,
            hasSavedDocument: Boolean(applicantDocument),
          };
        }
        if (field === "gender" && guest.gender !== value) {
          const assigned = selectableBedRooms.find((room) => room.id === guest.roomId);
          if (assigned && !matchesBedRoomGender(assigned, value)) {
            return { ...guest, gender: value, roomId: undefined, bedId: undefined };
          }
        }
        return { ...guest, [field]: value };
      })
    );
    setVerified(false);
  };

  const addOccupant = () => {
    if (guestEditingDisabled) return;
    setOccupants((current) => [...current, emptyGuest()]);
    setVerified(false);
  };

  const removeOccupant = (index: number) => {
    if (guestEditingDisabled) return;
    if (occupants.length === 1) {
      setOccupants([emptyGuest()]);
    } else {
      setOccupants((current) => current.filter((_, guestIndex) => guestIndex !== index));
    }
    setVerified(false);
  };

  const toggleSavedGuest = async (
    profile: SavedGuestProfile,
    selected: boolean
  ) => {
    if (!selected) {
      const index = occupants.findIndex((guest) => guest.familyProfileId === profile.id);
      if (index >= 0) removeOccupant(index);
      return;
    }
    if (guestEditingDisabled) return;
    if (occupants.some((guest) => guest.familyProfileId === profile.id)) return;
    let document: File | null = null;
    if (profile.has_document) {
      try {
        document = await fetchSavedProfileDocument(profile.id);
      } catch (error) {
        setMessage(
          error instanceof Error
            ? error.message
            : "Unable to retrieve the saved guest document."
        );
      }
    }
    const savedGuest: OccupantRow = {
      rowKey: ++nextOccupantKey,
      familyProfileId: profile.id,
      hasSavedDocument: profile.has_document && Boolean(document),
      name: profile.guest_name,
      gender: profile.guest_category,
      actualGender: profile.gender,
      relationship: profile.relationship,
      mobile: profile.mobile_number ?? "",
      address: profile.address ?? "",
      relationshipProofType: "",
      relationshipProofNumber: "",
      aadhaar: profile.aadhaar_number ?? "",
      document,
    };
    setOccupants((current) => {
      const emptyIndex = current.findIndex(
        (guest) =>
          !guest.name &&
          !guest.aadhaar &&
          !guest.familyProfileId &&
          !guest.relationship && !guest.gender && !guest.mobile && !guest.age && !guest.document
      );
      if (emptyIndex >= 0) {
        return current.map((guest, index) =>
          index === emptyIndex ? { ...savedGuest, rowKey: guest.rowKey } : guest
        );
      }
      return [...current, savedGuest];
    });
    setVerified(false);
  };

  const viewDocument = (file: File | null) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const viewer = window.open(url, "_blank", "noopener,noreferrer");
    if (!viewer) {
      setMessage("Allow pop-ups to view the selected document.");
      URL.revokeObjectURL(url);
      return;
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const selectRoom = (roomId: string) => {
    setOpenRoomGroup(null);
    setSelectedRoomId(roomId);
    selectStayReservation();
    if (!isBedRoom(selectableRooms.find((room) => room.id === roomId) ?? null)) {
      setOccupants((current) => current.map((guest) => ({ ...guest, roomId: undefined, bedId: undefined })));
    }
    setSelectedDetailsBedId("");
    setHoverDetails(null);
    setVerified(false);
    if (!roomId) {
      resetBookingFields();
      setMessage("Please select a room to continue.");
    } else {
      setMessage("");
      if (showStayDetails) {
        const matches = stayReservations.filter((item) => item.room_id === roomId);
        const reservation = matches[0];
        if (reservation && matches.every((item) => !item.bed_id && item.booking_id === reservation.booking_id)) {
          selectStayReservation(reservation);
        }
      }
    }
  };

  const selectBed = (bedId: string) => {
    setOpenRoomGroup(null);
    setSelectedDetailsBedId(bedId);
    if (showStayDetails) {
      const matches = roomReservations.filter((item) => item.bed_id === bedId);
      selectStayReservation(matches.length === 1 ? matches[0] : undefined);
      setMessage("");
      return;
    }
    const bed = displayedBeds.find((item) => item.id === bedId);
    if (bed?.bed_status === "AVAILABLE" && !occupants.some((guest) => guest.bedId === bedId)) {
      const index = occupants.findIndex((guest, i) => occupantRooms[i]?.id === selectedRoomId && !guest.bedId);
      if (index >= 0) {
        setOccupants((current) => current.map((guest, i) =>
          i === index ? { ...guest, roomId: selectedRoomId, bedId } : guest
        ));
        setVerified(false);
      }
    }
  };

  const renderBedOption = (bed: BedOption) => {
    const status = bed.bed_status.toUpperCase();
    const showBedDetails = hasReservationStatus(status) || (status === "AVAILABLE" && Boolean(bed.departing_on_arrival));
    const unavailable = isBookingOperation && status !== "AVAILABLE";
    return (
      <button
        type="button"
        role="option"
        aria-selected={bed.id === selectedDetailsBedId}
        className={statusClass(status)}
        key={bed.id}
        aria-disabled={unavailable}
        onMouseEnter={(event) => {
          if (showBedDetails) {
            showHoverDetails(event, status, null, bed);
          }
        }}
        onMouseLeave={() => setHoverDetails(null)}
        onFocus={(event) => {
          if (showBedDetails) {
            showHoverDetails(event, status, null, bed);
          }
        }}
        onBlur={() => setHoverDetails(null)}
        onClick={() => {
          if (!unavailable) {
            setHoverDetails(null);
            selectBed(bed.id);
          }
        }}
      >
        <strong>Bed {bed.bed_number}</strong>
        <span>
          {roomStatusLabel(status)}
        </span>
      </button>
    );
  };

  const selectStayReservation = (reservation?: Reservation) => {
    setRefundChoice("");
    setSelectedReservationId(reservation?.allotment_id ?? "");
    setCheckoutFeedbackContext(null);
    setCheckoutFeedbackDraft(null);
    setCheckoutFeedbackOpen(false);
  };

  const loadCheckoutFeedback = async (bookingId: string) => {
    setFeedbackLoading(true);
    setCheckoutFeedbackContext(null);
    setCheckoutFeedbackDraft(null);
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/checkout-feedback/${bookingId}/context`,
        { cache: "no-store" }
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to load checkout feedback.");
      }
      setCheckoutFeedbackContext(data.context as CheckoutFeedbackContext);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Unable to load checkout feedback."
      );
    } finally {
      setFeedbackLoading(false);
    }
  };

  const saveCheckoutFeedback = async (
    values?: CheckoutFeedbackValues
  ) => {
    if (!selectedReservation) return;
    setFeedbackLoading(true);
    setMessage("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/checkout-feedback/${selectedReservation.booking_id}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(values ? values : { skip: true }),
        }
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to save checkout feedback.");
      }
      setCheckoutFeedbackContext((current) =>
        current ? { ...current, feedback: data.feedback } : current
      );
      setCheckoutFeedbackDraft(null);
      setCheckoutFeedbackOpen(false);
      setMessage(
        values
          ? "Feedback saved. Click Check-out to finish."
          : "Feedback skipped. Click Check-out to finish."
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Unable to save checkout feedback."
      );
    } finally {
      setFeedbackLoading(false);
    }
  };

  const formValid = () => {
    if (!selectedRoom) return false;
    if (isBookingOperation) {
      if (operation === "CURRENT" && selectedDate !== currentDate) return false;
      if (operation === "ADVANCE" && selectedDate <= currentDate) return false;
      if (checkOutDate <= selectedDate) return false;
      if (
        !applicantType ||
        !serviceNumber.trim() ||
        !rank.trim() ||
        !applicantName.trim() ||
        !/^\d{10}$/.test(mobile) ||
        !/^\d{12}$/.test(aadhaar) ||
        !/^[1-9][0-9]{5}$/.test(applicantPincode) ||
        !applicantLocality.trim() ||
        !applicantDistrict.trim() ||
        !applicantState.trim()
      ) return false;
      if (!applicantDocument) return false;
      if (occupants.length > MAX_BOOKING_GUESTS || (!isBedBooking && occupants.length > roomCapacity)) return false;
      if (
        occupants.some(
          (guest) =>
            !guest.name.trim() ||
            !guest.gender ||
            !guest.relationship ||
            !/^\d{10}$/.test(guest.mobile) ||
            !/^\d{12}$/.test(guest.aadhaar) ||
            !guest.document ||
            guest.age === "" ||
            !Number.isInteger(Number(guest.age)) ||
            Number(guest.age) < 0 ||
            Number(guest.age) > 130
        )
      ) return false;
      if (isBedBooking) {
        const assignedBeds = new Set<string>();
        const countsByRoom = new Map<string, number>();
        for (const [index, guest] of occupants.entries()) {
          const room = occupantRooms[index];
          if (!room || !guest.bedId || assignedBeds.has(guest.bedId) ||
            !bedsByRoom?.[room.id]?.some((bed) => bed.id === guest.bedId && bed.bed_status === "AVAILABLE") ||
            !Number.isFinite(bedRates[index]) || bedRates[index] <= 0) return false;
          assignedBeds.add(guest.bedId);
          const roomCount = (countsByRoom.get(room.id) ?? 0) + 1;
          if (roomCount > roomGuestCapacity(room, false)) return false;
          countsByRoom.set(room.id, roomCount);
        }
      }
      if (!requiresAuthorityApproval && paymentMethod !== "CASH" && !transactionNumber.trim()) return false;
      if (!Number.isFinite(total) || total <= 0) return false;
    }
    return true;
  };

  const verifyApplication = () => {
    if (!formValid()) {
      setVerified(false);
      setMessage("Complete and validate all mandatory fields.");
      return;
    }
    setVerified(true);
    setMessage("Application verified successfully.");
  };

  const book = async () => {
    if (!formValid()) {
      setMessage("Complete all mandatory fields before booking.");
      return;
    }
    const booking: BookingDraft = {
      category: categoryForRoom(selectedRoom!.category_name) as BookingDraft["category"],
      bookingType: operation === "CURRENT" ? "CURRENT" : "ADVANCE",
      serviceman: {
        number: serviceNumber,
        rank,
        name: applicantName,
        mobile,
        address: applicantAddress,
        structuredAddress: {
          pincode: applicantPincode,
          locality: applicantLocality.trim(),
          taluka: applicantTaluka.trim(),
          district: applicantDistrict.trim(),
          state: applicantState.trim(),
          postalRecordId,
        },
        aadhaar,
        applicantType,
        email,
        document: applicantDocument,
      },
      guests: occupants.map((guest) => guest.relationship !== "SELF" && !guest.relationshipProofType
        ? { ...guest, relationshipProofType: "AADHAAR CARD", relationshipProofNumber: guest.aadhaar }
        : guest),
      checkIn: `${selectedDate}T13:00`,
      checkOut: `${checkOutDate}T13:00`,
    };
    const details: DirectBookingDetails = {
      roomType: isBedRoom(selectedRoom!) ? "BED" : "ROOM",
      roomId: selectedRoom!.id,
      bedIds: isBedBooking ? Object.fromEntries(occupants.map((guest, index) => [index, guest.bedId!])) : {},
      guestType,
      ...(isBedBooking ? {
        guestTypesByIndex: occupantCategories,
        roomIdsByIndex: occupantRooms.map((room) => room!.id),
      } : {}),
      paymentMethod,
      paymentReceived: !requiresAuthorityApproval,
      requiresAuthorityApproval,
      transactionNumber,
      roomCategory: occupantRooms[0]?.category_name ?? selectedRoom!.category_name,
    };
    setBusy(true);
    try {
      const result = await onDirectContinue(booking, details);
      if (result === false) return;
      resetBookingFields();
      resetDependentState();
      setMessage(requiresAuthorityApproval ? "Booking sent for approval." : "Booking completed successfully.");
      setInventoryRevision((revision) => revision + 1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Booking failed.");
    } finally {
      setBusy(false);
    }
  };

  const performCheckIn = async (preCheckIn = false) => {
    if (!selectedReservation) return;
    setBusy(true);
    try {
      const isRoomGroup = !selectedReservation.bed_id;
      const response = await apiFetch(
        isRoomGroup ? "http://localhost:5000/api/check-ins/room" : "http://localhost:5000/api/check-ins",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isRoomGroup
              ? {
                  booking_id: selectedReservation.booking_id,
                  room_id: selectedReservation.room_id,
                  checked_in_by: user.id,
                  pre_check_in: preCheckIn,
                }
              : {
                  allotment_id: selectedReservation.allotment_id,
                  booking_id: selectedReservation.booking_id,
                  guest_id: selectedReservation.guest_id,
                  room_id: selectedReservation.room_id,
                  bed_id: selectedReservation.bed_id,
                  checked_in_by: user.id,
                  pre_check_in: preCheckIn,
                }
          ),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Check-in failed.");
      setReservations((current) =>
        current.filter((item) => isRoomGroup
          ? item.booking_id !== selectedReservation.booking_id ||
            item.room_id !== selectedReservation.room_id || Boolean(item.bed_id)
          : item.allotment_id !== selectedReservation.allotment_id
        )
      );
      resetDependentState();
      const actualCheckIn = (isRoomGroup ? data.checkIns?.[0] : data.checkIn)?.actual_check_in_at;
      setMessage(`${preCheckIn ? "Pre Check-in" : "Check-in"} completed successfully.${actualCheckIn ? ` Actual Check-in: ${formatActualCheckIn(actualCheckIn)} IST.` : ""}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check-in failed.");
    } finally {
      setBusy(false);
    }
  };

  const performCheckOut = async () => {
    if (!selectedReservation) return;
    if (needsRefundChoice && refundChoice !== "NO") {
      if (refundChoice === "YES") setProcessingRefund(true);
      else setMessage("Choose No refund or Process refund in the Check-out Estimate.");
      return;
    }
    if (feedbackRequired) {
      setCheckoutFeedbackOpen(true);
      await loadCheckoutFeedback(selectedReservation.booking_id);
      return;
    }
    setBusy(true);
    try {
      const isRoomGroup = !selectedReservation.bed_id;
      const skipRefund = needsRefundChoice && refundChoice === "NO";
      const response = await apiFetch(
        isRoomGroup
          ? "http://localhost:5000/api/check-outs/room"
          : "http://localhost:5000/api/check-outs",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isRoomGroup
              ? {
                  booking_id: selectedReservation.booking_id,
                  room_id: selectedReservation.room_id,
                  checked_out_by: user.id,
                  checkout_type: checkoutType,
                  skip_refund: skipRefund,
                  remarks: "Receptionist dashboard check-out.",
                }
              : {
                  booking_id: selectedReservation.booking_id,
                  guest_id: selectedReservation.guest_id,
                  allotment_id: selectedReservation.allotment_id,
                  checked_out_by: user.id,
                  checkout_type: checkoutType,
                  skip_refund: skipRefund,
                  remarks: "Receptionist dashboard check-out.",
                }
          ),
        }
      );
      const data = await response.json();
      if (!response.ok) {
        if (data.checkout_type) setInventoryRevision((revision) => revision + 1);
        throw new Error(data.message || "Check-out failed.");
      }
      setReservations((current) => {
        const remaining = current.filter((item) => isRoomGroup
          ? item.booking_id !== selectedReservation.booking_id ||
            item.room_id !== selectedReservation.room_id || Boolean(item.bed_id)
          : item.allotment_id !== selectedReservation.allotment_id
        );
        const remainingBookingGuests = remaining.filter((item) => item.booking_id === selectedReservation.booking_id);
        return remaining.map((item) => item.booking_id === selectedReservation.booking_id
          ? {
              ...item,
              is_final_checkout_group: remainingBookingGuests.every((guest) => item.bed_id
                ? item.allotment_id === guest.allotment_id
                : item.room_id === guest.room_id && !guest.bed_id),
              has_prior_early_checkout: item.has_prior_early_checkout || selectedReservation.is_early_checkout,
            }
          : item
        );
      });
      resetDependentState();
      setMessage(
        <>
          {isRoomGroup ? selectedReservation.room_number : `Bed ${selectedReservation.bed_number}`} checked out successfully.
          <CheckoutEmailStatus key={selectedReservation.booking_id} bookingId={selectedReservation.booking_id} initialStatus={data.email_status} />
        </>
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check-out failed.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    resetBookingFields();
    resetDependentState();
  };

  const roomGroups = [
    { key: "AC", label: "AC Rooms" },
    { key: "VIP", label: "VIP Rooms" },
    { key: "NON_AC", label: "Non-AC Rooms" },
    { key: "FEMALE_DM", label: "Female DM" },
    { key: "MALE_DM_HALL", label: "Male DM / Hall" },
  ].map((group) => ({
    ...group,
    rooms: selectableRooms
      .filter((room) => roomGroupKey(room) === group.key)
      .filter((room) => !showStayDetails || stayReservations.some((item) => item.room_id === room.id))
      .sort((first, second) => {
        if (
          group.key === "FEMALE_DM" ||
          group.key === "MALE_DM_HALL"
        ) {
          const genderDifference = dmSortOrder(first) - dmSortOrder(second);
          if (genderDifference !== 0) return genderDifference;
        }
        return first.room_number.localeCompare(second.room_number, undefined, {
          numeric: true,
          sensitivity: "base",
        });
      }),
  }));

  if (processingRefund && selectedReservation) {
    return (
      <Suspense fallback={<p role="status">Loading refund details…</p>}>
        <CheckOut
          userId={user.id}
          userName={user.name}
          userRole={user.role}
          onBack={() => setProcessingRefund(false)}
          refundFor={{
            allotmentId: selectedReservation.allotment_id,
            onApproved: () => {
              setReservations(current => current.map(item =>
                item.booking_id === selectedReservation.booking_id
                  ? { ...item, has_approved_refund_memo: true } : item
              ));
              setProcessingRefund(false);
              setRefundChoice("");
              setMessage("Refund memo approved. Click Check-out to continue.");
            },
          }}
        />
      </Suspense>
    );
  }

  return (
    <main className={`receptionist-static-dashboard${resumeBookingId ? " receptionist-dashboard-resuming" : ""}`}>
      <header className="receptionist-static-header">
        <div>
          <span className="receptionist-static-eyebrow">Sainik Rest House</span>
          <h1>Receptionist Dashboard</h1>
        </div>
        <div className="receptionist-static-user">
          <div className="receptionist-more-options">
            <button
              type="button"
              className="receptionist-more-options-button"
              aria-label="More options"
              aria-expanded={moreOptionsOpen}
              onClick={() => setMoreOptionsOpen((current) => !current)}
            >
              <span aria-hidden="true">•••</span>
            </button>
            {moreOptionsOpen && (
              <div className="receptionist-more-options-menu">
                <button type="button" onClick={(event) => openMoreOption(event, onHousekeeping)}>Housekeeping</button>
                <button type="button" onClick={(event) => openMoreOption(event, onLostAndFound)}>Lost &amp; Found</button>
                <button type="button" onClick={(event) => openMoreOption(event, onDailyReport)}>Reports</button>
                <button type="button" onClick={(event) => openMoreOption(event, onBookingCancellation)}>Booking Cancellation</button>
                <button type="button" onClick={(event) => openMoreOption(event, onRecentBookings)}>Recent Bookings</button>
              </div>
            )}
          </div>
          <span>{user.name}</span>
          <button type="button" className="secondary-action" onClick={onLogout}>
            Logout
          </button>
        </div>
      </header>

      <nav className="receptionist-static-tabs" aria-label="Receptionist operations">
        {(Object.keys(operationLabels) as Operation[]).map((item) => (
          <button
            type="button"
            key={item}
            className={operation === item ? "active" : ""}
            onClick={() => { onLeaveResume?.(); selectOperation(item); }}
          >
            {operationLabels[item]}
          </button>
        ))}
      </nav>

      {resumeBookingId ? <ReceptionistBookingResume key={resumeBookingId} bookingId={resumeBookingId}
        userId={user.id} userName={user.name} onBack={onRecentBookings} onLoaded={setOperation}
        onConfirmed={(reference, pdfError) => {
          selectOperation("CURRENT");
          onLeaveResume?.();
          setMessage(`Booking ${reference} confirmed.${pdfError ? ` Invoice PDF could not be saved. ${pdfError}` : ""}`);
        }} /> : <>
      <section className="receptionist-static-controls">
        {!isCheckOut && <div className="receptionist-date-mode">
          <button
            type="button"
            className={dateMode === "TODAY" ? "active" : ""}
            disabled={operation === "CURRENT" || operation === "ADVANCE"}
            title={
              operation === "CURRENT"
                ? "Current Booking is available only for today."
                : operation === "ADVANCE"
                ? "Advance Booking must start from tomorrow."
                : undefined
            }
            onClick={() => {
              setDateMode("TODAY");
              setSelectedDate(currentDate);
              resetDependentState();
            }}
          >
            TODAY
          </button>
          <button
            type="button"
            className={dateMode === "SELECT" ? "active" : ""}
            disabled={operation === "CURRENT"}
            title={
              operation === "CURRENT"
                ? "Current Booking is available only for today."
                : undefined
            }
            onClick={() => {
              setDateMode("SELECT");
              if (isCheckIn && dateMode !== "SELECT") resetDependentState();
            }}
          >
            SELECT DATE
          </button>
        </div>}
        {isCheckIn && dateMode === "SELECT" ? (
          <label>
            Scheduled Arrival Date
            <ReceptionistDateField
              value={selectedDate}
              onChange={(value) => {
                setSelectedDate(value);
                resetDependentState();
              }}
            />
          </label>
        ) : operation === "CHECK_IN" || operation === "CHECK_OUT" ? (
          <div className="receptionist-scheduled-range">
            <div>
                  <span>{isCheckOut ? "Actual Check-in" : "Expected Check-in"}</span>
              <strong>
                {isCheckOut
                  ? selectedReservation?.actual_check_in_at
                    ? formatActualCheckIn(selectedReservation.actual_check_in_at)
                    : "Not available"
                  : formatScheduledDateTime(selectedReservation?.check_in_date)}
              </strong>
            </div>
            <div>
              <span>Expected Check-out</span>
              <strong>
                {formatScheduledDateTime(
                  selectedReservation?.expected_check_out_date,
                  selectedReservation?.expected_check_out_time ?? undefined
                )}
              </strong>
            </div>
          </div>
        ) : (
          <label>
            Check-in Date
            <ReceptionistDateField
              value={selectedDate}
              disabled={operation === "CURRENT" || dateMode === "TODAY"}
              min={operation === "ADVANCE" ? addDays(currentDate, 1) : undefined}
              onChange={(value) => {
                setSelectedDate(value);
                resetDependentState();
              }}
            />
          </label>
        )}
        {(operation === "CURRENT" || operation === "ADVANCE") && (
          <label>
            Check-out Date
            <ReceptionistDateField
              value={checkOutDate}
              min={addDays(selectedDate, 1)}
              onChange={(value) => {
                setCheckOutDate(value);
                resetDependentState();
              }}
            />
          </label>
        )}
        <>
            <div className="receptionist-room-groups">
              {roomGroups.map((group) => {
                const selectedInGroup =
                  selectedRoom &&
                  roomGroupKey(selectedRoom) === group.key;
                return (
                  <div className="receptionist-room-picker" key={group.key}>
                    <span>{group.label}</span>
                    <button
                      type="button"
                      className={selectedInGroup ? "selected" : ""}
                      aria-expanded={openRoomGroup === group.key}
                      onClick={() => {
                        setHoverDetails(null);
                        if (isBookingOperation && openRoomGroup !== group.key) {
                          setInventoryRevision((revision) => revision + 1);
                        }
                        setOpenRoomGroup((current) =>
                          current === group.key ? null : group.key
                        );
                      }}
                    >
                      {selectedInGroup
                        ? selectedRoom?.room_number
                        : "Select room"}
                    </button>
                    {openRoomGroup === group.key && (
                      <div className="receptionist-room-options" role="listbox">
                        {group.rooms.map((room) => {
                          const status = room.room_status.toUpperCase();
                          const showRoomDetails = !isBedRoom(room) && (hasReservationStatus(status) ||
                            (status === "AVAILABLE" && Boolean(room.departing_assignments?.length)));
                          const booked = status === "BOOKED" || status === "PENDING_APPROVAL";
                          const roomDisabled = booked || (isBookingOperation && status !== "AVAILABLE" &&
                            (!isBedRoom(room) || Boolean(room.is_other_authority_room)));
                          return (
                            <button
                              type="button"
                              role="option"
                              aria-selected={room.id === selectedRoomId}
                              className={statusClass(status)}
                              key={room.id}
                              aria-disabled={roomDisabled}
                              onMouseEnter={(event) => {
                                if (showRoomDetails) {
                                  showHoverDetails(event, status, room, null);
                                }
                              }}
                              onFocus={(event) => {
                                if (showRoomDetails) {
                                  showHoverDetails(event, status, room, null);
                                }
                              }}
                              onMouseLeave={() => setHoverDetails(null)}
                              onBlur={() => setHoverDetails(null)}
                              onClick={() => {
                                if (!roomDisabled) selectRoom(room.id);
                              }}
                            >
                              <strong>{room.room_number}</strong>
                              <span>
                                {room.is_other_authority_room && status === "AVAILABLE"
                                  ? "Authority approval required"
                                  : roomStatusLabel(status)}
                                {!showStayDetails && ` · Capacity ${room.room_capacity ??
                                  room.bed_capacity ??
                                  room.total_beds}`}
                                {(group.key === "FEMALE_DM" ||
                                  group.key === "MALE_DM_HALL") &&
                                  ` · ${roomGender(room)}`}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {roomUsesBedSelection && (
              <div className="receptionist-bed-picker">
                <span>Bed / Seat</span>
                <button
                  type="button"
                  aria-expanded={openRoomGroup === "BEDS"}
                  onClick={() => {
                    setHoverDetails(null);
                    setOpenRoomGroup((current) =>
                      current === "BEDS" ? null : "BEDS"
                    );
                  }}
                >
                  {selectedDetailsBed
                    ? `Bed ${selectedDetailsBed.bed_number}`
                    : "Select bed"}
                </button>
                {openRoomGroup === "BEDS" && (
                  <div
                    ref={isHallSelected ? hallBedMenuRef : undefined}
                    className={`receptionist-room-options${isHallSelected ? " receptionist-hall-bed-options" : ""}`}
                    role="listbox"
                    aria-label={isHallSelected ? "Hall beds" : "Beds"}
                  >
                    {bedColumns.map((column, columnIndex) => (
                      <div className="receptionist-bed-option-column" key={columnIndex} role="presentation">
                        {column.map(renderBedOption)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
        </>
        {hoverDetails && hoverAssignment && createPortal(
          <div
            ref={occupancyCardRef}
            className="receptionist-occupancy-details"
            role="region"
            aria-label="Room or bed reservation details"
          >
            <div className="receptionist-occupancy-details-heading">
              <strong>
                {hoverDetails.bed
                  ? `Bed ${hoverDetails.bed.bed_number}`
                  : hoverDetails.room?.room_number}
              </strong>
              <span>{showingDepartingGuest ? "Current guest" : hoverDetails.status.replaceAll("_", " ")}</span>
            </div>
            <dl>
              {hoverAssignment.booking_reference && (
                <div>
                  <dt>Booking Reference</dt>
                  <dd>{hoverAssignment.booking_reference}</dd>
                </div>
              )}
              <div>
                <dt>Guest</dt>
                <dd>
                  {hoverAssignment.booking_person_name ||
                    hoverAssignment.guest_name ||
                    "Not available"}
                </dd>
              </div>
              <div>
                <dt>Mobile</dt>
                <dd>
                  {hoverAssignment.booking_person_mobile ||
                    hoverAssignment.mobile_number ||
                    "Not available"}
                </dd>
              </div>
              <div>
                <dt>Room / Bed</dt>
                <dd>
                  {hoverDetails.room?.room_number ||
                    selectedRoom?.room_number}
                  {hoverDetails.bed
                    ? ` · Bed ${hoverDetails.bed.bed_number}`
                    : ""}
                </dd>
              </div>
              <div>
                <dt>Occupants</dt>
                <dd>{hoverOccupants.join(", ") || "Not available"}</dd>
              </div>
              <div>
                <dt>{hoverAssignment.actual_check_in_at ? "Actual Check-in" : "Expected Check-in"}</dt>
                <dd>
                  {hoverAssignment.actual_check_in_at
                    ? formatActualCheckIn(hoverAssignment.actual_check_in_at)
                    : formatScheduledDateTime(hoverAssignment.check_in_date)}
                </dd>
              </div>
              <div className={showingDepartingGuest ? "receptionist-expected-checkout-highlight" : undefined}>
                <dt>Expected Check-out</dt>
                <dd>
                  {formatScheduledDateTime(
                    hoverAssignment.expected_check_out_date,
                    hoverAssignment.expected_check_out_time
                  )}
                </dd>
              </div>
            </dl>
          </div>,
          document.body
        )}
        <div className={`receptionist-room-state ${selectedRoom ? `active ${statusClass(selectedDetailsBed?.bed_status ?? selectedRoom.room_status)}` : ""}`}>
          <span>{selectedDetailsBed?.bed_status ?? selectedRoom?.room_status ?? "NO ROOM SELECTED"}</span>
          <strong>{selectedRoom ? `${selectedRoom.room_number} · ${selectedRoom.category_name}` : "Select a room to continue"}</strong>
          {selectedRoom && isBookingOperation && <small>Capacity {roomCapacity} · ₹{Number.isFinite(total) ? total : 0}</small>}
        </div>
      </section>

      <section className="receptionist-static-status" aria-live="polite">
        {loading ? "Loading current data…" : message || (showStayDetails
          ? selectedReservation
            ? `Reservation selected. Review details before ${isCheckOut ? "check-out" : "check-in"}.`
            : stayReservations.length === 0
            ? isCheckOut ? "No checked-in guests are awaiting check-out." : "No reservations awaiting check-in for this date."
            : !selectedRoom
            ? "Select a room to review its reservation."
            : roomUsesBedSelection && !selectedDetailsBed
            ? "Select a bed to review its reservation."
            : "Select the booking to continue."
          : isRoomLocked
          ? selectedRoom && isBookingOperation
            ? `${selectedRoom.room_number} is ${roomStatusLabel(selectedRoom.room_status).toLowerCase()} for the selected dates. Select an available room.`
            : "Please select a room to continue."
          : isBookingOperation
          ? "Room selected. Complete the booking details."
          : "Reservation selected. Review details and continue.")}
      </section>

      {showStayDetails ? (
        <section className="receptionist-static-workspace receptionist-check-in">
          <div className="receptionist-applicant-panel">
            <h2>Booking Details</h2>
            {selectedRoom && stayChoices.length > 0 &&
              (stayChoices.length > 1 || !selectedReservation) && (
                <label>
                  Booking
                  <select
                    value={selectedReservation?.allotment_id ?? ""}
                    onChange={(event) => selectStayReservation(stayChoices.find((item) => item.allotment_id === event.target.value))}
                  >
                    <option value="">Select booking</option>
                    {stayChoices.map((item) => (
                      <option key={item.allotment_id} value={item.allotment_id}>
                        {item.booking_reference} · {formatDateDisplay(item.check_in_date.slice(0, 10))}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            {selectedReservation && (
              <dl className="receptionist-check-in-details">
                <div><dt>Booking Reference</dt><dd>{selectedReservation.booking_reference}</dd></div>
                <div><dt>Room / Bed</dt><dd>{selectedReservation.room_number}{selectedReservation.bed_number != null ? ` · Bed ${selectedReservation.bed_number}` : ""}</dd></div>
                <div><dt>Booking Person</dt><dd>{selectedReservation.booking_person_name || "Not available"}</dd></div>
                <div><dt>Mobile</dt><dd>{selectedReservation.booking_person_mobile || "Not available"}</dd></div>
                {isCheckIn && <div><dt>Expected Check-in</dt><dd>{formatScheduledDateTime(selectedReservation.check_in_date)}</dd></div>}
                <div><dt>Expected Check-out</dt><dd>{formatScheduledDateTime(selectedReservation.expected_check_out_date, selectedReservation.expected_check_out_time ?? undefined)}</dd></div>
                {selectedReservation.booking_person_address && (
                  <div><dt>Address</dt><dd>{selectedReservation.booking_person_address}</dd></div>
                )}
              </dl>
            )}
          </div>
          <div className="receptionist-occupants-panel">
            <h2>Guest / Occupant Details</h2>
            {selectedReservation && (
              <table className="receptionist-check-in-guests">
                <thead><tr><th scope="col">Name</th><th scope="col">Relationship</th><th scope="col">Mobile</th><th scope="col">Room / Bed</th>{isCheckOut && <th scope="col">Actual Check-in</th>}</tr></thead>
                <tbody>
                  {stayOccupants.map((item) => (
                    <tr key={item.allotment_id}>
                      <td>{item.guest_name}</td>
                      <td>{item.relationship || "—"}</td>
                      <td>{item.mobile_number || "—"}</td>
                      <td>{item.room_number}{item.bed_number != null ? ` · Bed ${item.bed_number}` : ""}</td>
                      {isCheckOut && <td>{item.actual_check_in_at ? formatActualCheckIn(item.actual_check_in_at) : "Not available"}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {isCheckOut && selectedReservation && (
            <aside className="receptionist-payment-panel">
              <h2>Check-out Estimate</h2>
              <div className="receptionist-payment-summary receptionist-checkout-summary">
                <div><span>Booked Amount</span><strong>{formatCheckoutMoney(checkoutBookingTotal)}</strong></div>
                <div><span>Amount Paid</span><strong>{formatCheckoutMoney(checkoutAmountPaid)}</strong></div>
                <div>
                  <span>Late Charge ({selectedReservation.bed_id ? "Bed" : "Room"})</span>
                  <strong>{missingLateRate ? "Rate required" : formatCheckoutMoney(checkoutEstimate?.amount ?? 0)}</strong>
                  {checkoutEstimate && <small>{checkoutEstimate.billableHours} billable hour(s)</small>}
                </div>
                <div><span>Estimated Amount Due</span><strong>{formatCheckoutMoney(estimatedCheckoutDue)}</strong></div>
              </div>
              <div>Check-out Type <strong>
                {selectedReservation.is_checkout_grace_period ? "Grace Period" : checkoutTypeLabels[checkoutType]}
              </strong></div>
              {needsRefundChoice && (
                <label>
                  Refund
                  <select value={refundChoice} disabled={busy} onChange={event => {
                    setRefundChoice(event.target.value as typeof refundChoice);
                    setMessage("");
                  }}>
                    <option value="">Select refund option</option>
                    <option value="NO">No refund</option>
                    <option value="YES">Process refund</option>
                  </select>
                </label>
              )}
              <small className="receptionist-checkout-estimate-note">
                {missingLateRate
                  ? "Set the hourly rate for this category in Customize Room and Rates."
                  : "Scheduled hours are 12:00 AM to 1:00 PM IST on the check-out date, with a 20-minute grace period."}
              </small>
            </aside>
          )}
        </section>
      ) : (
      <section className="receptionist-static-workspace">
        <div className="receptionist-applicant-panel">
          <h2>{isBookingOperation ? "Applicant Details" : "Booking Details"}</h2>
          <div className="receptionist-field-grid applicant-grid">
            <label>
              Applicant Type
              <select
                value={applicantType}
                disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => setApplicantType(event.target.value)}
              >
                <option value="EX_SERVICEMAN">Ex-Serviceman</option>
                <option value="SERVING">Serving</option>
                <option value="CIVILIAN">Civilian</option>
              </select>
            </label>
            <label>
              Service / Registration No.
              <div className="receptionist-service-number">
                <input
                  value={serviceNumber}
                  disabled={isRoomLocked || !isBookingOperation}
                  onFocus={() => setSuggestionsOpen(true)}
                  onBlur={() =>
                    window.setTimeout(() => setSuggestionsOpen(false), 150)
                  }
                  onChange={(event) => {
                    setServiceNumber(event.target.value);
                    setLoadedProfileNumber("");
                    setSavedGuestProfiles([]);
                    setSuggestionsOpen(true);
                  }}
                />
                {suggestionsOpen && serviceNumberSuggestions.length > 0 && (
                  <div className="receptionist-service-suggestions" role="listbox">
                    {serviceNumberSuggestions.map((suggestion) => (
                      <button
                        type="button"
                        role="option"
                        key={suggestion}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setServiceNumber(suggestion);
                          setSuggestionsOpen(false);
                          void loadSavedProfiles(suggestion);
                        }}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </label>
            <label>
              Rank
              <input value={rank} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setRank(event.target.value)} />
            </label>
            <label>
              Full Name
              <input value={applicantName} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setApplicantName(event.target.value)} />
            </label>
            <label>
              Mobile
              <input inputMode="numeric" maxLength={10} value={mobile} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setMobile(event.target.value.replace(/\D/g, ""))} />
            </label>
            <label>
              Aadhaar
              <input inputMode="numeric" maxLength={12} value={aadhaar} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setAadhaar(event.target.value.replace(/\D/g, ""))} />
            </label>
            <div className="receptionist-applicant-address">
              <div className="wide receptionist-address-heading">
                <span>Address</span>
                <small role="status" aria-live="polite">{postalStatus}</small>
              </div>
              <div className="receptionist-applicant-address-fields">
                <label>
                  PIN Code
                  <input
                    aria-label="Applicant PIN Code"
                    inputMode="numeric"
                    maxLength={6}
                    value={applicantPincode}
                    disabled={isRoomLocked || !isBookingOperation}
                    onChange={(event) => {
                      const pin = event.target.value.replace(/\D/g, "").slice(0, 6);
                      postalRequest.current += 1;
                      setApplicantPincode(pin);
                      setApplicantLocality("");
                      setApplicantTaluka("");
                      setApplicantDistrict("");
                      setApplicantState("");
                      setPostalRecordId("");
                      setPostalRecords([]);
                      setPostalStatus(pin && !/^[1-9][0-9]{5}$/.test(pin) ? "Enter a valid 6-digit PIN" : "");
                      setVerified(false);
                    }}
                  />
                </label>
                <label>
                  Village / City / Locality / Post Office
                  <input
                    aria-label="Applicant locality or post office"
                    list="applicant-post-offices"
                    value={applicantLocality}
                    disabled={isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    placeholder="Search or enter manually"
                    onChange={(event) => {
                      const value = event.target.value;
                      const record = postalRecords.find((item) => uniquePostalLabel(item, postalRecords) === value);
                      if (value === "Other / Enter Manually") {
                        setPostalRecordId("");
                        setApplicantLocality("");
                        setApplicantTaluka("");
                        setApplicantDistrict("");
                        setApplicantState("");
                      } else if (record) {
                        setPostalRecordId(String(record.id));
                        setApplicantLocality(postalLocality(record));
                        setApplicantTaluka(record.taluka || "");
                        setApplicantDistrict(record.district || "");
                        setApplicantState(record.state || "");
                      } else {
                        setPostalRecordId("");
                        setApplicantLocality(value);
                      }
                      setVerified(false);
                    }}
                  />
                  <datalist id="applicant-post-offices">
                    {postalRecords.map((record) => <option key={record.id} value={uniquePostalLabel(record, postalRecords)} />)}
                    <option value="Other / Enter Manually" />
                  </datalist>
                </label>
                <label>
                  Taluka / Sub-District
                  <input aria-label="Applicant taluka or sub-district" value={applicantTaluka}
                    disabled={isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => { setApplicantTaluka(event.target.value); setVerified(false); }} />
                </label>
                <label>
                  District
                  <input aria-label="Applicant district" value={applicantDistrict}
                    disabled={isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => { setApplicantDistrict(event.target.value); setVerified(false); }} />
                </label>
                <label>
                  State / Union Territory
                  <input aria-label="Applicant state or union territory" value={applicantState}
                    disabled={isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => { setApplicantState(event.target.value); setVerified(false); }} />
                </label>
              </div>
            </div>
            <label>
              Email
              <input type="email" value={email} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setEmail(event.target.value)} />
            </label>
            <label>
              Occupancy Category
              <select
                value={guestType}
                disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => setGuestType(event.target.value as typeof guestType)}
              >
                <option value="ESM">Ex-Serviceman</option>
                <option value="SERVING">Serving</option>
                <option value="CIVILIAN">Civilian</option>
              </select>
            </label>
            <label>
              Children Below 12
              <input
                type="number"
                min="0"
                max="10"
                value={childrenBelowTwelve}
                disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => setChildrenBelowTwelve(event.target.value)}
              />
            </label>
            <label className="wide receptionist-document-field">
              Applicant ID Document *
              <div className="receptionist-occupant-document">
                <input
                  id="receptionist-applicant-document"
                  type="file"
                  accept="application/pdf,image/jpeg,image/png"
                  disabled={isRoomLocked || !isBookingOperation}
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    if (file && file.size > 5 * 1024 * 1024) {
                      setMessage("Each document must be 5 MB or smaller.");
                      event.target.value = "";
                      setApplicantDocument(null);
                      return;
                    }
                    setApplicantDocument(file);
                    setVerified(false);
                  }}
                />
                <BookingDocumentScan target="applicant ID" inputId="receptionist-applicant-document" disabled={isRoomLocked || !isBookingOperation} onConfirm={(file) => {
                  setApplicantDocument(file);
                  setVerified(false);
                }} />
              </div>
              <small>{applicantDocument?.name ?? "PDF, JPG or PNG"}</small>
              {applicantDocument && (
                <button
                  type="button"
                  className="receptionist-document-view"
                  onClick={() => viewDocument(applicantDocument)}
                >
                  View Document
                </button>
              )}
            </label>
          </div>
        </div>

        <div className="receptionist-occupants-panel">
          <div className="receptionist-panel-heading">
            <h2>Guest / Occupant Details</h2>
            <div className="receptionist-guest-actions">
              <span className="receptionist-guest-limit" role="status" aria-live="polite">
                {!guestEditingDisabled && occupants.some((guest) => guest.relationship && guest.relationship !== "SELF" && !guest.relationshipProofType) ? "Use Aadhaar as proof for other guests." : ""}
              </span>
              <button type="button" className="receptionist-add-guest" disabled={guestEditingDisabled} onClick={addOccupant}>+ Add Guest</button>
            </div>
          </div>
          {savedGuestProfiles.length > 0 && (
            <div className="receptionist-saved-guests">
              <span>Saved occupants</span>
              {savedGuestProfiles.map((profile) => {
                const selected = occupants.some(
                  (guest) => guest.familyProfileId === profile.id
                );
                return (
                  <label key={profile.id}>
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={guestEditingDisabled}
                      onChange={(event) =>
                        void toggleSavedGuest(profile, event.target.checked)
                      }
                    />
                    {profile.guest_name} · {profile.relationship}
                  </label>
                );
              })}
            </div>
          )}
          <div className={`receptionist-occupant-table${savedGuestProfiles.length > 0 ? " has-saved-guests" : ""}`}>
            <div className={`receptionist-occupant-row header${isBedBooking ? " has-bed" : ""}`}>
              <span>Relationship</span><span>Name</span><span>Age</span><span>Gender</span><span>Aadhaar</span><span>Mobile</span><span>Document</span>
              {isBedBooking && <><span>Occupancy Category</span><span>Room</span><span>Bed</span></>}
              <span aria-hidden="true" />
            </div>
            {occupants.map((guest, index) => (
              <div
                className={`receptionist-occupant-row${isBedBooking ? " has-bed" : ""}`}
                key={guest.rowKey}
              >
                <select aria-label={`Occupant ${index + 1} relationship`} value={guest.relationship} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "relationship", event.target.value)}>
                  <option value="">Select</option><option value="SELF">Self</option><option value="WIFE">Wife</option><option value="CHILD">Child</option><option value="GUEST">Guest</option>
                </select>
                <input aria-label={`Occupant ${index + 1} name`} value={guest.name} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "name", event.target.value)} />
                <input aria-label={`Occupant ${index + 1} age`} type="number" min="0" max="130" value={guest.age ?? ""} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "age", event.target.value)} />
                <select aria-label={`Occupant ${index + 1} gender`} value={guest.gender} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "gender", event.target.value)}>
                  <option value="">Select</option><option value="MALE">Male</option><option value="FEMALE">Female</option>
                </select>
                <input aria-label={`Occupant ${index + 1} aadhaar`} title="For other occupants, this Aadhaar number is submitted as Aadhaar-card proof." inputMode="numeric" maxLength={12} value={guest.aadhaar} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "aadhaar", event.target.value.replace(/\D/g, ""))} />
                <input aria-label={`Occupant ${index + 1} mobile`} inputMode="numeric" maxLength={10} value={guest.mobile} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "mobile", event.target.value.replace(/\D/g, ""))} />
                <div className="receptionist-occupant-document">
                  <input
                    id={`receptionist-guest-document-${guest.rowKey}`}
                    aria-label={`Occupant ${index + 1} ID document`}
                    type="file"
                    accept="application/pdf,image/jpeg,image/png"
                    disabled={isRoomLocked || !isBookingOperation}
                    title={guest.document?.name ?? "Upload ID document"}
                    onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      if (file && file.size > 5 * 1024 * 1024) {
                        setMessage("Each document must be 5 MB or smaller.");
                        event.target.value = "";
                        setOccupants((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index
                              ? { ...item, document: null }
                              : item
                          )
                        );
                        return;
                      }
                      setOccupants((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, document: file }
                            : item
                        )
                      );
                      setVerified(false);
                    }}
                  />
                  <BookingDocumentScan target={`occupant ${index + 1} ID`} inputId={`receptionist-guest-document-${guest.rowKey}`} disabled={isRoomLocked || !isBookingOperation} onConfirm={(file) => {
                    setOccupants((current) => current.map((item) => item.rowKey === guest.rowKey ? { ...item, document: file } : item));
                    setVerified(false);
                  }} />
                  {guest.document && (
                    <button
                      type="button"
                      title={guest.document.name}
                      onClick={() => viewDocument(guest.document ?? null)}
                    >
                      View
                    </button>
                  )}
                </div>
                {isBedBooking && (
                  <select
                    aria-label={`Occupant ${index + 1} occupancy category`}
                    value={occupantCategories[index]}
                    disabled={guestEditingDisabled}
                    onChange={(event) => {
                      const category = event.target.value as OccupancyCategory;
                      setOccupants((current) => current.map((item) =>
                        item.rowKey === guest.rowKey ? { ...item, occupancyCategory: category } : item
                      ));
                      setVerified(false);
                    }}
                  >
                    <option value="ESM">Ex-Serviceman</option>
                    <option value="SERVING">Serving</option>
                    <option value="CIVILIAN">Civilian</option>
                  </select>
                )}
                {isBedBooking && (
                  <select
                    aria-label={`Occupant ${index + 1} room`}
                    value={occupantRooms[index]?.id ?? ""}
                    disabled={guestEditingDisabled || !guest.gender}
                    onChange={(event) => {
                      const roomId = event.target.value;
                      setOccupants((current) => current.map((item) =>
                        item.rowKey === guest.rowKey ? { ...item, roomId, bedId: undefined } : item
                      ));
                      setVerified(false);
                    }}
                  >
                    <option value="">Select room</option>
                    {selectableBedRooms.filter((room) => matchesBedRoomGender(room, guest.gender)).map((room) => (
                      <option key={room.id} value={room.id}>{room.room_number}</option>
                    ))}
                  </select>
                )}
                {isBedBooking && (
                  <select
                    aria-label={`Occupant ${index + 1} bed`}
                    value={guest.bedId ?? ""}
                    disabled={guestEditingDisabled || !occupantRooms[index]}
                    onChange={(event) => {
                      const bedId = event.target.value;
                      const roomId = occupantRooms[index]?.id;
                      setOccupants((current) => current.map((item) =>
                        item.rowKey === guest.rowKey ? { ...item, roomId, bedId } : item
                      ));
                      setVerified(false);
                    }}
                  >
                    <option value="">Select bed</option>
                    {(bedsByRoom?.[occupantRooms[index]?.id ?? ""] ?? []).map((bed) => (
                      <option key={bed.id} value={bed.id} disabled={bed.bed_status !== "AVAILABLE" || occupants.some((item) => item.rowKey !== guest.rowKey && item.bedId === bed.id)}>
                        Bed {bed.bed_number}
                      </option>
                    ))}
                  </select>
                )}
                {index > 0 ? (
                  <button type="button" className="receptionist-remove-guest" aria-label={`Remove occupant ${index + 1}`} title="Remove guest" disabled={guestEditingDisabled} onClick={() => removeOccupant(index)}>−</button>
                ) : <span aria-hidden="true" />}
              </div>
            ))}
          </div>
        </div>

        <aside className="receptionist-payment-panel">
          <h2>{requiresAuthorityApproval ? "Booking Amount" : "Payment & Amount"}</h2>
          <div className="receptionist-payment-summary">
            <div><span>{isBedBooking ? "Total Bed Rent / Day" : "Room Rent / Day"}</span><strong>₹{Number.isFinite(rate) ? rate.toFixed(2).replace(/\.00$/, "") : 0}</strong></div>
            <div><span>Stay Days</span><strong>{stayDays}</strong></div>
            <div><span>Total Rent</span><strong>₹{Number.isFinite(total) ? total.toFixed(2).replace(/\.00$/, "") : 0}</strong></div>
          </div>
          {requiresAuthorityApproval ? (
            <p>Payment opens in Recent Bookings after authority approval.</p>
          ) : (
            <>
              <label>
                Payment Method
                <select value={paymentMethod} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}>
                  <option value="CASH">Cash</option><option value="UPI">UPI</option><option value="CHEQUE">Cheque</option>
                </select>
              </label>
              {paymentMethod !== "CASH" && (
                <label>
                  Transaction / Cheque No.
                  <input value={transactionNumber} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setTransactionNumber(event.target.value)} />
                </label>
              )}
            </>
          )}
          <label className="receptionist-verification">
            <input type="checkbox" checked={verified} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setVerified(event.target.checked)} />
            Application verified
          </label>
        </aside>
      </section>
      )}

      <footer className="receptionist-static-actions">
        <span className={verified ? "verified" : ""}>{isCheckIn
          ? blockingBooking ? `Check-in blocked. Booking ${blockingBooking} is still checked in.`
            : selectedReservation?.housekeeping_incomplete ? "Check-in opens after housekeeping clears the accommodation."
            : selectedReservation?.pre_check_in_available ? "Pre Check-in is available for this reservation."
            : selectedReservation?.check_in_available === false ? "Check-in opens on the scheduled arrival date." : ""
          : isCheckOut ? "" : verified ? "Application verified" : "Verification pending"}</span>
        <button type="button" className="secondary-action" disabled={isRoomLocked || !isBookingOperation || busy} onClick={cancel}>Cancel</button>
        <button type="button" className="secondary-action" disabled={isRoomLocked || !isBookingOperation || busy} onClick={verifyApplication}>Verify Application</button>
        <button type="button" className="secondary-action" disabled={isRoomLocked || !isBookingOperation || busy} onClick={() => window.print()}>Print Application</button>
        <button type="button" className="primary-action" disabled={isRoomLocked || !isBookingOperation || !formValid() || busy} onClick={() => void book()}>{requiresAuthorityApproval ? "Request Approval" : "Book"}</button>
        {isCheckIn && <button type="button" className="primary-action" disabled={!selectedReservation?.pre_check_in_available || Boolean(blockingBooking) || selectedReservation?.housekeeping_incomplete || busy} onClick={() => void performCheckIn(true)}>Pre Check-in</button>}
        <button type="button" className="primary-action" disabled={!isCheckIn || !selectedReservation || selectedReservation.check_in_available === false || Boolean(blockingBooking) || selectedReservation?.housekeeping_incomplete || busy} onClick={() => void performCheckIn()}>Check-in</button>
        <button type="button" className="primary-action" disabled={!isCheckOut || !selectedReservation || missingLateRate || busy} onClick={() => void performCheckOut()}>
          {needsRefundChoice && refundChoice === "YES" ? "Process refund" : "Check-out"}
        </button>
      </footer>
      {isBookingOperation && selectedRoom && !isRoomLocked && (
        <BookingApplicationPrint
          bookingType={operationLabels[operation]}
          applicationDate={formatDateDisplay(currentDate)}
          applicant={{ name: applicantName, rank, serviceNumber, applicantType, mobile, email, address: applicantAddress }}
          room={selectedRoom.room_number}
          checkIn={formatDateDisplay(selectedDate)}
          checkOut={formatDateDisplay(checkOutDate)}
          stayDays={stayDays}
          childrenBelowTwelve={childrenBelowTwelve}
          guestType={guestType}
          occupants={occupants}
          bedSelections={isBedBooking ? occupantCategories.map((category, index) => {
            const room = occupantRooms[index];
            const bed = room && bedsByRoom?.[room.id]?.find((item) => item.id === occupants[index].bedId);
            return { category, room: room?.room_number, number: bed?.bed_number };
          }) : undefined}
          paymentMethod={paymentMethod}
          rate={rate}
          total={total}
        />
      )}
      {isCheckOut && checkoutFeedbackOpen && selectedReservation && feedbackRequired && (
          <div
            className="receptionist-feedback-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Final checkout guest feedback"
          >
            <div className="receptionist-feedback-dialog">
              {feedbackLoading && !checkoutFeedbackContext ? (
                <p>Loading checkout feedback form...</p>
              ) : checkoutFeedbackContext ? (
                <CheckoutFeedback
                  context={checkoutFeedbackContext}
                  loading={feedbackLoading}
                  draft={checkoutFeedbackDraft}
                  onDraftChange={setCheckoutFeedbackDraft}
                  onBack={() => setCheckoutFeedbackOpen(false)}
                  onSubmit={(values) => void saveCheckoutFeedback(values)}
                  onSkip={() => void saveCheckoutFeedback()}
                />
              ) : (
                <div className="receptionist-feedback-error">
                  <p>Unable to load the checkout feedback form.</p>
                  <button
                    type="button"
                    onClick={() =>
                      void loadCheckoutFeedback(selectedReservation.booking_id)
                    }
                  >
                    Retry
                  </button>
                  <button type="button" onClick={() => setCheckoutFeedbackOpen(false)}>
                    Back to Check-out
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </>}
    </main>
  );
}

export default ReceptionistDashboard;
