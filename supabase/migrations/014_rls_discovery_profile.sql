-- ============================================================================
-- College360 — Migration 014: RLS for Discovery + Profile (013 tables)
-- ============================================================================
-- Run AFTER 013_discovery_profile.sql in the Supabase SQL Editor.
--
-- Policy model:
--   * College profile tables (images, fees, placements, facilities,
--     faculty, rankings, accreditations, documents, verification, links,
--     nearby): public SELECT, but only for rows whose college is
--     published — draft/archived college profiles stay hidden even via
--     direct Supabase queries. Writes are service-role only (admins go
--     through the backend, which checks super-admin / college-admin).
--   * review_photos: public SELECT where moderation_status = 'published';
--     INSERT by the owning user only (authenticated, auth.uid() = user_id).
--     The backend also creates rows (service role) after a signed upload.
--   * college_drafts / api_sync_logs: NO public policies = service-role
--     only (drafts are admin working state; sync logs are internal).
--   * data_sources already has public SELECT from 002_rls.sql; the new
--     registry columns are covered by that policy. Writes stay
--     service-role only.
--
-- RE-RUNNABLE: ENABLE ROW LEVEL SECURITY is idempotent and every
-- CREATE POLICY is preceded by DROP POLICY IF EXISTS.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Enable RLS on every new table
-- ---------------------------------------------------------------------------
ALTER TABLE public.college_images         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_fees           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_placements     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_facilities     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_faculty        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_rankings       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_accreditations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_documents      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_verification   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_links          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_nearby         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_sync_logs          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_drafts         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_photos          ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Profile tables — public read for published colleges only.
-- (colleges itself is publicly readable per 002, so the EXISTS subquery
-- works for anon; the status check is what gates draft/archived profiles.)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_images;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_images FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_images.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_fees;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_fees FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_fees.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_placements;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_placements FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_placements.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_facilities;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_facilities FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_facilities.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_faculty;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_faculty FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_faculty.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_rankings;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_rankings FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_rankings.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_accreditations;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_accreditations FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_accreditations.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_documents;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_documents FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_documents.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_verification;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_verification FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_verification.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_links;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_links FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_links.college_id AND c.status = 'published'
  ));

DROP POLICY IF EXISTS "Published college profile is publicly readable" ON public.college_nearby;
CREATE POLICY "Published college profile is publicly readable"
  ON public.college_nearby FOR SELECT
  TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.colleges c
    WHERE c.id = college_nearby.college_id AND c.status = 'published'
  ));

-- No INSERT / UPDATE / DELETE policies on the profile tables: writes go
-- through the backend (service role) after super-admin / college-admin
-- authorisation.

-- ---------------------------------------------------------------------------
-- review_photos — published photos are public; owners may insert their own
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Published review photos are publicly readable" ON public.review_photos;
CREATE POLICY "Published review photos are publicly readable"
  ON public.review_photos FOR SELECT
  TO anon, authenticated
  USING (moderation_status = 'published');

DROP POLICY IF EXISTS "Users can add photos to their own reviews" ON public.review_photos;
CREATE POLICY "Users can add photos to their own reviews"
  ON public.review_photos FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

-- No UPDATE / DELETE policies: moderation happens through the backend
-- (service role).

-- ---------------------------------------------------------------------------
-- college_drafts / api_sync_logs — deliberately no policies.
-- RLS is enabled above, so anon / authenticated get nothing; the backend
-- (service role, bypasses RLS) is the only reader/writer.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- College images — Storage bucket `college-images` (commented, see note)
-- ---------------------------------------------------------------------------
-- The backend issues signed upload URLs for a PUBLIC bucket named
-- `college-images` (create it in the dashboard first: Storage -> New
-- bucket -> name `college-images` -> PUBLIC bucket, because gallery,
-- faculty and published review photos are meant to be visible). Object
-- paths are `<collegeId>/<category>/...`, `<collegeId>/faculty/...` and
-- `reviews/<userId>/<reviewId>/...`; uploads happen with backend-issued
-- signed URLs, so no client INSERT policy is strictly required. The
-- policies below only add public read (already true for a public bucket)
-- and authenticated delete for cleanup. They are commented out so this
-- migration never fails when the bucket does not exist yet: uncomment and
-- run this block AFTER creating the bucket. The DO block itself also
-- guards on the bucket existing, so re-running it is safe.
--
-- DO $$
-- BEGIN
--   IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'college-images') THEN
--     DROP POLICY IF EXISTS "College images are publicly readable" ON storage.objects;
--     CREATE POLICY "College images are publicly readable"
--       ON storage.objects FOR SELECT
--       TO anon, authenticated
--       USING (bucket_id = 'college-images');
--   END IF;
-- END $$;
