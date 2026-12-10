-- ============================================================================
-- College360 — Migration 003: Student networking (Phase 2)
-- ============================================================================
-- Run AFTER 002_rls.sql in the Supabase SQL Editor, then 004_rls_networking.sql.
--
-- Creates the Phase 2 networking tables (see CONTRACT.md, "Phase 2 —
-- Networking"): student / alumni profiles, connections, 1:1 and group
-- messaging, the community feed (posts / comments / likes / bookmarks),
-- review helpful-votes / reports, general reports, and student
-- verification requests. Also extends public.reviews with per-category
-- ratings and a verified-enrolment flag.
--
-- Conventions (per CONTRACT.md and 001_core.sql):
--   * Every table: id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
--     created_at timestamptz NOT NULL DEFAULT now(), updated_at
--     timestamptz NOT NULL DEFAULT now() where relevant.
--   * Every table with updated_at gets a BEFORE UPDATE trigger reusing
--     public.set_updated_at() (defined in 001_core.sql).
--   * user_id columns hold Supabase Auth user ids (auth.uid()) as plain
--     uuid with NO foreign key to auth.users, exactly as in 001_core.sql —
--     auth and app schemas stay decoupled.
--   * college_id references public.colleges (id) ON DELETE SET NULL unless
--     stated otherwise.
--
-- RE-RUNNABLE: every statement is idempotent (IF NOT EXISTS / DROP IF
-- EXISTS), so this file can be run again safely after a partial failure.
-- (2026-12-11 fix: column `current_role` renamed to `current_position` —
-- `current_role` is a reserved word in PostgreSQL and broke the first run.)
--
-- NO SEED DATA: no fake reviews, posts, or students are inserted here.
-- All tables start empty; real rows are created only by real users through
-- the API / app.
-- ============================================================================

-- ============================================================================
-- student_profiles
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_profiles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL,
  full_name       text NOT NULL,
  college_id      uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  course          text,
  branch          text,
  academic_year   int CHECK (academic_year BETWEEN 1 AND 6),
  graduation_year int,
  bio             text,
  skills          text[] NOT NULL DEFAULT '{}',
  interests       text[] NOT NULL DEFAULT '{}',
  achievements    text,
  avatar_url      text,
  is_public       boolean NOT NULL DEFAULT true,
  verified        boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT student_profiles_user_id_unique UNIQUE (user_id)
);

COMMENT ON TABLE public.student_profiles IS
  'Public profile of a current student. One row per auth user (user_id is unique). is_public = false hides the profile from public SELECT (see 004_rls_networking.sql); verified is set only after a student_verifications row is approved.';

DROP TRIGGER IF EXISTS trg_student_profiles_set_updated_at ON public.student_profiles;
CREATE TRIGGER trg_student_profiles_set_updated_at
  BEFORE UPDATE ON public.student_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- alumni_profiles
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.alumni_profiles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL,
  college_id      uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  graduation_year int,
  current_position    text,
  company         text,
  bio             text,
  verified        boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alumni_profiles_user_id_unique UNIQUE (user_id)
);

COMMENT ON TABLE public.alumni_profiles IS
  'Profile of an alumnus/alumna. One row per auth user (user_id is unique). Unlike student_profiles there is no is_public flag — all alumni rows are publicly readable (see 004_rls_networking.sql); verified is set only after a student_verifications row is approved.';

DROP TRIGGER IF EXISTS trg_alumni_profiles_set_updated_at ON public.alumni_profiles;
CREATE TRIGGER trg_alumni_profiles_set_updated_at
  BEFORE UPDATE ON public.alumni_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- student_connections
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_connections (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL,
  addressee_id uuid NOT NULL,
  status       text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected', 'blocked')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT student_connections_no_self_request CHECK (requester_id <> addressee_id)
);

COMMENT ON TABLE public.student_connections IS
  'Connection (friend) requests between two users. requester_id / addressee_id are Supabase Auth user ids. A request is never deleted — it is blocked instead (no DELETE RLS policy, see 004_rls_networking.sql). The unique pair index below treats (A,B) and (B,A) as the same connection, so at most one row exists per pair.';

-- One row per unordered pair: LEAST/GREATEST normalises direction, so a
-- second request in the opposite direction conflicts with the first.
CREATE UNIQUE INDEX IF NOT EXISTS student_connections_unique_pair_idx
  ON public.student_connections (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id));

