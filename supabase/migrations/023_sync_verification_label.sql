-- 023: sync stale verification_label with authoritative verification_status.
-- Admin Approve set verification_status='officially_verified' but left
-- verification_label='pending_verification', so public cards showed pending.
-- Idempotent; safe to re-run. Never re-run 015 after this.
UPDATE public.colleges
SET verification_label = 'verified_official'
WHERE verification_status IN ('officially_verified', 'independently_corroborated')
  AND verification_label IS DISTINCT FROM 'verified_official';

UPDATE public.colleges
SET verification_label = 'pending_verification'
WHERE verification_status IN ('pending_verification', 'student_reported')
  AND verification_label IS DISTINCT FROM 'pending_verification';

UPDATE public.colleges
SET verification_label = NULL
WHERE verification_status IN ('rejected', 'demo')
  AND verification_label IS NOT NULL;
