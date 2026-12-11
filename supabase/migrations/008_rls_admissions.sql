-- ============================================================================
-- College360 — Migration 008: Row Level Security for admissions (Phase 4)
-- ============================================================================
-- Run AFTER 007_admissions.sql in the Supabase SQL Editor.
-- Re-runnable: DROP POLICY IF EXISTS before every CREATE POLICY.
--
-- Policy model:
--   * admission_information + cutoffs: public SELECT (anon +
--     authenticated). NO public INSERT / UPDATE / DELETE — writes go
--     through the service_role key (backend) only, and cutoff writes
--     are additionally gated in the backend route to SUPER_ADMIN_EMAILS.
--   * applications / application_documents / application_status_history:
--     owner only (auth.uid() = user_id, or via the parent application).
--     Owner DELETE on applications is restricted to draft rows.
--   * counselling_records / counselling_preferences: owner only.
--   * service_role bypasses RLS entirely, so no policy is needed for it.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Enable RLS on every Phase 4 table
-- ---------------------------------------------------------------------------
ALTER TABLE public.admission_information      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.applications               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.application_documents      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.application_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.counselling_records        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.counselling_preferences    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cutoffs                    ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Public SELECT on admission_information + cutoffs (catalogue data)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public read access" ON public.admission_information;
CREATE POLICY "Public read access" ON public.admission_information
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Public read access" ON public.cutoffs;
CREATE POLICY "Public read access" ON public.cutoffs
  FOR SELECT TO anon, authenticated USING (true);

-- ---------------------------------------------------------------------------
-- applications — owner only; DELETE only while the row is a draft
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Owner read access" ON public.applications;
CREATE POLICY "Owner read access" ON public.applications
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owner insert access" ON public.applications;
CREATE POLICY "Owner insert access" ON public.applications
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owner update access" ON public.applications;
CREATE POLICY "Owner update access" ON public.applications
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owner delete draft access" ON public.applications;
CREATE POLICY "Owner delete draft access" ON public.applications
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id AND status = 'draft');

-- ---------------------------------------------------------------------------
-- application_documents — owner only, via the parent application.
-- No DELETE policy: documents are records; the backend never deletes them.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Owner read access" ON public.application_documents;
CREATE POLICY "Owner read access" ON public.application_documents
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.applications a
      WHERE a.id = application_documents.application_id
        AND a.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Owner insert access" ON public.application_documents;
CREATE POLICY "Owner insert access" ON public.application_documents
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.applications a
      WHERE a.id = application_documents.application_id
        AND a.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Owner update access" ON public.application_documents;
CREATE POLICY "Owner update access" ON public.application_documents
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.applications a
      WHERE a.id = application_documents.application_id
        AND a.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.applications a
      WHERE a.id = application_documents.application_id
        AND a.user_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- application_status_history — owner read only (backend writes it).
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Owner read access" ON public.application_status_history;
CREATE POLICY "Owner read access" ON public.application_status_history
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.applications a
      WHERE a.id = application_status_history.application_id
        AND a.user_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- counselling_records — owner only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Owner read access" ON public.counselling_records;
CREATE POLICY "Owner read access" ON public.counselling_records
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owner insert access" ON public.counselling_records;
CREATE POLICY "Owner insert access" ON public.counselling_records
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owner update access" ON public.counselling_records;
CREATE POLICY "Owner update access" ON public.counselling_records
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- counselling_preferences — owner only, via the parent record
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Owner read access" ON public.counselling_preferences;
CREATE POLICY "Owner read access" ON public.counselling_preferences
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.counselling_records r
      WHERE r.id = counselling_preferences.record_id
        AND r.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Owner insert access" ON public.counselling_preferences;
CREATE POLICY "Owner insert access" ON public.counselling_preferences
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.counselling_records r
      WHERE r.id = counselling_preferences.record_id
        AND r.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Owner update access" ON public.counselling_preferences;
CREATE POLICY "Owner update access" ON public.counselling_preferences
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.counselling_records r
      WHERE r.id = counselling_preferences.record_id
        AND r.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.counselling_records r
      WHERE r.id = counselling_preferences.record_id
        AND r.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Owner delete access" ON public.counselling_preferences;
CREATE POLICY "Owner delete access" ON public.counselling_preferences
  FOR DELETE TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.counselling_records r
      WHERE r.id = counselling_preferences.record_id
        AND r.user_id = auth.uid()
    )
  );
