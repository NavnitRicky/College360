-- ============================================================================
-- College360 — Migration 016: mandatory college approval workflow
-- ============================================================================
-- Run AFTER 015_grants.sql in the Supabase SQL Editor.
--
-- Rule (non-negotiable): EVERY new college needs explicit super-admin
-- approval before it is publicly visible. Only status='published' is
-- public; draft / pending_review / info_requested / rejected / suspended /
-- archived are never public (backend API + RLS below both enforce this).
--
-- Three intake channels (colleges.intake_channel):
--   admin_manual      — super admin creates it in the admin UI. It lands as
--                       a draft unless the admin explicitly chooses
--                       "Approve and Publish" (recorded in
--                       college_approval_events + audit_logs).
--   admin_import      — CSV/Excel dataset import; lands pending_review.
--   owner_submission  — a signed-in college owner submits it with
--                       documents; lands pending_review.
--   government_import — RESERVED for future AISHE/AICTE/UGC/NIRF snapshot
--                       ingestion. No ingestion exists yet; the value is
--                       accepted by the CHECK so the later phase needs no
--                       schema change. Such rows will also land
--                       pending_review and need the same approval.
--
-- Data verification (colleges.verification_status / verification_label) is
-- SEPARATE from listing approval (colleges.status) and from ownership
-- verification (college_claims): approving a claim grants college-admin
-- access and never changes listing status; approving data verification
-- never publishes a pending college.
--
-- Submission documents live in colleges.submission_documents (jsonb array
-- of { name, storage_path } pointing at the PRIVATE storage bucket
-- 'college-submission-documents' — create that bucket in the Supabase
-- dashboard, Storage -> New bucket, NOT public; the backend answers an
-- honest 503 until it exists). The column is private three ways:
--   1. colleges RLS (below) only exposes published rows to anon /
--      authenticated at all;
--   2. column-level SELECT grants (below) exclude the intake/review
--      columns from anon / authenticated, so even a published college's
--      submission documents / submitter / review reason cannot be read
--      with the anon key through PostgREST;
--   3. the backend's public college mappers strip those fields.
-- Owners and super admins read documents only through the backend, which
-- issues short-lived signed download URLs.
--
-- Existing rows are untouched: the 8 demo colleges stay 'published'.
-- Only the DEFAULT changes, so any future insert that omits status lands
-- in pending_review and can never publish by accident.
--
-- RE-RUNNABLE: ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS /
-- CREATE INDEX IF NOT EXISTS / DROP POLICY IF EXISTS / DROP TRIGGER IF
-- EXISTS, and the status CHECK is replaced via a guarded DO block.
-- WARNING: do not re-run 015_grants.sql after this migration without
-- re-running 016 afterwards — 015's blanket table grants would undo
-- the column-level privacy on colleges below.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- colleges — approval status lifecycle + intake/review metadata
-- ----------------------------------------------------------------------------
-- Replace the 013 status CHECK (draft/published/archived) with the full
-- approval lifecycle. The constraint name from the inline CHECK in 013 is
-- colleges_status_check, but drop by definition match as well so a
-- differently-named constraint cannot survive and reject the new values.
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.colleges'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
      AND pg_get_constraintdef(oid) ILIKE '%draft%'
  LOOP
    EXECUTE format('ALTER TABLE public.colleges DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE public.colleges
  ADD CONSTRAINT colleges_status_check
    CHECK (status IN (
      'draft', 'pending_review', 'published', 'info_requested',
      'rejected', 'suspended', 'archived'
    ));

-- Omitted status must never publish.
ALTER TABLE public.colleges
  ALTER COLUMN status SET DEFAULT 'pending_review';

ALTER TABLE public.colleges
  ADD COLUMN IF NOT EXISTS intake_channel text
    CHECK (intake_channel IS NULL OR intake_channel IN (
      'admin_manual', 'admin_import', 'owner_submission', 'government_import'
    )),
  ADD COLUMN IF NOT EXISTS submitted_by uuid,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_reason text,
  ADD COLUMN IF NOT EXISTS submission_documents jsonb NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.colleges.status IS
  'Listing approval status. ONLY published is public. draft (admin working copy), pending_review (awaiting super-admin approval), info_requested (admin asked submitter for more information), rejected, suspended (was published, taken down), archived are never public. New rows default to pending_review.';
COMMENT ON COLUMN public.colleges.intake_channel IS
  'How the college entered the system: admin_manual, admin_import, owner_submission, or government_import (reserved for future official-data ingestion). NULL for pre-016 rows.';
COMMENT ON COLUMN public.colleges.submitted_by IS
  'Auth user id of whoever submitted/imported/created the college for review. Private (no anon/authenticated SELECT grant).';
COMMENT ON COLUMN public.colleges.approved_by IS
  'Auth user id of the super admin who approved publication. Private.';
COMMENT ON COLUMN public.colleges.review_reason IS
  'Latest reject / request-info / suspend reason shown to the submitter. Private.';
COMMENT ON COLUMN public.colleges.submission_documents IS
  'Owner-submitted supporting documents: jsonb array of { name, storage_path } in the private college-submission-documents bucket. Private — never exposed publicly; backend issues signed URLs to the submitter and super admins only.';

CREATE INDEX IF NOT EXISTS idx_colleges_status_submitted_at
  ON public.colleges (status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_colleges_submitted_by
  ON public.colleges (submitted_by);
CREATE INDEX IF NOT EXISTS idx_colleges_intake_channel
  ON public.colleges (intake_channel);

-- ----------------------------------------------------------------------------
-- college_approval_events — append-only approval history (service-role only)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.college_approval_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id  uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  actor_id    uuid,
  action      text NOT NULL,
  from_status text,
  to_status   text,
  reason      text,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_approval_events IS
  'Append-only history of the college approval workflow (submitted, approved, rejected, info_requested, info_provided, suspended, reinstated, unpublished, archived, claim_*). Service-role only: RLS enabled with NO policies, like api_sync_logs.';

CREATE INDEX IF NOT EXISTS idx_college_approval_events_college
  ON public.college_approval_events (college_id, created_at DESC);

ALTER TABLE public.college_approval_events ENABLE ROW LEVEL SECURITY;
-- Deliberately NO policies. Also undo the blanket grants 015 default
-- privileges may have issued to the API roles for this internal table.
REVOKE ALL ON public.college_approval_events FROM anon, authenticated;
GRANT ALL ON public.college_approval_events TO service_role;

-- ----------------------------------------------------------------------------
-- college_claims — ownership verification (separate from listing approval)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.college_claims (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id  uuid NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  claimant_id uuid NOT NULL,
  status      text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'info_requested')),
  message     text,
  documents   jsonb NOT NULL DEFAULT '[]'::jsonb,
  reviewed_by uuid,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.college_claims IS
  'Ownership claims: a signed-in user asks to administer an existing college, with supporting documents ({ name, storage_path } in the private college-submission-documents bucket). Super-admin approval inserts a college_admins row; it NEVER changes colleges.status or verification fields. Writes go through the backend (service role) only.';

CREATE INDEX IF NOT EXISTS idx_college_claims_college_id
  ON public.college_claims (college_id);
CREATE INDEX IF NOT EXISTS idx_college_claims_claimant_id
  ON public.college_claims (claimant_id);
CREATE INDEX IF NOT EXISTS idx_college_claims_status
  ON public.college_claims (status);

-- At most one OPEN claim (pending or awaiting claimant info) per user per
-- college; the backend also checks and answers 409.
CREATE UNIQUE INDEX IF NOT EXISTS college_claims_one_open_per_user_idx
  ON public.college_claims (college_id, claimant_id)
  WHERE status IN ('pending', 'info_requested');

DROP TRIGGER IF EXISTS trg_college_claims_set_updated_at ON public.college_claims;
CREATE TRIGGER trg_college_claims_set_updated_at
  BEFORE UPDATE ON public.college_claims
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.college_claims ENABLE ROW LEVEL SECURITY;

-- Claimants may read their own claims directly; all writes are backend
-- service-role only (no INSERT/UPDATE/DELETE policies).
DROP POLICY IF EXISTS "Claimants can view their own claims" ON public.college_claims;
CREATE POLICY "Claimants can view their own claims"
  ON public.college_claims FOR SELECT
  TO authenticated
  USING (claimant_id = auth.uid());

REVOKE ALL ON public.college_claims FROM anon;
-- SELECT only (own rows via the policy above); writes are backend
-- service-role only, so no INSERT/UPDATE/DELETE grant at all.
REVOKE INSERT, UPDATE, DELETE ON public.college_claims FROM authenticated;
GRANT SELECT ON public.college_claims TO authenticated;
GRANT ALL ON public.college_claims TO service_role;

-- ----------------------------------------------------------------------------
-- colleges RLS — only published colleges are publicly readable
-- ----------------------------------------------------------------------------
-- Replaces the 002 "Public read access" USING (true) policy: pending /
-- rejected / suspended / info-requested / draft / archived colleges must
-- not be readable with the anon key either, not just hidden by the API.
ALTER TABLE public.colleges ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read access" ON public.colleges;
DROP POLICY IF EXISTS "Published colleges are publicly readable" ON public.colleges;
CREATE POLICY "Published colleges are publicly readable"
  ON public.colleges FOR SELECT
  TO anon, authenticated
  USING (status = 'published');

-- Column-level privacy: RLS decides rows, grants decide columns. Remove
-- the table-level SELECT grant 015 issued and re-grant SELECT on every
-- column EXCEPT the intake/review columns, so submission documents,
-- submitter/approver ids and review reasons stay private even on
-- published rows. (INSERT/UPDATE/DELETE grants from 015 remain, but RLS
-- has no write policies for anon/authenticated, so writes stay blocked;
-- the backend writes via service_role, which bypasses RLS.)
-- NOTE for future migrations: a NEW public column on colleges needs an
-- explicit GRANT SELECT (that_column) to anon, authenticated to be
-- readable directly; backend API reads are unaffected.
DO $$
DECLARE
  public_columns text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
    INTO public_columns
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'colleges'
    AND column_name NOT IN (
      'intake_channel', 'submitted_by', 'submitted_at',
      'approved_by', 'approved_at', 'review_reason', 'submission_documents'
    );

  REVOKE SELECT ON public.colleges FROM anon, authenticated;
  EXECUTE format(
    'GRANT SELECT (%s) ON public.colleges TO anon, authenticated',
    public_columns
  );
END $$;

GRANT ALL ON public.colleges TO service_role;
