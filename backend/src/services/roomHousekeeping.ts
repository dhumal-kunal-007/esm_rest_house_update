import type { PoolClient } from "pg";
import { pool } from "../config/db.js";
import { completeExpiredBedHousekeepingCycles } from "./bedHousekeeping.js";

type HousekeepingDb = Pick<PoolClient, "query">;

export interface RoomHousekeepingCycle {
  id: string;
  room_id: string;
  booking_id: string;
  checkout_id: string;
  state: "PENDING_ASSIGNMENT" | "CLEANING" | "COMPLETED";
  assigned_at: string | null;
  auto_available_at: string | null;
  completed_at: string | null;
  completion_type: "MANUAL" | "AUTOMATIC" | null;
}

export const isHousekeepingApplicableCategory = (categoryName: string): boolean => {
  const category = categoryName.trim().toUpperCase().replace(/[\s-]+/g, "_");
  return !category.includes("DORMITORY") &&
    !category.includes("HALL") &&
    !/^(DM|MALE_DM|FEMALE_DM)(_|$)/.test(category);
};

export async function hasHousekeepingDateConflict(
  db: HousekeepingDb,
  roomId: string,
  checkInDate: string,
  checkInTime: string,
  timeZone: string,
): Promise<boolean> {
  const result = await db.query<{ conflicts: boolean }>(
    `
    SELECT EXISTS (
      SELECT 1
      FROM room_housekeeping_cycles cycle
      WHERE cycle.room_id = $1
        AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
        AND (
          cycle.state = 'PENDING_ASSIGNMENT'
          OR cycle.auto_available_at > (
            ($2::date::text || ' ' || $3::text)::timestamp AT TIME ZONE $4::text
          )
        )
    ) AS conflicts
    `,
    [roomId, checkInDate, checkInTime, timeZone],
  );
  return result.rows[0].conflicts;
}

export async function completeExpiredHousekeepingCycles(
  db: HousekeepingDb = pool,
  roomIds?: string[],
): Promise<string[]> {
  if (roomIds && roomIds.length === 0) return [];

  const result = await db.query<{ room_id: string }>(
    `
    UPDATE room_housekeeping_cycles
    SET state = 'COMPLETED',
        completed_at = auto_available_at,
        completion_type = 'AUTOMATIC',
        updated_at = CURRENT_TIMESTAMP
    WHERE state = 'CLEANING'
      AND auto_available_at <= CURRENT_TIMESTAMP
      ${roomIds ? "AND room_id = ANY($1::uuid[])" : ""}
    RETURNING room_id
    `,
    roomIds ? [roomIds] : [],
  );
  return result.rows.map((row) => row.room_id);
}

let expiryTimer: NodeJS.Timeout | null = null;

export function startHousekeepingExpiryScheduler(): void {
  if (expiryTimer) return;

  const run = async () => {
    try {
      await completeExpiredHousekeepingCycles();
      await completeExpiredBedHousekeepingCycles();
    } catch (error) {
      console.error("Housekeeping expiry update failed:", error);
    } finally {
      expiryTimer = setTimeout(() => void run(), 15_000);
      expiryTimer.unref();
    }
  };

  void run();
}
