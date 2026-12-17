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
 *   POST /api/reviews/:id/photos/request-upload — auth, author only;
 *        signed upload URL for bucket college-images (013), <=5 MB.
 *   POST /api/reviews/:id/photos/confirm — auth, author only; records a
 *        review_photos row as moderation_status='pending'.
 * Public lists only return moderation_status='published' reviews (013)
 * and include each review's published photos[] (defensive pre-013).
 *
 * Mandatory approval workflow: only status='published' colleges are
 * public (NULL status = pre-013 row/fixture, treated as published, as
 * in colleges.ts). An unpublished college 404s for review reads and
 * creation, and review-scoped interactions (helpful/report/photo
 * upload) 404 as 'Review not found' when the review's college is
 * unpublished. The author may still DELETE their own review either
 * way (cleanup surfaces no college data).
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
  const { data, error } = await sb.from('colleges').select('id, slug, status').eq('slug', slug).maybeSingle();
  if (error) throw error;
  const college = (data as Row | null) ?? null;
  // Unpublished colleges are indistinguishable from missing ones.
  if (!college || (college.status && college.status !== 'published')) return null;
  return college;
}

/** True when the college exists and is public (published, or NULL status). */
async function isCollegePublished(sb: Sb, collegeId: unknown): Promise<boolean> {
  if (!collegeId) return false;
  const { data, error } = await sb
    .from('colleges')
    .select('id, status')
    .eq('id', collegeId as string)
    .maybeSingle();
  if (error) throw error;
  const college = data as Row | null;
  return Boolean(college) && (!college!.status || college!.status === 'published');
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

/** Published review photos grouped by review; empty map pre-013. */
async function publishedPhotosByReview(sb: Sb, reviewIds: string[]): Promise<Map<string, Row[]>> {
  const grouped = new Map<string, Row[]>();
  if (reviewIds.length === 0) return grouped;
  try {
    const { data, error } = await sb
      .from('review_photos')
      .select('*')
      .in('review_id', reviewIds)
      .eq('moderation_status', 'published');
    if (error) return grouped;
    for (const photo of (data ?? []) as Row[]) {
      const key = photo.review_id as string;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(photo);
    }
  } catch {
    // Pre-013 table — reviews simply carry no photos.
  }
  return grouped;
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
      // Moderated-out reviews (013) are not public; NULL = pre-013 row.
      const rows = ((data ?? []) as Row[]).filter(
        (r) => !r.moderation_status || r.moderation_status === 'published',
      );
      const reviewIds = rows.map((r) => r.id as string);
      const [helpfulCounts, profiles, photosByReview] = await Promise.all([
        helpfulCountsByReview(sb, reviewIds),
        getProfilesByUserIds(
          sb,
          [...new Set(rows.map((r) => r.user_id as string).filter(Boolean))],
        ),
        publishedPhotosByReview(sb, reviewIds),
      ]);
      const collegeNames = await getCollegeNames(
        sb,
        [...profiles.values()].flatMap((p) => [p.student?.college_id as string, p.alumni?.college_id as string]),
      );
      const mapped = rows.map((row) => ({
        ...mapReviewWithMeta(
          row,
          row.user_id
            ? publicProfileFor(row.user_id as string, profiles.get(row.user_id as string), collegeNames)
            : publicProfileFor('', undefined, collegeNames),
          helpfulCounts.get(row.id as string) ?? 0,
        ),
        photos: photosByReview.get(row.id as string) ?? [],
      }));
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
  admission_experience: z.string().trim().max(5000).optional().nullable(),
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
        'admission_experience',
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
    if (!review || !(await isCollegePublished(sb, review.college_id))) {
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
      if (!review || !(await isCollegePublished(sb, review.college_id))) {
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

// ---------------------------------------------------------------------------
// Review photos — signed upload + confirm (Discovery/Profile, 013)
// Bucket: COLLEGE_IMAGES_BUCKET env or 'college-images' (public bucket).
// Paths: reviews/<userId>/<reviewId>/<uuid>.<ext>. New photos are
// moderation_status='pending'; only published photos are public.
// ---------------------------------------------------------------------------
const MAX_REVIEW_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB
const REVIEW_PHOTO_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function collegeImagesBucket(): string {
  return process.env.COLLEGE_IMAGES_BUCKET?.trim() || 'college-images';
}

type StorageBucket = {
  createSignedUploadUrl: (
    path: string,
    expiresIn: number,
  ) => Promise<{
    data: { signedUrl: string; token: string; path: string } | null;
    error: { message: string } | null;
  }>;
  getPublicUrl?: (path: string) => { data: { publicUrl: string } };
};

export function getStorageBucket(sb: Sb, bucket: string): StorageBucket | null {
  const storage = (sb as unknown as { storage?: { from: (b: string) => StorageBucket } }).storage;
  if (!storage || typeof storage.from !== 'function') return null;
  try {
    return storage.from(bucket);
  } catch {
    return null;
  }
}

/** Honest 503 when the college-images bucket is not set up yet. */
export function bucketNotReady(res: Response): void {
  res.status(503).json({
    error:
      `Image storage bucket "${collegeImagesBucket()}" is not set up yet. ` +
      'Create a public bucket with that name in the Supabase dashboard ' +
      '(Storage → New bucket → PUBLIC bucket), then retry.',
  });
}

const photoUploadBodySchema = z
  .object({
    file_name: z.string().trim().min(1).max(255).optional(),
    fileName: z.string().trim().min(1).max(255).optional(),
    mime_type: z.string().trim().min(1).max(100).optional(),
    mimeType: z.string().trim().min(1).max(100).optional(),
    file_size: z.number().int().positive().optional(),
    fileSize: z.number().int().positive().optional(),
    size: z.number().int().positive().optional(),
  })
  .transform((v) => ({
    file_name: v.file_name ?? v.fileName ?? 'photo',
    mime_type: v.mime_type ?? v.mimeType ?? '',
    file_size: v.file_size ?? v.fileSize ?? v.size ?? 0,
  }));

/** Load a review and require the caller to be its author. Null = response sent. */
async function loadOwnReview(
  sb: Sb,
  req: AuthedRequest,
  res: Response,
): Promise<{ reviewId: string; review: Row } | null> {
  const reviewId = parseReviewId(req, res);
  if (!reviewId) return null;
  const review = await loadReview(sb, reviewId);
  if (!review || !(await isCollegePublished(sb, review.college_id))) {
    res.status(404).json({ error: 'Review not found' });
    return null;
  }
  if (review.user_id !== req.user!.id) {
    res.status(403).json({ error: 'Only the review author can add photos' });
    return null;
  }
  return { reviewId, review };
}

reviewsRouter.post(
  '/reviews/:id/photos/request-upload',
  requireAuth,
  validateBody(photoUploadBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<z.infer<typeof photoUploadBodySchema>>(req);
    const ext = REVIEW_PHOTO_MIME_TO_EXT[body.mime_type];
    if (!ext) {
      res.status(400).json({ error: 'Only JPEG, PNG and WebP images are accepted for review photos' });
      return;
    }
    if (!body.file_size || body.file_size > MAX_REVIEW_PHOTO_BYTES) {
      res.status(400).json({ error: 'Review photos must be 5 MB or smaller' });
      return;
    }
    try {
      const own = await loadOwnReview(sb, req, res);
      if (!own) return;
      const bucket = getStorageBucket(sb, collegeImagesBucket());
      if (!bucket) {
        bucketNotReady(res);
        return;
      }
      const path = `reviews/${req.user!.id}/${own.reviewId}/${crypto.randomUUID()}.${ext}`;
      let signed: { signedUrl: string; token: string; path: string };
      try {
        const { data, error } = await bucket.createSignedUploadUrl(path, 3600);
        if (error || !data) {
          bucketNotReady(res);
          return;
        }
        signed = data;
      } catch {
        bucketNotReady(res);
        return;
      }
      res.json({
        upload_url: signed.signedUrl,
        uploadUrl: signed.signedUrl,
        path: signed.path,
        storage_path: signed.path,
        token: signed.token,
        bucket: collegeImagesBucket(),
      });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to prepare review photo upload' });
    }
  },
);

const photoConfirmBodySchema = z.object({
  storage_path: z.string().trim().min(1).max(500).optional(),
  path: z.string().trim().min(1).max(500).optional(),
  image_url: z.string().trim().max(2000).optional().nullable(),
  caption: z.string().trim().max(500).optional().nullable(),
});

reviewsRouter.post(
  '/reviews/:id/photos/confirm',
  requireAuth,
  validateBody(photoConfirmBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<z.infer<typeof photoConfirmBodySchema>>(req);
    const storagePath = body.storage_path ?? body.path;
    if (!storagePath) {
      res.status(400).json({ error: 'storage_path is required' });
      return;
    }
    // The path must be one issued for this user + review.
    if (!storagePath.startsWith(`reviews/${req.user!.id}/${req.params.id}/`)) {
      res.status(400).json({ error: 'Invalid upload path for this review' });
      return;
    }
    try {
      const own = await loadOwnReview(sb, req, res);
      if (!own) return;
      let imageUrl = body.image_url ?? null;
      if (!imageUrl) {
        const bucket = getStorageBucket(sb, collegeImagesBucket());
        try {
          imageUrl = bucket?.getPublicUrl?.(storagePath).data.publicUrl ?? null;
        } catch {
          imageUrl = null;
        }
      }
      const { data, error } = await sb
        .from('review_photos')
        .insert({
          review_id: own.reviewId,
          user_id: req.user!.id,
          storage_path: storagePath,
          image_url: imageUrl,
          caption: body.caption ?? null,
          moderation_status: 'pending',
        })
        .select()
        .single();
      if (error) {
        // Most likely migration 013 has not run yet — say so honestly.
        res.status(503).json({
          error: 'Review photos are not available yet (migration 013_discovery_profile.sql has not been run)',
        });
        return;
      }
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to save review photo' });
    }
  },
);
