import { Router, Request, Response } from "express";
import type { PoolClient } from "pg";
import { pool } from "../config/db.js";
import { resolveActualCheckInTimestamp } from "../services/checkInAccounting.js";
import { arrivalEligibilitySql, BOOKING_CHECK_IN_TIME, BOOKING_TIME_ZONE, isBookingTime } from "../services/bookingSchedule.js";
import { getSuccessfulPaymentStatus } from "../services/successfulPaymentStatus.js";

const router = Router();

// Match the cancellation lock order: booking first, then allotments and rooms.
async function lockBookingForCheckIn(client: PoolClient, bookingId: string, res: Response) {
  const { rows } = await client.query(
    `SELECT b.id, b.booking_reference, b.booking_status, b.approval_status, b.acceptance_status,
            b.check_in_date::text AS check_in_date, b.expected_check_out_date,
            progress.progress_data ->> 'check_in_time' AS expected_check_in_time
     FROM bookings b LEFT JOIN booking_workflow_progress progress ON progress.booking_id = b.id
     WHERE b.id = $1 FOR UPDATE OF b`,
    [bookingId]
  );
  const booking = rows[0];
  if (!booking || booking.booking_status === "CANCELLED") {
    await client.query("ROLLBACK");
    if (!booking) {
      res.status(404).json({ message: "Booking was not found." });
    } else {
      res.status(409).json({ message: "A cancelled booking cannot be checked in." });
    }
    return;
  }
  return booking;
}

const localNow = "(statement_timestamp() AT TIME ZONE $2::text)";
const arrivalTime = (value: unknown) => isBookingTime(value) ? value : BOOKING_CHECK_IN_TIME;
const arrivalMessage = (preCheckIn: boolean, time: string) => preCheckIn
  ? `Pre Check-in is available before ${time} IST on the scheduled arrival date.`
  : `Check-in is available from ${time} IST on the scheduled arrival date.`;
const validCreditMemoBookingSql = (bookingId: "b.id" | "$1") => `
  EXISTS (
    SELECT 1
    FROM credit_memo_settlements memo
    INNER JOIN booking_pricing pricing ON pricing.booking_id = memo.booking_id
    WHERE memo.booking_id = ${bookingId}
      AND memo.original_amount = pricing.total_amount
      AND NOT EXISTS (SELECT 1 FROM payments WHERE booking_id = memo.booking_id)
      AND NOT EXISTS (SELECT 1 FROM booking_invoices WHERE booking_id = memo.booking_id)
  )
`;

/* =========================================
   GET ELIGIBLE GUESTS FOR CHECK-IN

   Every accommodation type requires approval,
   acceptance, a successful payment and an invoice.

   Already checked-in guests are NOT returned.
========================================= */

