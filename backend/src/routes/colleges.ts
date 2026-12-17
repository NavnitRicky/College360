/**
 * GET /api/colleges — list with filters, sorting and pagination.
 * GET /api/colleges/:slug — full detail (courses, fees, placements,
 * recruiters, reviews + Discovery/Profile sections: images, facilities,
 * faculty, rankings, accreditations, links, nearby, college_fees,
 * placement_rows, documents, verification, admission_info, scholarships).
 * Contract: CONTRACT.md, table names exact.
 *
 * Discovery/Profile additions:
 *   * Only published colleges are public (status='published'; a NULL status
 *     from pre-013 rows/fixtures is treated as published, draft/archived
 *     are hidden and detail 404s).
 *   * Filters: district, university, affiliation, specialization, stream,
 *     ugc, aicte, placement — on top of the existing set.
 *   * Summaries carry district/stream/ugc_recognized/aicte_approved/
 *     verification_label/source_name/participating plus popular_courses
 *     (<=3 names) and starting_fee (ONLY from verified fee rows — see
 *     VERIFIED_FEE_STATUSES; otherwise null with starting_fee_verified
 *     false). Unverified/demo fees are never surfaced as a starting fee.
 *   * Detail sections are defensive: a missing table (migration 013 not
 *     run yet) yields an empty array / null, never a 500.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { computeReviewAverages, mapCollegeCourse, mapCourseFee } from '../lib/mappers';
import { VERIFIED_FEE_STATUSES } from '../lib/collegeImport';
import { stripPrivateCollegeFields } from '../lib/collegeApproval';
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

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const sortEnum = z.enum(['relevance', 'fees_asc', 'fees_desc', 'rank', 'nirf', 'popularity', 'recent', 'name', 'established']);
const boolParam = z.enum(['true', 'false']).transform((v) => v === 'true');

const listQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  state: z.string().trim().max(100).optional(),
  city: z.string().trim().max(100).optional(),
  district: z.string().trim().max(100).optional(),
  university: z.string().trim().max(200).optional(),
  affiliation: z.string().trim().max(200).optional(),
  specialization: z.string().trim().max(200).optional(),
  stream: z.string().trim().max(100).optional(),
  ugc: boolParam.optional(),
  aicte: boolParam.optional(),
  placement: boolParam.optional(),
  type: z.enum(['government', 'private', 'deemed', 'autonomous']).optional(),
  course: z.string().trim().max(200).optional(),
  min_fee: z.coerce.number().int().min(0).optional(),
  max_fee: z.coerce.number().int().min(0).optional(),
  nirf: z.coerce.number().int().min(1).optional(),
  naac: z.string().trim().max(10).optional(),
  hostel: boolParam.optional(),
  exam: z.string().trim().max(200).optional(),
  sort: sortEnum.default('relevance'),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

/** Rows of a college-scoped table; [] when the table is unavailable (pre-013). */
export async function safeCollegeRows(sb: Sb, table: string, collegeId: string): Promise<Row[]> {
  try {
    const { data, error } = await sb.from(table).select('*').eq('college_id', collegeId);
    if (error) return [];
    return (data ?? []) as Row[];
  } catch {
    return [];
  }
}

/** Rows of a college-scoped table for many colleges, grouped; empty map pre-013. */
export async function safeCollegeRowsForIds(
  sb: Sb,
  table: string,
  collegeIds: string[],
): Promise<Map<string, Row[]>> {
  const grouped = new Map<string, Row[]>();
  if (collegeIds.length === 0) return grouped;
  try {
    const { data, error } = await sb.from(table).select('*').in('college_id', collegeIds);
    if (error) return grouped;
    for (const row of (data ?? []) as Row[]) {
      const cid = row.college_id as string;
      if (!grouped.has(cid)) grouped.set(cid, []);
      grouped.get(cid)!.push(row);
    }
  } catch {
    // Pre-migration table — sections are simply empty.
  }
  return grouped;
}

