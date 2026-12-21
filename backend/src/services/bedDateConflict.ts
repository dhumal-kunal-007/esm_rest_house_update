import { datesOverlap } from "./dateOverlap.js";
import { accommodationConflictPredicate } from "./accommodationType.js";

type DateValue = string | Date;

type ConflictRow = {
  booking_reference: string;
  check_in_date: DateValue;
  expected_check_out_date: DateValue;
  has_active_check_in: boolean;
};

type QueryResult<Row> = {
  rows: Row[];
};

type Queryable = {
  query: (
    text: string,
    values?: any[]
  ) => Promise<QueryResult<any>>;
};

export async function checkBedDateConflict(
  client: Queryable,
  bedId: string,
  bookingId: string,
  checkInDate: string,
  checkOutDate: string
): Promise<{
  conflict: boolean;
  bookingReference?: string;
  checkInDate?: DateValue;
  checkOutDate?: DateValue;
}> {
  const bedRoomResult = await client.query(
    `
    SELECT bed.room_id
    FROM rooms r
    INNER JOIN beds bed
      ON bed.room_id = r.id
    WHERE bed.id = $1
    FOR UPDATE OF r
    `,
    [bedId]
  );
  const roomId = bedRoomResult.rows[0]?.room_id as string | undefined;

  if (!roomId) {
    throw new Error("Selected bed was not found.");
  }

  const result = await client.query(
    `
    SELECT
      b.booking_reference,
      b.check_in_date,
      b.expected_check_out_date,
      EXISTS (
        SELECT 1
        FROM check_ins ci
        WHERE ci.allotment_id = a.id
          AND NOT EXISTS (
            SELECT 1 FROM check_outs co
            WHERE co.allotment_id = ci.allotment_id
          )
      ) AS has_active_check_in
    FROM allotments a
    INNER JOIN bookings b
      ON b.id = a.booking_id
    WHERE
      a.room_id = $3
      AND ${accommodationConflictPredicate("a.bed_id", "$1::uuid")}
      AND a.booking_id <> $2
      AND a.allotment_status = 'ALLOTTED'
      AND b.booking_status NOT IN (
        'CANCELLED',
        'REJECTED'
      )
    UNION ALL
    SELECT b.booking_reference, b.check_in_date, b.expected_check_out_date, FALSE
    FROM booking_acceptances ba JOIN bookings b ON b.id=ba.booking_id
    WHERE ba.room_id=$3 AND ${accommodationConflictPredicate("ba.bed_id", "$1::uuid")}
      AND ba.booking_id<>$2 AND ba.acceptance_status='ACCEPTED'
      AND b.approval_status<>'REJECTED' AND b.booking_status NOT IN ('CANCELLED','REJECTED','CHECKED_OUT')
    UNION ALL
    SELECT 'temporary hold', h.check_in_date, h.check_out_date, FALSE
    FROM receptionist_bed_holds h
    WHERE h.bed_id=$1 AND h.booking_id IS DISTINCT FROM $2 AND h.expires_at>clock_timestamp()
    ORDER BY check_in_date ASC
    `,
    [bedId, bookingId, roomId]
  );

  for (const row of result.rows as ConflictRow[]) {
    if (
      row.has_active_check_in ||
      datesOverlap(
        row.check_in_date,
        row.expected_check_out_date,
        checkInDate,
        checkOutDate
      )
    ) {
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
