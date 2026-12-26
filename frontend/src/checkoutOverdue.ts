export interface CheckoutOverdueAssignment {
  actual_check_in_at?: string | null;
  expected_check_out_date?: string | null;
  expected_check_out_time?: string | null;
  check_in_status?: string | null;
  booking_status?: string | null;
  approval_status?: string | null;
  acceptance_status?: string | null;
  allotment_status?: string | null;
}

export interface CheckoutOverdueRoom {
  room_status?: string | null;
  assignments?: CheckoutOverdueAssignment[];
  departing_assignments?: CheckoutOverdueAssignment[];
}

interface BookingBedStatus {
  bed_status?: string | null;
  actual_check_in_at?: string | null;
}

const DEFAULT_CHECK_OUT_TIME = "13:00";
const INACTIVE_STATUSES = new Set(["CANCELLED", "REJECTED", "CHECKED_OUT"]);
const isValidTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

function hasActiveCheckIn(assignment: CheckoutOverdueAssignment): boolean {
  if (!assignment.actual_check_in_at) return false;

  const statuses = [
    assignment.booking_status,
    assignment.approval_status,
    assignment.acceptance_status,
  ];
  if (statuses.some((status) => INACTIVE_STATUSES.has(status?.toUpperCase() ?? ""))) {
    return false;
  }
  if (assignment.check_in_status && assignment.check_in_status.toUpperCase() !== "CHECKED_IN") {
    return false;
  }
  return !assignment.allotment_status || assignment.allotment_status.toUpperCase() === "ALLOTTED";
}

export function bookingRoomStatus(
  room: CheckoutOverdueRoom,
  isBookingOperation: boolean,
): string {
  const status = room.room_status?.toUpperCase() ?? "AVAILABLE";
  if (!isBookingOperation) return status;

  const assignments = [...(room.assignments ?? []), ...(room.departing_assignments ?? [])];
  return assignments.some(hasActiveCheckIn) ? "OCCUPIED" : status;
}

export function bookingBedStatus(
  bed: BookingBedStatus,
  isBookingOperation: boolean,
): string {
  const status = bed.bed_status?.toUpperCase().replaceAll(" ", "_") ?? "AVAILABLE";
  return isBookingOperation && hasActiveCheckIn(bed) ? "OCCUPIED" : status;
}

export function isCheckoutOverdue(
  assignment: CheckoutOverdueAssignment,
  now: Date,
): boolean {
  if (!hasActiveCheckIn(assignment)) return false;

  const checkoutDate = assignment.expected_check_out_date?.slice(0, 10);
  if (!checkoutDate || !/^\d{4}-\d{2}-\d{2}$/.test(checkoutDate)) return false;
  const configuredTime = assignment.expected_check_out_time?.match(/^(?:[01]\d|2[0-3]):[0-5]\d/)?.[0];
  const checkoutTime = configuredTime && isValidTime(configuredTime)
    ? configuredTime
    : DEFAULT_CHECK_OUT_TIME;
  const dueAt = new Date(`${checkoutDate}T${checkoutTime}:00+05:30`);

  return Number.isFinite(dueAt.getTime()) && now.getTime() > dueAt.getTime();
}

export function isRoomCheckoutOverdue(room: CheckoutOverdueRoom, now: Date): boolean {
  return room.room_status?.toUpperCase() === "OCCUPIED" &&
    Boolean(
      [...(room.assignments ?? []), ...(room.departing_assignments ?? [])]
        .some((assignment) => isCheckoutOverdue(assignment, now))
    );
}
