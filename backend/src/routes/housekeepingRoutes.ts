import { Router, type Request, type Response } from "express";
import { pool } from "../config/db.js";
import { isHousekeepingApplicableCategory } from "../services/roomHousekeeping.js";
import { isBedAwaitingHousekeeping, isBedHousekeepingCategory } from "../services/bedHousekeeping.js";

const router = Router();

const canManageHousekeeping = (req: Request): boolean =>
  ["ADMIN", "RECEPTIONIST"].includes(String(req.authUser?.role ?? "").toUpperCase());

const validId = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

router.get("/pending", async (req: Request, res: Response): Promise<void> => {
  if (!canManageHousekeeping(req)) {
    res.status(403).json({ success: false, message: "Housekeeping access is not allowed." });
    return;
  }

  try {
    const result = await pool.query(
      `
      SELECT
        cycle.id,
        cycle.room_id,
        cycle.booking_id,
        cycle.checkout_id,
        cycle.state,
        room.room_number,
        category.category_name,
        booking.booking_reference
      FROM room_housekeeping_cycles cycle
      INNER JOIN rooms room ON room.id = cycle.room_id
      INNER JOIN room_categories category ON category.id = room.category_id
      INNER JOIN bookings booking ON booking.id = cycle.booking_id
      WHERE cycle.state = 'PENDING_ASSIGNMENT'
      ORDER BY cycle.created_at, cycle.id
      `,
    );
    res.json({ success: true, pending: result.rows });
  } catch (error) {
    console.error("Pending housekeeping assignment fetch error:", error);
    res.status(500).json({ success: false, message: "Unable to load pending housekeeping assignments." });
  }
});

