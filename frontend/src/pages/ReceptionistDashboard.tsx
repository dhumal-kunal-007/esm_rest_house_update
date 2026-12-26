import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "../App.css";
import "./ReceptionistDashboard.css";
import { apiFetch } from "../api";
import { useDormitoryHolds } from "./useDormitoryHolds";
import { checkoutTypeFor, checkoutTypeLabels, needsCheckoutRefundDecision } from "../checkoutTiming";
import { bookingBedStatus, bookingRoomStatus, isCheckoutOverdue, isRoomCheckoutOverdue } from "../checkoutOverdue";
import CheckoutBillPreview, { type CheckoutBillPreviewData } from "../components/CheckoutBillPreview";
import BookingApplicationPrint from "../components/BookingApplicationPrint";
import CheckoutEmailStatus from "../components/CheckoutEmailStatus";
import BookingDocumentScan from "../components/BookingDocumentScan";
import CheckoutHousekeepingStep from "../components/CheckoutHousekeepingStep";
import PreCheckoutRefundWorkflow from "../components/PreCheckoutRefundWorkflow";
import CheckoutSettlementStep from "../components/CheckoutSettlementStep";
import ReceptionistBookingResume from "./ReceptionistBookingResume";
import {
  calculateAccommodationDays,
  formatExpectedStay as formatScheduledDateTime,
  formatActualStay as formatActualCheckIn,
} from "../stayTimes";
import type { User } from "../App";
import type { BookingDraft, DirectBookingDetails, Guest } from "./Booking";
import {
  isBedRoom, MAX_BOOKING_GUESTS, normalizeRelationship, relationshipAvailable, relationshipOptions, roomGuestCapacity,
} from "./receptionistGuests";
const BookingCancellation = lazy(() => import("./BookingCancellation"));
type Operation = "CURRENT" | "ADVANCE" | "CHECK_IN" | "CHECK_OUT";
type BookingView = "ROOMS" | "DORMITORY";

interface RoomHousekeepingCycle {
  id: string;
  room_id: string;
  booking_id: string;
  checkout_id: string;
  state: "PENDING_ASSIGNMENT" | "CLEANING" | "COMPLETED";
  assigned_at: string | null;
  auto_available_at: string | null;
  completed_at: string | null;
  completion_type: "MANUAL" | "AUTOMATIC" | null;
  room_number?: string;
  category_name?: string;
  booking_reference?: string;
  active_now?: boolean;
  blocks_requested_stay?: boolean;
}

interface CheckoutFollowup {
  checkoutId: string;
  housekeepingCycleId: string | null;
  bookingId: string;
  guestId: string;
  bookingComplete: boolean;
  bookingReference: string;
  roomLabel: string;
}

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
  esm_room_rate?: number | null;
  serving_room_rate?: number | null;
  civilian_room_rate?: number | null;
  allowed_gender?: string | null;
  gender_restriction?: string | null;
  housekeeping_cycle?: RoomHousekeepingCycle | null;
  assignments?: RoomAssignment[];
  departing_assignments?: RoomAssignment[];
}

interface RoomAssignment {
  allotment_id?: string | null;
  booking_id?: string;
  booking_reference?: string;
  booking_person_name?: string;
  booking_person_mobile?: string;
  relationship?: string | null;
  guest_name?: string;
  mobile_number?: string;
  guest_address?: string;
  check_in_date?: string;
  expected_check_out_date?: string;
  actual_check_in_at?: string | null;
  expected_check_in_time?: string;
  expected_check_out_time?: string;
  check_in_status?: string;
  approval_status?: string;
  acceptance_status?: string;
  booking_status?: string;
  allotment_status?: string;
  guest_id?: string;
  has_successful_payment_invoice?: boolean;
}

interface RoomTimeConflict {
  room: RoomOption;
  assignment: RoomAssignment;
  requestedCheckInDate: string;
  requestedCheckInTime: string;
}

interface BedOption {
  payment_status?: string | null;
  id: string;
  bed_number: number;
  bed_status: string;
  departing_on_arrival?: boolean;
  booking_reference?: string;
  booking_id?: string | null;
  allotment_id?: string | null;
  guest_id?: string | null;
  relationship?: string | null;
  age?: number | null;
  gender?: string | null;
  guest_category?: string | null;
  guest_aadhaar_last4?: string | null;
  applicant_details?: { applicant_type?: string; service_number?: string; rank?: string; email?: string; aadhaar_last4?: string; address?: string; structured_address?: Reservation["booking_person_structured_address"] } | null;
  booking_person_name?: string;
  booking_person_mobile?: string;
  guest_name?: string;
  mobile_number?: string;
  guest_address?: string;
  check_in_date?: string;
  expected_check_out_date?: string;
  actual_check_in_at?: string | null;
  expected_check_in_time?: string;
  expected_check_out_time?: string;
}

