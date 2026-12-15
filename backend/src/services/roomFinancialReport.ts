import { pool } from "../config/db.js";
import type { PoolClient, QueryResultRow } from "pg";

type ReportDbConnection = Pick<PoolClient, "query">;
export type RoomFinancialPeriod = "WEEKLY" | "MONTHLY" | "ANNUAL";
export type ReceiptMethodBucket = "online" | "cash" | "cheque" | "other";
export type GuestRelationship = "self" | "spouse" | "mother" | "father" | "child" | "guest";
export type GuestRelationshipCounts = Record<GuestRelationship, number>;

export interface RoomFinancialPeriodRange {
  periodStart: string;
  periodEnd: string;
  endExclusive: string;
  periodDays: number;
}

export interface RoomFinancialAmounts {
  online: number;
  cash: number;
  cheque: number;
  other: number;
  totalReceipts: number;
  cancellationRefunds: number;
  netReceipts: number;
}

export interface RoomFinancialReport {
  periodType: RoomFinancialPeriod;
  periodStart: string;
  periodEnd: string;
  periodDays: number;
  financialYearStart?: number;
  rooms: Array<RoomFinancialAmounts & {
    roomId: string;
    roomNumber: string;
    categoryName: string;
    occupiedDays: number;
    periodDays: number;
  }>;
  unallocated: RoomFinancialAmounts;
  relationshipTotals: GuestRelationshipCounts;
  currentOccupantTotals?: GuestRelationshipCounts;
  totals: RoomFinancialAmounts & {
    occupiedDays: number;
    availableRoomDays: number;
  };
  notes: string[];
}

interface RoomOccupancyRow extends QueryResultRow {
  room_id: string;
  room_number: string;
  category_name: string;
}

interface FinancialMovementRow extends QueryResultRow {
  room_id: string | null;
  movement_type: "RECEIPT" | "REFUND";
  payment_method: string | null;
  amount: number | string;
}

interface StayIntervalRow extends QueryResultRow {
  room_id: string;
  check_in_date: string;
  check_out_date: string | null;
  booking_status: string;
}

interface CancellationRefundRow extends QueryResultRow {
  room_id: string | null;
  refund_status: string;
  processed_date: string;
  has_memo: boolean;
  is_cancellation: boolean;
  amount: number | string;
}

interface RelationshipGuestRow extends QueryResultRow {
  guest_id: string;
  relationship: string | null;
}

export interface RoomFinancialMovement {
  roomId: string | null;
  movementType: "RECEIPT" | "REFUND";
  paymentMethod: string | null;
  amount: number | string;
}

export const successfulPaymentStatuses = ["SUCCESS", "COMPLETED", "PAID", "RECEIVED"];

export const isSuccessfulPaymentStatus = (status: string): boolean =>
  successfulPaymentStatuses.includes(status.trim().toUpperCase());

export interface ReportStayInterval {
  roomId: string;
  checkInDate: string;
  checkOutDate: string | null;
  bookingStatus: string;
}

export interface CancellationRefundEligibility {
  refundStatus: string;
  processedDate: string;
  hasMemo: boolean;
  isCancellation: boolean;
}

export interface RelationshipGuest {
  guestId: string;
  relationship: string | null;
}

const emptyRelationshipCounts = (): GuestRelationshipCounts => ({
  self: 0,
  spouse: 0,
  mother: 0,
  father: 0,
  child: 0,
  guest: 0,
});

export const normalizeGuestRelationship = (relationship: string | null): GuestRelationship => {
  switch (relationship?.trim().toUpperCase()) {
    case "SELF":
      return "self";
    case "SPOUSE":
    case "WIFE":
    case "HUSBAND":
      return "spouse";
    case "MOTHER":
      return "mother";
    case "FATHER":
      return "father";
    case "CHILD":
    case "SON":
    case "DAUGHTER":
      return "child";
    default:
      return "guest";
  }
};

export const countGuestRelationships = (
  guests: RelationshipGuest[]
): GuestRelationshipCounts => {
  const counts = emptyRelationshipCounts();
  const countedGuestIds = new Set<string>();
  for (const guest of guests) {
    if (countedGuestIds.has(guest.guestId)) continue;
    countedGuestIds.add(guest.guestId);
    counts[normalizeGuestRelationship(guest.relationship)] += 1;
  }
  return counts;
};

const dateFromParts = (year: number, month: number, day: number): Date =>
  new Date(Date.UTC(year, month - 1, day));

const formatDate = (date: Date): string => date.toISOString().slice(0, 10);

const isValidIsoDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  return formatDate(dateFromParts(year, month, day)) === value;
};

const addDays = (date: Date, count: number): Date =>
  new Date(date.getTime() + count * 24 * 60 * 60 * 1000);

const utcDayNumber = (value: string): number => {
  if (!isValidIsoDate(value)) {
    throw new Error("The report query returned an invalid stay date.");
  }
  const [year, month, day] = value.split("-").map(Number);
  return Math.floor(dateFromParts(year, month, day).getTime() / (24 * 60 * 60 * 1000));
};

export const getRoomFinancialPeriodRange = (
  periodType: RoomFinancialPeriod,
  date?: string,
  financialYearStart?: number
): RoomFinancialPeriodRange => {
  let start: Date;
  let endExclusive: Date;

  if (periodType === "ANNUAL") {
    if (
      !Number.isInteger(financialYearStart) ||
      financialYearStart! < 1900 ||
      financialYearStart! > 9998
    ) {
      throw new Error("A valid financial-year start year is required.");
    }
    start = dateFromParts(financialYearStart!, 4, 1);
    endExclusive = dateFromParts(financialYearStart! + 1, 4, 1);
  } else {
    if (!date || !isValidIsoDate(date)) {
      throw new Error("A valid report date in YYYY-MM-DD format is required.");
    }
    const [year, month, day] = date.split("-").map(Number);
    const selectedDate = dateFromParts(year, month, day);

    if (periodType === "WEEKLY") {
      const daysSinceMonday = (selectedDate.getUTCDay() + 6) % 7;
      start = addDays(selectedDate, -daysSinceMonday);
      endExclusive = addDays(start, 7);
    } else {
      start = dateFromParts(year, month, 1);
      endExclusive = month === 12
        ? dateFromParts(year + 1, 1, 1)
        : dateFromParts(year, month + 1, 1);
    }
  }

  const periodDays = Math.round(
    (endExclusive.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)
  );
  return {
    periodStart: formatDate(start),
    periodEnd: formatDate(addDays(endExclusive, -1)),
    endExclusive: formatDate(endExclusive),
    periodDays,
  };
};

export const getReceiptMethodBucket = (method: string): ReceiptMethodBucket => {
  switch (method.trim().toUpperCase()) {
    case "CASH":
      return "cash";
    case "UPI":
    case "ONLINE":
      return "online";
    case "CHEQUE":
      return "cheque";
    default:
      return "other";
  }
};

const roomOrder = (roomNumber: string): { group: number; number: number } => {
  const normalized = roomNumber.trim().toUpperCase();
  const numberedRoom = /^(AC|NAC|DM)\s+(\d+)$/.exec(normalized);
  if (numberedRoom) {
    const group = numberedRoom[1] === "AC" ? 0 : numberedRoom[1] === "NAC" ? 1 : 2;
    return { group, number: Number(numberedRoom[2]) };
  }
  if (normalized === "HALL") return { group: 3, number: 0 };
  return { group: 4, number: 0 };
};

export const compareRoomFinancialOrder = (left: string, right: string): number => {
  const leftOrder = roomOrder(left);
  const rightOrder = roomOrder(right);
  return leftOrder.group - rightOrder.group ||
    leftOrder.number - rightOrder.number ||
    left.localeCompare(right);
};

export const countOccupiedRoomDays = (
  roomIds: string[],
  stays: ReportStayInterval[],
  range: Pick<RoomFinancialPeriodRange, "periodStart" | "endExclusive">
): Map<string, number> => {
  const activeRoomIds = new Set(roomIds);
  const occupiedRoomDates = new Set<string>();
  const periodStart = utcDayNumber(range.periodStart);
  const periodEnd = utcDayNumber(range.endExclusive);

  for (const stay of stays) {
    if (
      !activeRoomIds.has(stay.roomId) ||
      ["CANCELLED", "NO_SHOW"].includes(stay.bookingStatus.trim().toUpperCase())
    ) {
      continue;
    }

    const checkIn = utcDayNumber(stay.checkInDate);
    const checkOut = stay.checkOutDate
      ? utcDayNumber(stay.checkOutDate)
      : periodEnd;
    const occupiedStart = Math.max(checkIn, periodStart);
    const occupiedEnd = Math.min(Math.max(checkOut, checkIn + 1), periodEnd);
    for (let day = occupiedStart; day < occupiedEnd; day += 1) {
      occupiedRoomDates.add(`${stay.roomId}:${day}`);
    }
  }

  const occupiedDaysByRoom = new Map(roomIds.map((roomId) => [roomId, 0]));
  for (const entry of occupiedRoomDates) {
    const separator = entry.lastIndexOf(":");
    const roomId = entry.slice(0, separator);
    occupiedDaysByRoom.set(roomId, (occupiedDaysByRoom.get(roomId) ?? 0) + 1);
  }
  return occupiedDaysByRoom;
};

