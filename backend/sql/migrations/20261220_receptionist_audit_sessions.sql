BEGIN;

CREATE TABLE IF NOT EXISTS public.receptionist_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    login_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    logout_at TIMESTAMPTZ,
    interrupted_at TIMESTAMPTZ,
    last_activity_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'LOGGED_OUT', 'INTERRUPTED')),
    CONSTRAINT receptionist_sessions_end_state_check CHECK (
        (status = 'ACTIVE' AND logout_at IS NULL AND interrupted_at IS NULL) OR
        (status = 'LOGGED_OUT' AND logout_at IS NOT NULL AND interrupted_at IS NULL) OR
        (status = 'INTERRUPTED' AND logout_at IS NULL AND interrupted_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS receptionist_sessions_one_active_user_idx
    ON public.receptionist_sessions(user_id)
    WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS receptionist_sessions_user_login_idx
    ON public.receptionist_sessions(user_id, login_at DESC);
CREATE INDEX IF NOT EXISTS receptionist_sessions_status_activity_idx
    ON public.receptionist_sessions(status, last_activity_at);

CREATE TABLE IF NOT EXISTS public.receptionist_activity_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    receptionist_name TEXT NOT NULL,
    receptionist_username TEXT,
    session_id UUID REFERENCES public.receptionist_sessions(id) ON DELETE RESTRICT,
    booking_id UUID REFERENCES public.bookings(id) ON DELETE SET NULL,
    booking_reference TEXT,
    activity_type TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    action_result TEXT NOT NULL CHECK (action_result IN ('SUCCESS', 'FAILED')),
    related_transaction_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS receptionist_activity_user_time_idx
    ON public.receptionist_activity_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS receptionist_activity_session_time_idx
    ON public.receptionist_activity_logs(session_id, created_at);
CREATE INDEX IF NOT EXISTS receptionist_activity_booking_ref_idx
    ON public.receptionist_activity_logs(booking_reference);
CREATE INDEX IF NOT EXISTS receptionist_activity_type_time_idx
    ON public.receptionist_activity_logs(activity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS receptionist_activity_time_idx
    ON public.receptionist_activity_logs(created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_receptionist_activity_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
    RAISE EXCEPTION 'Receptionist activity log records are append-only.';
END;
$function$;

DROP TRIGGER IF EXISTS receptionist_activity_logs_immutable
    ON public.receptionist_activity_logs;
CREATE TRIGGER receptionist_activity_logs_immutable
    BEFORE UPDATE OR DELETE ON public.receptionist_activity_logs
    FOR EACH ROW EXECUTE FUNCTION public.prevent_receptionist_activity_log_mutation();

COMMIT;