interface Reservation {
  allotment_id: string;
  action_ineligible?: boolean;
  booking_id: string;
  booking_reference: string;
  booking_person_name?: string | null;
  booking_person_mobile?: string | null;
  guest_id: string;
  guest_name: string;
  mobile_number?: string | null;
  gender?: string | null;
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
  expected_check_in_time?: string;
  check_in_available?: boolean;
  pre_check_in_available?: boolean;
  blocking_booking_reference?: string | null;
  blocking_reservation?: RoomAssignment;
  housekeeping_incomplete?: boolean;
  expected_check_out_time?: string | null;
  checkout_grace_period_minutes?: number;
  booking_person_address?: string | null;
  booking_person_structured_address?: {
    pincode?: string;
    locality?: string;
    taluka?: string;
    district?: string;
    state?: string;
  } | null;
  service_number?: string | null;
  rank?: string | null;
  applicant_type?: string | null;
  email?: string | null;
  aadhaar_last4?: string | null;
  applicant_has_document?: boolean;
  guest_email?: string | null;
  guest_address?: string | null;
  guest_category?: string | null;
  guest_has_document?: boolean;
  guest_aadhaar_last4?: string | null;
  age?: number | null;
  booking_status?: string | null;
  approval_status?: string | null;
  acceptance_status?: string | null;
  guest_type?: string | null;
  payment_method?: string | null;
  transaction_number?: string | null;
  check_in_status?: string | null;
  booking_total?: number | string | null;
  amount_paid?: number | string | null;
  is_credit_memo?: boolean;
  invoice_number?: string | null;
  invoice_type?: string | null;
  invoice_date?: string | null;
  invoice_amount?: number | string | null;
  is_early_checkout?: boolean;
  is_late_checkout?: boolean;
  is_checkout_grace_period?: boolean;
  has_prior_early_checkout?: boolean;
  delayed_checkout_estimate?: { billableHours: number; amount: number } | null;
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

interface ApplicantSnapshot {
  applicantType: string;
  serviceNumber: string;
  rank: string;
  applicantName: string;
  mobile: string;
  aadhaar: string;
  applicantPincode: string;
  applicantLocality: string;
  applicantLocalitySearch: string;
  applicantTaluka: string;
  applicantDistrict: string;
  applicantState: string;
  postalRecordId: string;
  postalStatus: string;
  email: string;
  applicantDocument: File | null;
  guestType: OccupancyCategory;
  childrenBelowTwelve: string;
}

interface BookingViewSnapshot {
  selectedDate: string;
  checkOutDate: string;
  expectedCheckInTime: string;
  expectedCheckOutTime: string;
  selectedRoomId: string;
  vipPermission?: { roomId: string; authority: string };
  selectedReservationId: string;
  selectedDetailsBedId: string;
  openRoomGroup: string | null;
  applicantType: string;
  serviceNumber: string;
  rank: string;
  applicantName: string;
  mobile: string;
  aadhaar: string;
  applicantPincode: string;
  applicantLocality: string;
  applicantLocalitySearch: string;
  applicantLocalityOptionsOpen: boolean;
  applicantTaluka: string;
  applicantDistrict: string;
  applicantState: string;
  postalRecordId: string;
  postalStatus: string;
  email: string;
  applicantDocument: File | null;
  guestType: OccupancyCategory;
  paymentMethod: DirectBookingDetails["paymentMethod"];
  transactionNumber: string;
  cashAmountReceived: string;
  chequeDate: string;
  invoiceType: NonNullable<DirectBookingDetails["invoiceType"]>;
  invoiceDate: string;
  refundChoice: "" | "YES" | "NO";
  childrenBelowTwelve: string;
  occupants: OccupantRow[];
  applicantUndoHistory: ApplicantSnapshot[];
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
  service_number: string | null;
  rank: string;
  full_name: string;
  mobile_number: string;
  email?: string | null;
  address: string;
  structured_address?: NonNullable<BookingDraft["serviceman"]["structuredAddress"]> | null;
  aadhaar_number: string;
  has_document: boolean;
}

interface ReceptionistDashboardProps {
  user: User;
  onLogout: () => void;
  onLostAndFound: () => void;
  onDailyReport: () => void;
  onRefundLog: () => void;
  onBookingCancellation: (bookingId?: string) => void;
  onRecentBookings: () => void;
  onCreditMemoSettlement: () => void;
  resumeBookingId?: string;
  resumeBookingActionsOnly?: boolean;
  resumeBookingKey?: string;
  onLeaveResume?: () => void;
  onDirectContinue: (
    booking: BookingDraft,
    details: DirectBookingDetails
  ) => boolean | void | Promise<boolean | void>;
}

const today = () => {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format();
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
  extraChild?: boolean;
  rowKey: number;
  guestId?: string;
  occupancyCategory?: OccupancyCategory;
  roomId?: string;
  bedId?: string;
};
let nextOccupantKey = 0;

function DocumentIconButton({ action, label, disabled, onClick }: {
  action: "upload" | "view";
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="receptionist-document-icon" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {action === "upload"
          ? <path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
          : <><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" /><circle cx="12" cy="12" r="2.5" /></>}
      </svg>
    </button>
  );
}

const formatDateDisplay = (value: string) => {
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}-${month}-${year}` : "";
};

const formatCheckoutMoney = (amount: number | string | null | undefined) =>
  amount == null ? "Not available" : `₹${Number(amount).toFixed(2)}`;

function formatPickerTime(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  if (!Number.isInteger(hours) || hours < 0 || hours > 23 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59) return "--:--";
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function ReceptionistDateField({
  value,
  disabled,
  min,
  invalid,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  min?: string;
  invalid?: boolean;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="receptionist-date-field" aria-invalid={invalid}>
      <span>{formatDateDisplay(value)}</span>
      <input
        ref={inputRef}
        type="date"
        value={value}
        disabled={disabled}
        min={min}
        aria-label="Date in DD-MM-YYYY format"
        aria-invalid={invalid}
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

function ReceptionistDateTimePicker({
  label,
  date,
  time,
  minDate,
  dateDisabled = false,
  dateInvalid = false,
  timeInvalid = false,
  onApply,
}: {
  label: string;
  date: string;
  time: string;
  minDate?: string;
  dateDisabled?: boolean;
  dateInvalid?: boolean;
  timeInvalid?: boolean;
  onApply: (date: string, time: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [draftDate, setDraftDate] = useState(date);
  const [draftTime, setDraftTime] = useState(time);
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const selected = new Date(`${date}T12:00:00`);
    return new Date(selected.getFullYear(), selected.getMonth(), 1);
  });
  const calendarDays = Array.from({ length: 42 }, (_, index) => {
    const firstDay = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1);
    const start = new Date(firstDay.getFullYear(), firstDay.getMonth(), 1 - firstDay.getDay());
    return new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
  });
  const [hourPart = "13", minutePart = "00"] = draftTime.split(":");

  const openPicker = () => {
    const selected = new Date(`${date}T12:00:00`);
    setDraftDate(date);
    setDraftTime(time);
    setCalendarMonth(new Date(selected.getFullYear(), selected.getMonth(), 1));
    setIsOpen((open) => !open);
  };
  const updateTime = (hour: number, minute: number) => {
    setDraftTime(`${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
  };
  const monthLabel = calendarMonth.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  const todayKey = today();

  useEffect(() => {
    if (!isOpen) return;

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (pickerRef.current && !event.composedPath().includes(pickerRef.current)) {
        setIsOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };

    document.addEventListener("pointerdown", closeOnOutsideClick, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isOpen]);

  return (
    <div
      ref={pickerRef}
      className={`receptionist-booking-date-time receptionist-datetime-block${label === "Expected Check-in" ? " checkin-datetime" : " checkout-datetime"}`}
    >
      <button
        ref={triggerRef}
        type="button"
        className="receptionist-datetime-trigger"
        aria-expanded={isOpen}
        aria-invalid={dateInvalid || timeInvalid}
        aria-label={`Set ${label} date and time`}
        onClick={openPicker}
      >
        <span>{label}</span>
        <strong>{formatDateDisplay(date)} {formatPickerTime(time)}</strong>
      </button>
      {isOpen && (
        <div className="receptionist-datetime-popup" role="dialog" aria-label={`${label} date and time`}>
          <div className="receptionist-datetime-calendar-heading">
            <button type="button" aria-label="Previous month" disabled={dateDisabled || Boolean(minDate && `${calendarMonth.getFullYear()}-${String(calendarMonth.getMonth() + 1).padStart(2, "0")}-01` <= minDate)} onClick={() => setCalendarMonth(month => new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
            <strong>{monthLabel}</strong>
            <button type="button" aria-label="Next month" disabled={dateDisabled} onClick={() => setCalendarMonth(month => new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
          </div>
          <div className="receptionist-datetime-calendar" role="grid" aria-label={monthLabel}>
            {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((day) => (
              <span className="receptionist-datetime-weekday" role="columnheader" key={day}>{day}</span>
            ))}
            {calendarDays.map((day) => {
              const dayKey = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
              const isSelected = dayKey === draftDate;
              const isToday = dayKey === todayKey;
              return (
                <button
                  type="button"
                  role="gridcell"
                  key={dayKey}
                  className={`receptionist-datetime-day${day.getMonth() !== calendarMonth.getMonth() ? " outside-month" : ""}${isSelected ? " selected" : ""}${isToday ? " today" : ""}`}
                  aria-pressed={isSelected}
                  disabled={dateDisabled || Boolean(minDate && dayKey < minDate)}
                  onClick={() => setDraftDate(dayKey)}
                >
                  {day.getDate()}
                </button>
              );
            })}
          </div>
          <div className="receptionist-datetime-time" aria-invalid={timeInvalid}>
            <span>Time</span>
            <select aria-label={`${label} hour`} aria-invalid={timeInvalid} value={hourPart} onChange={(event) => updateTime(Number(event.target.value), Number(minutePart))}>
              {Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0")).map((hour) => <option key={hour} value={hour}>{hour}</option>)}
            </select>
            <span>:</span>
            <select aria-label={`${label} minute`} aria-invalid={timeInvalid} value={minutePart} onChange={(event) => updateTime(Number(hourPart), Number(event.target.value))}>
              {Array.from({ length: 60 }, (_, minute) => String(minute).padStart(2, "0")).map((minute) => <option key={minute} value={minute}>{minute}</option>)}
            </select>
          </div>
          <button
            type="button"
            className="receptionist-datetime-apply"
            disabled={!draftDate || !draftTime || Boolean(minDate && draftDate < minDate)}
            onClick={() => {
              onApply(draftDate, draftTime);
              setIsOpen(false);
            }}
          >
            Apply
          </button>
        </div>
      )}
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

const hasGuestDetails = (guest: OccupantRow) => Boolean(
  guest.name.trim() || guest.aadhaar || guest.mobile || guest.gender || guest.relationship ||
  (guest.age != null && guest.age !== "") || guest.document || guest.familyProfileId
);

const findExtraChildSlot = (guests: OccupantRow[], profile: SavedGuestProfile, isRoomBooking: boolean) =>
  isRoomBooking && profile.guest_category === "CHILD"
    ? guests.findIndex((guest) => guest.extraChild && !hasGuestDetails({ ...guest, relationship: "" })) : -1;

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
  Boolean(gender) && (roomGender(room) === "ANY" || roomGender(room) === gender) &&
  (!room.allowed_gender || room.allowed_gender === "ANY" || room.allowed_gender === gender);

const roomStatusLabel = (status: string) => {
  status = status.toUpperCase();
  if (status === "BOOKED") return "Booked";
  if (status === "PENDING_APPROVAL") return "Pending Approval";
  if (status === "NEEDS_CLEANING") return "Needs cleaning";
  if (status === "CLEANING") return "Cleaning";
  if (status === "RESERVED") return "Reserved";
  if (status === "OCCUPIED") return "Occupied";
  if (status === "HELD") return "On hold";
  if (status === "MAINTENANCE") return "Maintenance";
  if (status === "OUT_OF_SERVICE") return "Out of service";
  return "Available";
};

const getRoomCheckInIneligibilityReasons = (assignment: RoomAssignment): string[] => {
  const reasons: string[] = [];
  const approvalStatus = assignment.approval_status?.trim().toUpperCase();
  const acceptanceStatus = assignment.acceptance_status?.trim().toUpperCase();
  const bookingStatus = assignment.booking_status?.trim().toUpperCase();

  if (approvalStatus && approvalStatus !== "APPROVED") {
    reasons.push(approvalStatus === "REJECTED"
      ? "Booking approval was rejected."
      : "Booking approval is pending.");
  }
  if (acceptanceStatus && acceptanceStatus !== "ACCEPTED") {
    reasons.push(acceptanceStatus === "REJECTED"
      ? "Guest acceptance was rejected."
      : "Guest acceptance is pending.");
  }
  if (bookingStatus && ["CANCELLED", "REJECTED", "CHECKED_OUT", "NO_SHOW"].includes(bookingStatus)) {
    reasons.push("This booking is no longer active.");
  }
  if (assignment.allotment_status && assignment.allotment_status !== "ALLOTTED") {
    reasons.push("Final room allotment is not complete.");
  }
  if (assignment.check_in_status === "CHECKED_IN") {
    reasons.push("Guest is already checked in; use Check-out.");
  }
  if (assignment.has_successful_payment_invoice === false) {
    reasons.push("Successful payment and invoice are required before check-in.");
  }
  return reasons.length > 0
    ? reasons
    : ["Check-in is unavailable. Ask an administrator to verify this booking's status."];
};

const hasReservationStatus = (status: string) =>
  ["BOOKED", "RESERVED", "OCCUPIED", "PENDING_APPROVAL"].includes(status);

const getRoomTimeConflict = (
  room: RoomOption,
  checkInDate: string,
  checkInTime: string,
): RoomAssignment | undefined =>
  room.departing_assignments?.find((assignment) => {
    const checkoutDate = assignment.expected_check_out_date?.slice(0, 10);
    const checkoutTime = assignment.expected_check_out_time?.match(/^(?:[01]\d|2[0-3]):[0-5]\d/)?.[0] ?? "13:00";
    return Boolean(assignment.actual_check_in_at) &&
      checkoutDate === checkInDate &&
      `${checkoutDate}T${checkoutTime}` > `${checkInDate}T${checkInTime.slice(0, 5)}`;
  });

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
  expected_check_in_time: item.expected_check_in_time,
  actual_check_in_at: item.actual_check_in_at,
});

const reservationOverlapsDates = (
  reservation: Reservation,
  checkIn: string,
  checkOut: string,
) => {
  const reservationCheckIn = reservation.check_in_date.slice(0, 10);
  const reservationCheckOut = reservation.expected_check_out_date.slice(0, 10);
  const requestedCheckOut = checkOut <= checkIn ? addDays(checkIn, 1) : checkOut;
  const effectiveReservationCheckOut = reservationCheckOut <= reservationCheckIn
    ? addDays(reservationCheckIn, 1)
    : reservationCheckOut;
  return reservationCheckIn < requestedCheckOut && effectiveReservationCheckOut > checkIn;
};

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
  onLostAndFound,
  onDailyReport,
  onRefundLog,
  onBookingCancellation,
  onRecentBookings,
  onCreditMemoSettlement,
  resumeBookingId,
  resumeBookingActionsOnly,
  resumeBookingKey,
  onLeaveResume,
  onDirectContinue,
}: ReceptionistDashboardProps) {
  const currentDate = today();
  const [operation, setOperation] = useState<Operation>("CURRENT");
  const [bookingView, setBookingView] = useState<BookingView>("ROOMS");
  const bookingViewDrafts = useRef<Map<string, BookingViewSnapshot>>(new Map());
  const [dateMode, setDateMode] = useState<"TODAY" | "SELECT">("TODAY");
  const [checkoutBedFilter, setCheckoutBedFilter] = useState<"DUE_TODAY" | "ALL_OCCUPIED">("DUE_TODAY");
  const [selectedDate, setSelectedDate] = useState(currentDate);
  const [preCheckInDialogOpen, setPreCheckInDialogOpen] = useState(false);
  const [preCheckInDate, setPreCheckInDate] = useState(currentDate);
  const [preCheckInTime, setPreCheckInTime] = useState("13:00");
  const [checkOutDate, setCheckOutDate] = useState(addDays(currentDate, 1));
  const [expectedCheckInTime, setExpectedCheckInTime] = useState("13:00");
  const [expectedCheckOutTime, setExpectedCheckOutTime] = useState("13:00");
  const [rooms, setRooms] = useState<RoomOption[]>([]);
  const [inventoryRevision, setInventoryRevision] = useState(0);
  const [checkoutAlertNow, setCheckoutAlertNow] = useState(() => new Date());
  const roomCheckoutOverdue = (room: RoomOption) =>
    isRoomCheckoutOverdue(room, checkoutAlertNow);
  const [bedInventory, setBedInventory] = useState<{ dates: string; rooms: Record<string, BedOption[]> }>();
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState("");
  const dormitoryContext = useRef<{ roomId: string; operation: "CURRENT" | "ADVANCE"; arrival: string; departure: string; arrivalTime: string; departureTime: string } | null>(null);
  const vipDialog = useRef<HTMLDialogElement>(null);
  const [vipRoomId, setVipRoomId] = useState("");
  const [vipAcknowledged, setVipAcknowledged] = useState(false);
  const [vipAuthority, setVipAuthority] = useState("");
  const [vipAuthorities, setVipAuthorities] = useState<string[]>([]);
  const [vipAuthorityError, setVipAuthorityError] = useState("");
  const [vipPermission, setVipPermission] = useState<{ roomId: string; authority: string }>();
  const [selectedReservationId, setSelectedReservationId] = useState("");
  const [dormitoryAction, setDormitoryAction] = useState<"CHECK_IN" | "CHECK_OUT" | null>(null);
  const [bulkCheckInBeds, setBulkCheckInBeds] = useState<string[]>([]);
  const [bulkCheckOutBeds, setBulkCheckOutBeds] = useState<string[]>([]);
  const [roomStayGuestSelection, setRoomStayGuestSelection] = useState<{ signature: string; ids: string[] } | null>(null);
  const [roomBookingGuestSelection, setRoomBookingGuestSelection] = useState<{ signature: string; keys: string[] } | null>(null);
  const bulkCheckoutKeys = useRef(new Map<string, string>());
  const [cancellableBedBooking, setCancellableBedBooking] = useState("");
  const [cancellationOverlay, setCancellationOverlay] = useState("");
  const [selectedDetailsBedId, setSelectedDetailsBedId] = useState("");
  const [bedPage, setBedPage] = useState(0);
  const [openRoomGroup, setOpenRoomGroup] = useState<string | null>(null);
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false);
  const activeRoomPicker = useRef<HTMLDivElement>(null);
  const moreOptionsPicker = useRef<HTMLDivElement>(null);
  const serviceNumberPicker = useRef<HTMLDivElement>(null);
  const [hoverDetails, setHoverDetails] = useState<{
    anchor: HTMLButtonElement;
    status: string;
    room: RoomOption | null;
    bed: BedOption | null;
  } | null>(null);
  const occupancyCardRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkoutSettlementReady, setCheckoutSettlementReady] = useState(false);
  const [bedSettlementReady, setBedSettlementReady] = useState<Record<string, boolean>>({});
  const bedSettlementCallbacks = useMemo(() => {
    const callbacks = new Map<string, (ready: boolean) => void>();
    for (const id of bulkCheckOutBeds) {
      callbacks.set(id, ready => setBedSettlementReady(current => current[id] === ready ? current : { ...current, [id]: ready }));
    }
    return callbacks;
  }, [bulkCheckOutBeds]);
  const [checkoutFollowup, setCheckoutFollowup] = useState<CheckoutFollowup | null>(null);
  const [checkoutBill, setCheckoutBill] = useState<CheckoutBillPreviewData | null>(null);
  const [checkoutBillRecovery, setCheckoutBillRecovery] = useState<CheckoutFollowup | null>(null);
  const [checkoutBillBusy, setCheckoutBillBusy] = useState(false);
  const [checkoutBillError, setCheckoutBillError] = useState("");
  const existingDocumentsRequest = useRef(0);
  const [message, setMessage] = useState<ReactNode>("");
  const [showBookingIssues, setShowBookingIssues] = useState(false);
  const bookingValidationDialog = useRef<HTMLDialogElement>(null);
  const savedBookingInvoiceDialog = useRef<HTMLDialogElement>(null);
  const [savedBookingInvoice, setSavedBookingInvoice] = useState("");
  const [savedBookingApplication, setSavedBookingApplication] = useState("");
  const [applicationSaveError, setApplicationSaveError] = useState("");
  const [applicationReference, setApplicationReference] = useState("");
  const pendingApplicationSave = useRef<{
    reference: string;
    invoicePath: string;
    saving: boolean;
    failed: boolean;
  } | null>(null);
  const completedApplicationReference = useRef("");
  const [invoicePrintError, setInvoicePrintError] = useState("");
  const applicantDocumentInput = useRef<HTMLInputElement>(null);
  const roomTimeConflictDialog = useRef<HTMLDialogElement>(null);
  const bookingTurnoverDialog = useRef<HTMLDialogElement>(null);
  const [roomTimeConflict, setRoomTimeConflict] = useState<RoomTimeConflict | null>(null);
  const [acceptedRoomTimeConflict, setAcceptedRoomTimeConflict] = useState<RoomTimeConflict | null>(null);
  const [bookingTurnoverNotice, setBookingTurnoverNotice] = useState<RoomTimeConflict | null>(null);
  const bookingSubmitting = useRef(false);
  const checkInSubmitting = useRef(false);
  const checkOutSubmitting = useRef(false);
  const checkOutRequestKey = useRef("");
  const roomInventoryError = useRef("");
  const [housekeepingReady, setHousekeepingReady] = useState(false);
  const [pendingHousekeepingCycle, setPendingHousekeepingCycleState] = useState<RoomHousekeepingCycle | null>(null);
  const pendingHousekeepingCycleRef = useRef<RoomHousekeepingCycle | null>(null);
  const [housekeepingBusy, setHousekeepingBusy] = useState(false);
  const [housekeepingError, setHousekeepingError] = useState("");
  const [dismissedHousekeepingCycleId, setDismissedHousekeepingCycleId] = useState<string | null>(null);
  const [cleaningClockNow, setCleaningClockNow] = useState(0);
  const [bedHousekeepingAssignment, setBedHousekeepingAssignment] = useState("");
  const housekeepingDialog = useRef<HTMLDialogElement>(null);
  const housekeepingSyncRevision = useRef(0);

  const setPendingHousekeepingCycle = (cycle: RoomHousekeepingCycle | null) => {
    pendingHousekeepingCycleRef.current = cycle;
    setPendingHousekeepingCycleState(cycle);
  };

  const loadPendingHousekeeping = useCallback(async () => {
    const revision = ++housekeepingSyncRevision.current;
    try {
      const response = await apiFetch("http://localhost:5000/api/housekeeping/pending");
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to load pending housekeeping assignments.");
      }
      if (revision !== housekeepingSyncRevision.current) return;

      const pending = Array.isArray(data.pending) ? data.pending as RoomHousekeepingCycle[] : [];
      const current = pendingHousekeepingCycleRef.current;
      let next = current ? pending.find((cycle) => cycle.id === current.id) ?? null : null;

      if (!next && current) {
        const detailResponse = await apiFetch(`http://localhost:5000/api/housekeeping/${encodeURIComponent(current.id)}`);
        const detail = await detailResponse.json();
        if (!detailResponse.ok) {
          throw new Error(detail.message || "Unable to verify the housekeeping assignment.");
        }
        if (revision !== housekeepingSyncRevision.current) return;
        if (detail.cycle?.state === "PENDING_ASSIGNMENT") {
          next = detail.cycle as RoomHousekeepingCycle;
        } else {
          setInventoryRevision((revision) => revision + 1);
        }
      }

      setPendingHousekeepingCycle(next ?? pending[0] ?? null);
      setHousekeepingError("");
      setHousekeepingReady(true);
    } catch (error) {
      if (revision === housekeepingSyncRevision.current) {
        setHousekeepingError(error instanceof Error ? error.message : "Unable to load housekeeping assignments.");
      }
    }
  }, []);

  const assignHousekeeping = async () => {
    const cycle = pendingHousekeepingCycleRef.current;
    if (!cycle || housekeepingBusy) return;
    housekeepingSyncRevision.current += 1;
    setHousekeepingBusy(true);
    setHousekeepingError("");
    try {
      const response = await apiFetch(`http://localhost:5000/api/housekeeping/${encodeURIComponent(cycle.id)}/assign`, {
        method: "POST",
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to assign housekeeping.");
      }
      setPendingHousekeepingCycle(null);
      setInventoryRevision((revision) => revision + 1);
      await loadPendingHousekeeping();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to assign housekeeping.";
      try {
        const response = await apiFetch(`http://localhost:5000/api/housekeeping/${encodeURIComponent(cycle.id)}`);
        const data = await response.json();
        if (response.ok && data.cycle?.state !== "PENDING_ASSIGNMENT") {
          setPendingHousekeepingCycle(null);
          setInventoryRevision((revision) => revision + 1);
          await loadPendingHousekeeping();
          return;
        }
      } catch {
        setHousekeepingError(`${message} Verify the assignment and retry.`);
        return;
      }
      setHousekeepingError(message);
    } finally {
      setHousekeepingBusy(false);
    }
  };

  const completeHousekeeping = async (cycle: RoomHousekeepingCycle) => {
    if (housekeepingBusy) return;
    setHousekeepingBusy(true);
    setMessage("");
    try {
      const response = await apiFetch(`http://localhost:5000/api/housekeeping/${encodeURIComponent(cycle.id)}/complete`, {
        method: "POST",
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to complete housekeeping.");
      }
      setInventoryRevision((revision) => revision + 1);
      setMessage("Housekeeping completed. Room availability has been refreshed.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to complete housekeeping.";
      try {
        const response = await apiFetch(`http://localhost:5000/api/housekeeping/${encodeURIComponent(cycle.id)}`);
        const data = await response.json();
        if (response.ok && data.cycle?.state === "COMPLETED") {
          setInventoryRevision((revision) => revision + 1);
          setMessage("Housekeeping completed. Room availability has been refreshed.");
          return;
        }
      } catch {
        setMessage(`${message} Refresh the room list to verify its status.`);
        return;
      }
      setMessage(message);
    } finally {
      setHousekeepingBusy(false);
    }
  };

  const [applicantType, setApplicantType] = useState("EX_SERVICEMAN");
  const isGovernmentApplicant = applicantType === "GOVT_EMPLOYEE";
  const [serviceNumber, setServiceNumber] = useState("");
  const [rank, setRank] = useState("");
  const [applicantName, setApplicantName] = useState("");
  const [mobile, setMobile] = useState("");
  const [aadhaar, setAadhaar] = useState("");
  const [applicantPincode, setApplicantPincode] = useState("");
  const [applicantLocality, setApplicantLocality] = useState("");
  const [applicantLocalitySearch, setApplicantLocalitySearch] = useState("");
  const [applicantLocalityOptionsOpen, setApplicantLocalityOptionsOpen] = useState(false);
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
  const profileLookupRevision = useRef(0);
  const hasAutofilledApplicant = useRef(false);
  const [guestType, setGuestType] = useState<OccupancyCategory>("ESM");
  const [paymentMethod, setPaymentMethod] = useState<DirectBookingDetails["paymentMethod"]>("CASH");
  const [transactionNumber, setTransactionNumber] = useState("");
  const [cashAmountReceived, setCashAmountReceived] = useState("");
  const [creditAdvanceMethod, setCreditAdvanceMethod] = useState<"CASH" | "UPI" | "CHEQUE">("CASH");
  const [creditAdvanceAmount, setCreditAdvanceAmount] = useState("");
  const [creditAdvanceReference, setCreditAdvanceReference] = useState("");
  const [chequeDate, setChequeDate] = useState("");
  const [invoiceType, setInvoiceType] = useState<NonNullable<DirectBookingDetails["invoiceType"]>>("CASH_MEMO");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [refundChoice, setRefundChoice] = useState<"" | "YES" | "NO">("");
  const [processingRefund, setProcessingRefund] = useState(false);
  const [childrenBelowTwelve, setChildrenBelowTwelve] = useState("0");
  const [guestRows, setOccupants] = useState<OccupantRow[]>(() => [emptyGuest()]);
  const [activeGuestKey, setActiveGuestKey] = useState<number>();
  const [applicantUndoHistory, setApplicantUndoHistory] = useState<ApplicantSnapshot[]>([]);

  const applicantSnapshot = (): ApplicantSnapshot => ({
    applicantType,
    serviceNumber,
    rank,
    applicantName,
    mobile,
    aadhaar,
    applicantPincode,
    applicantLocality,
    applicantLocalitySearch,
    applicantTaluka,
    applicantDistrict,
    applicantState,
    postalRecordId,
    postalStatus,
    email,
    applicantDocument,
    guestType,
    childrenBelowTwelve,
  });

  const recordApplicantChange = () => {
    const snapshot = applicantSnapshot();
    setApplicantUndoHistory((history) => [...history.slice(-99), snapshot]);
  };

  const clearApplicantUndoHistory = () => setApplicantUndoHistory([]);

  const applyApplicantSnapshot = useCallback((snapshot: ApplicantSnapshot) => {
    setApplicantType(snapshot.applicantType);
    setServiceNumber(snapshot.serviceNumber);
    setRank(snapshot.rank);
    setApplicantName(snapshot.applicantName);
    setMobile(snapshot.mobile);
    setAadhaar(snapshot.aadhaar);
    setApplicantPincode(snapshot.applicantPincode);
    setApplicantLocality(snapshot.applicantLocality);
    setApplicantLocalitySearch(snapshot.applicantLocalitySearch);
    setApplicantTaluka(snapshot.applicantTaluka);
    setApplicantDistrict(snapshot.applicantDistrict);
    setApplicantState(snapshot.applicantState);
    setPostalRecordId(snapshot.postalRecordId);
    setPostalStatus(snapshot.postalStatus);
    setEmail(snapshot.email);
    setApplicantDocument(snapshot.applicantDocument);
    setGuestType(snapshot.guestType);
    setChildrenBelowTwelve(snapshot.childrenBelowTwelve);
  }, []);

  const undoApplicantChange = useCallback(() => {
    setApplicantUndoHistory((history) => {
      if (history.length === 0) return history;
      applyApplicantSnapshot(history[history.length - 1]);
      return history.slice(0, -1);
    });
  }, [applyApplicantSnapshot]);

  const bookingDraftKey = (nextOperation: Operation, nextView: BookingView) =>
    `${nextOperation}:${nextView}`;

  const saveBookingViewDraft = (
    fromOperation: Operation = operation,
    fromView: BookingView = bookingView,
  ) => {
    bookingViewDrafts.current.set(bookingDraftKey(fromOperation, fromView), {
      selectedDate,
      checkOutDate,
      expectedCheckInTime,
      expectedCheckOutTime,
      selectedRoomId,
      vipPermission,
      selectedReservationId,
      selectedDetailsBedId,
      openRoomGroup,
      applicantType,
      serviceNumber,
      rank,
      applicantName,
      mobile,
      aadhaar,
      applicantPincode,
      applicantLocality,
      applicantLocalitySearch,
      applicantLocalityOptionsOpen,
      applicantTaluka,
      applicantDistrict,
      applicantState,
      postalRecordId,
      postalStatus,
      email,
      applicantDocument,
      guestType,
      paymentMethod,
      transactionNumber,
      cashAmountReceived,
      chequeDate,
      invoiceType,
      invoiceDate,
      refundChoice,
      childrenBelowTwelve,
      occupants: occupants.map((guest) => ({ ...guest })),
      applicantUndoHistory: applicantUndoHistory.map((snapshot) => ({ ...snapshot })),
    });
  };

  const restoreBookingViewDraft = (
    nextOperation: Operation,
    nextView: BookingView,
  ) => {
    const draft = bookingViewDrafts.current.get(bookingDraftKey(nextOperation, nextView));
    if (!draft) return false;
    setSelectedDate(draft.selectedDate);
    setCheckOutDate(draft.checkOutDate);
    setExpectedCheckInTime(draft.expectedCheckInTime);
    setExpectedCheckOutTime(draft.expectedCheckOutTime);
    setSelectedRoomId(draft.selectedRoomId);
    setVipPermission(draft.vipPermission);
    setSelectedReservationId(draft.selectedReservationId);
    setSelectedDetailsBedId(draft.selectedDetailsBedId);
    setOpenRoomGroup(draft.openRoomGroup);
    setApplicantType(draft.applicantType);
    setServiceNumber(draft.serviceNumber);
    setRank(draft.rank);
    setApplicantName(draft.applicantName);
    setMobile(draft.mobile);
    setAadhaar(draft.aadhaar);
    setApplicantPincode(draft.applicantPincode);
    setApplicantLocality(draft.applicantLocality);
    setApplicantLocalitySearch(draft.applicantLocalitySearch);
    setApplicantLocalityOptionsOpen(draft.applicantLocalityOptionsOpen);
    setApplicantTaluka(draft.applicantTaluka);
    setApplicantDistrict(draft.applicantDistrict);
    setApplicantState(draft.applicantState);
    setPostalRecordId(draft.postalRecordId);
    setPostalStatus(draft.postalStatus);
    setEmail(draft.email);
    setApplicantDocument(draft.applicantDocument);
    setGuestType(draft.guestType);
    setPaymentMethod(draft.paymentMethod);
    setTransactionNumber(draft.transactionNumber);
    setCashAmountReceived(draft.cashAmountReceived);
    setChequeDate(draft.chequeDate);
    setInvoiceType(draft.invoiceType);
    setInvoiceDate(draft.invoiceDate);
    setRefundChoice(draft.refundChoice);
    setChildrenBelowTwelve(draft.childrenBelowTwelve);
    setOccupants(draft.occupants.map((guest) => ({ ...guest })));
    setApplicantUndoHistory(draft.applicantUndoHistory.map((snapshot) => ({ ...snapshot })));
    return true;
  };

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void loadPendingHousekeeping(), 0);
    const timer = window.setInterval(() => {
      void loadPendingHousekeeping();
      setInventoryRevision((revision) => revision + 1);
    }, 10_000);
    return () => {
      window.clearTimeout(initialLoad);
      window.clearInterval(timer);
    };
  }, [loadPendingHousekeeping]);

  useEffect(() => {
    const timer = window.setInterval(() => setCheckoutAlertNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const dialog = housekeepingDialog.current;
    if (!dialog) return;
    if (checkoutFollowup || checkoutBill) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!housekeepingReady || !pendingHousekeepingCycle) {
      if (dialog.open) dialog.close();
    } else if (pendingHousekeepingCycle.id === dismissedHousekeepingCycleId) {
      if (dialog.open) dialog.close();
    } else {
      if (!dialog.open) dialog.showModal();
    }
  }, [checkoutFollowup, checkoutBill, housekeepingReady, pendingHousekeepingCycle, dismissedHousekeepingCycleId]);

  useEffect(() => {
    const dialog = bookingTurnoverDialog.current;
    if (!dialog) return;
    if (bookingTurnoverNotice) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [bookingTurnoverNotice]);

  const currentAcceptedRoomTimeConflict = acceptedRoomTimeConflict &&
    acceptedRoomTimeConflict.room.id === selectedRoomId &&
    acceptedRoomTimeConflict.requestedCheckInDate === selectedDate &&
    acceptedRoomTimeConflict.requestedCheckInTime === expectedCheckInTime
    ? acceptedRoomTimeConflict
    : null;

  useEffect(() => {
    if (!rooms.some((room) => room.housekeeping_cycle?.state === "CLEANING")) return;
    const timer = window.setInterval(() => setCleaningClockNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [rooms]);

  useEffect(() => {
    const handleUndoShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target as HTMLElement | null;
      if (target && !target.closest(".receptionist-applicant-panel")) return;
      if (applicantUndoHistory.length === 0) return;
      event.preventDefault();
      undoApplicantChange();
    };
    window.addEventListener("keydown", handleUndoShortcut);
    return () => window.removeEventListener("keydown", handleUndoShortcut);
  }, [applicantUndoHistory, undoApplicantChange]);

  useEffect(() => {
    const closeRoomPicker = () => {
      setOpenRoomGroup(null);
      setHoverDetails(null);
    };
    const openMenus = [
      { container: openRoomGroup ? activeRoomPicker.current : null, trigger: "button", close: closeRoomPicker },
      { container: moreOptionsOpen ? moreOptionsPicker.current : null, trigger: "button", close: () => setMoreOptionsOpen(false) },
      { container: suggestionsOpen ? serviceNumberPicker.current : null, trigger: "input", close: () => setSuggestionsOpen(false) },
    ];
    if (openMenus.every(({ container }) => !container)) return;

    const closeOnOutsideClick = (event: Event) => {
      for (const { container, close } of openMenus) {
        if (container && !event.composedPath().includes(container)) close();
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      for (const { container, trigger, close } of openMenus) {
        if (!container) continue;
        if (container.contains(document.activeElement)) {
          container.querySelector<HTMLElement>(trigger)?.focus({ preventScroll: true });
        }
        close();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsideClick, true);
    document.addEventListener("click", closeOnOutsideClick, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick, true);
      document.removeEventListener("click", closeOnOutsideClick, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openRoomGroup, moreOptionsOpen, suggestionsOpen, resumeBookingId]);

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
  const markRefundMemoSaved = useCallback((bookingId: string) => {
    setReservations(current => current.map(item =>
      item.booking_id === bookingId ? { ...item, has_approved_refund_memo: true } : item
    ));
    setRefundChoice("");
    setMessage("Refund memo saved. Click Check-out to continue.");
  }, []);
  const blockingBooking = selectedReservation?.blocking_booking_reference;
  const isCheckIn = operation === "CHECK_IN" || dormitoryAction === "CHECK_IN";
  const isCheckOut = operation === "CHECK_OUT" || dormitoryAction === "CHECK_OUT";
  const showStayDetails = operation === "CHECK_IN" || operation === "CHECK_OUT";
  const showDmRefundWorkspace = processingRefund && bookingView === "DORMITORY" && dormitoryAction === "CHECK_OUT";
  const isRoomStayFlow = bookingView === "ROOMS" && showStayDetails;
  const isDormitoryBooking = !showStayDetails && bookingView === "DORMITORY";
  const editingDormitory = isDormitoryBooking && !resumeBookingId && !dormitoryAction;
  // Keep Self in sync even when the applicant or uploaded ID changes later.
  const occupants = isDormitoryBooking ? guestRows.map(guest => guest.relationship !== "SELF" ? guest : {
    ...guest, name: applicantName, aadhaar, mobile, address: applicantAddress, email,
    document: applicantDocument, hasSavedDocument: Boolean(applicantDocument),
  }) : guestRows;
  const roomBookingGuestSignature = [showStayDetails, bookingView, operation, occupants.length].join("::");
  const handleHoldConflict = useCallback((ids: string[], reason: string) => {
    if (bookingSubmitting.current) return;
    setOccupants(rows => rows.map(row => row.bedId && ids.includes(row.bedId) ? { ...row, bedId: undefined } : row));
    setMessage(reason);
    setInventoryRevision(revision => revision + 1);
  }, []);
  const hold = useDormitoryHolds(editingDormitory, selectedDate, checkOutDate, occupants, handleHoldConflict);
  const baseStayReservations = isCheckIn
    ? reservations.filter((item) => {
        if (bookingView === "ROOMS" && selectedRoomId) {
          return item.room_id === selectedRoomId;
        }
        const arrival = item.check_in_date.slice(0, 10);
        return dateMode === "TODAY" ? arrival <= selectedDate : arrival === selectedDate;
      })
    : isCheckOut ? reservations : [];
  const stayReservations = baseStayReservations.filter((item) => {
    if (bookingView === "ROOMS") return !["DM", "DORMITORY", "HALL"].includes(
      String(item.category_name ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_")
    );
    return ["DM", "DORMITORY", "HALL"].includes(
      String(item.category_name ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_")
    );
  });
  const dormitoryStayBedReservations = stayReservations.filter((item) =>
    Boolean(item.bed_id) &&
    item.bed_number != null &&
    (!isCheckOut || checkoutBedFilter === "ALL_OCCUPIED" ||
      item.expected_check_out_date.slice(0, 10) === currentDate)
  );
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
  const selectableRooms =
    showStayDetails && bookingView === "ROOMS" ? [...stayRooms.values()] : rooms;
  const selectedRoom = selectableRooms.find((room) => room.id === selectedRoomId) ?? null;
  const selectedRoomHasStay = Boolean(
    selectedRoom && hasReservationStatus(selectedRoom.room_status.toUpperCase())
  );
  const requiredSavedGuestGender = isDormitoryBooking && selectedRoom
    ? roomGroupKey(selectedRoom) === "FEMALE_DM" ? "FEMALE" : "MALE"
    : null;
  const roomAssignmentsForDetails = selectedRoom?.assignments ?? [];
  const fallbackRoomAssignment = roomAssignmentsForDetails[0] ?? null;
  const fallbackRoomActionReasons = fallbackRoomAssignment
    ? isCheckOut
      ? ["Check-out is unavailable because no eligible active check-in record was found."]
      : getRoomCheckInIneligibilityReasons(fallbackRoomAssignment)
    : [];
  const canContinueCheckInAllotment =
    isCheckIn &&
    !selectedReservation &&
    fallbackRoomAssignment?.allotment_status === "ACCEPTED" &&
    fallbackRoomActionReasons.length === 1 &&
    fallbackRoomActionReasons[0] === "Final room allotment is not complete.";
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
  const roomStayGuestSignature = [showStayDetails, bookingView, selectedReservation?.allotment_id ?? "", stayOccupants.map(item => item.guest_id).filter(Boolean).join("|")].join("::");
  const defaultAllRoomStayGuests = showStayDetails && bookingView === "ROOMS" && Boolean(selectedReservation);
  const roomSelectedGuestIds = roomStayGuestSelection?.signature === roomStayGuestSignature
    ? roomStayGuestSelection.ids
    : defaultAllRoomStayGuests ? stayOccupants.map(item => item.guest_id).filter(Boolean) : [];
  const selectedBookingAllocations = selectedReservation
    ? stayReservations.filter((item) => item.booking_id === selectedReservation.booking_id)
    : [];
  const stayBeds = [...new Map<string, BedOption>(
    roomReservations.flatMap((item) => item.bed_id && item.bed_number != null
      ? [[item.bed_id, { ...(item.blocking_reservation ?? reservationAssignment(item)), id: item.bed_id, bed_number: item.bed_number,
          bed_status: isCheckOut || item.blocking_booking_reference ? "OCCUPIED" : item.housekeeping_incomplete ? "NEEDS_CLEANING" : "RESERVED" }]]
      : [])
  ).values()].sort((first, second) => first.bed_number - second.bed_number);
  const roomUsesBedSelection = showStayDetails
    ? bookingView === "DORMITORY" ? isBedRoom(selectedRoom) : stayBeds.length > 0
    : isBedRoom(selectedRoom);
  const isBookingOperation = (operation === "CURRENT" || operation === "ADVANCE") && !dormitoryAction;
  const isBedBooking = (isBookingOperation || Boolean(dormitoryAction)) && isBedRoom(selectedRoom);
  const isVipPermissionRoom = (room: RoomOption | null | undefined) =>
    room && ["AC 22", "AC 23"].includes(room.room_number.trim().toUpperCase());
  const bedDates = `${selectedDate}:${checkOutDate}`;
  const bedsByRoom = bedInventory?.dates === bedDates ? bedInventory.rooms : undefined;
  const displayedBeds =
    showStayDetails && bookingView === "ROOMS" ? stayBeds : bedsByRoom?.[selectedRoomId] ?? [];
  const hallBedMenuRef = useRef<HTMLDivElement>(null);
  const bedColumns = isHallSelected
    ? [displayedBeds.filter((bed) => bed.bed_number <= 15), displayedBeds.filter((bed) => bed.bed_number > 15)]
    : [displayedBeds];
  const selectableBedRooms = isBedBooking ? rooms.filter((room) =>
    isBedRoom(room) && room.can_book !== false &&
    ["AVAILABLE", "RESERVED", "OCCUPIED"].includes(room.room_status.toUpperCase())
  ) : [];
  const occupantRooms = occupants.map((guest) =>
    selectableBedRooms.find((room) =>
      room.id === (guest.roomId ?? selectedRoomId) && (!guest.gender || matchesBedRoomGender(room, guest.gender))
    )
  );
  const dormitoryBedRoomIds = bookingView === "DORMITORY"
    ? selectableRooms
      .filter((room) => ["FEMALE_DM", "MALE_DM_HALL"].includes(roomGroupKey(room)))
      .map((room) => room.id)
    : [];
  const requestedBedRooms = dormitoryBedRoomIds.length > 0
    ? [...new Set([...dormitoryBedRoomIds, ...occupantRooms.flatMap((room) => room ? [room.id] : [])])].sort().join(",")
    : isBedBooking
    ? [...new Set([selectedRoomId, ...occupantRooms.flatMap((room) => room ? [room.id] : [])])].sort().join(",")
    : "";
  const hasAcceptedRoomTimeConflict = Boolean(
    currentAcceptedRoomTimeConflict &&
    ["AVAILABLE", "OCCUPIED", "RESERVED", "BOOKED", "PENDING_APPROVAL"].includes(
      selectedRoom?.room_status.toUpperCase() ?? ""
    )
  );
  const isRoomLocked =
    !selectedRoomId ||
    (isBookingOperation && Boolean(isVipPermissionRoom(selectedRoom)) && vipPermission?.roomId !== selectedRoomId) ||
    (showStayDetails && !selectedReservationId) ||
    (isDormitoryBooking && (Boolean(resumeBookingId) || busy)) ||
    (isBookingOperation && isBedRoom(selectedRoom) && !selectedDetailsBedId && !occupants.some(row => row.bedId)) ||
    (isBookingOperation && !isBedBooking &&
      (!selectedRoom || bookingRoomStatus(selectedRoom, isBookingOperation) !== "AVAILABLE") &&
      !hasAcceptedRoomTimeConflict);
  const applicantLocked = isDormitoryBooking
    ? !selectedRoomId || Boolean(resumeBookingId) || busy || Boolean(dormitoryAction)
    : isRoomLocked;
  useEffect(() => {
    if (applicantLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)) return;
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
  }, [applicantPincode, applicantLocked, isBookingOperation]);

  const needsRefundChoice = isCheckOut && Boolean(selectedReservation &&
    needsCheckoutRefundDecision(selectedReservation) && !selectedReservation.has_approved_refund_memo);
  const bulkNeedsRefundChoice = dormitoryAction === "CHECK_OUT" && bulkCheckOutBeds.some(id => {
    const item = reservations.find(reservation => reservation.allotment_id === id);
    return Boolean(item && (needsCheckoutRefundDecision(item) || (bulkCheckOutBeds.length > 1 && (item.is_early_checkout || item.has_prior_early_checkout))) && !item.has_approved_refund_memo);
  });
  const allCheckoutSettlementsReady = dormitoryAction === "CHECK_OUT"
    ? bulkCheckOutBeds.length > 0 && bulkCheckOutBeds.every(id => bedSettlementReady[id] === true)
    : checkoutSettlementReady;
  const checkoutType = selectedReservation ? checkoutTypeFor(selectedReservation) : "SCHEDULED";
  const checkoutEstimate = selectedReservation?.delayed_checkout_estimate;
  const checkoutBookingTotal = selectedReservation?.booking_total;
  const checkoutAmountPaid = selectedReservation?.amount_paid;
  const missingLateRate = isCheckOut && Boolean(selectedReservation?.is_late_checkout) && !checkoutEstimate;
  const estimatedCheckoutDue =
    checkoutBookingTotal != null && checkoutAmountPaid != null && !missingLateRate
      ? Math.max(0, (selectedReservation?.is_credit_memo ? 0 : Number(checkoutBookingTotal)) +
          (checkoutEstimate?.amount ?? 0) - Number(checkoutAmountPaid))
      : null;
  const selectedDetailsBed =
    displayedBeds.find((bed) => bed.id === selectedDetailsBedId) ?? null;
  const dormitorySummaryRooms = bookingView === "DORMITORY"
    ? selectableRooms.filter((room) => ["FEMALE_DM", "MALE_DM_HALL"].includes(roomGroupKey(room)))
    : [];
  const summarizeBeds = (beds: BedOption[]) => {
    const total = beds.length;
    const statusFor = (bed: BedOption) => bookingBedStatus(bed, isBookingOperation);
    const available = beds.filter((bed) => statusFor(bed) === "AVAILABLE").length;
    const reserved = beds.filter((bed) =>
      ["BOOKED", "RESERVED", "PENDING_APPROVAL"].includes(statusFor(bed))
    ).length;
    const occupied = beds.filter((bed) => statusFor(bed) === "OCCUPIED").length;
    const blocked = Math.max(0, total - available - reserved - occupied);
    return { total, available, reserved, occupied, blocked };
  };
  const dormitorySummary = bookingView === "DORMITORY"
    ? (() => {
        if (selectedRoom && bedsByRoom?.[selectedRoom.id]) {
          return summarizeBeds(bedsByRoom[selectedRoom.id]);
        }
        if (dormitorySummaryRooms.length === 0) {
          return { total: 0, available: 0, reserved: 0, occupied: 0, blocked: 0 };
        }
        if (!bedsByRoom || !dormitorySummaryRooms.every((room) => bedsByRoom[room.id])) return null;
        return summarizeBeds(dormitorySummaryRooms.flatMap((room) => bedsByRoom[room.id]));
      })()
    : null;
  const hoverAssignments = hoverDetails?.bed
    ? [hoverDetails.bed]
    : hoverDetails?.status === "OCCUPIED"
    ? [
        ...(hoverDetails.room?.assignments ?? []),
        ...(hoverDetails.room?.departing_assignments ?? []),
      ]
    : hoverDetails?.status === "AVAILABLE"
    ? hoverDetails.room?.departing_assignments ?? []
    : hoverDetails?.room?.assignments ?? [];
  const hoverAssignment = hoverAssignments[0];
  const hasBedOccupancyDetails = Boolean(
    hoverDetails?.bed &&
      (hoverDetails.bed.booking_reference || hoverDetails.bed.booking_id ||
        hoverDetails.bed.allotment_id || hoverDetails.bed.guest_name)
  );
  const showingDepartingGuest = hoverDetails?.status === "AVAILABLE" &&
    (hoverDetails.bed
      ? Boolean(hoverDetails.bed.departing_on_arrival)
      : Boolean(hoverAssignment));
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
    const dropdown = anchor?.closest(".receptionist-room-options") ?? anchor;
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
  const isRoomBooking = isBookingOperation && Boolean(selectedRoom) && !isBedBooking;
  const childCount = Math.min(10, Math.max(0, Math.trunc(Number(childrenBelowTwelve) || 0)));
  const bookedOccupants = isRoomBooking ? occupants.filter((guest) => guest.extraChild || hasGuestDetails(guest)) : occupants;
  useEffect(() => {
    if (!isRoomBooking) return;
    const timer = window.setTimeout(() => {
      setOccupants((current) => {
        const guests = current.filter((guest) => !guest.extraChild);
        const children = current.filter((guest) => guest.extraChild);
        const keptGuests = guests.length > roomCapacity ? guests.filter(hasGuestDetails) : guests;
        return [
          ...keptGuests,
          ...Array.from({ length: Math.max(0, roomCapacity - keptGuests.length) }, emptyGuest),
          ...children.slice(0, childCount),
          ...Array.from({ length: Math.max(0, childCount - children.length) }, () => ({
            ...emptyGuest(), relationship: "CHILD", extraChild: true,
          })),
        ];
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isRoomBooking, roomCapacity, childCount]);
  const stayDays = calculateAccommodationDays(
    `${selectedDate}T${expectedCheckInTime}`,
    `${checkOutDate}T${expectedCheckOutTime}`
  );
  const occupantCategories = occupants.map((guest) => guest.occupancyCategory ?? guestType);
  const rateFor = (room: RoomOption | null | undefined, category: OccupancyCategory) => Number(
    category === "ESM" ? room?.esm_room_rate
      : category === "SERVING" ? room?.serving_room_rate
      : room?.civilian_room_rate
  );
  const bedRates = isBedBooking ? occupantCategories.map((category, index) => rateFor(occupantRooms[index], category)) : [];
  const ratesReady = isBedBooking && occupants.length > 0 && occupants.every((guest, index) =>
    guest.bedId && Number.isFinite(bedRates[index]) && bedRates[index] > 0);
  const rate = isBedBooking
    ? ratesReady ? bedRates.reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100 : Number.NaN
    : rateFor(selectedRoom, guestType);
  const total = isBedBooking ? Math.round(rate * 100 * stayDays) / 100 : rate * stayDays;
  const showRent = (value: number) => Number.isFinite(value) && value > 0
    ? `₹${value.toFixed(2).replace(/\.00$/, "")}` : isDormitoryBooking ? "Pending" : "₹0";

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
    async (number: string, byAadhaar = false) => {
      const normalized = number.trim().toUpperCase();
      const key = byAadhaar ? `aadhaar:${normalized}` : `service:${normalized}`;
      if (!normalized || loadedProfileNumber === key) return;
      const revision = ++profileLookupRevision.current;
      try {
        const endpoint = "http://localhost:5000/api/bookings/family-profiles";
        const response = byAadhaar ? await apiFetch(`${endpoint}/by-aadhaar`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ aadhaar_number: normalized }), cache: "no-store",
        }) : await apiFetch(`${endpoint}?service_number=${encodeURIComponent(normalized)}`, { cache: "no-store" });
        const data = await response.json();
        if (revision !== profileLookupRevision.current) return;
        if (!response.ok) {
          throw new Error(data.message || "Unable to load saved family profiles.");
        }
        const member = data.serviceMember as SavedServiceMemberProfile | null;
        const profiles = (data.guests ?? []) as SavedGuestProfile[];
        setSavedGuestProfiles(profiles);
        setLoadedProfileNumber(key);
        if (member) {
          clearApplicantUndoHistory();
          hasAutofilledApplicant.current = true;
          if (!byAadhaar) {
            setServiceNumber(member.service_number ?? "");
            setRank(member.rank);
            setAadhaar(member.aadhaar_number ?? "");
          }
          setApplicantName(member.full_name);
          setMobile(member.mobile_number ?? "");
          setEmail(member.email ?? "");
          const savedAddress = member.structured_address;
          setApplicantPincode(savedAddress?.pincode ?? "");
          setApplicantLocality(savedAddress?.locality ?? member.address ?? "");
          setApplicantLocalitySearch(savedAddress?.locality ?? member.address ?? "");
          setApplicantTaluka(savedAddress?.taluka ?? "");
          setApplicantDistrict(savedAddress?.district ?? "");
          setApplicantState(savedAddress?.state ?? "");
          setPostalRecordId(savedAddress?.postalRecordId ?? "");
          setPostalRecords([]);
          setPostalStatus("");
          if (member.has_document) {
            try {
              const file = await fetchSavedProfileDocument(member.id, true);
              if (revision === profileLookupRevision.current) setApplicantDocument(file);
            } catch (error) {
              if (revision !== profileLookupRevision.current) return;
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
        if (revision !== profileLookupRevision.current) return;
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

  const resetApplicantLookup = () => {
    profileLookupRevision.current += 1;
    setLoadedProfileNumber("");
    setSavedGuestProfiles([]);
    setOccupants((current) => {
      if (isRoomBooking) return current.map((guest) => guest.familyProfileId ? {
        ...emptyGuest(), ...(guest.extraChild ? { relationship: "CHILD", extraChild: true } : {}),
      } : guest);
      const manualGuests = current.filter((guest) => !guest.familyProfileId);
      return manualGuests.length ? manualGuests : [emptyGuest()];
    });
    if (!hasAutofilledApplicant.current) return;
    hasAutofilledApplicant.current = false;
    postalRequest.current += 1;
    setRank("");
    setApplicantName("");
    setMobile("");
    setAadhaar("");
    setApplicantPincode("");
    setApplicantLocality("");
    setApplicantLocalitySearch("");
    setApplicantLocalityOptionsOpen(false);
    setApplicantTaluka("");
    setApplicantDistrict("");
    setApplicantState("");
    setPostalRecordId("");
    setPostalRecords([]);
    setPostalStatus("");
    setEmail("");
    setApplicantDocument(null);
  };

  const resetDependentState = () => {
    setActiveGuestKey(undefined);
    clearApplicantUndoHistory();
    setShowBookingIssues(false);
    setSelectedRoomId("");
    setSelectedReservationId("");
    setOccupants((current) => current.map((guest) => ({ ...guest, roomId: undefined, bedId: undefined })));
    setSelectedDetailsBedId("");
    setOpenRoomGroup(null);
    setHoverDetails(null);
    setMessage("");
  };

  const resetBookingFields = () => {
    setVipPermission(undefined);
    if (bookingView === "DORMITORY") existingDocumentsRequest.current += 1;
    clearApplicantUndoHistory();
    profileLookupRevision.current += 1;
    hasAutofilledApplicant.current = false;
    postalRequest.current += 1;
    setApplicantType("EX_SERVICEMAN");
    setServiceNumber("");
    setRank("");
    setApplicantName("");
    setMobile("");
    setAadhaar("");
    setApplicantPincode("");
    setApplicantLocality("");
    setApplicantLocalitySearch("");
    setApplicantLocalityOptionsOpen(false);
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
    setCreditAdvanceMethod("CASH");
    setCreditAdvanceAmount("");
    setCreditAdvanceReference("");
    setTransactionNumber("");
    setCashAmountReceived("");
    setChequeDate("");
    setInvoiceType("CASH_MEMO");
    setInvoiceDate("");
    setExpectedCheckInTime("13:00");
    setExpectedCheckOutTime("13:00");
    setRefundChoice("");
    setChildrenBelowTwelve("0");
    setOccupants([emptyGuest()]);
  };

  useEffect(() => {
    if (savedBookingInvoice) savedBookingInvoiceDialog.current?.showModal();
  }, [savedBookingInvoice]);

  const resetAfterConfirmedBooking = (
    reference: string,
    invoicePath: string,
    applicationPath: string,
  ) => {
    const turnoverNotice = bookingTurnoverNotice ?? currentAcceptedRoomTimeConflict;
    setInvoicePrintError("");
    setApplicationSaveError("");
    setSavedBookingApplication(applicationPath);
    setSavedBookingInvoice(invoicePath);
    bookingViewDrafts.current.clear();
    const keepDormitory = bookingView === "DORMITORY" && selectedRoomId;
    if (!keepDormitory) {
      setOperation("CURRENT");
      setDateMode("TODAY");
      setSelectedDate(currentDate);
      setCheckOutDate(addDays(currentDate, 1));
      setRooms([]);
    }
    setReservations([]);
    resetBookingFields();
    if (applicantDocumentInput.current) applicantDocumentInput.current.value = "";
    resetDependentState();
    if (keepDormitory) {
      setSelectedRoomId(selectedRoomId);
      setExpectedCheckInTime(expectedCheckInTime);
      setExpectedCheckOutTime(expectedCheckOutTime);
    }
    setInventoryRevision((revision) => revision + 1);
    onLeaveResume?.();
    setMessage(`Booking ${reference} confirmed.`);
    setApplicationReference("");
    pendingApplicationSave.current = null;
    completedApplicationReference.current = reference;
    if (turnoverNotice) setBookingTurnoverNotice({ ...turnoverNotice });
  };

  const saveConfirmedApplication = async (
    pending: NonNullable<typeof pendingApplicationSave.current>,
  ) => {
    if (pending.saving) return;
    pending.saving = true;
    setApplicationSaveError("");
    setApplicationReference(pending.reference);
    try {
      if (!window.electronAPI?.savePrintablePdf) {
        throw new Error("Application PDF saving is available only in the desktop app.");
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const saved = await window.electronAPI.savePrintablePdf(
        "booking-applications",
        `Application-${pending.reference}`,
      );
      pending.saving = false;
      pending.failed = false;
      resetAfterConfirmedBooking(pending.reference, pending.invoicePath, saved.filePath);
    } catch (error) {
      pending.saving = false;
      pending.failed = true;
      setApplicationSaveError(error instanceof Error ? error.message : "Unable to save the confirmed application PDF.");
      setSavedBookingInvoice(pending.invoicePath);
    }
  };

  const startNewBooking = (reference: string, invoicePath?: string) => {
    if (completedApplicationReference.current === reference) return;
    const pending = pendingApplicationSave.current;
    if (pending?.reference === reference) return;
    const save = {
      reference,
      invoicePath: invoicePath ?? "",
      saving: false,
      failed: false,
    };
    pendingApplicationSave.current = save;
    void saveConfirmedApplication(save);
  };

  const retryApplicationSave = () => {
    const pending = pendingApplicationSave.current;
    if (pending?.failed) void saveConfirmedApplication(pending);
  };

  useEffect(() => {
    if (resumeBookingId) return;
    let cancelled = false;
    const loadRoomInventory = async () => {
      if (!selectedDate || !checkOutDate || selectedDate > checkOutDate) return;
      const query = new URLSearchParams({ check_in_date: selectedDate, expected_check_out_date: checkOutDate });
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
    };
    const load = async () => {
      setLoading(true);
      try {
        if (operation === "CHECK_IN" || operation === "CHECK_OUT") {
          const endpoint =
            operation === "CHECK_IN"
              ? "http://localhost:5000/api/check-ins/eligible"
              : "http://localhost:5000/api/check-outs/eligible";
          const [response] = await Promise.all([
            apiFetch(endpoint, { cache: "no-store" }),
            bookingView === "ROOMS" ? loadRoomInventory() : Promise.resolve(),
          ]);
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
            setReservations(list as Reservation[]);
          }
          if (bookingView === "DORMITORY") {
            const query = new URLSearchParams({
              check_in_date: selectedDate,
              expected_check_out_date: checkOutDate,
            });
            const roomResponse = await apiFetch(
              `http://localhost:5000/api/rooms?${query}`,
              { cache: "no-store" },
            );
            const roomData = await roomResponse.json();
            if (!roomResponse.ok) {
              throw new Error(roomData.message || "Unable to load dormitories.");
            }
            if (!cancelled) {
              setRooms((roomData.rooms ?? []).filter(
                (room: RoomOption) => room.room_status !== "STORE",
              ));
            }
          }
        } else {
          await loadRoomInventory();
        }
        if (!cancelled) {
          const previousError = roomInventoryError.current;
          roomInventoryError.current = "";
          setMessage((current) => current === previousError ||
            current === "Failed to fetch" ||
            current === "Unable to fetch rooms"
            ? ""
            : current);
        }
      } catch (error) {
        if (!cancelled) {
          const errorMessage = error instanceof Error ? error.message : "Unable to load data.";
          roomInventoryError.current = errorMessage;
          setRooms([]);
          setReservations([]);
          setMessage(errorMessage);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [operation, bookingView, selectedDate, checkOutDate, inventoryRevision, resumeBookingId]);

  useEffect(() => {
    const normalized = serviceNumber.trim();
    if (applicantLocked || !isBookingOperation || isGovernmentApplicant || normalized.length < (isDormitoryBooking ? 1 : 2)) {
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
  }, [isDormitoryBooking, applicantLocked, isBookingOperation, isGovernmentApplicant, loadSavedProfiles, serviceNumber]);

  useEffect(() => {
    if (applicantLocked || !isBookingOperation || !isGovernmentApplicant || !/^\d{12}$/.test(aadhaar)) return;
    const timer = window.setTimeout(() => void loadSavedProfiles(aadhaar, true), 250);
    return () => window.clearTimeout(timer);
  }, [aadhaar, isGovernmentApplicant, applicantLocked, isBookingOperation, loadSavedProfiles]);

  useEffect(() => {
    if (!requestedBedRooms) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ check_in_date: selectedDate, expected_check_out_date: checkOutDate });
    const refreshBeds = async (roomId: string) => {
      await apiFetch(`http://localhost:5000/api/rooms/${roomId}/beds?${query}`, {
        signal: controller.signal, cache: "no-store", headers: { "X-Bed-Hold": hold.holdId },
      })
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
    // Refresh only the open layout while another receptionist may be releasing beds.
    let timer: number | undefined;
    const refreshOpenRoom = async () => {
      await refreshBeds(selectedRoomId);
      if (!controller.signal.aborted) timer = window.setTimeout(refreshOpenRoom, 15000);
    };
    for (const id of requestedBedRooms.split(",")) {
      if (editingDormitory && id === selectedRoomId) void refreshOpenRoom();
      else void refreshBeds(id);
    }
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [requestedBedRooms, bedDates, selectedDate, checkOutDate, inventoryRevision, hold.holdId, selectedRoomId, editingDormitory]);

  const selectOperation = (next: Operation) => {
    setDormitoryAction(null);
    setBulkCheckInBeds([]);
    setBulkCheckOutBeds([]);
    if (next === "CURRENT" || next === "ADVANCE") dormitoryContext.current = null;
    if (next === operation && !resumeBookingId) {
      if (next === "CHECK_IN") setInventoryRevision((revision) => revision + 1);
      return;
    }
    saveBookingViewDraft(operation, bookingView);
    setOperation(next);
    if (next === "CHECK_OUT") setCheckoutBedFilter("DUE_TODAY");
    setReservations([]);
    setRooms([]);
    const arrival = next === "ADVANCE" ? addDays(currentDate, 1) : currentDate;
    setDateMode("TODAY");
    setSelectedDate(arrival);
    setCheckOutDate(addDays(arrival, 1));
    resetBookingFields();
    resetDependentState();
    checkOutRequestKey.current = "";
    setInventoryRevision((revision) => revision + 1);
    if (next === "CHECK_IN" || next === "CHECK_OUT" || next === "CURRENT" || next === "ADVANCE") {
      if (restoreBookingViewDraft(next, bookingView)) {
        setOperation(next);
      } else if (next === "ADVANCE") {
        setSelectedDate(addDays(currentDate, 1));
        setCheckOutDate(addDays(currentDate, 2));
      } else if (next === "CHECK_IN" || next === "CHECK_OUT") {
        setSelectedDate(currentDate);
        setCheckOutDate(addDays(currentDate, 1));
      }
    }
  };

  const selectBookingView = (nextView: BookingView) => {
    if (nextView === bookingView) return;
    saveBookingViewDraft(operation, bookingView);
    setBookingView(nextView);
    setReservations([]);
    setRooms([]);
    resetDependentState();
    if (isBookingOperation || nextView === "ROOMS" || nextView === "DORMITORY") {
      if (!restoreBookingViewDraft(operation, nextView)) {
        resetBookingFields();
        resetDependentState();
      }
    }
  };

  const startRoomBooking = (roomId?: string) => {
    setDormitoryAction(null);
    setBulkCheckInBeds([]);
    setBulkCheckOutBeds([]);
    setCancellableBedBooking("");
    resetBookingFields();
    resetDependentState();
    setReservations([]);
    const context = bookingView === "DORMITORY" ? dormitoryContext.current : null;
    if (context && !roomId) {
      setOperation(context.operation);
      setSelectedDate(context.arrival);
      setCheckOutDate(context.departure);
      setExpectedCheckInTime(context.arrivalTime);
      setExpectedCheckOutTime(context.departureTime);
      setSelectedRoomId(context.roomId);
      setInventoryRevision((revision) => revision + 1);
      dormitoryContext.current = null;
      return;
    }
    setOperation("CURRENT");
    setDateMode("TODAY");
    setSelectedDate(currentDate);
    setCheckOutDate(addDays(currentDate, 1));
    if (roomId) {
      if (isVipPermissionRoom(rooms.find(room => room.id === roomId))) openVipPermission(roomId);
      else setSelectedRoomId(roomId);
    }
    setInventoryRevision((revision) => revision + 1);
  };

  const openStayOperation = (next: "CHECK_IN" | "CHECK_OUT") => {
    onLeaveResume?.();
    selectOperation(next);
  };

  const updateOccupant = (index: number, field: keyof Guest, value: string) => {
    setOccupants((current) =>
      current.map((guest, guestIndex) => {
        if (guestIndex !== index) return guest;
        if (field === "relationship" && (guest.extraChild || !relationshipAvailable(current, value, index))) return guest;
        if (field === "relationship" && value === "SELF") {
          if (isDormitoryBooking) return { ...guest, relationship: value, familyProfileId: undefined };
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
        if (isDormitoryBooking && field === "relationship" && guest.relationship === "SELF") {
          return { ...guest, relationship: value, name: "", mobile: "", aadhaar: "", document: null, hasSavedDocument: false };
        }
        if (field === "gender" && guest.gender !== value) {
          const assigned = selectableBedRooms.find((room) => room.id === guest.roomId);
          if (assigned && !matchesBedRoomGender(assigned, value)) {
            return { ...guest, gender: value, actualGender: value, roomId: undefined, bedId: undefined };
          }
          return { ...guest, gender: value, actualGender: value };
        }
        return { ...guest, [field]: value };
      })
    );
  };

  const addOccupant = () => {
    if (guestEditingDisabled) return;
    const row = emptyGuest();
    setActiveGuestKey(row.rowKey);
    setOccupants((current) => [...current, row]);
  };

  const removeOccupant = (index: number) => {
    if (guestEditingDisabled) return;
    if (occupants[index]?.rowKey === activeGuestKey) setActiveGuestKey(undefined);
    if (isRoomBooking) {
      setOccupants((current) => current.map((guest, i) => i !== index ? guest : {
        ...emptyGuest(), ...(guest.extraChild ? { relationship: "CHILD", extraChild: true } : {}),
      }));
      return;
    }
    if (occupants.length === 1) {
      setOccupants([emptyGuest()]);
    } else {
      setOccupants((current) => current.filter((_, guestIndex) => guestIndex !== index));
    }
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
    if (requiredSavedGuestGender && profile.gender.trim().toUpperCase() !== requiredSavedGuestGender) {
      setMessage(`Only ${requiredSavedGuestGender.toLowerCase()} guests can be selected for this DM/Hall.`);
      return;
    }
    if (occupants.some((guest) => guest.familyProfileId === profile.id)) return;
    const relationship = normalizeRelationship(profile.relationship);
    if (findExtraChildSlot(occupants, profile, isRoomBooking) < 0 && !relationshipAvailable(occupants, relationship)) return;
    const revision = profileLookupRevision.current;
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
    if (profileLookupRevision.current !== revision) return;
    const savedGuest: OccupantRow = {
      rowKey: ++nextOccupantKey,
      familyProfileId: profile.id,
      hasSavedDocument: profile.has_document && Boolean(document),
      name: profile.guest_name,
      gender: isRoomBooking ? profile.gender : profile.gender || profile.guest_category,
      actualGender: profile.gender,
      relationship,
      mobile: profile.mobile_number ?? "",
      address: profile.address ?? "",
      relationshipProofType: "",
      relationshipProofNumber: "",
      aadhaar: profile.aadhaar_number ?? "",
      document,
    };
    if (isBedBooking) {
      const blankRows = occupants.filter(guest => !hasGuestDetails(guest));
      setActiveGuestKey(blankRows.find(guest => guest.rowKey === activeGuestKey)?.rowKey
        ?? blankRows[0]?.rowKey ?? savedGuest.rowKey);
    }
    setOccupants((current) => {
      if (current.some((guest) => guest.familyProfileId === profile.id)) return current;
      const childSlot = findExtraChildSlot(current, profile, isRoomBooking);
      if (childSlot < 0 && !relationshipAvailable(current, relationship)) return current;
      const blank = (guest: OccupantRow) => !guest.extraChild && !hasGuestDetails(guest);
      const activeSlot = isBedBooking ? current.findIndex(guest => guest.rowKey === activeGuestKey && blank(guest)) : -1;
      const emptyIndex = childSlot >= 0 ? childSlot : activeSlot >= 0 ? activeSlot : current.findIndex(blank);
      if (emptyIndex >= 0) {
        return current.map((guest, index) =>
          index === emptyIndex ? { ...savedGuest, rowKey: guest.rowKey,
            ...(isBedBooking && selectableBedRooms.some(room => room.id === guest.roomId && matchesBedRoomGender(room, savedGuest.gender))
              ? { roomId: guest.roomId, bedId: guest.bedId } : {}),
            ...(guest.extraChild ? { extraChild: true, relationship: "CHILD" } : {}) } : guest
        );
      }
      return isRoomBooking ? current : [...current, savedGuest];
    });
  };

  const viewDocument = (file: File | null) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const viewer = window.open("about:blank", "_blank");
    if (!viewer) {
      setMessage("Allow pop-ups to view the selected document.");
      URL.revokeObjectURL(url);
      return;
    }
    viewer.opener = null;
    viewer.location.replace(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const loadExistingBookingDocuments = async (bookingId: string) => {
    const request = bookingView === "DORMITORY"
      ? ++existingDocumentsRequest.current
      : 0;
    const isCurrentRequest = () =>
      bookingView !== "DORMITORY" || request === existingDocumentsRequest.current;
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/bookings/${bookingId}/documents`,
        { cache: "no-store" }
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to retrieve saved booking documents.");
      }
      const documents = Array.isArray(data.documents) ? data.documents as Array<{
        id: string;
        person_type: string;
        content_type: string;
        guest_id?: string | null;
        person_name?: string;
      }> : [];
      for (const document of documents) {
        if (!isCurrentRequest()) return;
        const download = await apiFetch(
          `http://localhost:5000/api/bookings/${bookingId}/documents/${document.id}`,
          { cache: "no-store" }
        );
        if (!download.ok) {
          throw new Error("Unable to download a saved booking document.");
        }
        if (!isCurrentRequest()) return;
        const blob = await download.blob();
        const extension = document.content_type === "application/pdf" ? "pdf"
          : document.content_type === "image/png" ? "png" : "jpg";
        const file = new File([blob], `booking-${document.person_type.toLowerCase()}-${document.id}.${extension}`, {
          type: document.content_type,
        });
        if (document.person_type === "BOOKING_PERSON") {
          setApplicantDocument(file);
        } else {
          setOccupants((current) => {
            const index = document.guest_id
              ? current.findIndex((guest) => guest.guestId === document.guest_id)
              : -1;
            const fallbackIndex = index < 0 && !current.some((guest) => guest.guestId)
              ? current.findIndex((guest) =>
                  guest.name.trim() === String(document.person_name ?? "").trim()
                )
              : -1;
            const targetIndex = index >= 0 ? index : fallbackIndex;
            if (targetIndex < 0) return current;
            return current.map((guest, guestIndex) =>
              guestIndex === targetIndex ? { ...guest, document: file, hasSavedDocument: true } : guest
            );
          });
        }
      }
    } catch (error) {
      if (
        isCurrentRequest() &&
        bookingView === "DORMITORY"
      ) {
        setMessage(error instanceof Error
          ? error.message
          : "Unable to retrieve saved booking documents.");
      }
    }
  };

  const loadExistingStayForRoom = async (room: RoomOption, bedId?: string) => {
    setBusy(true);
    setMessage("");
    try {
      const checkoutResponse = await apiFetch(
        "http://localhost:5000/api/check-outs/eligible",
        { cache: "no-store" }
      );
      const checkoutData = await checkoutResponse.json();
      if (!checkoutResponse.ok) throw new Error(checkoutData.message || "Unable to load existing checkout booking.");
      const checkoutList = Array.isArray(checkoutData)
        ? checkoutData as Reservation[]
        : Array.isArray(checkoutData.guests) ? checkoutData.guests as Reservation[] : [];
      const checkoutMatches = checkoutList.filter((item) =>
        item.room_id === room.id &&
        (bedId ? item.bed_id === bedId : item.bed_id == null)
      );

      const checkInResponse = await apiFetch(
        "http://localhost:5000/api/check-ins/eligible",
        { cache: "no-store" }
      );
      const checkInData = await checkInResponse.json();
      if (!checkInResponse.ok) throw new Error(checkInData.message || "Unable to load existing check-in booking.");
      const checkInList = Array.isArray(checkInData)
        ? checkInData as Reservation[]
        : Array.isArray(checkInData.guests) ? checkInData.guests as Reservation[] : [];
      const checkInMatches = checkInList.filter((item) =>
        item.room_id === room.id &&
        (bedId ? item.bed_id === bedId : item.bed_id == null)
      );
      const checkInCandidates = checkoutMatches.length > 0
        ? checkInMatches.filter((pendingGuest) =>
            checkoutMatches.some((checkedInGuest) =>
              checkedInGuest.booking_id === pendingGuest.booking_id &&
              (bedId ? checkedInGuest.bed_id === pendingGuest.bed_id : checkedInGuest.bed_id == null)
            )
          )
        : checkInMatches;
      if (checkInCandidates.length > 0) {
        resetBookingFields();
        resetDependentState();
        setOperation("CHECK_IN");
        setReservations(checkInList);
        setSelectedRoomId(room.id);
        setSelectedDetailsBedId(bedId ?? "");
        const selected = checkInCandidates[0];
        selectStayReservation(selected);
        setOccupants(checkInCandidates.filter((item) =>
          item.booking_id === selected.booking_id &&
          (item.bed_id ?? null) === (selected.bed_id ?? null)
        ).map((item) => ({
          ...emptyGuest(),
          rowKey: ++nextOccupantKey,
          relationship: normalizeRelationship(item.relationship ?? ""),
          name: item.guest_name?.trim() ?? "",
          mobile: item.mobile_number?.trim() ?? "",
          aadhaar: item.guest_aadhaar_last4 ?? "",
          age: item.age == null ? "" : String(item.age),
          gender: item.gender?.trim().toUpperCase() === "FEMALE" ? "FEMALE"
            : item.gender?.trim().toUpperCase() === "MALE" ? "MALE"
            : "",
          roomId: item.room_id,
          bedId: item.bed_id ?? undefined,
        })));
        setMessage("Remaining guests loaded. Select the guests who are arriving for check-in.");
        setInventoryRevision((revision) => revision + 1);
        return;
      }

      if (checkoutMatches.length > 0) {
        resetBookingFields();
        resetDependentState();
        setOperation("CHECK_OUT");
        setReservations(checkoutList);
        setSelectedRoomId(room.id);
        setSelectedDetailsBedId(bedId ?? "");
        const selected = checkoutMatches.find((item) => bedId ? item.bed_id === bedId : item.bed_id == null) ?? checkoutMatches[0];
        selectStayReservation(selected);
        setOccupants(checkoutMatches.filter((item) =>
          item.booking_id === selected.booking_id &&
          (item.bed_id ?? null) === (selected.bed_id ?? null)
        ).map((item) => ({
          ...emptyGuest(),
          rowKey: ++nextOccupantKey,
          guestId: item.guest_id,
          relationship: normalizeRelationship(item.relationship ?? ""),
          name: item.guest_name?.trim() ?? "",
          mobile: item.mobile_number?.trim() ?? "",
          aadhaar: item.guest_aadhaar_last4 ?? "",
          age: item.age == null ? "" : String(item.age),
          gender: item.gender?.trim().toUpperCase() === "FEMALE" ? "FEMALE"
            : item.gender?.trim().toUpperCase() === "MALE" ? "MALE"
            : "",
          roomId: item.room_id,
          bedId: item.bed_id ?? undefined,
        })));
        setMessage("Existing checked-in booking loaded. Review details before check-out.");
        setInventoryRevision((revision) => revision + 1);
        return;
      }

      resetBookingFields();
      resetDependentState();
      setSelectedRoomId(room.id);
      setSelectedReservationId("");
      if (bookingView === "ROOMS") {
        const hasCheckedInAssignment = room.assignments?.some((item) => Boolean(item.actual_check_in_at)) ?? false;
        setOperation(hasCheckedInAssignment ? "CHECK_OUT" : "CHECK_IN");
        setReservations([]);
        setMessage(hasCheckedInAssignment
          ? "Occupant details loaded. Check-out is not currently eligible for this accommodation."
          : "Booking details loaded. Check-in is not currently eligible for this accommodation.");
      } else {
        setMessage("No active booking or eligible check-in reservation was found for this accommodation.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to load the existing booking.");
    } finally {
      setBusy(false);
    }
  };

  const loadExistingDormitoryStayForBed = async (
    room: RoomOption,
    bed: BedOption,
  ) => {
    if (!dormitoryAction && occupants.some((guest) => guest.bedId || hasGuestDetails(guest))) {
      setMessage("Finish or cancel the current booking before selecting an existing bed.");
      return;
    }
    if (operation === "CURRENT" || operation === "ADVANCE") {
      dormitoryContext.current = { roomId: room.id, operation, arrival: selectedDate, departure: checkOutDate, arrivalTime: expectedCheckInTime, departureTime: expectedCheckOutTime };
    }
    setCancellableBedBooking("");
    const nextOperation: Operation =
      bed.bed_status.toUpperCase() === "OCCUPIED" ? "CHECK_OUT" : "CHECK_IN";
    const endpoint = nextOperation === "CHECK_OUT"
      ? "http://localhost:5000/api/check-outs/eligible"
      : "http://localhost:5000/api/check-ins/eligible";

    if (bookingView === "DORMITORY") existingDocumentsRequest.current += 1;
    resetBookingFields();
    resetDependentState();
    setSelectedRoomId(room.id);
    setSelectedDetailsBedId(bed.id);
    setMessage("Loading the reservation linked to this bed…");
    setBusy(true);

    try {
      const response = await apiFetch(endpoint, { cache: "no-store" });
      const data = await response.json() as Reservation[] | {
        message?: string;
        guests?: Reservation[];
        value?: Reservation[];
      };
      if (!response.ok) {
        const message = !Array.isArray(data) ? data.message : undefined;
        throw new Error(message || "Unable to load the reservation linked to this bed.");
      }

      const list = Array.isArray(data)
        ? data
        : Array.isArray(data.guests)
        ? data.guests
        : Array.isArray(data.value)
        ? data.value
        : [];
      const matches = list.filter((item) =>
        item.room_id === room.id &&
        item.bed_id === bed.id &&
        (!bed.booking_id || item.booking_id === bed.booking_id) &&
        (nextOperation === "CHECK_OUT" ||
          reservationOverlapsDates(item, selectedDate, checkOutDate))
      );

      const saved: Reservation | null = bed.booking_id && bed.guest_id && bed.check_in_date && bed.expected_check_out_date ? {
        allotment_id: bed.allotment_id || `acceptance:${bed.booking_id}:${bed.id}`,
        booking_id: bed.booking_id, booking_reference: bed.booking_reference || "",
        guest_id: bed.guest_id, guest_name: bed.guest_name || "", mobile_number: bed.mobile_number,
        relationship: bed.relationship, age: bed.age, gender: bed.gender, guest_category: bed.guest_category,
        guest_aadhaar_last4: bed.guest_aadhaar_last4, room_id: room.id, room_number: room.room_number,
        category_name: room.category_name, bed_id: bed.id, bed_number: bed.bed_number,
        check_in_date: bed.check_in_date, expected_check_out_date: bed.expected_check_out_date,
        booking_person_name: bed.booking_person_name, booking_person_mobile: bed.booking_person_mobile,
        booking_person_address: bed.applicant_details?.address,
        booking_person_structured_address: bed.applicant_details?.structured_address,
        applicant_type: bed.applicant_details?.applicant_type, service_number: bed.applicant_details?.service_number,
        rank: bed.applicant_details?.rank, email: bed.applicant_details?.email,
        aadhaar_last4: bed.applicant_details?.aadhaar_last4,
        expected_check_in_time: bed.expected_check_in_time, expected_check_out_time: bed.expected_check_out_time,
        check_in_status: nextOperation === "CHECK_OUT" ? "CHECKED_IN" : "NOT_CHECKED_IN",
        check_in_available: false, pre_check_in_available: false, action_ineligible: true,
      } : null;
      const selected = matches.length === 1 ? matches[0] : matches.length === 0 ? saved : null;
      setDormitoryAction(selected ? nextOperation : null);
      setReservations(selected && !matches.length ? [...list, selected] : list);
      setRooms((current) => current.some((item) => item.id === room.id) ? current : [room, ...current]);
      setSelectedRoomId(room.id);
      setSelectedDetailsBedId(bed.id);
      setInventoryRevision((revision) => revision + 1);

      if (selected) {
        setBulkCheckInBeds(nextOperation === "CHECK_IN" ? [selected.allotment_id] : []);
        setBulkCheckOutBeds(nextOperation === "CHECK_OUT" ? [selected.allotment_id] : []);
        selectStayReservation(selected, [selected], true);
        if (nextOperation === "CHECK_IN") {
          const candidateResponse = await apiFetch("http://localhost:5000/api/booking-cancellations/eligible", { cache: "no-store" });
          if (candidateResponse.ok) {
            const candidateData = await candidateResponse.json();
            const candidate = (candidateData.bookings ?? []).find((item: { booking_id: string; number_of_guests: number; room_details?: string }) => item.booking_id === selected.booking_id);
            if (candidate && Number(candidate.number_of_guests) === 1 && candidate.room_details === `${room.room_number} / Bed ${bed.bed_number}`) setCancellableBedBooking(selected.booking_id);
          }
        }
        setMessage(
          selected.action_ineligible && !bed.allotment_id ? "Booking is not confirmed or its bed allotment is incomplete. Open Recent Bookings and complete confirmation before check-in."
            : selected.action_ineligible ? "Saved booking loaded. This bed is not currently eligible for the selected stay action; check booking, payment, approval and arrival status."
            : nextOperation === "CHECK_OUT"
            ? "Active bed booking loaded. Review the saved details before check-out."
            : "Reserved bed booking loaded. Review the saved details before check-in."
        );
      } else if (matches.length > 1) {
        setMessage("Multiple bookings match this bed. Select the correct booking before continuing.");
      } else {
        setSelectedDetailsBedId("");
        setMessage("Bed availability may have changed. Please select a bed again.");
      }
    } catch (error) {
      setMessage(error instanceof Error
        ? error.message
        : "Unable to load the reservation linked to this bed.");
    } finally {
      setBusy(false);
    }
  };

  const openVipPermission = (roomId: string) => {
    if (selectedRoomId === roomId) setSelectedRoomId("");
    setVipRoomId(roomId);
    setVipAcknowledged(false);
    setVipAuthority("");
    setVipAuthorityError("");
    vipDialog.current?.showModal();
  };

  const loadVipAuthorities = async () => {
    setVipAcknowledged(true);
    setVipAuthorityError("");
    if (vipAuthorities.length) return;
    try {
      const response = await apiFetch("http://localhost:5000/api/rooms/vip-permission-authorities");
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Unable to load authorities.");
      setVipAuthorities(data.authorities);
      if (!data.authorities.length) setVipAuthorityError("No authority roles are configured.");
    } catch {
      setVipAuthorityError("Unable to load authorities. Try again.");
    }
  };

  const selectRoom = (roomId: string, allowTimeOverlap = false, permission?: string) => {
    setBedPage(0);
    const room = selectableRooms.find((item) => item.id === roomId) ?? null;
    const status = room
      ? bookingRoomStatus(room, isBookingOperation)
      : "AVAILABLE";
    setOpenRoomGroup(null);
    if (!allowTimeOverlap && !permission && isBookingOperation && room && isVipPermissionRoom(room) &&
        (status === "AVAILABLE" || getRoomTimeConflict(room, selectedDate, expectedCheckInTime))) {
      openVipPermission(roomId);
      return;
    }
    if (permission) setVipPermission({ roomId, authority: permission });
    if (isBookingOperation && room && !allowTimeOverlap) {
      const assignment = getRoomTimeConflict(room, selectedDate, expectedCheckInTime);
      if (assignment) {
        if (!isBedRoom(room) &&
            occupants.filter((guest) => !guest.extraChild && hasGuestDetails(guest)).length > roomGuestCapacity(room, false)) {
          setHoverDetails(null);
          setMessage("Clear guest details that exceed the selected room’s bed capacity before changing rooms.");
          return;
        }
        setSelectedRoomId("");
        setSelectedReservationId("");
        setSelectedDetailsBedId("");
        setHoverDetails(null);
        setBookingTurnoverNotice(null);
        setRoomTimeConflict({
          room,
          assignment,
          requestedCheckInDate: selectedDate,
          requestedCheckInTime: expectedCheckInTime,
        });
        if (!roomTimeConflictDialog.current?.open) roomTimeConflictDialog.current?.showModal();
        return;
      }
    }
    if (!allowTimeOverlap && bookingView === "ROOMS" && room &&
        ["OCCUPIED", "RESERVED", "BOOKED", "PENDING_APPROVAL"].includes(status)) {
      void loadExistingStayForRoom(room);
      return;
    }
    if (bookingView === "ROOMS" && showStayDetails && room &&
        status === "AVAILABLE") {
      startRoomBooking(roomId);
      return;
    }
    if (isBookingOperation && room && !isBedRoom(room) &&
        occupants.filter((guest) => !guest.extraChild && hasGuestDetails(guest)).length > roomGuestCapacity(room, false)) {
      setHoverDetails(null);
      setMessage("Clear guest details that exceed the selected room’s bed capacity before changing rooms.");
      return;
    }
    if (!allowTimeOverlap) setBookingTurnoverNotice(null);
    setSelectedRoomId(roomId);
    selectStayReservation();
    if (!isBedRoom(room)) {
      setOccupants((current) => current.map((guest) => ({ ...guest, roomId: undefined, bedId: undefined })));
    } else if (isRoomBooking) {
      setOccupants((current) => {
        const guests = current.filter((guest) => !guest.extraChild && hasGuestDetails(guest));
        return guests.length ? guests : [emptyGuest()];
      });
    }
    setSelectedDetailsBedId("");
    setHoverDetails(null);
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
    setHoverDetails(null);
    setOpenRoomGroup(null);
    setSelectedDetailsBedId(bedId);
    if (showStayDetails) {
      const matches = roomReservations.filter((item) => item.bed_id === bedId);
      selectStayReservation(matches.length === 1 ? matches[0] : undefined, matches);
      setMessage(matches.length > 1
        ? "Multiple bookings match this bed. Select the correct booking before continuing."
        : matches.length === 0 && bookingView === "DORMITORY"
        ? isCheckIn
          ? "No check-in-eligible reservation is linked to this bed for the selected date."
          : "No active checked-in booking is linked to this bed."
        : "");
      return;
    }
    if (isBookingOperation && selectedRoom) {
      const bed = displayedBeds.find((item) => item.id === bedId);
      const status = bed
        ? bookingBedStatus(bed, isBookingOperation)
        : "AVAILABLE";
      if (bed && ["OCCUPIED", "RESERVED", "BOOKED", "PENDING_APPROVAL"].includes(status)) {
        if (bookingView === "DORMITORY") {
          saveBookingViewDraft();
          void loadExistingDormitoryStayForBed(selectedRoom, bed);
        } else {
          void loadExistingStayForRoom(selectedRoom, bedId);
        }
        return;
      }
    }
    const bed = displayedBeds.find((item) => item.id === bedId);
    if (bed && bookingBedStatus(bed, isBookingOperation) === "AVAILABLE" && selectedRoom) {
      const assigned = occupants.findIndex(guest => guest.bedId === bedId);
      if (assigned >= 0) {
        setActiveGuestKey(occupants[assigned].rowKey);
        setMessage(`Bed ${bed.bed_number} is assigned to guest ${assigned + 1}.`);
        return;
      }
      const target = occupants.find(row => row.rowKey === activeGuestKey)
        ?? occupants.find(row => !row.bedId && (!row.gender || matchesBedRoomGender(selectedRoom, row.gender)))
        ?? (occupants.length === 1 ? occupants[0] : undefined);
      if (!target || (target.gender && !matchesBedRoomGender(selectedRoom, target.gender))) {
        setMessage("Choose a guest row matching this dormitory or add a guest.");
        return;
      }
      assignBed(target.rowKey, selectedRoomId, bedId);
    }
  };

  const selectDormitoryStayBed = (reservation: Reservation) => {
    if (!reservation.bed_id || reservation.bed_number == null) return;
    const room = selectableRooms.find((item) => item.id === reservation.room_id) ?? {
      id: reservation.room_id,
      room_number: reservation.room_number,
      category_name: reservation.category_name ?? "DORMITORY",
      room_status: isCheckOut ? "OCCUPIED" : "RESERVED",
      total_beds: 1,
      available_beds: 0,
      gender_restriction: reservation.gender_restriction,
      allowed_gender: reservation.allowed_gender,
    };
    void loadExistingDormitoryStayForBed(room, {
      id: reservation.bed_id,
      bed_number: reservation.bed_number,
      bed_status: isCheckOut ? "OCCUPIED" : "RESERVED",
      booking_reference: reservation.booking_reference,
      guest_name: reservation.guest_name,
      mobile_number: reservation.mobile_number ?? undefined,
      check_in_date: reservation.check_in_date,
      expected_check_out_date: reservation.expected_check_out_date,
      actual_check_in_at: reservation.actual_check_in_at,
      expected_check_in_time: reservation.expected_check_in_time,
      expected_check_out_time: reservation.expected_check_out_time ?? undefined,
    });
  };

  const assignBed = (key: number, roomId: string, bedId: string) => {
    if (busy || resumeBookingId || !isBedBooking) return;
    if (bedId && (occupants.some(row => row.rowKey !== key && row.bedId === bedId) ||
        !bedsByRoom?.[roomId]?.some(bed => bed.id === bedId &&
          bookingBedStatus(bed, isBookingOperation) === "AVAILABLE"))) return;
    setOccupants(rows => rows.map(row => row.rowKey === key ? { ...row, roomId, bedId: bedId || undefined } : row));
    setSelectedRoomId(roomId);
    setSelectedDetailsBedId(bedId || selectedDetailsBedId);
    setActiveGuestKey(key);
    setMessage("");
  };

  const assignBedHousekeeping = async (bed: BedOption) => {
    if (bedHousekeepingAssignment || busy || resumeBookingId) return;
    setBedHousekeepingAssignment(bed.id);
    setMessage("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/housekeeping/beds/${encodeURIComponent(bed.id)}/assign`,
        { method: "POST" },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to assign this bed to housekeeping.");
      }
      setInventoryRevision((revision) => revision + 1);
      setMessage(
        `Housekeeping assigned for ${selectedRoom?.room_number ?? "the dormitory"}, Bed ${bed.bed_number}. The bed will remain unavailable for up to two hours.`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to assign this bed to housekeeping.");
    } finally {
      setBedHousekeepingAssignment("");
    }
  };

  const renderBedOption = (bed: BedOption) => {
    const status = bookingBedStatus(bed, isBookingOperation);
    const checkoutOverdue = isCheckoutOverdue(bed, checkoutAlertNow);
    const needsCleaning = status === "NEEDS_CLEANING";
    const canAssignHousekeeping = isDormitoryBooking && isBookingOperation && needsCleaning;
    const showBedDetails = hasReservationStatus(status) || (status === "AVAILABLE" && Boolean(bed.departing_on_arrival));
    const unavailable = isBookingOperation && !["AVAILABLE", "OCCUPIED", "RESERVED", "BOOKED", "PENDING_APPROVAL"].includes(status);
    return (
      <button
        type="button"
        role="option"
        aria-selected={bed.id === selectedDetailsBedId}
        className={`${statusClass(status)}${checkoutOverdue ? " checkout-overdue" : ""}`}
        key={bed.id}
        aria-label={canAssignHousekeeping
          ? `Bed ${bed.bed_number}, needs cleaning. Click to assign housekeeping.`
          : `Bed ${bed.bed_number}, ${checkoutOverdue ? "CHECKOUT OVERDUE" : roomStatusLabel(status)}`}
        aria-disabled={unavailable && !canAssignHousekeeping}
        disabled={busy || Boolean(resumeBookingId) || Boolean(bedHousekeepingAssignment) ||
          (unavailable && !canAssignHousekeeping)}
        title={canAssignHousekeeping ? "Click to assign housekeeping to this bed." : checkoutOverdue ? "CHECKOUT OVERDUE" : undefined}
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
          if (canAssignHousekeeping) {
            setHoverDetails(null);
            void assignBedHousekeeping(bed);
          } else if (!unavailable) {
            setHoverDetails(null);
            selectBed(bed.id);
          }
        }}
      >
        <strong>Bed {bed.bed_number}</strong>
        <span>
          {checkoutOverdue ? "CHECKOUT OVERDUE" : roomStatusLabel(status)}
        </span>
      </button>
    );
  };

  const selectStayReservation = (
    reservation?: Reservation,
    sourceReservations: Reservation[] = roomReservations,
    preserveDates = false,
  ) => {
    clearApplicantUndoHistory();
    setRefundChoice("");
    setSelectedReservationId(reservation?.allotment_id ?? "");
    if (bookingView === "DORMITORY") existingDocumentsRequest.current += 1;
    if (!reservation) {
      if (bookingView === "DORMITORY" && showStayDetails) resetBookingFields();
      return;
    }

    const structuredAddress = reservation.booking_person_structured_address;
    if (bookingView === "DORMITORY") setApplicantDocument(null);
    setApplicantType(
      reservation.applicant_type === "GOVT_EMPLOYEE" ? "GOVT_EMPLOYEE"
        : reservation.applicant_type === "WIDOW" ? "WIDOW"
        : reservation.applicant_type === "SERVING" ? "SERVING"
        : "EX_SERVICEMAN"
    );
    setServiceNumber(reservation.service_number?.trim() ?? "");
    setRank(reservation.rank?.trim() ?? "");
    setApplicantName(reservation.booking_person_name?.trim() ?? "");
    setMobile(reservation.booking_person_mobile?.trim() ?? "");
    setAadhaar(reservation.aadhaar_last4 ?? "");
    setEmail(reservation.email?.trim() ?? "");
    setApplicantPincode(structuredAddress?.pincode?.trim() ?? "");
    setApplicantLocality(structuredAddress?.locality?.trim() ?? "");
    setApplicantLocalitySearch(structuredAddress?.locality?.trim() ?? "");
    setApplicantTaluka(structuredAddress?.taluka?.trim() ?? "");
    setApplicantDistrict(structuredAddress?.district?.trim() ?? "");
    setApplicantState(structuredAddress?.state?.trim() ?? "");
    if (!preserveDates) {
      setSelectedDate(reservation.check_in_date.slice(0, 10));
      setCheckOutDate(reservation.expected_check_out_date.slice(0, 10));
      setExpectedCheckInTime(reservation.expected_check_in_time ?? "13:00");
      setExpectedCheckOutTime(reservation.expected_check_out_time ?? "13:00");
    } else if (dormitoryContext.current) {
      setExpectedCheckInTime(dormitoryContext.current.arrivalTime);
      setExpectedCheckOutTime(dormitoryContext.current.departureTime);
    }
    setGuestType(
      reservation.guest_type && ["ESM", "SERVING", "CIVILIAN"].includes(reservation.guest_type)
        ? reservation.guest_type as OccupancyCategory
        : "ESM"
    );
    setPaymentMethod(
      reservation.payment_method?.toUpperCase() === "CHEQUE" ? "CHEQUE"
        : reservation.payment_method?.toUpperCase() === "UPI" ? "UPI" : "CASH"
    );
    setTransactionNumber(reservation.transaction_number?.trim() ?? "");
    setCashAmountReceived("");
    setChequeDate("");
    setInvoiceType(
      reservation.invoice_type === "CREDIT_MEMO" ? "CREDIT_MEMO" : "CASH_MEMO"
    );
    setInvoiceDate(reservation.invoice_date?.slice(0, 10) ?? "");

    const matchingOccupants = sourceReservations.filter((item) =>
      item.booking_id === reservation.booking_id &&
      (item.bed_id ?? null) === (reservation.bed_id ?? null)
    );
    const loadedOccupants = matchingOccupants.map((item) => ({
          ...emptyGuest(),
          rowKey: ++nextOccupantKey,
          relationship: normalizeRelationship(item.relationship ?? ""),
          name: item.guest_name?.trim() ?? "",
          mobile: item.mobile_number?.trim() ?? "",
          aadhaar: item.guest_aadhaar_last4 ?? "",
          age: item.age == null ? "" : String(item.age),
          gender: item.gender?.trim().toUpperCase() === "FEMALE" ? "FEMALE"
            : item.gender?.trim().toUpperCase() === "MALE" ? "MALE"
            : item.gender?.trim().toUpperCase() === "CHILD" ? "MALE"
            : "",
          email: item.guest_email?.trim() ?? "",
          address: item.guest_address?.trim() ?? "",
          occupancyCategory: ["ESM", "SERVING", "CIVILIAN"].includes(
            String(item.guest_category ?? "").toUpperCase(),
          )
            ? String(item.guest_category).toUpperCase() as OccupancyCategory
            : undefined,
          hasSavedDocument: Boolean(item.guest_has_document),
          roomId: item.room_id,
          bedId: item.bed_id ?? undefined,
        }));
    setOccupants(loadedOccupants.length ? loadedOccupants : [emptyGuest()]);
    setChildrenBelowTwelve(String(
      loadedOccupants.filter((guest) => Number(guest.age) < 12).length,
    ));
    void loadExistingBookingDocuments(reservation.booking_id);
  };

  const paymentIssues = new Set<string>();
  if (paymentMethod === "CASH") {
    const cash = Number(cashAmountReceived);
    if (!/^\d*(?:\.\d{0,2})?$/.test(cashAmountReceived) || !(cash > 0 && cash <= total)) paymentIssues.add("cash-received");
  } else if (paymentMethod !== "CREDIT_MEMO" && !transactionNumber.trim()) paymentIssues.add("transaction");
  if (paymentMethod === "CREDIT_MEMO" && creditAdvanceAmount !== "") {
    const advance = Number(creditAdvanceAmount);
    if (!/^\d+(?:\.\d{1,2})?$/.test(creditAdvanceAmount) || !(advance > 0 && advance < total)) paymentIssues.add("credit-advance-amount");
    if (creditAdvanceMethod !== "CASH" && !creditAdvanceReference.trim()) paymentIssues.add("credit-advance-reference");
  }
  if (paymentMethod === "CHEQUE" && !chequeDate) paymentIssues.add("cheque-date");

  const getBookingIssues = () => {
    const issues = new Set<string>();
    const requireField = (field: string, valid: unknown) => { if (!valid) issues.add(field); };
    requireField("room", !isRoomLocked);
    if (isVipPermissionRoom(selectedRoom)) requireField("room", vipPermission?.roomId === selectedRoom?.id);
    requireField("arrival", operation === "CURRENT" ? selectedDate === currentDate : selectedDate >= currentDate);
    requireField("departure", checkOutDate >= selectedDate && stayDays > 0);
    requireField("arrival-time", expectedCheckInTime);
    requireField("departure-time", expectedCheckOutTime);
    if (isRoomLocked) return issues;
    if (isBedBooking) requireField("hold", hold.ready);

    requireField("applicant-type", applicantType);
    requireField("service-number", isGovernmentApplicant || serviceNumber.trim());
    requireField("rank", isGovernmentApplicant || rank.trim());
    requireField("applicant-name", applicantName.trim());
    requireField("applicant-mobile", /^\d{10}$/.test(mobile));
    requireField("applicant-aadhaar", /^\d{12}$/.test(aadhaar));
    requireField("pincode", /^[1-9][0-9]{5}$/.test(applicantPincode));
    requireField("locality", applicantLocality.trim());
    requireField("district", applicantDistrict.trim());
    requireField("state", applicantState.trim());
    requireField("applicant-document", applicantDocument);
    const bedOccupants = bookedOccupants.filter((guest) => !guest.extraChild).length;
    requireField("capacity", bookedOccupants.length <= MAX_BOOKING_GUESTS && (isBedBooking || bedOccupants <= roomCapacity));
    requireField("one-guest", !isRoomBooking || bedOccupants > 0);

    const assignedBeds = new Set<string>();
    const countsByRoom = new Map<string, number>();
    const guestsToValidate = isRoomBooking && bedOccupants === 0 ? [occupants[0], ...bookedOccupants] : bookedOccupants;
    for (const [index, guest] of guestsToValidate.entries()) {
      if (!guest) continue;
      const field = (name: string) => `guest-${guest.rowKey}-${name}`;
      const age = Number(guest.age);
      requireField(field("name"), guest.name.trim());
      requireField(field("gender"), guest.gender);
      requireField(field("relationship"), guest.relationship && (guest.extraChild ||
        relationshipAvailable(occupants, guest.relationship, occupants.indexOf(guest))));
      requireField(field("mobile"), /^\d{10}$/.test(guest.mobile));
      requireField(field("aadhaar"), /^\d{12}$/.test(guest.aadhaar));
      requireField(field("document"), guest.document);
      requireField(field("age"), guest.age != null && guest.age !== "" && Number.isInteger(age) && age >= 0 && age <= (guest.extraChild ? 11 : 130));
      if (!isBedBooking) continue;

      const room = occupantRooms[index];
      requireField(field("room"), room);
      requireField(field("bed"), room && guest.bedId && !assignedBeds.has(guest.bedId) &&
        bedsByRoom?.[room.id]?.some((bed) => bed.id === guest.bedId &&
          bookingBedStatus(bed, isBookingOperation) === "AVAILABLE"));
      requireField(field("category"), Number.isFinite(bedRates[index]) && bedRates[index] > 0);
      if (guest.bedId) assignedBeds.add(guest.bedId);
      if (room) {
        const count = (countsByRoom.get(room.id) ?? 0) + 1;
        requireField(field("room"), count <= roomGuestCapacity(room, false));
        countsByRoom.set(room.id, count);
      }
    }
    for (const issue of paymentIssues) issues.add(issue);
    requireField("amount", Number.isFinite(total) && total > 0);
    return issues;
  };

  const dmIssues = isDormitoryBooking ? getBookingIssues() : null;
  const bookingIssues = showBookingIssues && isBookingOperation ? dmIssues ?? getBookingIssues() : null;
  const applicationReason = !dmIssues ? "" : busy ? "Saving booking…"
    : hold.message || (isRoomLocked ? "Select a dormitory and bed."
    : hold.count !== occupants.length ? "Select one bed per guest."
    : !ratesReady ? "Check the room and configured tariff for every guest."
    : dmIssues.has("capacity") ? "Check the bed capacity."
    : [...dmIssues].some(k => !paymentIssues.has(k) && !k.startsWith("guest-"))
      ? "Complete the applicant, stay and ID details."
    : [...dmIssues].some(k => k.startsWith("guest-")) ? "Complete guest details and ID documents."
    : "");
  const invoiceReason = applicationReason || (dmIssues && paymentIssues.size
    ? "Enter valid payment details." : "");
  const stayReason = isDormitoryBooking && !dormitoryAction && occupants.some(row => row.bedId || hasGuestDetails(row))
    ? "Finish or cancel this booking before opening a stay." : "";
  const invalid = (field: string) => bookingIssues?.has(field) || undefined;

  const saveApplicantDraft = async () => {
    if (applicantLocked || !isBookingOperation || busy) return;
    if (
      (!isGovernmentApplicant && (!serviceNumber.trim() || !rank.trim())) ||
      !applicantName.trim() ||
      !/^\d{10}$/.test(mobile) ||
      !/^\d{12}$/.test(aadhaar) ||
      !/^[1-9][0-9]{5}$/.test(applicantPincode) ||
      !applicantLocality.trim() ||
      !applicantDistrict.trim() ||
      !applicantState.trim() ||
      !applicantDocument
    ) {
      setShowBookingIssues(true);
      setMessage("Complete all mandatory Applicant Details and upload the applicant ID document.");
      bookingValidationDialog.current?.showModal();
      return;
    }

    setBusy(true);
    try {
      const form = new FormData();
      form.append("applicant_profile", JSON.stringify({
        applicant_type: applicantType,
        service_number: isGovernmentApplicant ? "" : serviceNumber,
        rank: isGovernmentApplicant ? "" : rank,
        full_name: applicantName,
        mobile_number: mobile,
        aadhaar_number: aadhaar,
        email,
        address: applicantAddress,
        structured_address: {
          pincode: applicantPincode,
          locality: applicantLocality,
          taluka: applicantTaluka,
          district: applicantDistrict,
          state: applicantState,
          postalRecordId,
        },
      }));
      form.append("document", applicantDocument);
      const response = await apiFetch(
        "http://localhost:5000/api/bookings/family-profiles/applicant-draft",
        { method: "POST", body: form },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Unable to save applicant draft.");
      setLoadedProfileNumber("");
      setMessage("Applicant details saved as draft.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to save applicant draft.");
    } finally {
      setBusy(false);
    }
  };

  const submitBookingDetails = async () => {
    if (bookingSubmitting.current) return;
    if (getBookingIssues().size > 0) {
      setShowBookingIssues(true);
      bookingValidationDialog.current?.showModal();
      return;
    }
    const booking: BookingDraft = {
      category: categoryForRoom(selectedRoom!.category_name) as BookingDraft["category"],
      bookingType: operation === "CURRENT" ? "CURRENT" : "ADVANCE",
      serviceman: {
        number: isGovernmentApplicant ? "" : serviceNumber,
        rank: isGovernmentApplicant ? "" : rank,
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
      guests: bookedOccupants.map((guest) => ({
        ...guest,
        ...(guest.extraChild ? { gender: "CHILD", actualGender: guest.gender } : {}),
        ...(guest.relationship !== "SELF" && !guest.relationshipProofType
          ? { relationshipProofType: "AADHAAR CARD", relationshipProofNumber: guest.aadhaar } : {}),
      })),
      checkIn: `${selectedDate}T${expectedCheckInTime}`,
      checkOut: `${checkOutDate}T${expectedCheckOutTime}`,
    };
    const details: DirectBookingDetails = {
      roomType: isBedRoom(selectedRoom!) ? "BED" : "ROOM",
      roomId: selectedRoom!.id,
      bedIds: isBedBooking ? Object.fromEntries(occupants.map((guest, index) => [index, guest.bedId!])) : {},
      guestType,
      ...(isBedBooking ? {
        bedHoldId: hold.holdId,
        guestTypesByIndex: occupantCategories,
        roomIdsByIndex: occupantRooms.map((room) => room!.id),
      } : {}),
      paymentMethod,
      cashAmountReceived: paymentMethod === "CASH" ? Number(cashAmountReceived) : undefined,
      creditAdvanceMethod: paymentMethod === "CREDIT_MEMO" && creditAdvanceAmount ? creditAdvanceMethod : undefined,
      creditAdvanceAmount: paymentMethod === "CREDIT_MEMO" && creditAdvanceAmount ? Number(creditAdvanceAmount) : undefined,
      creditAdvanceReference: creditAdvanceReference.trim(),
      chequeDate: paymentMethod === "CHEQUE" ? chequeDate : undefined,
      invoiceType,
      invoiceDate: invoiceDate || currentDate,
      paymentReceived: true,
      permissionTakenFrom: isVipPermissionRoom(selectedRoom) && vipPermission?.roomId === selectedRoom?.id
        ? vipPermission?.authority : undefined,
      transactionNumber,
      roomCategory: occupantRooms[0]?.category_name ?? selectedRoom!.category_name,
    };
    const acceptedConflictForBooking = currentAcceptedRoomTimeConflict &&
      currentAcceptedRoomTimeConflict.room.id === selectedRoom?.id
      ? currentAcceptedRoomTimeConflict
      : null;
    bookingSubmitting.current = true;
    setBusy(true);
    try {
      const result = await onDirectContinue(booking, details);
      if (result === false) {
        if (isBedBooking) setInventoryRevision((revision) => revision + 1);
        return;
      }
      if (result === true) return;
      startRoomBooking();
      setMessage("Booking completed successfully.");
      if (acceptedConflictForBooking) {
        setBookingTurnoverNotice({ ...acceptedConflictForBooking });
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Booking failed.");
    } finally {
      bookingSubmitting.current = false;
      setBusy(false);
    }
  };

  const performCheckIn = async (
    preCheckIn = false,
    reservationOverride?: Reservation,
  ) => {
    const reservation = reservationOverride ?? selectedReservation;
    if (!reservation || checkInSubmitting.current) return;
    if (reservation.check_in_status === "CHECKED_IN") {
      setMessage("This booking accommodation is already checked in.");
      return;
    }
    if (preCheckIn && !reservationOverride) { setPreCheckInDialogOpen(true); return; }
    const actualCheckInAt = preCheckIn ? `${preCheckInDate}T${preCheckInTime}:00` : undefined;
    checkInSubmitting.current = true;
    setBusy(true);
    try {
      const isRoomGroup = !reservation.bed_id;
      const response = await apiFetch(
        isRoomGroup ? "http://localhost:5000/api/check-ins/room" : "http://localhost:5000/api/check-ins",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isRoomGroup
              ? {
                  booking_id: reservation.booking_id,
                  room_id: reservation.room_id,
                  checked_in_by: user.id,
                  pre_check_in: preCheckIn,
                  actual_check_in_at: actualCheckInAt,
                  guest_ids: roomSelectedGuestIds,
                }
              : {
                  allotment_id: reservation.allotment_id,
                  booking_id: reservation.booking_id,
                  guest_id: reservation.guest_id,
                  room_id: reservation.room_id,
                  bed_id: reservation.bed_id,
                  checked_in_by: user.id,
                  pre_check_in: preCheckIn,
                  actual_check_in_at: actualCheckInAt,
                }
          ),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Check-in failed.");
      setReservations((current) =>
        current.filter((item) => isRoomGroup
          ? item.booking_id !== reservation.booking_id ||
            item.room_id !== reservation.room_id || Boolean(item.bed_id)
          : item.allotment_id !== reservation.allotment_id
        )
      );
      resetDependentState();
      setInventoryRevision((revision) => revision + 1);
      const actualCheckIn = (isRoomGroup ? data.checkIns?.[0] : data.checkIn)?.actual_check_in_at;
      const completionMessage = `${preCheckIn ? "Pre Check-in" : "Check-in"} completed successfully.${actualCheckIn ? ` Actual Check-in: ${formatActualCheckIn(actualCheckIn)} IST.` : ""}`;
      startRoomBooking();
      setMessage(completionMessage);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check-in failed.");
    } finally {
      checkInSubmitting.current = false;
      setBusy(false);
    }
  };

  const cancelSelectedBeds = async () => {
    if (!selectedReservation || dormitoryAction !== "CHECK_IN" || bulkCheckInBeds.length === 0 || busy) return;
    const selected = bulkCheckInBeds.map(id => reservations.find(item => item.allotment_id === id));
    if (selected.some(item => !item || item.booking_id !== selectedReservation.booking_id || !item.bed_id)) {
      setMessage("Select beds from the same booking to cancel.");
      return;
    }
    if (!window.confirm(`Cancel ${bulkCheckInBeds.length} selected bed${bulkCheckInBeds.length === 1 ? "" : "s"}?`)) return;

    setBusy(true);
    try {
      const response = await apiFetch("http://localhost:5000/api/check-ins/cancel-beds", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          booking_id: selectedReservation.booking_id,
          allotment_ids: bulkCheckInBeds,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Unable to cancel the selected beds.");
      startRoomBooking();
      setMessage(`${data.cancelled_bed_count ?? bulkCheckInBeds.length} bed(s) cancelled and released successfully.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to cancel the selected beds.");
    } finally {
      setBusy(false);
    }
  };

  const performBulkCheckIn = async (preCheckIn: boolean, actualCheckInAt?: string) => {
    if (checkInSubmitting.current || !selectedReservation || bulkCheckInBeds.length < 2) return;
    const selected = bulkCheckInBeds.map(id => reservations.find(item => item.allotment_id === id));
    if (selected.some(item => !item || item.booking_id !== selectedReservation.booking_id || !item.bed_id || item.action_ineligible || item.blocking_booking_reference || item.housekeeping_incomplete || (preCheckIn ? !item.pre_check_in_available : item.check_in_available === false))) {
      setMessage("All selected beds must belong to this booking and be eligible for the selected check-in.");
      return;
    }
    checkInSubmitting.current = true;
    setBusy(true);
    let completed = 0;
    try {
      for (const item of selected as Reservation[]) {
        const response = await apiFetch("http://localhost:5000/api/check-ins", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ allotment_id: item.allotment_id, booking_id: item.booking_id, guest_id: item.guest_id, room_id: item.room_id, bed_id: item.bed_id, checked_in_by: user.id, pre_check_in: preCheckIn, actual_check_in_at: actualCheckInAt }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || "Check-in failed.");
        completed += 1;
      }
      startRoomBooking();
      setMessage(`${completed} beds checked in successfully.`);
    } catch (error) {
      startRoomBooking();
      setMessage(`${completed} of ${selected.length} beds checked in. ${error instanceof Error ? error.message : "Check-in failed."} Review the refreshed bed statuses before retrying.`);
    } finally {
      setInventoryRevision(revision => revision + 1);
      checkInSubmitting.current = false;
      setBusy(false);
    }
  };

  const continueCheckInAfterAllotment = async () => {
    if (
      !canContinueCheckInAllotment ||
      !fallbackRoomAssignment?.booking_id ||
      !selectedRoom ||
      checkInSubmitting.current
    ) return;

    setBusy(true);
    setMessage("");
    try {
      const allotmentResponse = await apiFetch(
        "http://localhost:5000/api/allotments/lock",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            booking_id: fallbackRoomAssignment.booking_id,
            allotted_by: user.id,
            remarks: "Final room allotment completed from the check-in flow.",
          }),
        }
      );
      const allotmentData = await allotmentResponse.json();
      if (!allotmentResponse.ok) {
        throw new Error(allotmentData.message || "Unable to complete final room allotment.");
      }

      const response = await apiFetch(
        "http://localhost:5000/api/check-ins/eligible",
        { cache: "no-store" }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Unable to refresh check-in eligibility.");
      const eligibleReservations = Array.isArray(data)
        ? data as Reservation[]
        : Array.isArray(data.guests) ? data.guests as Reservation[] : [];
      const reservation = eligibleReservations.find((item) =>
        item.booking_id === fallbackRoomAssignment.booking_id &&
        item.room_id === selectedRoom.id &&
        !item.bed_id
      );
      if (!reservation) {
        throw new Error("Allotment completed, but this booking is not yet eligible for check-in.");
      }

      setReservations(eligibleReservations);
      setSelectedReservationId(reservation.allotment_id);
      await performCheckIn(false, reservation);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to complete check-in.");
    } finally {
      setBusy(false);
    }
  };

  const generateCheckoutBill = async (workflow: CheckoutFollowup) => {
    if (checkoutBillBusy) return;
    setCheckoutBillBusy(true);
    setCheckoutBillError("");
    try {
      const response = await apiFetch("http://localhost:5000/api/bills/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          booking_id: workflow.bookingId,
          guest_id: workflow.guestId,
          check_out_id: workflow.checkoutId,
          generated_by: user.id,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Check-out succeeded, but final bill generation failed.");
      }
      if (!data.bill) {
        throw new Error("Final bill generation completed without returning bill details.");
      }

      setCheckoutBill({ ...data.bill, ...data.details });
      setCheckoutBillRecovery(null);
      setInventoryRevision((revision) => revision + 1);
      await loadPendingHousekeeping();
    } catch (error) {
      console.error("Checkout bill generation failed:", error);
      setCheckoutBillRecovery(workflow);
      setCheckoutBillError(
        error instanceof Error
          ? error.message
          : "Unable to generate the final bill."
      );
    } finally {
      setCheckoutBillBusy(false);
    }
  };

  const continueCheckoutFollowup = async () => {
    if (!checkoutFollowup || checkoutBillBusy) return;
    const workflow = checkoutFollowup;
    setCheckoutFollowup(null);

    if (!workflow.bookingComplete) {
      await loadPendingHousekeeping();
      setMessage(
        "Check-out and housekeeping step completed. The final bill will be available after the remaining guests check out."
      );
      return;
    }

    await generateCheckoutBill(workflow);
  };

  const performBulkCheckOut = async () => {
    if (!selectedReservation || checkOutSubmitting.current || bulkCheckOutBeds.length < 2) return;
    if (!allCheckoutSettlementsReady) { setMessage("Calculate and settle charges for every selected bed before checkout."); return; }
    const selected = bulkCheckOutBeds.map(id => reservations.find(item => item.allotment_id === id));
    if (selected.some(item => !item || item.booking_id !== selectedReservation.booking_id || !item.bed_id || item.action_ineligible || (item.is_late_checkout && !item.delayed_checkout_estimate))) {
      setMessage("All selected beds must be occupied and eligible for checkout in the same booking.");
      return;
    }
    const needsDecision = (selected as Reservation[]).some(item => (needsCheckoutRefundDecision(item) || item.is_early_checkout || item.has_prior_early_checkout) && !item.has_approved_refund_memo);
    if (needsDecision && refundChoice !== "NO") {
      setMessage(refundChoice === "YES" ? "Process the booking refund before bulk checkout." : "Choose No refund or process the booking refund before bulk checkout.");
      if (refundChoice === "YES") setProcessingRefund(true);
      return;
    }
    checkOutSubmitting.current = true;
    setBusy(true);
    setCheckoutBill(null);
    setCheckoutBillRecovery(null);
    setCheckoutBillError("");
    let completed = 0;
    const completedBeds: string[] = [];
    try {
      for (const item of selected as Reservation[]) {
        let key = bulkCheckoutKeys.current.get(item.allotment_id);
        if (!key) { key = crypto.randomUUID(); bulkCheckoutKeys.current.set(item.allotment_id, key); }
        const response = await apiFetch("http://localhost:5000/api/check-outs", {
          method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
          body: JSON.stringify({ booking_id: item.booking_id, guest_id: item.guest_id, allotment_id: item.allotment_id, checked_out_by: user.id, checkout_type: checkoutTypeFor(item), skip_refund: needsDecision && refundChoice === "NO", remarks: "Receptionist dashboard check-out." }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || "Check-out failed.");
        completed += 1;
        completedBeds.push(`Bed ${item.bed_number} (${item.booking_reference})`);
        const record = data.checkout as { id?: string } | undefined;
        const housekeepingCycleId = typeof data.housekeeping_cycle?.id === "string" ? data.housekeeping_cycle.id : null;
        const workflow = record?.id ? { checkoutId: record.id, housekeepingCycleId, bookingId: item.booking_id, guestId: item.guest_id, bookingComplete: data.booking_complete === true, bookingReference: item.booking_reference, roomLabel: `Room ${item.room_number} · Bed ${item.bed_number}` } : null;
        if (housekeepingCycleId && workflow) { setCheckoutFollowup(workflow); if (completed < selected.length) throw new Error("Complete the housekeeping step before continuing."); }
        else if (workflow?.bookingComplete) void generateCheckoutBill(workflow);
        else if (data.booking_complete && !record?.id) throw new Error("Final bill is pending because the checkout record was not returned.");
      }
      startRoomBooking();
      setMessage(`${completed} beds checked out successfully.`);
    } catch (error) {
      startRoomBooking();
      const remaining = (selected as Reservation[]).slice(completed).map(item => `Bed ${item.bed_number} (${item.booking_reference})`);
      setMessage(`Confirmed: ${completedBeds.join(", ") || "none"}. Not confirmed: ${remaining.join(", ") || "none"}. ${error instanceof Error ? error.message : "Check-out failed."} Verify refreshed statuses before retrying.`);
    } finally {
      setInventoryRevision(revision => revision + 1);
      checkOutSubmitting.current = false;
      setBusy(false);
    }
  };

  const performCheckOut = async () => {
    if (!selectedReservation || checkOutSubmitting.current) return;
    if (!allCheckoutSettlementsReady) {
      setMessage("Calculate and collect the outstanding checkout payment before completing checkout.");
      return;
    }
    if (needsRefundChoice && refundChoice !== "NO") {
      if (refundChoice === "YES") setProcessingRefund(true);
      else setMessage("Choose No refund or Process refund in the Check-out Estimate.");
      return;
    }
    checkOutSubmitting.current = true;
    setBusy(true);
    setCheckoutBill(null);
    setCheckoutBillRecovery(null);
    setCheckoutBillError("");
    try {
      const isRoomGroup = !selectedReservation.bed_id;
      const skipRefund = needsRefundChoice && refundChoice === "NO";
      if (!checkOutRequestKey.current) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
        checkOutRequestKey.current = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      }
      const response = await apiFetch(
        isRoomGroup
          ? "http://localhost:5000/api/check-outs/room"
          : "http://localhost:5000/api/check-outs",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": checkOutRequestKey.current,
          },
          body: JSON.stringify(
            isRoomGroup
              ? {
                  booking_id: selectedReservation.booking_id,
                  room_id: selectedReservation.room_id,
                  checked_out_by: user.id,
                  checkout_type: checkoutType,
                  guest_ids: roomSelectedGuestIds,
                  additional_person_count: 0,
                  other_relation_count: 0,
                  skip_refund: skipRefund,
                  remarks: "Receptionist dashboard check-out.",
                }
              : {
                  booking_id: selectedReservation.booking_id,
                  guest_id: selectedReservation.guest_id,
                  allotment_id: selectedReservation.allotment_id,
                  checked_out_by: user.id,
                  checkout_type: checkoutType,
                  additional_person_count: 0,
                  other_relation_count: 0,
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
      const checkoutRecords = Array.isArray(data.checkouts) ? data.checkouts as Array<{
        id: string;
        guest_id: string;
      }> : [];
      const checkoutRecord = checkoutRecords.find((item) => item.guest_id === selectedReservation.guest_id)
        ?? data.checkout as { id?: string; guest_id?: string } | undefined;
      const bookingComplete = data.booking_complete === true;
      const housekeepingCycleId = typeof data.housekeeping_cycle?.id === "string"
        ? data.housekeeping_cycle.id : null;
      const checkoutWorkflow = checkoutRecord?.id ? {
          checkoutId: checkoutRecord.id,
          housekeepingCycleId,
          bookingId: selectedReservation.booking_id,
          guestId: selectedReservation.guest_id,
          bookingComplete,
          bookingReference: selectedReservation.booking_reference,
          roomLabel: isRoomGroup
            ? `Room ${selectedReservation.room_number}`
            : `Room ${selectedReservation.room_number} · Bed ${selectedReservation.bed_number}`,
        } : null;
      if (checkoutWorkflow && housekeepingCycleId) {
        setCheckoutFollowup(checkoutWorkflow);
      } else if (checkoutWorkflow && bookingComplete) {
        void generateCheckoutBill(checkoutWorkflow);
      }
      startRoomBooking();
      checkOutRequestKey.current = "";
      setInventoryRevision((revision) => revision + 1);
      setMessage(
        <>
          {isRoomGroup ? selectedReservation.room_number : `Bed ${selectedReservation.bed_number}`} checked out successfully.
          {housekeepingCycleId && " Assign housekeeping before continuing."}
          {bookingComplete && !checkoutRecord?.id &&
            " The final bill is pending because the checkout record was not returned."}
          {bookingComplete && checkoutRecord?.id && !housekeepingCycleId &&
            " Final bill is being prepared."}
          <CheckoutEmailStatus key={selectedReservation.booking_id} bookingId={selectedReservation.booking_id} initialStatus={data.email_status} />
        </>
      );
    } catch (error) {
      try {
        const reconcile = await apiFetch(
          "http://localhost:5000/api/check-outs/eligible",
          { cache: "no-store" }
        );
        const reconcileData = await reconcile.json();
        const eligible = Array.isArray(reconcileData)
          ? reconcileData as Reservation[]
          : Array.isArray(reconcileData.guests) ? reconcileData.guests as Reservation[] : [];
        const stillEligible = eligible.some((item) =>
          item.booking_id === selectedReservation.booking_id &&
          item.allotment_id === selectedReservation.allotment_id
        );
        if (!reconcile.ok || stillEligible) throw error;
        startRoomBooking();
        checkOutRequestKey.current = "";
        await loadPendingHousekeeping();
        setMessage("Check-out was completed successfully. The accommodation availability has been refreshed.");
      } catch {
        setMessage(error instanceof Error ? error.message : "Check-out failed.");
      }
    } finally {
      checkOutSubmitting.current = false;
      setBusy(false);
    }
  };

  const cancel = () => {
    if (dormitoryAction) { startRoomBooking(); return; }
    setBookingTurnoverNotice(null);
    resetBookingFields();
    resetDependentState();
    if (showStayDetails) selectOperation("CURRENT");
  };

  const roomGroups = [
    { key: "AC", label: "AC Rooms" },
    { key: "VIP", label: "VIP Rooms" },
    { key: "NON_AC", label: "Non-AC Rooms" },
    { key: "FEMALE_DM", label: "Female DM" },
    { key: "MALE_DM_HALL", label: "Male DM / Hall" },
  ].filter((group) => bookingView === "ROOMS"
    ? ["AC", "VIP", "NON_AC"].includes(group.key)
    : ["FEMALE_DM", "MALE_DM_HALL"].includes(group.key)
  ).map((group) => ({
    ...group,
    rooms: selectableRooms
      .filter((room) => roomGroupKey(room) === group.key)
      .filter((room) =>
        !showStayDetails ||
        bookingView === "DORMITORY" ||
        stayReservations.some((item) => item.room_id === room.id)
      )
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
  const roomGroupPicker = (
    <div className="receptionist-room-groups">
      {roomGroups.map((group) => {
        const selectedInGroup =
          selectedRoom &&
          roomGroupKey(selectedRoom) === group.key;
        return (
          <div className="receptionist-room-picker" key={group.key} ref={openRoomGroup === group.key ? activeRoomPicker : undefined}>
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
                : bookingView === "DORMITORY" ? "Select dormitory" : "Select room"}
            </button>
            {openRoomGroup === group.key && (
              <div className="receptionist-room-options" role="listbox">
                {group.rooms.map((room) => {
                  const status = bookingRoomStatus(room, isBookingOperation);
                  const checkoutOverdue = !isBedRoom(room) && roomCheckoutOverdue(room);
                  const isDmHallRoom =
                    group.key === "FEMALE_DM" ||
                    group.key === "MALE_DM_HALL";
                  const roomBeds = isDmHallRoom ? bedsByRoom?.[room.id] ?? [] : [];
                  const roomOccupancy = isDmHallRoom ? summarizeBeds(roomBeds) : null;
                  const totalBedCapacity =
                    room.room_capacity ??
                    room.bed_capacity ??
                    room.total_beds ??
                    roomOccupancy?.total ??
                    0;
                  const roomOccupancyPercent = roomOccupancy && totalBedCapacity > 0
                    ? Math.min(100, ((roomOccupancy.reserved + roomOccupancy.occupied) / totalBedCapacity) * 100)
                    : 0;
                  const showRoomDetails = !isBedRoom(room) && (hasReservationStatus(status) ||
                    (status === "AVAILABLE" && Boolean(room.departing_assignments?.length)));
                  const roomDisabled =
                    ["STORE", "MAINTENANCE", "OUT_OF_SERVICE"].includes(status) ||
                    (isBookingOperation && status === "AVAILABLE" &&
                      room.can_book === false);
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-selected={room.id === selectedRoomId}
                      className={`${statusClass(status)}${checkoutOverdue ? " checkout-overdue" : ""}`}
                      aria-label={`${room.room_number}: ${roomStatusLabel(status)}${checkoutOverdue ? ", CHECKOUT OVERDUE" : ""}`}
                      title={checkoutOverdue ? `${room.room_number} · CHECKOUT OVERDUE` : undefined}
                      style={isDmHallRoom ? {
                        background: `linear-gradient(to right, #fca5a5 ${roomOccupancyPercent}%, #fff ${roomOccupancyPercent}%)`,
                        color: "#263327",
                      } : undefined}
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
                        {roomStatusLabel(status)}
                        {!showStayDetails && ` · Capacity ${room.room_capacity ??
                          room.bed_capacity ??
                          room.total_beds}`}
                        {(group.key === "FEMALE_DM" ||
                          group.key === "MALE_DM_HALL") &&
                          ` · ${roomGender(room)}`}
                      </span>
                      {checkoutOverdue && <small className="room-checkout-overdue-label">CHECKOUT OVERDUE</small>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
  const selectedBeds = new Map(occupants.flatMap((guest, i) =>
    guest.bedId ? [[guest.bedId, i + 1] as const] : []));
  const selectedHere = isDormitoryBooking
    ? displayedBeds.filter(bed => selectedBeds.has(bed.id) &&
      bookingBedStatus(bed, isBookingOperation) === "AVAILABLE").length : 0;
  const occupancyPercent = dormitorySummary?.total
    ? (dormitorySummary.occupied / dormitorySummary.total) * 100 : 0;
  const stayDuration = Number.isFinite(stayDays) ? `${stayDays} Day${stayDays === 1 ? "" : "s"}` : "—";
  const dormitoryOverview = bookingView === "DORMITORY" ? (
    showStayDetails ? (
      <section className="receptionist-dormitory-controls-content receptionist-dormitory-stay-bed-panel" aria-label={isCheckOut ? "Occupied dormitory beds" : "Reserved dormitory beds"}>
        <div className="receptionist-dormitory-stay-bed-heading">
          <div>
            <strong>{isCheckOut ? "Occupied DM / Hall Beds" : "Reserved DM / Hall Beds"}</strong>
            <span>{dormitoryStayBedReservations.length} beds</span>
          </div>
          {isCheckOut && (
            <div className="receptionist-dormitory-bed-filters" role="group" aria-label="Checkout bed filter">
              <button
                type="button"
                className={checkoutBedFilter === "DUE_TODAY" ? "active" : ""}
                aria-pressed={checkoutBedFilter === "DUE_TODAY"}
                onClick={() => {
                  if (checkoutBedFilter === "DUE_TODAY") return;
                  setCheckoutBedFilter("DUE_TODAY");
                  resetBookingFields();
                  resetDependentState();
                }}
              >
                Due Today
              </button>
              <button
                type="button"
                className={checkoutBedFilter === "ALL_OCCUPIED" ? "active" : ""}
                aria-pressed={checkoutBedFilter === "ALL_OCCUPIED"}
                onClick={() => {
                  if (checkoutBedFilter === "ALL_OCCUPIED") return;
                  setCheckoutBedFilter("ALL_OCCUPIED");
                  resetBookingFields();
                  resetDependentState();
                }}
              >
                All Occupied
              </button>
            </div>
          )}
        </div>
        <div className="receptionist-dormitory-stay-bed-grid" role="group" aria-label={isCheckOut ? "Occupied beds" : "Reserved beds"}>
          {dormitoryStayBedReservations.map((reservation) => {
            const selected =
              selectedReservation?.allotment_id === reservation.allotment_id ||
              (selectedRoomId === reservation.room_id && selectedDetailsBedId === reservation.bed_id);
            return (
              <button
                type="button"
                key={reservation.allotment_id}
                data-testid="dormitory-stay-bed"
                aria-label={`${isCheckOut ? "Occupied" : "Reserved"} ${reservation.room_number}, bed ${reservation.bed_number}`}
                aria-pressed={selected}
                className={`receptionist-dormitory-stay-bed-card${selected ? " selected" : ""}`}
                disabled={busy || Boolean(resumeBookingId)}
                onClick={() => selectDormitoryStayBed(reservation)}
              >
                <strong>{reservation.room_number}</strong>
                <span>Bed {reservation.bed_number}</span>
              </button>
            );
          })}
          {dormitoryStayBedReservations.length === 0 && (
            <p className="receptionist-dormitory-stay-beds-empty">
              {isCheckOut
                ? checkoutBedFilter === "DUE_TODAY"
                  ? "No occupied beds are due for checkout today."
                  : "No occupied DM / Hall beds are available for checkout."
                : "No reserved DM / Hall beds match the selected arrival date."}
            </p>
          )}
        </div>
      </section>
    ) : (
    <div className="receptionist-dormitory-controls-content">
      <section className="receptionist-dormitory-bed-layout" aria-label="Dormitory bed layout">
        <div className="receptionist-dormitory-beds-heading">
          <strong>Bed Layout{isDormitoryBooking && selectedRoom && ` – ${selectedRoom.room_number} (${displayedBeds.length} Beds)`}</strong>
          {isDormitoryBooking ? (
            <span>Stay: {formatDateDisplay(selectedDate)} to {formatDateDisplay(checkOutDate)} ({stayDuration})</span>
          ) : <span>{selectedRoom ? `${displayedBeds.length} beds` : "Select a dormitory"}</span>}
        </div>
        {selectedRoom ? (
          <div className="receptionist-dormitory-bed-grid" role="listbox" aria-label="Beds" aria-multiselectable={isDormitoryBooking}>
            {displayedBeds.map((bed) => {
              const status = bookingBedStatus(bed, isBookingOperation);
              const checkoutOverdue = isCheckoutOverdue(bed, checkoutAlertNow);
              const guestNumber = selectedBeds.get(bed.id);
              const selected = isDormitoryBooking ? Boolean(guestNumber) && status === "AVAILABLE" : bed.id === selectedDetailsBedId;
              const unavailable = isBookingOperation && status !== "AVAILABLE" &&
                !["OCCUPIED", "RESERVED", "BOOKED", "PENDING_APPROVAL"].includes(status);
              const label = roomStatusLabel(status);
              const statusText = selected && isDormitoryBooking ? `Guest ${guestNumber}`
                : unavailable && label === "Available" ? "Blocked" : label;
              const showDetails = (event: React.MouseEvent<HTMLButtonElement> | React.FocusEvent<HTMLButtonElement>) => {
                showHoverDetails(event, status, selectedRoom, bed);
              };
              return (
                <button
                  type="button"
                  key={bed.id}
                  role="option"
                  className={`receptionist-dormitory-bed-card ${statusClass(status)}${selected ? " selected" : ""}${checkoutOverdue ? " checkout-overdue" : ""}`}
                  aria-selected={selected}
                  aria-disabled={unavailable}
                  disabled={busy || Boolean(resumeBookingId)}
                  onMouseEnter={showDetails}
                  onFocus={showDetails}
                  onMouseLeave={() => setHoverDetails(null)}
                  onBlur={() => setHoverDetails(null)}
                  onClick={() => {
                    if (!unavailable) selectBed(bed.id);
                  }}
                >
                  <strong>Bed {bed.bed_number}</strong>
                  <small title={statusText}>{checkoutOverdue ? "CHECKOUT OVERDUE" : statusText}</small>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="receptionist-dormitory-empty">Choose Female DM or Male DM / Hall.</p>
        )}
        {isDormitoryBooking && (
          <div className="receptionist-dm-bed-summary" aria-live="polite">
            <strong>Selected Beds: {selectedBeds.size}</strong>
            <span>Guests: {occupants.length}</span>
            <span>Stay: {stayDuration}</span>
            <span>Rent/Day: {showRent(rate)}</span>
            <strong>Total: {showRent(total)}</strong>
          </div>
        )}
      </section>
      <section className="receptionist-dormitory-overview-card" aria-label="Dormitory occupancy and selected bed">
        <div className="receptionist-dormitory-capacity-heading">
          <strong>{selectedRoom?.room_number ?? "Occupancy Overview"}</strong>
          {!isDormitoryBooking && <span>{dormitorySummary?.total ?? 0} total beds</span>}
        </div>
        {dormitorySummary ? (
          <>
            <div className="receptionist-dormitory-counts">
              {isDormitoryBooking && <span>Total Beds <strong>{dormitorySummary.total}</strong></span>}
              <span><i className="available" />Available <strong>{dormitorySummary.available - selectedHere}</strong></span>
              {selectedHere > 0 && <span><i className="selected" />Selected <strong>{selectedHere}</strong></span>}
              <span><i className="reserved" />Reserved <strong>{dormitorySummary.reserved}</strong></span>
              <span><i className="occupied" />Occupied <strong>{dormitorySummary.occupied}</strong></span>
              {dormitorySummary.blocked > 0 && <span><i className="blocked" />Blocked <strong>{dormitorySummary.blocked}</strong></span>}
            </div>
            {isDormitoryBooking && <div className="receptionist-dm-occupancy">Occupancy <span>{Math.round(occupancyPercent)}%</span></div>}
            <div className="receptionist-dormitory-bar" aria-label={`${dormitorySummary.occupied} occupied of ${dormitorySummary.total}`}>
              <i style={{ width: `${occupancyPercent}%` }} />
            </div>
          </>
        ) : (
          <div className="receptionist-dormitory-availability-message" role="status">
            {showStayDetails
              ? "Availability is shown for the selected booking."
              : dormitorySummaryRooms.length > 0
              ? "Loading availability for the selected dates…"
              : "No dormitories configured."}
          </div>
        )}
        {!isDormitoryBooking && <div className={`receptionist-dormitory-selected-bed${selectedDetailsBed ? " active" : ""}`}>
          {selectedDetailsBed ? (
            <>
              <strong>Selected Bed</strong>
              <div className="receptionist-dormitory-bed-details">
                <span><small>Bed & status</small><b>Bed {selectedDetailsBed.bed_number} · {roomStatusLabel(selectedDetailsBed.bed_status)}</b></span>
              </div>
            </>
          ) : (
            <span>Select a bed to view rent and stay details.</span>
          )}
        </div>}
      </section>
    </div>
    )
  ) : null;
  const paymentPanel = (
    <aside className="receptionist-payment-panel">
      <h2>Payment &amp; Amount</h2>
      <div className="receptionist-payment-summary" aria-invalid={invalid("amount")}>
        <div><span>{isDormitoryBooking ? "Total Bed Rent / Day" : "Room Rent / Day"}</span><strong>{showRent(rate)}</strong></div>
        <div><span>Stay Days</span><strong>{stayDays}</strong></div>
        <div><span>Total Rent</span><strong>{showRent(total)}</strong></div>
      </div>

          <label>
            Payment Method
            <select value={paymentMethod} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => {
              const nextPaymentMethod = event.target.value as typeof paymentMethod;
              setPaymentMethod(nextPaymentMethod);
              if (nextPaymentMethod === "CREDIT_MEMO") setInvoiceType("CREDIT_MEMO");
              setTransactionNumber("");
              setChequeDate("");
            }}>
              <option value="CASH">Cash</option><option value="UPI">UPI</option><option value="CHEQUE">Cheque</option>
              <option value="CREDIT_MEMO">Credit</option>
            </select>
          </label>
          {paymentMethod === "CREDIT_MEMO" ? (
            <>
              <label>Amount Paid Now (optional)
                <input type="number" min="0" step="0.01" max={Number.isFinite(total) ? total : undefined} value={creditAdvanceAmount}
                  aria-invalid={invalid("credit-advance-amount")} disabled={isRoomLocked || !isBookingOperation}
                  onChange={event => setCreditAdvanceAmount(event.target.value)} />
              </label>
              {creditAdvanceAmount !== "" && <>
                <label>Payment Type
                  <select value={creditAdvanceMethod} disabled={isRoomLocked || !isBookingOperation} onChange={event => setCreditAdvanceMethod(event.target.value as typeof creditAdvanceMethod)}>
                    <option value="CASH">Cash</option><option value="UPI">UPI</option><option value="CHEQUE">Cheque</option>
                  </select>
                </label>
                {creditAdvanceMethod !== "CASH" && <label>{creditAdvanceMethod === "CHEQUE" ? "Cheque No." : "UPI Transaction No."}
                  <input value={creditAdvanceReference} aria-invalid={invalid("credit-advance-reference")} disabled={isRoomLocked || !isBookingOperation} onChange={event => setCreditAdvanceReference(event.target.value)} />
                </label>}
              </>}
              <div className="receptionist-summary-tile"><span>Credit Memo Balance</span><strong>₹{Math.max(0, total - (Number(creditAdvanceAmount) || 0)).toFixed(2)} outstanding</strong></div>
            </>
          ) : paymentMethod === "CASH" ? (
            <label>
              Amount Received *
              <input type="number" min="0.01" step="0.01" max={Number.isFinite(total) ? total : undefined} value={cashAmountReceived}
                aria-invalid={invalid("cash-received")} disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => setCashAmountReceived(event.target.value)} />
            </label>
          ) : (
            <label>
              {paymentMethod === "CHEQUE" ? "Cheque No. *" : "UPI Transaction No. *"}
              <input value={transactionNumber} aria-invalid={invalid("transaction")} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setTransactionNumber(event.target.value)} />
            </label>
          )}
          {paymentMethod === "CHEQUE" && <label>
            Cheque Date *
            <input type="date" value={chequeDate} aria-invalid={invalid("cheque-date")} disabled={isRoomLocked || !isBookingOperation}
              onChange={(event) => setChequeDate(event.target.value)} />
          </label>}
          <>
            <label>Invoice Type
              <select value={invoiceType} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setInvoiceType(event.target.value as typeof invoiceType)}>
                <option value="CASH_MEMO">Cash Memo</option><option value="CREDIT_MEMO">Credit Memo</option>
              </select>
            </label>
            <label>Invoice Date
              <input type="date" value={invoiceDate || currentDate} disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => setInvoiceDate(event.target.value)} />
            </label>
          </>
    </aside>
  );

  const dormitoryStayPaymentPanel =
    bookingView === "DORMITORY" && (showStayDetails || Boolean(dormitoryAction)) && selectedReservation ? (
      <aside className="receptionist-payment-panel receptionist-dormitory-stay-payment">
        <h2>{isCheckOut ? "Check-out Settlement" : "Payment & Amount"}</h2>
        <div className="receptionist-payment-summary">
          <div>
            <span>Booking Amount</span>
            <strong>{formatCheckoutMoney(selectedReservation.booking_total)}</strong>
          </div>
          <div>
            <span>Previously Received</span>
            <strong>{formatCheckoutMoney(selectedReservation.amount_paid)}</strong>
          </div>
          {isCheckOut && (
            <div>
              <span>Additional Charge</span>
              <strong>{missingLateRate
                ? "Rate required"
                : formatCheckoutMoney(checkoutEstimate?.amount ?? 0)}</strong>
            </div>
          )}
          <div>
            <span>{isCheckOut ? "Estimated Amount Due" : "Remaining Balance"}</span>
            <strong>{formatCheckoutMoney(isCheckOut
              ? estimatedCheckoutDue
              : selectedReservation.booking_total == null || selectedReservation.amount_paid == null
              ? null
              : Math.max(0, Number(selectedReservation.booking_total) - Number(selectedReservation.amount_paid)))}</strong>
          </div>
        </div>
        <div className="receptionist-dormitory-invoice-summary">
          <span>Payment: {selectedReservation.payment_method || "Not recorded"}</span>
          <span>Invoice amount: {formatCheckoutMoney(selectedReservation.invoice_amount)}</span>
          <span>Invoice: {selectedReservation.invoice_number
            ? `${selectedReservation.invoice_number} · ${selectedReservation.invoice_type ?? "Invoice"} · ${selectedReservation.invoice_date ? formatDateDisplay(selectedReservation.invoice_date.slice(0, 10)) : "Date not recorded"}`
            : "No invoice details returned"}</span>
        </div>
        {dormitoryAction === "CHECK_OUT" && (needsRefundChoice || bulkNeedsRefundChoice) && <label className="receptionist-settlement-refund">Refund
          <select value={refundChoice} disabled={busy} onChange={event => setRefundChoice(event.target.value as typeof refundChoice)}>
            <option value="">Select refund option</option><option value="NO">No refund</option><option value="YES">Process refund</option>
          </select>
        </label>}
        {dormitoryAction === "CHECK_OUT" && <div className="receptionist-bed-settlements">
          {bulkCheckOutBeds.map(id => {
            const item = reservations.find(reservation => reservation.allotment_id === id);
            return item ? <details key={id}>
              <summary>Bed {item.bed_number} · {item.booking_reference} · {bedSettlementReady[id] ? "settled" : "calculate charges"}</summary>
              <CheckoutSettlementStep request={{ booking_id: item.booking_id, allotment_id: item.allotment_id, checkout_type: checkoutTypeFor(item), additional_person_count: 0, other_relation_count: 0 }} receivedBy={user.id} onReadinessChange={bedSettlementCallbacks.get(id)!} />
            </details> : null;
          })}
        </div>}
      </aside>
    ) : null;

  const dormitoryStayWorkspace =
    bookingView === "DORMITORY" && (showStayDetails || showDmRefundWorkspace) ? (
      <section className="receptionist-static-workspace receptionist-check-in receptionist-dormitory-workspace receptionist-dormitory-stay-workspace">
        <div className="receptionist-applicant-panel">
          <h2>Applicant &amp; Booking Details</h2>
          {selectedReservation ? (
            <>
              <dl className="receptionist-dormitory-booking-details">
                <div><dt>Booking Reference</dt><dd>{selectedReservation.booking_reference}</dd></div>
                <div><dt>Booking ID</dt><dd>{selectedReservation.booking_id}</dd></div>
                <div><dt>Dormitory / Bed</dt><dd>{selectedReservation.room_number}{selectedReservation.bed_number == null ? "" : ` · Bed ${selectedReservation.bed_number}`}</dd></div>
                <div><dt>Applicant Type</dt><dd>{selectedReservation.applicant_type?.replace(/_/g, " ") || "Not available"}</dd></div>
                <div><dt>Service / Registration No.</dt><dd>{selectedReservation.service_number || "Not available"}</dd></div>
                <div><dt>Rank</dt><dd>{selectedReservation.rank || "Not available"}</dd></div>
                <div><dt>Full Name</dt><dd>{selectedReservation.booking_person_name || "Not available"}</dd></div>
                <div><dt>Mobile</dt><dd>{selectedReservation.booking_person_mobile || "Not available"}</dd></div>
                <div><dt>Aadhaar</dt><dd>{selectedReservation.aadhaar_last4 ? `**** ${selectedReservation.aadhaar_last4}` : "Not available"}</dd></div>
                <div><dt>Email</dt><dd>{selectedReservation.email || "Not available"}</dd></div>
                <div><dt>Address</dt><dd>{applicantAddress || selectedReservation.booking_person_address || "Not available"}</dd></div>
                <div><dt>Occupancy Category</dt><dd>{selectedReservation.guest_type || guestType}</dd></div>
                <div><dt>Children Below 12</dt><dd>{childrenBelowTwelve}</dd></div>
                <div><dt>Booking Status</dt><dd>{selectedReservation.booking_status || "Not available"}</dd></div>
                <div><dt>Approval / Acceptance</dt><dd>{`${selectedReservation.approval_status || "Not available"} / ${selectedReservation.acceptance_status || "Not available"}`}</dd></div>
                <div><dt>Stay Status</dt><dd>{selectedReservation.check_in_status === "CHECKED_IN" ? "Occupied / checked in" : "Reserved / not checked in"}</dd></div>
                <div><dt>Expected Check-in</dt><dd>{formatScheduledDateTime(selectedReservation.check_in_date, selectedReservation.expected_check_in_time)}</dd></div>
                <div><dt>Expected Check-out</dt><dd>{formatScheduledDateTime(selectedReservation.expected_check_out_date, selectedReservation.expected_check_out_time ?? undefined)}</dd></div>
                {isCheckOut && <div><dt>Actual Check-in</dt><dd>{formatActualCheckIn(selectedReservation.actual_check_in_at)}</dd></div>}
                <div>
                  <dt>Applicant ID Document</dt>
                  <dd className="receptionist-dormitory-document-value">
                    {applicantDocument
                      ? <DocumentIconButton action="view" label="View saved applicant ID document" onClick={() => viewDocument(applicantDocument)} />
                      : selectedReservation.applicant_has_document ? "Saved document recorded; download incomplete" : "Not recorded"}
                  </dd>
                </div>
              </dl>
              {selectedBookingAllocations.length > 1 && (
                <div className="receptionist-dormitory-allocation-list">
                  <strong>Bookings and allocated beds</strong>
                  {selectedBookingAllocations.map((item) => (
                    <span key={item.allotment_id}>
                      {item.guest_name} · {item.room_number}{item.bed_number == null ? "" : ` · Bed ${item.bed_number}`}
                    </span>
                  ))}
                  <small>This action applies to the selected bed allocation only.</small>
                </div>
              )}
            </>
          ) : (
            <p className="receptionist-dormitory-stay-empty">
              Select an eligible reserved or occupied bed to load its saved booking details.
            </p>
          )}
        </div>
        {processingRefund && selectedReservation ? (
          <PreCheckoutRefundWorkflow
            booking={selectedReservation}
            userName={user.name}
            onBack={() => setProcessingRefund(false)}
            onMemoSaved={markRefundMemoSaved}
          />
        ) : <>
        <div className="receptionist-occupants-panel">
          <div className="receptionist-panel-heading">
            <h2>Guest / Occupant Details</h2>
            {selectedReservation && (
              <span>{selectedReservation.room_number}{selectedReservation.bed_number == null ? "" : ` · Bed ${selectedReservation.bed_number}`}</span>
            )}
          </div>
          {selectedReservation ? (
            <div className="receptionist-dormitory-guest-cards">
              {stayOccupants.map((item) => {
                const loadedGuest = occupants.find((guest) =>
                  guest.guestId === item.guest_id ||
                  (guest.name.trim() === item.guest_name.trim() &&
                    (guest.bedId ?? null) === (item.bed_id ?? null))
                );
                return (
                  <article className="receptionist-dormitory-guest-card" key={item.allotment_id}>
                    <dl>
                      <div><dt>Full Name</dt><dd>{item.guest_name}</dd></div>
                      <div><dt>Relationship</dt><dd>{item.relationship || "Not available"}</dd></div>
                      <div><dt>Age / Gender</dt><dd>{item.age ?? "Not available"} / {item.gender || "Not available"}</dd></div>
                      <div><dt>Aadhaar</dt><dd>{item.guest_aadhaar_last4 ? `**** ${item.guest_aadhaar_last4}` : "Not available"}</dd></div>
                      <div><dt>Mobile</dt><dd>{item.mobile_number || "Not available"}</dd></div>
                      <div><dt>Email</dt><dd>{item.guest_email || "Not available"}</dd></div>
                      <div><dt>Occupancy Category</dt><dd>{item.guest_category || selectedReservation.guest_type || "Not available"}</dd></div>
                      <div><dt>Bed Allocation</dt><dd>{item.room_number}{item.bed_number == null ? "" : ` · Bed ${item.bed_number}`}</dd></div>
                      {isCheckOut && <div><dt>Actual Check-in</dt><dd>{item.actual_check_in_at ? formatActualCheckIn(item.actual_check_in_at) : "Not available"}</dd></div>}
                      <div><dt>Address</dt><dd>{item.guest_address || "Not available"}</dd></div>
                      <div>
                        <dt>ID Document</dt>
                        <dd className="receptionist-dormitory-document-value">
                          {loadedGuest?.document
                            ? <DocumentIconButton action="view" label={`View saved ID for ${item.guest_name}`} onClick={() => viewDocument(loadedGuest.document ?? null)} />
                            : item.guest_has_document ? "Saved document recorded; download incomplete" : "Not recorded"}
                        </dd>
                      </div>
                    </dl>
                  </article>
                );
              })}
              {stayOccupants.length === 0 && (
                <p className="receptionist-dormitory-stay-empty">No occupant details were returned for this allocation.</p>
              )}
            </div>
          ) : (
            <p className="receptionist-dormitory-stay-empty">Guest details appear after a booking is selected.</p>
          )}
        </div>
        {isCheckOut && selectedReservation && (
          <aside className="receptionist-dormitory-stay-checkout-controls">
            <h2>Check-out Details</h2>
            <div>Check-out Type <strong>{selectedReservation.is_checkout_grace_period ? "Grace Period" : checkoutTypeLabels[checkoutType]}</strong></div>
            {needsRefundChoice && (
              <label>
                Refund
                <select value={refundChoice} disabled={busy} onChange={(event) => {
                  setRefundChoice(event.target.value as typeof refundChoice);
                  setMessage("");
                }}>
                  <option value="">Select refund option</option>
                  <option value="NO">No refund</option>
                  <option value="YES">Process refund</option>
                </select>
              </label>
            )}
            {isCheckOut && selectedReservation && (
              <>
                <CheckoutSettlementStep
                  request={{
                    booking_id: selectedReservation.booking_id,
                    ...(selectedReservation.bed_id
                      ? { allotment_id: selectedReservation.allotment_id }
                      : { room_id: selectedReservation.room_id }),
                    checkout_type: checkoutType,
                    additional_person_count: 0,
                    other_relation_count: 0,
                  }}
                  receivedBy={user.id}
                  onReadinessChange={setCheckoutSettlementReady}
                />
              </>
            )}
            <small className="receptionist-checkout-estimate-note">
              {missingLateRate
                ? "Set the hourly rate for this category in Customize Room and Rates."
                : `Expected check-out is ${selectedReservation?.expected_check_out_time?.slice(0, 5) ?? "13:00"} IST, with a ${selectedReservation?.checkout_grace_period_minutes ?? 20}-minute grace period.`}
            </small>
          </aside>
        )}
        </>}
      </section>
    ) : null;

  const dashboardStatus = (
      <section className="receptionist-static-status" aria-live="polite">
        {loading ? "Loading current data…" : hold.message || message || (showStayDetails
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
            ? `${selectedRoom.room_number} is ${roomStatusLabel(selectedRoom.room_status).toLowerCase()} for the selected dates. Select an available ${isDormitoryBooking ? "bed" : "room"}.`
            : isDormitoryBooking ? "Please select a dormitory to continue." : "Please select a room to continue."
          : isBookingOperation
          ? isDormitoryBooking ? "Bed selected. Complete the booking details." : "Room selected. Complete the booking details."
          : "Reservation selected. Review details and continue.")}
      </section>
  );

  return (
    <main className={`receptionist-static-dashboard${resumeBookingId && !resumeBookingActionsOnly ? " receptionist-dashboard-resuming" : ""}${(isBookingOperation || dormitoryAction || isRoomStayFlow) && (!resumeBookingId || resumeBookingActionsOnly) ? " receptionist-applicant-screen" : ""}${isRoomStayFlow ? " receptionist-room-stay-dashboard" : ""}${isDormitoryBooking ? " receptionist-dm-booking" : ""}`}>
      <header className="receptionist-static-header">
        <div>
          <span className="receptionist-static-eyebrow">Sainik Rest House</span>
          <h1>Receptionist Dashboard</h1>
        </div>
        <div className="receptionist-static-user">
          <div className="receptionist-more-options" ref={moreOptionsPicker}>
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
                <button type="button" onClick={(event) => openMoreOption(event, onLostAndFound)}>Lost &amp; Found</button>
                <button type="button" onClick={(event) => openMoreOption(event, onDailyReport)}>Reports</button>
                <button type="button" onClick={(event) => openMoreOption(event, onCreditMemoSettlement)}>Credit Memo Settlement</button>
                <button type="button" onClick={(event) => openMoreOption(event, onRefundLog)}>Refund Log</button>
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

      {resumeBookingId && !resumeBookingActionsOnly ? <ReceptionistBookingResume key={resumeBookingId} bookingId={resumeBookingId} requestKey={resumeBookingKey}
        userId={user.id} userName={user.name} onBack={onRecentBookings} onLoaded={setOperation}
        onConfirmed={startNewBooking} /> : <>
      <section className="receptionist-static-controls">
        <div className="receptionist-controls-top">
        <div className="receptionist-tab-grid">
          <nav className="receptionist-static-tabs" aria-label="Receptionist operations">
            {(["CURRENT", "ADVANCE"] as Operation[]).map((item) => (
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
          <nav className="receptionist-static-tabs receptionist-booking-view-tabs" aria-label="Accommodation view">
            {(["ROOMS", "DORMITORY"] as BookingView[]).map((item) => (
              <button
                type="button"
                key={item}
                className={bookingView === item ? "active" : ""}
                onClick={() => selectBookingView(item)}
              >
                {item === "ROOMS" ? "Rooms" : "DM"}
              </button>
            ))}
          </nav>
        </div>
        <div className="receptionist-controls-right">
        {isCheckIn && <div className="receptionist-date-mode">
          <button
            type="button"
            className={dateMode === "TODAY" ? "active" : ""}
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
            onClick={() => {
              setDateMode("SELECT");
              if (dateMode !== "SELECT") resetDependentState();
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
          <div className={`receptionist-scheduled-range${isCheckOut && bookingView === "ROOMS" ? " receptionist-room-checkout-range" : ""}`}>
            <div>
            <span>{isCheckOut || (!selectedReservation && fallbackRoomAssignment?.actual_check_in_at)
              ? "Actual Check-in" : "Expected Check-in"}</span>
              <strong>
              {isCheckOut || (!selectedReservation && fallbackRoomAssignment?.actual_check_in_at)
                ? formatActualCheckIn(selectedReservation?.actual_check_in_at ?? fallbackRoomAssignment?.actual_check_in_at)
                : formatScheduledDateTime(
                    selectedReservation?.check_in_date ?? fallbackRoomAssignment?.check_in_date,
                    selectedReservation?.expected_check_in_time ?? fallbackRoomAssignment?.expected_check_in_time
                  )}
              </strong>
            </div>
            <div>
              <span>Expected Check-out</span>
              <strong>
                {formatScheduledDateTime(
                selectedReservation?.expected_check_out_date ?? fallbackRoomAssignment?.expected_check_out_date,
                selectedReservation?.expected_check_out_time ?? fallbackRoomAssignment?.expected_check_out_time
                )}
              </strong>
            </div>
          </div>
        ) : (
          <ReceptionistDateTimePicker
            label="Expected Check-in"
            date={selectedDate}
            time={expectedCheckInTime}
            dateInvalid={invalid("arrival")}
            timeInvalid={invalid("arrival-time")}
            dateDisabled={operation === "CURRENT"}
            minDate={currentDate}
            onApply={(value, time) => {
              setBookingTurnoverNotice(null);
              if (expectedCheckOutTime === expectedCheckInTime) {
                setExpectedCheckOutTime(time);
              }
              setExpectedCheckInTime(time);
              if (value !== selectedDate) {
                setSelectedDate(value);
                if (value && checkOutDate < value) setCheckOutDate(addDays(value, 1));
                setRooms([]);
                resetDependentState();
              }
            }}
          />
        )}
        {(operation === "CURRENT" || operation === "ADVANCE") && (
          <ReceptionistDateTimePicker
            label="Expected Check-out"
            date={checkOutDate}
            time={expectedCheckOutTime}
            dateInvalid={invalid("departure")}
            timeInvalid={invalid("departure-time")}
            minDate={selectedDate}
            onApply={(value, time) => {
              setBookingTurnoverNotice(null);
              setExpectedCheckOutTime(time);
              if (value !== checkOutDate) {
                setCheckOutDate(value);
                setRooms([]);
                resetDependentState();
              }
            }}
          />
        )}
        </div>
        </div>
        {!isDormitoryBooking && (
          <div className={`receptionist-controls-bottom${bookingView === "DORMITORY" ? " receptionist-dormitory-controls" : bookingView === "ROOMS" ? " receptionist-room-controls" : ""}${isCheckOut && bookingView === "ROOMS" ? " receptionist-room-checkout-controls" : ""}`}>
            {bookingView === "DORMITORY" ? dormitoryOverview : (
              <>
            {bookingView === "ROOMS" ? (
              <div className="receptionist-room-card-grid" role="listbox" aria-label="Select a room">
                {roomGroups.flatMap((group) => group.rooms.map((room) => {
                  const status = bookingRoomStatus(room, isBookingOperation);
                  const checkoutOverdue = !isBedRoom(room) && roomCheckoutOverdue(room);
                  const showRoomDetails = !isBedRoom(room) && (hasReservationStatus(status) ||
                    (status === "AVAILABLE" && Boolean(room.departing_assignments?.length)));
                  const roomDisabled =
                    ["STORE", "MAINTENANCE", "OUT_OF_SERVICE"].includes(status) ||
                    (isBookingOperation && status === "AVAILABLE" &&
                      room.can_book === false);
                  const statusLabel = roomStatusLabel(status);
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-label={`${room.room_number}: ${statusLabel}${checkoutOverdue ? ", CHECKOUT OVERDUE" : ""}`}
                      aria-selected={room.id === selectedRoomId}
                      aria-disabled={roomDisabled}
                      className={`receptionist-room-card ${statusClass(status)}${checkoutOverdue ? " checkout-overdue" : ""}`}
                      key={room.id}
                      title={`${group.label} · ${room.room_number} · ${statusLabel}`}
                      onMouseEnter={(event) => {
                        if (showRoomDetails) showHoverDetails(event, status, room, null);
                      }}
                      onFocus={(event) => {
                        if (showRoomDetails) showHoverDetails(event, status, room, null);
                      }}
                      onMouseLeave={() => setHoverDetails(null)}
                      onBlur={() => setHoverDetails(null)}
                      onClick={() => {
                        if (!roomDisabled) selectRoom(room.id);
                      }}
                    >
                      <span className="receptionist-room-card-number">{room.room_number}</span>
                      {checkoutOverdue && <span className="receptionist-room-card-overdue-label">CHECKOUT OVERDUE</span>}
                    </button>
                  );
                }))}
              </div>
            ) : (
              roomGroupPicker
            )}
            {roomUsesBedSelection && (
              <div className="receptionist-bed-picker" ref={openRoomGroup === "BEDS" ? activeRoomPicker : undefined}>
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
            <div aria-invalid={invalid("room")} className={`receptionist-room-state ${selectedRoom ? `active ${statusClass(selectedDetailsBed
              ? bookingBedStatus(selectedDetailsBed, isBookingOperation)
              : bookingRoomStatus(selectedRoom, isBookingOperation))}` : ""}`}>
              <span>{selectedDetailsBed
                ? bookingBedStatus(selectedDetailsBed, isBookingOperation)
                : selectedRoom
                ? bookingRoomStatus(selectedRoom, isBookingOperation)
                : "NO ROOM SELECTED"}</span>
              <strong>{selectedRoom ? `${selectedRoom.room_number} · ${selectedRoom.category_name}` : "Select a room to continue"}</strong>
              {selectedRoom && isBookingOperation && <small>Capacity {roomCapacity} · ₹{Number.isFinite(total) ? total : 0}</small>}
            </div>
              </>
            )}
          </div>
        )}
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
                  <dt>{hoverDetails.bed ? "Booking ID" : "Booking Reference"}</dt>
                  <dd>{hoverAssignment.booking_reference}</dd>
                </div>
              )}
              <div>
                <dt>Guest</dt>
                <dd>
                  {hoverDetails.bed?.guest_name || hoverAssignment.booking_person_name ||
                    hoverAssignment.guest_name ||
                    (hoverDetails.bed && !hasBedOccupancyDetails ? "No active guest" : "Not available")}
                </dd>
              </div>
              {(!hoverDetails.bed || hasBedOccupancyDetails) && <div>
                <dt>Mobile</dt>
                <dd>
                  {hoverDetails.bed?.mobile_number || hoverAssignment.booking_person_mobile ||
                    hoverAssignment.mobile_number ||
                    "Not available"}
                </dd>
              </div>}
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
                {hoverDetails.bed && hasBedOccupancyDetails
                  ? <><dt>Payment Status</dt><dd>{hoverDetails.bed.payment_status || "Not available"}</dd></>
                  : hoverDetails.bed
                  ? <><dt>Occupancy</dt><dd>{hoverDetails.status === "AVAILABLE" ? "Vacant" : "No active guest"}</dd></>
                  : <><dt>Occupants</dt><dd>{hoverOccupants.join(", ") || "Not available"}</dd></>}
              </div>
              {(!hoverDetails.bed || hoverAssignment.check_in_date || hoverAssignment.actual_check_in_at) && <div>
                <dt>{hoverAssignment.actual_check_in_at ? "Actual Check-in" : "Expected Check-in"}</dt>
                <dd>
                  {hoverAssignment.actual_check_in_at
                    ? formatActualCheckIn(hoverAssignment.actual_check_in_at)
                    : formatScheduledDateTime(hoverAssignment.check_in_date, hoverAssignment.expected_check_in_time)}
                </dd>
              </div>}
              {(!hoverDetails.bed || hoverAssignment.expected_check_out_date) && <div className={showingDepartingGuest ? "receptionist-expected-checkout-highlight" : undefined}>
                <dt>Expected Check-out</dt>
                <dd>
                  {formatScheduledDateTime(
                    hoverAssignment.expected_check_out_date,
                    hoverAssignment.expected_check_out_time
                  )}
                </dd>
              </div>}
            </dl>
          </div>,
          document.body
        )}
      </section>

      {!isDormitoryBooking && dashboardStatus}

      {selectedRoom?.housekeeping_cycle &&
        selectedRoom.housekeeping_cycle.state !== "COMPLETED" && (
          <section className="receptionist-housekeeping-status" aria-live="polite">
            <div>
              <strong>Room cleaning {selectedRoom.housekeeping_cycle.state === "CLEANING" ? "in progress" : "awaiting assignment"}</strong>
              {selectedRoom.housekeeping_cycle.booking_reference && (
                <span>Checkout {selectedRoom.housekeeping_cycle.booking_reference}</span>
              )}
              {selectedRoom.housekeeping_cycle.assigned_at && (
                <span>Assigned {new Date(selectedRoom.housekeeping_cycle.assigned_at).toLocaleString()}</span>
              )}
              {selectedRoom.housekeeping_cycle.auto_available_at && (
                <>
                  <span>Automatic availability {new Date(selectedRoom.housekeeping_cycle.auto_available_at).toLocaleString()}</span>
                  <span>
                    {cleaningClockNow === 0
                      ? "Syncing remaining time…"
                      : Math.max(0, new Date(selectedRoom.housekeeping_cycle.auto_available_at).getTime() - cleaningClockNow) > 0
                        ? `Time remaining ${Math.floor(Math.max(0, new Date(selectedRoom.housekeeping_cycle.auto_available_at).getTime() - cleaningClockNow) / 60_000)} min`
                        : "Automatic availability is due; syncing with the server."}
                  </span>
                </>
              )}
            </div>
            {selectedRoom.housekeeping_cycle.state === "CLEANING" && (
              <button
                type="button"
                className="primary-action"
                disabled={housekeepingBusy}
                onClick={() => {
                  const cycle = selectedRoom.housekeeping_cycle;
                  if (cycle) void completeHousekeeping(cycle);
                }}
              >
                {housekeepingBusy ? "Saving…" : "Cleaning Done"}
              </button>
            )}
          </section>
        )}

      {showStayDetails || showDmRefundWorkspace ? (
        bookingView === "DORMITORY" ? dormitoryStayWorkspace : (
        <section className={`receptionist-static-workspace receptionist-check-in receptionist-room-stay-workspace${isCheckOut ? " receptionist-room-checkout-layout" : ""}`}>
          <div className="receptionist-applicant-panel">
            <h2>Applicant Details</h2>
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
                <div><dt>Applicant Type</dt><dd>{selectedReservation.applicant_type?.replace(/_/g, " ") || "Not available"}</dd></div>
                <div><dt>Service / Registration No.</dt><dd>{selectedReservation.service_number || "Not available"}</dd></div>
                <div><dt>Rank</dt><dd>{selectedReservation.rank || "Not available"}</dd></div>
                <div><dt>Occupancy Category</dt><dd>{selectedReservation.guest_type || "Not available"}</dd></div>
                <div><dt>Booking Status</dt><dd>{selectedReservation.booking_status || "Not available"}</dd></div>
                <div><dt>Approval / Acceptance</dt><dd>{`${selectedReservation.approval_status || "Not available"} / ${selectedReservation.acceptance_status || "Not available"}`}</dd></div>
                {isCheckIn && <div><dt>Expected Check-in</dt><dd>{formatScheduledDateTime(selectedReservation.check_in_date, selectedReservation.expected_check_in_time)}</dd></div>}
                <div><dt>Expected Check-out</dt><dd>{formatScheduledDateTime(selectedReservation.expected_check_out_date, selectedReservation.expected_check_out_time ?? undefined)}</dd></div>
                {selectedReservation.booking_person_address && (
                  <div><dt>Address</dt><dd>{selectedReservation.booking_person_address}</dd></div>
                )}
              </dl>
            )}
            {!selectedReservation && stayChoices.length === 0 && fallbackRoomAssignment && (
              <dl className="receptionist-check-in-details">
                <div><dt>Booking Reference</dt><dd>{fallbackRoomAssignment.booking_reference || "Not available"}</dd></div>
                <div><dt>Room</dt><dd>{selectedRoom?.room_number || "Not available"}</dd></div>
                <div><dt>Booking Person</dt><dd>{fallbackRoomAssignment.booking_person_name || "Not available"}</dd></div>
                <div><dt>Mobile</dt><dd>{fallbackRoomAssignment.booking_person_mobile || "Not available"}</dd></div>
                <div>
                  <dt>{fallbackRoomAssignment.actual_check_in_at ? "Actual Check-in" : "Expected Check-in"}</dt>
                  <dd>{fallbackRoomAssignment.actual_check_in_at
                    ? formatActualCheckIn(fallbackRoomAssignment.actual_check_in_at)
                    : formatScheduledDateTime(fallbackRoomAssignment.check_in_date, fallbackRoomAssignment.expected_check_in_time)}</dd>
                </div>
                <div><dt>Expected Check-out</dt><dd>{formatScheduledDateTime(fallbackRoomAssignment.expected_check_out_date, fallbackRoomAssignment.expected_check_out_time)}</dd></div>
                {fallbackRoomAssignment.guest_address && (
                  <div><dt>Address</dt><dd>{fallbackRoomAssignment.guest_address}</dd></div>
                )}
              </dl>
            )}
            {!selectedReservation && !fallbackRoomAssignment && (
              <p>No booking details are available for this room.</p>
            )}
            {!selectedReservation && fallbackRoomAssignment && (
              <div className="receptionist-check-in-blocked" role="status">
                <strong>{isCheckOut ? "Check-out unavailable" : "Why Check-in is unavailable"}</strong>
                <ul>
                  {fallbackRoomActionReasons.map((reason) => <li key={reason}>{reason}</li>)}
                </ul>
                {canContinueCheckInAllotment && <button
                  type="button"
                  className="secondary-action"
                  disabled={busy}
                  onClick={() => void continueCheckInAfterAllotment()}
                >
                  Continue
                </button>}
              </div>
            )}
          </div>
          {processingRefund && selectedReservation ? (
            <PreCheckoutRefundWorkflow
              booking={selectedReservation}
              userName={user.name}
              onBack={() => setProcessingRefund(false)}
              onMemoSaved={markRefundMemoSaved}
            />
          ) : <>
          <div className="receptionist-occupants-panel">
            <h2>Guest / Occupant Details</h2>
            {selectedReservation && (
              <table className="receptionist-check-in-guests">
                <thead><tr>{bookingView === "ROOMS" && <th scope="col">Select</th>}<th scope="col">Name</th><th scope="col">Relationship</th><th scope="col">Mobile</th><th scope="col">Room / Bed</th>{isCheckOut && <th scope="col">Actual Check-in</th>}</tr></thead>
                <tbody>
                  {stayOccupants.map((item) => (
                    <tr key={item.allotment_id}>
                      {bookingView === "ROOMS" && <td><input type="checkbox" aria-label={`Select ${item.guest_name}`} checked={roomSelectedGuestIds.includes(item.guest_id)} onChange={(event) => setRoomStayGuestSelection(current => {
                        const selected = current?.signature === roomStayGuestSignature
                          ? current.ids
                          : defaultAllRoomStayGuests ? stayOccupants.map(row => row.guest_id).filter(Boolean) : [];
                        return {
                          signature: roomStayGuestSignature,
                          ids: event.target.checked
                            ? [...selected, item.guest_id]
                            : selected.filter(id => id !== item.guest_id),
                        };
                      })} /></td>}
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
            {!selectedReservation && roomAssignmentsForDetails.length > 0 && (
              <table className="receptionist-check-in-guests">
                <thead><tr>{bookingView === "ROOMS" && <th scope="col">Select</th>}<th scope="col">Name</th><th scope="col">Relationship</th><th scope="col">Mobile</th><th scope="col">Room</th>{roomAssignmentsForDetails.some((item) => item.actual_check_in_at) && <th scope="col">Actual Check-in</th>}</tr></thead>
                <tbody>
                  {roomAssignmentsForDetails.map((item, index) => (
                    <tr key={item.allotment_id ?? `${item.booking_reference ?? "booking"}-${index}`}>
                      {bookingView === "ROOMS" && <td><input type="checkbox" aria-label={`Select ${item.guest_name || "guest"}`} checked={Boolean(item.guest_id && roomSelectedGuestIds.includes(item.guest_id))} onChange={(event) => {
                        const guestId = item.guest_id;
                        if (!guestId) return;
                        const checked = event.target.checked;
                        setRoomStayGuestSelection(current => {
                          const selected = current?.signature === roomStayGuestSignature
                            ? current.ids
                            : defaultAllRoomStayGuests ? stayOccupants.map(row => row.guest_id).filter(Boolean) : [];
                          return {
                            signature: roomStayGuestSignature,
                            ids: checked
                              ? [...selected, guestId]
                              : selected.filter(id => id !== guestId),
                          };
                        });
                      }} /></td>}
                      <td>{item.guest_name || "—"}</td>
                      <td>{item.relationship || "—"}</td>
                      <td>{item.mobile_number || "—"}</td>
                      <td>{selectedRoom?.room_number || "—"}</td>
                      {roomAssignmentsForDetails.some((assignment) => assignment.actual_check_in_at) &&
                        <td>{item.actual_check_in_at ? formatActualCheckIn(item.actual_check_in_at) : "—"}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!selectedReservation && roomAssignmentsForDetails.length === 0 && (
              <p>No guest details are available for this room.</p>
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
              {isCheckOut && selectedReservation && (
                <CheckoutSettlementStep
                  request={{
                    booking_id: selectedReservation.booking_id,
                    ...(selectedReservation.bed_id
                      ? { allotment_id: selectedReservation.allotment_id }
                      : { room_id: selectedReservation.room_id }),
                    checkout_type: checkoutType,
                    additional_person_count: 0,
                    other_relation_count: 0,
                  }}
                  receivedBy={user.id}
                  onReadinessChange={setCheckoutSettlementReady}
                />
              )}
              <small className="receptionist-checkout-estimate-note">
                {missingLateRate
                  ? "Set the hourly rate for this category in Customize Room and Rates."
                  : `Expected check-out is ${selectedReservation?.expected_check_out_time?.slice(0, 5) ?? "13:00"} IST, with a ${selectedReservation?.checkout_grace_period_minutes ?? 20}-minute grace period.`}
              </small>
            </aside>
          )}
          </>}
        </section>
        )
      ) : (
      <section className={`receptionist-static-workspace${bookingView === "DORMITORY" ? " receptionist-dormitory-workspace" : ""}`}>
        {isDormitoryBooking && <>
          {roomGroupPicker}
          {dashboardStatus}
        </>}
        <div className="receptionist-applicant-panel">
          <h2>{isBookingOperation ? "Applicant Details" : "Booking Details"}</h2>
          <div className="receptionist-field-grid applicant-grid">
            <label>
              Applicant Type
              <select
                value={applicantType} aria-invalid={invalid("applicant-type")}
                disabled={applicantLocked || !isBookingOperation}
                onChange={(event) => {
                  const type = event.target.value;
                  recordApplicantChange();
                  resetApplicantLookup();
                  setApplicantType(type);
                  setServiceNumber("");
                  setServiceNumberSuggestions([]);
                  setSuggestionsOpen(false);
                  if (type === "GOVT_EMPLOYEE") setRank("");
                }}
              >
                <option value="EX_SERVICEMAN">Ex-Serviceman</option>
                <option value="WIDOW">Widow</option>
                <option value="SERVING">Serving</option>
                <option value="GOVT_EMPLOYEE">Govt. Employee</option>
              </select>
            </label>
            <label>
              Service / Registration No.
              <div className="receptionist-service-number" ref={serviceNumberPicker} onBlur={(event) => {
                if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) setSuggestionsOpen(false);
              }}>
                <input
                  value={serviceNumber} aria-invalid={invalid("service-number")}
                  disabled={applicantLocked || !isBookingOperation || isGovernmentApplicant}
                  onFocus={() => setSuggestionsOpen(true)}
                  onClick={() => setSuggestionsOpen(true)}
                  onChange={(event) => {
                    recordApplicantChange();
                    resetApplicantLookup();
                    setServiceNumber(event.target.value);
                    setServiceNumberSuggestions([]);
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
                          if (suggestion !== serviceNumber.trim().toUpperCase()) resetApplicantLookup();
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
              <input value={rank} aria-invalid={invalid("rank")} disabled={applicantLocked || !isBookingOperation || isGovernmentApplicant} onChange={(event) => {
                recordApplicantChange();
                setRank(event.target.value);
              }} />
            </label>
            <label>
              Full Name
              <input value={applicantName} aria-invalid={invalid("applicant-name")} disabled={applicantLocked || !isBookingOperation} onChange={(event) => {
                recordApplicantChange();
                setApplicantName(event.target.value);
              }} />
            </label>
            <label>
              Mobile
              <input inputMode="numeric" maxLength={10} value={mobile} aria-invalid={invalid("applicant-mobile")} disabled={applicantLocked || !isBookingOperation} onChange={(event) => {
                recordApplicantChange();
                setMobile(event.target.value.replace(/\D/g, ""));
              }} />
            </label>
            <label>
              Aadhaar
              <input inputMode="numeric" maxLength={12} value={aadhaar} aria-invalid={invalid("applicant-aadhaar")} disabled={applicantLocked || !isBookingOperation} onChange={(event) => {
                recordApplicantChange();
                if (isGovernmentApplicant) resetApplicantLookup();
                setAadhaar(event.target.value.replace(/\D/g, ""));
              }} />
            </label>
            <div className="receptionist-applicant-address">
              <div className="wide receptionist-address-heading">
                <span>{bookingView === "DORMITORY" ? "Address Details" : "Address"}</span>
                <small role="status" aria-live="polite">{postalStatus}</small>
              </div>
              <div className="receptionist-applicant-address-fields">
                <label>
                  PIN Code
                  <input
                    aria-label="Applicant PIN Code"
                    inputMode="numeric"
                    maxLength={6}
                    value={applicantPincode} aria-invalid={invalid("pincode")}
                    disabled={applicantLocked || !isBookingOperation}
                    onChange={(event) => {
                      recordApplicantChange();
                      const pin = event.target.value.replace(/\D/g, "").slice(0, 6);
                      postalRequest.current += 1;
                      setApplicantPincode(pin);
                      setApplicantLocality("");
                      setApplicantLocalitySearch("");
                      setApplicantLocalityOptionsOpen(false);
                      setApplicantTaluka("");
                      setApplicantDistrict("");
                      setApplicantState("");
                      setPostalRecordId("");
                      setPostalRecords([]);
                      setPostalStatus(pin && !/^[1-9][0-9]{5}$/.test(pin) ? "Enter a valid 6-digit PIN" : "");
                    }}
                  />
                </label>
                <label>
                  Village / City / Locality / Post Office
                  <div
                    className="receptionist-locality-picker"
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node)) {
                        setApplicantLocalityOptionsOpen(false);
                      }
                    }}
                  >
                    <input
                      aria-label="Applicant locality or post office"
                      value={applicantLocalitySearch || applicantLocality}
                      aria-invalid={invalid("locality")}
                      disabled={applicantLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                      placeholder="Search or enter manually"
                      onFocus={() => {
                        setApplicantLocalitySearch("");
                        setApplicantLocalityOptionsOpen(true);
                      }}
                      onClick={() => {
                        if (!applicantLocalityOptionsOpen) setApplicantLocalitySearch("");
                        setApplicantLocalityOptionsOpen(true);
                      }}
                      onChange={(event) => {
                        recordApplicantChange();
                        const value = event.target.value;
                        setApplicantLocalitySearch(value);
                        setApplicantLocality(value);
                        setApplicantLocalityOptionsOpen(true);
                        setPostalRecordId("");
                        if (!value) {
                          setApplicantTaluka("");
                          setApplicantDistrict("");
                          setApplicantState("");
                        }
                      }}
                    />
                    {applicantLocalityOptionsOpen && (
                      <div className="receptionist-locality-options" role="listbox" aria-label="PIN Code locations">
                        {postalRecords
                          .filter((record) => {
                            if (!applicantLocalitySearch.trim()) return true;
                            return uniquePostalLabel(record, postalRecords).toLowerCase().includes(applicantLocalitySearch.trim().toLowerCase());
                          })
                          .map((record) => (
                            <button
                              type="button"
                              role="option"
                              key={record.id}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => {
                                recordApplicantChange();
                                setPostalRecordId(String(record.id));
                                setApplicantLocality(postalLocality(record));
                                setApplicantLocalitySearch(postalLocality(record));
                                setApplicantTaluka(record.taluka || "");
                                setApplicantDistrict(record.district || "");
                                setApplicantState(record.state || "");
                                setApplicantLocalityOptionsOpen(false);
                              }}
                            >
                              {uniquePostalLabel(record, postalRecords)}
                            </button>
                          ))}
                        <button
                          type="button"
                          role="option"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            recordApplicantChange();
                            setPostalRecordId("");
                            setApplicantLocality("");
                            setApplicantLocalitySearch("");
                            setApplicantTaluka("");
                            setApplicantDistrict("");
                            setApplicantState("");
                            setApplicantLocalityOptionsOpen(false);
                          }}
                        >
                          Other / Enter Manually
                        </button>
                      </div>
                    )}
                  </div>
                </label>
                <label>
                  Taluka / Sub-District
                  <input aria-label="Applicant taluka or sub-district" value={applicantTaluka}
                    disabled={applicantLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => {
                      recordApplicantChange();
                      setApplicantTaluka(event.target.value);
                    }} />
                </label>
                <label>
                  District
                  <input aria-label="Applicant district" value={applicantDistrict} aria-invalid={invalid("district")}
                    disabled={applicantLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => {
                      recordApplicantChange();
                      setApplicantDistrict(event.target.value);
                    }} />
                </label>
                <label>
                  State / Union Territory
                  <input aria-label="Applicant state or union territory" value={applicantState} aria-invalid={invalid("state")}
                    disabled={applicantLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => {
                      recordApplicantChange();
                      setApplicantState(event.target.value);
                    }} />
                </label>
                <label>
                  Email
                  <input type="email" value={email} disabled={applicantLocked || !isBookingOperation} onChange={(event) => {
                    recordApplicantChange();
                    setEmail(event.target.value);
                  }} />
                </label>
              </div>
            </div>
            <label className="receptionist-occupancy-category-field">
              Occupancy Category
              <select
                value={guestType}
                disabled={applicantLocked || !isBookingOperation}
                onChange={(event) => {
                  recordApplicantChange();
                  setGuestType(event.target.value as typeof guestType);
                }}
              >
                <option value="ESM">Ex-Serviceman</option>
                <option value="SERVING">Serving</option>
                <option value="CIVILIAN">Civilian</option>
              </select>
            </label>
            <label className="receptionist-children-field">
              Children Below 12
              <input
                type="number"
                min="0"
                max="10"
                value={childrenBelowTwelve}
                disabled={applicantLocked || !isBookingOperation}
                onChange={(event) => {
                  const value = event.target.value;
                  if (/^\d+$/.test(value) && Number(value) <= 10) {
                    recordApplicantChange();
                    setChildrenBelowTwelve(value);
                  }
                }}
              />
            </label>
            <label className="wide receptionist-document-field">
              Applicant ID Document *
              <div className="receptionist-occupant-document" aria-invalid={invalid("applicant-document")}>
                <input
                  id="receptionist-applicant-document"
                  ref={applicantDocumentInput}
                  type="file"
                  hidden
                  accept="application/pdf,image/jpeg,image/png"
                  disabled={applicantLocked || !isBookingOperation}
                  onChange={(event) => {
                    recordApplicantChange();
                    const file = event.target.files?.[0] ?? null;
                    if (file && file.size > 5 * 1024 * 1024) {
                      setMessage("Each document must be 5 MB or smaller.");
                      event.target.value = "";
                      setApplicantDocument(null);
                      return;
                    }
                    setApplicantDocument(file);
                  }}
                />
                <DocumentIconButton action="upload" label="Upload applicant ID document" disabled={applicantLocked || !isBookingOperation}
                  onClick={() => document.getElementById("receptionist-applicant-document")?.click()} />
                <BookingDocumentScan target="applicant ID" inputId="receptionist-applicant-document" disabled={applicantLocked || !isBookingOperation} onConfirm={(file) => {
                  recordApplicantChange();
                  setApplicantDocument(file);
                }} />
                {applicantDocument && <DocumentIconButton action="view" label="View applicant ID document" onClick={() => viewDocument(applicantDocument)} />}
              </div>
              <small>{applicantDocument?.name ?? "PDF, JPG or PNG"}</small>
            </label>
            <div className="wide receptionist-applicant-actions">
              <button
                type="button"
                className="secondary-action"
                disabled={applicantLocked || !isBookingOperation || busy || applicantUndoHistory.length === 0}
                onClick={undoApplicantChange}
              >
                Undo
              </button>
              <button
                type="button"
                className="primary-action"
                disabled={applicantLocked || !isBookingOperation || busy}
                onClick={() => void saveApplicantDraft()}
              >
                Save
              </button>
            </div>
          </div>
        </div>

        <div className="receptionist-occupants-panel">
          <div className="receptionist-panel-heading">
            <h2>Guest / Occupant Details</h2>
            <div className="receptionist-guest-actions">
              <span className="receptionist-guest-limit" role="status" aria-live="polite" aria-invalid={invalid("capacity")}>
                {invalid("capacity") && "Reduce the number of guests to fit the selected room or beds. "}
                {invalid("one-guest") && "Enter details for at least one guest. "}
                {!guestEditingDisabled && occupants.some((guest) => guest.relationship && guest.relationship !== "SELF" && !guest.relationshipProofType) ? "Use Aadhaar as proof for other guests." : ""}
              </span>
              {isBedBooking && !isDormitoryBooking && <button type="button" className="receptionist-add-guest" disabled={guestEditingDisabled} onClick={addOccupant}>+ Add Guest</button>}
            </div>
          </div>
          {savedGuestProfiles.length > 0 && (
            <div className="receptionist-saved-guests">
              <span>Saved occupants</span>
              {savedGuestProfiles.slice(0, 7).map((profile) => {
                const relationship = normalizeRelationship(profile.relationship);
                const selected = occupants.some(
                  (guest) => guest.familyProfileId === profile.id
                );
                const genderMismatch = Boolean(requiredSavedGuestGender) &&
                  profile.gender.trim().toUpperCase() !== requiredSavedGuestGender;
                return (
                  <label key={profile.id}>
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={guestEditingDisabled || (!selected && (genderMismatch ||
                        (findExtraChildSlot(occupants, profile, isRoomBooking) < 0 &&
                          !relationshipAvailable(occupants, relationship))))}
                      title={genderMismatch
                        ? `Only ${requiredSavedGuestGender?.toLowerCase()} guests can be selected for this DM/Hall.`
                        : undefined}
                      onChange={(event) =>
                        void toggleSavedGuest(profile, event.target.checked)
                      }
                    />
                    {profile.guest_name}
                  </label>
                );
              })}
              {savedGuestProfiles.length > 7 && (
                <select
                  aria-label="More saved occupants"
                  className="receptionist-saved-guests-more"
                  value=""
                  onChange={(event) => {
                    const profile = savedGuestProfiles
                      .slice(7)
                      .find((item) => item.id === event.target.value);
                    if (profile) void toggleSavedGuest(profile, true);
                  }}
                >
                  <option value="">More occupants</option>
                  {savedGuestProfiles.slice(7).filter((profile) =>
                    !occupants.some((guest) => guest.familyProfileId === profile.id)
                  ).map((profile) => (
                    <option key={profile.id} value={profile.id}>{profile.guest_name}</option>
                  ))}
                </select>
              )}
            </div>
          )}
          <div className={`receptionist-occupant-table${savedGuestProfiles.length > 0 ? " has-saved-guests" : ""}`}>
            <div className={`receptionist-occupant-row header${isBedBooking ? " has-bed" : ""}`}>
              {isDormitoryBooking && <><span>Select</span><span>Bed</span><span>Status</span></>}
              {!isDormitoryBooking && <span>Select</span>}
              <span>Relationship</span><span>Name</span><span>Age</span><span>Gender</span><span>Aadhaar</span><span>Mobile</span><span>Document</span>
              {isBedBooking && <><span>Occupancy Category</span>{!isDormitoryBooking && <><span>Room</span><span>Bed</span></>}</>}
              <span aria-hidden="true" />
            </div>
            {(isDormitoryBooking ? displayedBeds.slice(bedPage * 12, bedPage * 12 + 12).map((bed) => {
              const index = occupants.findIndex(item => item.bedId === bed.id);
              const reservation = reservations.find(item => item.bed_id === bed.id && item.booking_reference === bed.booking_reference);
              const guest = index >= 0 ? occupants[index] : { ...emptyGuest(), name: bed.guest_name ?? "", mobile: bed.mobile_number ?? "", relationship: normalizeRelationship(reservation?.relationship ?? bed.relationship ?? ""), age: bed.age == null ? "" : String(bed.age), aadhaar: bed.guest_aadhaar_last4 ?? "", gender: (reservation?.gender ?? bed.gender ?? "").toUpperCase() === "FEMALE" ? "FEMALE" : (reservation?.gender ?? bed.gender ?? "").toUpperCase() === "MALE" ? "MALE" : "" };
              return { bed, guest, index };
            }) : occupants.map((guest, index) => ({ bed: undefined, guest, index }))).map(({ bed, guest, index }) => {
              const bedStatus = bed
                ? bookingBedStatus(bed, isBookingOperation)
                : "";
              const rowDisabled = isRoomLocked || !isBookingOperation || Boolean(bed && (bedStatus !== "AVAILABLE" || index < 0));
              const bedNeedsCleaning = bed?.bed_status.toUpperCase().replaceAll(" ", "_") === "NEEDS_CLEANING";
              return (
              <div
                className={`receptionist-occupant-row${isBedBooking ? " has-bed" : ""}${bed ? ` unified-bed-row ${statusClass(bedStatus)}` : ""}`}
                key={bed?.id ?? guest.rowKey}
                data-active={isBedBooking && guest.rowKey === activeGuestKey}
                onClick={(event) => {
                  if (!(event.target as HTMLElement).closest("input,select,button") && guest.familyProfileId) {
                    const profile = savedGuestProfiles.find((item) => item.id === guest.familyProfileId);
                    if (profile) {
                      const relationship = normalizeRelationship(profile.relationship);
                      setOccupants((current) => current.map((row) =>
                        row.rowKey === guest.rowKey ? { ...row, relationship } : row
                      ));
                    }
                  }
                  if (bed && selectedRoom && ["OCCUPIED", "RESERVED", "BOOKED"].includes(bedStatus) &&
                      !(event.target as HTMLElement).closest("button, input, select")) void loadExistingDormitoryStayForBed(selectedRoom, bed);
                }}
                onFocusCapture={() => { if (isBedBooking) setActiveGuestKey(guest.rowKey); }}
              >
                {!isDormitoryBooking && (
                  <input
                    type="checkbox"
                    aria-label={`Select occupant ${index + 1}`}
                    checked={roomBookingGuestSelection?.signature !== roomBookingGuestSignature || roomBookingGuestSelection.keys.includes(String(guest.rowKey))}
                    disabled={guestEditingDisabled || rowDisabled}
                    onChange={(event) => setRoomBookingGuestSelection(current => {
                      const selected = current?.signature === roomBookingGuestSignature
                        ? current.keys
                        : occupants.map(row => String(row.rowKey));
                      const guestKey = String(guest.rowKey);
                      return {
                        signature: roomBookingGuestSignature,
                        keys: event.target.checked
                          ? [...selected, guestKey]
                          : selected.filter(key => key !== guestKey),
                      };
                    })}
                  />
                )}
                {bed && <>
                  <input type="checkbox" checked={bedStatus === "AVAILABLE" ? !dormitoryAction && index >= 0 : dormitoryAction ? reservations.some(item => item.bed_id === bed.id && (dormitoryAction === "CHECK_IN" ? bulkCheckInBeds : bulkCheckOutBeds).includes(item.allotment_id)) : false} disabled={busy || Boolean(resumeBookingId) || !["AVAILABLE", "OCCUPIED", "RESERVED", "BOOKED"].includes(bedStatus) || Boolean(dormitoryAction && bedStatus === "AVAILABLE")} aria-label={"Select bed " + bed.bed_number} onChange={event => {
                    if (bedStatus !== "AVAILABLE") {
                      if (dormitoryAction && ((dormitoryAction === "CHECK_OUT") !== (bedStatus === "OCCUPIED"))) { setMessage("Select beds with the same status for this action."); return; }
                      if (dormitoryAction === "CHECK_OUT" && selectedReservation && bedStatus === "OCCUPIED") {
                        const match = reservations.find(item => item.bed_id === bed.id && item.booking_id === selectedReservation.booking_id && !item.action_ineligible);
                        if (!match) { setMessage("Select occupied beds from the same eligible booking."); return; }
                        if (!event.target.checked && bulkCheckOutBeds.length === 1) startRoomBooking();
                        else {
                          const remaining = bulkCheckOutBeds.filter(id => id !== match.allotment_id);
                          setBulkCheckOutBeds(event.target.checked ? [...bulkCheckOutBeds, match.allotment_id] : remaining);
                          if (!event.target.checked && match.allotment_id === selectedReservation.allotment_id) {
                            const next = reservations.find(item => item.allotment_id === remaining[0]);
                            if (next) { setSelectedDetailsBedId(next.bed_id ?? ""); selectStayReservation(next, [next], true); }
                          }
                        }
                        return;
                      }
                      if (dormitoryAction === "CHECK_IN" && selectedReservation && ["RESERVED", "BOOKED"].includes(bedStatus)) {
                        const match = reservations.find(item => item.bed_id === bed.id && item.booking_id === selectedReservation.booking_id && !item.action_ineligible);
                        if (!match) { setMessage("Select reserved beds from the same eligible booking."); return; }
                        if (!event.target.checked && bulkCheckInBeds.length === 1) startRoomBooking();
                        else {
                          const remaining = bulkCheckInBeds.filter(id => id !== match.allotment_id);
                          setBulkCheckInBeds(event.target.checked ? [...bulkCheckInBeds, match.allotment_id] : remaining);
                          if (!event.target.checked && match.allotment_id === selectedReservation.allotment_id) {
                            const next = reservations.find(item => item.allotment_id === remaining[0]);
                            if (next) { setSelectedDetailsBedId(next.bed_id ?? ""); selectStayReservation(next, [next], true); }
                          }
                        }
                        return;
                      }
                      if (!event.target.checked) startRoomBooking();
                      else if (selectedRoom) void loadExistingDormitoryStayForBed(selectedRoom, bed);
                      return;
                    }
                    if (!event.target.checked) {
                      if (index >= 0) removeOccupant(index);
                      if (selectedDetailsBedId === bed.id) setSelectedDetailsBedId("");
                    } else if (selectedRoom) {
                      setOccupants(current => {
                        const vacant = current.findIndex(row => !row.bedId && !hasGuestDetails(row));
                        if (vacant >= 0) return current.map((row, i) => i === vacant ? { ...row, roomId: selectedRoom.id, bedId: bed.id } : row);
                        return [...current, { ...emptyGuest(), roomId: selectedRoom.id, bedId: bed.id }];
                      });
                      setSelectedDetailsBedId(bed.id);
                    }
                  }} />
                  <button
                    type="button"
                    className={`unified-bed-number${bedNeedsCleaning && isBookingOperation ? " needs-cleaning" : ""}`}
                    title={bedNeedsCleaning && isBookingOperation ? "Click to assign housekeeping to this bed." : undefined}
                    aria-label={bedNeedsCleaning && isBookingOperation
                      ? `Bed ${bed.bed_number}, needs cleaning. Click to assign housekeeping.`
                      : `Bed ${bed.bed_number}`}
                    disabled={busy || Boolean(resumeBookingId) || Boolean(bedHousekeepingAssignment)}
                    onMouseEnter={(event) => {
                      if (selectedRoom) {
                        showHoverDetails(
                          event,
                          bedStatus,
                          selectedRoom,
                          bed,
                        );
                      }
                    }}
                    onMouseLeave={() => setHoverDetails(null)}
                    onFocus={(event) => {
                      if (selectedRoom) {
                        showHoverDetails(
                          event,
                          bedStatus,
                          selectedRoom,
                          bed,
                        );
                      }
                    }}
                    onBlur={() => setHoverDetails(null)}
                    onClick={() => {
                      if (bedNeedsCleaning && isDormitoryBooking && isBookingOperation) {
                        void assignBedHousekeeping(bed);
                      } else if (selectedRoom && ["OCCUPIED", "RESERVED", "BOOKED"].includes(bedStatus)) {
                        void loadExistingDormitoryStayForBed(selectedRoom, bed);
                      }
                    }}
                  >
                    {bedHousekeepingAssignment === bed.id ? "Assigning…" : `Bed ${bed.bed_number}`}
                  </button>
                  <span>{roomStatusLabel(bedStatus)}</span>
                </>}
                <select aria-label={"Occupant " + (index + 1) + " relationship"} aria-invalid={invalid(`guest-${guest.rowKey}-relationship`)} value={guest.relationship} disabled={guest.extraChild || rowDisabled} onChange={(event) => updateOccupant(index, "relationship", event.target.value)}>
                  <option value="">Select</option>
                  {relationshipOptions.map(({ value, label }) => (
                    <option key={value} value={value} disabled={!guest.extraChild && !relationshipAvailable(occupants, value, index)}>
                      {value === "CHILD" && guest.extraChild ? "Child under 12" : label}
                    </option>
                    ))}
                </select>
                <input aria-label={`Occupant ${index + 1} name`} aria-invalid={invalid(`guest-${guest.rowKey}-name`)} value={guest.name} readOnly={isBedBooking && guest.relationship === "SELF"} disabled={rowDisabled} onChange={(event) => updateOccupant(index, "name", event.target.value)} />
                <input aria-label={`Occupant ${index + 1} age`} aria-invalid={invalid(`guest-${guest.rowKey}-age`)} type="number" min="0" max={guest.extraChild ? 11 : 130} value={guest.age ?? ""} disabled={rowDisabled} onChange={(event) => updateOccupant(index, "age", event.target.value)} />
                <select aria-label={`Occupant ${index + 1} gender`} aria-invalid={invalid(`guest-${guest.rowKey}-gender`)} value={guest.gender} disabled={rowDisabled} onChange={(event) => updateOccupant(index, "gender", event.target.value)}>
                  <option value="">Select</option><option value="MALE">Male</option><option value="FEMALE">Female</option>
                </select>
                <input aria-label={`Occupant ${index + 1} aadhaar`} aria-invalid={invalid(`guest-${guest.rowKey}-aadhaar`)} title="For other occupants, this Aadhaar number is submitted as Aadhaar-card proof." inputMode="numeric" maxLength={12} value={guest.aadhaar} readOnly={isBedBooking && guest.relationship === "SELF"} disabled={rowDisabled} onChange={(event) => updateOccupant(index, "aadhaar", event.target.value.replace(/\D/g, ""))} />
                <input aria-label={`Occupant ${index + 1} mobile`} aria-invalid={invalid(`guest-${guest.rowKey}-mobile`)} inputMode="numeric" maxLength={10} value={guest.mobile} readOnly={isBedBooking && guest.relationship === "SELF"} disabled={rowDisabled} onChange={(event) => updateOccupant(index, "mobile", event.target.value.replace(/\D/g, ""))} />
                <div className="receptionist-occupant-document" aria-invalid={invalid(`guest-${guest.rowKey}-document`)}>
                  <input
                    id={`receptionist-guest-document-${guest.rowKey}`}
                    aria-label={`Occupant ${index + 1} ID document`}
                    type="file"
                    hidden
                    accept="application/pdf,image/jpeg,image/png"
                    disabled={rowDisabled}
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
                    }}
                  />
                  {isBedBooking && guest.relationship === "SELF" ? (
                    <span title="Upload or change this document under Applicant Details">Applicant ID</span>
                  ) : <>
                  <DocumentIconButton action="upload" label={`Upload occupant ${index + 1} ID document`} disabled={rowDisabled}
                    onClick={() => document.getElementById(`receptionist-guest-document-${guest.rowKey}`)?.click()} />
                  <BookingDocumentScan target={`occupant ${index + 1} ID`} inputId={`receptionist-guest-document-${guest.rowKey}`} disabled={rowDisabled} onConfirm={(file) => {
                    setOccupants((current) => current.map((item) => item.rowKey === guest.rowKey ? { ...item, document: file } : item));
                  }} />
                  </>}
                  <DocumentIconButton
                    action="view"
                    label={`View occupant ${index + 1} ID document`}
                    disabled={!guest.document}
                    onClick={() => viewDocument(guest.document ?? null)}
                  />
                </div>
                {isBedBooking && (
                  <select
                    aria-label={`Occupant ${index + 1} occupancy category`} aria-invalid={invalid(`guest-${guest.rowKey}-category`)}
                    title={`Daily rent: ${guest.bedId ? showRent(bedRates[index]) : "Pending"}`}
                    value={occupantCategories[index]}
                    disabled={guestEditingDisabled || rowDisabled}
                    onChange={(event) => {
                      const category = event.target.value as OccupancyCategory;
                      setOccupants((current) => current.map((item) =>
                        item.rowKey === guest.rowKey ? { ...item, occupancyCategory: category } : item
                      ));
                    }}
                  >
                    <option value="ESM">Ex-Serviceman</option>
                    <option value="SERVING">Serving</option>
                    <option value="CIVILIAN">Civilian</option>
                  </select>
                )}
                {isBedBooking && !isDormitoryBooking && (
                  <select
                    aria-label={`Occupant ${index + 1} room`} aria-invalid={invalid(`guest-${guest.rowKey}-room`)}
                    value={occupantRooms[index]?.id ?? ""}
                    disabled={guestEditingDisabled || !guest.gender}
                    onChange={(event) => {
                      const roomId = event.target.value;
                      if (roomId) setSelectedRoomId(roomId);
                      setOccupants((current) => current.map((item) =>
                        item.rowKey === guest.rowKey ? { ...item, roomId, bedId: undefined } : item
                      ));
                    }}
                  >
                    <option value="">Select room</option>
                    {selectableBedRooms.filter((room) => (!guest.gender && room.id === guest.roomId) || matchesBedRoomGender(room, guest.gender)).map((room) => (
                      <option key={room.id} value={room.id}>{room.room_number}</option>
                    ))}
                  </select>
                )}
                {isBedBooking && !isDormitoryBooking && (
                  <select
                    aria-label={`Occupant ${index + 1} bed`} aria-invalid={invalid(`guest-${guest.rowKey}-bed`)}
                    value={guest.bedId ?? ""}
                    disabled={guestEditingDisabled || !occupantRooms[index]}
                    onChange={(event) => {
                      const bedId = event.target.value;
                      const roomId = occupantRooms[index]?.id;
                      if (roomId) assignBed(guest.rowKey, roomId, bedId);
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
                {!isDormitoryBooking && ((isRoomBooking ? hasGuestDetails(guest.extraChild ? { ...guest, relationship: "" } : guest) : index > 0) ? (
                  <button type="button" className="receptionist-remove-guest" aria-label={`${isRoomBooking ? "Clear" : "Remove"} occupant ${index + 1}`} title={isRoomBooking ? "Clear guest details" : "Remove guest"} disabled={guestEditingDisabled} onClick={() => removeOccupant(index)}>−</button>
                ) : <span aria-hidden="true" />)}
              </div>
              );
            })}
          </div>
          {isDormitoryBooking && displayedBeds.length > 12 && <nav className="unified-bed-pagination" aria-label="Bed pages">
            <button type="button" disabled={bedPage === 0} onClick={() => setBedPage(page => page - 1)}>Previous</button>
            <span>{bedPage + 1} / {Math.ceil(displayedBeds.length / 12)}</span>
            <button type="button" disabled={(bedPage + 1) * 12 >= displayedBeds.length} onClick={() => setBedPage(page => page + 1)}>Next</button>
          </nav>}
        </div>

        {bookingView === "ROOMS" && paymentPanel}
      </section>
      )}

      {isDormitoryBooking && !resumeBookingId && !showDmRefundWorkspace &&
        (dormitoryAction ? dormitoryStayPaymentPanel : paymentPanel)}
      {resumeBookingId && resumeBookingActionsOnly ? <ReceptionistBookingResume
        key={resumeBookingId}
        bookingId={resumeBookingId}
        requestKey={resumeBookingKey}
        userId={user.id}
        userName={user.name}
        actionsOnly
        onBack={onRecentBookings}
        onLoaded={setOperation}
        onConfirmed={startNewBooking}
      /> : (
      <footer className={`receptionist-static-actions${bookingView === "DORMITORY" ? " receptionist-dormitory-actions" : ""}`}>
        <span>{isCheckIn
          ? selectedReservation?.action_ineligible ? selectedReservation.allotment_id.startsWith("acceptance:")
            ? "Booking confirmation and bed allotment are required before check-in."
            : "Check-in is unavailable. Verify booking, payment and approval status."
          : blockingBooking ? `Check-in blocked. Booking ${blockingBooking} is still checked in.`
            : selectedReservation?.housekeeping_incomplete ? "Check-in opens after housekeeping clears the accommodation."
            : selectedReservation?.pre_check_in_available ? "Pre Check-in is available for this reservation."
            : selectedReservation?.check_in_available === false ? "Check-in opens on the scheduled arrival date." : ""
          : isDormitoryBooking ? invoiceReason || "Generate the invoice to enable Book." : ""}</span>
        <button type="button" className="secondary-action" title={busy ? "Saving…" : undefined} disabled={busy} onClick={cancel}>Cancel</button>
        {!isRoomStayFlow && <button type="button" className="secondary-action" title={applicationReason || undefined}
          disabled={busy || (isBookingOperation && Boolean(applicationReason)) || (!isBookingOperation && !showStayDetails)}
          onClick={() => window.print()}>Print Application</button>}
        {!isRoomStayFlow && <>
          {isBookingOperation && !savedBookingInvoice && <button type="button" className="primary-action" title={invoiceReason || undefined} disabled={isRoomLocked || busy || Boolean(invoiceReason) || paymentIssues.size > 0 || !(total > 0)}
            onClick={() => void submitBookingDetails()}>Generate Invoice</button>}
          {isBookingOperation && savedBookingInvoice && <button type="button" className="secondary-action" onClick={() => savedBookingInvoiceDialog.current?.showModal()}>Preview Invoice</button>}
          <button
            type="button"
            className="primary-action"
            title={invoiceReason || "Confirm booking"}
            disabled={isRoomLocked || busy || Boolean(applicationReason) || Boolean(invoiceReason) || paymentIssues.size > 0 || !(total > 0)}
            onClick={() => void submitBookingDetails()}
          >Book</button>
        </>}
        {bookingView === "DORMITORY" && <button type="button" className="secondary-action"
          title="Cancellation is available for an eligible single-bed booking."
          disabled={!selectedReservation || cancellableBedBooking !== selectedReservation.booking_id || busy}
          onClick={() => setCancellationOverlay(selectedReservation?.booking_id ?? "")}>Booking Cancellation Form</button>}
        {isCheckIn && <button type="button" className="primary-action" disabled={busy || !selectedReservation?.pre_check_in_available || Boolean(blockingBooking) || selectedReservation?.housekeeping_incomplete} onClick={() => { setPreCheckInDate(currentDate); setPreCheckInTime("13:00"); setPreCheckInDialogOpen(true); }}>Pre Check-in</button>}
        {isCheckIn && dormitoryAction === "CHECK_IN" && <button type="button" className="secondary-action"
          disabled={busy || bulkCheckInBeds.length === 0}
          onClick={() => void cancelSelectedBeds()}>Cancel selected bed(s)</button>}
        {(isCheckIn || isCheckOut) && <button
          type="button"
          className="primary-action"
          title={stayReason || (isCheckIn && !selectedReservation ? "Select a reservation to check in." : undefined)}
          disabled={busy || (isDormitoryBooking && !dormitoryAction) || Boolean(stayReason) || (isCheckIn
            ? (!selectedReservation || selectedReservation.check_in_status === "CHECKED_IN" || selectedReservation.check_in_available === false || Boolean(blockingBooking) || selectedReservation.housekeeping_incomplete)
            : bookingView === "ROOMS" ? !isBookingOperation || !selectedRoomHasStay : Boolean(dormitoryAction))}
          onClick={() => isCheckIn
            ? dormitoryAction === "CHECK_IN" && bulkCheckInBeds.length > 1 ? void performBulkCheckIn(false) : void performCheckIn()
            : isBookingOperation && selectedRoom && selectedRoomHasStay
              ? void loadExistingStayForRoom(selectedRoom)
              : openStayOperation("CHECK_IN")}
        >
          Check-in
        </button>}
        {!processingRefund && (isCheckIn || isCheckOut) && <button type="button" className="primary-action" disabled={busy || (isDormitoryBooking && !dormitoryAction) || (isCheckOut ? (!selectedReservation || selectedReservation.action_ineligible || missingLateRate || !allCheckoutSettlementsReady) : bookingView === "ROOMS" ? !isBookingOperation || !selectedRoomHasStay : true)}
          onClick={() => isCheckOut
            ? dormitoryAction === "CHECK_OUT" && bulkCheckOutBeds.length > 1 ? void performBulkCheckOut() : void performCheckOut()
            : isBookingOperation && selectedRoom && selectedRoomHasStay
              ? void loadExistingStayForRoom(selectedRoom)
              : openStayOperation("CHECK_OUT")}>
          {needsRefundChoice && refundChoice === "YES" ? "Process refund" : "Check-out"}
        </button>}
      </footer>
      )}
      {preCheckInDialogOpen && <div role="dialog" aria-modal="true" aria-labelledby="pre-checkin-title" className="receptionist-precheckin-backdrop">
        <section className="receptionist-precheckin-dialog">
          <h2 id="pre-checkin-title">Pre Check-in Date and Time</h2>
          <label>Date<input type="date" value={preCheckInDate} onChange={event => setPreCheckInDate(event.target.value)} /></label>
          <label>Time<input type="time" value={preCheckInTime} onChange={event => setPreCheckInTime(event.target.value)} /></label>
          <div><button type="button" className="secondary-action" onClick={() => setPreCheckInDialogOpen(false)}>Cancel</button>
            <button type="button" className="primary-action" disabled={!preCheckInDate || !preCheckInTime || busy} onClick={() => {
              const stamp = `${preCheckInDate}T${preCheckInTime}:00`;
              setPreCheckInDialogOpen(false);
              if (dormitoryAction === "CHECK_IN" && bulkCheckInBeds.length > 1) void performBulkCheckIn(true, stamp);
              else if (selectedReservation) void performCheckIn(true, selectedReservation);
            }}>Save Pre Check-in</button></div>
        </section>
      </div>}
      {cancellationOverlay && <div role="dialog" aria-label="Booking Cancellation Form" style={{ position: "fixed", inset: 0, zIndex: 1000, background: "white", overflow: "auto" }}>
        <Suspense fallback={<p role="status">Loading cancellation…</p>}><BookingCancellation user={user} initialBookingId={cancellationOverlay} onBack={() => { setCancellationOverlay(""); startRoomBooking(); }} /></Suspense>
      </div>}
      <dialog ref={vipDialog} className="receptionist-booking-validation receptionist-vip-permission" aria-labelledby="vip-permission-title">
        <h2 id="vip-permission-title">Has authority permission been taken?</h2>
        {vipAcknowledged ? (
          <form onSubmit={(event) => {
            event.preventDefault();
            if (!vipAuthorities.includes(vipAuthority)) return;
            vipDialog.current?.close();
            selectRoom(vipRoomId, false, vipAuthority);
          }}>
            <label>
              Permission Taken From
              <select required value={vipAuthority} onChange={event => setVipAuthority(event.target.value)}>
                <option value="">Select authority</option>
                {vipAuthorities.map(role => (
                  <option key={role} value={role}>{role.replaceAll("_", " ")}</option>
                ))}
              </select>
            </label>
            {vipAuthorityError && <p role="alert">{vipAuthorityError}</p>}
            <button type="button" className="secondary-action" onClick={() => vipDialog.current?.close()}>Cancel</button>
            {vipAuthorityError && <button type="button" className="secondary-action" onClick={() => void loadVipAuthorities()}>Retry</button>}
            <button type="submit" className="primary-action" disabled={!vipAuthority}>Continue</button>
          </form>
        ) : (
          <>
            <button type="button" className="secondary-action" onClick={() => vipDialog.current?.close()}>NO</button>
            <button type="button" className="primary-action" onClick={() => void loadVipAuthorities()}>YES</button>
          </>
        )}
      </dialog>
      <dialog ref={bookingValidationDialog} className="receptionist-booking-validation" aria-labelledby="booking-validation-title">
        <h2 id="booking-validation-title">Fill Mandatory Information !!!</h2>
        <p>Check the fields marked in red.</p>
        <button type="button" className="primary-action" onClick={() => bookingValidationDialog.current?.close()}>OK</button>
      </dialog>
      <dialog ref={savedBookingInvoiceDialog} className="receptionist-booking-validation receptionist-invoice-saved"
        aria-labelledby="saved-booking-invoice-title" onClose={() => {
          setSavedBookingInvoice("");
          setInvoicePrintError("");
        }} onCancel={(event) => {
          if (applicationSaveError) event.preventDefault();
        }}>
        <h2 id="saved-booking-invoice-title">Invoice saved</h2>
        <p>{savedBookingInvoice}</p>
        {invoicePrintError && <p role="alert">{invoicePrintError}</p>}
        {savedBookingApplication && <p>Application saved: {savedBookingApplication}</p>}
        {applicationSaveError && <p role="alert">Application PDF not saved: {applicationSaveError}</p>}
        <button type="button" className="secondary-action" onClick={() => {
          savedBookingInvoiceDialog.current?.close();
          onRecentBookings();
        }} disabled={Boolean(applicationSaveError)}>Recent Bookings</button>
        {applicationSaveError && <button type="button" className="secondary-action" onClick={retryApplicationSave}>Retry Application PDF</button>}
        <button type="button" className="secondary-action" disabled={!savedBookingInvoice || !window.electronAPI?.printSavedInvoicePdf} onClick={() => {
          setInvoicePrintError("");
          if (!window.electronAPI?.printSavedInvoicePdf) {
            setInvoicePrintError("Invoice printing is available only in the desktop app.");
            return;
          }
          void window.electronAPI.printSavedInvoicePdf(savedBookingInvoice).catch((error: unknown) => {
            setInvoicePrintError(error instanceof Error ? error.message : "Unable to print the saved invoice.");
          });
        }}>Print Invoice</button>
        <button type="button" className="primary-action" disabled={Boolean(applicationSaveError)} onClick={() => savedBookingInvoiceDialog.current?.close()}>OK</button>
      </dialog>
      <dialog
        ref={roomTimeConflictDialog}
        className="receptionist-room-time-conflict"
        aria-labelledby="room-time-conflict-title"
        onClose={() => setRoomTimeConflict(null)}
      >
        <h2 id="room-time-conflict-title">Room checkout overlaps</h2>
        {roomTimeConflict && (
          <>
            <p><strong>{roomTimeConflict.room.room_number}</strong> is currently occupied.</p>
            <p>
              Expected checkout: {formatScheduledDateTime(
                roomTimeConflict.assignment.expected_check_out_date,
                roomTimeConflict.assignment.expected_check_out_time
              )}
            </p>
            <p>Requested check-in: {formatScheduledDateTime(selectedDate, expectedCheckInTime)}</p>
            <p>You can continue the booking form, but the room may not be ready at your check-in time.</p>
          </>
        )}
        <div className="receptionist-room-time-conflict-actions">
          <button
            type="button"
            className="secondary-action"
            onClick={() => roomTimeConflictDialog.current?.close()}
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary-action"
            onClick={() => {
              const conflict = roomTimeConflict;
              roomTimeConflictDialog.current?.close();
              if (conflict) {
                setAcceptedRoomTimeConflict(conflict);
                selectRoom(conflict.room.id, true);
              }
            }}
          >
            Continue booking
          </button>
        </div>
      </dialog>
      <dialog
        ref={bookingTurnoverDialog}
        className="receptionist-room-time-conflict"
        aria-labelledby="booking-turnover-title"
        onClose={() => setBookingTurnoverNotice(null)}
      >
        {bookingTurnoverNotice && (
          <>
            <h2 id="booking-turnover-title">Booking received</h2>
            <p>
              {bookingTurnoverNotice.room.room_number} is booked. The previous guest is expected to check out at{" "}
              <strong>{formatScheduledDateTime(
                bookingTurnoverNotice.assignment.expected_check_out_date,
                bookingTurnoverNotice.assignment.expected_check_out_time
              )}</strong>.
            </p>
            <p>The new guest can check in only after the previous guest has checked out and the room is ready.</p>
          </>
        )}
        <div className="receptionist-room-time-conflict-actions">
          <button type="button" className="primary-action" onClick={() => bookingTurnoverDialog.current?.close()}>
            OK
          </button>
        </div>
      </dialog>
      <dialog
        ref={housekeepingDialog}
        className="receptionist-housekeeping-dialog"
        aria-labelledby="housekeeping-dialog-title"
        onCancel={(event) => event.preventDefault()}
      >
        <h2 id="housekeeping-dialog-title">Required room cleaning</h2>
        {pendingHousekeepingCycle ? (
          <>
            <p>
              Room {pendingHousekeepingCycle.room_number} · {pendingHousekeepingCycle.category_name}
              {pendingHousekeepingCycle.booking_reference && ` · ${pendingHousekeepingCycle.booking_reference}`}
            </p>
            <p>You can continue with other bookings. This room stays unavailable until cleaning is assigned and completed.</p>
          </>
        ) : (
          <p>{housekeepingReady ? "No pending cleaning assignments." : "Checking for pending cleaning assignments…"}</p>
        )}
        {housekeepingError && <p className="receptionist-housekeeping-error" role="alert">{housekeepingError}</p>}
        {!pendingHousekeepingCycle && (
          <button type="button" className="secondary-action" onClick={() => void loadPendingHousekeeping()}>
            Retry
          </button>
        )}
        {pendingHousekeepingCycle && (
          <div className="receptionist-housekeeping-actions">
            <button type="button" className="secondary-action" onClick={() => {
              setDismissedHousekeepingCycleId(pendingHousekeepingCycle.id);
              housekeepingDialog.current?.close();
            }}>
              Continue to other bookings
            </button>
            <button type="button" className="primary-action" disabled={housekeepingBusy} onClick={() => void assignHousekeeping()}>
              {housekeepingBusy ? "Assigning…" : "Assign cleaning"}
            </button>
          </div>
        )}
      </dialog>
      {checkoutFollowup && (
        <CheckoutHousekeepingStep
          housekeepingCycleId={checkoutFollowup.housekeepingCycleId}
          bookingReference={checkoutFollowup.bookingReference}
          roomLabel={checkoutFollowup.roomLabel}
          bookingComplete={checkoutFollowup.bookingComplete}
          busy={checkoutBillBusy}
          onAssignmentComplete={() => void continueCheckoutFollowup()}
        />
      )}
      {checkoutBillRecovery && (
        <section className="receptionist-checkout-bill-recovery" role="status">
          <strong>Final bill generation needs retrying.</strong>
          {checkoutBillError && <p role="alert">{checkoutBillError}</p>}
          <button
            type="button"
            className="primary-action"
            disabled={checkoutBillBusy}
            onClick={() => void generateCheckoutBill(checkoutBillRecovery)}
          >
            {checkoutBillBusy ? "Retrying…" : "Retry final bill"}
          </button>
        </section>
      )}
      {checkoutBill && (
        <CheckoutBillPreview
          bill={checkoutBill}
          userRole={user.role}
          onClose={() => setCheckoutBill(null)}
        />
      )}
      {isBookingOperation && selectedRoom && !isRoomLocked && (
        <BookingApplicationPrint
          bookingType={operationLabels[operation]}
          applicationDate={formatDateDisplay(currentDate)}
          applicant={{ name: applicantName, rank, serviceNumber, applicantType, mobile, email, address: applicantAddress }}
          room={selectedRoom.room_number}
          checkIn={formatScheduledDateTime(selectedDate, expectedCheckInTime)}
          checkOut={formatScheduledDateTime(checkOutDate, expectedCheckOutTime)}
          stayDays={stayDays}
          childrenBelowTwelve={childrenBelowTwelve}
          guestType={guestType}
          occupants={bookedOccupants}
          bookingReference={applicationReference}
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
      </>}
    </main>
  );
}

export default ReceptionistDashboard;
