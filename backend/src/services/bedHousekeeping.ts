import type { PoolClient } from "pg";
import { pool } from "../config/db.js";

type HousekeepingDb = Pick<PoolClient, "query">;

export const isBedHousekeepingCategory = (categoryName: string): boolean => {
  const category = categoryName.trim().toUpperCase().replace(/[\s-]+/g, "_");
  return category.includes("DORMITORY") || category.includes("HALL") ||
    /^(DM|MALE_DM|FEMALE_DM)(_|$)/.test(category);
};

export const isBedAwaitingHousekeeping = (status: string): boolean =>
  status.trim().toUpperCase().replaceAll(" ", "_") === "NEEDS_CLEANING";

export async function completeExpiredBedHousekeepingCycles(
  db: HousekeepingDb = pool,
): Promise<string[]> {
  const result = await db.query<{ bed_id: string }>(
    `
    WITH expired AS (
      UPDATE bed_housekeeping_cycles
      SET state = 'COMPLETED',
          completed_at = auto_available_at,
          completion_type = 'AUTOMATIC',
          updated_at = CURRENT_TIMESTAMP
      WHERE state = 'CLEANING'
        AND auto_available_at <= CURRENT_TIMESTAMP
      RETURNING bed_id
    )
    UPDATE beds bed
    SET bed_status = CASE
      WHEN EXISTS (
        SELECT 1
        FROM allotments allotment
        WHERE allotment.room_id = bed.room_id
          AND (allotment.bed_id = bed.id OR allotment.bed_id IS NULL)
          AND allotment.allotment_status = 'ALLOTTED'
          AND EXISTS (
            SELECT 1
            FROM check_ins checkin
            WHERE checkin.allotment_id = allotment.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM check_outs checkout
            WHERE checkout.allotment_id = allotment.id
          )
      ) THEN 'OCCUPIED'
      WHEN EXISTS (
        SELECT 1
        FROM allotments allotment
        WHERE allotment.room_id = bed.room_id
          AND (allotment.bed_id = bed.id OR allotment.bed_id IS NULL)
          AND allotment.allotment_status = 'ALLOTTED'
          AND NOT EXISTS (
            SELECT 1
            FROM check_outs checkout
            WHERE checkout.allotment_id = allotment.id
          )
      ) THEN 'BOOKED'
      ELSE 'AVAILABLE'
    END
    FROM expired
    WHERE bed.id = expired.bed_id
      AND bed.bed_status = 'CLEANING'
    RETURNING bed.id AS bed_id
    `,
  );
  return result.rows.map((row) => row.bed_id);
}
