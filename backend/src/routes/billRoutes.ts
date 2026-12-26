import express, { Request, Response } from "express";
import type { PoolClient } from "pg";
import { pool } from "../config/db.js";
import { isBillNumber, isFinalBookingReference } from "../services/bookingReference.js";
import {
  calculateDelayedCheckoutFine,
  CHECKOUT_GRACE_MINUTES,
} from "../services/delayedCheckoutFine.js";
import { BOOKING_CHECK_OUT_TIME, BOOKING_TIME_ZONE } from "../services/bookingSchedule.js";
import { validateLegacyBillRateOverride } from "../services/legacyBillRateValidation.js";
import {
  isCheckoutBillPdf, needsCheckoutBillPdf, storeCheckoutBillPdf,
} from "../services/checkoutBillPdf.js";

const router = express.Router();

router.route("/:id/email-pdf")
  .all((req, res, next) => {
    if (req.authUser?.role !== "ADMIN") return res.sendStatus(403);
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
    if (!uuid.test(req.params.id) || typeof req.query.booking_id !== "string" ||
        !uuid.test(req.query.booking_id) || typeof req.query.bill_number !== "string" ||
        !isBillNumber(req.query.bill_number)) {
      return res.sendStatus(400);
    }
    res.set("Cache-Control", "no-store");
    return next();
  })
  .get(async (req, res) => {
    try {
      const needed = await needsCheckoutBillPdf(
        req.params.id, String(req.query.booking_id), String(req.query.bill_number)
      );
      return res.json({ needed });
    } catch {
      return res.sendStatus(503);
    }
  })
  .put(express.raw({ type: "application/pdf", limit: "5mb", inflate: false }), async (req, res) => {
    if (!req.is("application/pdf") || !isCheckoutBillPdf(req.body)) return res.sendStatus(400);
    try {
      await storeCheckoutBillPdf(
        req.params.id, String(req.query.booking_id), String(req.query.bill_number), req.body
      );
      return res.sendStatus(204);
    } catch {
      return res.sendStatus(503);
    }
  });

const getBillPaymentSummary = async (
  client: PoolClient,
  bookingId: string,
  billAmount: number
) => {
  const result = await client.query(
    `
    SELECT
      COALESCE(
        SUM(amount) FILTER (
          WHERE UPPER(payment_status) IN ('SUCCESS', 'COMPLETED', 'PAID', 'RECEIVED')
        ),
        0
      ) AS total_paid,
      COALESCE(
        SUM(amount) FILTER (
          WHERE UPPER(payment_status) IN ('SUCCESS', 'COMPLETED', 'PAID', 'RECEIVED')
            AND NOT EXISTS (
              SELECT 1 FROM checkout_settlement_payments csp
              WHERE csp.payment_id = payments.id
            )
        ),
        0
      ) AS original_paid,
      COALESCE(
        SUM(amount) FILTER (
          WHERE UPPER(payment_status) IN ('SUCCESS', 'COMPLETED', 'PAID', 'RECEIVED')
            AND EXISTS (
              SELECT 1 FROM checkout_settlement_payments csp
              WHERE csp.payment_id = payments.id
            )
        ),
        0
      ) AS additional_paid,
      STRING_AGG(
        DISTINCT payment_method,
        ', '
        ORDER BY payment_method
      ) FILTER (
        WHERE UPPER(payment_status) IN ('SUCCESS', 'COMPLETED', 'PAID', 'RECEIVED')
      ) AS payment_methods
    FROM payments
    WHERE booking_id = $1
    `,
    [bookingId]
  );

  const creditMemoResult = await client.query(`
    SELECT COALESCE(SUM(amount), 0)::NUMERIC(12,2) AS settled_amount,
      COALESCE(JSON_AGG(JSON_BUILD_OBJECT(
        'payment_date', payment_date::TEXT,
        'payment_mode', payment_mode,
        'amount', amount::NUMERIC(12,2),
        'transaction_reference', transaction_reference,
        'receipt_number', receipt_number
      ) ORDER BY payment_date, created_at), '[]'::JSON) AS details,
      STRING_AGG(DISTINCT payment_mode, ', ' ORDER BY payment_mode) AS payment_modes
    FROM credit_memo_settlement_transactions
    WHERE booking_id = $1
  `, [bookingId]);

  const creditMemoPaid = Number(creditMemoResult.rows[0].settled_amount) || 0;
  const totalPaid = (Number(result.rows[0].total_paid) || 0) + creditMemoPaid;
  const originalPaid = (Number(result.rows[0].original_paid) || 0) + creditMemoPaid;
  const additionalPaid = Number(result.rows[0].additional_paid) || 0;
  const paymentStatus =
    billAmount > 0 && totalPaid + 0.01 >= billAmount
      ? "PAID"
      : totalPaid > 0
        ? "PARTIALLY PAID"
        : "PENDING";

  return {
    payment_status: paymentStatus,
    payment_method: [result.rows[0].payment_methods, creditMemoResult.rows[0].payment_modes].filter(Boolean).join(", ") || null,
    amount_paid: totalPaid,
    original_amount_paid: originalPaid,
    additional_amount_paid: additionalPaid,
    credit_memo_settlement_details: creditMemoResult.rows[0].details,
  };
};

