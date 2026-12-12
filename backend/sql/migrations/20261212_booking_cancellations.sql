BEGIN;

CREATE TABLE IF NOT EXISTS public.booking_cancellations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id UUID NOT NULL UNIQUE REFERENCES public.bookings(id) ON DELETE CASCADE,
    payment_id UUID REFERENCES public.payments(id),
    cancellation_reason TEXT NOT NULL,
    amount_paid NUMERIC(12, 2) NOT NULL CHECK (amount_paid >= 0),
    cancellation_charge NUMERIC(12, 2) NOT NULL CHECK (cancellation_charge >= 0),
    refund_amount NUMERIC(12, 2) NOT NULL CHECK (refund_amount >= 0),
    refund_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (refund_status IN ('PENDING', 'PROCESSED', 'FAILED')),
    application_document_name TEXT,
    application_document_type TEXT,
    application_document_encrypted BYTEA,
    application_document_iv BYTEA,
    application_document_auth_tag BYTEA,
    passbook_document_name TEXT,
    passbook_document_type TEXT,
    passbook_document_encrypted BYTEA,
    passbook_document_iv BYTEA,
    passbook_document_auth_tag BYTEA,
    bank_details_encrypted BYTEA,
    bank_details_iv BYTEA,
    bank_details_auth_tag BYTEA,
    cancelled_by UUID NOT NULL REFERENCES public.users(id),
    cancelled_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS booking_cancellations_refund_status_idx
    ON public.booking_cancellations(refund_status);

COMMIT;