router.get(
  "/eligible",
  async (
    _req: Request,
    res: Response
  ): Promise<void> => {

    try {

      const successfulPaymentStatus =
        await getSuccessfulPaymentStatus(pool);

      const result = await pool.query(`
        SELECT
          a.id AS allotment_id,
          a.booking_id,
          b.booking_reference,
          sm.full_name AS booking_person_name,
          sm.mobile_number AS booking_person_mobile,
          sm.address AS booking_person_address,
          sm.structured_address AS booking_person_structured_address,
          sm.service_number,
          sm.rank,
          sm.applicant_type,
          sm.email,
          RIGHT(sm.aadhaar_number, 4) AS aadhaar_last4,
          EXISTS (
            SELECT 1
            FROM booking_documents document
            WHERE document.booking_id = b.id
              AND document.person_type = 'BOOKING_PERSON'
          ) AS applicant_has_document,

          a.guest_id,
          g.guest_name,
          g.mobile_number,
          g.email AS guest_email,
          g.address AS guest_address,
          g.guest_category,
          g.relationship,
          g.age,
          g.gender,
          RIGHT(g.aadhaar_number, 4) AS guest_aadhaar_last4,
          EXISTS (
            SELECT 1
            FROM booking_documents document
            WHERE document.booking_id = b.id
              AND document.guest_id = g.id
          ) AS guest_has_document,

          bp.guest_type,
          bp.total_amount AS booking_total,
          payments.amount_paid,
          payments.payment_method,
          payments.transaction_number,
          invoice.invoice_number,
          invoice.invoice_type,
          invoice.invoice_date,
          invoice.invoice_amount,

          a.room_id,
          r.room_number,
          rc.category_name,
          r.gender_restriction,
          r.allowed_gender,

          a.bed_id,
          bd.bed_number,

          b.check_in_date::text AS check_in_date,
          b.expected_check_out_date::text AS expected_check_out_date,
          b.booking_status,
          b.approval_status,
          stay.progress_data ->> 'check_in_time' AS expected_check_in_time,
          stay.progress_data ->> 'expected_check_out_time' AS expected_check_out_time,

          ${arrivalEligibilitySql(localNow, "b.check_in_date", "(stay.progress_data ->> 'check_in_time')", "$3::text")},
          current_stay.booking_reference AS blocking_booking_reference,
          current_stay.details AS blocking_reservation,
          EXISTS (
            SELECT 1
            FROM room_housekeeping_cycles cycle
            WHERE cycle.room_id = a.room_id
              AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
              AND (
                cycle.state = 'PENDING_ASSIGNMENT'
                OR cycle.auto_available_at > (
                  (b.check_in_date::text || ' ' ||
                    COALESCE(NULLIF(stay.progress_data ->> 'check_in_time', ''), $3::text)
                  )::timestamp AT TIME ZONE $2::text
                )
              )
          ) AS housekeeping_incomplete,

          b.approval_status,
          b.acceptance_status,
          a.allotment_status,

          CASE
            WHEN ci.id IS NOT NULL
              THEN 'CHECKED_IN'
            ELSE 'NOT_CHECKED_IN'
          END AS check_in_status

        FROM allotments a

        INNER JOIN bookings b
          ON b.id = a.booking_id

        LEFT JOIN booking_service_members sm
          ON sm.booking_id = b.id

        LEFT JOIN booking_workflow_progress stay ON stay.booking_id = b.id
        LEFT JOIN booking_pricing bp ON bp.booking_id = b.id

        INNER JOIN guests g
          ON g.id = a.guest_id

        INNER JOIN rooms r
          ON r.id = a.room_id

        INNER JOIN room_categories rc
          ON rc.id = r.category_id

        LEFT JOIN beds bd
          ON bd.id = a.bed_id

        LEFT JOIN LATERAL (
          SELECT
            COALESCE(SUM(p.amount), 0) AS amount_paid,
            STRING_AGG(DISTINCT p.payment_method, ', ' ORDER BY p.payment_method) AS payment_method,
            STRING_AGG(DISTINCT p.transaction_number, ', ' ORDER BY p.transaction_number)
              FILTER (WHERE p.transaction_number IS NOT NULL) AS transaction_number
          FROM payments p
          WHERE p.booking_id = b.id
            AND p.payment_status = $1
        ) payments ON TRUE

        LEFT JOIN LATERAL (
          SELECT
            bi.invoice_number,
            bi.invoice_type,
            bi.invoice_date::text AS invoice_date,
            bi.amount AS invoice_amount
          FROM booking_invoices bi
          WHERE bi.booking_id = b.id
          ORDER BY bi.created_at DESC, bi.invoice_date DESC
          LIMIT 1
        ) invoice ON TRUE

        LEFT JOIN check_ins ci
          ON ci.allotment_id = a.id

        LEFT JOIN LATERAL (
          SELECT previous_booking.booking_reference, jsonb_build_object(
            'booking_reference', previous_booking.booking_reference,
            'guest_name', previous_guest.guest_name,
            'mobile_number', previous_guest.mobile_number,
            'check_in_date', previous_booking.check_in_date,
            'actual_check_in_at', to_char(arrival.check_in_time, 'YYYY-MM-DD"T"HH24:MI:SS'),
            'expected_check_out_date', previous_booking.expected_check_out_date,
            'expected_check_out_time', previous_stay.progress_data ->> 'expected_check_out_time'
          ) AS details
          FROM allotments previous_allotment
          JOIN bookings previous_booking ON previous_booking.id = previous_allotment.booking_id
          LEFT JOIN booking_workflow_progress previous_stay ON previous_stay.booking_id = previous_booking.id
          JOIN check_ins arrival ON arrival.allotment_id = previous_allotment.id
          JOIN guests previous_guest ON previous_guest.id = previous_allotment.guest_id
          WHERE previous_allotment.room_id = a.room_id
            AND previous_allotment.booking_id <> a.booking_id
            AND previous_allotment.allotment_status = 'ALLOTTED'
            AND (a.bed_id IS NULL OR previous_allotment.bed_id IS NULL OR previous_allotment.bed_id = a.bed_id)
            AND NOT EXISTS (SELECT 1 FROM check_outs departure WHERE departure.allotment_id = previous_allotment.id)
          ORDER BY arrival.check_in_time DESC
          LIMIT 1
        ) current_stay ON TRUE

        WHERE
          a.allotment_status = 'ALLOTTED'

          /*
           * IMPORTANT:
           *
           * Already checked-in guests must NOT
           * appear in the eligible list again.
           */
          AND ci.id IS NULL
          AND b.approval_status = 'APPROVED'
          AND b.acceptance_status = 'ACCEPTED'
          AND (
            EXISTS (
              SELECT 1
              FROM payments p
              INNER JOIN booking_invoices bi
                ON bi.payment_id = p.id
               AND bi.booking_id = p.booking_id
              WHERE p.booking_id = b.id
                AND p.payment_status = $1
            )
            OR ${validCreditMemoBookingSql("b.id")}
          )

        ORDER BY
          b.check_in_date ASC,
          r.room_number ASC,
          bd.bed_number ASC,
          g.guest_name ASC
      `, [
        successfulPaymentStatus,
        BOOKING_TIME_ZONE,
        BOOKING_CHECK_IN_TIME,
      ]);

      res.json({
        guests: result.rows,
      });

    } catch (error) {

      console.error(
        "GET /api/check-ins/eligible error:",
        error
      );

      res.status(500).json({
        message:
          "Unable to load guests eligible for check-in.",
      });

    }
  }
);

