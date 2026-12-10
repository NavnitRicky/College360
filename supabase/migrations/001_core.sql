-- ============================================================================
-- College360 — Migration 001: Core schema
-- ============================================================================
-- Creates all core tables for the College360 college discovery / admission
-- platform (see CONTRACT.md). Run this in the Supabase SQL Editor BEFORE
-- 002_rls.sql, then supabase/seed.sql.
--
-- Conventions (per CONTRACT.md):
--   * Every table: id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
--     created_at timestamptz DEFAULT now(), updated_at timestamptz
--     DEFAULT now() where relevant.
--   * College-data tables also carry verification_status (with 'demo' as a
--     valid value), source_url, academic_year and last_updated.
--   * gen_random_uuid() is built into PostgreSQL 13+ (Supabase runs PG 15),
--     so no extension is required.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Helper: keep updated_at current on UPDATE
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.set_updated_at() IS
  'Trigger function: refreshes updated_at on every row UPDATE. Attached to all tables that carry an updated_at column.';

-- ============================================================================
-- universities
-- ============================================================================
CREATE TABLE public.universities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  type        text,
  state       text,
  city        text,
  website     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT universities_name_unique UNIQUE (name)
);

COMMENT ON TABLE public.universities IS
  'Parent universities / affiliating bodies (e.g. University of Delhi). Colleges reference this via colleges.university_id.';

CREATE TRIGGER trg_universities_set_updated_at
  BEFORE UPDATE ON public.universities
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- colleges
-- ============================================================================
CREATE TABLE public.colleges (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                text NOT NULL,
  slug                text NOT NULL,
  university_id       uuid REFERENCES public.universities (id) ON DELETE SET NULL,
  type                text NOT NULL CHECK (type IN ('government', 'private', 'deemed', 'autonomous')),
  state               text NOT NULL,
  city                text NOT NULL,
  district            text,
  address             text,
  website             text,
  email               text,
  phone               text,
  established_year    int CHECK (established_year BETWEEN 1800 AND 2100),
  affiliation         text,
  nirf_rank           int CHECK (nirf_rank IS NULL OR nirf_rank > 0),
  naac_grade          text,
  description         text,
  logo_url            text,
  cover_url           text,
  hostel_available    boolean NOT NULL DEFAULT false,
  -- Verification fields (per CONTRACT.md)
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_url          text,
  academic_year       text,
  last_updated        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT colleges_slug_unique UNIQUE (slug)
);

COMMENT ON TABLE public.colleges IS
  'Core college entity. verification_status=''demo'' marks rows whose numeric fields (fees, ranks, packages) are SAMPLE values — the UI must show a "Demo data — not verified" badge for those.';

CREATE TRIGGER trg_colleges_set_updated_at
  BEFORE UPDATE ON public.colleges
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- college_campuses
-- ============================================================================
CREATE TABLE public.college_campuses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id  uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  name        text NOT NULL,
  address     text,
  city        text,
  state       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_campuses IS
  'Additional campuses of a college (the main campus lives on colleges.address / city / state).';

CREATE TRIGGER trg_college_campuses_set_updated_at
  BEFORE UPDATE ON public.college_campuses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- courses
-- ============================================================================
CREATE TABLE public.courses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  category        text NOT NULL CHECK (category IN (
    'Engineering', 'Medical', 'Management', 'Computer Science', 'Commerce',
    'Arts', 'Science', 'Law', 'Design', 'Agriculture', 'Pharmacy',
    'Architecture', 'Education', 'Diploma', 'Postgraduate', 'Doctoral'
  )),
  degree          text,
  duration_years  numeric(4, 1) CHECK (duration_years IS NULL OR duration_years > 0),
  description     text,
  eligibility     text,
  entrance_exams  text[],
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.courses IS
  'Canonical course catalogue (e.g. B.Tech Computer Science). Colleges link to courses via college_courses.';

CREATE TRIGGER trg_courses_set_updated_at
  BEFORE UPDATE ON public.courses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- specializations
-- ============================================================================
CREATE TABLE public.specializations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id   uuid NOT NULL REFERENCES public.courses (id) ON DELETE CASCADE,
  name        text NOT NULL,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.specializations IS
  'Specializations within a course (e.g. AI & ML under B.Tech Computer Science).';

CREATE TRIGGER trg_specializations_set_updated_at
  BEFORE UPDATE ON public.specializations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- college_courses
