-- ============================================================================
-- College360 — Migration 007: Admissions (Phase 4, brief §16–19)
-- ============================================================================
-- Run AFTER 005_mentoring.sql (Phase 3) — applications.payment_id
-- references public.payments, which 005 creates. Run BEFORE
-- 008_rls_admissions.sql.
--
-- Tables: admission_information (per-college admission facts), applications
-- (multi-college applications with Razorpay-paid application fees),
-- application_documents, application_status_history, counselling_records,
-- counselling_preferences, cutoffs.
--
-- Conventions (per CONTRACT.md + Phase 2):
--   * Every table: id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
--     created_at timestamptz NOT NULL DEFAULT now(), updated_at
--     timestamptz NOT NULL DEFAULT now() where relevant, with a BEFORE
--     UPDATE trigger reusing public.set_updated_at() from 001.
--   * user ids are plain uuid with NO FK to auth.users.
--   * college_id references public.colleges (id) ON DELETE SET NULL
--     unless stated otherwise.
--   * This file is RE-RUNNABLE: CREATE TABLE IF NOT EXISTS,
--     CREATE INDEX IF NOT EXISTS, DROP TRIGGER IF EXISTS before
--     CREATE TRIGGER. It seeds NOTHING — cutoffs, fees and admission
--     facts start empty and are filled by admins / official sources only.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Shared verification-status check values (same 8 values as 001/003)
-- ---------------------------------------------------------------------------
-- admission_information + cutoffs carry verification_status with the same
-- CHECK list as the Phase 1 college-data tables. The CHECK is written out
-- per table (Postgres has no reusable CHECK type here).

-- ============================================================================
-- admission_information — one row per college
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.admission_information (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id           uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  application_fee      int NOT NULL DEFAULT 0 CHECK (application_fee >= 0),
  admission_process    text,
  eligibility          text,
  documents_required   text[] NOT NULL DEFAULT '{}',
  counselling_info     text,
  application_deadline date,
  application_url      text,
  academic_year        text,
  verification_status  text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_url           text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admission_information_college_unique UNIQUE (college_id)
);

COMMENT ON TABLE public.admission_information IS
  'Per-college admission facts (fee in rupees, 0 = free; process, eligibility, required documents, deadline, apply URL). One row per college. Verification status follows the Phase 1 college-data values; rows start as pending_verification and are only upgraded from an official source.';

CREATE INDEX IF NOT EXISTS idx_admission_information_deadline
  ON public.admission_information (application_deadline);

DROP TRIGGER IF EXISTS trg_admission_information_set_updated_at ON public.admission_information;
CREATE TRIGGER trg_admission_information_set_updated_at
  BEFORE UPDATE ON public.admission_information
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- applications — one application per user per college + course
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.applications (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL,
  college_id         uuid NOT NULL REFERENCES public.colleges (id),
  course_id          uuid REFERENCES public.courses (id) ON DELETE SET NULL,
  status             text NOT NULL DEFAULT 'draft'
    CHECK (status IN (
      'draft', 'submitted', 'payment_pending', 'under_review',
      'documents_required', 'shortlisted', 'interview_scheduled',
      'offer_received', 'accepted', 'rejected', 'withdrawn'
    )),
  payment_id         uuid REFERENCES public.payments (id) ON DELETE SET NULL,
  application_number text NOT NULL,
  personal_details   jsonb NOT NULL DEFAULT '{}',
  academic_details   jsonb NOT NULL DEFAULT '{}',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT applications_number_unique UNIQUE (application_number)
);

COMMENT ON TABLE public.applications IS
  'Student applications to colleges. application_number is generated by the backend (C360-<year>-<6 alphanumerics>). payment_id points at the Phase 3 payments row for the application fee (NULL for free applications). Status transitions are enforced server-side (see backend/src/routes/applications.ts); a withdrawn application blocks re-application to the same college + course by design.';

CREATE INDEX IF NOT EXISTS idx_applications_user_id ON public.applications (user_id);
CREATE INDEX IF NOT EXISTS idx_applications_college_id ON public.applications (college_id);

-- One application per user per college + course. NULLS NOT DISTINCT so the
-- rule also holds when course_id is NULL (a plain UNIQUE would let two
-- NULL-course applications through, because Postgres treats NULLs as
-- distinct in unique constraints).
CREATE UNIQUE INDEX IF NOT EXISTS idx_applications_user_college_course_unique
  ON public.applications (user_id, college_id, course_id) NULLS NOT DISTINCT;

