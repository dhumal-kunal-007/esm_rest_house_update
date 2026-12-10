BEGIN;

CREATE TABLE IF NOT EXISTS public.service_member_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    service_number TEXT NOT NULL UNIQUE,
    rank TEXT NOT NULL,
    full_name TEXT NOT NULL,
    mobile_number TEXT,
    address TEXT NOT NULL,
    aadhaar_number TEXT,
    document_content_type TEXT CHECK (
        document_content_type IS NULL
        OR document_content_type IN ('application/pdf', 'image/jpeg', 'image/png')
    ),
    document_encrypted_content BYTEA,
    document_iv BYTEA,
    document_auth_tag BYTEA,
    created_by UUID REFERENCES public.users(id),
    updated_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT service_member_profiles_document_complete CHECK (
        (
            document_content_type IS NULL
            AND document_encrypted_content IS NULL
            AND document_iv IS NULL
            AND document_auth_tag IS NULL
        )
        OR (
            document_content_type IS NOT NULL
            AND document_encrypted_content IS NOT NULL
            AND document_iv IS NOT NULL
            AND document_auth_tag IS NOT NULL
        )
    )
);

CREATE TABLE IF NOT EXISTS public.service_member_guest_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    service_member_id UUID NOT NULL
        REFERENCES public.service_member_profiles(id) ON DELETE CASCADE,
    identity_key TEXT NOT NULL,
    guest_name TEXT NOT NULL,
    gender TEXT NOT NULL CHECK (gender IN ('MALE', 'FEMALE')),
    guest_category TEXT NOT NULL
        CHECK (guest_category IN ('MALE', 'FEMALE', 'CHILD', 'GUEST')),
    relationship TEXT NOT NULL,
    mobile_number TEXT,
    address TEXT,
    aadhaar_number TEXT,
    relationship_proof_type TEXT,
    relationship_proof_number TEXT,
    document_content_type TEXT CHECK (
        document_content_type IS NULL
        OR document_content_type IN ('application/pdf', 'image/jpeg', 'image/png')
    ),
    document_encrypted_content BYTEA,
    document_iv BYTEA,
    document_auth_tag BYTEA,
    created_by UUID REFERENCES public.users(id),
    updated_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT service_member_guest_profiles_identity_unique
        UNIQUE (service_member_id, identity_key),
    CONSTRAINT service_member_guest_profiles_document_complete CHECK (
        (
            document_content_type IS NULL
            AND document_encrypted_content IS NULL
            AND document_iv IS NULL
            AND document_auth_tag IS NULL
        )
        OR (
            document_content_type IS NOT NULL
            AND document_encrypted_content IS NOT NULL
            AND document_iv IS NOT NULL
            AND document_auth_tag IS NOT NULL
        )
    )
);

CREATE INDEX IF NOT EXISTS service_member_guest_profiles_member_idx
    ON public.service_member_guest_profiles (service_member_id, guest_name);

WITH latest_service_members AS (
    SELECT DISTINCT ON (UPPER(BTRIM(sm.service_number)))
        UPPER(BTRIM(sm.service_number)) AS service_number,
        sm.rank,
        sm.full_name,
        sm.mobile_number,
        sm.address,
        sm.aadhaar_number,
        b.created_by,
        b.id AS booking_id,
        b.created_at
    FROM public.booking_service_members sm
    INNER JOIN public.bookings b
        ON b.id = sm.booking_id
    WHERE NULLIF(BTRIM(sm.service_number), '') IS NOT NULL
    ORDER BY
        UPPER(BTRIM(sm.service_number)),
        b.created_at DESC,
        b.id DESC
)
INSERT INTO public.service_member_profiles (
    service_number,
    rank,
    full_name,
    mobile_number,
    address,
    aadhaar_number,
    document_content_type,
    document_encrypted_content,
    document_iv,
    document_auth_tag,
    created_by,
    updated_by
)
SELECT
    member.service_number,
    member.rank,
    member.full_name,
    member.mobile_number,
    member.address,
    member.aadhaar_number,
    document.content_type,
    document.encrypted_content,
    document.iv,
    document.auth_tag,
    member.created_by,
    member.created_by
