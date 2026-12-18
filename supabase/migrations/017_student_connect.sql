-- ============================================================================
-- College360 — Migration 017: Verified Student Connect (Stage A)
-- ============================================================================
-- Run AFTER 016_college_approval.sql in the Supabase SQL Editor.
-- WARNING: do not re-run 015_grants.sql after 016/017 without re-running
-- 016 and 017 afterwards — 015's blanket grants would undo the
-- column/table privacy set up by both migrations.
--
-- What this adds (backend core only; premium booking is a later stage):
--   * student_connect_mentors      — verified-student mentor applications.
--     A mentor is public ONLY when verification_status='approved' AND
--     their college is status='published' (016 rule). Private fields
--     (email, phone, registration_number, documents, review fields) must
--     never leave the backend except to the owner / super admin.
--   * student_connect_mentor_events — append-only verification history.
--   * student_connect_availability — weekly mentor availability slots.
--   * student_connect_settings     — singleton (id=1) admin configuration:
--     free/premium switches, SLA hours, commission, policies, pricing
--     model flags and default prices (integer paise; NULL = not
--     configured — premium booking must refuse until an admin sets
--     prices; no price is ever invented).
--   * student_connect_pricing      — per-college / per-category price
--     overrides. Resolution order (backend): college+category >
--     college > category > global settings default.
--   * student_connect_requests     — free-connect requests. On accept the
--     backend creates a real conversation (kind='student_connect_free')
--     server-side; no fake student_connections rows are ever created.
--   * conversations.kind + student_connect_* link columns.
--   * reports.target_type gains 'student_connect_mentor', 'message',
--     'conversation'; payments.purpose gains
--     'student_connect_consultation', 'student_connect_subscription'
--     (schema preparation for the premium stage; no payment flow yet).
--
-- Categories: exactly the ten from the product brief (Admission Process,
-- Course and Branch Selection, Placements and Career Opportunities,
-- Campus Life, Hostel and Accommodation, Scholarships and Fees, Faculty
-- and Academics, Internships, Personal Experience, Other), as a fixed
-- code constant (backend/src/lib/studentConnect.ts,
-- STUDENT_CONNECT_CATEGORIES + labels) mirrored by the CHECK on
-- student_connect_pricing.category below. Keep the lists in sync;
-- adding a category needs a migration that replaces that CHECK.
--
-- Privacy model: every new table is SERVICE-ROLE ONLY — RLS enabled with
-- NO policies, and ALL privileges revoked from anon/authenticated
-- (015's default privileges would otherwise auto-grant DML to them).
-- All reads/writes go through the backend, which maps public-safe
-- fields explicitly. Mentor documents live in the PRIVATE storage
-- bucket 'student-connect-documents' — create that bucket in the
-- Supabase dashboard (Storage -> New bucket, do NOT make it public);
-- the backend answers an honest 503 until it exists, mirroring
-- 'college-submission-documents' from 016.
--
-- RE-RUNNABLE: CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF NOT
-- EXISTS, DROP TRIGGER IF EXISTS, guarded DO blocks for CHECK
-- replacement, settings seed ON CONFLICT DO NOTHING. No fake/demo data:
-- the single settings row is configuration defaults only.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- student_connect_mentors — one application/profile per user
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_mentors (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL UNIQUE,
  college_id          uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  full_name           text NOT NULL,
  photo_url           text,
  -- Private contact/identity fields: owner + super admin only, never public.
  email               text NOT NULL,
  phone               text NOT NULL,
  registration_number text NOT NULL,
  course              text NOT NULL,
  branch              text NOT NULL,
  specialization      text,
  current_year        int NOT NULL CHECK (current_year BETWEEN 1 AND 6),
  graduation_year     int NOT NULL CHECK (graduation_year BETWEEN 2000 AND 2100),
  expertise           text[] NOT NULL DEFAULT '{}',
  languages           text[] NOT NULL DEFAULT '{}',
  intro               text,
  availability_status text NOT NULL DEFAULT 'available'
    CHECK (availability_status IN ('available', 'busy', 'offline')),
  verification_status text NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN (
      'pending', 'approved', 'rejected', 'info_requested', 'suspended'
    )),
  -- [{ name, storage_path }] in the private student-connect-documents bucket.
  documents           jsonb NOT NULL DEFAULT '[]'::jsonb,
  reviewed_by         uuid,
  reviewed_at         timestamptz,
  review_reason       text,
  rating_avg          numeric(3, 2) NOT NULL DEFAULT 0
    CHECK (rating_avg >= 0 AND rating_avg <= 5),
  rating_count        int NOT NULL DEFAULT 0 CHECK (rating_count >= 0),
  free_connect_enabled boolean NOT NULL DEFAULT true,
  premium_enabled     boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_mentors IS
  'Verified Student Connect mentor applications/profiles (017). Public ONLY when verification_status=approved and the college is published; the backend public mapper whitelists fields. email/phone/registration_number/documents/review_* are private (owner + super admin only). Service-role only: RLS on, no policies, no anon/authenticated grants. Distinct from mentor_profiles (different semantics/privacy).';
COMMENT ON COLUMN public.student_connect_mentors.documents IS
  'Verification documents: jsonb array of { name, storage_path } in the private student-connect-documents bucket. Private — backend issues signed URLs to the owner and super admins only.';
COMMENT ON COLUMN public.student_connect_mentors.college_id IS
  'College the mentor studies at; must be published to apply or be listed. SET NULL if the college is deleted (mentor then unlisted until re-verified).';

CREATE INDEX IF NOT EXISTS idx_sc_mentors_college_status
  ON public.student_connect_mentors (college_id, verification_status);
CREATE INDEX IF NOT EXISTS idx_sc_mentors_status_created
  ON public.student_connect_mentors (verification_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_mentors_availability
  ON public.student_connect_mentors (verification_status, availability_status);

DROP TRIGGER IF EXISTS trg_sc_mentors_set_updated_at ON public.student_connect_mentors;
CREATE TRIGGER trg_sc_mentors_set_updated_at
  BEFORE UPDATE ON public.student_connect_mentors
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_mentors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_mentors FROM anon, authenticated;
GRANT ALL ON public.student_connect_mentors TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_mentor_events — append-only verification history
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_mentor_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mentor_id   uuid NOT NULL REFERENCES public.student_connect_mentors (id) ON DELETE CASCADE,
  actor_id    uuid,
  action      text NOT NULL,
  from_status text,
  to_status   text,
  reason      text,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_mentor_events IS
  'Append-only history of mentor verification (submitted, resubmitted, profile_updated, approved, rejected, info_requested, suspended, reinstated). Service-role only.';

CREATE INDEX IF NOT EXISTS idx_sc_mentor_events_mentor
  ON public.student_connect_mentor_events (mentor_id, created_at DESC);

ALTER TABLE public.student_connect_mentor_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_mentor_events FROM anon, authenticated;
GRANT ALL ON public.student_connect_mentor_events TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_availability — weekly slots (public read via API mapper)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_availability (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mentor_id   uuid NOT NULL REFERENCES public.student_connect_mentors (id) ON DELETE CASCADE,
  day_of_week int NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time  time NOT NULL,
  end_time    time NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_time > start_time),
  CONSTRAINT student_connect_availability_unique_slot
    UNIQUE (mentor_id, day_of_week, start_time)
);

COMMENT ON TABLE public.student_connect_availability IS
  'Weekly mentor availability slots (day_of_week 0=Sunday..6=Saturday, local college time). Service-role only; public reads go through the backend mapper.';

CREATE INDEX IF NOT EXISTS idx_sc_availability_mentor
  ON public.student_connect_availability (mentor_id, day_of_week, start_time);

DROP TRIGGER IF EXISTS trg_sc_availability_set_updated_at ON public.student_connect_availability;
CREATE TRIGGER trg_sc_availability_set_updated_at
  BEFORE UPDATE ON public.student_connect_availability
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_availability ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_availability FROM anon, authenticated;
GRANT ALL ON public.student_connect_availability TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_settings — singleton admin configuration (id = 1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_settings (
  id                            int PRIMARY KEY CHECK (id = 1),
  free_connect_enabled          boolean NOT NULL DEFAULT true,
  premium_enabled               boolean NOT NULL DEFAULT true,
  sla_hours                     int NOT NULL DEFAULT 4 CHECK (sla_hours BETWEEN 1 AND 168),
  commission_percent            numeric(5, 2)
    CHECK (commission_percent IS NULL OR (commission_percent >= 0 AND commission_percent <= 100)),
  cancellation_policy           text,
  refund_policy                 text,
  per_minute_enabled            boolean NOT NULL DEFAULT true,
  thirty_min_enabled            boolean NOT NULL DEFAULT true,
  hourly_enabled                boolean NOT NULL DEFAULT true,
  subscription_enabled          boolean NOT NULL DEFAULT false,
  -- Default prices in integer paise. NULL = not configured.
  per_minute_price_paise        int CHECK (per_minute_price_paise IS NULL OR per_minute_price_paise >= 0),
  thirty_min_price_paise        int CHECK (thirty_min_price_paise IS NULL OR thirty_min_price_paise >= 0),
  hourly_price_paise            int CHECK (hourly_price_paise IS NULL OR hourly_price_price_paise >= 0),
  reminder_minutes_before_deadline int NOT NULL DEFAULT 60
    CHECK (reminder_minutes_before_deadline >= 0),
  created_at                    timestamptz NOT NULL DEFAULT now(),
  updated_at                    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_settings IS
  'Singleton (id=1) Verified Student Connect configuration, edited by super admins only. Prices are integer paise; NULL price = not configured (premium booking must refuse honestly). Service-role only.';

DROP TRIGGER IF EXISTS trg_sc_settings_set_updated_at ON public.student_connect_settings;
CREATE TRIGGER trg_sc_settings_set_updated_at
  BEFORE UPDATE ON public.student_connect_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_settings FROM anon, authenticated;
GRANT ALL ON public.student_connect_settings TO service_role;

-- Configuration defaults only (not fake data). Prices stay NULL and
-- commission stays NULL until an admin configures them.
INSERT INTO public.student_connect_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- student_connect_pricing — college/category price overrides (paise)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_pricing (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id     uuid REFERENCES public.colleges (id) ON DELETE CASCADE,
  category       text CHECK (category IS NULL OR category IN (
    'admission_process', 'course_branch_selection', 'placements_careers',
    'campus_life', 'hostel_accommodation', 'scholarships_fees',
    'faculty_academics', 'internships', 'personal_experience', 'other'
  )),
  duration_model text NOT NULL
    CHECK (duration_model IN ('per_minute', 'thirty_min', 'hourly')),
  price_paise    int NOT NULL CHECK (price_paise >= 0),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_pricing IS
  'Student Connect price overrides in integer paise. college_id NULL = all colleges, category NULL = all categories. Resolution: college+category > college > category > settings default. Category list mirrors STUDENT_CONNECT_CATEGORIES in backend/src/lib/studentConnect.ts. Service-role only.';

-- One row per (college, category, model) combination, NULLs included:
-- four partial unique indexes because a plain UNIQUE treats NULLs as
-- distinct and would allow duplicate global/category rows.
CREATE UNIQUE INDEX IF NOT EXISTS sc_pricing_unique_college_category
  ON public.student_connect_pricing (college_id, category, duration_model)
  WHERE college_id IS NOT NULL AND category IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sc_pricing_unique_college
  ON public.student_connect_pricing (college_id, duration_model)
  WHERE college_id IS NOT NULL AND category IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sc_pricing_unique_category
  ON public.student_connect_pricing (category, duration_model)
  WHERE college_id IS NULL AND category IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sc_pricing_unique_global
  ON public.student_connect_pricing (duration_model)
  WHERE college_id IS NULL AND category IS NULL;
CREATE INDEX IF NOT EXISTS idx_sc_pricing_college_active
  ON public.student_connect_pricing (college_id, is_active);

DROP TRIGGER IF EXISTS trg_sc_pricing_set_updated_at ON public.student_connect_pricing;
CREATE TRIGGER trg_sc_pricing_set_updated_at
  BEFORE UPDATE ON public.student_connect_pricing
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_pricing ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_pricing FROM anon, authenticated;
GRANT ALL ON public.student_connect_pricing TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_requests — free-connect requests
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id      uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  requester_id    uuid NOT NULL,
  -- NULL = open to any approved mentor of the college; set when the
  -- request targets a mentor, and to the accepting mentor on accept.
  mentor_id       uuid REFERENCES public.student_connect_mentors (id) ON DELETE SET NULL,
  message         text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 2000),
  status          text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'cancelled')),
  conversation_id uuid REFERENCES public.conversations (id) ON DELETE SET NULL,
  responded_by    uuid,
  responded_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_requests IS
  'Free-connect requests (017). One open (pending) request per requester per college. On accept the backend creates a conversations row (kind=student_connect_free) + participants and links it here; messaging then uses the existing conversation endpoints. Service-role only.';

-- One open request per requester per college (backend also checks -> 409).
CREATE UNIQUE INDEX IF NOT EXISTS sc_requests_one_open_per_requester_college
  ON public.student_connect_requests (requester_id, college_id)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_sc_requests_college_status
  ON public.student_connect_requests (college_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_sc_requests_requester
  ON public.student_connect_requests (requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_requests_mentor_status
  ON public.student_connect_requests (mentor_id, status);

DROP TRIGGER IF EXISTS trg_sc_requests_set_updated_at ON public.student_connect_requests;
CREATE TRIGGER trg_sc_requests_set_updated_at
  BEFORE UPDATE ON public.student_connect_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_requests FROM anon, authenticated;
GRANT ALL ON public.student_connect_requests TO service_role;

-- ----------------------------------------------------------------------------
-- conversations — Student Connect kinds + links
-- ----------------------------------------------------------------------------
-- Existing direct conversations keep working: kind defaults to 'direct'
-- and the backend dedupe-by-pair only matches kind='direct', so a
-- student-connect thread with the same pair is never reused as (or
-- confused with) a direct thread.
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'direct',
  ADD COLUMN IF NOT EXISTS student_connect_request_id uuid
    REFERENCES public.student_connect_requests (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS student_connect_consultation_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.conversations'::regclass
      AND conname = 'conversations_kind_check'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_kind_check
        CHECK (kind IN ('direct', 'student_connect_free', 'student_connect_premium'));
  END IF;
END $$;

COMMENT ON COLUMN public.conversations.kind IS
  'direct (accepted-connection chat) | student_connect_free (created server-side when a mentor accepts a free-connect request) | student_connect_premium (paid consultation, later stage).';
COMMENT ON COLUMN public.conversations.student_connect_consultation_id IS
  'Reserved for the premium stage consultation row; plain uuid until that table exists (no FK yet).';

CREATE INDEX IF NOT EXISTS idx_conversations_kind
  ON public.conversations (kind);
CREATE INDEX IF NOT EXISTS idx_conversations_sc_request
  ON public.conversations (student_connect_request_id);

-- ----------------------------------------------------------------------------
-- reports — Student Connect abuse-report target types
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.reports'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%target_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.reports DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE public.reports
  ADD CONSTRAINT reports_target_type_check
    CHECK (target_type IN (
      'post', 'user', 'comment',
      'student_connect_mentor', 'message', 'conversation'
    ));

COMMENT ON COLUMN public.reports.target_type IS
  'post | user | comment | student_connect_mentor | message | conversation. target_id is the reported row id (polymorphic, no FK). Backend verifies existence (and participation for message/conversation) before inserting.';

-- ----------------------------------------------------------------------------
-- payments — Student Connect purposes (premium stage preparation)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%purpose%'
      AND pg_get_constraintdef(oid) ILIKE '%mentoring_session%'
  LOOP
    EXECUTE format('ALTER TABLE public.payments DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_purpose_check
    CHECK (purpose IN (
      'mentoring_session', 'application_fee', 'counselling',
      'student_connect_consultation', 'student_connect_subscription'
    ));

COMMENT ON COLUMN public.payments.purpose IS
  'mentoring_session | application_fee | counselling | student_connect_consultation | student_connect_subscription (last two reserved for the Student Connect premium stage). Amount is integer paise.';
