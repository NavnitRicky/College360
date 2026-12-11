/**
 * GET /api/colleges — list with filters, sorting and pagination.
 * GET /api/colleges/:slug — full detail (courses, fees, placements,
 * recruiters, reviews). Contract: CONTRACT.md, table names exact.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { computeReviewAverages, mapCollegeCourse, mapCourseFee } from '../lib/mappers';
import {
  dbErrorStatus,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  validateQuery,
} from '../middleware/validate';

export const collegesRouter = Router();

const sortEnum = z.enum(['relevance', 'fees_asc', 'fees_desc', 'rank', 'nirf', 'popularity', 'recent']);

const listQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  state: z.string().trim().max(100).optional(),
  city: z.string().trim().max(100).optional(),
  type: z.enum(['government', 'private', 'deemed', 'autonomous']).optional(),
  course: z.string().trim().max(200).optional(),
  min_fee: z.coerce.number().int().min(0).optional(),
  max_fee: z.coerce.number().int().min(0).optional(),
  nirf: z.coerce.number().int().min(1).optional(),
  naac: z.string().trim().max(10).optional(),
  hostel: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  exam: z.string().trim().max(200).optional(),
  sort: sortEnum.default('relevance'),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

/**
 * Resolve course/exam filters to a set of college ids.
 * - course: colleges offering a course whose name matches (case-insensitive).
 * - exam: colleges offering a course whose entrance_exams array contains the
 *   named exam (courses.entrance_exams is text[] in the contract).
 */
async function collegeIdsForCourseExam(
  sb: NonNullable<ReturnType<typeof getSupabase>>,
  course?: string,
  exam?: string,
): Promise<string[] | null> {
  let courseIds: string[] | null = null;
  if (course || exam) {
    let cq = sb.from('courses').select('id');
    if (course) cq = cq.ilike('name', `%${course}%`);
    if (exam) cq = cq.contains('entrance_exams', [exam]);
    const { data, error } = await cq;
    if (error) throw error;
    courseIds = (data ?? []).map((c) => c.id as string);
    if (courseIds.length === 0) return [];
  }
  let ccq = sb.from('college_courses').select('college_id');
  if (courseIds) ccq = ccq.in('course_id', courseIds);
  const { data, error } = await ccq;
  if (error) throw error;
  return [...new Set((data ?? []).map((r) => r.college_id as string))];
}

