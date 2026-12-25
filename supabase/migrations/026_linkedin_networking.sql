-- ============================================================================
-- College360 — Migration 026: LinkedIn-style networking upgrade
-- ============================================================================
-- Run AFTER 025_student_connect_review_moderation.sql in the Supabase SQL
-- Editor. Do NOT re-run 015_grants.sql after this (its blanket grants undo
-- the narrow grants / column privacy set up by later migrations).
--
-- What this adds (student-adapted, real data only — no seed rows, no fake
-- counts anywhere; every count in the API is computed from these rows):
--   * student_profiles.headline / about / cover_url (+ alumni headline/about/
--     cover_url). bio stays the short intro; about is the longer LinkedIn
--     "About" section. Aspiring students may leave all three empty — their
--     minimal profile (exam / year / course / target college / interests)
--     is unchanged and nothing new is required of them.
--   * student_connections.note — optional personal note with a request.
--     student_connections.blocked_by — who blocked, so only the blocker can
--     unblock. Status gains 'withdrawn' (requester took it back) and
--     'removed' (connection ended / unblocked); the row is kept (one row per
--     pair, as since 003) and a fresh request revives it to 'pending'.
--   * skill_endorsements — one row per (profile, endorser, skill). The API
--     only lets ACCEPTED connections endorse, and only skills actually
--     listed on the profile; counts are real row counts.
--   * user_blocks — directional block list (blocker -> blocked), separate
--     from connections so a user can be blocked even with no connection
--     row. A blocked pair cannot connect, follow, message or view each
--     other's profile (enforced server-side in the API).
--   * community_posts.visibility — 'public' (default, all existing rows) or
--     'connections' (author + their accepted connections only).
--     community_posts.shared_post_id — a repost is a new post row pointing
--     at the original, with an optional comment body (body may be empty
--     only for reposts). Share counts are real repost-row counts.
--
-- RLS: new tables get RLS with narrow policies and narrow grants (015's
-- default privileges would otherwise hand anon/authenticated full CRUD,
-- gated only by RLS). community_posts / comments public SELECT policies
-- are tightened so a 'connections' post (and its comments) is not readable
-- through direct PostgREST either — only public posts, your own, or posts
-- by your accepted connections.
--
-- RE-RUNNABLE: IF NOT EXISTS / DROP POLICY IF EXISTS / guarded DO blocks.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Rich profile fields
-- ---------------------------------------------------------------------------
ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS headline  text,
  ADD COLUMN IF NOT EXISTS about     text,
  ADD COLUMN IF NOT EXISTS cover_url text;

