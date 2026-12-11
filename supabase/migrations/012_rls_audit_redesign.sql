-- ============================================================================
-- College360 — Migration 012: RLS for Audit + Redesign (Phase 5 follow-up)
-- ============================================================================
-- Run AFTER 011_audit_redesign.sql in the Supabase SQL Editor.
--
-- Policy model:
--   * notifications: owner-only SELECT / UPDATE (a user reads and marks
--     read only their own rows). NO public INSERT / DELETE — rows are
--     written by the backend (service role) only.
--   * student_follows: public SELECT (anon + authenticated, all rows —
--     follower counts are public); INSERT / DELETE by the follower only
--     (authenticated, auth.uid() = follower_id). No UPDATE policy —
--     a follow row is never edited, only created or deleted.
--   * roommate_listings: public SELECT where status = 'open', plus a
--     user's own rows whatever their status; INSERT / UPDATE / DELETE
--     by the owner only (authenticated, auth.uid() = user_id).
--   * college_events (created in 009_admin.sql, previously service-role
--     only): public SELECT on all rows — events are meant to be
--     discovered (GET /api/events). Writes stay service-role only
--     (college admins via the backend).
--   * event_registrations (created in 009_admin.sql, previously
--     service-role only): SELECT of own rows only; INSERT / DELETE by
--     the owner only (authenticated, auth.uid() = user_id). No UPDATE.
--   * community_posts.post_type (added in 011): no new policy — the
--     public SELECT from 004_rls_networking.sql already covers the new
--     column.
--
-- Deliberately no policies = service-role only, as in 002_rls.sql:
-- service_role bypasses RLS entirely, so the backend can still write
-- to every table while anon / authenticated users cannot.
--
-- RE-RUNNABLE: ALTER TABLE ... ENABLE ROW LEVEL SECURITY is idempotent,
-- and every CREATE POLICY is preceded by DROP POLICY IF EXISTS, so this
-- file can be run again safely after a partial failure.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Enable RLS on every new / newly opened table
-- ---------------------------------------------------------------------------
ALTER TABLE public.notifications       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_follows     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roommate_listings   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_registrations ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- notifications — owner only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Own notifications can be read" ON public.notifications;
CREATE POLICY "Own notifications can be read"
  ON public.notifications FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Own notifications can be marked read" ON public.notifications;
CREATE POLICY "Own notifications can be marked read"
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- No INSERT / DELETE policies: the backend (service role) writes rows.

-- ---------------------------------------------------------------------------
-- student_follows — public read, follower-only writes
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Follows are publicly readable" ON public.student_follows;
CREATE POLICY "Follows are publicly readable"
  ON public.student_follows FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Users can follow others" ON public.student_follows;
CREATE POLICY "Users can follow others"
  ON public.student_follows FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = follower_id);

DROP POLICY IF EXISTS "Users can unfollow" ON public.student_follows;
CREATE POLICY "Users can unfollow"
  ON public.student_follows FOR DELETE
  TO authenticated
  USING (auth.uid() = follower_id);

-- No UPDATE policy: a follow row is never edited.

-- ---------------------------------------------------------------------------
-- roommate_listings — public read of open listings + own rows, owner writes
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Open listings and own listings are readable" ON public.roommate_listings;
CREATE POLICY "Open listings and own listings are readable"
  ON public.roommate_listings FOR SELECT
  TO anon, authenticated
  USING (status = 'open' OR auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners can create listings" ON public.roommate_listings;
CREATE POLICY "Owners can create listings"
  ON public.roommate_listings FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners can update their listings" ON public.roommate_listings;
CREATE POLICY "Owners can update their listings"
  ON public.roommate_listings FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners can delete their listings" ON public.roommate_listings;
CREATE POLICY "Owners can delete their listings"
  ON public.roommate_listings FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- college_events — public read (discovery); writes stay service-role only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Events are publicly readable" ON public.college_events;
CREATE POLICY "Events are publicly readable"
  ON public.college_events FOR SELECT
  TO anon, authenticated
  USING (true);

-- No INSERT / UPDATE / DELETE policies: college admins manage events
-- through the backend (service role) only.

-- ---------------------------------------------------------------------------
-- event_registrations — own rows only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Own event registrations can be read" ON public.event_registrations;
CREATE POLICY "Own event registrations can be read"
  ON public.event_registrations FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can register for events" ON public.event_registrations;
CREATE POLICY "Users can register for events"
  ON public.event_registrations FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can cancel their registrations" ON public.event_registrations;
CREATE POLICY "Users can cancel their registrations"
  ON public.event_registrations FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- No UPDATE policy: a registration is never edited.

-- ---------------------------------------------------------------------------
-- Profile photos — Storage bucket `profile-photos` (commented, see note)
-- ---------------------------------------------------------------------------
-- The backend issues signed upload URLs for a PUBLIC bucket named
-- `profile-photos` (create it in the dashboard first: Storage -> New
-- bucket -> name `profile-photos` -> PUBLIC bucket, because profile
-- photos are meant to be visible). The policies below let anyone read
-- photos in that bucket while only the owning user can upload / update /
-- delete their own files (paths are `<userId>/...`). They are commented
-- out so this migration never fails when the bucket does not exist yet:
-- uncomment and run this block AFTER creating the bucket. The DO block
-- itself also guards on the bucket existing, so re-running it is safe.
--
-- DO $$
-- BEGIN
--   IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'profile-photos') THEN
--     DROP POLICY IF EXISTS "Profile photos are publicly readable" ON storage.objects;
--     CREATE POLICY "Profile photos are publicly readable"
--       ON storage.objects FOR SELECT
--       TO anon, authenticated
--       USING (bucket_id = 'profile-photos');
--
--     DROP POLICY IF EXISTS "Users can upload their own profile photo" ON storage.objects;
--     CREATE POLICY "Users can upload their own profile photo"
--       ON storage.objects FOR INSERT
--       TO authenticated
--       WITH CHECK (bucket_id = 'profile-photos' AND (storage.foldername(name))[1] = auth.uid()::text);
--
--     DROP POLICY IF EXISTS "Users can update their own profile photo" ON storage.objects;
--     CREATE POLICY "Users can update their own profile photo"
--       ON storage.objects FOR UPDATE
--       TO authenticated
--       USING (bucket_id = 'profile-photos' AND (storage.foldername(name))[1] = auth.uid()::text)
--       WITH CHECK (bucket_id = 'profile-photos' AND (storage.foldername(name))[1] = auth.uid()::text);
--
--     DROP POLICY IF EXISTS "Users can delete their own profile photo" ON storage.objects;
--     CREATE POLICY "Users can delete their own profile photo"
--       ON storage.objects FOR DELETE
--       TO authenticated
--       USING (bucket_id = 'profile-photos' AND (storage.foldername(name))[1] = auth.uid()::text);
--   END IF;
-- END $$;
