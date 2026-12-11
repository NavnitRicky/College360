-- ============================================================================
-- College360 — Migration 013: Discovery + detailed college profile module
-- ============================================================================
-- Run AFTER 012_rls_audit_redesign.sql in the Supabase SQL Editor, then
-- 014_rls_discovery_profile.sql.
--
-- What this adds:
--   * colleges: district (already in 001), stream[], UGC/AICTE flags,
--     publication status (draft/published/archived — existing rows become
--     'published' via the default), verification label + source metadata,
--     about_* long-form sections, map coordinates, admission contacts.
--   * data_sources: registry fields for official-data integration
--     (AISHE / UGC / AICTE / NAAC / NIRF / Data.gov.in) + seeded registry
--     rows. NO public API is assumed for any of them: import_method is
--     'dataset_import' and data arrives only via an authorized export
--     imported through POST /api/discovery-admin/import/*.
--   * admission_information: opening/closing dates, deadlines, admission
--     contacts. (documents_required already exists from 007, so no
--     duplicate required_documents column is added; the backend maps the
--     required_documents alias onto documents_required.)
--   * college_courses: specialization text, admission_process,
--     entrance_exam, official_url. (intake already exists from 001, so no
--     duplicate seats column.)
--   * reviews: moderation_status + admission_experience.
--   * New profile tables: college_images (18 gallery categories),
--     college_fees, college_placements, college_facilities,
--     college_faculty, college_rankings, college_accreditations,
--     college_documents, college_verification, college_links,
--     college_nearby, api_sync_logs, college_drafts, review_photos.
--
-- Conventions (per CONTRACT.md + earlier migrations):
--   * id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at /
--     updated_at timestamptz NOT NULL DEFAULT now(), updated_at trigger
--     reusing public.set_updated_at() from 001.
--   * College-data tables carry verification_status (same 8 values as
--     001) plus source_name / source_url / academic_year / verified_at /
--     verified_by where relevant.
--   * user ids are plain uuid with NO FK to auth.users.
--   * RE-RUNNABLE: ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS /
--     CREATE INDEX IF NOT EXISTS / DROP TRIGGER IF EXISTS, and the
--     data_sources seed is guarded by NOT EXISTS.
--   * NO fake seed data: every profile table starts empty. The only seed
--     is the data_sources registry (names of official bodies, no college
--     facts). Gallery/fees/placements start empty — admins fill them from
--     official sources only.
-- ============================================================================

-- ============================================================================
-- colleges — discovery filters, publication status, profile sections
-- ============================================================================
ALTER TABLE public.colleges
  ADD COLUMN IF NOT EXISTS district             text,
  ADD COLUMN IF NOT EXISTS stream               text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS ugc_recognized       boolean,
  ADD COLUMN IF NOT EXISTS aicte_approved       boolean,
  ADD COLUMN IF NOT EXISTS status               text NOT NULL DEFAULT 'published'
    CHECK (status IN ('draft', 'published', 'archived')),
  ADD COLUMN IF NOT EXISTS verification_label   text
    CHECK (verification_label IS NULL OR verification_label IN (
      'verified_official', 'admin_verified', 'college_submitted',
      'pending_verification', 'not_available', 'outdated'
    )),
  ADD COLUMN IF NOT EXISTS source_name          text,
  ADD COLUMN IF NOT EXISTS verified_at          timestamptz,
  ADD COLUMN IF NOT EXISTS verified_by          text,
  ADD COLUMN IF NOT EXISTS about_history        text,
  ADD COLUMN IF NOT EXISTS about_vision         text,
  ADD COLUMN IF NOT EXISTS about_mission        text,
  ADD COLUMN IF NOT EXISTS about_philosophy     text,
  ADD COLUMN IF NOT EXISTS about_achievements   text,
  ADD COLUMN IF NOT EXISTS about_milestones     text,
  ADD COLUMN IF NOT EXISTS campus_overview      text,
  ADD COLUMN IF NOT EXISTS academic_environment text,
  ADD COLUMN IF NOT EXISTS latitude             numeric
    CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  ADD COLUMN IF NOT EXISTS longitude            numeric
    CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  ADD COLUMN IF NOT EXISTS map_url              text,
  ADD COLUMN IF NOT EXISTS admission_email      text,
  ADD COLUMN IF NOT EXISTS admission_phone      text;

COMMENT ON COLUMN public.colleges.status IS
  'Publication status: draft (admin-only, hidden from public API), published (public), archived (hidden, kept for history). Existing rows default to published.';
COMMENT ON COLUMN public.colleges.verification_label IS
  'Human-facing verification label for the profile as a whole. Distinct from verification_status (the 001 data-provenance enum). NULL = not labelled yet.';
COMMENT ON COLUMN public.colleges.stream IS
  'Streams the college offers, e.g. {Engineering,Medical,Management}. Empty until an admin/official source fills it.';
COMMENT ON COLUMN public.colleges.ugc_recognized IS
  'UGC recognition. NULL = unknown / not verified yet (never guess).';
COMMENT ON COLUMN public.colleges.aicte_approved IS
  'AICTE approval. NULL = unknown / not verified yet (never guess).';

-- ============================================================================
-- data_sources — official-data registry fields
-- ============================================================================
ALTER TABLE public.data_sources
  ADD COLUMN IF NOT EXISTS source_type    text,
  ADD COLUMN IF NOT EXISTS official_url   text,
  ADD COLUMN IF NOT EXISTS import_method  text,
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS academic_year  text,
  ADD COLUMN IF NOT EXISTS notes          text;

-- Unique name (case-insensitive) so the registry seed below and admin
-- creates cannot duplicate a source. Guarded: if pre-existing duplicate
-- names make the index impossible, skip it with a notice instead of
-- failing the whole migration (the seed is NOT EXISTS-guarded either way).
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS data_sources_name_unique_idx
    ON public.data_sources (lower(name));
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'data_sources_name_unique_idx skipped (duplicate names?): %', SQLERRM;
END $$;

-- Registry seed: official bodies only, no college facts. import_method is
-- dataset_import for every row — we do NOT assume any of these bodies
-- offers a public API; data comes from an authorized export that an admin
-- imports (preview -> dedupe -> commit as drafts) via the backend.
INSERT INTO public.data_sources (name, url, type, source_type, official_url, import_method, notes)
SELECT v.name, v.official_url, v.source_type, v.source_type, v.official_url,
       'dataset_import',
       'No public API assumed; import authorized export'
FROM (VALUES
  ('AISHE',       'official_registry', 'https://aishe.gov.in'),
  ('UGC',         'official_registry', 'https://www.ugc.gov.in'),
  ('AICTE',       'official_registry', 'https://www.aicte-india.org'),
  ('NAAC',        'accreditation',     'https://www.naac.gov.in'),
  ('NIRF',        'ranking',           'https://www.nirfindia.org'),
  ('Data.gov.in', 'open_data',         'https://data.gov.in')
) AS v(name, source_type, official_url)
WHERE NOT EXISTS (
  SELECT 1 FROM public.data_sources ds WHERE lower(ds.name) = lower(v.name)
);

-- ============================================================================
-- admission_information — dates, deadlines, admission contacts
-- (documents_required, application_deadline, application_url, eligibility,
--  admission_process already exist from 007.)
-- ============================================================================
ALTER TABLE public.admission_information
  ADD COLUMN IF NOT EXISTS opening_date          date,
  ADD COLUMN IF NOT EXISTS closing_date          date,
  ADD COLUMN IF NOT EXISTS deadlines             jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS admission_contact_name  text,
  ADD COLUMN IF NOT EXISTS admission_contact_email text,
  ADD COLUMN IF NOT EXISTS admission_contact_phone text,
  ADD COLUMN IF NOT EXISTS source_name           text,
  ADD COLUMN IF NOT EXISTS verified_at           timestamptz,
  ADD COLUMN IF NOT EXISTS verified_by           text;

COMMENT ON COLUMN public.admission_information.deadlines IS
  'Structured deadline list, e.g. [{"label":"Round 1","date":"2026-06-30"}]. Empty until an admin enters official dates.';

-- ============================================================================
-- college_courses — per-offering admission facts
-- (intake, fees_annual, eligibility already exist from 001.)
-- ============================================================================
ALTER TABLE public.college_courses
  ADD COLUMN IF NOT EXISTS specialization    text,
  ADD COLUMN IF NOT EXISTS admission_process text,
  ADD COLUMN IF NOT EXISTS entrance_exam     text,
  ADD COLUMN IF NOT EXISTS official_url      text;

-- ============================================================================
-- reviews — moderation + admission experience
-- ============================================================================
ALTER TABLE public.reviews
  ADD COLUMN IF NOT EXISTS moderation_status    text NOT NULL DEFAULT 'published'
    CHECK (moderation_status IN ('published', 'pending', 'rejected')),
  ADD COLUMN IF NOT EXISTS admission_experience text;

COMMENT ON COLUMN public.reviews.moderation_status IS
  'Public API only returns published reviews. Existing rows default to published.';

-- ============================================================================
-- college_images — 18-category campus gallery (starts empty; no stock photos)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_images (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  category            text NOT NULL CHECK (category IN (
    'main_campus', 'college_building', 'academic_blocks', 'classroom',
    'computer_labs', 'science_labs', 'library', 'auditorium', 'hostel',
    'sports_ground', 'canteen', 'cafeteria', 'gym', 'swimming_pool',
    'seminar_hall', 'transportation', 'campus_events', 'student_activities'
  )),
  caption             text,
  storage_path        text,
  image_url           text,
  is_cover            boolean NOT NULL DEFAULT false,
  sort_order          int NOT NULL DEFAULT 0,
  uploaded_by         uuid,
  uploaded_at         timestamptz NOT NULL DEFAULT now(),
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  source_url          text,
  academic_year       text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_images IS
  'Campus gallery images by category. Files live in the public Supabase Storage bucket college-images (path <collegeId>/<category>/...); storage_path is the object path, image_url the public URL. Starts empty — no stock/fake campus photos.';

-- ============================================================================
-- college_fees — structured fee rows (per course where known)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_fees (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  course_id           uuid REFERENCES public.courses (id) ON DELETE SET NULL,
  course_name         text,
  academic_year       text,
  tuition_fee         int CHECK (tuition_fee IS NULL OR tuition_fee >= 0),
  admission_fee       int CHECK (admission_fee IS NULL OR admission_fee >= 0),
  registration_fee    int CHECK (registration_fee IS NULL OR registration_fee >= 0),
  examination_fee     int CHECK (examination_fee IS NULL OR examination_fee >= 0),
  hostel_fee          int CHECK (hostel_fee IS NULL OR hostel_fee >= 0),
  mess_fee            int CHECK (mess_fee IS NULL OR mess_fee >= 0),
  transport_fee       int CHECK (transport_fee IS NULL OR transport_fee >= 0),
  other_fee           int CHECK (other_fee IS NULL OR other_fee >= 0),
  total_estimated     int CHECK (total_estimated IS NULL OR total_estimated >= 0),
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  source_url          text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_fees IS
  'Annual fee breakdown in rupees. The public starting_fee is derived ONLY from rows whose verification_status is officially_verified / independently_corroborated / college_reported.';

-- ============================================================================
-- college_placements — placement rows (overall or per department)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_placements (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id            uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  academic_year         text,
  department            text,
  placement_percentage  numeric(5, 2)
    CHECK (placement_percentage IS NULL OR (placement_percentage >= 0 AND placement_percentage <= 100)),
  highest_package_lpa   numeric(8, 2) CHECK (highest_package_lpa IS NULL OR highest_package_lpa >= 0),
  average_package_lpa   numeric(8, 2) CHECK (average_package_lpa IS NULL OR average_package_lpa >= 0),
  median_package_lpa    numeric(8, 2) CHECK (median_package_lpa IS NULL OR median_package_lpa >= 0),
  lowest_package_lpa    numeric(8, 2) CHECK (lowest_package_lpa IS NULL OR lowest_package_lpa >= 0),
  internship_info       text,
  source_document_url   text,
  verification_status   text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name           text,
  source_url            text,
  verified_at           timestamptz,
  verified_by           text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_placements IS
  'Placement statistics (packages in LPA), overall (department NULL) or per department. Complements placement_reports (001); starts empty, official data only.';

-- ============================================================================
-- college_facilities — infrastructure / facilities
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_facilities (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  facility_type       text,
  name                text NOT NULL,
  description         text,
  image_url           text,
  is_available        boolean NOT NULL DEFAULT true,
  capacity            text,
  details             text,
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  source_url          text,
  academic_year       text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- college_faculty
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_faculty (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  name                text NOT NULL,
  photo_url           text,
  designation         text,
  department          text,
  qualification       text,
  specialization      text,
  experience_years    numeric(5, 1) CHECK (experience_years IS NULL OR experience_years >= 0),
  research_interests  text,
  source_url          text,
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  academic_year       text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- college_rankings
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_rankings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  ranking_body        text NOT NULL,
  "rank"              int CHECK ("rank" IS NULL OR "rank" > 0),
  category            text,
  academic_year       text,
  source_url          text,
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- college_accreditations
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_accreditations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  body                text NOT NULL,
  grade               text,
  status              text,
  valid_until         date,
  source_url          text,
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  academic_year       text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- college_documents — brochures / official documents
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  title               text NOT NULL,
  document_type       text,
  url                 text,
  storage_path        text,
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  source_url          text,
  academic_year       text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- college_verification — per-section verification metadata
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_verification (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id    uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  section       text NOT NULL,
  status        text NOT NULL DEFAULT 'pending_verification'
    CHECK (status IN (
      'verified_official', 'admin_verified', 'college_submitted',
      'pending_verification', 'not_available', 'outdated'
    )),
  source_name   text,
  source_url    text,
  verified_at   timestamptz,
  verified_by   text,
  academic_year text,
  notes         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_verification IS
  'Per-section verification label for a college profile (section e.g. fees, placements, gallery, faculty). One row per (college, section) is the admin convention; not DB-enforced so history can be kept.';

-- ============================================================================
-- college_links — official links
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_links (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  link_type           text,
  label               text,
  url                 text NOT NULL,
  sort_order          int NOT NULL DEFAULT 0,
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  source_url          text,
  academic_year       text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- college_nearby — nearby places
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_nearby (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id          uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  place_type          text NOT NULL DEFAULT 'other'
    CHECK (place_type IN ('railway_station', 'airport', 'bus_station', 'hospital', 'accommodation', 'other')),
  name                text NOT NULL,
  distance_km         numeric(8, 2) CHECK (distance_km IS NULL OR distance_km >= 0),
  address             text,
  map_url             text,
  verification_status text NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN (
      'officially_verified', 'independently_corroborated', 'college_reported',
      'student_reported', 'pending_verification', 'outdated', 'rejected', 'demo'
    )),
  source_name         text,
  source_url          text,
  academic_year       text,
  verified_at         timestamptz,
  verified_by         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- api_sync_logs — dataset import runs (service-role only, see 014)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.api_sync_logs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data_source_id   uuid REFERENCES public.data_sources (id) ON DELETE SET NULL,
  source_name      text,
  academic_year    text,
  status           text NOT NULL DEFAULT 'completed'
    CHECK (status IN ('running', 'completed', 'partial', 'failed')),
  records_imported int NOT NULL DEFAULT 0 CHECK (records_imported >= 0),
  records_updated  int NOT NULL DEFAULT 0 CHECK (records_updated >= 0),
  records_skipped  int NOT NULL DEFAULT 0 CHECK (records_skipped >= 0),
  records_failed   int NOT NULL DEFAULT 0 CHECK (records_failed >= 0),
  errors           jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.api_sync_logs IS
  'One row per dataset import commit (POST /api/discovery-admin/import/commit). Imports never overwrite existing colleges: duplicates are skipped and counted here.';

-- ============================================================================
-- college_drafts — multi-step college creation/edit drafts (service-role only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.college_drafts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by   uuid NOT NULL,
  college_id   uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  title        text,
  current_step int NOT NULL DEFAULT 1 CHECK (current_step >= 1),
  form_data    jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'archived')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_drafts IS
  'Saved state of the multi-step college form. form_data holds { college: {...}, sections: { images: [...], fees: [...] } } (basic alias accepted by the backend). Publishing a draft creates/updates the college and its sections.';

-- ============================================================================
-- review_photos — student photos attached to a review (moderated)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.review_photos (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id         uuid NOT NULL REFERENCES public.reviews (id) ON DELETE CASCADE,
  user_id           uuid,
  storage_path      text,
  image_url         text,
  caption           text,
  moderation_status text NOT NULL DEFAULT 'pending'
    CHECK (moderation_status IN ('published', 'pending', 'rejected')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.review_photos IS
  'Photos uploaded by a review author (bucket college-images, path reviews/<userId>/<reviewId>/...). New photos are pending; only published photos are returned by the public API.';

-- ============================================================================
-- updated_at triggers for every new table
-- ============================================================================
DROP TRIGGER IF EXISTS trg_college_images_set_updated_at ON public.college_images;
CREATE TRIGGER trg_college_images_set_updated_at
  BEFORE UPDATE ON public.college_images
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_fees_set_updated_at ON public.college_fees;
CREATE TRIGGER trg_college_fees_set_updated_at
  BEFORE UPDATE ON public.college_fees
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_placements_set_updated_at ON public.college_placements;
CREATE TRIGGER trg_college_placements_set_updated_at
  BEFORE UPDATE ON public.college_placements
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_facilities_set_updated_at ON public.college_facilities;
CREATE TRIGGER trg_college_facilities_set_updated_at
  BEFORE UPDATE ON public.college_facilities
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_faculty_set_updated_at ON public.college_faculty;
CREATE TRIGGER trg_college_faculty_set_updated_at
  BEFORE UPDATE ON public.college_faculty
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_rankings_set_updated_at ON public.college_rankings;
CREATE TRIGGER trg_college_rankings_set_updated_at
  BEFORE UPDATE ON public.college_rankings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_accreditations_set_updated_at ON public.college_accreditations;
CREATE TRIGGER trg_college_accreditations_set_updated_at
  BEFORE UPDATE ON public.college_accreditations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_documents_set_updated_at ON public.college_documents;
CREATE TRIGGER trg_college_documents_set_updated_at
  BEFORE UPDATE ON public.college_documents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_verification_set_updated_at ON public.college_verification;
CREATE TRIGGER trg_college_verification_set_updated_at
  BEFORE UPDATE ON public.college_verification
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_links_set_updated_at ON public.college_links;
CREATE TRIGGER trg_college_links_set_updated_at
  BEFORE UPDATE ON public.college_links
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_nearby_set_updated_at ON public.college_nearby;
CREATE TRIGGER trg_college_nearby_set_updated_at
  BEFORE UPDATE ON public.college_nearby
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_api_sync_logs_set_updated_at ON public.api_sync_logs;
CREATE TRIGGER trg_api_sync_logs_set_updated_at
  BEFORE UPDATE ON public.api_sync_logs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_college_drafts_set_updated_at ON public.college_drafts;
CREATE TRIGGER trg_college_drafts_set_updated_at
  BEFORE UPDATE ON public.college_drafts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_review_photos_set_updated_at ON public.review_photos;
CREATE TRIGGER trg_review_photos_set_updated_at
  BEFORE UPDATE ON public.review_photos
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- Indexes
-- ============================================================================
-- Discovery filters on colleges
CREATE INDEX IF NOT EXISTS idx_colleges_state          ON public.colleges (state);
CREATE INDEX IF NOT EXISTS idx_colleges_city           ON public.colleges (city);
CREATE INDEX IF NOT EXISTS idx_colleges_district       ON public.colleges (district);
CREATE INDEX IF NOT EXISTS idx_colleges_type           ON public.colleges (type);
CREATE INDEX IF NOT EXISTS idx_colleges_status         ON public.colleges (status);
CREATE INDEX IF NOT EXISTS idx_colleges_naac_grade     ON public.colleges (naac_grade);
CREATE INDEX IF NOT EXISTS idx_colleges_stream_gin     ON public.colleges USING gin (stream);
-- idx_colleges_nirf_rank already exists from 001.

-- Profile sections by college
CREATE INDEX IF NOT EXISTS idx_college_images_college_category
  ON public.college_images (college_id, category);
CREATE INDEX IF NOT EXISTS idx_college_fees_college_id
  ON public.college_fees (college_id);
CREATE INDEX IF NOT EXISTS idx_college_fees_course_id
  ON public.college_fees (course_id);
CREATE INDEX IF NOT EXISTS idx_college_placements_college_id
  ON public.college_placements (college_id);
CREATE INDEX IF NOT EXISTS idx_college_facilities_college_id
  ON public.college_facilities (college_id);
CREATE INDEX IF NOT EXISTS idx_college_faculty_college_id
  ON public.college_faculty (college_id);
CREATE INDEX IF NOT EXISTS idx_college_rankings_college_id
  ON public.college_rankings (college_id);
CREATE INDEX IF NOT EXISTS idx_college_accreditations_college_id
  ON public.college_accreditations (college_id);
CREATE INDEX IF NOT EXISTS idx_college_documents_college_id
  ON public.college_documents (college_id);
CREATE INDEX IF NOT EXISTS idx_college_verification_college_section
  ON public.college_verification (college_id, section);
CREATE INDEX IF NOT EXISTS idx_college_links_college_id
  ON public.college_links (college_id);
CREATE INDEX IF NOT EXISTS idx_college_nearby_college_id
  ON public.college_nearby (college_id);
CREATE INDEX IF NOT EXISTS idx_api_sync_logs_data_source_id
  ON public.api_sync_logs (data_source_id);
CREATE INDEX IF NOT EXISTS idx_api_sync_logs_created_at
  ON public.api_sync_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_college_drafts_created_by
  ON public.college_drafts (created_by);
CREATE INDEX IF NOT EXISTS idx_college_drafts_college_id
  ON public.college_drafts (college_id);
CREATE INDEX IF NOT EXISTS idx_review_photos_review_id
  ON public.review_photos (review_id);
CREATE INDEX IF NOT EXISTS idx_reviews_moderation_status
  ON public.reviews (moderation_status);

ALTER TABLE public.data_sources ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE public.data_sources ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
