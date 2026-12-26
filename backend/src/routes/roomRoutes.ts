import { Router } from "express";
import { pool } from "../config/db.js";
import { getSuccessfulPaymentStatus } from "../services/successfulPaymentStatus.js";
import { completeExpiredHousekeepingCycles } from "../services/roomHousekeeping.js";
import { BOOKING_CHECK_IN_TIME, BOOKING_TIME_ZONE } from "../services/bookingSchedule.js";
import { BedHoldConflict, syncBedHolds, validBedSelections } from "../services/dormitoryHolds.js";
import { isRequestId } from "../services/receptionistBookingRequests.js";
import { AUTHORITY_ROLES } from "../services/vipRoomPermission.js";
import { CHECKOUT_GRACE_MINUTES } from "../services/delayedCheckoutFine.js";
import {
  accommodationConflictPredicate,
  isBedwiseAccommodation,
  isReservableBedStatus,
  isWholeRoomCategory,
} from "../services/accommodationType.js";

const router = Router();

const isValidRoomNumber = (roomNumber: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,19}$/.test(roomNumber);

interface RequestedDateRange {
  checkIn: string | null;
  checkOut: string | null;
}

const readRequestedDateRange = (
  req: {
    query: Record<string, unknown>;
  }
): RequestedDateRange | null => {
  const checkInValue =
    req.query.check_in_date;
  const checkOutValue =
    req.query.expected_check_out_date;

  if (
    checkInValue === undefined &&
    checkOutValue === undefined
  ) {
    return {
      checkIn: null,
      checkOut: null,
    };
  }

  const checkIn =
    typeof checkInValue === "string"
      ? checkInValue
      : "";
  const checkOut =
    typeof checkOutValue === "string"
      ? checkOutValue
      : "";
  const validDate = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(
      Date.parse(`${value}T00:00:00.000Z`)
    ) &&
    new Date(`${value}T00:00:00.000Z`)
      .toISOString()
      .startsWith(value);

  if (
    !validDate(checkIn) ||
    !validDate(checkOut) ||
    checkOut < checkIn
  ) {
    return null;
  }

  return {
    checkIn,
    checkOut,
  };
};

router.get("/rate-card", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can view rate cards.",
    });
  }

  try {
    const result = await pool.query(
      `
      SELECT
        r.id,
        r.room_number,
        r.total_beds,
        r.is_bookable,
        r.gender_restriction,
        r.room_note,
        rc.category_name,
        r.is_under_maintenance,
        card.room_capacity,
        card.bed_capacity,
        card.esm_room_rate,
        card.serving_room_rate,
        card.civilian_room_rate
      FROM rooms r
      INNER JOIN room_categories rc
        ON rc.id = r.category_id
      LEFT JOIN room_rate_cards card
        ON card.room_id = r.id
      WHERE
        r.is_active = TRUE
      ORDER BY rc.category_name, r.room_number
      `
    );

    return res.json({ success: true, rooms: result.rows });
  } catch (error) {
    console.error("Room rate-card fetch error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch room rates.",
    });
  }
});

router.post("/", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can add rooms.",
    });
  }

  const roomNumber =
    typeof req.body?.room_number === "string"
      ? req.body.room_number.trim()
      : "";
  const requestedCategory =
    typeof req.body?.category === "string"
      ? req.body.category.trim().toUpperCase()
      : "";
  const roomCapacity = Number(req.body?.room_capacity);
  const bedCapacity = Number(req.body?.bed_capacity);
  const parseOptionalRate = (value: unknown): number | null | undefined => {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "number" && typeof value !== "string") return undefined;
    const rate = Number(value);
    return Number.isFinite(rate) && rate > 0 && rate <= 9_999_999_999.99
      ? rate
      : undefined;
  };
  const rates = [
    parseOptionalRate(req.body?.esm_room_rate),
    parseOptionalRate(req.body?.serving_room_rate),
    parseOptionalRate(req.body?.civilian_room_rate),
  ];
  const isBookable = req.body?.is_bookable;
  const isUnderMaintenance = req.body?.is_under_maintenance;

  if (
    !isValidRoomNumber(roomNumber) ||
    !["AC", "NAC"].includes(requestedCategory) ||
    !Number.isSafeInteger(roomCapacity) ||
    roomCapacity < 1 ||
    roomCapacity > 2_147_483_647 ||
    !Number.isSafeInteger(bedCapacity) ||
    bedCapacity < 0 ||
    bedCapacity > 2_147_483_647 ||
    rates.some((rate) => rate === undefined) ||
    typeof isBookable !== "boolean" ||
    typeof isUnderMaintenance !== "boolean" ||
    (isBookable && bedCapacity < 1)
  ) {
    return res.status(400).json({
      success: false,
      message:
        "Provide a room number using 1 to 20 letters, numbers, spaces, periods, hyphens or underscores, AC or NAC category, valid capacities and rates, and a valid availability status.",
    });
  }

  const categoryName = requestedCategory === "AC" ? "AC" : "NON_AC";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      [`room-number:${roomNumber.toUpperCase()}`]
    );

    const duplicateRoom = await client.query(
      `
      SELECT 1
      FROM rooms
      WHERE UPPER(TRIM(room_number)) = UPPER(TRIM($1))
      LIMIT 1
      `,
      [roomNumber]
    );
    if (duplicateRoom.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "That room number is already in use by another room.",
      });
    }

    const categoryResult = await client.query(
      `
      SELECT id, category_name
      FROM room_categories
      WHERE CASE $1::TEXT
        WHEN 'AC' THEN UPPER(TRIM(category_name)) = 'AC'
        WHEN 'NON_AC' THEN
          UPPER(REPLACE(REPLACE(TRIM(category_name), '-', '_'), ' ', '_'))
            IN ('NON_AC', 'NAC')
      END
      ORDER BY CASE WHEN UPPER(TRIM(category_name)) = $1 THEN 0 ELSE 1 END
      LIMIT 1
      `,
      [categoryName]
    );
    if (categoryResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: `The ${requestedCategory} room category is not configured.`,
      });
    }

    let permissionTemplate = null;
    if (isBookable) {
      permissionTemplate = await client.query(
        `
        SELECT DISTINCT ON (permission.role_name)
          permission.role_name,
          permission.can_book,
          permission.can_allot,
          permission.can_approve,
          permission.emergency_allot
        FROM rooms template_room
        INNER JOIN room_permissions permission
          ON permission.room_id = template_room.id
        WHERE template_room.is_active = TRUE
          AND template_room.is_bookable = TRUE
          AND template_room.category_id = $1
          AND (
            permission.can_book = TRUE
            OR permission.can_allot = TRUE
            OR permission.can_approve = TRUE
            OR permission.emergency_allot = TRUE
          )
        ORDER BY
          permission.role_name,
          permission.can_book DESC,
          permission.can_allot DESC,
          permission.can_approve DESC,
          permission.emergency_allot DESC,
          template_room.room_number
        `,
        [categoryResult.rows[0].id]
      );
      if (
        permissionTemplate.rowCount === 0 ||
        !permissionTemplate.rows.some(
          (permission) => permission.can_book || permission.can_allot
        )
      ) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message:
            "No booking permissions are configured for this room category.",
        });
      }
    }

    const roomResult = await client.query(
      `
      INSERT INTO rooms (
        room_number,
        category_id,
        total_beds,
        room_status,
        is_active,
        is_under_maintenance,
        is_bookable,
        gender_restriction,
        room_note
      )
      VALUES ($1, $2, $3, $4, TRUE, $5, $6, 'ANY', NULL)
      RETURNING id
      `,
      [
        roomNumber,
        categoryResult.rows[0].id,
        bedCapacity,
        bedCapacity > 0 ? "AVAILABLE" : "STORE",
        isUnderMaintenance,
        isBookable,
      ]
    );
    const roomId = roomResult.rows[0].id;

    await client.query(
      `
      INSERT INTO beds (room_id, bed_number, bed_status, is_active)
      SELECT $1, generated.bed_number, 'AVAILABLE', TRUE
      FROM generate_series(1, $2) AS generated(bed_number)
      `,
      [roomId, bedCapacity]
    );
    await client.query(
      `
      INSERT INTO room_rate_cards (
        room_id,
        room_capacity,
        bed_capacity,
        esm_room_rate,
        serving_room_rate,
        civilian_room_rate,
        updated_by,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP)
      `,
      [roomId, roomCapacity, bedCapacity, ...rates, req.authUser.id]
    );

    if (permissionTemplate) {
      for (const permission of permissionTemplate.rows) {
        await client.query(
          `
          INSERT INTO room_permissions (
            room_id, role_name, can_book, can_allot, can_approve, emergency_allot
          )
          VALUES ($1, $2, $3, $4, $5, $6)
          `,
          [
            roomId,
            permission.role_name,
            permission.can_book,
            permission.can_allot,
            permission.can_approve,
            permission.emergency_allot,
          ]
        );
      }
    }

    const createdRoom = await client.query(
      `
      SELECT
        r.id,
        r.room_number,
        r.total_beds,
        r.is_bookable,
        r.gender_restriction,
        r.room_note,
        rc.category_name,
        r.is_under_maintenance,
        card.room_capacity,
        card.bed_capacity,
        card.esm_room_rate,
        card.serving_room_rate,
        card.civilian_room_rate
      FROM rooms r
      INNER JOIN room_categories rc ON rc.id = r.category_id
      INNER JOIN room_rate_cards card ON card.room_id = r.id
      WHERE r.id = $1
      `,
      [roomId]
    );

    await client.query("COMMIT");
    return res.status(201).json({ success: true, room: createdRoom.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Room creation error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to add this room.",
    });
  } finally {
    client.release();
  }
});

