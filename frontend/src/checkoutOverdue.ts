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

interface CheckoutOverdueRoom {
  room_status?: string | null;
  assignments?: CheckoutOverdueAssignment[];
}

const DEFAULT_CHECK_OUT_TIME = "13:00";
const INACTIVE_STATUSES = new Set(["CANCELLED", "REJECTED", "CHECKED_OUT"]);
const isValidTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function isCheckoutOverdue(
  assignment: CheckoutOverdueAssignment,
  now: Date,
): boolean {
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
  if (assignment.allotment_status && assignment.allotment_status.toUpperCase() !== "ALLOTTED") {
    return false;
  }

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
    Boolean(room.assignments?.some((assignment) => isCheckoutOverdue(assignment, now)));
}