/** admission_information row for a college; null when absent/unavailable. */
export async function safeAdmissionInfo(sb: Sb, collegeId: string): Promise<Row | null> {
  try {
    const { data, error } = await sb
      .from('admission_information')
      .select('*')
      .eq('college_id', collegeId)
      .maybeSingle();
    if (error) return null;
    return (data as Row | null) ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve course/exam filters to a set of college ids.
 * - course: colleges offering a course whose name matches (case-insensitive).
 * - exam: colleges offering a course whose entrance_exams array contains the
 *   named exam (courses.entrance_exams is text[] in the contract).
 */
async function collegeIdsForCourseExam(
  sb: Sb,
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
async function collegeIdsByFee(sb: Sb, ascending: boolean): Promise<string[]> {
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

/** Colleges whose stream[] contains the value (case-insensitive). [] pre-013. */
async function collegeIdsForStream(sb: Sb, stream: string): Promise<string[]> {
  try {
    const { data, error } = await sb.from('colleges').select('id, stream');
    if (error) return [];
    const wanted = stream.trim().toLowerCase();
    return ((data ?? []) as Row[])
      .filter(
        (c) =>
          Array.isArray(c.stream) &&
          c.stream.some((s) => typeof s === 'string' && s.trim().toLowerCase() === wanted),
      )
      .map((c) => c.id as string);
  } catch {
    return [];
  }
}

/**
 * Colleges offering a specialization matching the text — via the new
 * college_courses.specialization column, falling back to the
 * specializations catalogue (specialization_id) for older rows.
 */
async function collegeIdsForSpecialization(sb: Sb, specialization: string): Promise<string[]> {
  const wanted = specialization.trim().toLowerCase();
  const ids = new Set<string>();
  try {
    const { data, error } = await sb
      .from('college_courses')
      .select('college_id, specialization, specialization_id');
    if (!error) {
      const specIds = new Set<string>();
      for (const row of (data ?? []) as Row[]) {
        if (typeof row.specialization === 'string' && row.specialization.toLowerCase().includes(wanted)) {
          ids.add(row.college_id as string);
        } else if (row.specialization_id) {
          specIds.add(row.specialization_id as string);
        }
      }
      if (specIds.size > 0) {
        const { data: specs } = await sb
          .from('specializations')
          .select('id, name')
          .in('id', [...specIds]);
        const matchingSpecIds = new Set(
          ((specs ?? []) as Row[])
            .filter((s) => typeof s.name === 'string' && s.name.toLowerCase().includes(wanted))
            .map((s) => s.id as string),
        );
        for (const row of (data ?? []) as Row[]) {
          if (row.specialization_id && matchingSpecIds.has(row.specialization_id as string)) {
            ids.add(row.college_id as string);
          }
        }
      }
    }
  } catch {
    // Defensive: specialization filter with no data = no matches.
  }
  return [...ids];
}

/** Colleges with any placement data (placement_reports or college_placements). */
async function collegeIdsWithPlacements(sb: Sb): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const table of ['placement_reports', 'college_placements']) {
    try {
      const { data, error } = await sb.from(table).select('college_id');
      if (error) continue;
      for (const row of (data ?? []) as Row[]) ids.add(row.college_id as string);
    } catch {
      // college_placements is pre-013 — placement_reports alone still counts.
    }
  }
  return ids;
}

/**
 * Colleges belonging to a university matching the text: university_id via
 * the universities table (name ilike) OR affiliation text ilike.
 */
async function collegeIdsForUniversity(sb: Sb, university: string): Promise<string[]> {
  const wanted = university.trim().toLowerCase();
  const universityIds = new Set<string>();
  try {
    const { data, error } = await sb.from('universities').select('id').ilike('name', `%${university}%`);
    if (!error) for (const u of (data ?? []) as Row[]) universityIds.add(u.id as string);
  } catch {
    // Fall through to affiliation matching.
  }
  const { data, error } = await sb.from('colleges').select('id, university_id, affiliation');
  if (error) throw error;
  return ((data ?? []) as Row[])
    .filter(
      (c) =>
        (c.university_id && universityIds.has(c.university_id as string)) ||
        (typeof c.affiliation === 'string' && c.affiliation.toLowerCase().includes(wanted)),
    )
    .map((c) => c.id as string);
}

/**
 * Add Discovery summary fields to college rows: popular_courses (<=3) and
 * starting_fee from VERIFIED fee rows only (college_courses.fees_annual and
 * college_fees total_estimated/tuition_fee), plus null/false defaults for
 * the new columns so pre-013 rows still match the contract shape.
 */
async function enrichSummaries(sb: Sb, rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;
  const ids = rows.map((r) => r.id as string);
  const popularByCollege = new Map<string, string[]>();
  const startingFeeByCollege = new Map<string, number>();
  const noteFee = (collegeId: string, value: unknown, status: unknown): void => {
    if (typeof value !== 'number' || !VERIFIED_FEE_STATUSES.has(String(status))) return;
    const current = startingFeeByCollege.get(collegeId);
    if (current === undefined || value < current) startingFeeByCollege.set(collegeId, value);
  };
  try {
    const { data: offerings, error } = await sb
      .from('college_courses')
      .select('college_id, course_id, fees_annual, verification_status')
      .in('college_id', ids);
    if (!error) {
      const offeringRows = (offerings ?? []) as Row[];
      const courseIds = [...new Set(offeringRows.map((o) => o.course_id as string).filter(Boolean))];
      const courseNames = new Map<string, string>();
      if (courseIds.length > 0) {
        const { data: courses } = await sb.from('courses').select('id, name').in('id', courseIds);
        for (const c of (courses ?? []) as Row[]) courseNames.set(c.id as string, c.name as string);
      }
      for (const o of offeringRows) {
        const cid = o.college_id as string;
        const name = courseNames.get(o.course_id as string);
        if (name) {
          const list = popularByCollege.get(cid) ?? [];
          if (list.length < 3 && !list.includes(name)) list.push(name);
          popularByCollege.set(cid, list);
        }
        noteFee(cid, o.fees_annual, o.verification_status);
      }
    }
  } catch {
    // Enrichment is best-effort; summaries still return without it.
  }
  const collegeFees = await safeCollegeRowsForIds(sb, 'college_fees', ids);
  for (const [cid, feeRows] of collegeFees) {
    for (const f of feeRows) {
      noteFee(cid, typeof f.total_estimated === 'number' ? f.total_estimated : f.tuition_fee, f.verification_status);
    }
  }
  return rows.map((row) => {
    const startingFee = startingFeeByCollege.get(row.id as string) ?? null;
    return {
      // 016: intake/review fields (submission documents, submitter,
      // review reason, …) are private and never public.
      ...stripPrivateCollegeFields(row),
      district: row.district ?? null,
      stream: Array.isArray(row.stream) ? row.stream : [],
      ugc_recognized: typeof row.ugc_recognized === 'boolean' ? row.ugc_recognized : null,
      aicte_approved: typeof row.aicte_approved === 'boolean' ? row.aicte_approved : null,
      verification_label: row.verification_label ?? null,
      source_name: row.source_name ?? null,
      participating: row.participating === true,
      popular_courses: popularByCollege.get(row.id as string) ?? [],
      starting_fee: startingFee,
      starting_fee_verified: startingFee !== null,
    };
  });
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
    // Filters that resolve through link/other tables to a college id set.
    let idSet: Set<string> | null = null;
    const intersect = (ids: string[]): boolean => {
      const next = new Set(ids);
      idSet = idSet ? new Set([...idSet].filter((id) => next.has(id))) : next;
      return idSet.size > 0;
    };
    const emptyResult = (): void => {
      res.json(paginatedResponse([], 0, page, limit));
    };

    if (query.course || query.exam) {
      const ids = await collegeIdsForCourseExam(sb, query.course, query.exam);
      if (!ids || !intersect(ids)) return emptyResult();
    }
    if (query.min_fee !== undefined || query.max_fee !== undefined) {
      let fq = sb.from('college_courses').select('college_id, fees_annual').not('fees_annual', 'is', null);
      if (query.min_fee !== undefined) fq = fq.gte('fees_annual', query.min_fee);
      if (query.max_fee !== undefined) fq = fq.lte('fees_annual', query.max_fee);
      const { data, error } = await fq;
      if (error) throw error;
      if (!intersect((data ?? []).map((r) => r.college_id as string))) return emptyResult();
    }
    if (query.stream && !intersect(await collegeIdsForStream(sb, query.stream))) return emptyResult();
    if (query.specialization && !intersect(await collegeIdsForSpecialization(sb, query.specialization))) {
      return emptyResult();
    }
    if (query.university && !intersect(await collegeIdsForUniversity(sb, query.university))) {
      return emptyResult();
    }
    if (query.placement !== undefined) {
      const withPlacements = await collegeIdsWithPlacements(sb);
      if (query.placement) {
        if (!intersect([...withPlacements])) return emptyResult();
      } else {
        const { data, error } = await sb.from('colleges').select('id');
        if (error) throw error;
        const without = ((data ?? []) as Row[])
          .map((c) => c.id as string)
          .filter((id) => !withPlacements.has(id));
        if (!intersect(without)) return emptyResult();
      }
    }

    const isFeeSort = query.sort === 'fees_asc' || query.sort === 'fees_desc';
    let orderedIds: string[] | null = null;
    // Re-read through a widened alias: TS cannot see intersect()'s assignments.
    const activeIdSet = idSet as Set<string> | null;
    if (isFeeSort) {
      const feeOrdered = await collegeIdsByFee(sb, query.sort === 'fees_asc');
      orderedIds = activeIdSet ? feeOrdered.filter((id) => activeIdSet.has(id)) : feeOrdered;
      if (orderedIds.length === 0 && activeIdSet && activeIdSet.size > 0) {
        // No fee data at all for the filtered set: fall back to relevance.
        orderedIds = null;
      }
    }

    // Build the base colleges query (filters + count).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type CollegesQuery = any;
    const applyFilters = (qb: CollegesQuery): CollegesQuery => {
      let b = qb;
      // Public list: published only. NULL status = pre-013 row/fixture,
      // treated as published; draft/archived never appear.
      b = b.or('status.eq.published,status.is.null');
      if (query.q) b = b.or(`name.ilike.%${query.q}%,city.ilike.%${query.q}%`);
      if (query.state) b = b.eq('state', query.state);
      if (query.city) b = b.eq('city', query.city);
      if (query.district) b = b.ilike('district', `%${query.district}%`);
      if (query.affiliation) b = b.ilike('affiliation', `%${query.affiliation}%`);
      if (query.type) b = b.eq('type', query.type);
      if (query.nirf !== undefined) b = b.lte('nirf_rank', query.nirf);
      if (query.naac) b = b.eq('naac_grade', query.naac);
      if (query.hostel !== undefined) b = b.eq('hostel_available', query.hostel);
      if (query.ugc !== undefined) b = b.eq('ugc_recognized', query.ugc);
      if (query.aicte !== undefined) b = b.eq('aicte_approved', query.aicte);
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
      const rows = ((data ?? []) as Row[]).sort(
        (a, b) =>
          (rank.get(a.id as string) ?? Number.MAX_SAFE_INTEGER) -
          (rank.get(b.id as string) ?? Number.MAX_SAFE_INTEGER),
      );
      const total = count ?? rows.length;
      const { from, to } = paginationRange(page, limit);
      res.json(paginatedResponse(await enrichSummaries(sb, rows.slice(from, to + 1)), total, page, limit));
      return;
    }

    let qb = applyFilters(sb.from('colleges').select('*', { count: 'exact' }));
    switch (query.sort) {
      case 'rank':
      case 'nirf':
        qb = qb.order('nirf_rank', { ascending: true, nullsFirst: false });
        break;
      case 'name':
        qb = qb.order('name', { ascending: true });
        break;
      case 'established':
        qb = qb.order('established_year', { ascending: true, nullsFirst: false });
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
    res.json(paginatedResponse(await enrichSummaries(sb, (data ?? []) as Row[]), count ?? 0, page, limit));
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
    // Unpublished (draft/archived) colleges are not public. A missing/NULL
    // status is a pre-013 row and stays visible.
    if (!college || (college.status && college.status !== 'published')) {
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
    // Discovery/Profile sections — defensive: empty arrays pre-013.
    const [
      images,
      facilities,
      faculty,
      rankings,
      accreditations,
      links,
      nearby,
      collegeFees,
      placementRows,
      documents,
      verification,
      admissionInfo,
    ] = await Promise.all([
      safeCollegeRows(sb, 'college_images', collegeId),
      safeCollegeRows(sb, 'college_facilities', collegeId),
      safeCollegeRows(sb, 'college_faculty', collegeId),
      safeCollegeRows(sb, 'college_rankings', collegeId),
      safeCollegeRows(sb, 'college_accreditations', collegeId),
      safeCollegeRows(sb, 'college_links', collegeId),
      safeCollegeRows(sb, 'college_nearby', collegeId),
      safeCollegeRows(sb, 'college_fees', collegeId),
      safeCollegeRows(sb, 'college_placements', collegeId),
      safeCollegeRows(sb, 'college_documents', collegeId),
      safeCollegeRows(sb, 'college_verification', collegeId),
      safeAdmissionInfo(sb, collegeId),
    ]);
    images.sort(
      (a, b) =>
        Number(b.is_cover === true) - Number(a.is_cover === true) ||
        (typeof a.sort_order === 'number' ? a.sort_order : 0) -
          (typeof b.sort_order === 'number' ? b.sort_order : 0),
    );
    links.sort(
      (a, b) =>
        (typeof a.sort_order === 'number' ? a.sort_order : 0) -
        (typeof b.sort_order === 'number' ? b.sort_order : 0),
    );
    // No college<->scholarship link table exists, so return general
    // scholarships (labelled via scholarships_scope) rather than implying
    // they belong to this college.
    let scholarships: Row[] = [];
    try {
      const { data, error: schError } = await sb.from('scholarships').select('*').limit(10);
      if (!schError) scholarships = (data ?? []) as Row[];
    } catch {
      scholarships = [];
    }
    // Phase 2: each review carries helpful_count + photos, and the detail
    // response carries `averages` computed from real review rows only.
    // Moderated-out reviews (pending/rejected, 013) are not public.
    const reviewRows = ((reviewsRes.data ?? []) as Row[]).filter(
      (r) => !r.moderation_status || r.moderation_status === 'published',
    );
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
      for (const v of (votes ?? []) as Row[]) {
        const key = v.review_id as string;
        helpfulByReview.set(key, (helpfulByReview.get(key) ?? 0) + 1);
      }
    }
    const photosByReview = new Map<string, Row[]>();
    if (reviewRows.length > 0) {
      try {
        const { data: photos, error: photosError } = await sb
          .from('review_photos')
          .select('*')
          .in(
            'review_id',
            reviewRows.map((r) => r.id as string),
          )
          .eq('moderation_status', 'published');
        if (!photosError) {
          for (const p of (photos ?? []) as Row[]) {
            const key = p.review_id as string;
            if (!photosByReview.has(key)) photosByReview.set(key, []);
            photosByReview.get(key)!.push(p);
          }
        }
      } catch {
        // Pre-013: reviews simply carry no photos.
      }
    }
    const reviews = reviewRows.map((r) => ({
      ...r,
      helpful_count: helpfulByReview.get(r.id as string) ?? 0,
      photos: photosByReview.get(r.id as string) ?? [],
    }));
    const [summary] = await enrichSummaries(sb, [college as Row]);
    res.json({
      ...summary,
      // Flatten embedded relations so the frontend's CollegeCourse /
      // CourseFee types receive course_name etc. (see lib/mappers.ts), and
      // carry the 013 per-offering fields the mapper does not know about.
      courses: (coursesRes.data ?? []).map((r) => {
        const row = r as Row;
        return {
          ...mapCollegeCourse(row),
          specialization: row.specialization ?? null,
          admission_process: row.admission_process ?? null,
          entrance_exam: row.entrance_exam ?? null,
          official_url: row.official_url ?? null,
          source_url: row.source_url ?? null,
          academic_year: row.academic_year ?? null,
        };
      }),
      fees: (feesRes.data ?? []).map((r) => mapCourseFee(r as Row)),
      placements: placementsRes.data ?? [],
      recruiters: recruitersRes.data ?? [],
      reviews,
      averages: computeReviewAverages(reviewRows),
      // Discovery/Profile sections (empty arrays until admins add data).
      images,
      facilities,
      faculty,
      rankings,
      accreditations,
      links,
      nearby,
      college_fees: collegeFees,
      placement_rows: placementRows,
      documents,
      verification,
      admission_info: admissionInfo,
      scholarships,
      scholarships_scope: 'general',
    });
  } catch (err) {
    const e = err as { code?: string; message?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch college' });
  }
});
