-- 024: member-type-first profile fields. Aspiring: expected admission year.
-- Passed out: current position/company on student_profiles (member_type='passed_out').
-- Re-runnable. Do NOT re-run 015 after this.
ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS expected_admission_year int,
  ADD COLUMN IF NOT EXISTS current_position text,
  ADD COLUMN IF NOT EXISTS company text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.student_profiles'::regclass AND conname='student_profiles_expected_admission_year_check') THEN
    ALTER TABLE public.student_profiles ADD CONSTRAINT student_profiles_expected_admission_year_check
      CHECK (expected_admission_year IS NULL OR expected_admission_year BETWEEN 2000 AND 2100);
  END IF;
END $$;
-- Clean stale cross-type fields from before member-type-first logic.
UPDATE public.student_profiles SET college_id=NULL, academic_year=NULL
  WHERE member_type='aspiring_student' AND (college_id IS NOT NULL OR academic_year IS NOT NULL);
UPDATE public.student_profiles SET target_college_id=NULL, target_exam=NULL
  WHERE member_type IN ('current_student','passed_out') AND (target_college_id IS NOT NULL OR target_exam IS NOT NULL);
