import type { PoolClient } from "pg";
import { isRequestId } from "./receptionistBookingRequests.js";
import { effectiveRoomGenderRestriction, isRoomGenderAllowed } from "./roomGenderRestriction.js";

export class BedHoldConflict extends Error {
  constructor(message: string, public readonly bedIds: string[] = []) { super(message); }
}

type Selection = { bedId: string; roomId: string };

// The date conflict checks still apply. A tracked stay can leave the bed
// physically occupied while a non-overlapping reservation is made.
export const occupiedBedHasStay = `EXISTS (
  SELECT 1 FROM allotments a
  JOIN bookings k ON k.id = a.booking_id
  JOIN check_ins ci ON ci.allotment_id = a.id
  WHERE a.room_id = b.room_id AND (a.bed_id = b.id OR a.bed_id IS NULL)
    AND a.allotment_status = 'ALLOTTED'
    AND k.booking_status NOT IN ('CANCELLED', 'REJECTED', 'CHECKED_OUT')
    AND NOT EXISTS (SELECT 1 FROM check_outs co WHERE co.allotment_id = a.id)
)`;

export function canReserveDormitoryBed(status: string, hasOccupyingStay: boolean) {
  return ["AVAILABLE", "BOOKED"].includes(status.toUpperCase())
    || (status.toUpperCase() === "OCCUPIED" && hasOccupyingStay);
}

export function validBedSelections(value: unknown): value is Selection[] {
  if (!Array.isArray(value) || value.length > 30 ||
      !value.every(s => s && isRequestId(s.bedId) && isRequestId(s.roomId))) return false;
  return new Set(value.map(s => s.bedId.toLowerCase())).size === value.length;
}

