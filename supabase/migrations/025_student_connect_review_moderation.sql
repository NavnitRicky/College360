-- 025: Student Connect premium review moderation + editing.
-- Ratings stay premium-only (completed consultations, migration 018);
-- free connect has no rating. This adds admin hide/unhide columns and
-- an edit timestamp. Hidden reviews are excluded by the backend from
-- student_connect_mentors.rating_avg/rating_count and from the
-- mentor's review list. Students may edit their own review within
-- 7 days of created_at (enforced server-side; one per booking stays).
-- Idempotent / re-runnable. Do NOT re-run 015 after this.

ALTER TABLE public.student_connect_reviews
  ADD COLUMN IF NOT EXISTS is_hidden boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hidden_reason text,
  ADD COLUMN IF NOT EXISTS hidden_by uuid,
  ADD COLUMN IF NOT EXISTS hidden_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.student_connect_reviews'::regclass
      AND conname = 'student_connect_reviews_hidden_reason_check'
  ) THEN
    ALTER TABLE public.student_connect_reviews
      ADD CONSTRAINT student_connect_reviews_hidden_reason_check
      CHECK (hidden_reason IS NULL OR char_length(hidden_reason) <= 2000);
  END IF;
END $$;

COMMENT ON COLUMN public.student_connect_reviews.is_hidden IS
  'Admin moderation (025): hidden reviews are excluded from mentor rating_avg/rating_count and the mentor review list.';
COMMENT ON COLUMN public.student_connect_reviews.hidden_reason IS
  'Why a super admin hid this review (025); cleared on unhide.';
COMMENT ON COLUMN public.student_connect_reviews.hidden_by IS
  'Super admin user id who hid this review (025); cleared on unhide.';
COMMENT ON COLUMN public.student_connect_reviews.hidden_at IS
  'When this review was hidden (025); cleared on unhide.';
COMMENT ON COLUMN public.student_connect_reviews.updated_at IS
  'Last student edit of this review (025); edits allowed within 7 days of created_at, server-enforced.';

CREATE INDEX IF NOT EXISTS idx_sc_reviews_visible_mentor
  ON public.student_connect_reviews (mentor_id, created_at DESC)
  WHERE is_hidden = false;

CREATE INDEX IF NOT EXISTS idx_sc_reviews_hidden
  ON public.student_connect_reviews (created_at DESC)
  WHERE is_hidden = true;

-- Recompute every mentor rating from visible reviews only, so the
-- stored average/count can never include a hidden review (also fixes
-- any pre-existing drift). Mentors with no visible reviews go back to
-- 0/0, which the UI shows as "No reviews yet" — never a fake rating.
UPDATE public.student_connect_mentors m
SET rating_avg = COALESCE(v.avg_rating, 0),
    rating_count = COALESCE(v.review_count, 0)
FROM (
  SELECT mentor_id,
         ROUND(AVG(rating)::numeric, 2) AS avg_rating,
         COUNT(*)::int AS review_count
  FROM public.student_connect_reviews
  WHERE is_hidden = false
  GROUP BY mentor_id
) v
WHERE v.mentor_id = m.id;

UPDATE public.student_connect_mentors m
SET rating_avg = 0,
    rating_count = 0
WHERE NOT EXISTS (
  SELECT 1 FROM public.student_connect_reviews r
  WHERE r.mentor_id = m.id AND r.is_hidden = false
)
AND (m.rating_avg IS DISTINCT FROM 0 OR m.rating_count IS DISTINCT FROM 0);
