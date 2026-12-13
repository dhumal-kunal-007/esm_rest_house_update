BEGIN;

CREATE TABLE IF NOT EXISTS public.checkout_email_settings (
    id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    enabled boolean NOT NULL DEFAULT false,
    sender_name varchar(80) NOT NULL DEFAULT 'ESM Rest House',
    sender_email text NOT NULL DEFAULT '',
    password_cipher bytea,
    password_iv bytea,
    password_tag bytea,
    attach_bill boolean NOT NULL DEFAULT false,
    connection_status text NOT NULL DEFAULT 'NOT_CONFIGURED'
        CHECK (connection_status IN ('VERIFIED','FAILED','NOT_CONFIGURED')),
    verified_at timestamptz,
    updated_by uuid REFERENCES public.users(id),
    revision uuid NOT NULL DEFAULT gen_random_uuid(),
    CHECK (NOT enabled OR (sender_email <> '' AND password_cipher IS NOT NULL
                           AND password_iv IS NOT NULL AND password_tag IS NOT NULL))
);
INSERT INTO public.checkout_email_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

-- A booking can have multiple check-outs but only one notification.
CREATE TABLE IF NOT EXISTS public.checkout_email_queue (
    booking_id uuid PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('PENDING','SENT','FAILED','SKIPPED')),
    attach_bill boolean NOT NULL,
    bill_id uuid REFERENCES public.bills(id),
    bill_pdf_encrypted bytea,
    bill_pdf_iv bytea,
    bill_pdf_auth_tag bytea,
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    locked_at timestamptz,
    delivery_uncertain boolean NOT NULL DEFAULT false,
    last_error text,
    sent_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS checkout_email_pending_idx
    ON public.checkout_email_queue(next_attempt_at) WHERE status = 'PENDING';

COMMIT;
