BEGIN;

ALTER TABLE public.delayed_checkout_rate_cards
    ADD COLUMN IF NOT EXISTS grace_period_minutes SMALLINT NOT NULL DEFAULT 20
        CHECK (grace_period_minutes BETWEEN 0 AND 1440);

COMMIT;
