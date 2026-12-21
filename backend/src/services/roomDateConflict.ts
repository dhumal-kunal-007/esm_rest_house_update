import type { PoolClient } from "pg";
import { datesOverlap } from "./dateOverlap.js";
import { competingHold } from "./dormitoryHolds.js";

type ConflictRow = {
  booking_reference: string;
  check_in_date: string | Date;
  expected_check_out_date: string | Date;
};

export async function checkRoomDateConflict(
  client: PoolClient,
  roomId: string,
  bookingId: string,
  checkInDate: string,
  checkOutDate: string,
): Promise<{
  conflict: boolean;
  bookingReference?: string;
  checkInDate?: string | Date;
  checkOutDate?: string | Date;
}> {
  await client.query(
    "SELECT id FROM rooms WHERE id = $1 FOR UPDATE",
    [roomId],
  );

  if (await competingHold(client, roomId, null, bookingId)) {
    throw new Error("Another booking is holding a bed in this room for the selected dates.");
  }

  const { rows } = await client.query<ConflictRow>(
    `
    SELECT
      b.booking_reference,
      b.check_in_date,
      b.expected_check_out_date
    FROM allotments a
    INNER JOIN bookings b ON b.id = a.booking_id
    WHERE a.room_id = $1
      AND a.booking_id <> $2
      AND a.allotment_status = 'ALLOTTED'
      AND b.booking_status NOT IN ('CANCELLED', 'REJECTED', 'CHECKED_OUT')
      AND NOT EXISTS (
        SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id
      )

    UNION ALL

    SELECT
      b.booking_reference,
      b.check_in_date,
      b.expected_check_out_date
    FROM booking_acceptances ba
    INNER JOIN bookings b ON b.id = ba.booking_id
    WHERE ba.room_id = $1
      AND ba.booking_id <> $2
      AND ba.acceptance_status = 'ACCEPTED'
      AND b.approval_status <> 'REJECTED'
      AND b.booking_status NOT IN ('CANCELLED', 'REJECTED', 'CHECKED_OUT')

    ORDER BY check_in_date ASC
    `,
    [roomId, bookingId],
  );

  for (const row of rows) {
    if (datesOverlap(
      row.check_in_date,
      row.expected_check_out_date,
      checkInDate,
      checkOutDate,
    )) {
      return {
        conflict: true,
        bookingReference: row.booking_reference,
        checkInDate: row.check_in_date,
        checkOutDate: row.expected_check_out_date,
      };
    }
  }

  return { conflict: false };
}