export const isReportableCancellationRefund = (
  refund: CancellationRefundEligibility,
  range: Pick<RoomFinancialPeriodRange, "periodStart" | "endExclusive">
): boolean =>
  refund.refundStatus.trim().toUpperCase() === "APPROVED" &&
  refund.hasMemo &&
  refund.isCancellation &&
  isValidIsoDate(refund.processedDate) &&
  refund.processedDate >= range.periodStart &&
  refund.processedDate < range.endExclusive;

const emptyAmounts = (): RoomFinancialAmounts => ({
  online: 0,
  cash: 0,
  cheque: 0,
  other: 0,
  totalReceipts: 0,
  cancellationRefunds: 0,
  netReceipts: 0,
});

const addAmount = (target: RoomFinancialAmounts, amount: RoomFinancialAmounts) => {
  target.online = addCurrency(target.online, amount.online);
  target.cash = addCurrency(target.cash, amount.cash);
  target.cheque = addCurrency(target.cheque, amount.cheque);
  target.other = addCurrency(target.other, amount.other);
  target.totalReceipts = addCurrency(target.totalReceipts, amount.totalReceipts);
  target.cancellationRefunds = addCurrency(target.cancellationRefunds, amount.cancellationRefunds);
  target.netReceipts = addCurrency(target.netReceipts, amount.netReceipts);
};

const addCurrency = (current: number, addition: number): number =>
  Number((current + addition).toFixed(2));

const parseAmount = (value: number | string): number => {
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    throw new Error("The report query returned an invalid financial amount.");
  }
  return amount;
};

export const aggregateRoomFinancialMovements = (
  roomIds: string[],
  movements: RoomFinancialMovement[]
): {
  byRoom: Map<string, RoomFinancialAmounts>;
  unallocated: RoomFinancialAmounts;
  totals: RoomFinancialAmounts;
} => {
  const byRoom = new Map(roomIds.map((roomId) => [roomId, emptyAmounts()]));
  const unallocated = emptyAmounts();

  for (const movement of movements) {
    const amount = parseAmount(movement.amount);
    const target = movement.roomId
      ? byRoom.get(movement.roomId) ?? unallocated
      : unallocated;

    if (movement.movementType === "REFUND") {
      target.cancellationRefunds = addCurrency(target.cancellationRefunds, amount);
      target.netReceipts = addCurrency(target.netReceipts, -amount);
      continue;
    }

    const methodBucket = getReceiptMethodBucket(movement.paymentMethod ?? "");
    target[methodBucket] = addCurrency(target[methodBucket], amount);
    target.totalReceipts = addCurrency(target.totalReceipts, amount);
    target.netReceipts = addCurrency(target.netReceipts, amount);
  }

  const totals = emptyAmounts();
  for (const amounts of byRoom.values()) addAmount(totals, amounts);
  addAmount(totals, unallocated);
  return { byRoom, unallocated, totals };
};

const roomInventoryQuery = `
  SELECT
    r.id AS room_id,
    r.room_number,
    COALESCE(rc.category_name, 'Uncategorized') AS category_name
  FROM rooms r
  LEFT JOIN room_categories rc ON rc.id = r.category_id
  WHERE r.is_active = TRUE
    AND UPPER(r.room_usage) = 'GUEST'
`;

const stayIntervalsQuery = `
  WITH report_period AS (
    SELECT $1::DATE AS period_start, $2::DATE AS end_exclusive
  )
  SELECT
    a.room_id,
    arrival.check_in_date::TEXT AS check_in_date,
    COALESCE(departure.check_out_date, a.released_at::DATE)::TEXT AS check_out_date,
    UPPER(b.booking_status)::TEXT AS booking_status
  FROM allotments a
  INNER JOIN bookings b ON b.id = a.booking_id
  CROSS JOIN report_period rp
  CROSS JOIN LATERAL (
    SELECT MIN(ci.check_in_time)::DATE AS check_in_date
    FROM check_ins ci
    WHERE ci.allotment_id = a.id
  ) arrival
  LEFT JOIN LATERAL (
    SELECT MIN(co.check_out_time)::DATE AS check_out_date
    FROM check_outs co
    WHERE co.allotment_id = a.id
  ) departure ON TRUE
  WHERE arrival.check_in_date IS NOT NULL
    AND UPPER(b.booking_status) NOT IN ('CANCELLED', 'NO_SHOW')
    AND arrival.check_in_date < rp.end_exclusive
    AND GREATEST(
      COALESCE(departure.check_out_date, a.released_at::DATE, rp.end_exclusive),
      arrival.check_in_date + 1
    ) > rp.period_start
`;

