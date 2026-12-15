BEGIN;

CREATE TABLE IF NOT EXISTS public.booking_reference_counters (
    financial_year_start INTEGER PRIMARY KEY,
    last_number BIGINT NOT NULL CHECK (last_number > 0)
);

ALTER TABLE public.booking_invoices DROP CONSTRAINT IF EXISTS booking_invoices_number_unique;
ALTER TABLE public.refund_memos DROP CONSTRAINT IF EXISTS refund_memos_number_unique;
CREATE UNIQUE INDEX IF NOT EXISTS booking_invoices_legacy_number_unique
    ON public.booking_invoices (invoice_number) WHERE invoice_number !~ '^ESM-[0-9]{12,}$';
CREATE UNIQUE INDEX IF NOT EXISTS refund_memos_legacy_number_unique
    ON public.refund_memos (memo_number) WHERE memo_number !~ '^ESM-[0-9]{12,}$';

ALTER TABLE public.bills DROP CONSTRAINT IF EXISTS bills_number_format_check;
ALTER TABLE public.bills ALTER COLUMN bill_number TYPE VARCHAR(50);
ALTER TABLE public.bills ADD CONSTRAINT bills_number_format_check
    CHECK (bill_number ~ '^([0-9]{8}|ESM-[0-9]{12,})$');

CREATE OR REPLACE FUNCTION public.assign_confirmed_booking_reference()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    fy_start INTEGER;
    sequence_number TEXT;
BEGIN
    IF NEW.booking_status <> 'ALLOTTED' OR OLD.booking_reference NOT LIKE 'DRAFT-%' THEN
        RETURN NEW;
    END IF;

    fy_start := EXTRACT(YEAR FROM OLD.booking_date - INTERVAL '3 months')::INTEGER;
    INSERT INTO public.booking_reference_counters (financial_year_start, last_number)
    VALUES (fy_start, 1)
    ON CONFLICT (financial_year_start) DO UPDATE
        SET last_number = booking_reference_counters.last_number + 1
    RETURNING last_number::TEXT INTO sequence_number;

    NEW.booking_reference := 'ESM-' || TO_CHAR(OLD.booking_date, 'YYYYMMDD') ||
        LPAD(sequence_number, GREATEST(4, LENGTH(sequence_number)), '0');

    UPDATE public.booking_invoices SET invoice_number = NEW.booking_reference WHERE booking_id = OLD.id;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS finalize_booking_reference ON public.bookings;
CREATE TRIGGER finalize_booking_reference BEFORE UPDATE OF booking_status ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.assign_confirmed_booking_reference();

COMMIT;