router.post("/cancel-beds", async (req: Request, res: Response) => {
  if (!["ADMIN", "RECEPTIONIST"].includes(req.authUser?.role ?? "")) {
    return res.status(403).json({ message: "Bed cancellation access is required." });
  }

  const bookingId = String(req.body?.booking_id ?? "");
  const allotmentIds = Array.isArray(req.body?.allotment_ids)
    ? (req.body.allotment_ids as unknown[]).map((id: unknown) => String(id))
    : [];
  const uuidPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
  if (!uuidPattern.test(bookingId) || allotmentIds.length === 0 || allotmentIds.some(id => !uuidPattern.test(id))) {
    return res.status(400).json({ message: "Select a booking and one or more valid beds to cancel." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const bookingResult = await client.query(
      `SELECT id, booking_status FROM bookings WHERE id = $1 FOR UPDATE`,
      [bookingId]
    );
    const booking = bookingResult.rows[0];
    if (!booking) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "Booking was not found." });
    }
    if (booking.booking_status === "CANCELLED") {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "A cancelled booking cannot be changed." });
    }

    const allotmentsResult = await client.query<{
      id: string; guest_id: string; room_id: string; bed_id: string;
    }>(
      `SELECT id, guest_id, room_id, bed_id
       FROM allotments
       WHERE booking_id = $1
         AND id = ANY($2::uuid[])
         AND allotment_status = 'ALLOTTED'
         AND bed_id IS NOT NULL
       FOR UPDATE`,
      [bookingId, allotmentIds]
    );
    if (allotmentsResult.rowCount !== allotmentIds.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "One or more selected beds are no longer cancellable." });
    }
    const checkedIn = await client.query(
      `SELECT 1 FROM check_ins ci
       JOIN allotments a ON a.id = ci.allotment_id
       WHERE a.id = ANY($1::uuid[])
       LIMIT 1`,
      [allotmentIds]
    );
    if (checkedIn.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Checked-in beds cannot be cancelled." });
    }

    const remaining = await client.query(
      `SELECT 1 FROM allotments
       WHERE booking_id = $1
         AND allotment_status = 'ALLOTTED'
         AND id <> ALL($2::uuid[])
       LIMIT 1`,
      [bookingId, allotmentIds]
    );
    if (!remaining.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Use booking cancellation when cancelling every bed in the booking." });
    }

    const selected = allotmentsResult.rows;
    await client.query(
      `UPDATE allotments SET allotment_status = 'RELEASED', released_at = $2
       WHERE id = ANY($1::uuid[])`,
      [allotmentIds, new Date()]
    );
    await client.query(
      `UPDATE booking_acceptances SET acceptance_status = 'REJECTED'
       WHERE booking_id = $1 AND guest_id = ANY($2::uuid[])`,
      [bookingId, selected.map(item => item.guest_id)]
    );

    const roomIds = [...new Set(selected.map(item => item.room_id))];
    const bedIds = selected.map(item => item.bed_id);
    await client.query(
      "SELECT id FROM rooms WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
      [roomIds]
    );
    await client.query(
      `WITH stays AS (
         SELECT a.room_id, a.bed_id, ci.id IS NOT NULL AS occupied
         FROM allotments a
         LEFT JOIN check_ins ci ON ci.allotment_id = a.id
         LEFT JOIN check_outs co ON co.allotment_id = a.id
         WHERE a.room_id = ANY($1::uuid[])
           AND (a.allotment_status = 'ALLOTTED' OR ci.id IS NOT NULL)
           AND co.id IS NULL
       )
       UPDATE beds b SET bed_status = CASE
         WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = b.room_id
           AND (s.bed_id IS NULL OR s.bed_id = b.id) AND s.occupied) THEN 'OCCUPIED'
         WHEN EXISTS (
           SELECT 1 FROM bed_housekeeping_cycles c
             WHERE c.bed_id = b.id
             AND c.state = 'CLEANING'
             AND c.auto_available_at > CURRENT_TIMESTAMP
         ) THEN 'CLEANING'
         WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = b.room_id
           AND (s.bed_id IS NULL OR s.bed_id = b.id)) THEN 'BOOKED'
         ELSE 'AVAILABLE'
       END
       WHERE b.id = ANY($2::uuid[])`,
      [roomIds, bedIds]
    );
    await client.query(
      `WITH stays AS (
         SELECT a.room_id, a.bed_id, ci.id IS NOT NULL AS occupied
         FROM allotments a
         LEFT JOIN check_ins ci ON ci.allotment_id = a.id
         LEFT JOIN check_outs co ON co.allotment_id = a.id
         WHERE a.room_id = ANY($1::uuid[])
           AND (a.allotment_status = 'ALLOTTED' OR ci.id IS NOT NULL)
           AND co.id IS NULL
       )
       UPDATE rooms r SET room_status = CASE
         WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = r.id AND s.occupied) THEN 'OCCUPIED'
         WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = r.id) THEN 'BOOKED'
         ELSE 'AVAILABLE'
       END, updated_at = CURRENT_TIMESTAMP
       WHERE r.id = ANY($1::uuid[])`,
      [roomIds]
    );

    await client.query("COMMIT");
    return res.json({ success: true, cancelled_bed_count: selected.length });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Cancel check-in beds error:", error);
    return res.status(500).json({ message: "Unable to cancel the selected beds." });
  } finally {
    client.release();
  }
});