FROM latest_service_members member
LEFT JOIN LATERAL (
    SELECT
        bd.content_type,
        bd.encrypted_content,
        bd.iv,
        bd.auth_tag
    FROM public.booking_documents bd
    WHERE bd.booking_id = member.booking_id
      AND bd.person_type = 'BOOKING_PERSON'
      AND bd.guest_id IS NULL
    ORDER BY bd.created_at DESC, bd.id DESC
    LIMIT 1
) document ON TRUE
ON CONFLICT (service_number) DO NOTHING;

WITH guest_candidates AS (
    SELECT DISTINCT ON (
        member.id,
        COALESCE(
            NULLIF(BTRIM(guest.aadhaar_number), ''),
            'LEGACY:' || guest.id::TEXT
        )
    )
        member.id AS service_member_id,
        COALESCE(
            NULLIF(BTRIM(guest.aadhaar_number), ''),
            'LEGACY:' || guest.id::TEXT
        ) AS identity_key,
        guest.guest_name,
        UPPER(guest.gender) AS gender,
        UPPER(COALESCE(guest.guest_category, guest.gender)) AS guest_category,
        UPPER(COALESCE(guest.relationship, 'OTHER')) AS relationship,
        guest.mobile_number,
        guest.address,
        guest.aadhaar_number,
        guest.relationship_proof_type,
        guest.relationship_proof_number,
        document.content_type,
        document.encrypted_content,
        document.iv,
        document.auth_tag,
        booking.created_by,
        booking.created_at
    FROM public.booking_service_members sm
    INNER JOIN public.bookings booking
        ON booking.id = sm.booking_id
    INNER JOIN public.service_member_profiles member
        ON member.service_number = UPPER(BTRIM(sm.service_number))
    INNER JOIN public.booking_guests bg
        ON bg.booking_id = booking.id
    INNER JOIN public.guests guest
        ON guest.id = bg.guest_id
    LEFT JOIN LATERAL (
        SELECT
            bd.content_type,
            bd.encrypted_content,
            bd.iv,
            bd.auth_tag
        FROM public.booking_documents bd
        WHERE bd.booking_id = booking.id
          AND bd.guest_id = guest.id
          AND bd.person_type = 'OCCUPANT'
        ORDER BY bd.created_at DESC, bd.id DESC
        LIMIT 1
    ) document ON TRUE
    WHERE NULLIF(BTRIM(sm.service_number), '') IS NOT NULL
      AND UPPER(guest.gender) IN ('MALE', 'FEMALE')
      AND UPPER(COALESCE(guest.guest_category, guest.gender))
          IN ('MALE', 'FEMALE', 'CHILD', 'GUEST')
    ORDER BY
        member.id,
        COALESCE(
            NULLIF(BTRIM(guest.aadhaar_number), ''),
            'LEGACY:' || guest.id::TEXT
        ),
        booking.created_at DESC,
        booking.id DESC
)
INSERT INTO public.service_member_guest_profiles (
    service_member_id,
    identity_key,
    guest_name,
    gender,
    guest_category,
    relationship,
    mobile_number,
    address,
    aadhaar_number,
    relationship_proof_type,
    relationship_proof_number,
    document_content_type,
    document_encrypted_content,
    document_iv,
    document_auth_tag,
    created_by,
    updated_by
)
SELECT
    service_member_id,
    identity_key,
    guest_name,
    gender,
    guest_category,
    relationship,
    mobile_number,
    address,
    aadhaar_number,
    relationship_proof_type,
    relationship_proof_number,
    content_type,
    encrypted_content,
    iv,
    auth_tag,
    created_by,
    created_by
FROM guest_candidates
ON CONFLICT (service_member_id, identity_key) DO NOTHING;

COMMIT;
