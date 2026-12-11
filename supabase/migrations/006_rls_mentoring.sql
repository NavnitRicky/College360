-- ============================================================================
-- College360 — Migration 006: Row Level Security for mentoring (Phase 3)
-- ============================================================================
-- Run AFTER 005_mentoring.sql in the Supabase SQL Editor.
--
-- RE-RUNNABLE: every CREATE POLICY is preceded by DROP POLICY IF EXISTS,
-- so this file can be run again safely after a partial failure.
--
-- Policy model (brief §13):
--   * mentor_profiles: public SELECT only where is_mentor = true;
--     INSERT / UPDATE by the owner only (auth.uid() = user_id). No
--     DELETE policy — a mentor unlists by setting is_mentor = false.
--   * mentor_availability: public SELECT; INSERT / UPDATE / DELETE by
--     the mentor owner only (via mentor_profiles.user_id = auth.uid()).
--   * session_bookings: SELECT / UPDATE for participants only
--     (student_id = auth.uid() OR the mentor's user_id = auth.uid());
--     INSERT by an authenticated student; NO DELETE policy.
--   * session_reviews: public SELECT; INSERT by the reviewer only
--     (auth.uid() = reviewer_id). No UPDATE / DELETE — reviews are final.
--   * payments: SELECT of own rows only (auth.uid() = user_id). NO
--     public INSERT / UPDATE / DELETE — payments are written by the
--     backend service role only.
--   * Deliberately no policies = service-role only, as in 002_rls.sql:
--     service_role bypasses RLS entirely, so the backend can still write
--     to every table while anon / authenticated users cannot.
--
-- Note: the backend API enforces the same rules with the service-role
-- client (it is the source of truth for booking/payment state); these
-- policies protect direct Supabase access from the browser.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Enable RLS on every new table
-- ---------------------------------------------------------------------------
ALTER TABLE public.mentor_profiles     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mentor_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_bookings    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_reviews     ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- mentor_profiles
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS mentor_profiles_public_select ON public.mentor_profiles;
CREATE POLICY mentor_profiles_public_select ON public.mentor_profiles
  FOR SELECT USING (is_mentor = true);

DROP POLICY IF EXISTS mentor_profiles_insert_owner ON public.mentor_profiles;
CREATE POLICY mentor_profiles_insert_owner ON public.mentor_profiles
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS mentor_profiles_update_owner ON public.mentor_profiles;
CREATE POLICY mentor_profiles_update_owner ON public.mentor_profiles
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- mentor_availability
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS mentor_availability_public_select ON public.mentor_availability;
CREATE POLICY mentor_availability_public_select ON public.mentor_availability
  FOR SELECT USING (true);

DROP POLICY IF EXISTS mentor_availability_insert_owner ON public.mentor_availability;
CREATE POLICY mentor_availability_insert_owner ON public.mentor_availability
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.mentor_profiles mp
      WHERE mp.id = mentor_availability.mentor_id AND mp.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS mentor_availability_update_owner ON public.mentor_availability;
CREATE POLICY mentor_availability_update_owner ON public.mentor_availability
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM public.mentor_profiles mp
      WHERE mp.id = mentor_availability.mentor_id AND mp.user_id = auth.uid()
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.mentor_profiles mp
      WHERE mp.id = mentor_availability.mentor_id AND mp.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS mentor_availability_delete_owner ON public.mentor_availability;
CREATE POLICY mentor_availability_delete_owner ON public.mentor_availability
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.mentor_profiles mp
      WHERE mp.id = mentor_availability.mentor_id AND mp.user_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- payments — own rows readable only; all writes are service-role only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS payments_select_own ON public.payments;
CREATE POLICY payments_select_own ON public.payments
  FOR SELECT USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- session_bookings — participants only; INSERT by an authenticated student
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS session_bookings_select_participant ON public.session_bookings;
CREATE POLICY session_bookings_select_participant ON public.session_bookings
  FOR SELECT USING (
    auth.uid() = student_id
    OR EXISTS (
      SELECT 1 FROM public.mentor_profiles mp
      WHERE mp.id = session_bookings.mentor_id AND mp.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS session_bookings_insert_student ON public.session_bookings;
CREATE POLICY session_bookings_insert_student ON public.session_bookings
  FOR INSERT WITH CHECK (auth.uid() = student_id);

DROP POLICY IF EXISTS session_bookings_update_participant ON public.session_bookings;
CREATE POLICY session_bookings_update_participant ON public.session_bookings
  FOR UPDATE USING (
    auth.uid() = student_id
    OR EXISTS (
      SELECT 1 FROM public.mentor_profiles mp
      WHERE mp.id = session_bookings.mentor_id AND mp.user_id = auth.uid()
    )
  ) WITH CHECK (
    auth.uid() = student_id
    OR EXISTS (
      SELECT 1 FROM public.mentor_profiles mp
      WHERE mp.id = session_bookings.mentor_id AND mp.user_id = auth.uid()
    )
  );

-- No DELETE policy on session_bookings — a booking is cancelled, never deleted.

-- ---------------------------------------------------------------------------
-- session_reviews — public read; INSERT by the reviewer only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS session_reviews_public_select ON public.session_reviews;
CREATE POLICY session_reviews_public_select ON public.session_reviews
  FOR SELECT USING (true);

DROP POLICY IF EXISTS session_reviews_insert_reviewer ON public.session_reviews;
CREATE POLICY session_reviews_insert_reviewer ON public.session_reviews
  FOR INSERT WITH CHECK (auth.uid() = reviewer_id);

-- No UPDATE / DELETE policies on session_reviews — reviews are final.