router.post(
  "/room",
  async (req: Request, res: Response): Promise<void> => {
    const { booking_id, room_id, checked_in_by, remarks, pre_check_in, guest_ids } = req.body;
    let requestedCheckInAt: string | null = null;
    if (pre_check_in === true && typeof req.body.actual_check_in_at === "string") {
      const value = req.body.actual_check_in_at;
      if (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:00$/.test(value) || Number.isNaN(Date.parse(`${value}+05:30`))) {
        res.status(400).json({ message: "Invalid Pre Check-in date or time." }); return;
      }
      requestedCheckInAt = value;
    }
    const selectedGuestIds = Array.isArray(guest_ids)
      ? guest_ids.filter((id: unknown): id is string => typeof id === "string")
      : null;
    if (selectedGuestIds !== null && selectedGuestIds.length === 0) {
      res.status(400).json({ message: "Select at least one guest to check in." });
      return;
    }
    if (pre_check_in === true && !["ADMIN", "RECEPTIONIST"].includes(req.authUser?.role ?? "")) {
      res.status(403).json({ message: "Only administrators and receptionists can record Pre Check-in." });
      return;
    }
    if (!booking_id || !room_id || !checked_in_by) {
      res.status(400).json({
        message: "Booking, room and checking-in user are required.",
      });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const booking = await lockBookingForCheckIn(client, booking_id, res);
      if (!booking) return;

      const allotmentsResult = await client.query(
        `
        SELECT a.id, a.guest_id, a.room_id
        FROM allotments a
        WHERE a.booking_id = $1
          AND a.room_id = $2
          AND a.bed_id IS NULL
          AND a.allotment_status = 'ALLOTTED'
          AND ($3::uuid[] IS NULL OR a.guest_id = ANY($3::uuid[]))
        ORDER BY a.guest_id
        FOR UPDATE
        `,
        [booking_id, room_id, selectedGuestIds]
      );
      if (allotmentsResult.rowCount === 0) {
        await client.query("ROLLBACK");
        res.status(404).json({ message: "No active room allotments were found." });
        return;
      }

      await client.query("SELECT id FROM rooms WHERE id = $1 FOR UPDATE", [room_id]);

      if (booking.approval_status !== "APPROVED" || booking.acceptance_status !== "ACCEPTED") {
        await client.query("ROLLBACK");
        res.status(403).json({
          message: "Room check-in requires an approved booking and accepted accommodation.",
          approval_status: booking.approval_status,
          acceptance_status: booking.acceptance_status,
        });
        return;
      }

      const paymentStatus = await getSuccessfulPaymentStatus(client);
      const paymentResult = await client.query(
        `
        SELECT EXISTS (
          SELECT 1
          FROM payments p
          INNER JOIN booking_invoices bi
            ON bi.payment_id = p.id AND bi.booking_id = p.booking_id
          WHERE p.booking_id = $1 AND p.payment_status = $2
        ) OR ${validCreditMemoBookingSql("$1")} AS eligible
        `,
        [booking_id, paymentStatus]
      );
      if (!paymentResult.rows[0].eligible) {
        await client.query("ROLLBACK");
        res.status(403).json({ message: "Check-in requires a successful payment with its invoice or a valid Credit Memo booking." });
        return;
      }

      const turnoverResult = await client.query(
        `
        SELECT
          ${arrivalEligibilitySql(localNow, "$1::date", "$5::text", "$5::text")},
          EXISTS (
            SELECT 1
            FROM check_ins ci
            INNER JOIN allotments pa ON pa.id = ci.allotment_id
            LEFT JOIN check_outs co ON co.allotment_id = pa.id
            WHERE pa.room_id = $3
              AND pa.booking_id <> $4
              AND pa.bed_id IS NULL
              AND pa.allotment_status = 'ALLOTTED'
              AND co.id IS NULL
          ) AS previous_guest_present,
          EXISTS (
            SELECT 1
            FROM room_housekeeping_cycles cycle
            WHERE cycle.room_id = $3
              AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
              AND (
                cycle.state = 'PENDING_ASSIGNMENT'
                OR cycle.auto_available_at > CURRENT_TIMESTAMP
              )
          ) AS housekeeping_incomplete
        `,
        [booking.check_in_date, BOOKING_TIME_ZONE, room_id, booking_id, arrivalTime(booking.expected_check_in_time)]
      );
      const turnover = turnoverResult.rows[0];
      if (pre_check_in !== true && !turnover.check_in_available) {
        await client.query("ROLLBACK");
        res.status(409).json({ message: arrivalMessage(pre_check_in === true, arrivalTime(booking.expected_check_in_time)) });
        return;
      }
      if (turnover.previous_guest_present || turnover.housekeeping_incomplete) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message: turnover.previous_guest_present
            ? "Check-in is blocked until the previous guest has checked out."
            : "Check-in is blocked until housekeeping has cleared the room.",
        });
        return;
      }

      const userResult = await client.query(
        "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
        [checked_in_by]
      );
      if (userResult.rowCount === 0) {
        await client.query("ROLLBACK");
        res.status(403).json({ message: "The checking-in user was not found or is inactive." });
        return;
      }

      const allotmentIds = allotmentsResult.rows.map((row: { id: string }) => row.id);
      const existingResult = await client.query(
        "SELECT allotment_id FROM check_ins WHERE allotment_id = ANY($1::uuid[])",
        [allotmentIds]
      );
      const existingIds = new Set(existingResult.rows.map((row: { allotment_id: string }) => row.allotment_id));
      const pendingAllotments = allotmentsResult.rows.filter(
        (row: { id: string }) => !existingIds.has(row.id)
      );
      if (pendingAllotments.length === 0) {
        await client.query("ROLLBACK");
        res.status(409).json({ message: "All guests assigned to this room are already checked in." });
        return;
      }

      const checkIns = [];
      for (const allotment of pendingAllotments) {
        const inserted = await client.query(
          `
          INSERT INTO check_ins (booking_id, guest_id, allotment_id, check_in_time, checked_in_by, remarks, pre_check_in)
          VALUES ($1, $2, $3, COALESCE($7::timestamp, CURRENT_TIMESTAMP AT TIME ZONE $6::text), $4, $5, $8)
          RETURNING id, booking_id, guest_id, allotment_id, check_in_time,
            to_char(check_in_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS actual_check_in_at
          `,
          [booking_id, allotment.guest_id, allotment.id, checked_in_by, remarks ?? null, BOOKING_TIME_ZONE, requestedCheckInAt, pre_check_in === true]
        );
        checkIns.push(inserted.rows[0]);
      }

      await client.query(
        "UPDATE rooms SET room_status = 'OCCUPIED', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
        [room_id]
      );

      const bookingGuestCounts = await client.query(
        `
        SELECT
          (SELECT COUNT(*)::INTEGER FROM booking_guests WHERE booking_id = $1) AS total_guests,
          (SELECT COUNT(*)::INTEGER FROM check_ins WHERE booking_id = $1) AS checked_in_guests
        `,
        [booking_id]
      );
      if (Number(bookingGuestCounts.rows[0].total_guests) > 0 &&
          Number(bookingGuestCounts.rows[0].checked_in_guests) >= Number(bookingGuestCounts.rows[0].total_guests)) {
        await client.query(
          "UPDATE bookings SET booking_status = 'CHECKED_IN', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
          [booking_id]
        );
      }

      await client.query("COMMIT");
      res.status(201).json({
        message: "All guests assigned to the room were checked in.",
        checkIns,
        checked_in_count: checkIns.length,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("POST /api/check-ins/room error:", error);
      res.status(500).json({ message: "Unable to complete room check-in." });
    } finally {
      client.release();
    }
  }
);

