-- ============================================================================
-- College360 — Migration 004: Row Level Security for networking (Phase 2)
-- ============================================================================
-- Run AFTER 003_networking.sql in the Supabase SQL Editor.
--
-- RE-RUNNABLE: every CREATE POLICY is preceded by DROP POLICY IF EXISTS,
-- so this file can be run again safely after a partial failure.
--
-- Policy model (per CONTRACT.md, "Phase 2 — Networking"):
--   * student_profiles: public SELECT only where is_public = true;
--     INSERT / UPDATE / DELETE by the owner only.
--   * alumni_profiles: public SELECT (all rows); INSERT / UPDATE / DELETE
--     by the owner only.
--   * student_connections: SELECT / INSERT / UPDATE for participants only;
--     NO DELETE policy — a connection is blocked, never deleted.
--   * conversations: SELECT for participants only. No INSERT / UPDATE /
--     DELETE policies — conversations are created by the backend
--     (service role) only.
--   * conversation_participants: SELECT for participants only. No INSERT /
--     DELETE policies — membership is managed by the backend (service
--     role) only.
--   * messages: SELECT / INSERT for conversation participants only.
--     No UPDATE / DELETE policies — messages are immutable.
--   * community_posts / comments: public SELECT; INSERT / UPDATE / DELETE
--     by the author only.
--   * likes / post_bookmarks / review_helpful_votes: SELECT / INSERT /
--     DELETE by the owner only.
--   * review_reports / reports / student_verifications: INSERT by the
--     authenticated reporter / requester; SELECT of own rows only. NO
--     public read of others' rows; no UPDATE / DELETE policies — status
--     changes go through moderators via the backend (service role).
--   * reviews (existing table): author write policies are ADDED here
--     (INSERT for authenticated, UPDATE / DELETE for own rows only).
--     The public SELECT policy from 002_rls.sql is NOT recreated.
--   * Deliberately no policies = service-role only, as in 002_rls.sql:
--     service_role bypasses RLS entirely, so the backend can still write
--     to every table while anon / authenticated users cannot.
--
-- Note on conversation_participants: its SELECT policy must test
-- membership in the same table. A plain self-referencing EXISTS in a
-- policy would recurse ("infinite recursion detected in policy"), so
-- the check goes through the SECURITY DEFINER helper
-- public.is_conversation_participant() below, which reads the table as
-- its owner and therefore bypasses RLS for that single membership test.
-- auth.uid() inside the function still returns the caller's id.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Enable RLS on every new table
-- ---------------------------------------------------------------------------
ALTER TABLE public.student_profiles         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alumni_profiles          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_connections      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_posts          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comments                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.likes                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_bookmarks           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_helpful_votes     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_reports           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_verifications    ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Helper: conversation membership test (SECURITY DEFINER, see header)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_conversation_participant(p_conversation_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.conversation_participants
    WHERE conversation_id = p_conversation_id
      AND user_id = auth.uid()
  );
$$;

COMMENT ON FUNCTION public.is_conversation_participant(uuid) IS
  'True when the calling user (auth.uid()) is a participant of the given conversation. SECURITY DEFINER so the conversation_participants SELECT policy can test membership in its own table without RLS recursion.';

GRANT EXECUTE ON FUNCTION public.is_conversation_participant(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- student_profiles — public read of public profiles; owner writes
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public read access to public profiles" ON public.student_profiles;
CREATE POLICY "Public read access to public profiles" ON public.student_profiles
  FOR SELECT TO anon, authenticated USING (is_public = true);

DROP POLICY IF EXISTS "Users can create their own student profile" ON public.student_profiles;
CREATE POLICY "Users can create their own student profile" ON public.student_profiles
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update their own student profile" ON public.student_profiles;
CREATE POLICY "Users can update their own student profile" ON public.student_profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete their own student profile" ON public.student_profiles;
CREATE POLICY "Users can delete their own student profile" ON public.student_profiles
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- alumni_profiles — public read (all rows); owner writes
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public read access" ON public.alumni_profiles;
CREATE POLICY "Public read access" ON public.alumni_profiles
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Users can create their own alumni profile" ON public.alumni_profiles;
CREATE POLICY "Users can create their own alumni profile" ON public.alumni_profiles
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update their own alumni profile" ON public.alumni_profiles;
CREATE POLICY "Users can update their own alumni profile" ON public.alumni_profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete their own alumni profile" ON public.alumni_profiles;
CREATE POLICY "Users can delete their own alumni profile" ON public.alumni_profiles
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- student_connections — participants only; NO DELETE (block instead)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Participants can view their connections" ON public.student_connections;
CREATE POLICY "Participants can view their connections" ON public.student_connections
  FOR SELECT TO authenticated
  USING (auth.uid() = requester_id OR auth.uid() = addressee_id);

DROP POLICY IF EXISTS "Participants can create connections" ON public.student_connections;
CREATE POLICY "Participants can create connections" ON public.student_connections
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = requester_id OR auth.uid() = addressee_id);

