import { Router } from "express";
import bcrypt from "bcryptjs";
import { pool } from "../config/db.js";
import {
    createAuthToken,
    requireAuth,
} from "../auth/authMiddleware.js";
import { recordReceptionistActivity } from "../services/receptionistAudit.js";

const router = Router();

router.get("/me", requireAuth, async (req, res) => {
    try {
        const result = await pool.query(
            `
            SELECT
                u.id,
                u.full_name,
                u.username,
                u.is_active,
                r.id AS role_id,
                r.role_name,
                r.description
            FROM users u
            INNER JOIN roles r
                ON r.id = u.role_id
            WHERE u.id = $1
                AND u.is_active = TRUE
            LIMIT 1
            `,
            [req.authUser?.id]
        );

        if (result.rowCount === 0) {
            return res.status(401).json({
                success: false,
                message: "Your account is inactive or no longer exists.",
            });
        }

        const user = result.rows[0];
        return res.json({
            success: true,
            user: {
                id: user.id,
                full_name: user.full_name,
                username: user.username,
                role_id: user.role_id,
                role_name: user.role_name,
                description: user.description,
            },
        });
    } catch (error) {
        console.error("Restore session error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to restore your session.",
        });
    }
});

router.post("/login", async (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const logFailedAttempt = async (
        user?: { id: string; full_name: string; username: string; role_name: string },
    ) => {
        try {
            await recordReceptionistActivity(pool, {
                actor: {
                    id: user?.role_name === "RECEPTIONIST" ? user.id : null,
                    name: user?.role_name === "RECEPTIONIST" ? user.full_name : "Unidentified login attempt",
                    username: user?.role_name === "RECEPTIONIST" ? user.username : username.slice(0, 100) || null,
                    sessionId: null,
                },
                activityType: "FAILED_LOGIN_ATTEMPT",
                actionResult: "FAILED",
                details: { attempted_username: username.slice(0, 100) },
            });
        } catch (error) {
            console.error("Failed to record login attempt:", error);
        }
    };

    try {
        if (!username || !password) {
            await logFailedAttempt();
            return res.status(400).json({
                success: false,
                message: "Username and password are required",
            });
        }

        const result = await pool.query(
            `
            SELECT
                u.id,
                u.full_name,
                u.username,
                u.password_hash,
                u.is_active,
                r.id AS role_id,
                r.role_name,
                r.description
            FROM users u
            JOIN roles r
                ON r.id = u.role_id
            WHERE u.username = $1
            `,
            [username]
        );

        if (result.rows.length === 0) {
            await logFailedAttempt();
            return res.status(401).json({
                success: false,
                message: "Invalid username or password",
            });
        }

        const user = result.rows[0];

        if (!user.is_active) {
            await logFailedAttempt(user);
            return res.status(403).json({
                success: false,
                message: "User account is inactive",
            });
        }

        const passwordMatches = await bcrypt.compare(
            password,
            user.password_hash
        );

        if (!passwordMatches) {
            await logFailedAttempt(user);
            return res.status(401).json({
                success: false,
                message: "Invalid username or password",
            });
        }

        let sessionId: string | undefined;
        if (user.role_name === "RECEPTIONIST") {
            const client = await pool.connect();
            try {
                await client.query("BEGIN");
                const lockedUser = await client.query(
                    `SELECT u.id, u.is_active, r.role_name
                       FROM users u JOIN roles r ON r.id = u.role_id
                      WHERE u.id = $1 FOR UPDATE`,
                    [user.id],
                );
                if (!lockedUser.rows[0]?.is_active) {
                    await client.query("ROLLBACK");
                    await logFailedAttempt(user);
                    return res.status(403).json({ success: false, message: "User account is inactive" });
                }

                await client.query(
                    `UPDATE public.receptionist_sessions
                        SET status = 'INTERRUPTED',
                            interrupted_at = CURRENT_TIMESTAMP
                      WHERE user_id = $1 AND status = 'ACTIVE'
                        AND last_activity_at < CURRENT_TIMESTAMP - INTERVAL '2 minutes'`,
                    [user.id],
                );
                const activeSession = await client.query(
                    `SELECT id FROM public.receptionist_sessions
                      WHERE user_id = $1 AND status = 'ACTIVE'
                      LIMIT 1`,
                    [user.id],
                );
                if (activeSession.rowCount) {
                    await recordReceptionistActivity(client, {
                        actor: { id: user.id, name: user.full_name, username: user.username, sessionId: null },
                        activityType: "CONCURRENT_LOGIN_REJECTED",
                        actionResult: "FAILED",
                        details: { reason: "An active receptionist session already exists." },
                    });
                    await client.query("COMMIT");
                    return res.status(409).json({
                        success: false,
                        message: "This receptionist already has an active session. Log out there or wait for an interrupted session to expire.",
                    });
                }

                const session = await client.query<{ id: string }>(
                    `INSERT INTO public.receptionist_sessions (user_id)
                     VALUES ($1) RETURNING id`,
                    [user.id],
                );
                sessionId = session.rows[0].id;
                await recordReceptionistActivity(client, {
                    actor: { id: user.id, name: user.full_name, username: user.username, sessionId },
                    activityType: "LOGIN",
                    actionResult: "SUCCESS",
                });
                await client.query("COMMIT");
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            } finally {
                client.release();
            }
        }

        return res.json({
            success: true,
            message: "Login successful",
            token: createAuthToken(user.id, sessionId),
            sessionId: sessionId ?? null,
            user: {
                id: user.id,
                full_name: user.full_name,
                username: user.username,
                role_id: user.role_id,
                role_name: user.role_name,
                description: user.description,
            },
        });
    } catch (error) {
        console.error("Login error:", error);

        return res.status(500).json({
            success: false,
            message: "Internal server error",
        });
    }
});

router.post("/logout", requireAuth, async (req, res) => {
    if (req.authUser?.role !== "RECEPTIONIST" || !req.authUser.sessionId) {
        return res.json({ success: true, message: "Logged out." });
    }

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const ended = await client.query<{ id: string }>(
            `UPDATE public.receptionist_sessions
                SET status = 'LOGGED_OUT',
                    logout_at = CURRENT_TIMESTAMP,
                    last_activity_at = CURRENT_TIMESTAMP
              WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE'
              RETURNING id`,
            [req.authUser.sessionId, req.authUser.id],
        );
        if (ended.rowCount) {
            await recordReceptionistActivity(client, {
                actor: {
                    id: req.authUser.id,
                    name: req.authUser.name ?? req.authUser.username,
                    username: req.authUser.username,
                    sessionId: req.authUser.sessionId,
                },
                activityType: "LOGOUT",
                actionResult: "SUCCESS",
            });
        }
        await client.query("COMMIT");
        return res.json({ success: true, message: "Logged out." });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("End receptionist session error:", error);
        return res.status(500).json({ success: false, message: "Unable to record receptionist logout." });
    } finally {
        client.release();
    }
});

router.post("/session/heartbeat", requireAuth, (req, res) => {
    return res.json({
        success: true,
        sessionId: req.authUser?.sessionId ?? null,
    });
});

export default router;