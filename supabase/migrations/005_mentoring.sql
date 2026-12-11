-- ============================================================================
-- College360 — Migration 005: Mentoring (Phase 3)
-- ============================================================================
-- Run AFTER 004_rls_networking.sql in the Supabase SQL Editor, then
-- 006_rls_mentoring.sql.
--
-- Creates the Phase 3 mentoring tables (brief §13): mentor profiles and
-- weekly availability, Razorpay payment records, session bookings, and
-- post-session reviews.
--
-- Conventions (per CONTRACT.md and 001_core.sql / 003_networking.sql):
--   * Every table: id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
--     created_at timestamptz NOT NULL DEFAULT now(), updated_at
--     timestamptz NOT NULL DEFAULT now() where relevant.
--   * Every table with updated_at gets a BEFORE UPDATE trigger reusing
--     public.set_updated_at() (defined in 001_core.sql).
--   * user_id / mentor user ids hold Supabase Auth user ids (auth.uid())
--     as plain uuid with NO foreign key to auth.users — auth and app
--     schemas stay decoupled.
--   * college_id references public.colleges (id) ON DELETE SET NULL.
--   * Prices are in PAISE (integer). A NULL price_15 / price_30 /
--     price_60 means that duration is free for that mentor.
--
-- RE-RUNNABLE: every statement is idempotent (IF NOT EXISTS /
-- DROP IF EXISTS), so this file can be run again safely after a partial
-- failure.
--
-- NO SEED DATA: no fake mentors, sessions, or reviews are inserted here.
-- All tables start empty; real rows are created only by real users through
-- the API / app.
-- ============================================================================

-- ============================================================================
-- mentor_profiles
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.mentor_profiles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL,
  college_id      uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  course          text,
  branch          text,
  academic_year   int CHECK (academic_year BETWEEN 1 AND 6),
  graduation_year int,
  bio             text,
  skills          text[] NOT NULL DEFAULT '{}',
  price_15        int CHECK (price_15 IS NULL OR price_15 >= 0),
  price_30        int CHECK (price_30 IS NULL OR price_30 >= 0),
  price_60        int CHECK (price_60 IS NULL OR price_60 >= 0),
  is_mentor       boolean NOT NULL DEFAULT false,
  verified        boolean NOT NULL DEFAULT false,
  rating_avg      numeric,
  rating_count    int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mentor_profiles_user_id_unique UNIQUE (user_id)
);

COMMENT ON TABLE public.mentor_profiles IS
  'Mentor listing for one auth user (user_id is unique). is_mentor = true makes the row publicly listed (see 006_rls_mentoring.sql). Prices are in paise; NULL = that duration is free. rating_avg / rating_count are recomputed by the backend from session_reviews only — never hand-edited.';

CREATE INDEX IF NOT EXISTS idx_mentor_profiles_college_id ON public.mentor_profiles (college_id);
CREATE INDEX IF NOT EXISTS idx_mentor_profiles_course_branch ON public.mentor_profiles (course, branch);
CREATE INDEX IF NOT EXISTS idx_mentor_profiles_is_mentor ON public.mentor_profiles (is_mentor) WHERE is_mentor = true;

DROP TRIGGER IF EXISTS trg_mentor_profiles_set_updated_at ON public.mentor_profiles;
CREATE TRIGGER trg_mentor_profiles_set_updated_at
  BEFORE UPDATE ON public.mentor_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- mentor_availability
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.mentor_availability (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mentor_id   uuid NOT NULL REFERENCES public.mentor_profiles (id) ON DELETE CASCADE,
  day_of_week int NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time  time NOT NULL,
  end_time    time NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mentor_availability_slot_unique UNIQUE (mentor_id, day_of_week, start_time),
  CONSTRAINT mentor_availability_end_after_start CHECK (end_time > start_time)
);

COMMENT ON TABLE public.mentor_availability IS
  'Weekly recurring availability slots for a mentor. day_of_week follows PostgreSQL EXTRACT(DOW): 0 = Sunday, 6 = Saturday. The backend replaces the whole slot set on save; rows have no updated_at because they are recreated, not edited.';

CREATE INDEX IF NOT EXISTS idx_mentor_availability_mentor_id ON public.mentor_availability (mentor_id);

-- ============================================================================
-- payments
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL,
  purpose              text NOT NULL CHECK (purpose IN ('mentoring_session', 'application_fee', 'counselling')),
  purpose_id           uuid,
  razorpay_order_id    text,
  razorpay_payment_id  text,
  amount               int NOT NULL CHECK (amount >= 0),
  currency             text NOT NULL DEFAULT 'INR',
  status               text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed')),
  verified_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_razorpay_order_id_unique UNIQUE (razorpay_order_id),
  CONSTRAINT payments_razorpay_payment_id_unique UNIQUE (razorpay_payment_id)
);

COMMENT ON TABLE public.payments IS
  'Razorpay payment records. amount is in paise and always comes from the server (never from the client). Rows are written by the backend service role only — no public INSERT/UPDATE/DELETE policies exist (see 006_rls_mentoring.sql). purpose_id points at the paid-for record (a session_bookings id when purpose = mentoring_session).';

CREATE INDEX IF NOT EXISTS idx_payments_user_id ON public.payments (user_id);
CREATE INDEX IF NOT EXISTS idx_payments_razorpay_order_id ON public.payments (razorpay_order_id);

DROP TRIGGER IF EXISTS trg_payments_set_updated_at ON public.payments;
CREATE TRIGGER trg_payments_set_updated_at
  BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- session_bookings
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.session_bookings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mentor_id    uuid NOT NULL REFERENCES public.mentor_profiles (id) ON DELETE CASCADE,
  student_id   uuid NOT NULL,
  duration_min int NOT NULL CHECK (duration_min IN (15, 30, 60)),
  scheduled_at timestamptz NOT NULL,
  price_paise  int NOT NULL DEFAULT 0 CHECK (price_paise >= 0),
  payment_id   uuid REFERENCES public.payments (id),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled', 'completed', 'no_show')),
  meeting_url  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.session_bookings IS
  'A booked mentoring session. price_paise is copied from the mentor profile at booking time (never from the client). payment_id is set once the payment is verified paid. meeting_url is set by the mentor (a link to an external video call); the app never pretends a call is connected when no link exists.';

CREATE INDEX IF NOT EXISTS idx_session_bookings_mentor_id ON public.session_bookings (mentor_id);
CREATE INDEX IF NOT EXISTS idx_session_bookings_student_id ON public.session_bookings (student_id);
CREATE INDEX IF NOT EXISTS idx_session_bookings_scheduled_at ON public.session_bookings (scheduled_at);

DROP TRIGGER IF EXISTS trg_session_bookings_set_updated_at ON public.session_bookings;
CREATE TRIGGER trg_session_bookings_set_updated_at
  BEFORE UPDATE ON public.session_bookings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- session_reviews
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.session_reviews (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  uuid NOT NULL REFERENCES public.session_bookings (id) ON DELETE CASCADE,
  reviewer_id uuid NOT NULL,
  rating      int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_reviews_booking_id_unique UNIQUE (booking_id)
);

COMMENT ON TABLE public.session_reviews IS
  'One review per completed session booking (booking_id is unique). The backend recomputes the mentor rating_avg / rating_count from these rows only.';

CREATE INDEX IF NOT EXISTS idx_session_reviews_booking_id ON public.session_reviews (booking_id);
CREATE INDEX IF NOT EXISTS idx_session_reviews_reviewer_id ON public.session_reviews (reviewer_id);