router.delete("/:roomId", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can remove rooms.",
    });
  }

  const { roomId } = req.params;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      roomId
    )
  ) {
    return res.status(400).json({ success: false, message: "A valid room ID is required." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roomResult = await client.query(
      `
      SELECT r.id, r.room_number, rc.category_name
      FROM rooms r
      INNER JOIN room_categories rc ON rc.id = r.category_id
      WHERE r.id = $1 AND r.is_active = TRUE
      FOR UPDATE OF r
      `,
      [roomId]
    );
    if (roomResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Active room was not found." });
    }

    const normalizedCategory = String(roomResult.rows[0].category_name)
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, "_");
    if (!["AC", "NON_AC", "NAC"].includes(normalizedCategory)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Only AC and NAC rooms can be removed from this section.",
      });
    }

    const roomUseResult = await client.query(
      `
      SELECT EXISTS (
        SELECT 1
        FROM booking_acceptances ba
        INNER JOIN bookings b ON b.id = ba.booking_id
        WHERE ba.room_id = $1
          AND ba.acceptance_status IN ('PENDING', 'ACCEPTED')
          AND b.booking_status NOT IN ('CANCELLED', 'REJECTED', 'CHECKED_OUT')
          AND b.expected_check_out_date >= CURRENT_DATE
      )
      OR EXISTS (
        SELECT 1
        FROM allotments a
        WHERE a.room_id = $1
          AND a.allotment_status = 'ALLOTTED'
          AND NOT EXISTS (
            SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id
          )
      )
      OR EXISTS (
        SELECT 1
        FROM receptionist_bed_holds hold
        INNER JOIN beds bed ON bed.id = hold.bed_id
        WHERE bed.room_id = $1
          AND hold.expires_at > CURRENT_TIMESTAMP
      )
      OR EXISTS (
        SELECT 1
        FROM beds bed
        WHERE bed.room_id = $1
          AND bed.is_active = TRUE
          AND UPPER(bed.bed_status) <> 'AVAILABLE'
      )
      OR EXISTS (
        SELECT 1
        FROM room_housekeeping_cycles cycle
        WHERE cycle.room_id = $1
          AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
          AND (cycle.state = 'PENDING_ASSIGNMENT' OR cycle.auto_available_at > CURRENT_TIMESTAMP)
      ) AS has_live_use
      `,
      [roomId]
    );
    if (roomUseResult.rows[0].has_live_use) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "This room has active or future bookings, bed holds, unavailable beds, or unfinished housekeeping. It cannot be removed yet.",
      });
    }

    await client.query(
      `
      UPDATE rooms
      SET is_active = FALSE,
          is_bookable = FALSE,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      `,
      [roomId]
    );
    await client.query(
      `
      UPDATE beds
      SET is_active = FALSE
      WHERE room_id = $1
      `,
      [roomId]
    );
    await client.query(
      `
      UPDATE room_permissions
      SET can_book = FALSE,
          can_allot = FALSE,
          can_approve = FALSE,
          emergency_allot = FALSE
      WHERE room_id = $1
      `,
      [roomId]
    );

    await client.query("COMMIT");
    return res.json({
      success: true,
      room: {
        id: roomId,
        room_number: roomResult.rows[0].room_number,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Room retirement error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to remove this room.",
    });
  } finally {
    client.release();
  }
});

router.get("/delayed-checkout-rates", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can view delayed check-out rates.",
    });
  }

  try {
    const result = await pool.query(
      `
      SELECT rate_category, hourly_rate,
             MAX(grace_period_minutes) OVER () AS grace_period_minutes
      FROM delayed_checkout_rate_cards
      ORDER BY CASE rate_category
        WHEN 'AC' THEN 1
        WHEN 'NAC' THEN 2
        WHEN 'VIP' THEN 3
      END
      `
    );
    const rates = Object.fromEntries(
      result.rows.map(
        (row: { rate_category: string; hourly_rate: string | number }) => [
          row.rate_category,
          Number(row.hourly_rate),
        ]
      )
    );
    for (const category of ["AC", "NAC", "VIP"]) {
      if (!Number.isFinite(rates[category])) {
        throw new Error(
          `Delayed check-out rate for ${category} is missing or invalid.`
        );
      }
    }
    return res.json({
      success: true,
      rates,
      gracePeriodMinutes: Number(result.rows[0]?.grace_period_minutes ?? CHECKOUT_GRACE_MINUTES),
    });
  } catch (error) {
    console.error("Delayed check-out rate fetch error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch delayed check-out rates.",
    });
  }
});

router.put("/delayed-checkout-rates", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can update delayed check-out rates.",
    });
  }

  const categories = ["AC", "NAC", "VIP"] as const;
  const rates = req.body?.rates;
  const gracePeriodMinutes = Number(req.body?.gracePeriodMinutes);
  const parseRate = (value: unknown): number | null => {
    if (typeof value !== "number" && typeof value !== "string") {
      return null;
    }
    const rate = Number(value);
    return Number.isFinite(rate) &&
      rate >= 0 &&
      rate <= 9_999_999_999.99
      ? rate
      : null;
  };

  if (
    typeof rates !== "object" ||
    rates === null ||
    Array.isArray(rates) ||
    !Number.isSafeInteger(gracePeriodMinutes) ||
    gracePeriodMinutes < 0 ||
    gracePeriodMinutes > 1440 ||
    categories.some((category) =>
      parseRate(Reflect.get(rates, category)) === null
    )
  ) {
    return res.status(400).json({
      success: false,
      message: "Valid non-negative hourly rates are required for AC, NAC and VIP rooms.",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const category of categories) {
      await client.query(
        `
        INSERT INTO delayed_checkout_rate_cards (
          rate_category, hourly_rate, grace_period_minutes, updated_by, updated_at
        )
        VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
        ON CONFLICT (rate_category)
        DO UPDATE SET
          hourly_rate = EXCLUDED.hourly_rate,
          grace_period_minutes = EXCLUDED.grace_period_minutes,
          updated_by = EXCLUDED.updated_by,
          updated_at = CURRENT_TIMESTAMP
        `,
        [category, parseRate(Reflect.get(rates, category)), gracePeriodMinutes, req.authUser!.id]
      );
    }

    await client.query("COMMIT");
    return res.json({
      success: true,
      message: "Shared delayed check-out rates saved.",
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Delayed check-out rate update error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to save delayed check-out rates.",
    });
  } finally {
    client.release();
  }
});

router.get("/capacities", async (req, res) => {
  const roleName = req.authUser?.role;
  if (!roleName) {
    return res.status(401).json({
      success: false,
      message: "Authentication is required.",
    });
  }

  try {
    const result = await pool.query(
      `
      SELECT
        r.id AS room_id,
        card.room_capacity,
        card.bed_capacity,
        card.esm_room_rate,
        card.serving_room_rate,
        card.civilian_room_rate
      FROM rooms r
      LEFT JOIN room_rate_cards card
        ON card.room_id = r.id
      WHERE
        r.is_active = TRUE
        AND r.is_bookable = TRUE
        AND (
          $1 = 'ADMIN'
          OR EXISTS (
            SELECT 1
            FROM room_permissions rp
            WHERE rp.room_id = r.id
              AND rp.role_name = $1
              AND (rp.can_book = TRUE OR rp.can_allot = TRUE)
          )
        )
      `,
      [roleName]
    );

    return res.json({ success: true, capacities: result.rows });
  } catch (error) {
    console.error("Room capacity fetch error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to fetch room capacity settings.",
    });
  }
});

router.put("/rate-card/category/dormitory", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can update room rates.",
    });
  }

  const parseRate = (value: unknown, field: string): number | null => {
    if (value === null || value === undefined || value === "") return null;
    const rate = Number(value);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(`Invalid value for ${field}.`);
    }
    return rate;
  };

  let esmRate: number | null;
  let servingRate: number | null;
  let civilianRate: number | null;
  try {
    esmRate = parseRate(
      req.body.esm_room_rate,
      "esm_room_rate"
    );
    servingRate = parseRate(
      req.body.serving_room_rate,
      "serving_room_rate"
    );
    civilianRate = parseRate(
      req.body.civilian_room_rate,
      "civilian_room_rate"
    );
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error instanceof Error ? error.message : "Invalid room rate.",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roomsResult = await client.query(
      `
      SELECT r.id
      FROM rooms r
      INNER JOIN room_categories rc ON rc.id = r.category_id
      WHERE r.is_active = TRUE
        AND r.is_bookable = TRUE
        AND (
          UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_'))
              IN ('DORMITORY', 'DM')
          OR UPPER(rc.category_name) LIKE '%DORMITORY%'
          OR UPPER(TRIM(r.room_number)) LIKE 'DM%'
        )
      ORDER BY r.id
      FOR UPDATE OF r
      `
    );

    if (roomsResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "No active DM rooms were found.",
      });
    }

    const updateResult = await client.query(
      `
      INSERT INTO room_rate_cards (
        room_id,
        esm_room_rate,
        serving_room_rate,
        civilian_room_rate,
        updated_by,
        updated_at
      )
      SELECT
        r.id,
        $1,
        $2,
        $3,
        $4,
        CURRENT_TIMESTAMP
      FROM rooms r
      INNER JOIN room_categories rc ON rc.id = r.category_id
      WHERE r.is_active = TRUE
        AND r.is_bookable = TRUE
        AND (
          UPPER(REPLACE(REPLACE(TRIM(rc.category_name), '-', '_'), ' ', '_'))
              IN ('DORMITORY', 'DM')
          OR UPPER(rc.category_name) LIKE '%DORMITORY%'
          OR UPPER(TRIM(r.room_number)) LIKE 'DM%'
        )
      ON CONFLICT (room_id)
      DO UPDATE SET
        esm_room_rate = EXCLUDED.esm_room_rate,
        serving_room_rate = EXCLUDED.serving_room_rate,
        civilian_room_rate = EXCLUDED.civilian_room_rate,
        updated_by = EXCLUDED.updated_by,
        updated_at = CURRENT_TIMESTAMP
      `,
      [esmRate, servingRate, civilianRate, req.authUser.id]
    );

    await client.query("COMMIT");
    return res.json({
      success: true,
      updatedRooms: updateResult.rowCount ?? roomsResult.rowCount ?? 0,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("DM room rate update error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to update the shared DM room rates.",
    });
  } finally {
    client.release();
  }
});

router.put("/:roomId", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can update room details.",
    });
  }

  const { roomId } = req.params;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      roomId
    )
  ) {
    return res.status(400).json({
      success: false,
      message: "A valid room ID is required.",
    });
  }

  const rawRoomNumber = typeof req.body?.room_number === "string"
    ? req.body.room_number.trim()
    : "";
  const rawCategoryName = typeof req.body?.category_name === "string"
    ? req.body.category_name.trim()
    : "";

  if (!isValidRoomNumber(rawRoomNumber)) {
    return res.status(400).json({
      success: false,
      message:
        "Room number must use 1 to 20 letters, numbers, spaces, periods, hyphens or underscores.",
    });
  }

  const roomCategoryMap: Record<string, string> = {
    AC: "AC",
    NAC: "NON_AC",
    NON_AC: "NON_AC",
    "NON-AC": "NON_AC",
    DM: "DM",
    DORMITORY: "DM",
    VIP: "VIP",
    HALL: "HALL",
    OTHER: "OTHER",
    "AC_VIP": "VIP",
    "ACVIP": "VIP",
  };

  const normalizedCategory =
    roomCategoryMap[rawCategoryName.toUpperCase()] ??
    roomCategoryMap[
      rawCategoryName
        .replace(/[-\s]+/g, "_")
        .replace(/\./g, "")
        .toUpperCase()
    ] ??
    "OTHER";

  const bedCapacityValue = req.body?.bed_capacity;
  const bedCapacity =
    bedCapacityValue === undefined || bedCapacityValue === null || bedCapacityValue === ""
      ? null
      : Number(bedCapacityValue);

  if (
    bedCapacity !== null &&
    (!Number.isInteger(bedCapacity) || bedCapacity < 0)
  ) {
    return res.status(400).json({
      success: false,
      message: "Bed capacity must be a non-negative integer.",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const roomResult = await client.query(
      `
      SELECT id, room_number, category_id
      FROM rooms
      WHERE id = $1 AND is_active = TRUE
      FOR UPDATE
      `,
      [roomId]
    );

    if (roomResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Active room was not found.",
      });
    }

    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      [`room-number:${rawRoomNumber.toUpperCase()}`]
    );
    const duplicateRoom = await client.query(
      `
      SELECT 1
      FROM rooms
      WHERE UPPER(TRIM(room_number)) = UPPER(TRIM($1))
        AND id <> $2::UUID
      LIMIT 1
      `,
      [rawRoomNumber, roomId]
    );
    if (duplicateRoom.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "That room number is already in use by another room.",
      });
    }

    const existingCategory = await client.query(
      `
      SELECT id, category_name
      FROM room_categories
      WHERE category_name = $1
      LIMIT 1
      `,
      [normalizedCategory]
    );

    const categoryResult = existingCategory.rowCount
      ? existingCategory
      : await client.query(
          `
          INSERT INTO room_categories (category_name, created_at)
          VALUES ($1, CURRENT_TIMESTAMP)
          RETURNING id, category_name
          `,
          [normalizedCategory]
        );

    const categoryId = categoryResult.rows[0].id;

    const updatedRoom = await client.query(
      `
      UPDATE rooms
      SET room_number = $2, category_id = $3
      WHERE id = $1
      RETURNING id, room_number, category_id
      `,
      [roomId, rawRoomNumber, categoryId]
    );

    if (bedCapacity !== null) {
      await client.query(
        `
        INSERT INTO room_rate_cards (
          room_id,
          bed_capacity,
          updated_by,
          updated_at
        )
        VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
        ON CONFLICT (room_id)
        DO UPDATE SET
          bed_capacity = EXCLUDED.bed_capacity,
          updated_by = EXCLUDED.updated_by,
          updated_at = CURRENT_TIMESTAMP
        `,
        [roomId, bedCapacity, req.authUser!.id]
      );
    }

    await client.query("COMMIT");
    return res.json({
      success: true,
      room: updatedRoom.rows[0],
      category: categoryResult.rows[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Room details update error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to update room details.",
    });
  } finally {
    client.release();
  }
});

