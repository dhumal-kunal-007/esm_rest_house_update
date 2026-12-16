BEGIN;

CREATE TABLE IF NOT EXISTS public.receptionist_bed_holds (
    hold_id uuid NOT NULL,
    created_by uuid NOT NULL REFERENCES public.users(id),
    bed_id uuid NOT NULL REFERENCES public.beds(id) ON DELETE CASCADE,
    check_in_date date NOT NULL,
    check_out_date date NOT NULL,
    expires_at timestamptz NOT NULL,
    booking_id uuid REFERENCES public.bookings(id) ON DELETE CASCADE,
    PRIMARY KEY (hold_id, bed_id),
    CHECK (check_out_date > check_in_date)
);
CREATE INDEX IF NOT EXISTS receptionist_bed_holds_inventory
    ON public.receptionist_bed_holds (bed_id, check_in_date, check_out_date);
CREATE INDEX IF NOT EXISTS receptionist_bed_holds_expiry
    ON public.receptionist_bed_holds (expires_at);

COMMIT;
