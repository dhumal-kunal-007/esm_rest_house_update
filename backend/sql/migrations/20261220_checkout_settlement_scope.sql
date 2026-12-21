BEGIN;

ALTER TABLE public.checkout_settlement_payments
    ADD COLUMN IF NOT EXISTS room_id UUID REFERENCES public.rooms(id),
    ADD COLUMN IF NOT EXISTS bed_id UUID REFERENCES public.beds(id),
    ADD COLUMN IF NOT EXISTS charge_type TEXT NOT NULL DEFAULT 'LATE_CHECKOUT'
        CHECK (charge_type IN ('LATE_CHECKOUT', 'OTHER_APPROVED'));

COMMIT;