router.put("/:roomId/maintenance", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can change room maintenance status.",
    });
  }

  const { roomId } = req.params;
  const isUnderMaintenance = req.body?.is_under_maintenance;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      roomId
    ) ||
    typeof isUnderMaintenance !== "boolean"
  ) {
    return res.status(400).json({
      success: false,
      message: "A valid room ID and maintenance status are required.",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roomResult = await client.query(
      `
      SELECT id, room_number
      FROM rooms
      WHERE id = $1 AND is_active = TRUE
      FOR UPDATE
      `,
      [roomId]
    );
    if (roomResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Active room was not found.",
      });
    }

    if (isUnderMaintenance) {
      const conflictingBooking = await client.query(
        `
        SELECT 1
        FROM booking_acceptances ba
        INNER JOIN bookings b ON b.id = ba.booking_id
        WHERE ba.room_id = $1
          AND ba.acceptance_status = 'ACCEPTED'
          AND b.expected_check_out_date >= CURRENT_DATE
        UNION ALL
        SELECT 1
        FROM allotments a
        INNER JOIN bookings b ON b.id = a.booking_id
        WHERE a.room_id = $1
          AND a.allotment_status = 'ALLOTTED'
          AND b.expected_check_out_date >= CURRENT_DATE
          AND NOT EXISTS (
            SELECT 1 FROM check_outs co
            WHERE co.allotment_id = a.id
          )
        LIMIT 1
        `,
        [roomId]
      );
      if ((conflictingBooking.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message:
            "This room has an accepted or active booking that has not checked out. It cannot be placed under maintenance yet.",
        });
      }
    }

    const updatedRoom = await client.query(
      `
      UPDATE rooms
      SET is_under_maintenance = $2
      WHERE id = $1
      RETURNING id, room_number, is_under_maintenance
      `,
      [roomId, isUnderMaintenance]
    );
    await client.query("COMMIT");
    return res.json({
      success: true,
      room: updatedRoom.rows[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Room maintenance status update error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to update room maintenance status.",
    });
  } finally {
    client.release();
  }
});

router.put("/:roomId/identity", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can change room category or room number.",
    });
  }

  const { roomId } = req.params;
  const roomNumber =
    typeof req.body?.room_number === "string"
      ? req.body.room_number.trim()
      : "";
  const requestedCategory =
    typeof req.body?.category === "string"
      ? req.body.category.trim().toUpperCase()
      : "";
  const allowedCategories = ["AC", "NON_AC", "DORMITORY", "HALL", "VIP", "OTHER"];
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      roomId
    ) ||
    !isValidRoomNumber(roomNumber) ||
    !allowedCategories.includes(requestedCategory)
  ) {
    return res.status(400).json({
      success: false,
      message: "A valid room ID, room number, and supported room category are required.",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roomResult = await client.query(
      `
      SELECT
        r.id,
        r.room_number,
        r.category_id,
        r.is_under_maintenance,
        r.is_bookable,
        rc.category_name
      FROM rooms r
      INNER JOIN room_categories rc ON rc.id = r.category_id
      WHERE r.id = $1 AND r.is_active = TRUE
      FOR UPDATE OF r
      `,
      [roomId]
    );
    if (roomResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Active room was not found.",
      });
    }

    const room = roomResult.rows[0];
    await client.query(
      "SELECT id FROM beds WHERE room_id = $1 ORDER BY id FOR UPDATE",
      [roomId]
    );
    const conflictingUse = await client.query(
      `
      SELECT 1
      FROM booking_acceptances ba
      INNER JOIN bookings b ON b.id = ba.booking_id
      WHERE ba.room_id = $1
        AND ba.acceptance_status IN ('PENDING', 'ACCEPTED')
        AND b.booking_status NOT IN ('CANCELLED', 'REJECTED')
        AND b.expected_check_out_date >= CURRENT_DATE

      UNION ALL

      SELECT 1
      FROM allotments a
      WHERE a.room_id = $1
        AND a.allotment_status = 'ALLOTTED'
        AND NOT EXISTS (
          SELECT 1
          FROM check_outs co
          WHERE co.allotment_id = a.id
        )

      UNION ALL

      SELECT 1
      FROM beds bed
      WHERE bed.room_id = $1
        AND UPPER(bed.bed_status) IN (
          'BOOKED',
          'RESERVED',
          'OCCUPIED',
          'CLEANING',
          'NEEDS_CLEANING'
        )

      UNION ALL

      SELECT 1
      FROM room_housekeeping_cycles cycle
      WHERE cycle.room_id = $1
        AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
        AND (cycle.state = 'PENDING_ASSIGNMENT' OR cycle.auto_available_at > CURRENT_TIMESTAMP)

      UNION ALL

      SELECT 1
      FROM receptionist_bed_holds hold
      INNER JOIN beds bed ON bed.id = hold.bed_id
      WHERE bed.room_id = $1
        AND hold.expires_at > CURRENT_TIMESTAMP
      LIMIT 1
      `,
      [roomId]
    );
    if ((conflictingUse.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message:
          "Room category or number cannot be changed while it has an active/future booking, allotment, occupied/uncleared bed, or unfinished housekeeping task.",
      });
    }

    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      [`room-number:${roomNumber.toUpperCase()}`]
    );
    const duplicateRoom = await client.query(
      `
      SELECT 1
      FROM rooms
      WHERE UPPER(TRIM(room_number)) = UPPER(TRIM($1))
        AND id <> $2::UUID
      LIMIT 1
      `,
      [roomNumber, roomId]
    );
    if ((duplicateRoom.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "That room number is already in use by another room.",
      });
    }

    if (
      requestedCategory === "OTHER" &&
      room.is_bookable &&
      room.category_name.trim().toUpperCase() !== "OTHER"
    ) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "OTHER rooms cannot be bookable because booking does not support that category.",
      });
    }

    const categoryNames: Record<string, string[]> = {
      AC: ["AC"],
      NON_AC: ["NON_AC", "NAC"],
      DORMITORY: ["DORMITORY", "DM"],
      HALL: ["HALL"],
      VIP: ["VIP"],
      OTHER: ["OTHER"],
    };
    const categoryResult = await client.query(
      `
      SELECT id, category_name
      FROM room_categories
      WHERE UPPER(TRIM(category_name)) = ANY($1::TEXT[])
      ORDER BY
        CASE WHEN UPPER(TRIM(category_name)) = $2 THEN 0 ELSE 1 END
      LIMIT 1
      `,
      [categoryNames[requestedCategory], requestedCategory]
    );
    let category = categoryResult.rows[0] as
      | { id: number; category_name: string }
      | undefined;
    if (!category) {
      const insertCategory = await client.query(
        `
        INSERT INTO room_categories (category_name, created_at)
        VALUES ($1, CURRENT_TIMESTAMP)
        ON CONFLICT (category_name) DO NOTHING
        RETURNING id, category_name
        `,
        [requestedCategory]
      );
      category = insertCategory.rows[0] ?? (
        await client.query(
          "SELECT id, category_name FROM room_categories WHERE category_name = $1",
          [requestedCategory]
        )
      ).rows[0];
    }
    if (!category) {
      throw new Error("Selected room category could not be loaded.");
    }

    if (requestedCategory === "DORMITORY" || requestedCategory === "HALL") {
      const bedsResult = await client.query(
        "SELECT COUNT(*)::INTEGER AS bed_count FROM beds WHERE room_id = $1 AND is_active = TRUE",
        [roomId]
      );
      if (Number(bedsResult.rows[0].bed_count) === 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message: `This room cannot be changed to ${requestedCategory === "HALL" ? "HALL" : "DM/Dormitory"} because it has no active beds configured.`,
        });
      }
    }
    const updatedRoom = await client.query(
      `
      UPDATE rooms
      SET
        room_number = $2,
        category_id = $3,
        gender_restriction = CASE
          WHEN $4 = 'DORMITORY' THEN gender_restriction
          WHEN $4 = 'HALL' THEN 'MALE'
          ELSE 'ANY'
        END,
        allowed_gender = CASE
          WHEN $4 = 'HALL' THEN 'MALE'
          WHEN $5 = 'HALL' THEN 'ANY'
          ELSE allowed_gender
        END
      WHERE id = $1
      RETURNING id, room_number, gender_restriction
      `,
      [
        roomId,
        roomNumber,
        category.id,
        requestedCategory,
        room.category_name.trim().toUpperCase(),
      ]
    );
    await client.query("COMMIT");
    return res.json({
      success: true,
      room: {
        ...updatedRoom.rows[0],
        category_name: category.category_name,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Room identity update error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to update room category or number.",
    });
  } finally {
    client.release();
  }
});

