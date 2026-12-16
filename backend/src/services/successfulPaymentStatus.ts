import type { PoolClient } from "pg";
import { pool } from "../config/db.js";

type PaymentStatusDb = Pick<PoolClient, "query">;

export async function getSuccessfulPaymentStatus(
  db: PaymentStatusDb = pool
): Promise<string> {
  const result = await db.query(
    `
    SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE
      conname = 'payments_status_check'
      AND conrelid = 'payments'::regclass
    LIMIT 1
    `
  );

  if (result.rowCount === 0) {
    throw new Error("payments_status_check constraint was not found.");
  }

  const definition = String(result.rows[0].definition);
  const allowedStatuses = (definition.match(/'([^']+)'/g) || [])
    .map((value: string) => value.substring(1, value.length - 1));
  const successfulStatus = [
    "SUCCESS",
    "COMPLETED",
    "PAID",
    "RECEIVED",
  ].find((status) => allowedStatuses.includes(status));

  if (!successfulStatus) {
    throw new Error(
      `No successful payment status was found in payments_status_check. Allowed statuses: ${allowedStatuses.join(", ")}`
    );
  }

  return successfulStatus;
}
