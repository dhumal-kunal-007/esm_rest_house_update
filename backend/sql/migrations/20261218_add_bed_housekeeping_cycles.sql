BEGIN;

CREATE TABLE IF NOT EXISTS public.bed_housekeeping_cycles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    bed_id uuid NOT NULL REFERENCES public.beds(id) ON DELETE RESTRICT,
    state text NOT NULL CHECK (state IN ('CLEANING', 'COMPLETED')),
    assigned_at timestamptz NOT NULL,
    auto_available_at timestamptz NOT NULL,
    completed_at timestamptz,
    completion_type text CHECK (completion_type IN ('MANUAL', 'AUTOMATIC')),
    assigned_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (auto_available_at = assigned_at + INTERVAL '2 hours'),
    CHECK (
        (state = 'CLEANING' AND completed_at IS NULL AND completion_type IS NULL)
        OR
        (state = 'COMPLETED' AND completed_at IS NOT NULL AND completion_type IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS bed_housekeeping_one_active_bed_idx
    ON public.bed_housekeeping_cycles(bed_id)
    WHERE state = 'CLEANING';

CREATE INDEX IF NOT EXISTS bed_housekeeping_expiry_idx
    ON public.bed_housekeeping_cycles(auto_available_at)
    WHERE state = 'CLEANING';

COMMIT;