router.put("/:roomId/customization", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can customize room inventory.",
    });
  }

  const { roomId } = req.params;
  const roomNumber =
    typeof req.body?.room_number === "string"
      ? req.body.room_number.trim()
      : "";
  const category =
    typeof req.body?.category === "string"
      ? req.body.category.trim().toUpperCase()
      : "";
  const totalBeds = Number(req.body?.total_beds);
  const genderRestriction =
    typeof req.body?.gender_restriction === "string"
      ? req.body.gender_restriction.trim().toUpperCase()
      : "";
  const isBookable = req.body?.is_bookable;
  const roomNote =
    typeof req.body?.room_note === "string"
      ? req.body.room_note.trim() || null
      : null;
  const allowedCategories = ["AC", "NON_AC", "DORMITORY", "VIP", "HALL"];

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      roomId
    ) ||
    !isValidRoomNumber(roomNumber) ||
    !allowedCategories.includes(category) ||
    !Number.isInteger(totalBeds) ||
    totalBeds < 0 ||
    !["ANY", "MALE", "FEMALE"].includes(genderRestriction) ||
    typeof isBookable !== "boolean" ||
    (roomNote !== null && roomNote.length > 120)
  ) {
    return res.status(400).json({
      success: false,
      message:
        "Provide a valid room number, category, non-negative whole bed count, gender restriction, booking status, and room note (maximum 120 characters).",
    });
  }

  if (isBookable && totalBeds === 0) {
    return res.status(400).json({
      success: false,
      message: "A bookable room must have at least one bed.",
    });
  }

  if (category !== "DORMITORY" && genderRestriction !== "ANY") {
    return res.status(400).json({
      success: false,
      message: "Gender restrictions can only be configured for DM/Dormitory rooms.",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const roomResult = await client.query(
      `
      SELECT r.id, r.room_number, r.category_id
      FROM rooms r
      WHERE r.id = $1 AND r.is_active = TRUE
      FOR UPDATE OF r
      `,
      [roomId]
    );
    if (roomResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Active room was not found.",
      });
    }

    const roomUseResult = await client.query(
      `
      SELECT EXISTS (
        SELECT 1
        FROM booking_acceptances ba
        INNER JOIN bookings b ON b.id = ba.booking_id
        WHERE ba.room_id = $1
          AND ba.acceptance_status = 'ACCEPTED'
          AND b.expected_check_out_date >= CURRENT_DATE
          AND b.booking_status NOT IN ('CANCELLED', 'REJECTED')
      )
      OR EXISTS (
        SELECT 1
        FROM allotments a
        WHERE a.room_id = $1
          AND a.allotment_status = 'ALLOTTED'
          AND NOT EXISTS (
            SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id
          )
      )
      OR EXISTS (
        SELECT 1
        FROM beds bed
        WHERE bed.room_id = $1
          AND bed.is_active = TRUE
          AND UPPER(bed.bed_status) <> 'AVAILABLE'
      )
      OR EXISTS (
        SELECT 1
        FROM room_housekeeping_cycles cycle
        WHERE cycle.room_id = $1
          AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
          AND (cycle.state = 'PENDING_ASSIGNMENT' OR cycle.auto_available_at > CURRENT_TIMESTAMP)
      ) AS has_live_use
      `,
      [roomId]
    );
    if (roomUseResult.rows[0].has_live_use) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message:
          "Room settings cannot be changed while bookings, allotments, unavailable beds, or unfinished housekeeping exist.",
      });
    }

    const categoryResult = await client.query(
      `
      SELECT id, category_name
      FROM room_categories
      WHERE CASE $1::TEXT
        WHEN 'AC' THEN UPPER(TRIM(category_name)) = 'AC'
        WHEN 'NON_AC' THEN
          UPPER(REPLACE(REPLACE(TRIM(category_name), '-', '_'), ' ', '_'))
            IN ('NON_AC', 'NAC')
        WHEN 'DORMITORY' THEN
          UPPER(REPLACE(REPLACE(TRIM(category_name), '-', '_'), ' ', '_'))
            IN ('DORMITORY', 'DM')
        WHEN 'VIP' THEN UPPER(TRIM(category_name)) = 'VIP'
        WHEN 'HALL' THEN UPPER(TRIM(category_name)) = 'HALL'
      END
      ORDER BY
        CASE WHEN UPPER(TRIM(category_name)) = $1 THEN 0 ELSE 1 END
      LIMIT 1
      `,
      [category]
    );
    if (categoryResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: `The ${category} room category is not configured.`,
      });
    }

    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      [`room-number:${roomNumber.toUpperCase()}`]
    );
    const duplicateRoom = await client.query(
      `
      SELECT 1
      FROM rooms
      WHERE UPPER(TRIM(room_number)) = UPPER(TRIM($1))
        AND id <> $2::UUID
      LIMIT 1
      `,
      [roomNumber, roomId]
    );
    if (duplicateRoom.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "That room number is already in use by another room.",
      });
    }

    const targetBedUse = await client.query(
      `
      SELECT 1
      FROM beds bed
      WHERE bed.room_id = $1
        AND bed.bed_number > $2
        AND bed.is_active = TRUE
        AND EXISTS (
          SELECT 1
          FROM allotments a
          WHERE a.bed_id = bed.id
            AND a.allotment_status = 'ALLOTTED'
            AND NOT EXISTS (
              SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id
            )
        )
      LIMIT 1
      `,
      [roomId, totalBeds]
    );
    if (targetBedUse.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "A bed above the new capacity still has an active allotment.",
      });
    }

    const updatedRoom = await client.query(
      `
      UPDATE rooms
      SET
        room_number = $2,
        category_id = $3,
        total_beds = $4,
        room_status = CASE
          WHEN $4 = 0 THEN 'STORE'
          WHEN room_status = 'STORE' THEN 'AVAILABLE'
          ELSE room_status
        END,
        is_bookable = $5,
        gender_restriction = $6,
        allowed_gender = $6,
        room_note = $7,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING id, room_number, total_beds, is_bookable,
        gender_restriction, room_note
      `,
      [
        roomId,
        roomNumber,
        categoryResult.rows[0].id,
        totalBeds,
        isBookable,
        genderRestriction,
        roomNote,
      ]
    );

    await client.query(
      `
      UPDATE beds
      SET
        is_active = bed_number <= $2,
        bed_status = CASE
          WHEN bed_number <= $2 THEN 'AVAILABLE'
          ELSE bed_status
        END
      WHERE room_id = $1
      `,
      [roomId, totalBeds]
    );
    await client.query(
      `
      INSERT INTO beds (room_id, bed_number, bed_status, is_active)
      SELECT $1, generated.bed_number, 'AVAILABLE', TRUE
      FROM generate_series(1, $2) AS generated(bed_number)
      WHERE NOT EXISTS (
        SELECT 1
        FROM beds existing_bed
        WHERE existing_bed.room_id = $1
          AND existing_bed.bed_number = generated.bed_number
      )
      `,
      [roomId, totalBeds]
    );
    await client.query(
      `
      INSERT INTO room_rate_cards (
        room_id, room_capacity, bed_capacity, updated_by, updated_at
      )
      VALUES ($1, NULLIF($2, 0), $2, $3, CURRENT_TIMESTAMP)
      ON CONFLICT (room_id)
      DO UPDATE SET
        room_capacity = EXCLUDED.room_capacity,
        bed_capacity = EXCLUDED.bed_capacity,
        updated_by = EXCLUDED.updated_by,
        updated_at = CURRENT_TIMESTAMP
      `,
      [roomId, totalBeds, req.authUser.id]
    );

    if (!isBookable) {
      await client.query(
        `
        UPDATE room_permissions
        SET can_book = FALSE,
            can_allot = FALSE,
            can_approve = FALSE,
            emergency_allot = FALSE
        WHERE room_id = $1
        `,
        [roomId]
      );
    } else {
      let permissionTemplate = await client.query(
        `
        SELECT DISTINCT ON (permission.role_name)
          permission.role_name,
          permission.can_book,
          permission.can_allot,
          permission.can_approve,
          permission.emergency_allot
        FROM rooms template_room
        INNER JOIN room_permissions permission
          ON permission.room_id = template_room.id
        WHERE template_room.id <> $1
          AND template_room.is_active = TRUE
          AND template_room.is_bookable = TRUE
          AND template_room.category_id = $2
          AND (permission.can_book OR permission.can_allot)
        ORDER BY permission.role_name, template_room.room_number
        `,
        [roomId, categoryResult.rows[0].id]
      );
      if (
        permissionTemplate.rowCount === 0 &&
        roomResult.rows[0].category_id === categoryResult.rows[0].id
      ) {
        permissionTemplate = await client.query(
          `
          SELECT role_name, can_book, can_allot, can_approve, emergency_allot
          FROM room_permissions
          WHERE room_id = $1
            AND (can_book = TRUE OR can_allot = TRUE)
          ORDER BY role_name
          `,
          [roomId]
        );
      }
      if (permissionTemplate.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message:
            "No room permissions are configured for this bookable category. Configure an existing room of this category first.",
        });
      }
      for (const permission of permissionTemplate.rows) {
        await client.query(
          `
          INSERT INTO room_permissions (
            room_id, role_name, can_book, can_allot, can_approve, emergency_allot
          )
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (room_id, role_name)
          DO UPDATE SET
            can_book = EXCLUDED.can_book,
            can_allot = EXCLUDED.can_allot,
            can_approve = EXCLUDED.can_approve,
            emergency_allot = EXCLUDED.emergency_allot
          `,
          [
            roomId,
            permission.role_name,
            permission.can_book,
            permission.can_allot,
            permission.can_approve,
            permission.emergency_allot,
          ]
        );
      }
    }

    await client.query("COMMIT");
    return res.json({
      success: true,
      room: {
        ...updatedRoom.rows[0],
        category_name: categoryResult.rows[0].category_name,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Room customization update error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to save room customizations.",
    });
  } finally {
    client.release();
  }
});

