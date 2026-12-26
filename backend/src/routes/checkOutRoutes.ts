import express, { Request, Response } from "express";
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { pool } from "../config/db.js";
import { calculateDelayedCheckoutFine, CHECKOUT_GRACE_MINUTES } from "../services/delayedCheckoutFine.js";
import { queueCheckoutEmail, wakeCheckoutMailer } from "../services/checkoutEmailQueue.js";
import { BOOKING_CHECK_OUT_TIME, BOOKING_TIME_ZONE } from "../services/bookingSchedule.js";
import { getCheckoutWindow } from "../services/checkoutWindow.js";
import { isHousekeepingApplicableCategory } from "../services/roomHousekeeping.js";
import { getSuccessfulPaymentStatus } from "../services/successfulPaymentStatus.js";
import { calculateCheckoutSettlement, roundCheckoutMoney } from "../services/checkoutSettlement.js";
import { isLateCheckoutChargeable } from "../services/lateCheckoutPolicy.js";

const router = express.Router();

const checkoutRoomStatus = (housekeepingState?: string) => {
    if (housekeepingState === "PENDING_ASSIGNMENT") return "NEEDS_CLEANING";
    if (housekeepingState === "CLEANING") return "CLEANING";
    return "AVAILABLE";
};

const checkoutTypeError = (type: ReturnType<typeof getCheckoutWindow>["type"]) => {
    if (type === "PRE_CHECKOUT") {
        return "Before 12:00 AM IST on the scheduled check-out date, use Pre Check-Out.";
    }
    if (type === "DELAYED_CHECKOUT") {
        return "The configured grace period after the expected check-out time has ended. Use Delayed Check-Out.";
    }
    return "Use Scheduled Check-Out during the expected check-out time and its grace period.";
};

async function getCheckoutSettlementDue(
    client: PoolClient,
    input: {
        bookingId: string;
        isFinalScope: boolean;
        checkoutType: string;
        roomId?: string;
        allotmentId?: string;
        additionalPersonCount: number;
        otherRelationCount: number;
    },
) {
    const status = await getSuccessfulPaymentStatus(client);
    const pricingResult = await client.query(
        `SELECT bp.total_amount, COALESCE(bp.guest_type, 'ESM') AS guest_type,
                EXISTS (
                    SELECT 1 FROM credit_memo_settlements memo
                    WHERE memo.booking_id = bp.booking_id
                      AND memo.original_amount = bp.total_amount
                ) AS is_credit_memo
         FROM booking_pricing bp WHERE bp.booking_id = $1`,
        [input.bookingId],
    );
    if (pricingResult.rowCount === 0) return null;
    const paidResult = await client.query(
        `SELECT
           COALESCE(SUM(amount) FILTER (WHERE UPPER(payment_status) = $2), 0) AS total_paid,
           COALESCE(SUM(amount) FILTER (WHERE UPPER(payment_status) = $2 AND remarks LIKE 'CHECKOUT_SETTLEMENT:%'), 0) AS settlement_paid
         FROM payments WHERE booking_id = $1`,
        [input.bookingId, status],
    );
    let delayedCheckoutCharges = 0;
    if (input.isFinalScope && input.checkoutType === "DELAYED_CHECKOUT" && input.roomId) {
        const scopePredicate = input.roomId
            ? "a.room_id = $2 AND a.bed_id IS NULL"
            : "a.id = $2";
        const scopeId = input.roomId ?? input.allotmentId;
        if (scopeId) {
            const delayedResult = await client.query(
                `SELECT MAX(delayed_rate.hourly_rate) AS hourly_rate,
                        MAX(delayed_rate.grace_period_minutes) AS grace_period_minutes,
                        MAX((b.expected_check_out_date + COALESCE(
                          NULLIF(stay.progress_data ->> 'expected_check_out_time', '')::time,
                          TIME '${BOOKING_CHECK_OUT_TIME}'
                        )) AT TIME ZONE '${BOOKING_TIME_ZONE}') AS expected_checkout_at,
                        CURRENT_TIMESTAMP AS checkout_at
                 FROM allotments a
                 INNER JOIN bookings b ON b.id = a.booking_id
                 INNER JOIN rooms r ON r.id = a.room_id
                 INNER JOIN room_categories rc ON rc.id = r.category_id
                 LEFT JOIN booking_workflow_progress stay ON stay.booking_id = b.id
                 LEFT JOIN delayed_checkout_rate_cards delayed_rate
                   ON delayed_rate.rate_category = CASE
                     WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_')) LIKE '%VIP%' THEN 'VIP'
                     WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_')) IN ('NAC','NON_AC') THEN 'NAC'
                     WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_')) = 'AC' THEN 'AC'
                   END
                 WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'
                   AND (${scopePredicate})
                 `,
                [input.bookingId, scopeId],
            );
            for (const row of delayedResult.rows) {
                delayedCheckoutCharges += calculateDelayedCheckoutFine(
                    row.expected_checkout_at, row.checkout_at, Number(row.hourly_rate),
                    Number(row.grace_period_minutes ?? CHECKOUT_GRACE_MINUTES),
                ).amount;
            }
        }
    }
    const totalPaid = Number(paidResult.rows[0].total_paid);
    const settlementPaid = Number(paidResult.rows[0].settlement_paid);
    let originalAmount = Number(pricingResult.rows[0].total_amount);
    let originalPaid = Math.max(0, roundCheckoutMoney(totalPaid - settlementPaid));
    if (input.allotmentId) {
        const snapshotResult = await client.query(
            `SELECT stay_amount FROM booking_room_charge_snapshots
             WHERE booking_id = $1 AND bed_id = (
               SELECT bed_id FROM allotments WHERE id = $2
             )`,
            [input.bookingId, input.allotmentId],
        );
        if (snapshotResult.rowCount) {
            const snapshotTotalResult = await client.query(
                `SELECT COALESCE(SUM(stay_amount),0) AS snapshot_total
                 FROM booking_room_charge_snapshots WHERE booking_id = $1`,
                [input.bookingId],
            );
            const selectedAmount = Number(snapshotResult.rows[0].stay_amount);
            const snapshotTotal = Number(snapshotTotalResult.rows[0].snapshot_total);
            originalAmount = snapshotTotal > 0
                ? roundCheckoutMoney(originalAmount * selectedAmount / snapshotTotal)
                : selectedAmount;
            originalPaid = roundCheckoutMoney(originalPaid * selectedAmount / snapshotTotal);
        }
    }
    return calculateCheckoutSettlement(
        originalAmount,
        originalPaid,
        settlementPaid,
        delayedCheckoutCharges,
        pricingResult.rows[0].is_credit_memo === true,
    );
}