/*
=========================================================
BILL GENERATION
POST /api/bills/generate
=========================================================
*/

router.post(
  "/generate",
  async (req: Request, res: Response): Promise<void> => {
    const {
      booking_id,
      guest_id,
      check_out_id,
      generated_by,
      additional_person_count,
      other_relation_count,
    } = req.body;

    if (
      !booking_id ||
      !guest_id ||
      !check_out_id ||
      !generated_by
    ) {
      res.status(400).json({
        message:
          "booking_id, guest_id, check_out_id and generated_by are required.",
      });
      return;
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      /*
      =====================================================
      1. GET CHECKOUT DETAILS
      =====================================================

      IMPORTANT:
      beds is LEFT JOIN because AC/NAC/AC VIP
      room-level allotments can have NULL bed_id.
      =====================================================
      */

      const checkoutResult = await client.query(
        `
        SELECT
          co.id AS check_out_id,
          co.booking_id,
          co.guest_id,
          co.check_out_time,
          co.checked_out_by,

          b.booking_reference,
          b.check_in_date,
          b.expected_check_out_date,
          b.booking_type,
          b.booking_status,
          b.approval_status,
          sm.full_name AS booking_person_name,
          (
            SELECT string_agg(DISTINCT booking_guest.guest_name, ', ' ORDER BY booking_guest.guest_name)
            FROM booking_guests bg
            INNER JOIN guests booking_guest ON booking_guest.id = bg.guest_id
            WHERE bg.booking_id = b.id
          ) AS booking_guest_names,
          bp.guest_type AS priced_guest_type,
          bp.accommodation_category AS priced_category,
          bp.accommodation_rate AS priced_accommodation_rate,
          legacy_rate.daily_rate AS legacy_daily_rate,
          legacy_rate.guest_type AS legacy_guest_type,
          legacy_rate.accommodation_category AS legacy_category,
          legacy_rate.authorization_reason AS legacy_authorization_reason,
          legacy_rate.authorized_by AS legacy_authorized_by,
          legacy_rate.authorized_at AS legacy_authorized_at,

          g.guest_name,
          g.gender,
          g.mobile_number,
          g.email,
          g.address,
          g.identity_type,
          g.identity_number,
          g.designation,
          g.department,
          g.organization,
          g.rank,

          a.id AS allotment_id,
          a.room_id,
          a.bed_id,
          a.allotment_status,
          card.esm_room_rate AS rate_card_esm_rate,
          card.serving_room_rate AS rate_card_serving_rate,
          card.civilian_room_rate AS rate_card_civilian_rate,

          (
            SELECT string_agg(DISTINCT billing_room.room_number, ', ' ORDER BY billing_room.room_number)
            FROM allotments booking_allotment
            INNER JOIN rooms billing_room
              ON billing_room.id = booking_allotment.room_id
            INNER JOIN check_ins billing_check_in
              ON billing_check_in.allotment_id = booking_allotment.id
            WHERE booking_allotment.booking_id = b.id
          ) AS room_number,
          r.total_beds,

          rc.category_name,

          bd.bed_number

        FROM check_outs co

        INNER JOIN bookings b
          ON b.id = co.booking_id

        LEFT JOIN booking_service_members sm
          ON sm.booking_id = b.id

        LEFT JOIN booking_pricing bp
          ON bp.booking_id = b.id

        INNER JOIN guests g
          ON g.id = co.guest_id

        INNER JOIN allotments a
          ON a.id = co.allotment_id

        INNER JOIN rooms r
          ON r.id = a.room_id

        INNER JOIN room_categories rc
          ON rc.id = r.category_id

        LEFT JOIN beds bd
          ON bd.id = a.bed_id

        LEFT JOIN room_rate_cards card
          ON card.room_id = a.room_id

        LEFT JOIN booking_legacy_bill_rates legacy_rate
          ON legacy_rate.booking_id = b.id
         AND legacy_rate.room_id = a.room_id

        WHERE
          co.id = $1
          AND co.booking_id = $2
          AND co.guest_id = $3

        LIMIT 1
        FOR UPDATE OF co
        `,
        [
          check_out_id,
          booking_id,
          guest_id,
        ]
      );

      if (checkoutResult.rows.length === 0) {
        await client.query("ROLLBACK");

        res.status(404).json({
          message:
            "Checkout record was not found.",
        });

        return;
      }

      const checkout =
        checkoutResult.rows[0];

      if (checkout.booking_status !== "CHECKED_OUT") {
        await client.query("ROLLBACK");
        res.status(409).json({
          message: "The booking-level final bill can be generated only after all checked-in guests have checked out.",
        });
        return;
      }

      await client.query(
        "SELECT id FROM bookings WHERE id = $1 FOR UPDATE",
        [booking_id]
      );

      const existingBillResult =
        await client.query(
          `
          SELECT
            id,
            booking_id,
            bill_number,
            bill_date,
            room_charges,
            food_charges,
            other_charges,
            discount_amount,
            total_amount,
            payment_status,
            payment_method,
            created_at,
            created_at AT TIME ZONE 'Asia/Kolkata' AS generated_at

          FROM bills

          WHERE booking_id = $1
             OR check_out_id = $2

          LIMIT 1
          `,
          [booking_id, check_out_id]
        );

      if (existingBillResult.rows.length > 0) {
        const existingBill = existingBillResult.rows[0];
        const paymentSummary = await getBillPaymentSummary(
          client,
          booking_id,
          Number(existingBill.total_amount)
        );
        await client.query("ROLLBACK");

        res.status(200).json({
          message: "A bill already exists for this check-out.",
          bill: {
            ...existingBill,
            ...paymentSummary,
          },
        });

        return;
      }

      const hasPricingSnapshot =
        Boolean(checkout.priced_guest_type) &&
        checkout.priced_accommodation_rate !== null;

      if (
        !hasPricingSnapshot &&
        checkout.legacy_daily_rate !== null
      ) {
        checkout.priced_guest_type =
          checkout.legacy_guest_type;
        checkout.priced_accommodation_rate =
          checkout.legacy_daily_rate;
        checkout.priced_category =
          checkout.legacy_category;
      } else if (!hasPricingSnapshot) {
        const validation = validateLegacyBillRateOverride({
          legacyDailyRate: req.body.legacy_daily_rate,
          legacyGuestType: req.body.legacy_guest_type,
          legacyAuthorizationReason: req.body.legacy_authorization_reason,
          confirmLegacyRate: req.body.confirm_legacy_rate,
          userRole: req.authUser?.role,
        });

        if (validation.isRequired) {
          await client.query("ROLLBACK");
          res.status(409).json({
            code: "LEGACY_PRICING_REQUIRED",
            message: validation.error,
            rate_card_rates: {
              ESM: checkout.rate_card_esm_rate,
              SERVING: checkout.rate_card_serving_rate,
              CIVILIAN: checkout.rate_card_civilian_rate,
            },
          });
          return;
        }

        if (!validation.isValid) {
          await client.query("ROLLBACK");
          res.status(
            req.authUser?.role === "ADMIN" ? 400 : 403
          ).json({
            message: validation.error,
          });
          return;
        }

        const legacyRate = validation.normalizedRate!;
        const legacyGuestType = validation.normalizedGuestType!;
        const authorizationReason = validation.normalizedAuthorizationReason!;

        await client.query(
          `
          INSERT INTO booking_legacy_bill_rates (
            booking_id,
            room_id,
            daily_rate,
            guest_type,
            accommodation_category,
            authorization_reason,
            authorized_by
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          `,
          [
            checkout.booking_id,
            checkout.room_id,
            legacyRate,
            legacyGuestType,
            String(checkout.category_name).toUpperCase(),
            authorizationReason,
            req.authUser!.id,
          ]
        );

        checkout.priced_guest_type = legacyGuestType;
        checkout.priced_accommodation_rate = legacyRate;
        checkout.priced_category =
          String(checkout.category_name).toUpperCase();
        checkout.legacy_authorization_reason =
          authorizationReason;
        checkout.legacy_authorized_by =
          req.authUser!.id;
        checkout.legacy_authorized_at =
          new Date().toISOString();
      }

      /*
      =====================================================
      3. VERIFY BILL GENERATOR
      =====================================================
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

          LIMIT 1
          `,
          [generated_by]
        );

      if (userResult.rows.length === 0) {
        await client.query("ROLLBACK");

        res.status(404).json({
          message:
            "Bill generating user was not found.",
        });

        return;
      }

      if (
        !userResult.rows[0].is_active
      ) {
        await client.query("ROLLBACK");

        res.status(403).json({
          message:
            "The bill generating user is inactive.",
        });

        return;
      }

      /*
      =====================================================
      4. CALCULATE STAY DAYS
      =====================================================
      */

      const checkInDate =
        new Date(
          checkout.check_in_date
        );

      const checkOutDate =
        new Date(
          checkout.check_out_time
        );

      checkInDate.setHours(
        0,
        0,
        0,
        0
      );

      checkOutDate.setHours(
        0,
        0,
        0,
        0
      );

      const millisecondsPerDay =
        1000 * 60 * 60 * 24;

      let stayDays = Math.ceil(
        (
          checkOutDate.getTime() -
          checkInDate.getTime()
        ) / millisecondsPerDay
      );

      if (stayDays < 1) {
        stayDays = 1;
      }

      /*
      =====================================================
      5. ADDITIONAL MEMBERS
      =====================================================
      */

      const additionalPersonCount =
        Math.max(
          0,
          Number(
            additional_person_count || 0
          )
        );

      const otherRelationCount =
        Math.max(
          0,
          Number(
            other_relation_count || 0
          )
        );

      if (
        otherRelationCount >
        additionalPersonCount
      ) {
        await client.query("ROLLBACK");

        res.status(400).json({
          message:
            "Other relation count cannot be greater than additional person count.",
        });

        return;
      }

      const guestType =
        String(checkout.priced_guest_type).toUpperCase();
      const accommodationType =
        String(checkout.priced_category).toUpperCase();
      const isServing =
        guestType === "SERVING";

      if (
        !["ESM", "SERVING", "CIVILIAN"].includes(guestType)
      ) {
        throw new Error(
          "The booking pricing snapshot has an unsupported guest type."
        );
      }

      const accommodationRate =
        Number(checkout.priced_accommodation_rate);

      if (
        !Number.isFinite(accommodationRate) ||
        accommodationRate <= 0
      ) {
        throw new Error(
          "The booking pricing snapshot has an invalid accommodation rate."
        );
      }

      /*
      =====================================================
      9. ROOM / BED CHARGES
      =====================================================
      */

      const accommodationUsageResult = await client.query(
        `
        WITH unit_stays AS (
          SELECT
            CASE
              WHEN a.bed_id IS NULL THEN 'ROOM:' || a.room_id::text
              ELSE 'BED:' || a.bed_id::text
            END AS unit_key,
            a.room_id,
            a.bed_id,
            MAX(room.room_number) AS room_number,
            MAX(bed.bed_number) AS bed_number,
            MAX(occupant.guest_name) AS guest_name,
            MAX(acceptance.guest_type) AS guest_type,
            MIN(ci.check_in_time AT TIME ZONE 'Asia/Kolkata')::date AS check_in_date,
            MAX(co.check_out_time AT TIME ZONE 'Asia/Kolkata')::date AS check_out_date,
            MIN(ci.check_in_time) AS actual_check_in,
            MAX(co.check_out_time) AS actual_check_out,
            MAX(
              COALESCE(
                legacy_rate.daily_rate,
                CASE
                  WHEN a.bed_id IS NOT NULL
                       AND acceptance.guest_type = 'ESM'
                    THEN card.esm_room_rate
                  WHEN a.bed_id IS NOT NULL
                       AND acceptance.guest_type = 'SERVING'
                    THEN card.serving_room_rate
                  WHEN a.bed_id IS NOT NULL
                       AND acceptance.guest_type = 'CIVILIAN'
                    THEN card.civilian_room_rate
                  WHEN a.bed_id IS NOT NULL
                       AND UPPER(COALESCE(occupant.relationship, 'OTHER')) <> 'SELF'
                    THEN card.civilian_room_rate
                  WHEN UPPER(bp.guest_type) = 'ESM'
                    THEN card.esm_room_rate
                  WHEN UPPER(bp.guest_type) = 'SERVING'
                    THEN card.serving_room_rate
                  WHEN UPPER(bp.guest_type) = 'CIVILIAN'
                    THEN card.civilian_room_rate
                END
              )
            ) AS daily_rate
          FROM allotments a
          INNER JOIN check_ins ci ON ci.allotment_id = a.id
          INNER JOIN check_outs co ON co.allotment_id = a.id
          LEFT JOIN booking_pricing bp ON bp.booking_id = a.booking_id
          LEFT JOIN guests occupant
            ON occupant.id = a.guest_id
          LEFT JOIN booking_acceptances acceptance
            ON acceptance.booking_id = a.booking_id
           AND acceptance.guest_id = a.guest_id
          LEFT JOIN rooms room
            ON room.id = a.room_id
          LEFT JOIN beds bed
            ON bed.id = a.bed_id
          LEFT JOIN room_rate_cards card ON card.room_id = a.room_id
          LEFT JOIN booking_legacy_bill_rates legacy_rate
            ON legacy_rate.booking_id = a.booking_id
           AND legacy_rate.room_id = a.room_id
          WHERE a.booking_id = $1
          GROUP BY 1, a.room_id, a.bed_id
        )
        SELECT
          COUNT(*)::INTEGER AS accommodation_units,
          COALESCE(SUM(GREATEST(1, check_out_date - check_in_date)), 0)::INTEGER
            AS accommodation_unit_days,
          COUNT(*) FILTER (
            WHERE daily_rate IS NULL OR daily_rate <= 0
          )::INTEGER AS invalid_rate_units,
          COALESCE(
            SUM(GREATEST(1, check_out_date - check_in_date) * daily_rate),
            0
          )::NUMERIC AS room_charges,
          COALESCE(
            jsonb_agg(
              jsonb_build_object(
                'room_number', room_number,
                'bed_number', bed_number,
                'guest_name', guest_name,
                'guest_type', guest_type,
                'check_in_date', check_in_date,
                'check_out_date', check_out_date,
                'check_in_at', TO_CHAR(actual_check_in, 'DD/MM/YYYY HH12:MI:SS AM'),
                'check_out_at', TO_CHAR(actual_check_out, 'DD/MM/YYYY HH12:MI:SS AM'),
                'daily_rate', daily_rate,
                'stay_days', GREATEST(1, check_out_date - check_in_date),
                'amount',
                  ROUND(
                    daily_rate * GREATEST(1, check_out_date - check_in_date),
                    2
                  )
              )
              ORDER BY unit_key
            ) FILTER (WHERE daily_rate IS NOT NULL AND daily_rate > 0),
            '[]'::jsonb
          ) AS accommodation_rate_details
        FROM unit_stays
        `,
        [booking_id]
      );
      const accommodationUnits = Number(
        accommodationUsageResult.rows[0].accommodation_units
      );
      const accommodationUnitDays = Number(
        accommodationUsageResult.rows[0].accommodation_unit_days
      );
      const roomCharges = Number(
        accommodationUsageResult.rows[0].room_charges
      );
      const invalidRateUnits = Number(
        accommodationUsageResult.rows[0].invalid_rate_units
      );
      if (
        !Number.isSafeInteger(accommodationUnits) ||
        accommodationUnits < 1 ||
        !Number.isSafeInteger(accommodationUnitDays) ||
        accommodationUnitDays < 1 ||
        invalidRateUnits > 0 ||
        !Number.isFinite(roomCharges) ||
        roomCharges <= 0
      ) {
        throw new Error(
          invalidRateUnits > 0
            ? "A checked-in accommodation unit is missing a valid daily rate."
            : "No checked-in accommodation units were found for this booking."
        );
      }
      const billedAverageRate =
        roomCharges / accommodationUnitDays;

      const delayedCheckoutResult = await client.query(
        `
        WITH unit_checkout_rows AS (
          SELECT
            CASE
              WHEN a.bed_id IS NULL THEN 'ROOM:' || a.room_id::text
              ELSE 'BED:' || a.bed_id::text
            END AS unit_key,
            MAX(room.room_number) AS room_number,
            MAX(bed.bed_number) AS bed_number,
            MAX(co.check_out_time) AS actual_checkout_at,
            MAX(co.delayed_checkout_hourly_rate) AS hourly_rate,
            MAX(COALESCE(delayed_rate.grace_period_minutes, ${CHECKOUT_GRACE_MINUTES})) AS grace_period_minutes,
            MAX((b.expected_check_out_date + COALESCE(
              NULLIF(stay.progress_data ->> 'expected_check_out_time', '')::time,
              TIME '${BOOKING_CHECK_OUT_TIME}'
            )) AT TIME ZONE '${BOOKING_TIME_ZONE}') AS expected_checkout_at
          FROM check_outs co
          INNER JOIN allotments a ON a.id = co.allotment_id
          INNER JOIN bookings b ON b.id = co.booking_id
          LEFT JOIN rooms room ON room.id = a.room_id
          LEFT JOIN room_categories category ON category.id = room.category_id
          LEFT JOIN booking_workflow_progress stay ON stay.booking_id = b.id
          LEFT JOIN delayed_checkout_rate_cards delayed_rate
            ON delayed_rate.rate_category = CASE
              WHEN UPPER(REPLACE(REPLACE(TRIM(category.category_name), '-', '_'), ' ', '_')) LIKE '%VIP%' THEN 'VIP'
              WHEN UPPER(REPLACE(REPLACE(TRIM(category.category_name), '-', '_'), ' ', '_')) IN ('NAC','NON_AC') THEN 'NAC'
              WHEN UPPER(REPLACE(REPLACE(TRIM(category.category_name), '-', '_'), ' ', '_')) = 'AC' THEN 'AC'
            END
          LEFT JOIN beds bed ON bed.id = a.bed_id
          WHERE co.booking_id = $1
            AND co.checkout_type = 'DELAYED_CHECKOUT'
            AND a.bed_id IS NULL
          GROUP BY
            1,
            a.room_id,
            a.bed_id,
            b.expected_check_out_date
        )
        SELECT
          unit_key,
          room_number,
          bed_number,
          expected_checkout_at,
          actual_checkout_at,
          hourly_rate
        FROM unit_checkout_rows
        ORDER BY unit_key
        `,
        [booking_id]
      );
      const delayedCheckoutUnits = delayedCheckoutResult.rows.map(
        (unit: {
          unit_key: string;
          room_number: string;
          bed_number: number | null;
          expected_checkout_at: Date | string;
          actual_checkout_at: Date | string;
          hourly_rate: number | string;
          grace_period_minutes: number | string;
        }) => {
          const hourlyRate = Number(unit.hourly_rate);
          const fine = calculateDelayedCheckoutFine(
            unit.expected_checkout_at,
            unit.actual_checkout_at,
            hourlyRate,
            Number(unit.grace_period_minutes)
          );
          return {
            unit_key: unit.unit_key,
            room_number: unit.room_number,
            bed_number: unit.bed_number,
            billable_hours: fine.billableHours,
            hourly_rate: hourlyRate,
            amount: fine.amount,
          };
        }
      );
      const delayedCheckoutCharges = delayedCheckoutUnits.reduce(
        (total, unit) => total + unit.amount,
        0
      );

      /*
      =====================================================
      10. ADDITIONAL PERSON CHARGES
      =====================================================
      */

      const normalAdditionalCount =
        additionalPersonCount -
        otherRelationCount;

      const additionalPersonRate =
        guestType === "ESM" ? 80 : 100;

      const otherRelationRate = 150;

      const additionalPersonCharges =
        normalAdditionalCount *
        additionalPersonRate;

      const otherRelationCharges =
        otherRelationCount *
        otherRelationRate;

      const otherCharges =
        additionalPersonCharges +
        otherRelationCharges +
        delayedCheckoutCharges;

      /*
      =====================================================
      11. FOOD
      =====================================================
      */

      const foodCharges = 0;

      /*
      =====================================================
      12. DISCOUNT
      =====================================================
      */

      const discountAmount = 0;

      /*
      =====================================================
      13. TOTAL
      =====================================================
      */

      const totalAmount =
        roomCharges +
        foodCharges +
        otherCharges -
        discountAmount;
      const paymentSummary = await getBillPaymentSummary(
        client,
        booking_id,
        totalAmount
      );

      /*
      =====================================================
      14. BILL NUMBER

      EXISTING FUNCTION IS PRESERVED.

      FORMAT:
      MMDD + 4 DIGIT SEQUENCE
      =====================================================
      */

      const billNumberResult = isFinalBookingReference(checkout.booking_reference)
        ? { rows: [{ bill_number: checkout.booking_reference }] }
        :
        await client.query(
          `
          SELECT
            generate_bill_number(
              $1::DATE
            ) AS bill_number
          `,
          [
            checkout.check_out_time,
          ]
        );

      const billNumber =
        billNumberResult.rows[0]
          .bill_number;

      /*
      =====================================================
      15. INSERT BILL
      =====================================================
      */

      const billInsertResult =
        await client.query(
          `
          INSERT INTO bills (
            booking_id,
            guest_id,
            check_out_id,
            bill_number,
            bill_date,
            room_charges,
            food_charges,
            other_charges,
            discount_amount,
            total_amount,
            payment_status,
            payment_method,
            generated_by
          )

          VALUES (
            $1,
            $2,
            $3,
            $4,
            CURRENT_DATE,
            $5,
            $6,
            $7,
            $8,
            $9,
            'PENDING',
            NULL,
            $10
          )

          RETURNING
            id,
            booking_id,
            guest_id,
            check_out_id,
            bill_number,
            bill_date,
            room_charges,
            food_charges,
            other_charges,
            discount_amount,
            total_amount,
            payment_status,
            payment_method,
            generated_by,
            created_at,
            created_at AT TIME ZONE 'Asia/Kolkata' AS generated_at
          `,
          [
            booking_id,
            guest_id,
            check_out_id,
            billNumber,
            roomCharges,
            foodCharges,
            otherCharges,
            discountAmount,
            totalAmount,
            generated_by,
          ]
        );

      await client.query("COMMIT");

      /*
      =====================================================
      16. RESPONSE
      =====================================================
      */

      res.status(201).json({
        message:
          "Bill generated successfully.",

        bill:
          {
            ...billInsertResult.rows[0],
            ...paymentSummary,
          },

        details: {
          pricing_source:
            checkout.legacy_authorized_by
              ? "ADMIN_AUTHORIZED_LEGACY_RATE"
              : "BOOKING_PRICING_SNAPSHOT",

          legacy_daily_rate:
            checkout.legacy_authorized_by
              ? Number(checkout.priced_accommodation_rate)
              : null,

          legacy_authorization_reason:
            checkout.legacy_authorization_reason ?? null,

          legacy_authorized_by:
            checkout.legacy_authorized_by ?? null,

          legacy_authorized_at:
            checkout.legacy_authorized_at ?? null,

          booking_reference:
            checkout.booking_reference,

          booking_person_name:
            checkout.booking_person_name,

          booking_guest_names:
            checkout.booking_guest_names,

          guest_name:
            checkout.guest_name,

          mobile_number:
            checkout.mobile_number,

          room_number:
            checkout.room_number,

          bed_number:
            checkout.bed_number,

          accommodation_type:
            accommodationType,

          category_name:
            checkout.category_name,

          is_serving:
            isServing,

          stay_days:
            stayDays,

          accommodation_rate:
            billedAverageRate,

          accommodation_units:
            accommodationUnits,

          accommodation_unit_days:
            accommodationUnitDays,
          accommodation_rate_details:
            accommodationUsageResult.rows[0].accommodation_rate_details,
          room_charges:
            roomCharges,

          additional_person_count:
            additionalPersonCount,

          additional_person_rate:
            additionalPersonRate,

          additional_person_charges:
            additionalPersonCharges,

          other_relation_count:
            otherRelationCount,

          other_relation_rate:
            otherRelationRate,

          other_relation_charges:
            otherRelationCharges,

          delayed_checkout_charges:
            delayedCheckoutCharges,

          delayed_checkout_units:
            delayedCheckoutUnits,

          food_charges:
            foodCharges,

          discount_amount:
            discountAmount,

          total_amount:
            totalAmount,
        },

        guest: {
          guest_name:
            checkout.guest_name,

          gender:
            checkout.gender,

          mobile_number:
            checkout.mobile_number,

          email:
            checkout.email,

          address:
            checkout.address,

          identity_type:
            checkout.identity_type,

          identity_number:
            checkout.identity_number,

          designation:
            checkout.designation,

          department:
            checkout.department,

          organization:
            checkout.organization,

          rank:
            checkout.rank,
        },

        stay: {
          check_in_date:
            checkout.check_in_date,

          check_out_time:
            checkout.check_out_time,

          stay_days:
            stayDays,
        },

        accommodation: {
          room_number:
            checkout.room_number,

          bed_number:
            checkout.bed_number,

          category:
            checkout.category_name,

          type:
            accommodationType,
        },
      });
    } catch (error) {
      await client.query("ROLLBACK");

      console.error(
        "Error generating bill:",
        error
      );

      res.status(500).json({
        message:
          "Failed to generate bill.",
      });
    } finally {
      client.release();
    }
  }
);