// Call inside a transaction. Lock the same rooms as acceptance/allotment, in a
// stable order. Read conflicts *after* acquiring locks (new READ COMMITTED snapshot).
export async function syncBedHolds(
  client: PoolClient, userId: string, holdId: string, selections: Selection[],
  arrival: string, departure: string,
  commit?: { bookingId: string; requireHold: boolean; genders: string[] },
) {
  if (!validBedSelections(selections) || !isRequestId(holdId)) {
    throw new BedHoldConflict("Select a different bed for each guest.");
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 1))", [holdId]);
  const bedIds = selections.map(s => s.bedId.toLowerCase());
  const roomIds = selections.map(s => s.roomId.toLowerCase());
  if (bedIds.length) {
    await client.query("SELECT id FROM rooms WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [roomIds]);
    await client.query("SELECT id FROM beds WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [bedIds]);
    const { rows } = await client.query(
      `SELECT b.id, b.room_id, b.bed_status, r.gender_restriction, r.allowed_gender, c.category_name,
         ${occupiedBedHasStay} AS has_occupying_stay,
         EXISTS (
           SELECT 1 FROM receptionist_bed_holds h
           WHERE h.bed_id=b.id AND h.hold_id=$4 AND h.created_by=$5 AND h.booking_id IS NULL
             AND h.check_in_date=$2 AND h.check_out_date=$3 AND h.expires_at>clock_timestamp()
         ) AS mine,
         EXISTS (
           SELECT 1 FROM receptionist_bed_holds h
           WHERE h.bed_id=b.id AND h.expires_at>clock_timestamp()
             AND (h.hold_id<>$4 OR h.created_by<>$5 OR h.booking_id IS NOT NULL)
             AND h.check_in_date < GREATEST($3::date, $2::date + 1)
             AND GREATEST(h.check_out_date, h.check_in_date + 1) > $2::date
         ) AS held,
         (EXISTS (
           SELECT 1 FROM booking_acceptances ba JOIN bookings k ON k.id=ba.booking_id
           WHERE ba.room_id=r.id AND (ba.bed_id IS NULL OR ba.bed_id=b.id)
             AND ba.acceptance_status='ACCEPTED' AND k.approval_status<>'REJECTED'
             AND k.booking_status NOT IN ('CANCELLED','REJECTED','CHECKED_OUT')
             AND k.check_in_date < GREATEST($3::date, $2::date + 1)
             AND GREATEST(k.expected_check_out_date,k.check_in_date+1)>$2::date
         ) OR EXISTS (
           SELECT 1 FROM allotments a JOIN bookings k ON k.id=a.booking_id
           WHERE a.room_id=r.id AND (a.bed_id IS NULL OR a.bed_id=b.id)
             AND a.allotment_status='ALLOTTED' AND k.booking_status NOT IN ('CANCELLED','REJECTED','CHECKED_OUT')
             AND k.check_in_date < GREATEST($3::date, $2::date + 1)
             AND GREATEST(k.expected_check_out_date,k.check_in_date+1)>$2::date
         )) AS reserved
       FROM beds b JOIN rooms r ON r.id=b.room_id
       JOIN room_categories c ON c.id=r.category_id
       WHERE b.id=ANY($1::uuid[]) AND b.is_active AND r.is_active AND r.is_bookable
         AND NOT r.is_under_maintenance AND r.room_usage='GUEST'
         AND UPPER(c.category_name) IN ('DM','DORMITORY','HALL')
         AND EXISTS (SELECT 1 FROM room_permissions p WHERE p.room_id=r.id AND p.role_name='RECEPTIONIST' AND p.can_book)`,
      [bedIds, arrival, departure, holdId, userId],
    );
    const unavailable: string[] = [];
    const reasons = new Set<string>();
    bedIds.forEach((id, i) => {
      const bed = rows.find(b => b.id === id && b.room_id === roomIds[i]);
      let reason: string | undefined;
      if (!bed || !canReserveDormitoryBed(bed.bed_status, bed.has_occupying_stay)) {
        reason = "The bed is unavailable for booking.";
      } else if (bed.reserved) {
        reason = "The bed is reserved for an overlapping stay.";
      } else if (bed.held) {
        reason = "Another booking is holding the bed for the selected dates.";
      } else if (commit?.requireHold && !bed.mine) {
        reason = "The bed hold expired or the stay dates changed.";
      } else if (commit && (
        !isRoomGenderAllowed(effectiveRoomGenderRestriction(bed.category_name, bed.gender_restriction), commit.genders[i]) ||
        !isRoomGenderAllowed(bed.allowed_gender, commit.genders[i])
      )) {
        reason = "The guest does not match the dormitory's gender restriction.";
      }
      if (reason) {
        unavailable.push(id);
        reasons.add(reason);
      }
    });
    if (unavailable.length) {
      throw new BedHoldConflict(`${[...reasons].join(" ")} Please reselect the affected beds.`, unavailable);
    }
  }

  // A release or stale heartbeat cannot remove a booking's handoff to acceptance.
  await client.query(`DELETE FROM receptionist_bed_holds
    WHERE (hold_id=$1 AND created_by=$2 AND booking_id IS NULL) OR expires_at<=clock_timestamp()`, [holdId, userId]);
  if (bedIds.length) {
    await client.query(
      `INSERT INTO receptionist_bed_holds (hold_id,created_by,bed_id,check_in_date,check_out_date,expires_at,booking_id)
       SELECT $1,$2,id,$3,$4,clock_timestamp()+interval '2 minutes',$5 FROM unnest($6::uuid[]) AS ids(id)`,
      [holdId, userId, arrival, departure, commit?.bookingId ?? null, bedIds]
    );
  }
}

// All acceptance and allotment routes already lock the parent room first.
export async function competingHold(client: PoolClient, roomId: string, bedId: string | null, bookingId: string) {
  const result = await client.query(
    `SELECT 1 FROM receptionist_bed_holds h JOIN beds b ON b.id=h.bed_id
     JOIN bookings k ON k.id=$3
     WHERE b.room_id=$1 AND ($2::uuid IS NULL OR b.id=$2)
       AND h.booking_id IS DISTINCT FROM k.id AND h.expires_at>clock_timestamp()
       AND h.check_in_date < GREATEST(k.expected_check_out_date,k.check_in_date+1)
       AND GREATEST(h.check_out_date,h.check_in_date+1) > k.check_in_date LIMIT 1`, [roomId,bedId,bookingId]);
  return result.rows.length > 0;
}