const financialMovementsQuery = `
  WITH report_period AS (
    SELECT $1::DATE AS period_start, $2::DATE AS end_exclusive
  ),
  booking_room_map AS (
    SELECT
      a.booking_id,
      CASE
        WHEN COUNT(DISTINCT a.room_id) = 1 THEN MIN(a.room_id::TEXT)::UUID
      END AS room_id
    FROM allotments a
    GROUP BY a.booking_id
  ),
  receipts AS (
    SELECT
      room_map.room_id,
      'RECEIPT'::TEXT AS movement_type,
      UPPER(p.payment_method)::TEXT AS payment_method,
      SUM(p.amount)::NUMERIC AS amount
    FROM payments p
    LEFT JOIN booking_room_map room_map ON room_map.booking_id = p.booking_id
    CROSS JOIN report_period rp
    WHERE p.payment_date >= rp.period_start
      AND p.payment_date < rp.end_exclusive
      AND UPPER(p.payment_status) = ANY($3::TEXT[])
    GROUP BY room_map.room_id, UPPER(p.payment_method)
  )
  SELECT room_id, movement_type, payment_method, amount FROM receipts
`;

const cancellationRefundsQuery = `
  WITH report_period AS (
    SELECT $1::DATE AS period_start, $2::DATE AS end_exclusive
  ),
  booking_room_map AS (
    SELECT
      a.booking_id,
      CASE
        WHEN COUNT(DISTINCT a.room_id) = 1 THEN MIN(a.room_id::TEXT)::UUID
      END AS room_id
    FROM allotments a
    GROUP BY a.booking_id
  )
  SELECT
    room_map.room_id,
    UPPER(r.refund_status)::TEXT AS refund_status,
    r.processed_at::DATE::TEXT AS processed_date,
    EXISTS (
      SELECT 1 FROM refund_memos memo WHERE memo.refund_id = r.id
    ) AS has_memo,
    EXISTS (
      SELECT 1 FROM booking_cancellations cancellation
      WHERE cancellation.refund_id = r.id
    ) AS is_cancellation,
    r.refund_amount::NUMERIC AS amount
  FROM refunds r
  LEFT JOIN booking_room_map room_map ON room_map.booking_id = r.booking_id
  CROSS JOIN report_period rp
  WHERE r.processed_at IS NOT NULL
    AND r.processed_at::DATE >= rp.period_start
    AND r.processed_at::DATE < rp.end_exclusive
`;

const relationshipGuestsQuery = `
  SELECT DISTINCT
    ci.guest_id::TEXT AS guest_id,
    g.relationship
  FROM check_ins ci
  INNER JOIN bookings b ON b.id = ci.booking_id
  INNER JOIN guests g ON g.id = ci.guest_id
  WHERE ci.check_in_time >= $1::DATE
    AND ci.check_in_time < $2::DATE
    AND b.approval_status = 'APPROVED'
    AND b.acceptance_status = 'ACCEPTED'
    AND UPPER(b.booking_status) NOT IN ('CANCELLED', 'NO_SHOW')
`;

const currentOccupantsQuery = `
  SELECT DISTINCT
    ci.guest_id::TEXT AS guest_id,
    g.relationship
  FROM check_ins ci
  INNER JOIN bookings b ON b.id = ci.booking_id
  INNER JOIN guests g ON g.id = ci.guest_id
  WHERE ci.check_in_time <= CURRENT_TIMESTAMP
    AND b.approval_status = 'APPROVED'
    AND b.acceptance_status = 'ACCEPTED'
    AND UPPER(b.booking_status) NOT IN ('CANCELLED', 'NO_SHOW')
    AND NOT EXISTS (
      SELECT 1
      FROM check_outs co
      WHERE co.allotment_id = ci.allotment_id
        AND co.check_out_time <= CURRENT_TIMESTAMP
    )
`;