/*
=========================================================
GET BILL BY ID
GET /api/bills/:id
=========================================================
*/

router.get(
  "/:id",
  async (
    req: Request,
    res: Response
  ): Promise<void> => {
    try {
      const { id } = req.params;

      const result =
        await pool.query(
          `
          SELECT
            bl.id,
            bl.booking_id,
            bl.guest_id,
            bl.check_out_id,
            bl.bill_number,
            bl.bill_date,
            bl.room_charges,
            bl.food_charges,
            bl.other_charges,
            bl.discount_amount,
            bl.total_amount,
            bl.payment_status,
            bl.payment_method,
            bl.generated_by,
            bl.created_at,
            bl.created_at AT TIME ZONE 'Asia/Kolkata' AS generated_at,

            b.booking_reference,
            b.check_in_date,
            b.expected_check_out_date,

            g.guest_name,
            g.mobile_number,
            g.email,
            g.address,
            g.identity_type,
            g.identity_number,
            g.designation,
            g.department,
            g.organization,
            g.rank,

            co.check_out_time,

            u.full_name AS generated_by_name

          FROM bills bl

          INNER JOIN bookings b
            ON b.id = bl.booking_id

          INNER JOIN guests g
            ON g.id = bl.guest_id

          INNER JOIN check_outs co
            ON co.id = bl.check_out_id

          INNER JOIN users u
            ON u.id = bl.generated_by

          WHERE bl.id = $1

          LIMIT 1
          `,
          [id]
        );

      if (result.rows.length === 0) {
        res.status(404).json({
          message:
            "Bill not found.",
        });

        return;
      }

      res.json(result.rows[0]);
    } catch (error) {
      console.error(
        "Error loading bill:",
        error
      );

      res.status(500).json({
        message:
          "Failed to load bill.",
      });
    }
  }
);

/*
=========================================================
GET ALL BILLS
GET /api/bills
=========================================================
*/

router.get(
  "/",
  async (
    _req: Request,
    res: Response
  ): Promise<void> => {
    try {
      const result =
        await pool.query(
          `
          SELECT
            bl.id,
            bl.bill_number,
            bl.bill_date,
            bl.room_charges,
            bl.food_charges,
            bl.other_charges,
            bl.discount_amount,
            bl.total_amount,
            bl.payment_status,
            bl.payment_method,
            bl.created_at,
            bl.created_at AT TIME ZONE 'Asia/Kolkata' AS generated_at,

            b.booking_reference,

            g.guest_name,
            g.mobile_number,

            u.full_name AS generated_by_name

          FROM bills bl

          INNER JOIN bookings b
            ON b.id = bl.booking_id

          INNER JOIN guests g
            ON g.id = bl.guest_id

          INNER JOIN users u
            ON u.id = bl.generated_by

          ORDER BY
            bl.created_at DESC
          `
        );

      res.json(result.rows);
    } catch (error) {
      console.error(
        "Error loading bills:",
        error
      );

      res.status(500).json({
        message:
          "Failed to load bills.",
      });
    }
  }
);

export default router;
