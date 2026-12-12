BEGIN;

-- Postal records are separate from future administrative/LGD reference data.
CREATE TABLE IF NOT EXISTS postal_address_master (
    id BIGSERIAL PRIMARY KEY,
    source_key TEXT NOT NULL UNIQUE,
    pincode TEXT NOT NULL CHECK (pincode ~ '^[1-9][0-9]{5}$'),
    post_office_name TEXT NOT NULL,
    locality TEXT,
    taluka TEXT,
    district TEXT,
    state TEXT,
    source_name TEXT NOT NULL,
    source_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS postal_address_master_pincode_idx
    ON postal_address_master (pincode);

-- Keep the historical display address and add a booking-time snapshot.
ALTER TABLE booking_service_members ADD COLUMN IF NOT EXISTS structured_address JSONB;
ALTER TABLE service_member_profiles ADD COLUMN IF NOT EXISTS structured_address JSONB;

COMMIT;
