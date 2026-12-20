import type { NextFunction, Request, RequestHandler, Response } from "express";
import { pool } from "../config/db.js";
import {
  diffBookingAuditSnapshots,
  getActivityType,
  getBookingAuditSnapshot,
  isAuditUuid,
  recordReceptionistActivity,
  sanitizeActivityDetails,
  type BookingAuditSnapshot,
} from "../services/receptionistAudit.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseRequestPayload = (body: unknown): Record<string, unknown> => {
  if (!isRecord(body)) return {};
  if (typeof body.payload === "string") {
    try {
      const parsed: unknown = JSON.parse(body.payload);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return body;
};

const extractBookingIdentity = (
  body: Record<string, unknown>,
  responseBody: unknown,
): { id: string | null; reference: string | null } => {
  const candidates: unknown[] = [body];
  if (isRecord(responseBody)) candidates.push(responseBody);
  while (candidates.length) {
    const candidate = candidates.shift();
    if (!isRecord(candidate)) continue;
    const id = typeof candidate.booking_id === "string"
      ? candidate.booking_id
      : (typeof candidate.booking_reference === "string" && typeof candidate.id === "string"
        ? candidate.id
        : null);
    const reference = typeof candidate.booking_reference === "string"
      ? candidate.booking_reference
      : null;
    if (id || reference) {
      return {
        id: isAuditUuid(id) ? id : null,
        reference,
      };
    }
    for (const key of ["booking", "data", "result"]) {
      if (isRecord(candidate[key])) candidates.push(candidate[key]);
    }
  }
  return { id: null, reference: null };
};

const extractTransactionId = (
  activityType: string,
  body: Record<string, unknown>,
  responseBody: unknown,
): string | null => {
  const keys = activityType.includes("REFUND")
    ? ["refund_id", "id"]
    : activityType.includes("PAYMENT")
      ? ["payment_id", "id"]
      : activityType.includes("INVOICE")
        ? ["invoice_id", "id"]
        : ["transaction_id", "id"];
  for (const record of [body, ...(isRecord(responseBody) ? [responseBody] : [])]) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.length <= 120) return value;
    }
  }
  return null;
};

const getBookingIdFromPath = (path: string): string | null => {
  const match = path.match(/^\/api\/bookings\/([0-9a-f-]{36})(?:\/|$)/i);
  return match && isAuditUuid(match[1]) ? match[1] : null;
};

export const captureReceptionistActivity: RequestHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const method = req.method.toUpperCase();
  const path = req.originalUrl.split("?")[0];
  const normalizedPath = path.toLowerCase();
  const writeRequest = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
  const isLogin = normalizedPath === "/api/auth/login";
  const isAuthRoute = normalizedPath.startsWith("/api/auth/");
  const isAuditEndpoint = normalizedPath.startsWith("/api/receptionist-audit");
  const isHeartbeat = normalizedPath === "/api/auth/session/heartbeat";
  if (!writeRequest || isLogin || isHeartbeat || isAuditEndpoint) {
    next();
    return;
  }

  const activityType = getActivityType(method, path);
  const requestBody = () => parseRequestPayload(req.body);
  const initialBody = requestBody();
  const requestedBookingId =
    (typeof initialBody.booking_id === "string" && isAuditUuid(initialBody.booking_id)
      ? initialBody.booking_id
      : null) ?? getBookingIdFromPath(path);
  let before: BookingAuditSnapshot | null = null;
  if (method === "PUT" || method === "PATCH") {
    if (requestedBookingId) {
      try {
        before = await getBookingAuditSnapshot(pool, requestedBookingId);
      } catch (error) {
        console.error("Could not capture booking audit before-state:", error);
      }
    }
  }

  let responseBody: unknown;
  const originalJson = res.json.bind(res);
  res.json = ((...args: Parameters<Response["json"]>) => {
    responseBody = args[0];
    return originalJson(...args);
  }) as Response["json"];

  res.once("finish", () => {
    const actor = req.authUser;
    const securityFailure = res.statusCode === 401 || res.statusCode === 403;
    if (isAuthRoute && !securityFailure) return;
    if (!securityFailure && actor?.role !== "RECEPTIONIST") return;
    const details = sanitizeActivityDetails(requestBody(), res.statusCode);
    const identity = extractBookingIdentity(requestBody(), responseBody);
    const bookingId = identity.id ?? requestedBookingId;
    const result = res.statusCode >= 400 ? "FAILED" : "SUCCESS";
    const finalActivityType = securityFailure && !actor
      ? "UNAUTHORIZED_ACCESS_ATTEMPT"
      : activityType;
    const finish = async () => {
      if (before && bookingId && result === "SUCCESS") {
        const after = await getBookingAuditSnapshot(pool, bookingId);
        const changes = diffBookingAuditSnapshots(before, after);
        if (Object.keys(changes).length) details.before_after = changes;
      }
      await recordReceptionistActivity(pool, {
        actor: {
          id: actor?.id ?? null,
          name: actor?.name ?? "Unidentified login attempt",
          username: actor?.username ?? null,
          sessionId: actor?.sessionId ?? null,
        },
        activityType: finalActivityType,
        actionResult: result,
        bookingId,
        bookingReference: identity.reference,
        relatedTransactionId: extractTransactionId(activityType, requestBody(), responseBody),
        details,
      });
    };
    void finish().catch((error: unknown) => {
      console.error("Failed to persist receptionist activity audit record:", error);
    });
  });
  next();
};
