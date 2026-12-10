-- ============================================================================
-- College360 — Migration 002: Row Level Security
-- ============================================================================
-- Run AFTER 001_core.sql in the Supabase SQL Editor.
--
-- Policy model (per CONTRACT.md):
--   * Public READ (anon + authenticated) on all college-data / catalogue
--     tables: colleges, universities, college_campuses, courses,
--     specializations, college_courses, course_fees, placement_reports,
--     recruiters, entrance_exams, exam_dates, scholarships, reviews,
--     data_sources.
--   * saved_colleges / saved_comparisons: the owner only
--     (auth.uid() = user_id), SELECT / INSERT / DELETE, authenticated role.
--   * NO public INSERT / UPDATE / DELETE policies on college-data tables —
--     writes go through the service_role key (backend) only. In Supabase,
--     service_role bypasses RLS entirely, so no policy is needed for it.
--   * audit_logs / data_verification_history: RLS enabled, NO policies at
--     all — only service_role can touch them.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Enable RLS on every table
-- ---------------------------------------------------------------------------
ALTER TABLE public.universities               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.colleges                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_campuses           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.specializations            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_courses            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_fees                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.placement_reports          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recruiters                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entrance_exams             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_dates                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scholarships               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_colleges             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_comparisons          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_sources               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_verification_history  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs                 ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Public SELECT (anon + authenticated) on college-data / catalogue tables
-- ---------------------------------------------------------------------------
CREATE POLICY "Public read access" ON public.universities
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.colleges
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.college_campuses
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.courses
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.specializations
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.college_courses
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.course_fees
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.placement_reports
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.recruiters
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.entrance_exams
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.exam_dates
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.scholarships
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.reviews
  FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Public read access" ON public.data_sources
  FOR SELECT TO anon, authenticated USING (true);

-- ---------------------------------------------------------------------------
-- saved_colleges — owner only (authenticated)
-- ---------------------------------------------------------------------------
CREATE POLICY "Users can view their own saved colleges" ON public.saved_colleges
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "Users can save colleges" ON public.saved_colleges
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can remove their own saved colleges" ON public.saved_colleges
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- saved_comparisons — owner only (authenticated)
-- ---------------------------------------------------------------------------
CREATE POLICY "Users can view their own saved comparisons" ON public.saved_comparisons
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "Users can save comparisons" ON public.saved_comparisons
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can remove their own saved comparisons" ON public.saved_comparisons
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Deliberately NO policies (service_role only):
--   * No INSERT / UPDATE / DELETE on any college-data table above.
--   * No policies at all on public.audit_logs and
--     public.data_verification_history.
-- service_role bypasses RLS, so the backend (service-role key) can still
-- write to every table, while anon / authenticated users cannot.
-- ---------------------------------------------------------------------------