ALTER TABLE public.alumni_profiles
  ADD COLUMN IF NOT EXISTS headline  text,
  ADD COLUMN IF NOT EXISTS about     text,
  ADD COLUMN IF NOT EXISTS cover_url text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.student_profiles'::regclass AND conname='student_profiles_headline_length_check') THEN
    ALTER TABLE public.student_profiles ADD CONSTRAINT student_profiles_headline_length_check
      CHECK (headline IS NULL OR char_length(headline) <= 120);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.student_profiles'::regclass AND conname='student_profiles_about_length_check') THEN
    ALTER TABLE public.student_profiles ADD CONSTRAINT student_profiles_about_length_check
      CHECK (about IS NULL OR char_length(about) <= 2000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.alumni_profiles'::regclass AND conname='alumni_profiles_headline_length_check') THEN
    ALTER TABLE public.alumni_profiles ADD CONSTRAINT alumni_profiles_headline_length_check
      CHECK (headline IS NULL OR char_length(headline) <= 120);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.alumni_profiles'::regclass AND conname='alumni_profiles_about_length_check') THEN
    ALTER TABLE public.alumni_profiles ADD CONSTRAINT alumni_profiles_about_length_check
      CHECK (about IS NULL OR char_length(about) <= 2000);
  END IF;
END $$;

COMMENT ON COLUMN public.student_profiles.headline IS
  'LinkedIn-style one-line headline (max 120 chars), e.g. "B.Tech CSE @ KL University | React developer". Optional for every member type, aspiring included.';
COMMENT ON COLUMN public.student_profiles.about IS
  'Longer About section (max 2000 chars). bio remains the short intro. Optional.';
COMMENT ON COLUMN public.student_profiles.cover_url IS
  'Profile cover/banner image URL (public bucket or https URL). Optional; UI falls back to the branded banner.';

-- ---------------------------------------------------------------------------
-- Connections: note, blocked_by, withdrawn/removed statuses
-- ---------------------------------------------------------------------------
ALTER TABLE public.student_connections
  ADD COLUMN IF NOT EXISTS note text,
  ADD COLUMN IF NOT EXISTS blocked_by uuid;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.student_connections'::regclass AND conname='student_connections_note_length_check') THEN
    ALTER TABLE public.student_connections ADD CONSTRAINT student_connections_note_length_check
      CHECK (note IS NULL OR char_length(note) <= 300);
  END IF;
  -- Replace the 003 status CHECK (auto-named student_connections_status_check)
  -- with the widened set. Guarded so a re-run keeps the new constraint.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.student_connections'::regclass AND conname='student_connections_status_check_026') THEN
    ALTER TABLE public.student_connections DROP CONSTRAINT IF EXISTS student_connections_status_check;
    ALTER TABLE public.student_connections ADD CONSTRAINT student_connections_status_check_026
      CHECK (status IN ('pending', 'accepted', 'rejected', 'blocked', 'withdrawn', 'removed'));
  END IF;
END $$;

COMMENT ON COLUMN public.student_connections.note IS
  'Optional personal note sent with the connection request (max 300 chars). Shown to the addressee; cleared when the pair is removed/withdrawn and a fresh request is sent.';
COMMENT ON COLUMN public.student_connections.blocked_by IS
  'User id of whoever blocked (026). Only the blocker can unblock; NULL on pre-026 blocked rows (either participant may unblock those, legacy behaviour). Unblocking ends the connection (status removed) — it never silently re-accepts.';
COMMENT ON COLUMN public.student_connections.status IS
  'pending | accepted | rejected | blocked | withdrawn (requester took the request back) | removed (connection ended or unblocked). One row per pair (003); a new request after rejected/withdrawn/removed revives the row to pending.';

-- ---------------------------------------------------------------------------
-- Skill endorsements (connections only — enforced by the API)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.skill_endorsements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_user_id uuid NOT NULL,
  endorser_id     uuid NOT NULL,
  skill           text NOT NULL CHECK (char_length(skill) BETWEEN 1 AND 100),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT skill_endorsements_no_self CHECK (profile_user_id <> endorser_id)
);

-- One endorsement per (profile, endorser, skill), case-insensitive on skill.
CREATE UNIQUE INDEX IF NOT EXISTS skill_endorsements_unique_idx
  ON public.skill_endorsements (profile_user_id, endorser_id, lower(skill));
CREATE INDEX IF NOT EXISTS idx_skill_endorsements_profile
  ON public.skill_endorsements (profile_user_id);
CREATE INDEX IF NOT EXISTS idx_skill_endorsements_endorser
  ON public.skill_endorsements (endorser_id);

COMMENT ON TABLE public.skill_endorsements IS
  'Skill endorsements (026): endorser_id endorsed profile_user_id for a skill listed on that profile. The API only allows ACCEPTED connections to endorse; counts shown are real row counts. Written by the backend (service role).';

