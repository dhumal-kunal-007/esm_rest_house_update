BEGIN;

-- Existing cancellations retain their original amounts. Their historic rate and
-- rule cannot be inferred safely, so new snapshot fields are nullable.
ALTER TABLE public.booking_cancellations
    ADD COLUMN IF NOT EXISTS scheduled_check_in_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS booking_person_name TEXT,
    ADD COLUMN IF NOT EXISTS room_details TEXT,
    ADD COLUMN IF NOT EXISTS total_amount NUMERIC(12, 2) CHECK (total_amount >= 0),
    ADD COLUMN IF NOT EXISTS one_day_charge NUMERIC(12, 2) CHECK (one_day_charge >= 0),
    ADD COLUMN IF NOT EXISTS rule_code TEXT,
    ADD COLUMN IF NOT EXISTS cancellation_rule TEXT,
    ADD COLUMN IF NOT EXISTS payment_ids UUID[],
    ADD COLUMN IF NOT EXISTS refund_id UUID REFERENCES public.refunds(id);

ALTER TABLE public.booking_cancellations
    DROP CONSTRAINT IF EXISTS booking_cancellations_refund_status_check;
ALTER TABLE public.booking_cancellations
    ADD CONSTRAINT booking_cancellations_refund_status_check
    CHECK (refund_status IN ('PENDING', 'PROCESSED', 'FAILED', 'NOT_REQUIRED'));

CREATE UNIQUE INDEX IF NOT EXISTS booking_cancellations_refund_id_idx
    ON public.booking_cancellations(refund_id) WHERE refund_id IS NOT NULL;

COMMIT;