router.post(
  "/manual-room",
  async (req: Request, res: Response): Promise<void> => {
    if (req.authUser?.role !== "ADMIN" && req.authUser?.role !== "RECEPTIONIST") {
      res.status(403).json({ message: "Only administrators and receptionists can record a manual pre-checkin." });
      return;
    }

    const {
      booking_id,
      room_id,
      checked_in_by,
      actual_check_in_date,
      actual_check_in_time = "13:00",
      amount,
      payment_method = "CASH",
      remarks,
    } = req.body;
    if (!booking_id || !room_id || !checked_in_by || !actual_check_in_date) {
      res.status(400).json({ message: "Booking, room, user and actual check-in date are required." });
      return;
    }

    let actualCheckInTimestamp: string;
    try {
      actualCheckInTimestamp = resolveActualCheckInTimestamp(actual_check_in_date, actual_check_in_time);
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid check-in date or time." });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const booking = await lockBookingForCheckIn(client, booking_id, res);
      if (!booking) return;

      const allotmentsResult = await client.query(
        `
        SELECT a.id, a.guest_id
        FROM allotments a
        WHERE a.booking_id = $1 AND a.room_id = $2
          AND a.bed_id IS NULL AND a.allotment_status = 'ALLOTTED'
        ORDER BY a.guest_id
        FOR UPDATE
        `,
        [booking_id, room_id]
      );
      if (allotmentsResult.rowCount === 0) {
        await client.query("ROLLBACK");
        res.status(404).json({ message: "No active room allotments were found." });
        return;
      }
      await client.query("SELECT id FROM rooms WHERE id = $1 FOR UPDATE", [room_id]);

      if (booking.approval_status !== "APPROVED" || booking.acceptance_status !== "ACCEPTED") {
        await client.query("ROLLBACK");
        res.status(403).json({ message: "Manual room check-in requires an approved booking and accepted accommodation." });
        return;
      }
      const userResult = await client.query(
        "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
        [checked_in_by]
      );
      if (userResult.rowCount === 0) {
        await client.query("ROLLBACK");
        res.status(403).json({ message: "The checking-in user was not found or is inactive." });
        return;
      }

      const allotmentIds = allotmentsResult.rows.map((row: { id: string }) => row.id);
      const existingResult = await client.query(
        "SELECT allotment_id FROM check_ins WHERE allotment_id = ANY($1::uuid[])",
        [allotmentIds]
      );
      const existingIds = new Set(existingResult.rows.map((row: { allotment_id: string }) => row.allotment_id));
      const pendingAllotments = allotmentsResult.rows.filter(
        (row: { id: string }) => !existingIds.has(row.id)
      );
      if (pendingAllotments.length === 0) {
        await client.query("ROLLBACK");
        res.status(409).json({ message: "All guests assigned to this room are already checked in." });
        return;
      }

      const paymentStatus = await getSuccessfulPaymentStatus(client);
      const checkIns = [];
      for (const allotment of pendingAllotments) {
        const inserted = await client.query(
          `
          INSERT INTO check_ins (booking_id, guest_id, allotment_id, check_in_time, checked_in_by, remarks)
          VALUES ($1, $2, $3, $4, $5, $6)
          RETURNING id, booking_id, guest_id, allotment_id, check_in_time
          `,
          [
            booking_id,
            allotment.guest_id,
            allotment.id,
            actualCheckInTimestamp,
            checked_in_by,
            remarks ?? "Manual pre-checkin entry created by authorized staff.",
          ]
        );
        checkIns.push(inserted.rows[0]);
      }

      await client.query(
        "UPDATE rooms SET room_status = 'OCCUPIED', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
        [room_id]
      );
      if (Number(amount) > 0) {
        await client.query(
          `
          INSERT INTO payments (
            booking_id, amount, payment_method, transaction_number, payment_date, payment_status, remarks, received_by
          )
          VALUES ($1, $2, $3, NULL, $4, $5, $6, $7)
          `,
          [
            booking_id,
            Number(amount),
            String(payment_method || "CASH").toUpperCase(),
            actual_check_in_date,
            paymentStatus,
            remarks ? String(remarks).trim() : "Manual pre-checkin entry recorded by authorized staff.",
            checked_in_by,
          ]
        );
      }

      const bookingGuestCounts = await client.query(
        `
        SELECT
          (SELECT COUNT(*)::INTEGER FROM booking_guests WHERE booking_id = $1) AS total_guests,
          (SELECT COUNT(*)::INTEGER FROM check_ins WHERE booking_id = $1) AS checked_in_guests
        `,
        [booking_id]
      );
      if (Number(bookingGuestCounts.rows[0].total_guests) > 0 &&
          Number(bookingGuestCounts.rows[0].checked_in_guests) >= Number(bookingGuestCounts.rows[0].total_guests)) {
        await client.query(
          "UPDATE bookings SET booking_status = 'CHECKED_IN', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
          [booking_id]
        );
      }
      await client.query("COMMIT");
      res.status(201).json({
        message: "Manual pre-checkin recorded for all guests assigned to the room.",
        checkIns,
        checked_in_count: checkIns.length,
        payment_created: Number(amount) > 0,
        actual_check_in_time: actualCheckInTimestamp,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("POST /api/check-ins/manual-room error:", error);
      res.status(500).json({ message: "Unable to record manual room pre-checkin." });
    } finally {
      client.release();
    }
  }
);


/* =========================================
   POST MANUAL PRE-CHECKIN
========================================= */

router.post(
  "/manual",
  async (
    req: Request,
    res: Response
  ): Promise<void> => {
    if (
      req.authUser?.role !== "ADMIN" &&
      req.authUser?.role !== "RECEPTIONIST"
    ) {
      res.status(403).json({
        message: "Only administrators and receptionists can record a manual pre-checkin.",
      });
      return;
    }

    const {
      allotment_id,
      booking_id,
      guest_id,
      room_id,
      bed_id = null,
      checked_in_by,
      actual_check_in_date,
      actual_check_in_time = "13:00",
      amount,
      payment_method = "CASH",
      remarks,
    } = req.body;

    if (!allotment_id) {
      res.status(400).json({
        message: "Allotment ID is required.",
      });
      return;
    }

    if (!booking_id) {
      res.status(400).json({
        message: "Booking ID is required.",
      });
      return;
    }

    if (!guest_id) {
      res.status(400).json({
        message: "Guest ID is required.",
      });
      return;
    }

    if (!room_id) {
      res.status(400).json({
        message: "Room ID is required.",
      });
      return;
    }

    if (!checked_in_by) {
      res.status(400).json({
        message: "Checked-in user ID is required.",
      });
      return;
    }

    if (!actual_check_in_date) {
      res.status(400).json({
        message: "Actual check-in date is required.",
      });
      return;
    }

    const requestedBedId = bed_id || null;
    const actualCheckInTimestamp = resolveActualCheckInTimestamp(
      actual_check_in_date,
      actual_check_in_time
    );

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const booking = await lockBookingForCheckIn(client, booking_id, res);
      if (!booking) return;

      const allotmentResult = await client.query(
        `
        SELECT
          a.id,
          a.booking_id,
          a.guest_id,
          a.room_id,
          a.bed_id,
          a.allotment_status,
          r.room_number
        FROM allotments a
        INNER JOIN rooms r ON r.id = a.room_id
        WHERE a.id = $1
        FOR UPDATE
        `,
        [allotment_id]
      );

      if (allotmentResult.rows.length === 0) {
        await client.query("ROLLBACK");
        res.status(404).json({
          message: "The selected allotment was not found.",
        });
        return;
      }

      const allotment = allotmentResult.rows[0];

      if (allotment.allotment_status !== "ALLOTTED") {
        await client.query("ROLLBACK");
        res.status(400).json({
          message: "This allotment is no longer active.",
        });
        return;
      }

      if (
        allotment.booking_id !== booking_id ||
        allotment.guest_id !== guest_id ||
        allotment.room_id !== room_id ||
        allotment.bed_id !== requestedBedId
      ) {
        await client.query("ROLLBACK");
        res.status(400).json({
          message: "The manual check-in information does not match the active allotment.",
        });
        return;
      }

      if (booking.approval_status !== "APPROVED") {
        await client.query("ROLLBACK");
        res.status(403).json({
          message: "Manual pre-checkin is not allowed until the booking is approved.",
          approval_status: booking.approval_status,
          booking_reference: booking.booking_reference,
        });
        return;
      }

      if (booking.acceptance_status !== "ACCEPTED") {
        await client.query("ROLLBACK");
        res.status(403).json({
          message: "Manual pre-checkin is not allowed until the guest accepts the assigned accommodation.",
          acceptance_status: booking.acceptance_status,
          booking_reference: booking.booking_reference,
        });
        return;
      }

      const existingCheckIn = await client.query(
        `
        SELECT id
        FROM check_ins
        WHERE allotment_id = $1
        LIMIT 1
        `,
        [allotment_id]
      );

      if (existingCheckIn.rows.length > 0) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message: "This guest has already been checked in.",
        });
        return;
      }

      const userResult = await client.query(
        `
        SELECT id, full_name, is_active
        FROM users
        WHERE id = $1
        `,
        [checked_in_by]
      );

      if (userResult.rows.length === 0) {
        await client.query("ROLLBACK");
        res.status(404).json({
          message: "The checking-in user was not found.",
        });
        return;
      }

      if (!userResult.rows[0].is_active) {
        await client.query("ROLLBACK");
        res.status(403).json({
          message: "The checking-in user is inactive.",
        });
        return;
      }

      const successfulPaymentStatus = await getSuccessfulPaymentStatus(client);

      const checkInResult = await client.query(
        `
        INSERT INTO check_ins (
          booking_id,
          guest_id,
          allotment_id,
          check_in_time,
          checked_in_by,
          remarks
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6
        )
        RETURNING
          id,
          booking_id,
          guest_id,
          allotment_id,
          check_in_time,
          checked_in_by,
          remarks
        `,
        [
          booking_id,
          guest_id,
          allotment_id,
          actualCheckInTimestamp,
          checked_in_by,
          remarks ?? "Manual pre-checkin entry created by authorized staff.",
        ]
      );

      if (allotment.bed_id !== null) {
        await client.query(
          `
          UPDATE beds
          SET bed_status = 'OCCUPIED'
          WHERE id = $1
          `,
          [allotment.bed_id]
        );
      }

      await client.query(
        `
        UPDATE rooms
        SET room_status = 'OCCUPIED', updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
        `,
        [allotment.room_id]
      );

      const bookingGuestsResult = await client.query(
        `
        SELECT COUNT(*)::INTEGER AS total_guests
        FROM booking_guests
        WHERE booking_id = $1
        `,
        [booking_id]
      );

      const checkedInGuestsResult = await client.query(
        `
        SELECT COUNT(*)::INTEGER AS checked_in_guests
        FROM check_ins
        WHERE booking_id = $1
        `,
        [booking_id]
      );

      const totalGuests = Number(bookingGuestsResult.rows[0].total_guests);
      const checkedInGuests = Number(checkedInGuestsResult.rows[0].checked_in_guests);

      if (totalGuests > 0 && checkedInGuests >= totalGuests) {
        await client.query(
          `
          UPDATE bookings
          SET booking_status = 'CHECKED_IN', updated_at = CURRENT_TIMESTAMP
          WHERE id = $1
          `,
          [booking_id]
        );
      }

      const amountValue = Number(amount);
      let paymentCreated = false;

      if (Number.isFinite(amountValue) && amountValue > 0) {
        const normalizedMethod = String(payment_method || "CASH").toUpperCase();

        await client.query(
          `
          INSERT INTO payments (
            booking_id,
            amount,
            payment_method,
            transaction_number,
            payment_date,
            payment_status,
            remarks,
            received_by
          )
          VALUES (
            $1,
            $2,
            $3,
            $4,
            $5,
            $6,
            $7,
            $8
          )
          `,
          [
            booking_id,
            amountValue,
            normalizedMethod,
            null,
            actual_check_in_date,
            successfulPaymentStatus,
            remarks ? String(remarks).trim() : "Manual pre-checkin entry recorded by authorized staff.",
            checked_in_by,
          ]
        );

        paymentCreated = true;
      }

      await client.query("COMMIT");

      res.status(201).json({
        message: "Pre-checkin recorded successfully.",
        payment_created: paymentCreated,
        approval_status: booking.approval_status,
        checkIn: checkInResult.rows[0],
        actual_check_in_time: actualCheckInTimestamp,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("POST /api/check-ins/manual error:", error);
      res.status(500).json({
        message: "Unable to record the manual pre-checkin.",
      });
    } finally {
      client.release();
    }
  }
);