-- ---------------------------------------------------------------------------
-- User blocks (directional)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_blocks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id  uuid NOT NULL,
  blocked_id  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_blocks_no_self CHECK (blocker_id <> blocked_id),
  CONSTRAINT user_blocks_pair_unique UNIQUE (blocker_id, blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_user_blocks_blocker ON public.user_blocks (blocker_id);
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON public.user_blocks (blocked_id);

COMMENT ON TABLE public.user_blocks IS
  'Directional blocks (026): blocker_id blocked blocked_id. Either direction blocks connecting, following, messaging and profile viewing between the pair (API-enforced). Blocking also ends any connection (status blocked) and removes follows both ways. Written by the backend (service role).';

-- ---------------------------------------------------------------------------
-- Posts: visibility + repost (share)
-- ---------------------------------------------------------------------------
ALTER TABLE public.community_posts
  ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'public',
  ADD COLUMN IF NOT EXISTS shared_post_id uuid REFERENCES public.community_posts (id) ON DELETE SET NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.community_posts'::regclass AND conname='community_posts_visibility_check') THEN
    ALTER TABLE public.community_posts ADD CONSTRAINT community_posts_visibility_check
      CHECK (visibility IN ('public', 'connections'));
  END IF;
  -- A repost may carry an empty comment body; a normal post still needs
  -- 1..5000 chars (003 rule). Replace the 003 body CHECK (auto-named
  -- community_posts_body_check) with the repost-aware version.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.community_posts'::regclass AND conname='community_posts_body_check_026') THEN
    ALTER TABLE public.community_posts DROP CONSTRAINT IF EXISTS community_posts_body_check;
    ALTER TABLE public.community_posts ADD CONSTRAINT community_posts_body_check_026
      CHECK (char_length(body) <= 5000 AND (char_length(body) >= 1 OR shared_post_id IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_community_posts_shared_post_id
  ON public.community_posts (shared_post_id) WHERE shared_post_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_community_posts_visibility
  ON public.community_posts (visibility);

COMMENT ON COLUMN public.community_posts.visibility IS
  'public = everyone (default; all pre-026 rows); connections = author + accepted connections only, enforced by the API and by the RLS policies below.';
COMMENT ON COLUMN public.community_posts.shared_post_id IS
  'Repost pointer (026): set when this row reposts another post; body is the optional comment on the repost. Points at the root original. ON DELETE SET NULL so deleting the original leaves the repost comment standing alone.';

-- ---------------------------------------------------------------------------
-- RLS + narrow grants for the new tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.skill_endorsements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks        ENABLE ROW LEVEL SECURITY;

-- Undo 015 default-privilege blanket CRUD on the new tables, then grant
-- only what the policies below need. The backend uses service_role.
REVOKE ALL ON public.skill_endorsements FROM anon, authenticated;
REVOKE ALL ON public.user_blocks        FROM anon, authenticated;
GRANT ALL ON public.skill_endorsements TO service_role;
GRANT ALL ON public.user_blocks        TO service_role;
GRANT SELECT ON public.skill_endorsements TO anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.user_blocks TO authenticated;

-- Endorsements are public counts on a public profile; writes go through
-- the backend (connection check), so no INSERT/DELETE policy for users.
DROP POLICY IF EXISTS "Public read endorsements" ON public.skill_endorsements;
CREATE POLICY "Public read endorsements" ON public.skill_endorsements
  FOR SELECT TO anon, authenticated USING (true);

-- Blocks are private to the blocker: the blocked user must not be able to
-- read who blocked them. Writes go through the backend.
DROP POLICY IF EXISTS "Blocker reads own blocks" ON public.user_blocks;
CREATE POLICY "Blocker reads own blocks" ON public.user_blocks
  FOR SELECT TO authenticated USING (auth.uid() = blocker_id);

-- ---------------------------------------------------------------------------
-- Tighten post/comment RLS for connections-only visibility (direct
-- PostgREST must not leak what the API hides). Policy names from
-- 004_rls_networking.sql are replaced in place.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public read access" ON public.community_posts;
CREATE POLICY "Public read access" ON public.community_posts
  FOR SELECT TO anon, authenticated
  USING (
    visibility = 'public'
    OR auth.uid() = author_id
    OR EXISTS (
      SELECT 1 FROM public.student_connections c
      WHERE c.status = 'accepted'
        AND ((c.requester_id = auth.uid() AND c.addressee_id = author_id)
          OR (c.addressee_id = auth.uid() AND c.requester_id = author_id))
    )
  );

DROP POLICY IF EXISTS "Public read access" ON public.comments;
CREATE POLICY "Public read access" ON public.comments
  FOR SELECT TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.community_posts p
      WHERE p.id = post_id
        AND (
          p.visibility = 'public'
          OR auth.uid() = p.author_id
          OR EXISTS (
            SELECT 1 FROM public.student_connections c
            WHERE c.status = 'accepted'
              AND ((c.requester_id = auth.uid() AND c.addressee_id = p.author_id)
                OR (c.addressee_id = auth.uid() AND c.requester_id = p.author_id))
          )
        )
    )
  );
