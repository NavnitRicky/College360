-- ============================================================================
-- College360 — Migration 019: Student networking & mentorship discovery
-- ============================================================================
-- Run AFTER 018_student_connect_premium.sql in the Supabase SQL Editor.
-- Do NOT re-run 015_grants.sql after 016-018 (or after this) without
-- re-running 016 afterwards — 015's blanket grants undo column privacy.
--
-- What this adds (LinkedIn-style member discovery):
--   * student_profiles.member_type — 'current_student' (default, so every
--     existing row keeps its current meaning) or 'aspiring_student'
--     (pre-admission / competitive-exam preparation). Alumni keep their
--     own alumni_profiles table; the API reports them as member_type
--     'alumni' without a column here.
--   * student_profiles.target_college_id — the college an aspiring
--     student is aiming for (nullable FK, ON DELETE SET NULL). The
--     backend only ever exposes it when that college is published
--     (status='published'), same rule as college_id.
--   * student_profiles.target_exam — free-text exam being prepared for
--     (e.g. 'JEE Main', 'NEET', 'CUET'), length-capped.
--
-- Profile fields skills / interests / achievements / bio already exist
-- since 003_networking.sql — nothing to add for them here.
--
-- Privacy: the new columns are public-profile fields by design (they are
-- what Discover shows). student_profiles keeps its existing exposure
-- model unchanged: RLS from 004 (public SELECT only where
-- is_public = true; owner writes) plus the table-level grants from 015.
-- No new grants are issued and no private column is widened — email /
-- phone / registration numbers do not exist on this table.
--
-- Mutual connections and followers/following lists need NO schema: they
-- are computed by the backend from student_follows (011) and accepted
-- student_connections (003), counting only public profiles.
--
-- RE-RUNNABLE: ADD COLUMN IF NOT EXISTS / CREATE INDEX IF NOT EXISTS and
-- a guarded DO block for the CHECK constraints, so this file can be run
-- again safely after a partial failure. No seed data.
-- ============================================================================

ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS member_type text NOT NULL DEFAULT 'current_student',
  ADD COLUMN IF NOT EXISTS target_college_id uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS target_exam text;

-- CHECK constraints added via guarded DO blocks so re-runs do not fail
-- on "constraint already exists".
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.student_profiles'::regclass
      AND conname = 'student_profiles_member_type_check'
  ) THEN
    ALTER TABLE public.student_profiles
      ADD CONSTRAINT student_profiles_member_type_check
      CHECK (member_type IN ('current_student', 'aspiring_student'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.student_profiles'::regclass
      AND conname = 'student_profiles_target_exam_length_check'
  ) THEN
    ALTER TABLE public.student_profiles
      ADD CONSTRAINT student_profiles_target_exam_length_check
      CHECK (target_exam IS NULL OR char_length(target_exam) <= 100);
  END IF;
END $$;

COMMENT ON COLUMN public.student_profiles.member_type IS
  'current_student = enrolled at college_id; aspiring_student = pre-admission / exam preparation, shown in Discover with target_college_id / target_exam instead of an enrolled college. Set by the member on their own profile; never a verification or role claim.';
COMMENT ON COLUMN public.student_profiles.target_college_id IS
  'College an aspiring student is aiming for. Backend exposes id+name only when the college is published (approval workflow), exactly like college_id.';
COMMENT ON COLUMN public.student_profiles.target_exam IS
  'Exam an aspiring student is preparing for (free text, max 100 chars, e.g. JEE Main / NEET / CUET). Public profile field.';

-- Discover filters: member type, and aspiring students by target college.
CREATE INDEX IF NOT EXISTS idx_student_profiles_member_type
  ON public.student_profiles (member_type);
CREATE INDEX IF NOT EXISTS idx_student_profiles_target_college_id
  ON public.student_profiles (target_college_id);
