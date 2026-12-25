-- ============================================================================
-- College360 — Migration 022: Passed-out member type
-- ============================================================================
-- Run AFTER 021_chat_media_requests_admin.sql in the Supabase SQL Editor.
-- Do NOT re-run 015_grants.sql after this (its blanket grants undo the
-- column privacy added by 016-021).
--
-- What this adds:
--   * student_profiles.member_type may now also be 'passed_out'
--     (graduated from college_id; shown in Discover People with that
--     college, like a current student — not with a target college/exam).
--     Only the CHECK constraint changes; no new columns, no new grants.
--     Passed-out members are NOT Verified Student Connect mentor
--     eligible — the backend blocks mentor applications from profiles
--     marked passed_out/aspiring (only enrolled students can mentor).
--
-- RE-RUNNABLE: drops and recreates the one CHECK constraint.
-- ============================================================================

ALTER TABLE public.student_profiles
  DROP CONSTRAINT IF EXISTS student_profiles_member_type_check;

ALTER TABLE public.student_profiles
  ADD CONSTRAINT student_profiles_member_type_check
  CHECK (member_type IN ('current_student', 'aspiring_student', 'passed_out'));

COMMENT ON COLUMN public.student_profiles.member_type IS
  'current_student = enrolled at college_id; aspiring_student = pre-admission / exam preparation, shown in Discover with target_college_id / target_exam; passed_out = graduated from college_id, shown in Discover with that college. Set by the member on their own profile; never a verification or role claim.';
