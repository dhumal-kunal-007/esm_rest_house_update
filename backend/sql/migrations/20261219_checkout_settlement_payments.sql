BEGIN;

CREATE TABLE IF NOT EXISTS public.checkout_settlement_payments (
    idempotency_key UUID PRIMARY KEY,
    booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('ROOM', 'ALLOTMENT')),
    scope_id UUID NOT NULL,
    payment_id UUID NOT NULL UNIQUE REFERENCES public.payments(id),
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS checkout_settlement_payments_booking_idx
    ON public.checkout_settlement_payments (booking_id);

COMMIT;
