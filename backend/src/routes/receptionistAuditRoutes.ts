import { Router, type Request, type Response } from "express";
import { pool } from "../config/db.js";
import { isAuditUuid } from "../services/receptionistAudit.js";

const router = Router();

router.use((req: Request, res: Response, next) => {
  if (req.authUser?.role !== "ADMIN") {
    res.status(403).json({ success: false, message: "Only an ADMIN can view receptionist audit records." });
    return;
  }
  next();
});

const isDate = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

const addDateRange = (
  conditions: string[],
  values: unknown[],
  column: string,
  from: unknown,
  to: unknown,
): boolean => {
  if (from !== undefined && !isDate(from)) return false;
  if (to !== undefined && !isDate(to)) return false;
  if (typeof from === "string") {
    values.push(from);
    conditions.push(`${column} >= ($${values.length}::date::timestamp AT TIME ZONE 'Asia/Kolkata')`);
  }
  if (typeof to === "string") {
    values.push(to);
    conditions.push(`${column} < (($${values.length}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`);
  }
  return true;
};

const durationExpression = `CASE
  WHEN session.status = 'LOGGED_OUT' THEN EXTRACT(EPOCH FROM (session.logout_at - session.login_at))
  WHEN session.status = 'INTERRUPTED' THEN EXTRACT(EPOCH FROM (session.last_activity_at - session.login_at))
  ELSE EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - session.login_at))
END`;

router.get("/overview", async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT
         (SELECT COUNT(*)::int
            FROM public.users u JOIN public.roles r ON r.id = u.role_id
           WHERE r.role_name = 'RECEPTIONIST') AS total_receptionists,
         (SELECT COUNT(*)::int FROM public.receptionist_sessions
           WHERE status = 'ACTIVE') AS active_receptionists,
         (SELECT COUNT(*)::int FROM public.receptionist_sessions
           WHERE status = 'LOGGED_OUT' AND logout_at::date = CURRENT_DATE) AS logged_out_receptionists,
         COUNT(*)::int AS todays_total_activities,
         COUNT(*) FILTER (WHERE activity_type = 'BOOKING_CREATED')::int AS todays_bookings_created,
         COUNT(*) FILTER (WHERE activity_type = 'BOOKING_CANCELLED')::int AS todays_booking_cancellations,
         COUNT(*) FILTER (WHERE activity_type IN ('CHECK_IN', 'BED_WISE_CHECK_IN'))::int AS todays_check_ins,
         COUNT(*) FILTER (WHERE activity_type IN ('CHECK_OUT', 'BED_WISE_CHECK_OUT'))::int AS todays_check_outs,
         COUNT(*) FILTER (WHERE activity_type = 'PAYMENT_RECEIVED')::int AS todays_payment_count,
         COALESCE(SUM(NULLIF(details->>'amount', '')::numeric)
           FILTER (WHERE activity_type = 'PAYMENT_RECEIVED'), 0)::numeric(14,2) AS todays_payment_amount,
         COUNT(*) FILTER (WHERE activity_type = 'REFUND_PROCESSED')::int AS todays_refund_count,
         COALESCE(SUM(NULLIF(details->>'refund_amount', '')::numeric)
           FILTER (WHERE activity_type = 'REFUND_PROCESSED'), 0)::numeric(14,2) AS todays_refund_amount
       FROM public.receptionist_activity_logs
       WHERE created_at >= CURRENT_DATE::timestamp AT TIME ZONE 'Asia/Kolkata'
         AND created_at < (CURRENT_DATE + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`,
    );
    return res.json({ success: true, overview: result.rows[0] });
  } catch (error) {
    console.error("Get receptionist audit overview error:", error);
    return res.status(500).json({ success: false, message: "Unable to load receptionist overview." });
  }
});

router.get("/activities", async (req: Request, res: Response) => {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  const bookingReference = typeof req.query.bookingReference === "string"
    ? req.query.bookingReference.trim().slice(0, 100)
    : "";
  const activityType = typeof req.query.activityType === "string"
    ? req.query.activityType.trim().slice(0, 80)
    : "";
  if (search) {
    values.push(`%${search}%`);
    conditions.push(`(log.receptionist_name ILIKE $${values.length}
      OR COALESCE(log.receptionist_username, '') ILIKE $${values.length})`);
  }
  if (bookingReference) {
    values.push(`%${bookingReference}%`);
    conditions.push(`COALESCE(log.booking_reference, '') ILIKE $${values.length}`);
  }
  if (activityType) {
    values.push(activityType);
    conditions.push(`log.activity_type = $${values.length}`);
  }
  if (!addDateRange(conditions, values, "log.created_at", req.query.from, req.query.to)) {
    return res.status(400).json({ success: false, message: "Use valid YYYY-MM-DD date filters." });
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rawLimit = Number(req.query.limit);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 10_000) : 100;
  const rawOffset = Number(req.query.offset);
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  try {
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
         FROM public.receptionist_activity_logs log
         LEFT JOIN public.users user_account ON user_account.id = log.user_id
         ${where}`,
      values,
    );
    const rowsResult = await pool.query(
      `SELECT log.id, log.user_id, log.receptionist_name, log.receptionist_username,
              log.session_id, log.booking_id, log.booking_reference, log.activity_type,
              log.details, log.action_result, log.related_transaction_id, log.created_at
         FROM public.receptionist_activity_logs log
         LEFT JOIN public.users user_account ON user_account.id = log.user_id
         ${where}
        ORDER BY log.created_at DESC, log.id DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    );
    return res.json({
      success: true,
      activities: rowsResult.rows,
      total: countResult.rows[0]?.total ?? 0,
      limit,
      offset,
    });
  } catch (error) {
    console.error("Get receptionist activities error:", error);
    return res.status(500).json({ success: false, message: "Unable to load receptionist activity records." });
  }
});

router.get("/sessions", async (req: Request, res: Response) => {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  const status = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
  const allowedStatuses = new Set(["ACTIVE", "LOGGED_OUT", "INTERRUPTED"]);
  if (search) {
    values.push(`%${search}%`);
    conditions.push(`(user_account.full_name ILIKE $${values.length}
      OR user_account.username ILIKE $${values.length})`);
  }
  if (status) {
    if (!allowedStatuses.has(status)) {
      return res.status(400).json({ success: false, message: "Invalid session status filter." });
    }
    values.push(status);
    conditions.push(`session.status = $${values.length}`);
  }
  if (!addDateRange(conditions, values, "session.login_at", req.query.from, req.query.to)) {
    return res.status(400).json({ success: false, message: "Use valid YYYY-MM-DD date filters." });
  }
  const minDuration = req.query.minDuration === undefined ? null : Number(req.query.minDuration);
  const maxDuration = req.query.maxDuration === undefined ? null : Number(req.query.maxDuration);
  if ((minDuration !== null && (!Number.isFinite(minDuration) || minDuration < 0)) ||
      (maxDuration !== null && (!Number.isFinite(maxDuration) || maxDuration < 0))) {
    return res.status(400).json({ success: false, message: "Session duration filters must be non-negative minutes." });
  }
  if (minDuration !== null) {
    values.push(minDuration * 60);
    conditions.push(`${durationExpression} >= $${values.length}`);
  }
  if (maxDuration !== null) {
    values.push(maxDuration * 60);
    conditions.push(`${durationExpression} <= $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rawLimit = Number(req.query.limit);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 10_000) : 100;
  const rawOffset = Number(req.query.offset);
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  try {
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
         FROM public.receptionist_sessions session
         JOIN public.users user_account ON user_account.id = session.user_id
         JOIN public.roles role ON role.id = user_account.role_id
          AND role.role_name = 'RECEPTIONIST'
         ${where}`,
      values,
    );
    const result = await pool.query(
      `SELECT session.id, session.user_id, user_account.full_name AS receptionist_name,
              user_account.username AS receptionist_username, session.login_at, session.logout_at,
              session.interrupted_at, session.last_activity_at, session.status,
              (${durationExpression})::bigint AS total_duration_seconds,
              COUNT(log.id)::int AS activity_count
         FROM public.receptionist_sessions session
         JOIN public.users user_account ON user_account.id = session.user_id
         JOIN public.roles role ON role.id = user_account.role_id AND role.role_name = 'RECEPTIONIST'
         LEFT JOIN public.receptionist_activity_logs log ON log.session_id = session.id
         ${where}
        GROUP BY session.id, user_account.full_name, user_account.username
        ORDER BY session.login_at DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    );
    return res.json({
      success: true,
      sessions: result.rows,
      total: countResult.rows[0]?.total ?? 0,
      limit,
      offset,
    });
  } catch (error) {
    console.error("Get receptionist sessions error:", error);
    return res.status(500).json({ success: false, message: "Unable to load receptionist sessions." });
  }
});