DROP TRIGGER IF EXISTS trg_student_connections_set_updated_at ON public.student_connections;
CREATE TRIGGER trg_student_connections_set_updated_at
  BEFORE UPDATE ON public.student_connections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- conversations
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.conversations IS
  'A messaging conversation (1:1 or group). Membership lives in conversation_participants; messages live in messages. Conversations are created by the backend (service role) only — there is no public INSERT policy (see 004_rls_networking.sql).';

DROP TRIGGER IF EXISTS trg_conversations_set_updated_at ON public.conversations;
CREATE TRIGGER trg_conversations_set_updated_at
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- conversation_participants
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.conversation_participants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL,
  joined_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversation_participants_conversation_user_unique UNIQUE (conversation_id, user_id)
);

COMMENT ON TABLE public.conversation_participants IS
  'Membership of a user in a conversation. One row per (conversation, user). No updated_at column — membership is append-only from the app side; rows are added/removed by the backend (service role) only, so there is no public INSERT/DELETE policy (see 004_rls_networking.sql).';

-- ============================================================================
-- messages
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations (id) ON DELETE CASCADE,
  sender_id       uuid NOT NULL,
  body            text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  read_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.messages IS
  'A single message in a conversation. Messages are immutable from the app side — no UPDATE/DELETE RLS policy (see 004_rls_networking.sql). read_at is set when the message is read; NULL means unread. No updated_at column (see above).';

-- ============================================================================
-- community_posts
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.community_posts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id   uuid NOT NULL,
  college_id  uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  course_tag  text,
  body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  media_url   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.community_posts IS
  'Community feed posts. college_id / course_tag scope a post to a college or a course; media_url is an optional single media attachment (Supabase Storage URL). Publicly readable; only the author can write (see 004_rls_networking.sql).';

DROP TRIGGER IF EXISTS trg_community_posts_set_updated_at ON public.community_posts;
CREATE TRIGGER trg_community_posts_set_updated_at
  BEFORE UPDATE ON public.community_posts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- comments
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.comments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id           uuid NOT NULL REFERENCES public.community_posts (id) ON DELETE CASCADE,
  author_id         uuid NOT NULL,
  parent_comment_id uuid REFERENCES public.comments (id) ON DELETE CASCADE,
  body              text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.comments IS
  'Comments on a community post. parent_comment_id is NULL for a top-level comment and set for a reply (one level of threading via the self-reference). Deleting a post or a parent comment cascades to its replies. Publicly readable; only the author can write (see 004_rls_networking.sql).';

DROP TRIGGER IF EXISTS trg_comments_set_updated_at ON public.comments;
CREATE TRIGGER trg_comments_set_updated_at
  BEFORE UPDATE ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- likes
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.likes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id    uuid NOT NULL REFERENCES public.community_posts (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT likes_post_user_unique UNIQUE (post_id, user_id)
);

COMMENT ON TABLE public.likes IS
  'Likes on community posts. One row per (post, user) — liking twice is a no-op via the unique constraint. Owner-only access (see 004_rls_networking.sql); counts are aggregated by the backend.';

-- ============================================================================
-- post_bookmarks
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.post_bookmarks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id    uuid NOT NULL REFERENCES public.community_posts (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT post_bookmarks_post_user_unique UNIQUE (post_id, user_id)
);

COMMENT ON TABLE public.post_bookmarks IS
  'Posts bookmarked (saved) by a user. One row per (post, user). Owner-only access (see 004_rls_networking.sql).';

-- ============================================================================
-- review_helpful_votes
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.review_helpful_votes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id  uuid NOT NULL REFERENCES public.reviews (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT review_helpful_votes_review_user_unique UNIQUE (review_id, user_id)
);

COMMENT ON TABLE public.review_helpful_votes IS
  '"Helpful" votes on college reviews. One row per (review, user). Owner-only access (see 004_rls_networking.sql); counts are aggregated by the backend.';

-- ============================================================================
-- review_reports
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.review_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id   uuid NOT NULL REFERENCES public.reviews (id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL,
  reason      text NOT NULL,
  status      text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'reviewed', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.review_reports IS
  'Reports flagging a college review for moderation. Reporters see only their own rows; status is changed by moderators via the backend (service role) — there is no public UPDATE policy (see 004_rls_networking.sql).';

-- ============================================================================
-- reports
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('post', 'user', 'comment')),
  target_id   uuid NOT NULL,
  reason      text NOT NULL,
  status      text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'reviewed', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.reports IS
  'General moderation reports against a post, a user, or a comment. target_id is the id of the reported post / user / comment (polymorphic — no FK by design). Reporters see only their own rows; status is changed by moderators via the backend (service role) — there is no public UPDATE policy (see 004_rls_networking.sql).';