-- ============================================================================
CREATE TABLE public.college_courses (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id        uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  course_id         uuid NOT NULL REFERENCES public.courses (id) ON DELETE CASCADE,
  specialization_id uuid REFERENCES public.specializations (id) ON DELETE SET NULL,
  fees_annual       int CHECK (fees_annual IS NULL OR fees_annual >= 0),
  intake            int CHECK (intake IS NULL OR intake >= 0),
  duration_years    numeric(4, 1) CHECK (duration_years IS NULL OR duration_years > 0),
  eligibility       text,
  -- Verification fields (per CONTRACT.md)
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_url        text,
  academic_year     text,
  last_updated      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_courses IS
  'A college offering a course (optionally a specialization), with per-college fees, intake and eligibility.';

-- Uniqueness must treat NULL specialization as a real value, otherwise two
-- rows (college, course, NULL) could coexist. NULLS NOT DISTINCT (PG 15+)
-- makes NULL equal NULL for this index.
CREATE UNIQUE INDEX college_courses_unique_idx
  ON public.college_courses (college_id, course_id, specialization_id)
  NULLS NOT DISTINCT;

CREATE TRIGGER trg_college_courses_set_updated_at
  BEFORE UPDATE ON public.college_courses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- course_fees
-- ============================================================================
CREATE TABLE public.course_fees (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  course_id           uuid NOT NULL REFERENCES public.courses (id) ON DELETE CASCADE,
  tuition_annual      int CHECK (tuition_annual IS NULL OR tuition_annual >= 0),
  hostel_annual       int CHECK (hostel_annual IS NULL OR hostel_annual >= 0),
  mess_annual         int CHECK (mess_annual IS NULL OR mess_annual >= 0),
  exam_fee            int CHECK (exam_fee IS NULL OR exam_fee >= 0),
  transport_annual    int CHECK (transport_annual IS NULL OR transport_annual >= 0),
  other_charges       int CHECK (other_charges IS NULL OR other_charges >= 0),
  academic_year       text,
  -- Verification fields (per CONTRACT.md)
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_url          text,
  last_updated        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.course_fees IS
  'Detailed fee breakdown (tuition, hostel, mess, exam, transport, other) for a college + course, per academic year.';

CREATE TRIGGER trg_course_fees_set_updated_at
  BEFORE UPDATE ON public.course_fees
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- placement_reports
-- ============================================================================
CREATE TABLE public.placement_reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  academic_year       text NOT NULL,
  placement_percentage numeric(5, 2) CHECK (placement_percentage IS NULL OR (placement_percentage >= 0 AND placement_percentage <= 100)),
  highest_package_lpa numeric(6, 2) CHECK (highest_package_lpa IS NULL OR highest_package_lpa >= 0),
  average_package_lpa numeric(6, 2) CHECK (average_package_lpa IS NULL OR average_package_lpa >= 0),
  median_package_lpa  numeric(6, 2) CHECK (median_package_lpa IS NULL OR median_package_lpa >= 0),
  -- Verification fields (per CONTRACT.md)
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_url          text,
  last_updated        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.placement_reports IS
  'Placement statistics for a college in one academic year. Demo rows carry SAMPLE package figures — never present them as real.';

CREATE TRIGGER trg_placement_reports_set_updated_at
  BEFORE UPDATE ON public.placement_reports
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- recruiters
-- ============================================================================
CREATE TABLE public.recruiters (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id  uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  name        text NOT NULL,
  sector      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.recruiters IS
  'Companies that recruit from a college.';

CREATE TRIGGER trg_recruiters_set_updated_at
  BEFORE UPDATE ON public.recruiters
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- entrance_exams
-- ============================================================================
CREATE TABLE public.entrance_exams (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                text NOT NULL,
  slug                text NOT NULL,
  conducting_body     text,
  description         text,
  eligibility         text,
  exam_pattern        text,
  website             text,
  -- Verification fields (per CONTRACT.md)
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_url          text,
  academic_year       text,
  last_updated        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entrance_exams_slug_unique UNIQUE (slug)
);

COMMENT ON TABLE public.entrance_exams IS
  'Entrance exams (JEE Main, NEET, CUET, ...). Seeded rows are demo: dates and details must be verified against official sources before production use.';

CREATE TRIGGER trg_entrance_exams_set_updated_at
  BEFORE UPDATE ON public.entrance_exams
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- exam_dates
-- ============================================================================
CREATE TABLE public.exam_dates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id     uuid NOT NULL REFERENCES public.entrance_exams (id) ON DELETE CASCADE,
  event_name  text NOT NULL,
  event_date  date,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.exam_dates IS
  'Key dates for an entrance exam (registration, exam, result, ...). Seeded dates are SAMPLE dates, labelled as such in the description — never present them as official dates.';

CREATE TRIGGER trg_exam_dates_set_updated_at
  BEFORE UPDATE ON public.exam_dates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- scholarships
-- ============================================================================
CREATE TABLE public.scholarships (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                text NOT NULL,
  provider            text,
  category            text,
  benefits            text,
  eligibility         text,
  deadline            date,
  official_link       text,
  -- Verification fields (per CONTRACT.md)
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_url          text,
  academic_year       text,
  last_updated        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.scholarships IS
  'Scholarships and financial-aid schemes. Seeded rows are demo.';

CREATE TRIGGER trg_scholarships_set_updated_at
  BEFORE UPDATE ON public.scholarships
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- reviews
-- ============================================================================
CREATE TABLE public.reviews (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  user_id             uuid,
  rating              int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  category            text,
  title               text,
  body                text,
  academic_year       text,
  -- Verification fields (per CONTRACT.md)
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_url          text,
  last_updated        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.reviews IS
  'Student / alumni reviews of a college. user_id references Supabase Auth users (auth.users) but is kept as a plain uuid with no FK so auth and app schemas stay decoupled.';

CREATE TRIGGER trg_reviews_set_updated_at
  BEFORE UPDATE ON public.reviews
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- saved_colleges (user data)
-- ============================================================================
CREATE TABLE public.saved_colleges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  college_id  uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_colleges_user_college_unique UNIQUE (user_id, college_id)
);

COMMENT ON TABLE public.saved_colleges IS
  'Colleges bookmarked by a user. user_id is a Supabase Auth user id (auth.uid()); RLS restricts rows to their owner.';

CREATE TRIGGER trg_saved_colleges_set_updated_at
  BEFORE UPDATE ON public.saved_colleges
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- saved_comparisons (user data)
-- ============================================================================
CREATE TABLE public.saved_comparisons (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  name        text,
  college_ids uuid[] NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_comparisons_college_ids_count CHECK (cardinality(college_ids) BETWEEN 2 AND 5)
);

COMMENT ON TABLE public.saved_comparisons IS
  'Saved college comparisons (2–5 colleges) owned by a user. RLS restricts rows to their owner. college_ids holds college ids; there is no FK on array elements.';

CREATE TRIGGER trg_saved_comparisons_set_updated_at
  BEFORE UPDATE ON public.saved_comparisons
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- data_sources
-- ============================================================================
CREATE TABLE public.data_sources (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  url         text,
  type        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.data_sources IS
  'Registry of sources our college data comes from (official sites, NIRF, brochures, ...), used to back verification_status claims.';

CREATE TRIGGER trg_data_sources_set_updated_at
  BEFORE UPDATE ON public.data_sources
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- data_verification_history (service_role only — no public RLS policies)
-- ============================================================================
CREATE TABLE public.data_verification_history (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL,
  entity_id   uuid,
  status      text CHECK (status IN (
    'officially_verified', 'independently_corroborated', 'college_reported',
    'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
  )),
  verified_by text,
  verified_at timestamptz,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.data_verification_history IS
  'Audit trail of verification decisions per entity (college, course, fee, ...). Service-role access only; no public RLS policies (see 002_rls.sql).';

-- ============================================================================
-- audit_logs (service_role only — no public RLS policies)
-- ============================================================================
CREATE TABLE public.audit_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid,
  action      text NOT NULL,
  entity_type text,
  entity_id   uuid,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.audit_logs IS
  'Append-only log of consequential actions (admin edits, verification changes, ...). Service-role access only; no public RLS policies (see 002_rls.sql).';

-- ============================================================================
-- Indexes
-- ============================================================================
-- Foreign keys (every FK column gets an index)
CREATE INDEX idx_colleges_university_id        ON public.colleges (university_id);
CREATE INDEX idx_college_campuses_college_id   ON public.college_campuses (college_id);
CREATE INDEX idx_specializations_course_id     ON public.specializations (course_id);
CREATE INDEX idx_college_courses_college_id    ON public.college_courses (college_id);
CREATE INDEX idx_college_courses_course_id     ON public.college_courses (course_id);
CREATE INDEX idx_college_courses_specialization_id ON public.college_courses (specialization_id);
CREATE INDEX idx_course_fees_college_id        ON public.course_fees (college_id);
CREATE INDEX idx_course_fees_course_id         ON public.course_fees (course_id);
CREATE INDEX idx_placement_reports_college_id  ON public.placement_reports (college_id);
CREATE INDEX idx_recruiters_college_id         ON public.recruiters (college_id);
CREATE INDEX idx_exam_dates_exam_id            ON public.exam_dates (exam_id);
CREATE INDEX idx_reviews_college_id            ON public.reviews (college_id);
CREATE INDEX idx_reviews_user_id               ON public.reviews (user_id);
CREATE INDEX idx_saved_colleges_user_id        ON public.saved_colleges (user_id);
CREATE INDEX idx_saved_colleges_college_id     ON public.saved_colleges (college_id);
CREATE INDEX idx_saved_comparisons_user_id     ON public.saved_comparisons (user_id);
CREATE INDEX idx_data_verification_history_entity ON public.data_verification_history (entity_type, entity_id);
CREATE INDEX idx_audit_logs_entity             ON public.audit_logs (entity_type, entity_id);
CREATE INDEX idx_audit_logs_user_id            ON public.audit_logs (user_id);

-- Query patterns from the API (per CONTRACT.md)
CREATE INDEX idx_colleges_state_city_type      ON public.colleges (state, city, type);
CREATE INDEX idx_colleges_nirf_rank            ON public.colleges (nirf_rank);
CREATE INDEX idx_courses_category              ON public.courses (category);
CREATE INDEX idx_colleges_verification_status  ON public.colleges (verification_status);
CREATE INDEX idx_college_courses_verification_status ON public.college_courses (verification_status);