export const getRoomFinancialReport = async (
  periodType: RoomFinancialPeriod,
  date: string | undefined,
  financialYearStart: number | undefined,
  db: ReportDbConnection = pool
): Promise<RoomFinancialReport> => {
  const range = getRoomFinancialPeriodRange(periodType, date, financialYearStart);
  const [roomResult, stayResult, movementResult, refundResult, relationshipResult, currentOccupantResult] = await Promise.all([
    db.query<RoomOccupancyRow>(roomInventoryQuery),
    db.query<StayIntervalRow>(stayIntervalsQuery, [range.periodStart, range.endExclusive]),
    db.query<FinancialMovementRow>(financialMovementsQuery, [
      range.periodStart,
      range.endExclusive,
      successfulPaymentStatuses,
    ]),
    db.query<CancellationRefundRow>(cancellationRefundsQuery, [
      range.periodStart,
      range.endExclusive,
    ]),
    db.query<RelationshipGuestRow>(relationshipGuestsQuery, [
      range.periodStart,
      range.endExclusive,
    ]),
    periodType === "WEEKLY"
      ? db.query<RelationshipGuestRow>(currentOccupantsQuery)
      : Promise.resolve(null),
  ]);

  const occupiedDaysByRoom = countOccupiedRoomDays(
    roomResult.rows.map((row) => row.room_id),
    stayResult.rows.map((row) => ({
      roomId: row.room_id,
      checkInDate: row.check_in_date,
      checkOutDate: row.check_out_date,
      bookingStatus: row.booking_status,
    })),
    range
  );
  const occupancyRows = [...roomResult.rows]
    .sort((left, right) => compareRoomFinancialOrder(left.room_number, right.room_number))
    .map((row) => ({
      roomId: row.room_id,
      roomNumber: row.room_number,
      categoryName: row.category_name,
      occupiedDays: occupiedDaysByRoom.get(row.room_id) ?? 0,
      periodDays: range.periodDays,
    }));
  const eligibleRefundMovements = refundResult.rows
    .filter((refund) => isReportableCancellationRefund({
      refundStatus: refund.refund_status,
      processedDate: refund.processed_date,
      hasMemo: refund.has_memo,
      isCancellation: refund.is_cancellation,
    }, range))
    .map((refund) => ({
      roomId: refund.room_id,
      movementType: "REFUND" as const,
      paymentMethod: null,
      amount: refund.amount,
    }));
  const money = aggregateRoomFinancialMovements(
    occupancyRows.map((room) => room.roomId),
    [
      ...movementResult.rows.map((row) => ({
        roomId: row.room_id,
        movementType: row.movement_type,
        paymentMethod: row.payment_method,
        amount: row.amount,
      })),
      ...eligibleRefundMovements,
    ]
  );
  const rooms = occupancyRows.map((room) => {
    const amounts = money.byRoom.get(room.roomId);
    if (!amounts) {
      throw new Error(`Room financial totals were not initialized for room ${room.roomId}.`);
    }
    return { ...room, ...amounts };
  });

  const totals = {
    ...money.totals,
    occupiedDays: 0,
    availableRoomDays: rooms.length * range.periodDays,
  };
  for (const room of rooms) {
    totals.occupiedDays += room.occupiedDays;
  }

  return {
    periodType,
    periodStart: range.periodStart,
    periodEnd: range.periodEnd,
    periodDays: range.periodDays,
    ...(periodType === "ANNUAL" ? { financialYearStart } : {}),
    rooms,
    unallocated: money.unallocated,
    relationshipTotals: countGuestRelationships(relationshipResult.rows.map((row) => ({
      guestId: row.guest_id,
      relationship: row.relationship,
    }))),
    ...(currentOccupantResult ? {
      currentOccupantTotals: countGuestRelationships(
        currentOccupantResult.rows.map((row) => ({
          guestId: row.guest_id,
          relationship: row.relationship,
        }))
      ),
    } : {}),
    totals,
    notes: [
      "Online receipts include both UPI and ONLINE payment methods; CASH and CHEQUE remain separate, and unrecognized methods appear under Other.",
      "Booking-level receipts and refunds are assigned to a room only when that booking has one room assignment and the room is active guest-use inventory; ambiguous, inactive, or non-guest-room amounts are shown as unallocated.",
      "Room-day denominators use the current active guest-room inventory because historical room activation and maintenance snapshots are not stored.",
      "Occupied days use actual check-ins, with check-in date included and check-out date excluded; a same-day stay counts as one day. Cancelled and no-show bookings are excluded.",
      "Cancellation refunds include only APPROVED refunds with an issued memo, dated by processed_at.",
    ],
  };
};
