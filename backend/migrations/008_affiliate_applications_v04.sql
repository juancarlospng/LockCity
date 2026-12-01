BEGIN;

CREATE TABLE IF NOT EXISTS public.affiliate_applications (
    application_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 160),
    email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
    email_normalized text NOT NULL UNIQUE CHECK (email_normalized = lower(email_normalized)),
    country char(2) NOT NULL CHECK (country = upper(country)),
    instagram_url text,
    tiktok_url text,
    website_url text,
    audience_size integer CHECK (audience_size IS NULL OR audience_size >= 0),
    about text CHECK (about IS NULL OR char_length(about) <= 2000),
    motivation text NOT NULL CHECK (char_length(motivation) BETWEEN 20 AND 3000),
    privacy_accepted boolean NOT NULL CHECK (privacy_accepted),
    privacy_version text NOT NULL CHECK (char_length(privacy_version) BETWEEN 1 AND 40),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'under_review', 'approved', 'rejected')),
    internal_notes text CHECK (internal_notes IS NULL OR char_length(internal_notes) <= 4000),
    reviewed_by text,
    reviewed_at timestamptz,
    affiliate_id uuid UNIQUE REFERENCES public.affiliates(affiliate_id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'approved' AND affiliate_id IS NOT NULL)
        OR (status <> 'approved' AND affiliate_id IS NULL))
);

CREATE INDEX IF NOT EXISTS affiliate_applications_status_created_idx
    ON public.affiliate_applications(status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.affiliate_application_rate_limits (
    fingerprint_hash text NOT NULL CHECK (fingerprint_hash ~ '^[a-f0-9]{64}$'),
    window_start timestamptz NOT NULL,
    attempts integer NOT NULL CHECK (attempts > 0),
    PRIMARY KEY (fingerprint_hash, window_start)
);

ALTER TABLE public.affiliate_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_application_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_applications FORCE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_application_rate_limits FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.affiliate_applications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.affiliate_application_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.affiliate_applications TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.affiliate_application_rate_limits TO service_role;

COMMIT;