router.put("/:roomId/rate-card", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can update room rates and capacities.",
    });
  }

  const { roomId } = req.params;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      roomId
    )
  ) {
    return res.status(400).json({
      success: false,
      message: "A valid room ID is required.",
    });
  }

  const fields = [
    "room_capacity",
    "bed_capacity",
    "esm_room_rate",
    "serving_room_rate",
    "civilian_room_rate",
  ] as const;
  const values: (number | null)[] = [];

  for (const field of fields) {
    const value: unknown = req.body[field];
    if (value === undefined || value === null || value === "") {
      values.push(null);
      continue;
    }

    const numberValue = Number(value);
    const isCapacity = field.endsWith("_capacity");
    if (
      !Number.isFinite(numberValue) ||
      (isCapacity
        ? !Number.isInteger(numberValue) ||
          numberValue < (field === "bed_capacity" ? 0 : 1)
        : numberValue <= 0)
    ) {
      return res.status(400).json({
        success: false,
        message: `Invalid value for ${field}.`,
      });
    }
    values.push(numberValue);
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roomResult = await client.query(
      `
      SELECT
        r.id,
        r.total_beds,
        card.room_capacity,
        card.bed_capacity
      FROM rooms r
      LEFT JOIN room_rate_cards card ON card.room_id = r.id
      WHERE r.id = $1 AND r.is_active = TRUE
      FOR UPDATE OF r
      `,
      [roomId]
    );
    if (roomResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Active room was not found.",
      });
    }

    const room = roomResult.rows[0];
    await client.query(
      "SELECT id FROM beds WHERE room_id = $1 ORDER BY id FOR UPDATE",
      [roomId]
    );
    const totalBeds = Number(room.total_beds);
    const previousRoomCapacity =
      room.room_capacity == null ? totalBeds : Number(room.room_capacity);
    const previousBedCapacity =
      room.bed_capacity == null ? totalBeds : Number(room.bed_capacity);
    const nextRoomCapacity = values[0] ?? totalBeds;
    const nextBedCapacity = values[1] ?? totalBeds;
    const previousLimit = Math.min(
      totalBeds,
      previousRoomCapacity,
      previousBedCapacity
    );
    const nextLimit = Math.min(totalBeds, nextRoomCapacity, nextBedCapacity);

    if (nextLimit < previousLimit) {
      const capacityUse = await client.query(
        `
        WITH protected_guests AS (
          SELECT ba.guest_id, ba.bed_id
          FROM booking_acceptances ba
          INNER JOIN bookings b ON b.id = ba.booking_id
          WHERE ba.room_id = $1
            AND ba.acceptance_status IN ('PENDING', 'ACCEPTED')
            AND b.booking_status NOT IN ('CANCELLED', 'REJECTED')
            AND b.expected_check_out_date >= CURRENT_DATE

          UNION

          SELECT a.guest_id, a.bed_id
          FROM allotments a
          WHERE a.room_id = $1
            AND a.allotment_status = 'ALLOTTED'
            AND NOT EXISTS (
              SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id
            )
        ),
        active_holds AS (
          SELECT hold.bed_id
          FROM receptionist_bed_holds hold
          INNER JOIN beds bed ON bed.id = hold.bed_id
          WHERE bed.room_id = $1
            AND hold.expires_at > CURRENT_TIMESTAMP
        ),
        unassigned_occupied_beds AS (
          SELECT bed.id, bed.bed_number
          FROM beds bed
          WHERE bed.room_id = $1
            AND bed.is_active = TRUE
            AND UPPER(bed.bed_status) IN ('BOOKED', 'RESERVED', 'OCCUPIED')
            AND NOT EXISTS (
              SELECT 1 FROM protected_guests guest WHERE guest.bed_id = bed.id
            )
            AND NOT EXISTS (
              SELECT 1 FROM active_holds hold WHERE hold.bed_id = bed.id
            )
        )
        SELECT
          (SELECT COUNT(DISTINCT guest_id)::INTEGER FROM protected_guests)
          + (SELECT COUNT(*)::INTEGER FROM unassigned_occupied_beds)
            AS assigned_guest_count,
          (
            SELECT COUNT(DISTINCT hold.bed_id)::INTEGER
            FROM active_holds hold
            WHERE NOT EXISTS (
              SELECT 1 FROM protected_guests guest
              WHERE guest.bed_id = hold.bed_id
            )
          ) AS unassigned_hold_count,
          EXISTS (
            SELECT 1
            FROM (
              SELECT bed_id FROM protected_guests WHERE bed_id IS NOT NULL
              UNION
              SELECT bed_id FROM active_holds
              UNION
              SELECT id AS bed_id FROM unassigned_occupied_beds
            ) protected_beds
            INNER JOIN beds bed ON bed.id = protected_beds.bed_id
            WHERE bed.room_id = $1 AND bed.bed_number > $2
          ) AS has_occupied_bed_above_capacity
        `,
        [roomId, nextBedCapacity]
      );
      const usage = capacityUse.rows[0];
      const protectedOccupants =
        Number(usage.assigned_guest_count) +
        Number(usage.unassigned_hold_count);
      if (
        protectedOccupants > nextLimit ||
        (nextBedCapacity < previousBedCapacity &&
          usage.has_occupied_bed_above_capacity)
      ) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message:
            "Capacity cannot be reduced below current or future guest assignments, active bed holds, or occupied bed numbers.",
        });
      }
    }

    const result = await client.query(
      `
      INSERT INTO room_rate_cards (
        room_id,
        room_capacity,
        bed_capacity,
        esm_room_rate,
        serving_room_rate,
        civilian_room_rate,
        updated_by,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP)
      ON CONFLICT (room_id)
      DO UPDATE SET
        room_capacity = EXCLUDED.room_capacity,
        bed_capacity = EXCLUDED.bed_capacity,
        esm_room_rate = EXCLUDED.esm_room_rate,
        serving_room_rate = EXCLUDED.serving_room_rate,
        civilian_room_rate = EXCLUDED.civilian_room_rate,
        updated_by = EXCLUDED.updated_by,
        updated_at = CURRENT_TIMESTAMP
      RETURNING *
      `,
      [roomId, ...values, req.authUser!.id]
    );

    await client.query("COMMIT");
    return res.json({ success: true, rateCard: result.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Room rate-card update error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to update the room rate card.",
    });
  }
  finally {
    client.release();
  }
});

router.put("/:roomId/gender-restriction", async (req, res) => {
  if (req.authUser?.role !== "ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Only an ADMIN can update room gender restrictions.",
    });
  }

  const { roomId } = req.params;
  const genderRestriction =
    typeof req.body?.gender_restriction === "string"
      ? req.body.gender_restriction.trim().toUpperCase()
      : "";
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      roomId
    ) ||
    !["ANY", "MALE", "FEMALE"].includes(genderRestriction)
  ) {
    return res.status(400).json({
      success: false,
      message: "Provide a valid room ID and gender restriction.",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roomResult = await client.query(
      `
      SELECT r.id, r.room_number, r.gender_restriction,
        rc.category_name
      FROM rooms r
      INNER JOIN room_categories rc ON rc.id = r.category_id
      WHERE r.id = $1 AND r.is_active = TRUE
      FOR UPDATE OF r
      `,
      [roomId]
    );
    if (roomResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Active room was not found.",
      });
    }

    const room = roomResult.rows[0];
    const normalizedCategory = String(room.category_name)
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, "_");
    if (
      normalizedCategory !== "DM" &&
      normalizedCategory !== "DORMITORY" &&
      !normalizedCategory.includes("DORMITORY")
    ) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Gender restrictions can only be changed for DM/Dormitory rooms.",
      });
    }

    if (room.gender_restriction !== genderRestriction) {
      const roomUseResult = await client.query(
        `
        SELECT EXISTS (
          SELECT 1
          FROM booking_acceptances ba
          INNER JOIN bookings b ON b.id = ba.booking_id
          WHERE ba.room_id = $1
            AND ba.acceptance_status = 'ACCEPTED'
            AND b.expected_check_out_date >= CURRENT_DATE
            AND b.booking_status NOT IN ('CANCELLED', 'REJECTED')
        )
        OR EXISTS (
          SELECT 1
          FROM allotments a
          WHERE a.room_id = $1
            AND a.allotment_status = 'ALLOTTED'
            AND NOT EXISTS (
              SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id
            )
        )
        OR EXISTS (
          SELECT 1
          FROM beds bed
          WHERE bed.room_id = $1
            AND bed.is_active = TRUE
            AND UPPER(bed.bed_status) <> 'AVAILABLE'
        )
        OR EXISTS (
          SELECT 1
          FROM room_housekeeping_cycles cycle
          WHERE cycle.room_id = $1
            AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
            AND (cycle.state = 'PENDING_ASSIGNMENT' OR cycle.auto_available_at > CURRENT_TIMESTAMP)
        ) AS has_live_use
        `,
        [roomId]
      );
      if (roomUseResult.rows[0].has_live_use) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message:
            "The gender restriction cannot be changed while this room has an active/future booking, allotment, unavailable bed, or unfinished housekeeping task.",
        });
      }
    }

    const updatedRoom = await client.query(
      `
      UPDATE rooms
      SET gender_restriction = $2,
          allowed_gender = $2,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING id, room_number, gender_restriction
      `,
      [roomId, genderRestriction]
    );
    await client.query("COMMIT");
    return res.json({ success: true, room: updatedRoom.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Room gender restriction update error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to update the room gender restriction.",
    });
  } finally {
    client.release();
  }
});

/*
=========================================================
GET ROOMS FOR LOGGED-IN USER
=========================================================

IMPORTANT ROOM STATUS RULE:

1. Actual checked-in guest
   -> OCCUPIED

2. Allotted but not checked-in
   -> RESERVED

3. Checked-out / housekeeping required
   -> NEEDS_CLEANING

4. Housekeeping in progress
   -> CLEANING

5. No active occupant / allotment / cleaning task
   -> AVAILABLE

The database room_status is also updated so old stale
"OCCUPIED" values do not remain forever.
=========================================================
*/

