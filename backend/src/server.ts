import "dotenv/config";

import allotmentRoutes from "./routes/allotmentRoutes.js";
import bookingRoutes from "./routes/bookingRoutes.js";
import roomRoutes from "./routes/roomRoutes.js";
import express from "express";
import cors from "cors";
import { pool } from "./config/db.js";
import authRoutes from "./routes/authRoutes.js";
import checkInRoutes from "./routes/checkInRoutes.js";
import checkOutRoutes from "./routes/checkOutRoutes.js";
import checkoutEmailRoutes from "./routes/checkoutEmailRoutes.js";
import { startCheckoutMailer } from "./services/checkoutEmailQueue.js";
import housekeepingRoutes from "./routes/housekeepingRoutes.js";
import { startHousekeepingExpiryScheduler } from "./services/roomHousekeeping.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import approvalRoutes from "./routes/approvalRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import lostAndFoundRoutes from "./routes/lostAndFoundRoutes.js";
import billRoutes from "./routes/billRoutes.js";
import acceptanceRoutes from "./routes/acceptanceRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import invoiceRoutes from "./routes/invoiceRoutes.js";
import refundRoutes from "./routes/refundRoutes.js";
import feedbackRoutes from "./routes/feedbackRoutes.js";
import bookingCancellationRoutes from "./routes/bookingCancellationRoutes.js";
import { requireAuth } from "./auth/authMiddleware.js";
import { captureReceptionistActivity } from "./auth/receptionistAuditMiddleware.js";
import { markInterruptedReceptionistSessions } from "./services/receptionistAudit.js";
import { startDailyReportScheduler } from "./services/dailyReport.js";
import addressRoutes from "./routes/addressRoutes.js";
import receptionistAuditRoutes from "./routes/receptionistAuditRoutes.js";
import creditMemoSettlementRoutes from "./routes/creditMemoSettlementRoutes.js";

const app = express();
const PORT = process.env.PORT ? Number(process.env.PORT) : 5000;
const HOST = process.env.HOST || "127.0.0.1";
const corsOrigins = process.env.CORS_ORIGIN
    ?.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

app.use(cors({
    origin: corsOrigins?.length ? corsOrigins : "*",
}));
app.use(express.json());
app.use("/api", captureReceptionistActivity);
app.use("/api/auth", authRoutes);

app.get("/api/health", async (_req, res) => {
    try {
        const result = await pool.query(
            "SELECT NOW() AS current_time, current_setting('TimeZone') AS database_timezone"
        );

        res.json({
            success: true,
            message: "ESM Rest House Backend is running",
            database: "PostgreSQL connected",
            databaseTime: result.rows[0].current_time,
            databaseTimeZone: result.rows[0].database_timezone,
        });
    } catch (error) {
        console.error(
            "Database connection error:",
            error
        );

        res.status(500).json({
            success: false,
            message:
                "Backend is running, but PostgreSQL connection failed",
        });
    }
});

app.use("/api", requireAuth);
app.use("/api/receptionist-audit", receptionistAuditRoutes);
app.use("/api/address", addressRoutes);
app.use("/api/acceptances", acceptanceRoutes);
app.use("/api/rooms", roomRoutes);
app.use("/api/allotments", allotmentRoutes);
app.use("/api/bookings", bookingRoutes);
app.use("/api/check-ins", checkInRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/check-outs", checkOutRoutes);
app.use("/api/checkout-email", checkoutEmailRoutes);
app.use("/api/housekeeping", housekeepingRoutes);
app.use("/api/bills", billRoutes);
app.use("/api/approvals", approvalRoutes);
app.use("/api/invoices", invoiceRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/credit-memo-settlements", creditMemoSettlementRoutes);
app.use("/api/refunds", refundRoutes);
app.use("/api/users", userRoutes);
app.use(
  "/api/feedback-notifications",
  feedbackRoutes
);
app.use(
  "/api/booking-cancellations",
  bookingCancellationRoutes
);
app.use(
  "/api/lost-and-found",
  lostAndFoundRoutes
);

app.listen(PORT, HOST, () => {
    console.log(
        `ESM Rest House Backend running on port ${PORT}`
    );
    const interruptStaleSessions = async () => {
        try {
            await markInterruptedReceptionistSessions(pool);
        } catch (error) {
            console.error("Failed to mark interrupted receptionist sessions:", error);
        }
    };
    void interruptStaleSessions();
    const receptionistSessionMonitor = setInterval(() => {
        void interruptStaleSessions();
    }, 60_000);
    receptionistSessionMonitor.unref();
    startDailyReportScheduler();
    startCheckoutMailer();
    startHousekeepingExpiryScheduler();
});