DROP POLICY IF EXISTS "Participants can update their connections" ON public.student_connections;
CREATE POLICY "Participants can update their connections" ON public.student_connections
  FOR UPDATE TO authenticated
  USING (auth.uid() = requester_id OR auth.uid() = addressee_id)
  WITH CHECK (auth.uid() = requester_id OR auth.uid() = addressee_id);

-- Deliberately NO DELETE policy on student_connections: a connection is
-- ended by setting status = 'blocked', never by deleting the row.

-- ---------------------------------------------------------------------------
-- conversations — participants only (SELECT); created by backend only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Participants can view conversations" ON public.conversations;
CREATE POLICY "Participants can view conversations" ON public.conversations
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.conversation_participants
      WHERE conversation_id = conversations.id
        AND user_id = auth.uid()
    )
  );

-- Deliberately NO INSERT / UPDATE / DELETE policies on conversations:
-- conversations are created by the backend (service role) only.

-- ---------------------------------------------------------------------------
-- conversation_participants — participants only (SELECT); backend only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Participants can view conversation participants" ON public.conversation_participants;
CREATE POLICY "Participants can view conversation participants" ON public.conversation_participants
  FOR SELECT TO authenticated
  USING (public.is_conversation_participant(conversation_participants.conversation_id));

-- Deliberately NO INSERT / DELETE policies on conversation_participants:
-- membership is managed by the backend (service role) only.

-- ---------------------------------------------------------------------------
-- messages — participants only (SELECT / INSERT); immutable
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Participants can view messages" ON public.messages;
CREATE POLICY "Participants can view messages" ON public.messages
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.conversation_participants
      WHERE conversation_id = messages.conversation_id
        AND user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Participants can send messages" ON public.messages;
CREATE POLICY "Participants can send messages" ON public.messages
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.conversation_participants
      WHERE conversation_id = messages.conversation_id
        AND user_id = auth.uid()
    )
  );

-- Deliberately NO UPDATE / DELETE policies on messages: messages are
-- immutable once sent.

-- ---------------------------------------------------------------------------
-- community_posts — public read; author writes
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public read access" ON public.community_posts;
CREATE POLICY "Public read access" ON public.community_posts
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Authors can create their own posts" ON public.community_posts;
CREATE POLICY "Authors can create their own posts" ON public.community_posts
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "Authors can update their own posts" ON public.community_posts;
CREATE POLICY "Authors can update their own posts" ON public.community_posts
  FOR UPDATE TO authenticated
  USING (auth.uid() = author_id)
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "Authors can delete their own posts" ON public.community_posts;
CREATE POLICY "Authors can delete their own posts" ON public.community_posts
  FOR DELETE TO authenticated USING (auth.uid() = author_id);

-- ---------------------------------------------------------------------------
-- comments — public read; author writes
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public read access" ON public.comments;
CREATE POLICY "Public read access" ON public.comments
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Authors can create their own comments" ON public.comments;
CREATE POLICY "Authors can create their own comments" ON public.comments
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "Authors can update their own comments" ON public.comments;
CREATE POLICY "Authors can update their own comments" ON public.comments
  FOR UPDATE TO authenticated
  USING (auth.uid() = author_id)
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "Authors can delete their own comments" ON public.comments;
CREATE POLICY "Authors can delete their own comments" ON public.comments
  FOR DELETE TO authenticated USING (auth.uid() = author_id);

