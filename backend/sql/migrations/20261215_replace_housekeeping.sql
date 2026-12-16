BEGIN;

CREATE TABLE IF NOT EXISTS public.room_housekeeping_cycles (
    id uuid PRIMARY KEY,
    room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE RESTRICT,
    booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
    checkout_id uuid NOT NULL UNIQUE REFERENCES public.check_outs(id) ON DELETE RESTRICT,
    state text NOT NULL CHECK (state IN ('PENDING_ASSIGNMENT', 'CLEANING', 'COMPLETED')),
    assigned_at timestamptz,
    auto_available_at timestamptz,
    completed_at timestamptz,
    completion_type text CHECK (completion_type IN ('MANUAL', 'AUTOMATIC')),
    assigned_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    completed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (
        (state = 'PENDING_ASSIGNMENT' AND assigned_at IS NULL
            AND auto_available_at IS NULL AND completed_at IS NULL
            AND completion_type IS NULL AND completed_by IS NULL)
        OR
        (state = 'CLEANING' AND assigned_at IS NOT NULL
            AND auto_available_at = assigned_at + INTERVAL '2 hours'
            AND completed_at IS NULL AND completion_type IS NULL
            AND completed_by IS NULL)
        OR
        (state = 'COMPLETED' AND assigned_at IS NOT NULL
            AND auto_available_at = assigned_at + INTERVAL '2 hours'
            AND completed_at IS NOT NULL
            AND completion_type IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS room_housekeeping_one_active_room_idx
    ON public.room_housekeeping_cycles(room_id)
    WHERE state IN ('PENDING_ASSIGNMENT', 'CLEANING');
CREATE INDEX IF NOT EXISTS room_housekeeping_expiry_idx
    ON public.room_housekeeping_cycles(auto_available_at)
    WHERE state = 'CLEANING';

DO $$
DECLARE
    constraint_name text;
BEGIN
    IF to_regclass('public.housekeeping_tasks') IS NOT NULL
       AND to_regclass('public.legacy_housekeeping_tasks_archive') IS NULL THEN
        ALTER TABLE public.housekeeping_tasks
            RENAME TO legacy_housekeeping_tasks_archive;
    ELSIF to_regclass('public.housekeeping_tasks') IS NOT NULL THEN
        RAISE EXCEPTION 'Both housekeeping_tasks and legacy_housekeeping_tasks_archive exist; inspect before migrating.';
    END IF;

    IF to_regclass('public.legacy_housekeeping_tasks_archive') IS NOT NULL THEN
        FOR constraint_name IN
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = 'public.legacy_housekeeping_tasks_archive'::regclass
              AND contype = 'f'
        LOOP
            EXECUTE format(
                'ALTER TABLE public.legacy_housekeeping_tasks_archive DROP CONSTRAINT %I',
                constraint_name
            );
        END LOOP;

        INSERT INTO public.room_housekeeping_cycles (
            id, room_id, booking_id, checkout_id, state, assigned_at,
            auto_available_at, completed_at, completion_type, assigned_by, created_at
        )
        SELECT
            gen_random_uuid(),
            legacy.room_id,
            booking.id,
            checkout.id,
            CASE
                WHEN UPPER(REPLACE(legacy.task_status, ' ', '_')) = 'CLEANING'
                     AND COALESCE(legacy.assigned_at, CURRENT_TIMESTAMP) + INTERVAL '2 hours' > CURRENT_TIMESTAMP
                    THEN 'CLEANING'
                WHEN UPPER(REPLACE(legacy.task_status, ' ', '_')) = 'CLEANING'
                    THEN 'COMPLETED'
                ELSE 'PENDING_ASSIGNMENT'
            END,
            CASE
                WHEN UPPER(REPLACE(legacy.task_status, ' ', '_')) = 'CLEANING'
                    THEN COALESCE(legacy.assigned_at, CURRENT_TIMESTAMP)
                ELSE NULL
            END,
            CASE
                WHEN UPPER(REPLACE(legacy.task_status, ' ', '_')) = 'CLEANING'
                    THEN COALESCE(legacy.assigned_at, CURRENT_TIMESTAMP) + INTERVAL '2 hours'
                ELSE NULL
            END,
            CASE
                WHEN UPPER(REPLACE(legacy.task_status, ' ', '_')) = 'CLEANING'
                     AND COALESCE(legacy.assigned_at, CURRENT_TIMESTAMP) + INTERVAL '2 hours' <= CURRENT_TIMESTAMP
                    THEN COALESCE(legacy.assigned_at, CURRENT_TIMESTAMP) + INTERVAL '2 hours'
                ELSE NULL
            END,
            CASE
                WHEN UPPER(REPLACE(legacy.task_status, ' ', '_')) = 'CLEANING'
                     AND COALESCE(legacy.assigned_at, CURRENT_TIMESTAMP) + INTERVAL '2 hours' <= CURRENT_TIMESTAMP
                    THEN 'AUTOMATIC'
                ELSE NULL
            END,
            CASE
                WHEN UPPER(REPLACE(legacy.task_status, ' ', '_')) = 'CLEANING'
                    THEN legacy.assigned_to
                ELSE NULL
            END,
            COALESCE(legacy.assigned_at, CURRENT_TIMESTAMP)
        FROM (
            SELECT DISTINCT ON (task.room_id) task.*
            FROM public.legacy_housekeeping_tasks_archive task
            WHERE UPPER(REPLACE(task.task_status, ' ', '_')) IN ('NEEDS_CLEANING', 'CLEANING')
            ORDER BY task.room_id,
                COALESCE(task.completed_at, task.assigned_at) DESC NULLS LAST,
                task.id DESC
        ) legacy
        INNER JOIN public.rooms room ON room.id = legacy.room_id
        INNER JOIN public.room_categories category ON category.id = room.category_id
        INNER JOIN public.allotments allotment ON allotment.id = legacy.allotment_id
        INNER JOIN public.bookings booking ON booking.id = allotment.booking_id
        INNER JOIN LATERAL (
            SELECT checkout_row.id
            FROM public.check_outs checkout_row
            WHERE checkout_row.allotment_id = allotment.id
            ORDER BY checkout_row.check_out_time DESC, checkout_row.id DESC
            LIMIT 1
        ) checkout ON TRUE
        WHERE UPPER(category.category_name) NOT LIKE '%DORMITORY%'
          AND UPPER(category.category_name) NOT LIKE '%HALL%'
          AND UPPER(REPLACE(TRIM(category.category_name), ' ', '_'))
                NOT IN ('DM', 'MALE_DM', 'FEMALE_DM')
        ON CONFLICT DO NOTHING;
    END IF;

    IF to_regclass('public.housekeeping_tasks') IS NULL THEN
        EXECUTE $view$
            CREATE VIEW public.housekeeping_tasks AS
            SELECT NULL::uuid AS id, NULL::uuid AS room_id,
                NULL::uuid AS allotment_id, NULL::uuid AS assigned_to,
                NULL::text AS task_status, NULL::timestamptz AS assigned_at,
                NULL::timestamptz AS completed_at, NULL::text AS remarks
            WHERE FALSE
        $view$;
    END IF;
END
$$;

DO $$
DECLARE
    constraint_name text;
BEGIN
    IF to_regclass('public.booking_checkout_feedback') IS NOT NULL
       AND to_regclass('public.legacy_booking_checkout_feedback_archive') IS NULL THEN
        ALTER TABLE public.booking_checkout_feedback
            RENAME TO legacy_booking_checkout_feedback_archive;
    ELSIF to_regclass('public.booking_checkout_feedback') IS NOT NULL THEN
        RAISE EXCEPTION 'Both booking_checkout_feedback and its archive exist; inspect before migrating.';
    END IF;

    IF to_regclass('public.legacy_booking_checkout_feedback_archive') IS NOT NULL THEN
        FOR constraint_name IN
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = 'public.legacy_booking_checkout_feedback_archive'::regclass
              AND contype = 'f'
        LOOP
            EXECUTE format(
                'ALTER TABLE public.legacy_booking_checkout_feedback_archive DROP CONSTRAINT %I',
                constraint_name
            );
        END LOOP;
    ELSE
        CREATE TABLE public.legacy_booking_checkout_feedback_archive (
            booking_id uuid PRIMARY KEY,
            staff_rating smallint,
            housekeeping_rating smallint,
            facilities_rating smallint,
            food_rating smallint,
            overall_rating smallint,
            comments text,
            feedback_status text NOT NULL,
            submitted_by uuid NOT NULL,
            submitted_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
    END IF;
END
$$;

COMMIT;
