BEGIN;

CREATE SEQUENCE IF NOT EXISTS public.credit_memo_settlement_receipt_seq;

CREATE TABLE IF NOT EXISTS public.credit_memo_settlements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id UUID NOT NULL UNIQUE REFERENCES public.bookings(id),
    credit_memo_reference TEXT NOT NULL UNIQUE,
    original_amount NUMERIC(12, 2) NOT NULL CHECK (original_amount > 0),
    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'PARTIALLY_PAID', 'SETTLED')),
    created_by UUID NOT NULL REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (id, booking_id)
);

CREATE TABLE IF NOT EXISTS public.credit_memo_settlement_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    settlement_id UUID NOT NULL,
    booking_id UUID NOT NULL REFERENCES public.bookings(id),
    payment_date DATE NOT NULL,
    payment_mode TEXT NOT NULL CHECK (payment_mode IN ('CASH', 'UPI', 'CHEQUE')),
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    receipt_number TEXT NOT NULL UNIQUE,
    transaction_reference TEXT,
    idempotency_key UUID NOT NULL UNIQUE,
    created_by UUID NOT NULL REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (settlement_id, booking_id)
        REFERENCES public.credit_memo_settlements(id, booking_id),
    CHECK (payment_mode = 'CASH' OR NULLIF(BTRIM(transaction_reference), '') IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS credit_memo_settlement_transactions_booking_date_idx
    ON public.credit_memo_settlement_transactions (booking_id, payment_date);

CREATE INDEX IF NOT EXISTS credit_memo_settlement_transactions_history_idx
    ON public.credit_memo_settlement_transactions (settlement_id, payment_date, created_at);

COMMIT;