router.get(
    "/pending-bills",
    async (req: Request, res: Response): Promise<void> => {
        if (String(req.authUser?.role || "").toUpperCase() !== "ADMIN") {
            res.status(403).json({
                message: "Only an ADMIN can resume pending final bills.",
            });
            return;
        }

        try {
            const result = await pool.query(`
                SELECT DISTINCT ON (b.id)
                    co.id AS checkout_id,
                    co.booking_id,
                    co.guest_id,
                    co.allotment_id,
                    co.check_out_time,
                    b.booking_reference,
                    sm.full_name AS booking_person_name,
                    bp.guest_type,
                    g.guest_name,
                    g.mobile_number,
                    a.room_id,
                    r.room_number,
                    a.bed_id,
                    bd.bed_number,
                    b.check_in_date,
                    b.expected_check_out_date,
                    TO_CHAR(arrival.check_in_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS actual_check_in_at,
                    stay.progress_data ->> 'expected_check_out_time' AS expected_check_out_time,
                    EXISTS (
                        SELECT 1
                        FROM check_outs delayed_co
                        WHERE delayed_co.booking_id = b.id
                          AND delayed_co.checkout_type = 'DELAYED_CHECKOUT'
                    ) AS has_delayed_checkout
                FROM bookings b
                INNER JOIN check_outs co
                    ON co.booking_id = b.id
                INNER JOIN allotments a
                    ON a.id = co.allotment_id
                INNER JOIN rooms r
                    ON r.id = a.room_id
                INNER JOIN guests g
                    ON g.id = co.guest_id
                LEFT JOIN beds bd
                    ON bd.id = a.bed_id
                LEFT JOIN check_ins arrival ON arrival.allotment_id = a.id
                LEFT JOIN booking_workflow_progress stay ON stay.booking_id = b.id
                LEFT JOIN booking_service_members sm
                    ON sm.booking_id = b.id
                LEFT JOIN booking_pricing bp
                    ON bp.booking_id = b.id
                WHERE NOT EXISTS (
                    SELECT 1
                    FROM bills existing_bill
                    WHERE existing_bill.booking_id = b.id
                )
                  AND NOT EXISTS (
                    SELECT 1
                    FROM check_ins ci
                    LEFT JOIN check_outs pending_checkout
                        ON pending_checkout.allotment_id = ci.allotment_id
                       AND pending_checkout.guest_id = ci.guest_id
                    WHERE ci.booking_id = b.id
                      AND pending_checkout.id IS NULL
                  )
                ORDER BY b.id, co.check_out_time DESC, co.id DESC
            `);

            res.json(result.rows);
        } catch (error) {
            console.error("Error loading pending final bills:", error);
            res.status(500).json({
                message: "Failed to load pending final bills.",
            });
        }
    }
);

/*
 * GET /api/check-outs/eligible
 *
 * Returns ONLY guests who:
 *
 * 1. Have an active allotment
 * 2. Have actually checked in
 * 3. Have not yet been checked out
 *
 * Room-level allotments:
 * AC / AC VIP / NAC
 *     bed_id = NULL
 *
 * Bed-level allotments:
 * DM / HALL
 *     bed_id = actual bed
 */