router.get("/", async (req, res) => {
  try {
    const requestedDates =
      readRequestedDateRange(req);

    if (!requestedDates) {
      return res.status(400).json({
        success: false,
        message:
          "Provide valid check_in_date and expected_check_out_date values in YYYY-MM-DD format.",
      });
    }

    const roleName = req.authUser?.role;

    if (!roleName) {
      return res.status(401).json({
        success: false,
        message: "Authenticated user is required",
      });
    }
    await completeExpiredHousekeepingCycles(pool);

    /*
    =====================================================
    1. GET ROOMS
    =====================================================
    */

    const result = await pool.query(
      `
      SELECT
        r.id,
        r.room_number,
        r.total_beds,
        r.room_status,
        r.room_status AS current_status,
        r.is_under_maintenance,
        r.is_active,
        r.allowed_gender,
        r.room_usage,
        r.is_bookable,
        r.gender_restriction,
        r.room_note,

        rc.category_name,

        (rp.can_book OR ($1 = 'RECEPTIONIST' AND rp.can_allot AND approving_authority.role_name IS NOT NULL)) AS can_book,
        rp.can_allot,
        rp.can_approve,
        rp.emergency_allot,
        approving_authority.role_name AS approval_authority_role

      FROM rooms r

      INNER JOIN room_categories rc
        ON rc.id = r.category_id

        LEFT JOIN room_permissions rp
        ON rp.room_id = r.id
       AND rp.role_name = $1

      LEFT JOIN LATERAL (
        SELECT authority.role_name
        FROM room_permissions authority
        WHERE authority.room_id = r.id
          AND authority.role_name <> 'RECEPTIONIST'
          AND authority.can_approve = TRUE
        ORDER BY authority.role_name
        LIMIT 1
      ) approving_authority
        ON TRUE

      WHERE
        r.is_active = TRUE
        AND r.is_bookable = TRUE
        AND (
          r.total_beds > 0
          OR r.room_status = 'STORE'
        )
        AND (
          $1 = 'ADMIN'
          OR
          rp.can_book = TRUE
          OR (
            $1 = 'RECEPTIONIST'
            AND rp.can_allot = TRUE
            AND rp.can_book = FALSE
            AND approving_authority.role_name IS NOT NULL
          )
        )

      ORDER BY
        CASE rc.category_name
          WHEN 'AC' THEN 1
          WHEN 'VIP' THEN 2
          WHEN 'NON_AC' THEN 3
          WHEN 'DORMITORY' THEN 4
          WHEN 'HALL' THEN 5
          ELSE 6
        END,
        r.room_number;
      `,
      [roleName]
    );

    const roomIds =
      result.rows.map(
        (room) => room.id
      );

    const successfulPaymentStatus = roomIds.length > 0
      ? await getSuccessfulPaymentStatus(pool)
      : "";
    const assignmentResult =
      roomIds.length > 0
        ? await pool.query(
            `
            SELECT
              a.room_id,
              a.bed_id,
              a.id AS allotment_id,
              a.allotment_status,
              b.booking_reference,
              b.id AS booking_id,
              g.id AS guest_id,
              g.guest_name,
              g.relationship,
              g.mobile_number,
              b.check_in_date::text,
              b.expected_check_out_date::text,
              sm.full_name AS booking_person_name,
              sm.mobile_number AS booking_person_mobile,
              g.address AS guest_address,
              NULLIF(wp.progress_data ->> 'check_in_time', '') AS expected_check_in_time,
              NULLIF(
                wp.progress_data ->> 'expected_check_out_time',
                ''
              ) AS expected_check_out_time,
              ci.check_in_time,
              to_char(ci.check_in_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS actual_check_in_at,
              CASE
                WHEN ci.id IS NULL
                  THEN 'NOT_CHECKED_IN'
                ELSE 'CHECKED_IN'
              END AS check_in_status,
              b.approval_status,
              b.acceptance_status,
              b.booking_status,
              EXISTS (
                SELECT 1
                FROM payments p
                INNER JOIN booking_invoices bi
                  ON bi.payment_id = p.id
                 AND bi.booking_id = p.booking_id
                WHERE p.booking_id = b.id
                  AND p.payment_status = $4
              ) AS has_successful_payment_invoice
            FROM allotments a
            INNER JOIN bookings b
              ON b.id = a.booking_id
            LEFT JOIN LATERAL (
              SELECT bg.guest_id
              FROM booking_guests bg
              WHERE bg.booking_id = a.booking_id
              ORDER BY bg.is_primary_guest DESC,
                bg.created_at ASC
              LIMIT 1
            ) primary_guest
              ON a.guest_id IS NULL
            LEFT JOIN guests g
              ON g.id = COALESCE(
                a.guest_id,
                primary_guest.guest_id
              )
            LEFT JOIN booking_service_members sm
              ON sm.booking_id = b.id
            LEFT JOIN booking_workflow_progress wp
              ON wp.booking_id = b.id
            LEFT JOIN LATERAL (
              SELECT
                ci.id,
                ci.check_in_time
              FROM check_ins ci
              WHERE ci.allotment_id = a.id
                AND ci.guest_id = g.id
              ORDER BY ci.check_in_time DESC
              LIMIT 1
            ) ci ON TRUE
            WHERE a.room_id = ANY($1::uuid[])
              AND a.allotment_status = 'ALLOTTED'
              AND UPPER(COALESCE(b.booking_status, '')) NOT IN ('CHECKED_OUT', 'CANCELLED', 'REJECTED')
              AND UPPER(COALESCE(b.approval_status, '')) <> 'REJECTED'
              AND UPPER(COALESCE(b.acceptance_status, '')) NOT IN ('CANCELLED', 'REJECTED')
              AND NOT EXISTS (
                SELECT 1
                FROM check_outs co
                WHERE co.allotment_id = a.id
              )
              AND (
                $2::date IS NULL
                OR (
                  COALESCE(ci.check_in_time::date, b.check_in_date) < GREATEST($3::date, $2::date + 1)
                  AND GREATEST(
                    b.expected_check_out_date,
                    b.check_in_date + 1
                  ) > $2::date
                )
                OR ci.id IS NOT NULL
              )
            UNION ALL
            SELECT
              ba.room_id,
              ba.bed_id,
              NULL,
              'ACCEPTED',
              b.booking_reference,
              b.id,
              g.id,
              g.guest_name,
              g.relationship,
              g.mobile_number,
              b.check_in_date::text,
              b.expected_check_out_date::text,
              sm.full_name,
              sm.mobile_number,
              g.address,
              NULLIF(wp.progress_data ->> 'check_in_time', ''),
              NULLIF(wp.progress_data ->> 'expected_check_out_time', ''),
              NULL,
              NULL,
              'NOT_CHECKED_IN',
              b.approval_status,
              b.acceptance_status,
              b.booking_status,
              EXISTS (
                SELECT 1
                FROM payments p
                INNER JOIN booking_invoices bi
                  ON bi.payment_id = p.id
                 AND bi.booking_id = p.booking_id
                WHERE p.booking_id = b.id
                  AND p.payment_status = $4
              )
            FROM booking_acceptances ba
            INNER JOIN bookings b ON b.id = ba.booking_id
            INNER JOIN guests g ON g.id = ba.guest_id
            LEFT JOIN booking_service_members sm ON sm.booking_id = b.id
            LEFT JOIN booking_workflow_progress wp ON wp.booking_id = b.id
            WHERE ba.room_id = ANY($1::uuid[])
              AND ($2::date IS NOT NULL OR ba.bed_id IS NULL)
              AND ba.acceptance_status = 'ACCEPTED'
              AND b.approval_status <> 'REJECTED'
              AND b.booking_status NOT IN ('CHECKED_OUT', 'CANCELLED', 'REJECTED')
              AND ($2::date IS NULL OR (
                b.check_in_date < GREATEST($3::date, $2::date + 1)
                AND GREATEST(b.expected_check_out_date, b.check_in_date + 1) > $2::date
              ))
              AND NOT EXISTS (
                SELECT 1 FROM allotments a
                WHERE a.booking_id = ba.booking_id AND a.room_id = ba.room_id
                  AND a.guest_id IS NOT DISTINCT FROM ba.guest_id
                  AND a.bed_id IS NOT DISTINCT FROM ba.bed_id
                  AND a.allotment_status = 'ALLOTTED'
                  AND NOT EXISTS (SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id)
              )
            ORDER BY room_id, check_in_time DESC NULLS LAST, booking_reference, guest_name
            `,
            [roomIds, requestedDates.checkIn, requestedDates.checkOut, successfulPaymentStatus]
          )
        : { rows: [] };

    const housekeepingResult = roomIds.length > 0
      ? await pool.query(
          `
          SELECT DISTINCT ON (cycle.room_id)
            cycle.id,
            cycle.room_id,
            cycle.booking_id,
            cycle.checkout_id,
            cycle.state,
            cycle.assigned_at,
            cycle.auto_available_at,
            cycle.completed_at,
            cycle.completion_type,
            booking.booking_reference,
            (cycle.state = 'PENDING_ASSIGNMENT' OR cycle.auto_available_at > CURRENT_TIMESTAMP) AS active_now,
            CASE
              WHEN $2::date IS NULL
                THEN cycle.state = 'PENDING_ASSIGNMENT' OR cycle.auto_available_at > CURRENT_TIMESTAMP
              ELSE cycle.state = 'PENDING_ASSIGNMENT'
                OR cycle.auto_available_at > (
                  ($2::date::text || ' ' || $3::text)::timestamp AT TIME ZONE $4::text
                )
            END AS blocks_requested_stay
          FROM room_housekeeping_cycles cycle
          INNER JOIN bookings booking ON booking.id = cycle.booking_id
          WHERE cycle.room_id = ANY($1::uuid[])
            AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
            AND (cycle.state = 'PENDING_ASSIGNMENT' OR cycle.auto_available_at > CURRENT_TIMESTAMP)
          ORDER BY cycle.room_id, cycle.created_at DESC
          `,
          [roomIds, requestedDates.checkIn, BOOKING_CHECK_IN_TIME, BOOKING_TIME_ZONE],
        )
      : { rows: [] };
    const housekeepingByRoom = new Map(
      housekeepingResult.rows.map((cycle) => [cycle.room_id, cycle]),
    );

    const assignmentsByRoom =
      new Map<string, typeof assignmentResult.rows>();

    for (const assignment of assignmentResult.rows) {
      const roomAssignments =
        assignmentsByRoom.get(
          assignment.room_id
        ) || [];

      roomAssignments.push(
        assignment
      );

      assignmentsByRoom.set(
        assignment.room_id,
        roomAssignments
      );
    }

    /*
    =====================================================
    2. PROCESS EACH ROOM
    =====================================================
    */

    const rooms = [];

    for (const room of result.rows) {
      const roomAssignments = assignmentsByRoom.get(room.id) ?? [];
      const isDepartingOnArrival = (assignment: (typeof roomAssignments)[number]) =>
        requestedDates.checkIn !== null && Boolean(assignment.actual_check_in_at) &&
        assignment.expected_check_out_date === requestedDates.checkIn &&
        assignment.check_in_date < requestedDates.checkIn;
      const overlappingAssignments = roomAssignments.filter((assignment) => !isDepartingOnArrival(assignment));
      const isBedRoom = isBedwiseAccommodation(room.category_name);
      /*
      -----------------------------------------------------
      CURRENT CHECKED-IN GUESTS
      -----------------------------------------------------
      */

      const checkedInResult =
        await pool.query(
          `
          SELECT
            COUNT(*)::INTEGER AS count

          FROM check_ins ci

          INNER JOIN allotments a
            ON a.id = ci.allotment_id

          INNER JOIN bookings b
            ON b.id = a.booking_id

          LEFT JOIN check_outs co
            ON co.allotment_id = ci.allotment_id

          WHERE
            a.room_id = $1
            AND a.allotment_status = 'ALLOTTED'
            AND co.id IS NULL
          `,
          [room.id]
        );

      const checkedInCount = Number(
        checkedInResult.rows[0]?.count || 0
      );

      /*
      -----------------------------------------------------
      ACTIVE ALLOTMENTS
      -----------------------------------------------------

      This includes guests who are allotted but have
      not checked in yet.
      -----------------------------------------------------
      */

      const activeAllotmentResult =
        await pool.query(
          `
          SELECT
            COUNT(*)::INTEGER AS count

          FROM allotments a
          INNER JOIN bookings b
            ON b.id = a.booking_id

          WHERE
            a.room_id = $1
            AND a.allotment_status = 'ALLOTTED'
            AND NOT EXISTS (
              SELECT 1
              FROM check_outs co
              WHERE co.allotment_id = a.id
            )
            AND (
              $2::date IS NULL
              OR (
                b.check_in_date < $3::date
                AND GREATEST(
                  b.expected_check_out_date,
                  b.check_in_date + 1
                ) > $2::date
              )
            )
          `,
          [room.id, requestedDates.checkIn, requestedDates.checkOut]
        );

      const activeAllotmentCount = Number(
        activeAllotmentResult.rows[0]?.count || 0
      );

      const overlappingRoomBookingResult =
        await pool.query(
          `
          SELECT COUNT(*)::INTEGER AS count,
                 COUNT(*) FILTER (WHERE pending_authority)::INTEGER AS pending_count
          FROM (
            SELECT a.id, FALSE AS pending_authority
            FROM allotments a
            INNER JOIN bookings b
              ON b.id = a.booking_id
            WHERE a.room_id = $1
              AND (a.bed_id IS NULL OR NOT $4::boolean)
              AND a.allotment_status = 'ALLOTTED'
              AND NOT EXISTS (
                SELECT 1
                FROM check_outs co
                WHERE co.allotment_id = a.id
              )
              AND b.check_in_date < $3::date
              AND GREATEST(
                b.expected_check_out_date,
                b.check_in_date + 1
              ) > $2::date

            UNION ALL

            SELECT ba.id,
                   (b.approval_status = 'PENDING' AND ba.approval_authority_role <> 'RECEPTIONIST')
            FROM booking_acceptances ba
            INNER JOIN bookings b
              ON b.id = ba.booking_id
            WHERE ba.room_id = $1
              AND (ba.bed_id IS NULL OR NOT $4::boolean)
              AND ba.acceptance_status = 'ACCEPTED'
              AND b.approval_status <> 'REJECTED'
              AND b.booking_status NOT IN (
                'CHECKED_OUT',
                'CANCELLED',
                'REJECTED'
              )
              AND b.check_in_date < $3::date
              AND GREATEST(
                b.expected_check_out_date,
                b.check_in_date + 1
              ) > $2::date
              AND NOT EXISTS (
                SELECT 1
                FROM allotments accepted_allotment
                WHERE accepted_allotment.booking_id = ba.booking_id
                  AND accepted_allotment.room_id = ba.room_id
                  AND accepted_allotment.bed_id IS NULL
                  AND accepted_allotment.allotment_status = 'ALLOTTED'
                  AND NOT EXISTS (
                    SELECT 1
                    FROM check_outs accepted_checkout
                    WHERE accepted_checkout.allotment_id =
                      accepted_allotment.id
                  )
              )
          ) overlapping_bookings
          `,
          [room.id, requestedDates.checkIn, requestedDates.checkOut, isBedRoom]
        );

      const overlappingRoomBookingCount = Number(
        overlappingRoomBookingResult.rows[0]?.count || 0
      );
      const hasPendingAuthorityHold =
        Number(overlappingRoomBookingResult.rows[0]?.pending_count ?? 0) > 0;

      /*
      -----------------------------------------------------
      HOUSEKEEPING STATUS
      -----------------------------------------------------

      Take the latest active housekeeping task.

      We do NOT consider old completed tasks.
      -----------------------------------------------------
      */

      const activeHousekeeping = housekeepingByRoom.get(room.id) ?? null;
      const housekeepingBlocksRequestedStay =
        activeHousekeeping?.blocks_requested_stay === true;
      const storedRoomStatus = String(
        room.room_status || ""
      ).toUpperCase();

      /*
      -----------------------------------------------------
      DETERMINE REAL ROOM STATUS
      -----------------------------------------------------
      */

      let calculatedRoomStatus =
        "AVAILABLE";

      /*
      Priority 1:
      REAL CHECKED-IN GUEST
      */

      if (room.is_under_maintenance) {
        calculatedRoomStatus = "MAINTENANCE";
      } else if (checkedInCount > 0) {
        calculatedRoomStatus = "OCCUPIED";
      } else if (
        requestedDates.checkIn &&
        overlappingRoomBookingCount > 0
      ) {
        calculatedRoomStatus = hasPendingAuthorityHold ? "PENDING_APPROVAL" : "BOOKED";
      }

      else if (
        storedRoomStatus === "OUT" ||
        storedRoomStatus === "OUT_OF_SERVICE" ||
        storedRoomStatus === "OUT OF SERVICE"
      ) {
        calculatedRoomStatus =
          "OUT_OF_SERVICE";
      }
      else if (housekeepingBlocksRequestedStay) {
        calculatedRoomStatus = activeHousekeeping?.state === "PENDING_ASSIGNMENT"
          ? "NEEDS_CLEANING"
          : "CLEANING";
      }

      /*
      Priority 4:
      ACTIVE ALLOTMENT BUT NO CHECK-IN

      This is NOT OCCUPIED.
      */

      else if (
        activeAllotmentCount > 0 || (isBedRoom && requestedDates.checkIn && overlappingAssignments.length > 0)
      ) {
        calculatedRoomStatus =
          "RESERVED";
      }

      /*
      Priority 5:
      NO OCCUPANT / ALLOTMENT /
      ACTIVE CLEANING TASK
      */

      else {
        calculatedRoomStatus =
          "AVAILABLE";
      }

      /*
      -----------------------------------------------------
      GET BEDS
      -----------------------------------------------------
      */

      const bedsResult =
        await pool.query(
          `
          SELECT
            b.id,
            b.room_id,
            b.bed_number,
            b.bed_status,
            b.is_active

          FROM beds b

          WHERE
            b.room_id = $1
            AND b.is_active = TRUE

          ORDER BY
            b.bed_number
          `,
          [room.id]
        );

      const beds = room.is_under_maintenance
        ? bedsResult.rows.map((bed) => ({
            ...bed,
            bed_status: "OUT_OF_SERVICE",
          }))
        : bedsResult.rows;

      /*
      -----------------------------------------------------
      ACTIVE BED ALLOTMENTS
      -----------------------------------------------------

      Only currently ALLOTTED beds count as occupied.

      RELEASED allotments do NOT count.
      -----------------------------------------------------
      */

      const activeBedResult = requestedDates.checkIn ? { rows: overlappingAssignments } :
        await pool.query(
          `
          SELECT
            a.bed_id

          FROM allotments a

          WHERE
            a.room_id = $1
            AND a.allotment_status = 'ALLOTTED'
            AND a.bed_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1
              FROM check_outs co
              WHERE co.allotment_id = a.id
            )
          `,
          [room.id]
        );

      const activeBedIds = new Set(
        activeBedResult.rows.map(
          (row) => row.bed_id
        )
      );

      /*
      -----------------------------------------------------
      AVAILABLE BED COUNT
      -----------------------------------------------------

      A bed is available only when:

      1. active
      2. AVAILABLE
      3. not actively allotted
      -----------------------------------------------------
      */

      const availableBeds = beds.filter((bed) => {
        const status = String(bed.bed_status).toUpperCase();
        return !activeBedIds.has(bed.id) && isReservableBedStatus(status);
      });

      /*
      -----------------------------------------------------
      IMPORTANT FOR ROOM-LEVEL AC / NAC / VIP
      -----------------------------------------------------

      For these rooms the receptionist selects the room,
      not individual beds.

      If room is OCCUPIED / RESERVED /
      NEEDS_CLEANING / CLEANING,

      the room itself is unavailable even if individual
      bed rows still say AVAILABLE.

      Therefore the frontend gets a correct availability
      number based on room status.
      -----------------------------------------------------
      */

      let availableBedCount =
        availableBeds.length;

      if (isBedRoom && requestedDates.checkIn && overlappingAssignments.some((assignment) => assignment.bed_id === null)) {
        availableBedCount = 0;
      }

      const isRoomLevel = isWholeRoomCategory(room.category_name);

      if (isRoomLevel) {
        availableBedCount = calculatedRoomStatus === "AVAILABLE"
          ? Number(room.total_beds)
          : 0;
      }

      /*
      -----------------------------------------------------
      RETURN ROOM
      -----------------------------------------------------
      */

      rooms.push({
        ...room,

        room_status:
          calculatedRoomStatus,

        total_beds:
          Number(room.total_beds),

        available_beds:
          availableBedCount,

        available_bed_count:
          availableBedCount,

        occupied_bed_count:
          Math.max(
            0,
            Number(room.total_beds) -
              availableBedCount
          ),

        checked_in_count:
          checkedInCount,

        active_allotment_count:
          activeAllotmentCount,

        housekeeping_cycle: activeHousekeeping,
        assignments: overlappingAssignments,
        departing_assignments: roomAssignments.filter(isDepartingOnArrival),

        current_status:
          room.room_status === "STORE"
            ? "STORE"
            : calculatedRoomStatus,

        beds,
      });
    }

    /*
    =====================================================
    FINAL RESPONSE
    =====================================================
    */

    return res.json({
      success: true,
      role: roleName,
      rooms,
    });

  } catch (error) {
    console.error(
      "Room fetch error:",
      error
    );

    return res.status(500).json({
      success: false,
      message:
        "Unable to fetch rooms",
    });
  }
});


