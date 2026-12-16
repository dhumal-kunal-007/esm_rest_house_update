import type { PoolClient } from "pg";

// A different stay can cover the same room or bed on another date.
// A guest who is still checked in takes precedence over a reservation.
const remainingUsage = `
  WITH stays AS (
    SELECT a.room_id, a.bed_id, ci.id IS NOT NULL AS occupied
    FROM allotments a
    LEFT JOIN check_ins ci ON ci.allotment_id = a.id
    LEFT JOIN check_outs co ON co.allotment_id = a.id
    WHERE a.room_id = ANY($1::uuid[])
      AND (a.allotment_status = 'ALLOTTED' OR ci.id IS NOT NULL)
      AND co.id IS NULL
  ), cleaning AS (
    SELECT cycle.room_id, NULL::uuid AS bed_id, cycle.state AS cleaning_state
    FROM room_housekeeping_cycles cycle
    WHERE cycle.room_id = ANY($1::uuid[])
      AND cycle.state IN ('PENDING_ASSIGNMENT', 'CLEANING')
      AND (cycle.state = 'PENDING_ASSIGNMENT' OR cycle.auto_available_at > CURRENT_TIMESTAMP)
  )
`;

// Called inside the cancellation transaction with the booking already locked.
export async function releaseCancelledBooking(
  client: PoolClient,
  bookingId: string,
  cancelledAt: Date
): Promise<void> {
  await client.query(
    `UPDATE booking_acceptances SET acceptance_status = 'REJECTED'
     WHERE booking_id = $1 AND acceptance_status <> 'REJECTED'`,
    [bookingId]
  );
  const { rows } = await client.query<{ room_id: string; bed_id: string | null }>(
    `UPDATE allotments SET allotment_status = 'RELEASED', released_at = $2
     WHERE booking_id = $1 AND allotment_status = 'ALLOTTED'
     RETURNING room_id, bed_id`,
    [bookingId, cancelledAt]
  );
  if (!rows.length) return;

  const roomIds = [...new Set(rows.map(row => row.room_id))];
  const wholeRooms = rows.filter(row => row.bed_id === null).map(row => row.room_id);
  const beds = rows.flatMap(row => row.bed_id ? [row.bed_id] : []);

  // Serialize other changes to shared dormitories before taking a new occupancy snapshot.
  await client.query(
    "SELECT id FROM rooms WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
    [roomIds]
  );

  await client.query(
    `${remainingUsage}
     UPDATE beds b SET bed_status = CASE
       WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = b.room_id
         AND (s.bed_id IS NULL OR s.bed_id = b.id) AND s.occupied) THEN 'OCCUPIED'
       WHEN EXISTS (SELECT 1 FROM cleaning c WHERE c.room_id = b.room_id
         AND (c.bed_id IS NULL OR c.bed_id = b.id) AND c.cleaning_state = 'CLEANING') THEN 'CLEANING'
       WHEN EXISTS (SELECT 1 FROM cleaning c WHERE c.room_id = b.room_id
         AND (c.bed_id IS NULL OR c.bed_id = b.id)) THEN 'NEEDS_CLEANING'
       WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = b.room_id
         AND (s.bed_id IS NULL OR s.bed_id = b.id)) THEN 'BOOKED'
       ELSE 'AVAILABLE'
     END
     FROM rooms r
     WHERE r.id = b.room_id AND r.is_active AND r.room_usage = 'GUEST'
       AND NOT r.is_under_maintenance AND r.room_status <> 'STORE'
       AND (b.room_id = ANY($2::uuid[]) OR b.id = ANY($3::uuid[]))
       AND b.is_active AND b.bed_status IN ('BOOKED', 'OCCUPIED', 'RESERVED')`,
    [roomIds, wholeRooms, beds]
  );

  await client.query(
    `${remainingUsage}
     UPDATE rooms r SET room_status = CASE
       WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = r.id AND s.occupied) THEN 'OCCUPIED'
       WHEN EXISTS (SELECT 1 FROM cleaning c WHERE c.room_id = r.id AND c.cleaning_state = 'CLEANING') THEN 'CLEANING'
       WHEN EXISTS (SELECT 1 FROM cleaning c WHERE c.room_id = r.id) THEN 'NEEDS_CLEANING'
       WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = r.id AND s.bed_id IS NULL) THEN 'BOOKED'
       WHEN EXISTS (SELECT 1 FROM stays s WHERE s.room_id = r.id)
         AND NOT EXISTS (SELECT 1 FROM beds b WHERE b.room_id = r.id
           AND b.is_active AND b.bed_status = 'AVAILABLE') THEN 'BOOKED'
       ELSE 'AVAILABLE'
     END, updated_at = CURRENT_TIMESTAMP
     WHERE r.id = ANY($1::uuid[]) AND r.is_active AND r.room_usage = 'GUEST'
       AND NOT r.is_under_maintenance AND r.room_status IN ('BOOKED', 'OCCUPIED', 'RESERVED')`,
    [roomIds]
  );
}
