import type { Pool, PoolClient, QueryResultRow } from "pg";

type Queryable = Pick<Pool | PoolClient, "query">;

export interface AuditActor {
  id: string | null;
  name: string;
  username: string | null;
  sessionId: string | null;
}

export interface ActivityInput {
  actor: AuditActor;
  activityType: string;
  actionResult: "SUCCESS" | "FAILED";
  bookingId?: string | null;
  bookingReference?: string | null;
  relatedTransactionId?: string | null;
  details?: Record<string, unknown>;
}

export interface BookingAuditSnapshot extends QueryResultRow {
  booking_reference: string;
  booking_person_name: string | null;
  check_in_date: string | null;
  expected_check_out_date: string | null;
  booking_status: string | null;
  approval_status: string | null;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const isAuditUuid = (value: unknown): value is string =>
  typeof value === "string" && uuidPattern.test(value);

export const getActivityType = (method: string, rawPath: string): string => {
  const path = rawPath.split("?")[0].replace(/\/+$/, "").toLowerCase() || "/";
  const verb = method.toUpperCase();

  if (path === "/api/auth/logout") return "LOGOUT";
  if (path === "/api/bookings" && verb === "POST") return "BOOKING_CREATED";
  if (/^\/api\/bookings\/[^/]+$/.test(path) && ["PUT", "PATCH"].includes(verb)) return "BOOKING_MODIFIED";
  if (/^\/api\/bookings\/[^/]+\/progress$/.test(path)) return "BOOKING_PROGRESS_UPDATED";
  if (path === "/api/booking-cancellations" && verb === "POST") return "BOOKING_CANCELLED";
  if (path.startsWith("/api/check-ins/") && verb === "POST") {
    return path.includes("bed") ? "BED_WISE_CHECK_IN" : "CHECK_IN";
  }
  if (path.startsWith("/api/check-outs/") && verb === "POST") {
    return path.includes("bed") ? "BED_WISE_CHECK_OUT" : "CHECK_OUT";
  }
  if (path === "/api/payments" && verb === "POST") return "PAYMENT_RECEIVED";
  if (path === "/api/invoices" && verb === "POST") return "INVOICE_GENERATED";
  if (path === "/api/bills" && verb === "POST") return "FINAL_BILL_GENERATED";
  if (path === "/api/refunds/pre-checkout" && verb === "POST") return "REFUND_MEMO_SAVED";
  if (/^\/api\/refunds\/[^/]+\/process$/.test(path) && verb === "POST") return "REFUND_PROCESSED";
  if (path.startsWith("/api/refunds/") && verb === "POST") return "REFUND_INITIATED";
  if (path.includes("/housekeeping/") && path.endsWith("/complete")) return "CLEANING_COMPLETED";
  if (path.includes("/housekeeping/") && path.includes("/assign")) return "HOUSEKEEPING_ASSIGNED";
  if (path.includes("/housekeeping/") && verb !== "GET") return "HOUSEKEEPING_UPDATED";
  if (path.includes("/api/acceptances/") && verb !== "GET") return "ACCOMMODATION_ACCEPTANCE_UPDATED";
  if (path.includes("/api/approvals/") && verb !== "GET") return "BOOKING_APPROVAL_UPDATED";
  if (path.includes("/api/allotments/") && verb !== "GET") return "ALLOTMENT_UPDATED";
  if (verb === "DELETE") return "RECORD_DELETED";
  if (["POST", "PUT", "PATCH"].includes(verb)) return "OTHER_ACTION";
  return "OTHER_ACTION";
};

const allowedDetailKeys = new Set([
  "booking_id",
  "guest_id",
  "allotment_id",
  "bed_id",
  "room_id",
  "payment_id",
  "refund_id",
  "invoice_id",
  "amount",
  "total_amount",
  "refund_amount",
  "payment_method",
  "checkout_type",
  "invoice_type",
]);

export const sanitizeActivityDetails = (
  value: unknown,
  statusCode?: number,
): Record<string, unknown> => {
  const details: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, detail] of Object.entries(value)) {
      if (!allowedDetailKeys.has(key.toLowerCase())) continue;
      if (typeof detail === "string" || typeof detail === "number" || typeof detail === "boolean") {
        details[key] = typeof detail === "string" ? detail.slice(0, 120) : detail;
      } else if (Array.isArray(detail)) {
        details[key] = detail.filter((item): item is string | number =>
          typeof item === "string" || typeof item === "number"
        ).slice(0, 100);
      }
    }
  }
  if (statusCode !== undefined) details.http_status = statusCode;
  return details;
};

export const getBookingAuditSnapshot = async (
  db: Queryable,
  bookingId: string,
): Promise<BookingAuditSnapshot | null> => {
  if (!isAuditUuid(bookingId)) return null;
  const result = await db.query<BookingAuditSnapshot>(
    `SELECT booking.booking_reference,
            member.full_name AS booking_person_name,
            booking.check_in_date::text,
            booking.expected_check_out_date::text,
            booking.booking_status,
            booking.approval_status
       FROM public.bookings booking
       LEFT JOIN public.booking_service_members member
         ON member.booking_id = booking.id
       WHERE booking.id = $1`,
    [bookingId],
  );
  return result.rows[0] ?? null;
};

export const diffBookingAuditSnapshots = (
  before: BookingAuditSnapshot | null,
  after: BookingAuditSnapshot | null,
): Record<string, { previous: string | null; updated: string | null }> => {
  if (!before || !after) return {};
  const labels: Array<[keyof BookingAuditSnapshot, string]> = [
    ["booking_person_name", "Applicant Name"],
    ["check_in_date", "Check-in Date"],
    ["expected_check_out_date", "Expected Check-out Date"],
    ["booking_status", "Booking Status"],
    ["approval_status", "Approval Status"],
  ];
  const changes: Record<string, { previous: string | null; updated: string | null }> = {};
  for (const [key, label] of labels) {
    const previous = before[key] == null ? null : String(before[key]);
    const updated = after[key] == null ? null : String(after[key]);
    if (previous !== updated) changes[label] = { previous, updated };
  }
  return changes;
};

export const recordReceptionistActivity = async (
  db: Queryable,
  input: ActivityInput,
): Promise<void> => {
  const bookingId = isAuditUuid(input.bookingId) ? input.bookingId : null;
  const bookingReference = input.bookingReference ??
    (bookingId ? (await getBookingAuditSnapshot(db, bookingId))?.booking_reference ?? null : null);
  await db.query(
    `INSERT INTO public.receptionist_activity_logs (
       user_id, receptionist_name, receptionist_username, session_id,
       booking_id, booking_reference, activity_type, details,
       action_result, related_transaction_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
    [
      input.actor.id,
      input.actor.name || "Unknown",
      input.actor.username,
      isAuditUuid(input.actor.sessionId) ? input.actor.sessionId : null,
      bookingId,
      bookingReference,
      input.activityType.slice(0, 80),
      JSON.stringify(input.details ?? {}),
      input.actionResult,
      input.relatedTransactionId?.slice(0, 120) ?? null,
    ],
  );
};

export const markInterruptedReceptionistSessions = async (db: Queryable): Promise<number> => {
  const result = await db.query(
    `UPDATE public.receptionist_sessions
        SET status = 'INTERRUPTED',
            interrupted_at = CURRENT_TIMESTAMP
      WHERE status = 'ACTIVE'
        AND last_activity_at < CURRENT_TIMESTAMP - INTERVAL '2 minutes'
      RETURNING id, user_id`,
  );
  return result.rowCount ?? 0;
};