/*
=========================================================
GET OTHER AUTHORITY ROOMS
RECEPTIONIST EXPLICIT ALLOTMENT
=========================================================
*/

router.get("/vip-permission-authorities", async (req, res) => {
  if (req.authUser?.role !== "RECEPTIONIST") {
    return res.status(403).json({ message: "Receptionist access is required." });
  }
  try {
    const { rows } = await pool.query(
      "SELECT role_name FROM roles WHERE role_name = ANY($1::text[]) ORDER BY role_name",
      [AUTHORITY_ROLES]
    );
    return res.json({ authorities: rows.map(row => row.role_name) });
  } catch (error) {
    console.error("Unable to load VIP permission authorities:", error);
    return res.status(500).json({ message: "Unable to load authorities." });
  }
});
router.get(
  "/authority-rooms",
  async (req, res) => {
    try {
      const roleName = req.authUser?.role;

      if (!roleName) {
        return res.status(401).json({
          success: false,
          message:
            "Authenticated user is required",
        });
      }

      /*
      Only Receptionist can use this endpoint.
      */

      if (
        roleName !==
        "RECEPTIONIST"
      ) {
        return res.status(403).json({
          success: false,
          message:
            "Only the Receptionist can access other authority rooms",
        });
      }

      const result =
        await pool.query(
          `
          SELECT
            r.id,
            r.room_number,
            r.total_beds,
            r.room_status,
            r.room_status AS current_status,
            r.is_active,
            r.is_bookable,
            r.gender_restriction,
            r.room_note,

            rc.category_name,

            rp.can_book
              AS receptionist_can_book,

            rp.can_allot
              AS receptionist_can_allot,

            rp.emergency_allot
              AS receptionist_emergency_allot,

            authority.role_name
              AS authority_role,

            authority.can_book
              AS authority_can_book,

            authority.can_allot
              AS authority_can_allot,

            authority.can_approve
              AS authority_can_approve

          FROM rooms r

          INNER JOIN room_categories rc
            ON rc.id = r.category_id

          INNER JOIN room_permissions rp
            ON rp.room_id = r.id
           AND rp.role_name =
               'RECEPTIONIST'

          INNER JOIN room_permissions authority
            ON authority.room_id = r.id
           AND authority.role_name <>
               'RECEPTIONIST'
           AND authority.can_approve = TRUE

          WHERE
            r.is_active = TRUE
            AND r.is_bookable = TRUE
            AND r.total_beds > 0
            AND rp.can_allot = TRUE
            AND rp.can_book = FALSE

          ORDER BY
            CASE rc.category_name
              WHEN 'AC' THEN 1
              WHEN 'VIP' THEN 2
              WHEN 'NON_AC' THEN 3
              WHEN 'DORMITORY' THEN 4
              WHEN 'HALL' THEN 5
              ELSE 6
            END,

            r.room_number;
          `
        );

      return res.json({
        success: true,
        role: roleName,
        rooms: result.rows,
      });

    } catch (error) {
      console.error(
        "Authority room fetch error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Unable to fetch other authority rooms",
      });
    }
  }
);


/*
=========================================================
GET BEDS FOR A ROOM
=========================================================
*/