router.get(
    "/eligible",
    async (_req: Request, res: Response): Promise<void> => {
        try {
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
                    bp.guest_type,
                    bp.total_amount AS booking_total,
                    EXISTS (
                        SELECT 1 FROM credit_memo_settlements credit_memo
                        WHERE credit_memo.booking_id = b.id
                          AND credit_memo.original_amount = bp.total_amount
                    ) AS is_credit_memo,
                    payments.amount_paid,
                    payments.payment_method,
                    payments.transaction_number,
                    invoice.invoice_number,
                    invoice.invoice_type,
                    invoice.invoice_date,
                    invoice.invoice_amount,

                    ci.guest_id AS guest_id,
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

                    a.room_id,
                    r.room_number,
                    r.room_status,
                    rc.category_name,
                    r.gender_restriction,
                    r.allowed_gender,

                    a.bed_id,
                    bd.bed_number,
                    bd.bed_status,
                    delayed_rate.hourly_rate
                        AS delayed_checkout_hourly_rate,
                    delayed_rate.grace_period_minutes
                        AS checkout_grace_period_minutes,

                    b.check_in_date::text,
                    b.expected_check_out_date::text,
                    b.booking_status,
                    b.approval_status,
                    b.acceptance_status,
                    COALESCE(NULLIF(stay.progress_data ->> 'expected_check_out_time', ''), '${BOOKING_CHECK_OUT_TIME}') AS expected_check_out_time,
                    CURRENT_TIMESTAMP AS quoted_at,

                    a.allotment_status,

                    ci.id AS check_in_id,
                    ci.check_in_time,
                    to_char(ci.check_in_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS actual_check_in_at,

                    'CHECKED_IN' AS check_in_status,
                    EXISTS (
                        SELECT 1 FROM refunds refund
                        JOIN refund_memos memo ON memo.refund_id = refund.id
                        WHERE refund.booking_id = b.id
                          AND refund.refund_status IN ('APPROVED', 'PROCESSED')
                    ) AS has_approved_refund_memo,

                    NOT EXISTS (
                        SELECT 1
                        FROM allotments a2
                        LEFT JOIN check_outs co2
                            ON co2.allotment_id = a2.id
                        WHERE
                            a2.booking_id = b.id
                            AND a2.allotment_status = 'ALLOTTED'
                            AND co2.id IS NULL
                            AND CASE
                                WHEN a.bed_id IS NULL THEN
                                    a2.bed_id IS NOT NULL
                                    OR a2.room_id <> a.room_id
                                ELSE a2.id <> a.id
                            END
                    ) AS is_final_checkout_group,

                    EXISTS (
                        SELECT 1
                        FROM check_outs prior_co
                        WHERE prior_co.booking_id = b.id
                          AND (prior_co.check_out_time AT TIME ZONE 'Asia/Kolkata')::date
                              < b.expected_check_out_date
                    ) AS has_prior_early_checkout

                FROM allotments a

                INNER JOIN bookings b
                    ON b.id = a.booking_id

                LEFT JOIN booking_workflow_progress stay ON stay.booking_id = b.id

                LEFT JOIN booking_service_members sm
                    ON sm.booking_id = b.id

                LEFT JOIN booking_pricing bp
                    ON bp.booking_id = b.id

                LEFT JOIN LATERAL (
                SELECT
                    COALESCE(SUM(p.amount), 0) AS amount_paid,
                    STRING_AGG(DISTINCT p.payment_method, ', ' ORDER BY p.payment_method) AS payment_method,
                    STRING_AGG(DISTINCT p.transaction_number, ', ' ORDER BY p.transaction_number) FILTER (
                        WHERE p.transaction_number IS NOT NULL
                    ) AS transaction_number
                    FROM payments p
                    WHERE p.booking_id = b.id
                      AND UPPER(p.payment_status) IN ('SUCCESS', 'COMPLETED', 'PAID', 'RECEIVED')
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
                INNER JOIN check_ins ci
                    ON ci.allotment_id = a.id

                INNER JOIN guests g
                    ON g.id = ci.guest_id

                INNER JOIN rooms r
                    ON r.id = a.room_id
                INNER JOIN room_categories rc
                    ON rc.id = r.category_id

                LEFT JOIN delayed_checkout_rate_cards delayed_rate
                    ON delayed_rate.rate_category = CASE
                        WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_'))
                              LIKE '%VIP%'
                            THEN 'VIP'
                        WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_'))
                              IN ('NAC', 'NON_AC')
                            THEN 'NAC'
                        WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_'))
                              = 'AC'
                            THEN 'AC'
                    END

                LEFT JOIN beds bd
                    ON bd.id = a.bed_id

                LEFT JOIN check_outs co
                    ON co.allotment_id = a.id

                WHERE
                    a.allotment_status = 'ALLOTTED'
                    AND co.id IS NULL

                ORDER BY
                    b.check_in_date ASC,
                    r.room_number ASC,
                    bd.bed_number ASC NULLS FIRST,
                    g.guest_name ASC
            `);

            res.json(result.rows.map(({ quoted_at, ...guest }) => {
                const graceMinutes = Number(guest.checkout_grace_period_minutes ?? CHECKOUT_GRACE_MINUTES);
                const window = getCheckoutWindow(
                    guest.expected_check_out_date,
                    quoted_at,
                    guest.expected_check_out_time,
                    graceMinutes,
                );
                const isLate = window.type === "DELAYED_CHECKOUT";
                const hourlyRate = Number(guest.delayed_checkout_hourly_rate);
                const delayedEstimate = isLate
                    ? isLateCheckoutChargeable(String(guest.category_name)) && hourlyRate > 0
                        ? calculateDelayedCheckoutFine(window.dueAt, quoted_at, hourlyRate, graceMinutes)
                        : { billableHours: 0, amount: 0 }
                    : null;

                return {
                    ...guest,
                    is_early_checkout: window.type === "PRE_CHECKOUT",
                    is_late_checkout: isLate,
                    is_checkout_grace_period: window.inGracePeriod,
                    delayed_checkout_estimate: delayedEstimate,
                };
            }));
        } catch (error) {
            console.error(
                "Error loading check-out eligible guests:",
                error
            );

            res.status(500).json({
                message:
                    "Failed to load guests eligible for check-out.",
            });
        }
    }
);

router.post(
    "/settlement/quote",
    async (req: Request, res: Response): Promise<void> => {
        const {
            booking_id, room_id, allotment_id, checkout_type,
            additional_person_count = 0, other_relation_count = 0,
        } = req.body;
        if (!booking_id || Boolean(room_id) === Boolean(allotment_id) ||
            !["SCHEDULED", "PRE_CHECKOUT", "DELAYED_CHECKOUT"].includes(checkout_type)) {
            res.status(400).json({ message: "A valid booking scope and checkout type are required." });
            return;
        }
        if (!Number.isSafeInteger(additional_person_count) || additional_person_count < 0 ||
            !Number.isSafeInteger(other_relation_count) || other_relation_count < 0 ||
            other_relation_count > additional_person_count) {
            res.status(400).json({ message: "Additional-person counts must be valid." });
            return;
        }
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query("SELECT id FROM bookings WHERE id = $1 FOR UPDATE", [booking_id]);
            const paymentStatus = await getSuccessfulPaymentStatus(client);
            const bookingResult = await client.query(
                `SELECT bp.total_amount, COALESCE(bp.guest_type, 'ESM') AS guest_type,
                        EXISTS (
                            SELECT 1 FROM credit_memo_settlements memo
                            WHERE memo.booking_id = bp.booking_id
                              AND memo.original_amount = bp.total_amount
                        ) AS is_credit_memo
                 FROM booking_pricing bp WHERE bp.booking_id = $1`,
                [booking_id],
            );
            if (bookingResult.rowCount === 0) {
                await client.query("ROLLBACK");
                res.status(409).json({ message: "The booking has no confirmed pricing snapshot." });
                return;
            }
            const totalPaidResult = await client.query(
                `SELECT COALESCE(SUM(amount), 0) AS total_paid
                 FROM payments WHERE booking_id = $1 AND UPPER(payment_status) = $2`,
                [booking_id, paymentStatus],
            );
            const settlementPaidResult = await client.query(
                `SELECT COALESCE(SUM(amount), 0) AS settlement_paid
                 FROM payments
                 WHERE booking_id = $1
                   AND UPPER(payment_status) = $2
                   AND remarks LIKE 'CHECKOUT_SETTLEMENT:%'`,
                [booking_id, paymentStatus],
            );
            const scopePredicate = room_id
                ? "a.room_id = $2 AND a.bed_id IS NULL"
                : "a.id = $2";
            const scopeId = room_id ?? allotment_id;
            const scopeResult = await client.query(
                `SELECT COUNT(*)::INTEGER AS scope_count
                 FROM allotments a
                 LEFT JOIN check_outs co ON co.allotment_id = a.id
                 WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'
                   AND co.id IS NULL AND (${scopePredicate})`,
                [booking_id, scopeId],
            );
            if (Number(scopeResult.rows[0]?.scope_count ?? 0) === 0) {
                await client.query("ROLLBACK");
                res.status(404).json({ message: "No active checked-in unit was found for this checkout." });
                return;
            }
            const remainingResult = await client.query(
                `SELECT COUNT(*)::INTEGER AS remaining_count
                 FROM allotments a
                 LEFT JOIN check_outs co ON co.allotment_id = a.id
                 WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'
                   AND co.id IS NULL
                   AND NOT (${scopePredicate})`,
                [booking_id, scopeId],
            );
            const isFinalScope = Number(remainingResult.rows[0]?.remaining_count ?? 0) === 0;
            let delayedCheckoutCharges = 0;
            if (isFinalScope && checkout_type === "DELAYED_CHECKOUT") {
                const delayedResult = await client.query(
                    `SELECT MAX(delayed_rate.hourly_rate) AS hourly_rate,
                            MAX(delayed_rate.grace_period_minutes) AS grace_period_minutes,
                            MAX((b.expected_check_out_date + COALESCE(
                              NULLIF(stay.progress_data ->> 'expected_check_out_time', '')::time,
                              TIME '${BOOKING_CHECK_OUT_TIME}'
                            )) AT TIME ZONE '${BOOKING_TIME_ZONE}') AS expected_checkout_at,
                            CURRENT_TIMESTAMP AS checkout_at
                     FROM allotments a
                     INNER JOIN bookings b ON b.id = a.booking_id
                     INNER JOIN rooms r ON r.id = a.room_id
                     INNER JOIN room_categories rc ON rc.id = r.category_id
                     LEFT JOIN booking_workflow_progress stay ON stay.booking_id = b.id
                     LEFT JOIN delayed_checkout_rate_cards delayed_rate
                       ON delayed_rate.rate_category = CASE
                         WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_')) LIKE '%VIP%' THEN 'VIP'
                         WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_')) IN ('NAC','NON_AC') THEN 'NAC'
                         WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_')) = 'AC' THEN 'AC'
                       END
                     WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'
                       AND (${scopePredicate})
                     `,
                    [booking_id, scopeId],
                );
                for (const row of delayedResult.rows) {
                    const fine = calculateDelayedCheckoutFine(
                        row.expected_checkout_at, row.checkout_at, Number(row.hourly_rate),
                        Number(row.grace_period_minutes ?? CHECKOUT_GRACE_MINUTES),
                    );
                    delayedCheckoutCharges += fine.amount;
                }
            }
            const originalAmount = Number(bookingResult.rows[0].total_amount);
            const totalPaid = Number(totalPaidResult.rows[0].total_paid);
            const settlementPaid = Number(settlementPaidResult.rows[0].settlement_paid);
            const originalPaid = Math.max(0, roundCheckoutMoney(totalPaid - settlementPaid));
            const quote = calculateCheckoutSettlement(
                originalAmount,
                originalPaid,
                settlementPaid,
                isFinalScope ? delayedCheckoutCharges : 0,
                bookingResult.rows[0].is_credit_memo === true,
            );
            await client.query("COMMIT");
            res.json({ quote });
        } catch (error) {
            await client.query("ROLLBACK");
            console.error("Checkout settlement quote failed:", error);
            res.status(500).json({ message: error instanceof Error ? error.message : "Unable to calculate checkout charges." });
        } finally {
            client.release();
        }
    },
);

router.post(
    "/settlement/payment",
    async (req: Request, res: Response): Promise<void> => {
        const {
            booking_id, room_id, allotment_id, checkout_type,
            additional_person_count = 0, other_relation_count = 0,
            amount, payment_method, transaction_number, cheque_date,
        } = req.body;
        const received_by = req.authUser?.id;
        const idempotencyKey = req.get("Idempotency-Key");
        if (!booking_id || !received_by || !idempotencyKey ||
            !/^[0-9a-f]{8}-[0-9a-f-]{27,36}$/i.test(idempotencyKey) ||
            !["CASH", "ONLINE", "UPI", "CHEQUE"].includes(payment_method)) {
            res.status(400).json({ message: "Payment details and an idempotency key are required." });
            return;
        }
        if (payment_method !== "CASH" && !String(transaction_number || "").trim()) {
            res.status(400).json({ message: "Transaction/reference number is required." });
            return;
        }
        if (payment_method === "CHEQUE" && !/^\d{4}-\d{2}-\d{2}$/.test(cheque_date || "")) {
            res.status(400).json({ message: "A valid cheque date is required." });
            return;
        }
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [idempotencyKey]);
            await client.query("SELECT id FROM bookings WHERE id = $1 FOR UPDATE", [booking_id]);
            const replay = await client.query(
                `SELECT sp.payment_id, sp.amount
                 FROM checkout_settlement_payments sp
                 WHERE sp.idempotency_key = $1`,
                [idempotencyKey],
            );
            if (replay.rowCount && replay.rows[0]) {
                await client.query("COMMIT");
                res.json({ success: true, replayed: true, payment_id: replay.rows[0].payment_id, amount: replay.rows[0].amount });
                return;
            }
            const status = await getSuccessfulPaymentStatus(client);
            const pricingResult = await client.query(
                `SELECT bp.total_amount, COALESCE(bp.guest_type, 'ESM') AS guest_type,
                        EXISTS (
                            SELECT 1 FROM credit_memo_settlements memo
                            WHERE memo.booking_id = bp.booking_id
                              AND memo.original_amount = bp.total_amount
                        ) AS is_credit_memo
                 FROM booking_pricing bp WHERE bp.booking_id = $1`,
                [booking_id],
            );
            if (pricingResult.rowCount === 0) {
                await client.query("ROLLBACK");
                res.status(409).json({ success: false, message: "The booking has no confirmed pricing snapshot." });
                return;
            }
            const paidResult = await client.query(
                `SELECT
                   COALESCE(SUM(amount) FILTER (WHERE UPPER(payment_status) = $2), 0) AS total_paid,
                   COALESCE(SUM(amount) FILTER (WHERE UPPER(payment_status) = $2 AND remarks LIKE 'CHECKOUT_SETTLEMENT:%'), 0) AS settlement_paid
                 FROM payments WHERE booking_id = $1`,
                [booking_id, status],
            );
            const scopePredicate = room_id
                ? "a.room_id = $2 AND a.bed_id IS NULL"
                : "a.id = $2";
            const scopeId = room_id ?? allotment_id;
            const remainingResult = await client.query(
                `SELECT COUNT(*)::INTEGER AS remaining_count
                 FROM allotments a
                 LEFT JOIN check_outs co ON co.allotment_id = a.id
                 WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'
                   AND co.id IS NULL AND NOT (${scopePredicate})`,
                [booking_id, scopeId],
            );
            const isFinalScope = Number(remainingResult.rows[0]?.remaining_count ?? 0) === 0;
            const totalPaid = Number(paidResult.rows[0].total_paid);
            const settlementPaid = Number(paidResult.rows[0].settlement_paid);
            const originalPaid = Math.max(0, roundCheckoutMoney(totalPaid - settlementPaid));
            const quote = await getCheckoutSettlementDue(client, {
                bookingId: booking_id,
                isFinalScope,
                checkoutType: checkout_type,
                roomId: room_id,
                allotmentId: allotment_id,
                additionalPersonCount: 0,
                otherRelationCount: 0,
            }) ?? calculateCheckoutSettlement(
                Number(pricingResult.rows[0].total_amount),
                originalPaid,
                settlementPaid,
                0,
                pricingResult.rows[0].is_credit_memo === true,
            );
            const roundedAmount = roundCheckoutMoney(Number(amount));
            if (!Number.isFinite(roundedAmount) || roundedAmount <= 0 ||
                Math.abs(roundedAmount - quote.amount_due) > 0.01) {
                await client.query("ROLLBACK");
                res.status(409).json({ message: "The outstanding amount changed. Recalculate charges before payment." });
                return;
            }
            const paymentResult = await client.query(
                `INSERT INTO payments (
                    booking_id, amount, payment_method, transaction_number,
                    payment_date, cheque_date, payment_status, remarks, received_by
                 ) VALUES ($1,$2,$3,$4,CURRENT_DATE,$5,$6,$7,$8)
                 RETURNING id, amount`,
                [
                    booking_id, roundedAmount, payment_method,
                    payment_method === "CASH" ? null : String(transaction_number).trim(),
                    payment_method === "CHEQUE" ? cheque_date : null,
                    status,
                    `CHECKOUT_SETTLEMENT:${booking_id}:${room_id ?? allotment_id}`,
                    received_by,
                ],
            );
            await client.query(
                `INSERT INTO checkout_settlement_payments (
                    idempotency_key, booking_id, scope_type, scope_id, payment_id, amount,
                    room_id, bed_id, charge_type
                 ) VALUES (
                    $1,$2,$3,$4,$5,$6,
                    CASE WHEN $3 = 'ROOM' THEN $4 ELSE (SELECT room_id FROM allotments WHERE id = $4) END,
                    CASE WHEN $3 = 'ALLOTMENT' THEN (SELECT bed_id FROM allotments WHERE id = $4) ELSE NULL END,
                    'LATE_CHECKOUT'
                 )`,
                [
                    idempotencyKey, booking_id, room_id ? "ROOM" : "ALLOTMENT",
                    room_id ?? allotment_id, paymentResult.rows[0].id, roundedAmount,
                ],
            );
            await client.query("COMMIT");
            res.status(201).json({ success: true, replayed: false, payment_id: paymentResult.rows[0].id, amount: roundedAmount });
        } catch (error) {
            await client.query("ROLLBACK");
            console.error("Checkout settlement payment failed:", error);
            res.status(500).json({ success: false, message: error instanceof Error ? error.message : "Payment collection failed." });
        } finally {
            client.release();
        }
    },
);

router.post(
    "/room",
    async (req: Request, res: Response): Promise<void> => {
        const {
            booking_id,
            room_id,
            checkout_type,
            skip_refund,
            remarks,
            additional_person_count = 0,
            other_relation_count = 0,
            guest_ids,
        } = req.body;
        const selectedGuestIds = Array.isArray(guest_ids)
            ? guest_ids.filter((id: unknown): id is string => typeof id === "string")
            : null;
        if (selectedGuestIds !== null && selectedGuestIds.length === 0) {
            res.status(400).json({ message: "Select at least one guest to check out." });
            return;
        }
        const checked_out_by = req.authUser?.id;

        if (
            !booking_id ||
            !room_id ||
            !checked_out_by ||
            !["SCHEDULED", "PRE_CHECKOUT", "DELAYED_CHECKOUT"].includes(checkout_type)
        ) {
            res.status(400).json({
                message: "booking_id, room_id, checked_out_by and a valid checkout_type are required.",
            });
            return;
        }

        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const idempotencyKey = req.get("Idempotency-Key");
            if (idempotencyKey) {
                await client.query(
                    "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                    [idempotencyKey],
                );
            }

            // Serialize checkout with check-in and other groups in the same booking.
            await client.query("SELECT id FROM bookings WHERE id = $1 FOR UPDATE", [booking_id]);
            const allotmentsResult = await client.query(
                `
                SELECT
                    a.id AS allotment_id,
                    a.booking_id,
                    a.guest_id,
                    a.room_id,
                    a.allotment_status,
                    category.category_name,
                    ci.id AS check_in_id
                FROM allotments a
                INNER JOIN rooms room ON room.id = a.room_id
                INNER JOIN room_categories category ON category.id = room.category_id
                INNER JOIN check_ins ci ON ci.allotment_id = a.id
                LEFT JOIN check_outs co ON co.allotment_id = a.id
                WHERE a.booking_id = $1
                  AND a.room_id = $2
                  AND a.bed_id IS NULL
                  AND a.allotment_status = 'ALLOTTED'
                  AND co.id IS NULL
                  AND ($3::uuid[] IS NULL OR a.guest_id = ANY($3::uuid[]))
                ORDER BY a.guest_id
                FOR UPDATE OF a, ci
                `,
                [booking_id, room_id, selectedGuestIds]
            );
            if (allotmentsResult.rowCount === 0) {
                const replayResult = await client.query(
                    `SELECT co.id, co.booking_id, co.guest_id, co.allotment_id, co.check_out_time
                     FROM check_outs co
                     INNER JOIN allotments a ON a.id = co.allotment_id
                     WHERE co.booking_id = $1 AND a.room_id = $2 AND a.bed_id IS NULL
                     ORDER BY co.check_out_time DESC, co.id DESC`,
                    [booking_id, room_id],
                );
                if ((replayResult.rowCount ?? 0) > 0) {
                    const replay = replayResult.rows[0];
                    const remainingResult = await client.query(
                        `SELECT COUNT(*)::INTEGER AS remaining_count
                         FROM allotments a
                         WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'`,
                        [booking_id],
                    );
                    const housekeepingResult = await client.query(
                        `SELECT id, state, assigned_at, auto_available_at, completed_at, completion_type
                         FROM room_housekeeping_cycles
                         WHERE booking_id = $1 AND room_id = $2
                         ORDER BY created_at DESC LIMIT 1`,
                        [booking_id, room_id],
                    );
                    await client.query("COMMIT");
                    const housekeepingCycle = housekeepingResult.rows[0] ?? null;
                    res.status(201).json({
                        replayed: true,
                        email_status: null,
                        message: "This room group checkout was already completed.",
                        checkout: replay,
                        checkouts: replayResult.rows,
                        checked_out_count: replayResult.rows.length,
                        booking_complete: Number(remainingResult.rows[0].remaining_count) === 0,
                        room_status: checkoutRoomStatus(housekeepingCycle?.state),
                        housekeeping_required: Boolean(housekeepingCycle),
                        housekeeping_cycle: housekeepingCycle,
                    });
                    return;
                }
                await client.query("ROLLBACK");
                res.status(404).json({
                    message: "No checked-in guests are eligible for check-out in this room.",
                });
                return;
            }

            let delayedCheckoutHourlyRate: number | null = null;
            let delayedCheckoutGraceMinutes = CHECKOUT_GRACE_MINUTES;
            {
                const rateResult = await client.query(
                    `
                    SELECT rate_card.hourly_rate, rate_card.grace_period_minutes
                    FROM rooms room
                    INNER JOIN room_categories category
                        ON category.id = room.category_id
                    LEFT JOIN delayed_checkout_rate_cards rate_card
                        ON rate_card.rate_category = CASE
                            WHEN UPPER(REPLACE(REPLACE(TRIM(category.category_name), '-', '_'), ' ', '_'))
                                  LIKE '%VIP%'
                                THEN 'VIP'
                            WHEN UPPER(REPLACE(REPLACE(TRIM(category.category_name), '-', '_'), ' ', '_'))
                                  IN ('NAC', 'NON_AC')
                                THEN 'NAC'
                            WHEN UPPER(REPLACE(REPLACE(TRIM(category.category_name), '-', '_'), ' ', '_'))
                                  = 'AC'
                                THEN 'AC'
                        END
                    WHERE room.id = $1
                    FOR UPDATE OF room
                    `,
                    [room_id]
                );
                const roomHourlyRate = rateResult.rows[0]?.hourly_rate;
                const parsedRoomHourlyRate = roomHourlyRate == null
                    ? null
                    : Number(roomHourlyRate);
                delayedCheckoutHourlyRate =
                    parsedRoomHourlyRate !== null &&
                    Number.isFinite(parsedRoomHourlyRate) &&
                    parsedRoomHourlyRate >= 0
                        ? parsedRoomHourlyRate
                        : null;
                delayedCheckoutGraceMinutes = Number(rateResult.rows[0]?.grace_period_minutes ?? CHECKOUT_GRACE_MINUTES);
            }
            const bookingResult = await client.query(
                `
                SELECT b.expected_check_out_date::text,
                       COALESCE(NULLIF(stay.progress_data ->> 'expected_check_out_time', ''), '${BOOKING_CHECK_OUT_TIME}') AS expected_check_out_time,
                       CURRENT_TIMESTAMP AS checkout_at
                FROM bookings b
                LEFT JOIN booking_workflow_progress stay ON stay.booking_id = b.id
                WHERE b.id = $1
                FOR UPDATE OF b
                `,
                [booking_id]
            );
            if (bookingResult.rowCount === 0) {
                await client.query("ROLLBACK");
                res.status(404).json({ message: "Booking was not found." });
                return;
            }

            const otherGroupsResult = await client.query(
                `
                SELECT COUNT(DISTINCT CASE
                    WHEN a.bed_id IS NULL THEN a.room_id::text
                    ELSE a.id::text
                END)::INTEGER AS remaining_group_count
                FROM allotments a
                LEFT JOIN check_outs co ON co.allotment_id = a.id
                WHERE a.booking_id = $1
                  AND a.allotment_status = 'ALLOTTED'
                  AND co.id IS NULL
                  AND NOT (a.bed_id IS NULL AND a.room_id = $2)
                `,
                [booking_id, room_id]
            );
            const isFinalBookingCheckout =
                Number(otherGroupsResult.rows[0].remaining_group_count) === 0;
            const booking = bookingResult.rows[0];
            const window = getCheckoutWindow(
                booking.expected_check_out_date,
                booking.checkout_at,
                booking.expected_check_out_time,
                delayedCheckoutGraceMinutes,
            );
            if (checkout_type !== window.type) {
                await client.query("ROLLBACK");
                res.status(400).json({
                    message: checkoutTypeError(window.type),
                    checkout_type: window.type,
                });
                return;
            }
            if (
                checkout_type === "DELAYED_CHECKOUT" &&
                delayedCheckoutHourlyRate === null
            ) {
                await client.query("ROLLBACK");
                res.status(409).json({
                    message: "Set the shared delayed check-out rate for this room category in Admin Customize Room and Rates before using Delayed Check-Out.",
                });
                return;
            }

            const priorEarlyCheckoutResult = await client.query(
                `
                SELECT EXISTS (
                    SELECT 1
                    FROM check_outs co
                    INNER JOIN bookings b ON b.id = co.booking_id
                    WHERE co.booking_id = $1
                      AND (co.check_out_time AT TIME ZONE 'Asia/Kolkata')::date
                          < b.expected_check_out_date
                ) AS has_prior_early_checkout
                `,
                [booking_id]
            );
            const hasPriorEarlyCheckout =
                priorEarlyCheckoutResult.rows[0].has_prior_early_checkout;

            if (
                isFinalBookingCheckout &&
                (checkout_type === "PRE_CHECKOUT" || hasPriorEarlyCheckout) &&
                skip_refund !== true
            ) {
                const refundMemoResult = await client.query(
                    `
                    SELECT r.id
                    FROM refunds r
                    WHERE r.booking_id = $1
                      AND r.refund_status IN ('APPROVED', 'PROCESSED')
                      AND EXISTS (
                        SELECT 1 FROM refund_memos rm WHERE rm.refund_id = r.id
                      )
                    LIMIT 1
                    `,
                    [booking_id]
                );
                if (refundMemoResult.rowCount === 0) {
                    await client.query("ROLLBACK");
                    res.status(403).json({
                        message: "The final check-out requires a calculated refund and an approved refund memo.",
                    });
                    return;
                }
            }

            const settlement = await getCheckoutSettlementDue(client, {
                bookingId: booking_id,
                isFinalScope: isFinalBookingCheckout,
                checkoutType: checkout_type,
                roomId: room_id,
                additionalPersonCount: Number(additional_person_count || 0),
                otherRelationCount: Number(other_relation_count || 0),
            });
            if (settlement && settlement.amount_due > 0) {
                await client.query("ROLLBACK");
                res.status(409).json({
                    message: "Collect the outstanding checkout balance before completing checkout.",
                    requires_settlement_payment: true,
                    amount_due: settlement.amount_due,
                });
                return;
            }

            const userResult = await client.query(
                "SELECT id FROM users WHERE id = $1 AND is_active = TRUE",
                [checked_out_by]
            );
            if (userResult.rowCount === 0) {
                await client.query("ROLLBACK");
                res.status(403).json({ message: "The checkout user was not found or is inactive." });
                return;
            }

            const checkouts = [];
            for (const allotment of allotmentsResult.rows) {
                const checkoutResult = await client.query(
                    `
                    INSERT INTO check_outs (
                        booking_id, guest_id, allotment_id, check_out_time, checked_out_by, remarks, checkout_type,
                        delayed_checkout_hourly_rate
                    )
                    VALUES ($1, $2, $3, CURRENT_TIMESTAMP AT TIME ZONE '${BOOKING_TIME_ZONE}', $4, $5, $6, $7)
                    RETURNING id, booking_id, guest_id, allotment_id, check_out_time, checked_out_by, remarks
                    `,
                    [
                        booking_id,
                        allotment.guest_id,
                        allotment.allotment_id,
                        checked_out_by,
                        remarks || null,
                        checkout_type,
                        delayedCheckoutHourlyRate,
                    ]
                );
                checkouts.push(checkoutResult.rows[0]);
            }

            await client.query(
                `
                UPDATE allotments
                SET allotment_status = 'RELEASED', released_at = CURRENT_TIMESTAMP
                WHERE booking_id = $1 AND room_id = $2
                  AND bed_id IS NULL AND allotment_status = 'ALLOTTED'
                `,
                [booking_id, room_id]
            );

            const housekeepingRequired = isHousekeepingApplicableCategory(
                String(allotmentsResult.rows[0].category_name ?? ""),
            );
            let housekeepingCycle = null;
            if (housekeepingRequired) {
                const cycleResult = await client.query(
                    `
                    INSERT INTO room_housekeeping_cycles (
                        id, room_id, booking_id, checkout_id, state
                    )
                    VALUES ($1, $2, $3, $4, 'PENDING_ASSIGNMENT')
                    ON CONFLICT DO NOTHING
                    RETURNING id, state, assigned_at, auto_available_at, completed_at, completion_type
                    `,
                    [randomUUID(), room_id, booking_id, checkouts[0].id],
                );
                housekeepingCycle = cycleResult.rows[0] ?? null;
                if (!housekeepingCycle) {
                    const existingCycle = await client.query(
                        `SELECT id, state, assigned_at, auto_available_at, completed_at, completion_type
                         FROM room_housekeeping_cycles
                         WHERE checkout_id = $1`,
                        [checkouts[0].id],
                    );
                    housekeepingCycle = existingCycle.rows[0] ?? null;
                    if (!housekeepingCycle) {
                        throw new Error("Unable to persist the pending housekeeping assignment.");
                    }
                }
            }

            const currentOccupantsResult = await client.query(
                `
                SELECT COUNT(*)::INTEGER AS current_count
                FROM check_ins ci
                INNER JOIN allotments active_allotment ON active_allotment.id = ci.allotment_id
                LEFT JOIN check_outs co ON co.allotment_id = ci.allotment_id
                WHERE active_allotment.room_id = $1 AND co.id IS NULL
                `,
                [room_id],
            );
            const currentOccupantCount = Number(currentOccupantsResult.rows[0].current_count);
            const roomStatus = currentOccupantCount > 0
                ? "OCCUPIED"
                : checkoutRoomStatus(housekeepingCycle?.state);
            await client.query(
                `
                UPDATE rooms
                SET room_status = $2, updated_at = CURRENT_TIMESTAMP
                WHERE id = $1 AND room_status <> 'STORE' AND is_under_maintenance = FALSE
                `,
                [room_id, roomStatus]
            );

            const remainingGuestsResult = await client.query(
                `
                SELECT COUNT(*)::INTEGER AS remaining_count
                FROM allotments a
                WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'
                `,
                [booking_id]
            );
            const bookingComplete =
                Number(remainingGuestsResult.rows[0].remaining_count) === 0;
            if (bookingComplete) {
                await client.query(
                    "UPDATE bookings SET booking_status = 'CHECKED_OUT', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
                    [booking_id]
                );
            }

            const emailStatus = bookingComplete ? await queueCheckoutEmail(client, booking_id) : null;
            await client.query("COMMIT");
            if (emailStatus === "PENDING") wakeCheckoutMailer();
            res.status(201).json({
                email_status: emailStatus,
                message: bookingComplete
                    ? "Room group checked out and the booking is complete."
                    : "Room group checked out. The final bill will be generated after the booking's remaining guests check out.",
                checkout: checkouts[0],
                checkouts,
                checked_out_count: checkouts.length,
                booking_complete: bookingComplete,
                room_status: roomStatus,
                housekeeping_required: housekeepingRequired,
                housekeeping_cycle: housekeepingCycle,
            });
        } catch (error) {
            await client.query("ROLLBACK");
            console.error("POST /api/check-outs/room error:", error);
            res.status(500).json({ message: "Failed to process room-group check-out." });
        } finally {
            client.release();
        }
    }
);