-- ---------------------------------------------------------------------------
-- likes — owner only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can view their own likes" ON public.likes;
CREATE POLICY "Users can view their own likes" ON public.likes
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can like posts" ON public.likes;
CREATE POLICY "Users can like posts" ON public.likes
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can remove their own likes" ON public.likes;
CREATE POLICY "Users can remove their own likes" ON public.likes
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- post_bookmarks — owner only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can view their own post bookmarks" ON public.post_bookmarks;
CREATE POLICY "Users can view their own post bookmarks" ON public.post_bookmarks
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can bookmark posts" ON public.post_bookmarks;
CREATE POLICY "Users can bookmark posts" ON public.post_bookmarks
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can remove their own post bookmarks" ON public.post_bookmarks;
CREATE POLICY "Users can remove their own post bookmarks" ON public.post_bookmarks
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- review_helpful_votes — owner only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can view their own helpful votes" ON public.review_helpful_votes;
CREATE POLICY "Users can view their own helpful votes" ON public.review_helpful_votes
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can vote reviews helpful" ON public.review_helpful_votes;
CREATE POLICY "Users can vote reviews helpful" ON public.review_helpful_votes
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can remove their own helpful votes" ON public.review_helpful_votes;
CREATE POLICY "Users can remove their own helpful votes" ON public.review_helpful_votes
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- review_reports — insert + own rows only; moderation via backend
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can view their own review reports" ON public.review_reports;
CREATE POLICY "Users can view their own review reports" ON public.review_reports
  FOR SELECT TO authenticated USING (auth.uid() = reporter_id);

DROP POLICY IF EXISTS "Users can report reviews" ON public.review_reports;
CREATE POLICY "Users can report reviews" ON public.review_reports
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = reporter_id);

-- Deliberately NO UPDATE / DELETE policies on review_reports: report
-- status is changed by moderators via the backend (service role) only,
-- and nobody can read another user's reports.

-- ---------------------------------------------------------------------------
-- reports — insert + own rows only; moderation via backend
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can view their own reports" ON public.reports;
CREATE POLICY "Users can view their own reports" ON public.reports
  FOR SELECT TO authenticated USING (auth.uid() = reporter_id);

DROP POLICY IF EXISTS "Users can create reports" ON public.reports;
CREATE POLICY "Users can create reports" ON public.reports
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = reporter_id);

-- Deliberately NO UPDATE / DELETE policies on reports: report status is
-- changed by moderators via the backend (service role) only, and nobody
-- can read another user's reports.

-- ---------------------------------------------------------------------------
-- student_verifications — insert + own rows only; review via backend
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can view their own verification requests" ON public.student_verifications;
CREATE POLICY "Users can view their own verification requests" ON public.student_verifications
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can request verification" ON public.student_verifications;
CREATE POLICY "Users can request verification" ON public.student_verifications
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

-- Deliberately NO UPDATE / DELETE policies on student_verifications:
-- requests are reviewed (approved / rejected) by moderators via the
-- backend (service role) only, and nobody can read another user's
-- requests.

-- ---------------------------------------------------------------------------
-- reviews (existing table) — ADD author write policies.
-- Public SELECT already exists from 002_rls.sql — do NOT recreate it.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Authenticated users can write reviews" ON public.reviews;
CREATE POLICY "Authenticated users can write reviews" ON public.reviews
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Authors can update their own reviews" ON public.reviews;
CREATE POLICY "Authors can update their own reviews" ON public.reviews
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Authors can delete their own reviews" ON public.reviews;
CREATE POLICY "Authors can delete their own reviews" ON public.reviews
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Deliberately NO policies (service_role only):
--   * No DELETE on public.student_connections (block instead of delete).
--   * No INSERT / UPDATE / DELETE on public.conversations.
--   * No INSERT / DELETE on public.conversation_participants.
--   * No UPDATE / DELETE on public.messages.
--   * No UPDATE / DELETE on public.review_reports, public.reports and
--     public.student_verifications.
-- service_role bypasses RLS, so the backend (service-role key) can still
-- write to every table, while anon / authenticated users cannot.
-- ---------------------------------------------------------------------------
