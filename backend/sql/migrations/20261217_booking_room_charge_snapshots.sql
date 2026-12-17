BEGIN;

CREATE TABLE IF NOT EXISTS public.booking_room_charge_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
    room_id UUID NOT NULL REFERENCES public.rooms(id),
    bed_id UUID REFERENCES public.beds(id),
    daily_rate NUMERIC(12, 2) NOT NULL CHECK (daily_rate > 0),
    stay_amount NUMERIC(12, 2) NOT NULL CHECK (stay_amount > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS booking_room_charge_snapshots_booking_idx
    ON public.booking_room_charge_snapshots (booking_id, room_id);

CREATE UNIQUE INDEX IF NOT EXISTS booking_room_charge_snapshots_room_unit_idx
    ON public.booking_room_charge_snapshots (booking_id, room_id)
    WHERE bed_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS booking_room_charge_snapshots_bed_unit_idx
    ON public.booking_room_charge_snapshots (booking_id, bed_id)
    WHERE bed_id IS NOT NULL;

COMMIT;