/*
 * POST /api/check-outs
 *
 * Checks out ONE guest who has actually checked in.
 *
 * After checkout:
 *
 *     allotment
 *         ALLOTTED
 *             ↓
 *         RELEASED
 *
 *     bed / room
 *         OCCUPIED
 *             ↓
 *         AVAILABLE
 */
router.post(
    "/",
    async (req: Request, res: Response): Promise<void> => {
        const {
            booking_id,
            guest_id,
            allotment_id,
            checkout_type,
            skip_refund,
            remarks,
            additional_person_count = 0,
            other_relation_count = 0,
        } = req.body;
        const checked_out_by = req.authUser?.id;

        if (
            !booking_id ||
            !guest_id ||
            !allotment_id ||
            !checked_out_by ||
            !["SCHEDULED", "PRE_CHECKOUT", "DELAYED_CHECKOUT"].includes(
                checkout_type
            )
        ) {
            res.status(400).json({
                message:
                    "booking_id, guest_id, allotment_id, checked_out_by and a valid checkout_type are required.",
            });

            return;
        }

        const client = await pool.connect();

        try {
            await client.query("BEGIN");
            const idempotencyKey = req.get("Idempotency-Key");
            if (idempotencyKey) {
                await client.query(
                    "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                    [idempotencyKey],
                );
            }

            await client.query("SELECT id FROM bookings WHERE id = $1 FOR UPDATE", [booking_id]);

            /*
             * LOCK THE SELECTED ALLOTMENT, INCLUDING A POSSIBLE RETRY
             */
            const allotmentResult = await client.query(
                `
                SELECT
                    a.id,
                    a.booking_id,
                    a.guest_id,
                    a.room_id,
                    a.bed_id,
                    a.allotment_status,
                    r.room_number,
                    rc.category_name,
                    delayed_rate.hourly_rate
                        AS delayed_checkout_hourly_rate,
                    delayed_rate.grace_period_minutes
                        AS checkout_grace_period_minutes

                FROM allotments a

                INNER JOIN rooms r
                    ON r.id = a.room_id
                INNER JOIN room_categories rc
                    ON rc.id = r.category_id
                LEFT JOIN beds bd
                    ON bd.id = a.bed_id
                LEFT JOIN delayed_checkout_rate_cards delayed_rate
                    ON delayed_rate.rate_category = CASE
                        WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_'))
                              LIKE '%VIP%'
                            THEN 'VIP'
                        WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_'))
                              IN ('NAC', 'NON_AC')
                            THEN 'NAC'
                        WHEN UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_'))
                              = 'AC'
                            THEN 'AC'
                    END

                WHERE a.id = $1

                FOR UPDATE OF a
                `,
                [allotment_id]
            );

            if (allotmentResult.rows.length === 0) {
                await client.query("ROLLBACK");

                res.status(404).json({
                    message: "Allotment not found.",
                });

                return;
            }

            const allotment = allotmentResult.rows[0];

            const delayedRateValue = allotment.delayed_checkout_hourly_rate;
            const delayedRate = delayedRateValue == null
                ? null
                : Number(delayedRateValue);
            const graceMinutes = Number(
                allotment.checkout_grace_period_minutes ?? CHECKOUT_GRACE_MINUTES
            );
            await client.query(
                `
                SELECT id
                FROM rooms
                WHERE id = $1
                FOR UPDATE
                `,
                [allotment.room_id]
            );

            /*
             * VERIFY BOOKING + ALLOTMENT
             */
            if (
                allotment.booking_id !== booking_id ||
                allotment.guest_id !== guest_id
            ) {
                await client.query("ROLLBACK");

                res.status(400).json({
                    message:
                        "The selected booking, guest and allotment do not match.",
                });

                return;
            }

            /*
             * REQUIRE REAL CHECK-IN
             */
            const checkInResult = await client.query(
                `
                SELECT
                    id,
                    booking_id,
                    guest_id,
                    allotment_id,
                    check_in_time

                FROM check_ins

                WHERE allotment_id = $1

                ORDER BY check_in_time DESC

                LIMIT 1

                FOR UPDATE
                `,
                [allotment_id]
            );

            if (checkInResult.rows.length === 0) {
                await client.query("ROLLBACK");

                res.status(400).json({
                    message:
                        "This guest has not been checked in yet. Check-out is allowed only after check-in.",
                });

                return;
            }

            const checkIn = checkInResult.rows[0];

            /*
             * VERIFY CHECK-IN GUEST
             */
            if (
                checkIn.booking_id !== booking_id ||
                checkIn.guest_id !== guest_id
            ) {
                await client.query("ROLLBACK");

                res.status(400).json({
                    message:
                        "The check-in record does not match the selected guest.",
                });

                return;
            }

            /*
             * CHECK EXISTING CHECKOUT
             */
            const existingCheckout =
                await client.query(
                    `
                    SELECT id, booking_id, guest_id, allotment_id, check_out_time
                    FROM check_outs
                    WHERE allotment_id = $1
                    LIMIT 1
                    `,
                    [allotment_id]
                );

            if (existingCheckout.rows.length > 0) {
                const replay = existingCheckout.rows[0];
                const housekeepingResult = await client.query(
                    `SELECT id, state, assigned_at, auto_available_at, completed_at, completion_type
                     FROM room_housekeeping_cycles
                     WHERE checkout_id = $1`,
                    [replay.id],
                );
                const remainingResult = await client.query(
                    `SELECT COUNT(*)::INTEGER AS remaining_count
                     FROM allotments a
                     WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'`,
                    [booking_id],
                );
                const replayBookingComplete =
                    Number(remainingResult.rows[0].remaining_count) === 0;
                await client.query("COMMIT");
                res.status(201).json({
                    replayed: true,
                    email_status: null,
                    message: "This guest checkout was already completed.",
                    checkout: replay,
                    checkouts: [replay],
                    checked_out_count: 1,
                    booking_complete: replayBookingComplete,
                    room_status: checkoutRoomStatus(housekeepingResult.rows[0]?.state),
                    housekeeping_required: Boolean(housekeepingResult.rows[0]),
                    housekeeping_cycle: housekeepingResult.rows[0] ?? null,
                    bed_status: allotment.bed_id !== null ? "AVAILABLE" : null,
                });
                return;
            }

            /*
             * VERIFY ACTIVE ALLOTMENT
             */
            if (
                allotment.allotment_status !==
                "ALLOTTED"
            ) {
                await client.query("ROLLBACK");

                res.status(400).json({
                    message:
                        "This allotment is no longer active and cannot be checked out.",
                });

                return;
            }

            const bookingResult =
                await client.query(
                    `
                    SELECT
                        b.expected_check_out_date::text,
                        COALESCE(NULLIF(stay.progress_data ->> 'expected_check_out_time', ''), '${BOOKING_CHECK_OUT_TIME}') AS expected_check_out_time,
                        CURRENT_TIMESTAMP AS checkout_at
                    FROM bookings b
                    LEFT JOIN booking_workflow_progress stay ON stay.booking_id = b.id
                    WHERE b.id = $1
                    FOR UPDATE OF b
                    `,
                    [booking_id]
                );

            const booking = bookingResult.rows[0];
            const window = getCheckoutWindow(
                booking.expected_check_out_date,
                booking.checkout_at,
                booking.expected_check_out_time,
                graceMinutes,
            );
            if (checkout_type !== window.type) {
                await client.query("ROLLBACK");
                res.status(400).json({
                    message: checkoutTypeError(window.type),
                    checkout_type: window.type,
                });
                return;
            }
            if (
                checkout_type === "DELAYED_CHECKOUT" &&
                isLateCheckoutChargeable(String(allotment.category_name)) &&
                (delayedRate === null || !Number.isFinite(delayedRate) || delayedRate < 0)
            ) {
                await client.query("ROLLBACK");
                res.status(409).json({
                    message: "Set the shared delayed check-out rate for this room category in Admin Customize Room and Rates before using Delayed Check-Out.",
                });
                return;
            }

            const remainingBookingGuestsResult =
                await client.query(
                    `
                    SELECT COUNT(*)::INTEGER AS remaining_count
                    FROM allotments a
                    WHERE a.booking_id = $1
                        AND a.allotment_status = 'ALLOTTED'
                    `,
                    [booking_id]
                );
            const isFinalBookingCheckout =
                Number(remainingBookingGuestsResult.rows[0].remaining_count) === 1;

            const priorEarlyCheckoutResult = await client.query(
                `
                SELECT EXISTS (
                    SELECT 1
                    FROM check_outs co
                    INNER JOIN bookings b ON b.id = co.booking_id
                    WHERE co.booking_id = $1
                      AND (co.check_out_time AT TIME ZONE 'Asia/Kolkata')::date
                          < b.expected_check_out_date
                ) AS has_prior_early_checkout
                `,
                [booking_id]
            );
            const hasPriorEarlyCheckout =
                priorEarlyCheckoutResult.rows[0].has_prior_early_checkout;

            if (
                isFinalBookingCheckout &&
                (checkout_type === "PRE_CHECKOUT" || hasPriorEarlyCheckout) &&
                skip_refund !== true
            ) {
                const refundMemoResult =
                    await client.query(
                        `
                        SELECT r.id
                        FROM refunds r
                        WHERE
                            r.booking_id = $1
                            AND r.refund_status IN ('APPROVED', 'PROCESSED')
                            AND EXISTS (
                                SELECT 1
                                FROM refund_memos rm
                                WHERE rm.refund_id = r.id
                            )
                        LIMIT 1
                        `,
                        [booking_id]
                    );

                if (refundMemoResult.rowCount === 0) {
                    await client.query("ROLLBACK");

                    res.status(403).json({
                        message:
                            "Early check-out requires a calculated refund and an approved refund memo.",
                    });

                    return;
                }
            }

            const settlement = await getCheckoutSettlementDue(client, {
                bookingId: booking_id,
                isFinalScope: isFinalBookingCheckout,
                checkoutType: checkout_type,
                allotmentId: allotment_id,
                additionalPersonCount: Number(additional_person_count || 0),
                otherRelationCount: Number(other_relation_count || 0),
            });
            if (settlement && settlement.amount_due > 0) {
                await client.query("ROLLBACK");
                res.status(409).json({
                    message: "Collect the outstanding checkout balance before completing checkout.",
                    requires_settlement_payment: true,
                    amount_due: settlement.amount_due,
                });
                return;
            }

            /*
             * VERIFY USER
             */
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
                    [checked_out_by]
                );

            if (userResult.rows.length === 0) {
                await client.query("ROLLBACK");

                res.status(400).json({
                    message:
                        "Checkout user was not found.",
                });

                return;
            }

            if (!userResult.rows[0].is_active) {
                await client.query("ROLLBACK");

                res.status(403).json({
                    message:
                        "The checkout user is inactive.",
                });

                return;
            }

            /*
             * CREATE CHECKOUT
             */
            const checkoutResult =
                await client.query(
                    `
                    INSERT INTO check_outs (
                        booking_id,
                        guest_id,
                        allotment_id,
                        check_out_time,
                        checked_out_by,
                        remarks,
                        checkout_type,
                        delayed_checkout_hourly_rate
                    )

                    VALUES (
                        $1,
                        $2,
                        $3,
                        CURRENT_TIMESTAMP AT TIME ZONE '${BOOKING_TIME_ZONE}',
                        $4,
                        $5,
                        $6,
                        $7
                    )

                    RETURNING
                        id,
                        booking_id,
                        guest_id,
                        allotment_id,
                        check_out_time,
                        checked_out_by,
                        remarks
                    `,
                    [
                        booking_id,
                        guest_id,
                        allotment_id,
                        checked_out_by,
                        remarks || null,
                        checkout_type,
                        checkout_type === "DELAYED_CHECKOUT" &&
                        isLateCheckoutChargeable(String(allotment.category_name))
                            ? delayedRate
                            : null,
                    ]
                );

            /*
             * RELEASE ALLOTMENT
             */
            await client.query(
                `
                UPDATE allotments
                SET
                    allotment_status = 'RELEASED',
                    released_at = CURRENT_TIMESTAMP
                WHERE id = $1
                `,
                [allotment_id]
            );

            /*
             * RELEASE BED
             *
             * DM / HALL normally have a bed.
             */
            if (allotment.bed_id !== null) {
                await client.query(
                    `
                    UPDATE beds
                    SET
                        bed_status = 'AVAILABLE'
                    WHERE id = $1
                    `,
                    [allotment.bed_id]
                );
            }

            /*
             * CHECK WHETHER ANOTHER REAL
             * CHECKED-IN GUEST IS STILL IN THE ROOM.
             */
            const currentOccupantsResult =
                await client.query(
                    `
                    SELECT
                        COUNT(*)::INTEGER AS current_count

                    FROM check_ins ci

                    INNER JOIN allotments a2
                        ON a2.id = ci.allotment_id

                    LEFT JOIN check_outs co2
                        ON co2.allotment_id = ci.allotment_id

                    WHERE
                        a2.room_id = $1
                        AND co2.id IS NULL
                    `,
                    [allotment.room_id]
                );

            const currentOccupantCount =
                Number(
                    currentOccupantsResult.rows[0]
                        .current_count
                );
            const housekeepingRequired =
                currentOccupantCount === 0 &&
                isHousekeepingApplicableCategory(String(allotment.category_name ?? ""));
            let housekeepingCycle = null;
            if (housekeepingRequired) {
                const cycleResult = await client.query(
                    `
                    INSERT INTO room_housekeeping_cycles (
                        id, room_id, booking_id, checkout_id, state
                    )
                    VALUES ($1, $2, $3, $4, 'PENDING_ASSIGNMENT')
                    ON CONFLICT DO NOTHING
                    RETURNING id, state, assigned_at, auto_available_at, completed_at, completion_type
                    `,
                    [randomUUID(), allotment.room_id, booking_id, checkoutResult.rows[0].id],
                );
                housekeepingCycle = cycleResult.rows[0] ?? null;
                if (!housekeepingCycle) {
                    throw new Error("Unable to persist the pending housekeeping assignment.");
                }
            }

            /*
             * NO OTHER CHECKED-IN GUEST:
             * ROOM BECOMES AVAILABLE.
             *
             * OTHER CHECKED-IN GUEST:
             * ROOM REMAINS OCCUPIED.
             */
            const newRoomStatus =
                currentOccupantCount > 0
                    ? "OCCUPIED"
                    : checkoutRoomStatus(housekeepingCycle?.state);

            await client.query(
                `
                UPDATE rooms
                SET
                    room_status = $2,
                    updated_at = CURRENT_TIMESTAMP
                WHERE
                    id = $1
                    AND room_status <> 'STORE'
                `,
                [
                    allotment.room_id,
                    newRoomStatus,
                ]
            );

            /*
             * UPDATE BOOKING STATUS
             */
            const remainingCheckedInResult =
                await client.query(
                    `
                    SELECT
                        COUNT(*)::INTEGER AS remaining_count

                    FROM allotments a
                    WHERE a.booking_id = $1 AND a.allotment_status = 'ALLOTTED'
                    `,
                    [booking_id]
                );

            const remainingCount =
                Number(
                    remainingCheckedInResult.rows[0]
                        .remaining_count
                );

            if (remainingCount === 0) {
                await client.query(
                    `
                    UPDATE bookings
                    SET
                        booking_status = 'CHECKED_OUT',
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $1
                    `,
                    [booking_id]
                );
            }

            /*
             * COMMIT
             */
            const emailStatus = remainingCount === 0 ? await queueCheckoutEmail(client, booking_id) : null;
            await client.query("COMMIT");
            if (emailStatus === "PENDING") wakeCheckoutMailer();

            res.status(201).json({
                email_status: emailStatus,
                message: housekeepingRequired
                    ? "Guest checked out successfully. Assign housekeeping before reusing this room."
                    : "Guest checked out successfully.",

                checkout:
                    checkoutResult.rows[0],

                booking_complete:
                    remainingCount === 0,

                room_status:
                    newRoomStatus,

                housekeeping_required: housekeepingRequired,
                housekeeping_cycle: housekeepingCycle,
                bed_status: allotment.bed_id !== null ? "AVAILABLE" : null,
            });

        } catch (error) {
            await client.query("ROLLBACK");

            console.error(
                "Error processing checkout:",
                error
            );

            res.status(500).json({
                message:
                    "Failed to process checkout.",
                error:
                    error instanceof Error
                        ? error.message
                        : "Unknown error",
            });

        } finally {
            client.release();
        }
    }
);

export default router;
