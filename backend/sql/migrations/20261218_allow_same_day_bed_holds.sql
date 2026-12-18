BEGIN;

DO $$
DECLARE
    strict_date_constraint TEXT;
BEGIN
    SELECT conname
      INTO strict_date_constraint
      FROM pg_constraint
     WHERE conrelid = 'public.receptionist_bed_holds'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%check_out_date > check_in_date%';

    IF strict_date_constraint IS NOT NULL THEN
        EXECUTE format(
            'ALTER TABLE public.receptionist_bed_holds DROP CONSTRAINT %I',
            strict_date_constraint
        );
    END IF;
END
$$;

ALTER TABLE public.receptionist_bed_holds
    DROP CONSTRAINT IF EXISTS receptionist_bed_holds_same_day_check;
ALTER TABLE public.receptionist_bed_holds
    ADD CONSTRAINT receptionist_bed_holds_same_day_check
    CHECK (check_out_date >= check_in_date);

COMMIT;