router.get("/sessions/:sessionId", async (req: Request, res: Response) => {
  if (!isAuditUuid(req.params.sessionId)) {
    return res.status(400).json({ success: false, message: "Invalid session identifier." });
  }
  try {
    const sessionResult = await pool.query(
      `SELECT session.id, session.user_id, user_account.full_name AS receptionist_name,
              user_account.username AS receptionist_username, session.login_at, session.logout_at,
              session.interrupted_at, session.last_activity_at, session.status,
              (${durationExpression})::bigint AS total_duration_seconds
         FROM public.receptionist_sessions session
         JOIN public.users user_account ON user_account.id = session.user_id
         WHERE session.id = $1`,
      [req.params.sessionId],
    );
    if (!sessionResult.rowCount) {
      return res.status(404).json({ success: false, message: "Receptionist session not found." });
    }
    const activitiesResult = await pool.query(
      `SELECT id, receptionist_name, session_id, booking_reference, activity_type,
              details, action_result, related_transaction_id, created_at
         FROM public.receptionist_activity_logs
        WHERE session_id = $1
        ORDER BY created_at ASC, id ASC`,
      [req.params.sessionId],
    );
    return res.json({
      success: true,
      session: sessionResult.rows[0],
      activities: activitiesResult.rows,
    });
  } catch (error) {
    console.error("Get receptionist session details error:", error);
    return res.status(500).json({ success: false, message: "Unable to load receptionist session details." });
  }
});

export default router;