router.put("/dormitory/bed-holds", async (req, res) => {
  if (req.authUser?.role !== "RECEPTIONIST") {
    return res.status(403).json({ message: "Only receptionists can hold dormitory beds." });
  }
  const { holdId, selections } = req.body ?? {};
  const dates = readRequestedDateRange({ query: req.body ?? {} });
  if (!isRequestId(holdId) || !validBedSelections(selections) ||
      (selections.length && (!dates?.checkIn || !dates.checkOut || dates.checkIn > dates.checkOut))) {
    return res.status(400).json({ message: "Provide valid stay dates and one distinct bed per guest." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await syncBedHolds(client, req.authUser.id, holdId, selections, dates?.checkIn ?? "", dates?.checkOut ?? "");
    await client.query("COMMIT");
    return res.json({ held: selections.length });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error instanceof BedHoldConflict) {
      return res.status(409).json({ message: error.message, unavailable: error.bedIds });
    }
    return res.status(503).json({ message: "Unable to confirm bed availability. Please retry." });
  } finally {
    client.release();
  }
});

router.get(
  "/:roomId/beds",
  async (req, res) => {
    try {
      const requestedDates =
        readRequestedDateRange(req);

      if (!requestedDates) {
        return res.status(400).json({
          success: false,
          message:
            "Provide valid check_in_date and expected_check_out_date values in YYYY-MM-DD format.",
        });
      }

      const {
        roomId,
      } = req.params;

      const result =
        await pool.query(
          `
          SELECT
            b.id,
            b.room_id,
            b.bed_number,
            CASE
              WHEN EXISTS (
                SELECT 1
                FROM allotments a
                INNER JOIN bookings bk
                  ON bk.id = a.booking_id
                WHERE a.room_id = b.room_id
                  AND (
                    ${accommodationConflictPredicate("a.bed_id", "b.id")}
                  )
                  AND a.allotment_status = 'ALLOTTED'
                  AND NOT EXISTS (
                    SELECT 1
                    FROM check_outs co
                    WHERE co.allotment_id = a.id
                  )
                  AND (
                    (
                      $2::date IS NULL
                      AND $3::date IS NULL
                    )
                    OR EXISTS (
                      SELECT 1
                      FROM check_ins ci
                      WHERE ci.allotment_id = a.id
                    )
                    OR (
                      NOT EXISTS (
                        SELECT 1
                        FROM check_ins ci
                        WHERE ci.allotment_id = a.id
                          AND NOT EXISTS (
                            SELECT 1
                            FROM check_outs co
                            WHERE co.allotment_id =
                              ci.allotment_id
                          )
                      )
                      AND bk.check_in_date <
                        GREATEST($3::date, $2::date + 1)
                      AND GREATEST(
                        bk.expected_check_out_date,
                        bk.check_in_date + 1
                      ) > $2::date
                    )
                  )
              )
                OR EXISTS (
                  SELECT 1
                  FROM booking_acceptances ba
                  INNER JOIN bookings accepted_booking
                    ON accepted_booking.id =
                      ba.booking_id
                  WHERE ba.room_id = b.room_id
                    AND (
                      ${accommodationConflictPredicate("ba.bed_id", "b.id")}
                    )
                    AND ba.acceptance_status =
                      'ACCEPTED'
                    AND accepted_booking.approval_status
                      <> 'REJECTED'
                    AND accepted_booking.booking_status
                      NOT IN (
                        'CHECKED_OUT',
                        'CANCELLED',
                        'REJECTED'
                      )
                    AND accepted_booking.check_in_date <
                      GREATEST($3::date, $2::date + 1)
                    AND GREATEST(
                      accepted_booking.expected_check_out_date,
                      accepted_booking.check_in_date + 1
                    ) > $2::date
                    AND NOT EXISTS (
                      SELECT 1
                      FROM allotments accepted_allotment
                      WHERE
                        accepted_allotment.booking_id =
                          accepted_booking.id
                        AND accepted_allotment.room_id =
                          ba.room_id
                        AND (
                          accepted_allotment.bed_id =
                            ba.bed_id
                          OR accepted_allotment.bed_id
                            IS NULL
                        )
                    )
                )
                THEN CASE
                  WHEN EXISTS (
                    SELECT 1
                    FROM allotments a
                    INNER JOIN check_ins ci
                      ON ci.allotment_id = a.id
                    WHERE a.room_id = b.room_id
                      AND (
                        ${accommodationConflictPredicate("a.bed_id", "b.id")}
                      )
                      AND a.allotment_status =
                        'ALLOTTED'
                      AND NOT EXISTS (
                        SELECT 1
                        FROM check_outs co
                        WHERE co.allotment_id = a.id
                      )
                  )
                    THEN 'OCCUPIED'
                  ELSE 'RESERVED'
                END
              WHEN UPPER(b.bed_status) IN (
                'NEEDS_CLEANING',
                'NEEDS CLEANING',
                'CLEANING',
                'OUT',
                'OUT_OF_SERVICE',
                'OUT OF SERVICE', 'BLOCKED', 'MAINTENANCE', 'STORE'
              )
                THEN UPPER(b.bed_status)
              WHEN EXISTS (
                SELECT 1 FROM receptionist_bed_holds h
                WHERE h.bed_id=b.id AND h.expires_at>clock_timestamp()
                  AND h.check_in_date < GREATEST($3::date, $2::date + 1)
                  AND GREATEST(h.check_out_date, h.check_in_date + 1) > $2::date
                  AND (h.booking_id IS NOT NULL OR NOT (
                    h.hold_id IS NOT DISTINCT FROM $4::uuid AND h.created_by IS NOT DISTINCT FROM $5::uuid
                  ))
              ) THEN 'HELD'
              ELSE 'AVAILABLE'
            END AS bed_status,
            assignment.allotment_id,
            assignment.booking_id,
            CASE WHEN assignment.booking_id IS NULL OR $6::text <> 'RECEPTIONIST' THEN NULL
              WHEN COALESCE(received.amount,0) <= 0 THEN 'Unpaid'
              WHEN pricing.total_amount IS NULL THEN 'Payment received'
              WHEN received.amount < pricing.total_amount THEN 'Partially paid'
              ELSE 'Paid'
            END AS payment_status,
            assignment.booking_reference,
            assignment.guest_name,
            assignment.mobile_number,
            assignment.guest_address,
            assignment.booking_person_name,
            assignment.booking_person_mobile,
            CASE WHEN $6::text = 'RECEPTIONIST' THEN assignment.guest_id END AS guest_id,
            CASE WHEN $6::text = 'RECEPTIONIST' THEN assignment.relationship END AS relationship,
            CASE WHEN $6::text = 'RECEPTIONIST' THEN assignment.age END AS age,
            CASE WHEN $6::text = 'RECEPTIONIST' THEN assignment.gender END AS gender,
            CASE WHEN $6::text = 'RECEPTIONIST' THEN assignment.guest_category END AS guest_category,
            CASE WHEN $6::text = 'RECEPTIONIST' THEN assignment.guest_aadhaar_last4 END AS guest_aadhaar_last4,
            CASE WHEN $6::text = 'RECEPTIONIST' THEN assignment.applicant_details END AS applicant_details,
            assignment.check_in_date,
            assignment.expected_check_out_date,
            assignment.check_in_time,
            assignment.actual_check_in_at,
            assignment.expected_check_in_time,
            assignment.expected_check_out_time,
            assignment.departing_on_arrival,
            b.is_active

          FROM beds b

          LEFT JOIN LATERAL (
            SELECT
              selection.allotment_id,
              selection.booking_id,
              selection.guest_id,
              bk.booking_reference,
              g.guest_name,
              g.relationship, g.age, g.gender, g.guest_category,
              RIGHT(g.aadhaar_number, 4) AS guest_aadhaar_last4,
              jsonb_build_object('applicant_type', sm.applicant_type, 'service_number', sm.service_number,
                'rank', sm.rank, 'email', sm.email, 'aadhaar_last4', RIGHT(sm.aadhaar_number, 4),
                'address', sm.address, 'structured_address', sm.structured_address) AS applicant_details,
              g.mobile_number,
              g.address AS guest_address,
              sm.full_name AS booking_person_name,
              sm.mobile_number AS booking_person_mobile,
              bk.check_in_date::text,
              bk.expected_check_out_date::text,
              ci.check_in_time,
              to_char(ci.check_in_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS actual_check_in_at,
              NULLIF(wp.progress_data ->> 'check_in_time', '') AS expected_check_in_time,
              NULLIF(wp.progress_data ->> 'expected_check_out_time', '') AS expected_check_out_time,
              checkout.departing_on_arrival
            FROM (
              SELECT a.id AS allotment_id, a.booking_id, a.guest_id, a.allotted_at AS selected_at
              FROM allotments a
              WHERE a.room_id = b.room_id
                AND ${accommodationConflictPredicate("a.bed_id", "b.id")}
                AND a.allotment_status = 'ALLOTTED'
                AND NOT EXISTS (SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id)
              UNION ALL
              SELECT NULL, ba.booking_id, ba.guest_id, NULL
              FROM booking_acceptances ba
              WHERE ba.room_id = b.room_id
                AND ${accommodationConflictPredicate("ba.bed_id", "b.id")}
                AND ba.acceptance_status = 'ACCEPTED'
                AND NOT EXISTS (
                  SELECT 1 FROM allotments a
                  WHERE a.booking_id = ba.booking_id AND a.room_id = ba.room_id
                    AND a.bed_id IS NOT DISTINCT FROM ba.bed_id
                )
            ) selection
            INNER JOIN bookings bk
              ON bk.id = selection.booking_id
            INNER JOIN guests g
              ON g.id = selection.guest_id
            LEFT JOIN booking_service_members sm
              ON sm.booking_id = bk.id
            LEFT JOIN booking_workflow_progress wp
              ON wp.booking_id = bk.id
            LEFT JOIN check_ins ci
              ON ci.allotment_id = selection.allotment_id
            CROSS JOIN LATERAL (
              SELECT COALESCE(ci.id IS NOT NULL AND bk.expected_check_out_date = $2::date
                AND bk.check_in_date < $2::date, FALSE) AS departing_on_arrival
            ) checkout
            WHERE
              (
                selection.allotment_id IS NOT NULL OR (
                  bk.approval_status <> 'REJECTED'
                  AND bk.booking_status NOT IN ('CHECKED_OUT', 'CANCELLED', 'REJECTED')
                )
              )
              AND (
                checkout.departing_on_arrival OR (
                  bk.check_in_date < GREATEST($3::date, $2::date + 1)
                  AND GREATEST(bk.expected_check_out_date, bk.check_in_date + 1) > $2::date
                ) OR EXISTS (
                  SELECT 1
                  FROM check_ins active_ci
                  WHERE active_ci.allotment_id = selection.allotment_id
                    AND NOT EXISTS (
                      SELECT 1 FROM check_outs active_co
                      WHERE active_co.allotment_id = active_ci.allotment_id
                    )
                )
              )
            ORDER BY checkout.departing_on_arrival, ci.check_in_time DESC NULLS LAST,
              selection.selected_at DESC NULLS LAST, bk.booking_reference
            LIMIT 1
          ) assignment ON TRUE
          LEFT JOIN booking_pricing pricing ON pricing.booking_id=assignment.booking_id
          LEFT JOIN LATERAL (
            SELECT SUM(p.amount) AS amount FROM payments p
            WHERE p.booking_id=assignment.booking_id AND UPPER(p.payment_status) IN ('SUCCESS','COMPLETED','PAID','RECEIVED')
          ) received ON TRUE

          WHERE
            b.room_id = $1
            AND b.is_active = TRUE
            AND EXISTS (
              SELECT 1
              FROM rooms r
              WHERE r.id = b.room_id
                AND r.is_active = TRUE
                AND r.is_bookable = TRUE
            )

          ORDER BY
            b.bed_number;
          `,
          [
            roomId,
            requestedDates.checkIn,
            requestedDates.checkOut,
            isRequestId(req.get("X-Bed-Hold")) ? req.get("X-Bed-Hold") : null,
            req.authUser?.id ?? null,
            req.authUser?.role ?? "",
          ]
        );

      return res.json({
        success: true,
        beds: result.rows,
      });

    } catch (error) {
      console.error(
        "Bed fetch error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Unable to fetch beds",
      });
    }
  }
);


export default router;