-- ============================================================================
-- student_verifications
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_verifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL,
  college_id   uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  document_url text,
  status       text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_verifications IS
  'Student / alumni enrolment verification requests. document_url is the uploaded proof (Supabase Storage URL). The partial unique index below allows at most one pending request per user. Status is changed by moderators via the backend (service role); requesters see only their own rows (see 004_rls_networking.sql).';

-- One pending verification request per user: a user with a pending request
-- cannot open a second one, but may re-apply after approval / rejection.
CREATE UNIQUE INDEX IF NOT EXISTS student_verifications_one_pending_idx
  ON public.student_verifications (user_id) WHERE status = 'pending';

DROP TRIGGER IF EXISTS trg_student_verifications_set_updated_at ON public.student_verifications;
CREATE TRIGGER trg_student_verifications_set_updated_at
  BEFORE UPDATE ON public.student_verifications
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- reviews — Phase 2 extension: per-category ratings + verified enrolment
-- ============================================================================
-- The existing `rating` column stays the overall rating; user_id stays
-- nullable per Phase 1. Each category rating is optional (NULL = not rated)
-- and, when present, must be 1..5.
ALTER TABLE public.reviews
  ADD COLUMN IF NOT EXISTS rating_academics       int CHECK (rating_academics BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_faculty         int CHECK (rating_faculty BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_placements      int CHECK (rating_placements BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_hostel          int CHECK (rating_hostel BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_mess            int CHECK (rating_mess BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_infrastructure  int CHECK (rating_infrastructure BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_campus          int CHECK (rating_campus BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_student_life    int CHECK (rating_student_life BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_administration  int CHECK (rating_administration BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS verified_enrolment     boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.reviews.verified_enrolment IS
  'True when the reviewer''s enrolment at the college was verified (student_verifications approved). Set by the backend only.';

-- ============================================================================
-- Indexes (per 001_core.sql: every FK column gets an index, plus the
-- query patterns the Phase 2 API needs)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_student_profiles_college_id  ON public.student_profiles (college_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_course_branch ON public.student_profiles (course, branch);
CREATE INDEX IF NOT EXISTS idx_alumni_profiles_college_id   ON public.alumni_profiles (college_id);
CREATE INDEX IF NOT EXISTS idx_student_connections_requester_id ON public.student_connections (requester_id);
CREATE INDEX IF NOT EXISTS idx_student_connections_addressee_id ON public.student_connections (addressee_id);
CREATE INDEX IF NOT EXISTS idx_conversation_participants_user_id ON public.conversation_participants (user_id);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created_at ON public.messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_sender_id           ON public.messages (sender_id);
CREATE INDEX IF NOT EXISTS idx_community_posts_author_id    ON public.community_posts (author_id);
CREATE INDEX IF NOT EXISTS idx_community_posts_college_id   ON public.community_posts (college_id);
CREATE INDEX IF NOT EXISTS idx_community_posts_course_tag   ON public.community_posts (course_tag);
CREATE INDEX IF NOT EXISTS idx_community_posts_created_at   ON public.community_posts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_post_created_at     ON public.comments (post_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_author_id           ON public.comments (author_id);
CREATE INDEX IF NOT EXISTS idx_likes_user_id                ON public.likes (user_id);
CREATE INDEX IF NOT EXISTS idx_post_bookmarks_user_id       ON public.post_bookmarks (user_id);
CREATE INDEX IF NOT EXISTS idx_review_helpful_votes_user_id ON public.review_helpful_votes (user_id);
CREATE INDEX IF NOT EXISTS idx_review_reports_review_id     ON public.review_reports (review_id);
CREATE INDEX IF NOT EXISTS idx_review_reports_reporter_id   ON public.review_reports (reporter_id);
CREATE INDEX IF NOT EXISTS idx_reports_target               ON public.reports (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_reports_reporter_id          ON public.reports (reporter_id);
CREATE INDEX IF NOT EXISTS idx_student_verifications_user_id ON public.student_verifications (user_id);
CREATE INDEX IF NOT EXISTS idx_student_verifications_college_id ON public.student_verifications (college_id);
