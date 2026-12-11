-- ============================================================================
-- College360 — Migration 009: Admin dashboards (Phase 5)
-- ============================================================================
-- Run AFTER 004_rls_networking.sql in the Supabase SQL Editor, then
-- 010_rls_admin.sql.
--
-- Creates the Phase 5 admin tables (see task brief §25 college admin,
-- §26 super admin): college_admins, institution_verifications, refunds,
-- college_events, event_registrations, college_review_responses.
--
-- NOTES / ORDERING:
--   * audit_logs already exists (001_core.sql) — it is NOT recreated here.
--     Admin routes write audit rows into it.
--   * refunds.payment_id references public.payments(id), a table created
--     by Phase 3 in 005_mentoring.sql — that migration now exists in this
--     workspace, so run 005_mentoring.sql BEFORE 009 (run order:
--     001–006, then 009, then 010).
--   * applications / application_status_history (Phase 4, 007_admissions.sql)
--     are referenced by the backend only, not by this migration.
--
-- Conventions (per CONTRACT.md and 001_core.sql):
--   * Every table: id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
--     created_at timestamptz NOT NULL DEFAULT now(), updated_at
--     timestamptz NOT NULL DEFAULT now() where relevant.
--   * Every table with updated_at gets a BEFORE UPDATE trigger reusing
--     public.set_updated_at() (defined in 001_core.sql).
--   * user_id columns hold Supabase Auth user ids as plain uuid with NO
--     foreign key to auth.users — auth and app schemas stay decoupled.
--
-- RE-RUNNABLE: every statement is idempotent (IF NOT EXISTS / DROP IF
-- EXISTS), so this file can be run again safely after a partial failure.
--
-- NO SEED DATA: all tables start empty; rows are created only by real
-- admins through the API / app.
-- ============================================================================

-- ============================================================================
-- college_admins
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_admins (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id  uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  role        text NOT NULL DEFAULT 'admin'
    CHECK (role IN ('admin', 'editor')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT college_admins_college_user_unique UNIQUE (college_id, user_id)
);

COMMENT ON TABLE public.college_admins IS
  'Which users may administer a college (college admin dashboard). user_id is a Supabase Auth user id (plain uuid, no FK to auth.users). One row per (college, user). Membership is managed by a super admin / backend only — there is no public write policy (see 010_rls_admin.sql).';

CREATE INDEX IF NOT EXISTS idx_college_admins_user_id    ON public.college_admins (user_id);
CREATE INDEX IF NOT EXISTS idx_college_admins_college_id ON public.college_admins (college_id);

-- ============================================================================
-- institution_verifications
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.institution_verifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id   uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  requested_by uuid NOT NULL,
  status       text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  documents    jsonb NOT NULL DEFAULT '[]'::jsonb,
  reviewed_by  text,
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.institution_verifications IS
  'A college admin''s request for their institution to be verified. documents is a JSON array of { name?, url? } entries. Status is changed by a super admin via the backend (service role) only.';

CREATE INDEX IF NOT EXISTS idx_institution_verifications_college_id ON public.institution_verifications (college_id);
CREATE INDEX IF NOT EXISTS idx_institution_verifications_status     ON public.institution_verifications (status);

DROP TRIGGER IF EXISTS trg_institution_verifications_set_updated_at ON public.institution_verifications;
CREATE TRIGGER trg_institution_verifications_set_updated_at
  BEFORE UPDATE ON public.institution_verifications
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- refunds
-- ============================================================================
-- FK target public.payments is created by Phase 3 (005_mentoring.sql) —
-- see the ordering note at the top of this file.
CREATE TABLE IF NOT EXISTS public.refunds (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid REFERENCES public.payments (id) ON DELETE SET NULL,
  user_id    uuid NOT NULL,
  amount     int NOT NULL CHECK (amount > 0),
  reason     text,
  status     text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'processed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.refunds IS
  'Refund records. amount is in paise. Refunds are created by a super admin only (users cannot create them); status is reviewed by a super admin. payment_id is SET NULL if the payment row is deleted.';

CREATE INDEX IF NOT EXISTS idx_refunds_user_id    ON public.refunds (user_id);
CREATE INDEX IF NOT EXISTS idx_refunds_payment_id ON public.refunds (payment_id);
CREATE INDEX IF NOT EXISTS idx_refunds_status     ON public.refunds (status);

DROP TRIGGER IF EXISTS trg_refunds_set_updated_at ON public.refunds;
CREATE TRIGGER trg_refunds_set_updated_at
  BEFORE UPDATE ON public.refunds
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- college_events
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id       uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  title            text NOT NULL,
  description      text,
  event_type       text,
  event_date       timestamptz,
  location         text,
  registration_url text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_events IS
  'Events published by a college admin for their own college. created_by is the admin''s Supabase Auth user id (plain uuid, no FK to auth.users).';

CREATE INDEX IF NOT EXISTS idx_college_events_college_id ON public.college_events (college_id);
CREATE INDEX IF NOT EXISTS idx_college_events_event_date ON public.college_events (event_date);

DROP TRIGGER IF EXISTS trg_college_events_set_updated_at ON public.college_events;
CREATE TRIGGER trg_college_events_set_updated_at
  BEFORE UPDATE ON public.college_events
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- event_registrations
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.event_registrations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES public.college_events (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_registrations_event_user_unique UNIQUE (event_id, user_id)
);

COMMENT ON TABLE public.event_registrations IS
  'Registrations for a college event. One row per (event, user). user_id is a Supabase Auth user id (plain uuid, no FK to auth.users).';

CREATE INDEX IF NOT EXISTS idx_event_registrations_event_id ON public.event_registrations (event_id);
CREATE INDEX IF NOT EXISTS idx_event_registrations_user_id  ON public.event_registrations (user_id);

-- ============================================================================
-- college_review_responses
-- ============================================================================
-- The college's official response to a review. Kept in its own table so
-- the reviews table (001_core.sql, extended in 003_networking.sql) is
-- NOT altered. One response per review.
CREATE TABLE IF NOT EXISTS public.college_review_responses (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id  uuid NOT NULL REFERENCES public.reviews (id) ON DELETE CASCADE,
  college_id uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  body       text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT college_review_responses_review_unique UNIQUE (review_id)
);

COMMENT ON TABLE public.college_review_responses IS
  'A college admin''s official response to one review. One response per review (UNIQUE on review_id); posting again replaces the previous response. created_by is the admin''s Supabase Auth user id (plain uuid, no FK to auth.users).';

CREATE INDEX IF NOT EXISTS idx_college_review_responses_college_id ON public.college_review_responses (college_id);
CREATE INDEX IF NOT EXISTS idx_college_review_responses_review_id  ON public.college_review_responses (review_id);
