/**
 * College reviews (Phase 2).
 *   GET  /api/colleges/:slug/reviews — public, paginated, with author
 *        public profiles, helpful_count, and averages computed from REAL
 *        rows only (null when no reviews / no ratings in a category).
 *   POST /api/colleges/:slug/reviews — auth; one review per user per
 *        college (409 on a second one).
 *   POST /api/reviews/:id/helpful — auth; toggles the helpful vote.
 *   POST /api/reviews/:id/report — auth; moderation report.
 *   DELETE /api/reviews/:id — auth; author only.
 *
 * Mounted at /api (see app.ts) so the college-scoped paths read
 * naturally alongside the colleges router.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { computeReviewAverages, mapReviewWithMeta } from '../lib/mappers';
import { getCollegeNames, getProfilesByUserIds, publicProfileFor } from '../lib/networking';
import {
  b,
  dbErrorStatus,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const reviewsRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const RATING_COLUMNS = [
  'rating',
  'rating_academics',
  'rating_faculty',
  'rating_placements',
  'rating_hostel',
  'rating_mess',
  'rating_infrastructure',
  'rating_campus',
  'rating_student_life',
  'rating_administration',
] as const;

const reviewsQuerySchema = z.object({ ...paginationSchema });

type ReviewsQuery = z.infer<typeof reviewsQuerySchema>;

async function loadCollegeBySlug(sb: Sb, slug: string): Promise<Row | null> {
  const { data, error } = await sb.from('colleges').select('id, slug').eq('slug', slug).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

async function helpfulCountsByReview(sb: Sb, reviewIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (reviewIds.length === 0) return counts;
  const { data, error } = await sb.from('review_helpful_votes').select('review_id').in('review_id', reviewIds);
  if (error) throw error;
  for (const row of ((data ?? []) as unknown as Row[])) {
    const key = row.review_id as string;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

reviewsRouter.get(
  '/colleges/:slug/reviews',
  validateQuery(reviewsQuerySchema),
  async (req: Request, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const query = q<ReviewsQuery>(req);
    try {
      const college = await loadCollegeBySlug(sb, req.params.slug);
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      const collegeId = college.id as string;
      const { from, to } = paginationRange(query.page, query.limit);
      const [{ data, error, count }, allRatingsRes] = await Promise.all([
        sb
          .from('reviews')
          .select('*', { count: 'exact' })
          .eq('college_id', collegeId)
          .order('created_at', { ascending: false })
          .range(from, to),
        sb.from('reviews').select(RATING_COLUMNS.join(', ')).eq('college_id', collegeId),
      ]);
      if (error) throw error;
      if (allRatingsRes.error) throw allRatingsRes.error;
      const rows = (data ?? []) as Row[];
      const reviewIds = rows.map((r) => r.id as string);
      const [helpfulCounts, profiles] = await Promise.all([
        helpfulCountsByReview(sb, reviewIds),
        getProfilesByUserIds(
          sb,
          [...new Set(rows.map((r) => r.user_id as string).filter(Boolean))],
        ),
      ]);
      const collegeNames = await getCollegeNames(
        sb,
        [...profiles.values()].flatMap((p) => [p.student?.college_id as string, p.alumni?.college_id as string]),
      );
      const mapped = rows.map((row) =>
        mapReviewWithMeta(
          row,
          row.user_id
            ? publicProfileFor(row.user_id as string, profiles.get(row.user_id as string), collegeNames)
            : publicProfileFor('', undefined, collegeNames),
          helpfulCounts.get(row.id as string) ?? 0,
        ),
      );
      res.json({
        ...paginatedResponse(mapped, count ?? 0, query.page, query.limit),
        averages: computeReviewAverages((allRatingsRes.data ?? []) as unknown as Row[]),
      });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch reviews' });
    }
  },
);

const reviewBodySchema = z.object({
  rating: z.number().int().min(1).max(5),
  rating_academics: z.number().int().min(1).max(5).optional().nullable(),
  rating_faculty: z.number().int().min(1).max(5).optional().nullable(),
  rating_placements: z.number().int().min(1).max(5).optional().nullable(),
  rating_hostel: z.number().int().min(1).max(5).optional().nullable(),
  rating_mess: z.number().int().min(1).max(5).optional().nullable(),
  rating_infrastructure: z.number().int().min(1).max(5).optional().nullable(),
  rating_campus: z.number().int().min(1).max(5).optional().nullable(),
  rating_student_life: z.number().int().min(1).max(5).optional().nullable(),
  rating_administration: z.number().int().min(1).max(5).optional().nullable(),
  title: z.string().trim().max(200).optional().nullable(),
  body: z.string().trim().max(5000).optional().nullable(),
  academic_year: z.string().trim().max(20).optional().nullable(),
});

type ReviewBody = z.infer<typeof reviewBodySchema>;

reviewsRouter.post(
  '/colleges/:slug/reviews',
  requireAuth,
  validateBody(reviewBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<ReviewBody>(req);
    try {
      const college = await loadCollegeBySlug(sb, req.params.slug);
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      const collegeId = college.id as string;
      const { data: existing, error: existingError } = await sb
        .from('reviews')
        .select('id')
        .eq('college_id', collegeId)
        .eq('user_id', req.user!.id)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing) {
        res.status(409).json({ error: 'You have already reviewed this college' });
        return;
      }
      const insertRow: Record<string, unknown> = {
        college_id: collegeId,
        user_id: req.user!.id,
        rating: body.rating,
        verified_enrolment: false,
      };
      for (const key of [
        'rating_academics',
        'rating_faculty',
        'rating_placements',
        'rating_hostel',
        'rating_mess',
        'rating_infrastructure',
        'rating_campus',
        'rating_student_life',
        'rating_administration',
        'title',
        'body',
        'academic_year',
      ] as const) {
        if (body[key] !== undefined) insertRow[key] = body[key];
      }
      const { data, error } = await sb.from('reviews').insert(insertRow).select().single();
      if (error) throw error;
      const row = data as Row;
      const profiles = await getProfilesByUserIds(sb, [req.user!.id]);
      const collegeNames = await getCollegeNames(sb, [
        (profiles.get(req.user!.id)?.student?.college_id as string) ?? '',
        (profiles.get(req.user!.id)?.alumni?.college_id as string) ?? '',
      ]);
      res
        .status(201)
        .json(
          mapReviewWithMeta(
            row,
            publicProfileFor(req.user!.id, profiles.get(req.user!.id), collegeNames),
            0,
          ),
        );
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create review' });
    }
  },
);

async function loadReview(sb: Sb, reviewId: string): Promise<Row | null> {
  const { data, error } = await sb.from('reviews').select('*').eq('id', reviewId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

function parseReviewId(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid review id' });
    return null;
  }
  return parsed.data;
}

async function helpfulCountFor(sb: Sb, reviewId: string): Promise<number> {
  const { data, error } = await sb.from('review_helpful_votes').select('id').eq('review_id', reviewId);
  if (error) throw error;
  return (data ?? []).length;
}

reviewsRouter.post('/reviews/:id/helpful', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  // Route is mounted at /api, so the param lives under /reviews/:id.
  const reviewId = parseReviewId(req, res);
  if (!reviewId) return;
  try {
    const review = await loadReview(sb, reviewId);
    if (!review) {
      res.status(404).json({ error: 'Review not found' });
      return;
    }
    const { data: existing, error: existingError } = await sb
      .from('review_helpful_votes')
      .select('id')
      .eq('review_id', reviewId)
      .eq('user_id', req.user!.id)
      .maybeSingle();
    if (existingError) throw existingError;
    let voted: boolean;
    if (existing) {
      const { error } = await sb
        .from('review_helpful_votes')
        .delete()
        .eq('review_id', reviewId)
        .eq('user_id', req.user!.id);
      if (error) throw error;
      voted = false;
    } else {
      const { error } = await sb
        .from('review_helpful_votes')
        .insert({ review_id: reviewId, user_id: req.user!.id });
      if (error) throw error;
      voted = true;
    }
    res.json({ helpful_count: await helpfulCountFor(sb, reviewId), voted });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to vote review helpful' });
  }
});

const reviewReportBodySchema = z.object({ reason: z.string().trim().min(1).max(1000) });

reviewsRouter.post(
  '/reviews/:id/report',
  requireAuth,
  validateBody(reviewReportBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const reviewId = parseReviewId(req, res);
    if (!reviewId) return;
    const { reason } = b<{ reason: string }>(req);
    try {
      const review = await loadReview(sb, reviewId);
      if (!review) {
        res.status(404).json({ error: 'Review not found' });
        return;
      }
      const { error } = await sb
        .from('review_reports')
        .insert({ review_id: reviewId, reporter_id: req.user!.id, reason });
      if (error) throw error;
      res.status(201).json({ ok: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to report review' });
    }
  },
);

reviewsRouter.delete('/reviews/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const reviewId = parseReviewId(req, res);
  if (!reviewId) return;
  try {
    const review = await loadReview(sb, reviewId);
    if (!review) {
      res.status(404).json({ error: 'Review not found' });
      return;
    }
    if (review.user_id !== req.user!.id) {
      res.status(403).json({ error: 'Only the author can delete this review' });
      return;
    }
    const { error } = await sb.from('reviews').delete().eq('id', reviewId);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to delete review' });
  }
});