DROP TRIGGER IF EXISTS trg_applications_set_updated_at ON public.applications;
CREATE TRIGGER trg_applications_set_updated_at
  BEFORE UPDATE ON public.applications
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- application_documents — files uploaded for an application
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.application_documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES public.applications (id) ON DELETE CASCADE,
  document_type text NOT NULL,
  storage_path  text NOT NULL,
  file_name     text NOT NULL,
  file_size     int NOT NULL CHECK (file_size > 0),
  mime_type     text NOT NULL,
  uploaded_by   uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.application_documents IS
  'Documents attached to an application. Files live in the private Supabase Storage bucket "application-documents" (created by hand in the dashboard); storage_path is the object path inside that bucket. Only pdf/jpg/jpeg/png up to 10 MB are accepted (enforced server-side).';

CREATE INDEX IF NOT EXISTS idx_application_documents_application_id
  ON public.application_documents (application_id);

-- ============================================================================
-- application_status_history — audit trail of status changes
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.application_status_history (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES public.applications (id) ON DELETE CASCADE,
  from_status    text,
  to_status      text NOT NULL,
  changed_by     uuid,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.application_status_history IS
  'Append-only audit trail: one row per status transition on an application, written by the backend whenever a transition happens. from_status is NULL for the initial draft row.';

CREATE INDEX IF NOT EXISTS idx_application_status_history_application_id
  ON public.application_status_history (application_id);

-- ============================================================================
-- counselling_records — one counselling tracker per user + exam + year
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.counselling_records (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL,
  exam             text NOT NULL,
  rank             int CHECK (rank IS NULL OR rank > 0),
  category         text,
  year             int NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  current_round    int NOT NULL DEFAULT 1 CHECK (current_round >= 1),
  allotment_status text NOT NULL DEFAULT 'none'
    CHECK (allotment_status IN ('none', 'allotted', 'accepted', 'upgraded', 'withdrawn')),
  document_verified boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT counselling_records_user_exam_year_unique UNIQUE (user_id, exam, year)
);

COMMENT ON TABLE public.counselling_records IS
  'Counselling tracker: the user''s rank / category / year for one entrance exam, plus the current round, allotment status and whether documents are verified. One record per user + exam + year (re-saving the same exam/year updates the record).';

CREATE INDEX IF NOT EXISTS idx_counselling_records_user_id ON public.counselling_records (user_id);

DROP TRIGGER IF EXISTS trg_counselling_records_set_updated_at ON public.counselling_records;
CREATE TRIGGER trg_counselling_records_set_updated_at
  BEFORE UPDATE ON public.counselling_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- counselling_preferences — ordered college/course choices per record
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.counselling_preferences (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id        uuid NOT NULL REFERENCES public.counselling_records (id) ON DELETE CASCADE,
  college_id       uuid NOT NULL REFERENCES public.colleges (id),
  course_id        uuid REFERENCES public.courses (id) ON DELETE SET NULL,
  preference_order int NOT NULL CHECK (preference_order >= 1),
  status           text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'allotted', 'accepted', 'rejected')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT counselling_preferences_record_order_unique UNIQUE (record_id, preference_order)
);

COMMENT ON TABLE public.counselling_preferences IS
  'Ordered preference list for one counselling record (1 = first choice). Reordering rewrites preference_order; deleting a preference renumbers the rest.';

CREATE INDEX IF NOT EXISTS idx_counselling_preferences_record_id
  ON public.counselling_preferences (record_id);

-- ============================================================================
-- cutoffs — published closing ranks, admin-entered only
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.cutoffs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id),
  course_id           uuid REFERENCES public.courses (id) ON DELETE SET NULL,
  exam                text NOT NULL,
  category            text,
  year                int NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  round               text,
  cutoff_rank         int NOT NULL CHECK (cutoff_rank > 0),
  source_url          text,
  academic_year       text,
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.cutoffs IS
  'Published closing ranks per college + course + exam + year + round. Starts EMPTY — rows are added only by a super admin from officially published values (see backend/src/routes/cutoffs.ts). Never seeded, never invented.';

CREATE INDEX IF NOT EXISTS idx_cutoffs_college_course_exam_year
  ON public.cutoffs (college_id, course_id, exam, year);

DROP TRIGGER IF EXISTS trg_cutoffs_set_updated_at ON public.cutoffs;
CREATE TRIGGER trg_cutoffs_set_updated_at
  BEFORE UPDATE ON public.cutoffs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
