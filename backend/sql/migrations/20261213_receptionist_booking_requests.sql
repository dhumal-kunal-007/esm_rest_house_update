BEGIN;

CREATE TABLE IF NOT EXISTS public.receptionist_booking_requests (
    request_key UUID PRIMARY KEY,
    booking_id UUID UNIQUE REFERENCES public.bookings(id) ON DELETE SET NULL,
    created_by UUID NOT NULL,
    intent JSONB NOT NULL,
    guest_ids UUID[] NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS public.receptionist_booking_steps (
    request_key UUID NOT NULL REFERENCES public.receptionist_booking_requests(request_key),
    step TEXT NOT NULL,
    PRIMARY KEY (request_key, step)
);

COMMIT;