/* =========================================
   POST CHECK-IN
========================================= */

router.post(
  "/",
  async (
    req: Request,
    res: Response
  ): Promise<void> => {

    const {
      allotment_id,
      booking_id,
      guest_id,
      room_id,
      bed_id = null,
      checked_in_by,
      remarks,
      pre_check_in,
      actual_check_in_at,
    } = req.body;

    if (pre_check_in === true && !["ADMIN", "RECEPTIONIST"].includes(req.authUser?.role ?? "")) {
      res.status(403).json({ message: "Only administrators and receptionists can record Pre Check-in." });
      return;
    }

    /* =========================================
       BASIC VALIDATION
    ========================================= */

    if (!allotment_id) {

      res.status(400).json({
        message:
          "Allotment ID is required.",
      });

      return;
    }

    if (!booking_id) {

      res.status(400).json({
        message:
          "Booking ID is required.",
      });

      return;
    }

    if (!guest_id) {

      res.status(400).json({
        message:
          "Guest ID is required.",
      });

      return;
    }

    if (!room_id) {

      res.status(400).json({
        message:
          "Room ID is required.",
      });

      return;
    }

    if (!checked_in_by) {

      res.status(400).json({
        message:
          "Checked-in user ID is required.",
      });

      return;
    }

    const requestedBedId =
      bed_id || null;

    const client =
      await pool.connect();

    try {

      await client.query("BEGIN");

      const booking = await lockBookingForCheckIn(client, booking_id, res);
      if (!booking) return;

      /* =========================================
         LOCK AND VERIFY ALLOTMENT
      ========================================= */

      const allotmentResult =
        await client.query(
          `
          SELECT
            a.id,
            a.booking_id,
            a.guest_id,
            a.room_id,
            a.bed_id,
            a.allotment_status,

            r.room_number

          FROM allotments a

          INNER JOIN rooms r
            ON r.id = a.room_id

          WHERE a.id = $1

          FOR UPDATE
          `,
          [
            allotment_id,
          ]
        );

      if (
        allotmentResult.rows.length === 0
      ) {

        await client.query("ROLLBACK");

        res.status(404).json({
          message:
            "The selected allotment was not found.",
        });

        return;
      }

      const allotment =
        allotmentResult.rows[0];

      /* =========================================
         VERIFY ALLOTMENT STATUS
      ========================================= */

      if (
        allotment.allotment_status !==
        "ALLOTTED"
      ) {

        await client.query("ROLLBACK");

        res.status(400).json({
          message:
            "This allotment is no longer active.",
        });

        return;
      }

      /* =========================================
         VERIFY REQUEST MATCHES DATABASE
      ========================================= */

      if (
        allotment.booking_id !==
          booking_id ||
        allotment.guest_id !==
          guest_id ||
        allotment.room_id !==
          room_id ||
        allotment.bed_id !==
          requestedBedId
      ) {

        await client.query("ROLLBACK");

        res.status(400).json({
          message:
            "The check-in information does not match the active allotment.",
        });

        return;
      }

      /* =========================================
         ACCOMMODATION TYPE
      ========================================= */

      /* =========================================
         ROOM-LEVEL / BED-LEVEL RULE

         AC / NAC / VIP:
            bed_id = NULL

         DM / HALL:
            bed_id = actual bed
      ========================================= */

      if (
        allotment.bed_id === null &&
        requestedBedId !== null
      ) {

        await client.query("ROLLBACK");

        res.status(400).json({
          message:
            "This is a room-level allotment. A bed must not be supplied for check-in.",
        });

        return;
      }

      if (
        allotment.bed_id !== null &&
        requestedBedId === null
      ) {

        await client.query("ROLLBACK");

        res.status(400).json({
          message:
            "This is a bed-level allotment. The allotted bed is required for check-in.",
        });

        return;
      }

      if (booking.approval_status !== "APPROVED") {

        await client.query("ROLLBACK");

        res.status(403).json({
          message:
            "Check-in is not allowed until the booking is approved by its responsible authority.",
          approval_status: booking.approval_status,
          booking_reference: booking.booking_reference,
        });

        return;
      }

      if (booking.acceptance_status !== "ACCEPTED") {
        await client.query("ROLLBACK");
        res.status(403).json({
          message:
            "Check-in is not allowed until the guest accepts the assigned accommodation.",
          acceptance_status: booking.acceptance_status,
          booking_reference: booking.booking_reference,
        });
        return;
      }

      const successfulPaymentStatus =
        await getSuccessfulPaymentStatus(client);

      const paymentAndInvoiceResult =
        await client.query(
          `
          SELECT EXISTS (
            SELECT 1
            FROM payments p
            INNER JOIN booking_invoices bi
              ON bi.payment_id = p.id
             AND bi.booking_id = p.booking_id
            WHERE p.booking_id = $1
              AND p.payment_status = $2
          ) OR ${validCreditMemoBookingSql("$1")} AS eligible
          `,
          [booking_id, successfulPaymentStatus]
        );

      if (!paymentAndInvoiceResult.rows[0].eligible) {
        await client.query("ROLLBACK");
        res.status(403).json({
          message:
            "Check-in requires a successful payment with its invoice or a valid Credit Memo booking.",
          booking_reference: booking.booking_reference,
        });
        return;
      }

      const turnoverResult = await client.query(
        `
        SELECT
          ${arrivalEligibilitySql(localNow, "$1::date", "$7::text", "$6::text")},
          EXISTS (
            SELECT 1
            FROM check_ins previous_check_in
            INNER JOIN allotments previous_allotment
              ON previous_allotment.id =
                previous_check_in.allotment_id
            INNER JOIN bookings previous_booking
              ON previous_booking.id =
                previous_allotment.booking_id
            LEFT JOIN check_outs previous_check_out
              ON previous_check_out.allotment_id =
                previous_allotment.id
            WHERE previous_allotment.room_id = $3
              AND previous_allotment.booking_id <> $5
              AND previous_booking.check_in_date <= $1::date
              AND previous_allotment.allotment_status = 'ALLOTTED'
              AND previous_check_out.id IS NULL
              AND (
                $4::uuid IS NULL
                OR previous_allotment.bed_id IS NULL
                OR previous_allotment.bed_id = $4::uuid
              )
          ) AS previous_guest_still_in_accommodation,
          EXISTS (
            SELECT 1
            FROM room_housekeeping_cycles cycle
            WHERE cycle.room_id = $3
              AND cycle.booking_id <> $5
              AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
              AND (
                cycle.state = 'PENDING_ASSIGNMENT'
                OR cycle.auto_available_at > (
                  ($1::date::text || ' ' || $6::text)::timestamp AT TIME ZONE $2::text
                )
              )
          ) AS housekeeping_incomplete
        `,
        [
          booking.check_in_date,
          BOOKING_TIME_ZONE,
          allotment.room_id,
          allotment.bed_id,
          booking_id,
          BOOKING_CHECK_IN_TIME,
          arrivalTime(booking.expected_check_in_time),
        ]
      );

      const turnover = turnoverResult.rows[0];

      if (pre_check_in !== true && !turnover.check_in_available) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message: arrivalMessage(pre_check_in === true, arrivalTime(booking.expected_check_in_time)),
        });
        return;
      }

      if (turnover.previous_guest_still_in_accommodation) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message:
            "Check-in is blocked until the previous guest has checked out of this accommodation.",
        });
        return;
      }

      if (turnover.housekeeping_incomplete) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message:
            "Check-in is blocked until housekeeping has cleared the accommodation.",
        });
        return;
      }

      /* =========================================
         ALREADY CHECKED IN?
      ========================================= */

      const existingCheckIn =
        await client.query(
          `
          SELECT
            id,
            check_in_time

          FROM check_ins

          WHERE allotment_id = $1

          LIMIT 1
          `,
          [
            allotment_id,
          ]
        );

      if (
        existingCheckIn.rows.length > 0
      ) {

        await client.query("ROLLBACK");

        res.status(409).json({
          message:
            "This guest has already been checked in.",
          checkIn:
            existingCheckIn.rows[0],
        });

        return;
      }

      /* =========================================
         VERIFY USER
      ========================================= */

      const userResult =
        await client.query(
          `
          SELECT
            id,
            full_name,
            is_active

          FROM users

          WHERE id = $1
          `,
          [
            checked_in_by,
          ]
        );

      if (
        userResult.rows.length === 0
      ) {

        await client.query("ROLLBACK");

        res.status(404).json({
          message:
            "The checking-in user was not found.",
        });

        return;
      }

      if (
        !userResult.rows[0].is_active
      ) {

        await client.query("ROLLBACK");

        res.status(403).json({
          message:
            "The checking-in user is inactive.",
        });

        return;
      }

      /* =========================================
         CREATE CHECK-IN
      ========================================= */

      const checkInResult =
        await client.query(
          `
          INSERT INTO check_ins (
            booking_id,
            guest_id,
            allotment_id,
            check_in_time,
            checked_in_by,
            remarks
            , pre_check_in
          )

          VALUES (
            $1,
            $2,
            $3,
            COALESCE($7::timestamp, CURRENT_TIMESTAMP AT TIME ZONE $6::text),
            $4,
            $5
            , $8
          )

          RETURNING
            id,
            booking_id,
            guest_id,
            allotment_id,
            check_in_time,
            to_char(check_in_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS actual_check_in_at,
            checked_in_by,
            remarks
          `,
          [
            booking_id,
            guest_id,
            allotment_id,
            checked_in_by,
            remarks ?? null,
            BOOKING_TIME_ZONE,
            pre_check_in === true && typeof actual_check_in_at === "string" ? actual_check_in_at : null,
            pre_check_in === true,
          ]
        );

      /* =========================================
         UPDATE BED STATUS

         Only DM / HALL normally have a bed_id.

         Mark the exact bed occupied after
         successful check-in.
      ========================================= */

      if (
        allotment.bed_id !== null
      ) {

        await client.query(
          `
          UPDATE beds
          SET
            bed_status = 'OCCUPIED'
          WHERE id = $1
          `,
          [
            allotment.bed_id,
          ]
        );

      }

      /* =========================================
         UPDATE ROOM STATUS

         After a successful check-in, the room
         becomes occupied.

         This applies to room-level AC/NAC/VIP
         and also to DM/HALL when a bed is checked in.
      ========================================= */

      await client.query(
        `
        UPDATE rooms
        SET
          room_status = 'OCCUPIED',
          updated_at = CURRENT_TIMESTAMP

        WHERE id = $1
        `,
        [
          allotment.room_id,
        ]
      );

      /* =========================================
         UPDATE BOOKING STATUS

         Only mark the booking CHECKED_IN when
         all booking guests have checked in.
      ========================================= */

      const bookingGuestsResult =
        await client.query(
          `
          SELECT
            COUNT(*)::INTEGER AS total_guests

          FROM booking_guests

          WHERE booking_id = $1
          `,
          [
            booking_id,
          ]
        );

      const checkedInGuestsResult =
        await client.query(
          `
          SELECT
            COUNT(*)::INTEGER AS checked_in_guests

          FROM check_ins

          WHERE booking_id = $1
          `,
          [
            booking_id,
          ]
        );

      const totalGuests =
        Number(
          bookingGuestsResult
            .rows[0]
            .total_guests
        );

      const checkedInGuests =
        Number(
          checkedInGuestsResult
            .rows[0]
            .checked_in_guests
        );

      if (
        totalGuests > 0 &&
        checkedInGuests >=
          totalGuests
      ) {

        await client.query(
          `
          UPDATE bookings

          SET
            booking_status = 'CHECKED_IN',
            updated_at = CURRENT_TIMESTAMP

          WHERE id = $1
          `,
          [
            booking_id,
          ]
        );

      }

      /* =========================================
         COMMIT
      ========================================= */

      await client.query("COMMIT");

      res.status(201).json({

        message:
          "Check-in completed successfully.",

        approval_status:
          booking.approval_status,

        checkIn:
          checkInResult.rows[0],

      });

    } catch (error) {

      await client.query("ROLLBACK");

      console.error(
        "POST /api/check-ins error:",
        error
      );

      res.status(500).json({
        message:
          "Unable to complete check-in.",
      });

    } finally {

      client.release();

    }
  }
);

export default router;
