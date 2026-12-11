-- ============================================================================
-- College360 — Migration 010: RLS for admin tables (Phase 5)
-- ============================================================================
-- Run AFTER 009_admin.sql in the Supabase SQL Editor.
--
-- Policy model (per the Phase 5 spec):
--   * college_admins / institution_verifications / refunds /
--     college_events / event_registrations / college_review_responses:
--     NO public access at all — RLS is enabled and NO policies are
--     created. Only service_role (the backend, which enforces who may
--     read/write: super admins via SUPER_ADMIN_EMAILS, college admins
--     via the college_admins table) can touch these tables. In Supabase,
--     service_role bypasses RLS entirely, so no policy is needed for it.
--   * audit_logs already has RLS enabled with no policies (002_rls.sql);
--     it is not touched here.
--
-- RE-RUNNABLE: ALTER TABLE ... ENABLE ROW LEVEL SECURITY is idempotent,
-- and every DROP POLICY uses IF EXISTS before CREATE POLICY — but this
-- file deliberately creates NO policies, so a re-run is a no-op.
-- ============================================================================

ALTER TABLE public.college_admins             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.institution_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_events             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_registrations        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.college_review_responses   ENABLE ROW LEVEL SECURITY;

-- Deliberately NO policies on any of the tables above (service_role only).
-- If a future requirement needs a public policy, add it here with
-- DROP POLICY IF EXISTS ... before CREATE POLICY, following 004.
DROP POLICY IF EXISTS "No public access" ON public.college_admins;
DROP POLICY IF EXISTS "No public access" ON public.institution_verifications;
DROP POLICY IF EXISTS "No public access" ON public.refunds;
DROP POLICY IF EXISTS "No public access" ON public.college_events;
DROP POLICY IF EXISTS "No public access" ON public.event_registrations;
DROP POLICY IF EXISTS "No public access" ON public.college_review_responses;
