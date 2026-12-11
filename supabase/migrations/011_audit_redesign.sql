-- ============================================================================
-- College360 — Migration 011: Audit + Redesign tables & columns
-- ============================================================================
-- Run AFTER 010_rls_admin.sql in the Supabase SQL Editor, then
-- 012_rls_audit_redesign.sql.
--
-- Creates the Audit + Redesign additions (see CONTRACT.md, "Audit +
-- Redesign"):
--   * colleges.participating — whether a college accepts direct
--     applications through College360 (default false; all 8 demo
--     colleges stay non-participating until a super admin opts one in).
--   * notifications — in-app, DB-backed notifications.
--   * student_follows — follow / unfollow between students.
--   * roommate_listings — roommate discovery listings.
--   * community_posts.post_type — discussion / project / question /
--     announcement (college & course communities are served by the
--     existing college_id / course_tag filters plus this one; no new
--     community tables).
--
-- Conventions (per CONTRACT.md and 001_core.sql):
--   * Every table: id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
--     created_at timestamptz NOT NULL DEFAULT now(), updated_at
--     timestamptz NOT NULL DEFAULT now() where relevant.
--   * Every table with updated_at gets a BEFORE UPDATE trigger reusing
--     public.set_updated_at() (defined in 001_core.sql).
--   * user_id columns hold Supabase Auth user ids as plain uuid with NO
--     foreign key to auth.users — auth and app schemas stay decoupled.
--   * college_id references public.colleges (id) ON DELETE SET NULL
--     unless stated otherwise.
--
-- RLS lives in 012_rls_audit_redesign.sql, following the 003/004 split:
-- this file creates the tables only. Until 012 runs, the new tables
-- have RLS disabled (same as any fresh table before its RLS file).
--
-- RE-RUNNABLE: every statement is idempotent (CREATE TABLE IF NOT
-- EXISTS / ADD COLUMN IF NOT EXISTS / DROP TRIGGER IF EXISTS), so this
-- file can be run again safely after a partial failure.
--
-- NO SEED DATA: all tables start empty; rows are created only by real
-- users through the API.
-- ============================================================================

-- ============================================================================
-- colleges.participating
-- ============================================================================
-- Default false: no college accepts direct applications until a super
-- admin marks it participating (PATCH /api/admin/colleges/:id). The 8
-- demo colleges seeded by seed.sql therefore stay non-participating.
ALTER TABLE public.colleges
  ADD COLUMN IF NOT EXISTS participating boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.colleges.participating IS
  'Whether the college accepts direct applications through College360. Default false; a super admin opts a college in via PATCH /api/admin/colleges/:id. The apply flow (POST /api/applications, submit, create-payment-order) returns 400 while this is false, and non-participating colleges link out to their official admission portal instead (see admission_information.application_url).';

-- ============================================================================
-- notifications
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL,
  type       text NOT NULL,
  title      text NOT NULL,
  body       text,
  link       text,
  read_at    timestamptz,
  metadata   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.notifications IS
  'In-app notifications, written by the backend (service role) when something happens for a user: connection accepted, new message, session booking lifecycle, application status change, verification decision, refund decision, report reviewed. user_id is a Supabase Auth user id (plain uuid, no FK to auth.users). Rows are never deleted by users; read_at marks them read. RLS: owner-only SELECT/UPDATE (see 012).';

CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread  ON public.notifications (user_id) WHERE read_at IS NULL;

-- ============================================================================
-- student_follows
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_follows (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  follower_id  uuid NOT NULL,
  following_id uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT student_follows_follower_following_unique UNIQUE (follower_id, following_id),
  CONSTRAINT student_follows_no_self_follow CHECK (follower_id <> following_id)
);

COMMENT ON TABLE public.student_follows IS
  'Follow relationships between students. follower_id / following_id are Supabase Auth user ids (plain uuid, no FK to auth.users). One row per (follower, following); self-follows are rejected by CHECK. RLS: public SELECT; INSERT/DELETE by the follower only (see 012).';

CREATE INDEX IF NOT EXISTS idx_student_follows_follower  ON public.student_follows (follower_id);
CREATE INDEX IF NOT EXISTS idx_student_follows_following ON public.student_follows (following_id);

-- ============================================================================
-- roommate_listings
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.roommate_listings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  college_id  uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  title       text NOT NULL,
  description text,
  budget_min  int CHECK (budget_min IS NULL OR budget_min >= 0),
  budget_max  int CHECK (budget_max IS NULL OR budget_max >= 0),
  location    text,
  looking_for text,
  move_in_date date,
  status      text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'closed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roommate_listings_budget_order CHECK (budget_max IS NULL OR budget_min IS NULL OR budget_max >= budget_min)
);

COMMENT ON TABLE public.roommate_listings IS
  'Roommate discovery listings. user_id is a Supabase Auth user id (plain uuid, no FK to auth.users); college_id is SET NULL if the college is deleted. budget_min / budget_max are monthly rent in rupees; move_in_date is the earliest move-in date. RLS: public SELECT where status = ''open'' plus own rows; INSERT/UPDATE/DELETE by the owner only (see 012).';

CREATE INDEX IF NOT EXISTS idx_roommate_listings_college_status ON public.roommate_listings (college_id, status);
CREATE INDEX IF NOT EXISTS idx_roommate_listings_user_id        ON public.roommate_listings (user_id);

DROP TRIGGER IF EXISTS trg_roommate_listings_set_updated_at ON public.roommate_listings;
CREATE TRIGGER trg_roommate_listings_set_updated_at
  BEFORE UPDATE ON public.roommate_listings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- community_posts.post_type
-- ============================================================================
-- College / course communities are served by the existing college_id /
-- course_tag filters plus this type filter — no new community tables.
ALTER TABLE public.community_posts
  ADD COLUMN IF NOT EXISTS post_type text NOT NULL DEFAULT 'discussion'
    CHECK (post_type IN ('discussion', 'project', 'question', 'announcement'));

COMMENT ON COLUMN public.community_posts.post_type IS
  'Kind of community post: discussion (default), project, question, announcement. Filterable via GET /api/posts?post_type=project; college/course communities use the existing college_id / course_tag filters.';

-- ============================================================================
-- alumni_profiles.avatar_url
-- ============================================================================
-- student_profiles already has avatar_url (003); alumni_profiles did
-- not. The profile-photo confirm endpoint (POST
-- /api/profile/me/photo/confirm) updates avatar_url on BOTH profile
-- tables when present, so alumni need the column too — otherwise the
-- update would fail on a missing column. Public alumni profiles
-- surface it via mapAlumniProfile.
ALTER TABLE public.alumni_profiles
  ADD COLUMN IF NOT EXISTS avatar_url text;

COMMENT ON COLUMN public.alumni_profiles.avatar_url IS
  'Public profile photo URL (Supabase Storage, public bucket profile-photos). Set by POST /api/profile/me/photo/confirm.';