router.post("/beds/:bedId/assign", async (req: Request, res: Response): Promise<void> => {
  if (!canManageHousekeeping(req)) {
    res.status(403).json({ success: false, message: "Housekeeping access is not allowed." });
    return;
  }

  const bedId = typeof req.params.bedId === "string" ? req.params.bedId : "";
  if (!validId(bedId)) {
    res.status(400).json({ success: false, message: "A valid bed ID is required." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const bedResult = await client.query(
      `
      SELECT bed.id, bed.room_id, bed.bed_number, bed.bed_status,
             room.room_number, category.category_name
      FROM beds bed
      INNER JOIN rooms room ON room.id = bed.room_id
      INNER JOIN room_categories category ON category.id = room.category_id
      WHERE bed.id = $1 AND bed.is_active = TRUE AND room.is_active = TRUE
        AND room.room_usage = 'GUEST' AND NOT room.is_under_maintenance
      FOR UPDATE OF room, bed
      `,
      [bedId],
    );
    const bed = bedResult.rows[0];
    if (!bed) {
      await client.query("ROLLBACK");
      res.status(404).json({ success: false, message: "The active bed was not found." });
      return;
    }

    if (!isBedHousekeepingCategory(bed.category_name)) {
      await client.query("ROLLBACK");
      res.status(409).json({ success: false, message: "Bed-specific housekeeping is only available for dormitory and hall beds." });
      return;
    }
    if (!isBedAwaitingHousekeeping(bed.bed_status)) {
      await client.query("ROLLBACK");
      res.status(409).json({ success: false, message: "This bed is no longer waiting for housekeeping." });
      return;
    }

    const activeCycleResult = await client.query(
      "SELECT 1 FROM bed_housekeeping_cycles WHERE bed_id = $1 AND state = 'CLEANING' LIMIT 1",
      [bedId],
    );
    if (activeCycleResult.rowCount) {
      await client.query("ROLLBACK");
      res.status(409).json({ success: false, message: "Housekeeping is already assigned to this bed." });
      return;
    }

    const activeBookingResult = await client.query(
      `
      SELECT EXISTS (
        SELECT 1
        FROM allotments allotment
        WHERE allotment.room_id = $1
          AND (allotment.bed_id = $2 OR allotment.bed_id IS NULL)
          AND allotment.allotment_status = 'ALLOTTED'
          AND NOT EXISTS (
            SELECT 1 FROM check_outs checkout
            WHERE checkout.allotment_id = allotment.id
          )
      ) OR EXISTS (
        SELECT 1
        FROM booking_acceptances acceptance
        INNER JOIN bookings booking ON booking.id = acceptance.booking_id
        WHERE acceptance.room_id = $1
          AND (acceptance.bed_id = $2 OR acceptance.bed_id IS NULL)
          AND acceptance.acceptance_status = 'ACCEPTED'
          AND booking.approval_status <> 'REJECTED'
          AND booking.booking_status NOT IN ('CANCELLED', 'REJECTED', 'CHECKED_OUT')
          AND NOT EXISTS (
            SELECT 1 FROM allotments allotment
            WHERE allotment.booking_id = acceptance.booking_id
              AND allotment.room_id = acceptance.room_id
              AND allotment.bed_id IS NOT DISTINCT FROM acceptance.bed_id
          )
      ) OR EXISTS (
        SELECT 1 FROM receptionist_bed_holds hold
        WHERE hold.bed_id = $2 AND hold.expires_at > clock_timestamp()
      ) AS has_active_booking
      `,
      [bed.room_id, bedId],
    );
    if (activeBookingResult.rows[0].has_active_booking) {
      await client.query("ROLLBACK");
      res.status(409).json({ success: false, message: "Housekeeping cannot start while this bed has an active booking or hold." });
      return;
    }

    const cycleResult = await client.query(
      `
      INSERT INTO bed_housekeeping_cycles (bed_id, state, assigned_at, auto_available_at, assigned_by)
      VALUES ($1, 'CLEANING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '2 hours', $2)
      RETURNING id, bed_id, state, assigned_at, auto_available_at
      `,
      [bedId, req.authUser?.id],
    );
    await client.query(
      "UPDATE beds SET bed_status = 'CLEANING' WHERE id = $1",
      [bedId],
    );
    await client.query("COMMIT");
    res.status(201).json({ success: true, cycle: cycleResult.rows[0], bed });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Bed housekeeping assignment error:", error);
    res.status(500).json({ success: false, message: "Unable to assign this bed to housekeeping." });
  } finally {
    client.release();
  }
});

router.get("/:cycleId", async (req: Request, res: Response): Promise<void> => {
  if (!canManageHousekeeping(req)) {
    res.status(403).json({ success: false, message: "Housekeeping access is not allowed." });
    return;
  }

  const cycleId = typeof req.params.cycleId === "string" ? req.params.cycleId : "";
  if (!validId(cycleId)) {
    res.status(400).json({ success: false, message: "A valid housekeeping cycle ID is required." });
    return;
  }

  try {
    const result = await pool.query(
      `
      SELECT cycle.*, room.room_number, category.category_name, booking.booking_reference
      FROM room_housekeeping_cycles cycle
      INNER JOIN rooms room ON room.id = cycle.room_id
      INNER JOIN room_categories category ON category.id = room.category_id
      INNER JOIN bookings booking ON booking.id = cycle.booking_id
      WHERE cycle.id = $1
      `,
      [cycleId],
    );
    if (!result.rows[0]) {
      res.status(404).json({ success: false, message: "Housekeeping cycle was not found." });
      return;
    }
    res.json({ success: true, cycle: result.rows[0] });
  } catch (error) {
    console.error("Housekeeping cycle fetch error:", error);
    res.status(500).json({ success: false, message: "Unable to load the housekeeping cycle." });
  }
});

router.post("/:cycleId/assign", async (req: Request, res: Response): Promise<void> => {
  if (!canManageHousekeeping(req)) {
    res.status(403).json({ success: false, message: "Housekeeping access is not allowed." });
    return;
  }

  const cycleId = typeof req.params.cycleId === "string" ? req.params.cycleId : "";
  if (!validId(cycleId)) {
    res.status(400).json({ success: false, message: "A valid housekeeping cycle ID is required." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cycleResult = await client.query(
      `
      SELECT cycle.*, room.room_number, category.category_name
      FROM room_housekeeping_cycles cycle
      INNER JOIN rooms room ON room.id = cycle.room_id
      INNER JOIN room_categories category ON category.id = room.category_id
      INNER JOIN check_outs checkout ON checkout.id = cycle.checkout_id
      WHERE cycle.id = $1
      FOR UPDATE OF cycle, room
      `,
      [cycleId],
    );
    const cycle = cycleResult.rows[0];
    if (!cycle) {
      await client.query("ROLLBACK");
      res.status(404).json({ success: false, message: "Housekeeping assignment was not found." });
      return;
    }

    if (!isHousekeepingApplicableCategory(cycle.category_name)) {
      await client.query("ROLLBACK");
      res.status(409).json({ success: false, message: "Housekeeping is not required for this accommodation type." });
      return;
    }

    if (cycle.state === "CLEANING" || cycle.state === "COMPLETED") {
      await client.query("COMMIT");
      res.json({ success: true, cycle });
      return;
    }
    if (cycle.state !== "PENDING_ASSIGNMENT") {
      await client.query("ROLLBACK");
      res.status(409).json({ success: false, message: "This checkout is not awaiting housekeeping assignment." });
      return;
    }

    const occupantResult = await client.query(
      `
      SELECT EXISTS (
        SELECT 1
        FROM check_ins ci
        INNER JOIN allotments allotment ON allotment.id = ci.allotment_id
        LEFT JOIN check_outs checkout ON checkout.allotment_id = ci.allotment_id
        WHERE allotment.room_id = $1 AND checkout.id IS NULL
      ) AS has_current_occupant
      `,
      [cycle.room_id],
    );
    if (occupantResult.rows[0].has_current_occupant) {
      await client.query("ROLLBACK");
      res.status(409).json({ success: false, message: "Housekeeping cannot start while a guest is checked in." });
      return;
    }

    const updateResult = await client.query(
      `
      UPDATE room_housekeeping_cycles
      SET state = 'CLEANING',
          assigned_at = CURRENT_TIMESTAMP,
          auto_available_at = CURRENT_TIMESTAMP + INTERVAL '2 hours',
          assigned_by = $2,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND state = 'PENDING_ASSIGNMENT'
      RETURNING *
      `,
      [cycleId, req.authUser?.id],
    );
    await client.query("COMMIT");
    res.json({ success: true, cycle: updateResult.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Housekeeping assignment error:", error);
    res.status(500).json({ success: false, message: "Unable to assign housekeeping." });
  } finally {
    client.release();
  }
});

router.post("/:cycleId/complete", async (req: Request, res: Response): Promise<void> => {
  if (!canManageHousekeeping(req)) {
    res.status(403).json({ success: false, message: "Housekeeping access is not allowed." });
    return;
  }

  const cycleId = typeof req.params.cycleId === "string" ? req.params.cycleId : "";
  if (!validId(cycleId)) {
    res.status(400).json({ success: false, message: "A valid housekeeping cycle ID is required." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cycleResult = await client.query(
      "SELECT * FROM room_housekeeping_cycles WHERE id = $1 FOR UPDATE",
      [cycleId],
    );
    const cycle = cycleResult.rows[0];
    if (!cycle) {
      await client.query("ROLLBACK");
      res.status(404).json({ success: false, message: "Housekeeping cycle was not found." });
      return;
    }
    if (cycle.state === "COMPLETED") {
      await client.query("COMMIT");
      res.json({ success: true, cycle });
      return;
    }
    if (cycle.state !== "CLEANING") {
      await client.query("ROLLBACK");
      res.status(409).json({ success: false, message: "Housekeeping has not been assigned yet." });
      return;
    }

    const updateResult = await client.query(
      `
      UPDATE room_housekeeping_cycles
      SET state = 'COMPLETED',
          completed_at = CASE
            WHEN auto_available_at <= CURRENT_TIMESTAMP THEN auto_available_at
            ELSE CURRENT_TIMESTAMP
          END,
          completion_type = CASE
            WHEN auto_available_at <= CURRENT_TIMESTAMP THEN 'AUTOMATIC'
            ELSE 'MANUAL'
          END,
          completed_by = CASE
            WHEN auto_available_at <= CURRENT_TIMESTAMP THEN NULL
            ELSE $2::uuid
          END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND state = 'CLEANING'
      RETURNING *
      `,
      [cycleId, req.authUser?.id],
    );
    await client.query("COMMIT");
    res.json({ success: true, cycle: updateResult.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Housekeeping completion error:", error);
    res.status(500).json({ success: false, message: "Unable to complete housekeeping." });
  } finally {
    client.release();
  }
});

export default router;
