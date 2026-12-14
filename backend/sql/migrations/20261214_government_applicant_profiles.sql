BEGIN;

ALTER TABLE public.booking_service_members ALTER COLUMN service_number DROP NOT NULL;
ALTER TABLE public.service_member_profiles
    ALTER COLUMN service_number DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS email TEXT;

WITH latest_email AS (
    SELECT DISTINCT ON (profile.id) profile.id, BTRIM(member.email) AS email
    FROM public.service_member_profiles profile
    JOIN public.booking_service_members member
      ON UPPER(BTRIM(member.service_number)) = profile.service_number
     AND member.aadhaar_number IS NOT DISTINCT FROM profile.aadhaar_number
    WHERE profile.email IS NULL AND NULLIF(BTRIM(member.email), '') IS NOT NULL
    ORDER BY profile.id, member.updated_at DESC, member.booking_id DESC
)
UPDATE public.service_member_profiles profile
SET email = latest_email.email
FROM latest_email
WHERE profile.id = latest_email.id AND profile.email IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS service_member_profiles_aadhaar_only_uidx
    ON public.service_member_profiles (aadhaar_number) WHERE service_number IS NULL;

COMMIT;