/** College ids ordered by their lowest annual fee (for fees_asc / fees_desc). */
async function collegeIdsByFee(
  sb: NonNullable<ReturnType<typeof getSupabase>>,
  ascending: boolean,
): Promise<string[]> {
  const { data, error } = await sb
    .from('college_courses')
    .select('college_id, fees_annual')
    .not('fees_annual', 'is', null)
    .order('fees_annual', { ascending });
  if (error) throw error;
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const row of data ?? []) {
    const id = row.college_id as string;
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

collegesRouter.get('/', validateQuery(listQuerySchema), async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  const { page, limit } = query;

  try {
    // Fee-range / course / exam filters need the college_courses link table.
    let idSet: Set<string> | null = null;
    if (query.course || query.exam) {
      const ids = await collegeIdsForCourseExam(sb, query.course, query.exam);
      if (!ids || ids.length === 0) {
        res.json(paginatedResponse([], 0, page, limit));
        return;
      }
      idSet = new Set(ids);
    }
    if (query.min_fee !== undefined || query.max_fee !== undefined) {
      let fq = sb.from('college_courses').select('college_id, fees_annual').not('fees_annual', 'is', null);
      if (query.min_fee !== undefined) fq = fq.gte('fees_annual', query.min_fee);
      if (query.max_fee !== undefined) fq = fq.lte('fees_annual', query.max_fee);
      const { data, error } = await fq;
      if (error) throw error;
      const feeIds = new Set((data ?? []).map((r) => r.college_id as string));
      idSet = idSet ? new Set([...idSet].filter((id) => feeIds.has(id))) : feeIds;
      if (idSet.size === 0) {
        res.json(paginatedResponse([], 0, page, limit));
        return;
      }
    }

    const isFeeSort = query.sort === 'fees_asc' || query.sort === 'fees_desc';
    let orderedIds: string[] | null = null;
    if (isFeeSort) {
      const feeOrdered = await collegeIdsByFee(sb, query.sort === 'fees_asc');
      orderedIds = idSet ? feeOrdered.filter((id) => idSet!.has(id)) : feeOrdered;
      // Colleges with no fee data go last, in relevance order.
      if (orderedIds.length === 0 && idSet && idSet.size > 0) {
        // No fee data at all for the filtered set: fall back to relevance.
        orderedIds = null;
      }
    }

    // Build the base colleges query (filters + count).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type CollegesQuery = any;
    const applyFilters = (qb: CollegesQuery): CollegesQuery => {
      let b = qb;
      if (query.q) b = b.or(`name.ilike.%${query.q}%,city.ilike.%${query.q}%`);
      if (query.state) b = b.eq('state', query.state);
      if (query.city) b = b.eq('city', query.city);
      if (query.type) b = b.eq('type', query.type);
      if (query.nirf !== undefined) b = b.lte('nirf_rank', query.nirf);
      if (query.naac) b = b.eq('naac_grade', query.naac);
      if (query.hostel !== undefined) b = b.eq('hostel_available', query.hostel);
      if (idSet) b = b.in('id', [...idSet]);
      return b;
    };

    if (orderedIds) {
      // Fee sort: fetch the filtered set, then order in memory by fee rank.
      const { data, error, count } = await applyFilters(
        sb.from('colleges').select('*', { count: 'exact' }),
      );
      if (error) throw error;
      const rank = new Map(orderedIds.map((id, i) => [id, i]));
      const rows = (data ?? []).sort(
        (a: { id: string }, b: { id: string }) =>
          (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
      );
      const total = count ?? rows.length;
      const { from, to } = paginationRange(page, limit);
      res.json(paginatedResponse(rows.slice(from, to + 1), total, page, limit));
      return;
    }

    let qb = applyFilters(sb.from('colleges').select('*', { count: 'exact' }));
    switch (query.sort) {
      case 'rank':
      case 'nirf':
        qb = qb.order('nirf_rank', { ascending: true, nullsFirst: false });
        break;
      case 'recent':
        qb = qb.order('established_year', { ascending: false, nullsFirst: false });
        break;
      case 'popularity':
        // No popularity metric in the Phase 1 schema; newest-updated first is
        // the honest deterministic proxy until one exists.
        qb = qb.order('updated_at', { ascending: false });
        break;
      case 'relevance':
      default:
        qb = qb.order('nirf_rank', { ascending: true, nullsFirst: false }).order('name', { ascending: true });
        break;
    }
    const { from, to } = paginationRange(page, limit);
    const { data, error, count } = await qb.range(from, to);
    if (error) throw error;
    res.json(paginatedResponse(data ?? [], count ?? 0, page, limit));
  } catch (err) {
    const e = err as { code?: string; message?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch colleges' });
  }
});

collegesRouter.get('/:slug', async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { slug } = req.params;
  try {
    const { data: college, error } = await sb.from('colleges').select('*').eq('slug', slug).maybeSingle();
    if (error) throw error;
    if (!college) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const collegeId = college.id as string;
    const [coursesRes, feesRes, placementsRes, recruitersRes, reviewsRes] = await Promise.all([
      sb
        .from('college_courses')
        .select('*, courses(*), specializations(*)')
        .eq('college_id', collegeId),
      sb.from('course_fees').select('*, courses(name)').eq('college_id', collegeId),
      sb.from('placement_reports').select('*').eq('college_id', collegeId).order('academic_year', { ascending: false }),
      sb.from('recruiters').select('*').eq('college_id', collegeId).order('name', { ascending: true }),
      sb.from('reviews').select('*').eq('college_id', collegeId).order('created_at', { ascending: false }),
    ]);
    for (const r of [coursesRes, feesRes, placementsRes, recruitersRes, reviewsRes]) {
      if (r.error) throw r.error;
    }
    // Phase 2: each review carries helpful_count, and the detail response
    // carries `averages` computed from real review rows only (null when
    // there are no reviews). Category ratings / verified_enrolment are
    // columns on the reviews rows themselves.
    const reviewRows = (reviewsRes.data ?? []) as Record<string, unknown>[];
    const helpfulByReview = new Map<string, number>();
    if (reviewRows.length > 0) {
      const { data: votes, error: votesError } = await sb
        .from('review_helpful_votes')
        .select('review_id')
        .in(
          'review_id',
          reviewRows.map((r) => r.id as string),
        );
      if (votesError) throw votesError;
      for (const v of (votes ?? []) as Record<string, unknown>[]) {
        const key = v.review_id as string;
        helpfulByReview.set(key, (helpfulByReview.get(key) ?? 0) + 1);
      }
    }
    const reviews = reviewRows.map((r) => ({ ...r, helpful_count: helpfulByReview.get(r.id as string) ?? 0 }));
    res.json({
      ...college,
      // Flatten embedded relations so the frontend's CollegeCourse /
      // CourseFee types receive course_name etc. (see lib/mappers.ts).
      courses: (coursesRes.data ?? []).map((r) => mapCollegeCourse(r as Record<string, unknown>)),
      fees: (feesRes.data ?? []).map((r) => mapCourseFee(r as Record<string, unknown>)),
      placements: placementsRes.data ?? [],
      recruiters: recruitersRes.data ?? [],
      reviews,
      averages: computeReviewAverages(reviewRows),
    });
  } catch (err) {
    const e = err as { code?: string; message?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch college' });
  }
});
