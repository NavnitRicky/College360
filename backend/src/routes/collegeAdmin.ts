/**
 * College admin dashboard (Phase 5, brief §25).
 *   Mounted later at /api/college-admin (see app.ts integration snippet
 *   in the Phase 5 report). Every route uses requireAuth +
 *   requireCollegeAdmin scoped to the college in the URL — a college
 *   admin can ONLY touch their own college; any cross-college access
 *   is a 403 from the middleware before the handler runs.
 *
 * Tables referenced from other phases (see CONTRACT.md / task brief):
 *   applications + application_status_history — Phase 4 (007_admissions.sql).
 *   They did not exist in this workspace when this file was written, so
 *   the code is written against the Phase 4 contract (columns: id,
 *   college_id, user_id, status, created_at; history: application_id,
 *   from_status, to_status, note, changed_by, created_at). If 007 has
 *   not been run, application queries return no rows / an error and the
 *   handler answers 503 "Applications are not available yet" rather
 *   than inventing data.
 *   course_fees / college_courses / reviews / saved_colleges are Phase 1.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { notify } from '../lib/notifications';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { requireCollegeAdmin } from '../middleware/requireAdmin';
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
import { stripPrivateCollegeFields } from '../lib/collegeApproval';

export const collegeAdminRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

collegeAdminRouter.use(requireAuth);
const adminForCollege = requireCollegeAdmin((req) => req.params.collegeId);
collegeAdminRouter.use('/:collegeId', adminForCollege);

/** Best-effort audit row; a failed audit write never fails the action. */
async function writeAudit(
  sb: Sb,
  userId: string | undefined,
  action: string,
  entityType: string,
  entityId: string | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    await sb.from('audit_logs').insert({
      user_id: userId ?? null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      metadata,
    });
  } catch {
    // Audit is append-only bookkeeping; never break the admin action.
  }
}

/** Exact count of rows in `table` matching eq filters; null on DB error. */
async function countRows(
  sb: Sb,
  table: string,
  filters: Array<[string, unknown]> = [],
): Promise<number | null> {
  try {
    let query = sb.from(table).select('id', { count: 'exact', head: true });
    for (const [col, value] of filters) query = query.eq(col, value);
    const { count, error } = await query;
    if (error) return null;
    return count ?? 0;
  } catch {
    return null;
  }
}

async function loadCollege(sb: Sb, collegeId: string): Promise<Row | null> {
  const { data, error } = await sb.from('colleges').select('*').eq('id', collegeId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
collegeAdminRouter.get('/:collegeId/overview', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const collegeId = req.params.collegeId;
  try {
    const college = await loadCollege(sb, collegeId);
    if (!college) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const [courses, applications, reviews, events, saved] = await Promise.all([
      countRows(sb, 'college_courses', [['college_id', collegeId]]),
      countRows(sb, 'applications', [['college_id', collegeId]]),
      countRows(sb, 'reviews', [['college_id', collegeId]]),
      countRows(sb, 'college_events', [['college_id', collegeId]]),
      countRows(sb, 'saved_colleges', [['college_id', collegeId]]),
    ]);
    let latestApplications: Row[] = [];
    try {
      const { data, error } = await sb
        .from('applications')
        .select('*')
        .eq('college_id', collegeId)
        .order('created_at', { ascending: false })
        .limit(5);
      if (error) throw error;
      latestApplications = (data ?? []) as Row[];
    } catch {
      latestApplications = [];
    }
    res.json({
      college: {
        id: college.id,
        name: college.name,
        slug: college.slug,
        verification_status: college.verification_status,
      },
      counts: {
        courses: courses ?? 0,
        // applications is null until the Phase 4 migration (007) has run.
        applications: applications ?? 0,
        applications_available: applications !== null,
        reviews: reviews ?? 0,
        events: events ?? 0,
        saved_by_users: saved ?? 0,
      },
      latest_applications: latestApplications,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch college overview' });
  }
});

// ---------------------------------------------------------------------------
// Profile (whitelisted fields only)
// ---------------------------------------------------------------------------
const profileBodySchema = z.object({
  description: z.string().trim().max(5000).optional().nullable(),
  website: z.string().trim().max(500).optional().nullable(),
  email: z.string().trim().email().max(200).optional().nullable(),
  phone: z.string().trim().max(50).optional().nullable(),
  address: z.string().trim().max(1000).optional().nullable(),
  hostel_available: z.boolean().optional(),
});

type ProfileBody = z.infer<typeof profileBodySchema>;

collegeAdminRouter.put(
  '/:collegeId/profile',
  validateBody(profileBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const body = b<ProfileBody>(req);
    try {
      const college = await loadCollege(sb, collegeId);
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      const updates: Record<string, unknown> = {};
      for (const key of ['description', 'website', 'email', 'phone', 'address', 'hostel_available'] as const) {
        if (body[key] !== undefined) updates[key] = body[key];
      }
      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: 'No profile fields to update' });
        return;
      }
      const { data, error } = await sb
        .from('colleges')
        .update(updates)
        .eq('id', collegeId)
        .select()
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      await writeAudit(sb, req.user?.id, 'college.profile.updated', 'college', collegeId, {
        fields: Object.keys(updates),
      });
      // 016: intake/review fields (submission documents, submitter,
      // review reason) are not college-admin visible.
      res.json(stripPrivateCollegeFields(data as Row));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to update college profile' });
    }
  },
);

// ---------------------------------------------------------------------------
// Courses & fees
// ---------------------------------------------------------------------------
async function courseNames(sb: Sb, courseIds: string[]): Promise<Map<string, Row>> {
  const map = new Map<string, Row>();
  if (courseIds.length === 0) return map;
  const { data, error } = await sb.from('courses').select('*').in('id', courseIds);
  if (error) throw error;
  for (const row of (data ?? []) as Row[]) map.set(row.id as string, row);
  return map;
}

async function feesByCourse(sb: Sb, collegeId: string): Promise<Map<string, Row>> {
  const map = new Map<string, Row>();
  const { data, error } = await sb.from('course_fees').select('*').eq('college_id', collegeId);
  if (error) throw error;
  for (const row of (data ?? []) as Row[]) map.set(row.course_id as string, row);
  return map;
}

const feesSchema = z
  .object({
    tuition_annual: z.number().int().min(0).optional().nullable(),
    hostel_annual: z.number().int().min(0).optional().nullable(),
    mess_annual: z.number().int().min(0).optional().nullable(),
    exam_fee: z.number().int().min(0).optional().nullable(),
    transport_annual: z.number().int().min(0).optional().nullable(),
    other_charges: z.number().int().min(0).optional().nullable(),
    academic_year: z.string().trim().max(20).optional().nullable(),
  })
  .optional();

/** Insert-or-update the course_fees row for (college, course). */
async function upsertCourseFee(sb: Sb, collegeId: string, courseId: string, fees: NonNullable<z.infer<typeof feesSchema>>): Promise<void> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fees)) if (v !== undefined) clean[k] = v;
  if (Object.keys(clean).length === 0) return;
  const { data: existing, error: existingError } = await sb
    .from('course_fees')
    .select('id')
    .eq('college_id', collegeId)
    .eq('course_id', courseId)
    .maybeSingle();
  if (existingError) throw existingError;
  if (existing) {
    const { error } = await sb.from('course_fees').update(clean).eq('id', (existing as Row).id as string);
    if (error) throw error;
  } else {
    const { error } = await sb.from('course_fees').insert({ college_id: collegeId, course_id: courseId, ...clean });
    if (error) throw error;
  }
}

collegeAdminRouter.get('/:collegeId/courses', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const collegeId = req.params.collegeId;
  try {
    const { data, error } = await sb
      .from('college_courses')
      .select('*')
      .eq('college_id', collegeId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    const [courses, fees] = await Promise.all([
      courseNames(sb, [...new Set(rows.map((r) => r.course_id as string))]),
      feesByCourse(sb, collegeId),
    ]);
    res.json({
      data: rows.map((r) => ({
        ...r,
        course: courses.get(r.course_id as string) ?? null,
        fees: fees.get(r.course_id as string) ?? null,
      })),
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch college courses' });
  }
});

const courseLinkBodySchema = z.object({
  course_id: uuidSchema,
  specialization_id: uuidSchema.optional().nullable(),
  fees_annual: z.number().int().min(0).optional().nullable(),
  intake: z.number().int().min(0).optional().nullable(),
  duration_years: z.number().positive().optional().nullable(),
  eligibility: z.string().trim().max(2000).optional().nullable(),
  fees: feesSchema,
});

type CourseLinkBody = z.infer<typeof courseLinkBodySchema>;

collegeAdminRouter.post(
  '/:collegeId/courses',
  validateBody(courseLinkBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const body = b<CourseLinkBody>(req);
    try {
      const { data: course, error: courseError } = await sb
        .from('courses')
        .select('id')
        .eq('id', body.course_id)
        .maybeSingle();
      if (courseError) throw courseError;
      if (!course) {
        res.status(404).json({ error: 'Course not found' });
        return;
      }
      const insertRow: Record<string, unknown> = {
        college_id: collegeId,
        course_id: body.course_id,
        specialization_id: body.specialization_id ?? null,
        fees_annual: body.fees_annual ?? null,
        intake: body.intake ?? null,
        duration_years: body.duration_years ?? null,
        eligibility: body.eligibility ?? null,
      };
      const { data, error } = await sb.from('college_courses').insert(insertRow).select().single();
      if (error) {
        if (error.code === '23505') {
          res.status(409).json({ error: 'This college already offers that course' });
          return;
        }
        throw error;
      }
      if (body.fees) await upsertCourseFee(sb, collegeId, body.course_id, body.fees);
      await writeAudit(sb, req.user?.id, 'college.course.added', 'college_course', (data as Row).id as string, {
        college_id: collegeId,
        course_id: body.course_id,
      });
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to add college course' });
    }
  },
);

const courseUpdateBodySchema = z.object({
  fees_annual: z.number().int().min(0).optional().nullable(),
  intake: z.number().int().min(0).optional().nullable(),
  duration_years: z.number().positive().optional().nullable(),
  eligibility: z.string().trim().max(2000).optional().nullable(),
  fees: feesSchema,
});

collegeAdminRouter.put(
  '/:collegeId/courses/:id',
  validateBody(courseUpdateBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const body = b<z.infer<typeof courseUpdateBodySchema>>(req);
    try {
      const { data: existing, error: existingError } = await sb
        .from('college_courses')
        .select('*')
        .eq('id', req.params.id)
        .eq('college_id', collegeId)
        .maybeSingle();
      if (existingError) throw existingError;
      if (!existing) {
        res.status(404).json({ error: 'College course not found' });
        return;
      }
      const updates: Record<string, unknown> = {};
      for (const key of ['fees_annual', 'intake', 'duration_years', 'eligibility'] as const) {
        if (body[key] !== undefined) updates[key] = body[key];
      }
      let row = existing as Row;
      if (Object.keys(updates).length > 0) {
        const { data, error } = await sb
          .from('college_courses')
          .update(updates)
          .eq('id', req.params.id)
          .select()
          .maybeSingle();
        if (error) throw error;
        if (data) row = data as Row;
      }
      if (body.fees) await upsertCourseFee(sb, collegeId, row.course_id as string, body.fees);
      await writeAudit(sb, req.user?.id, 'college.course.updated', 'college_course', req.params.id, {
        college_id: collegeId,
      });
      res.json(row);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to update college course' });
    }
  },
);

collegeAdminRouter.delete('/:collegeId/courses/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const collegeId = req.params.collegeId;
  try {
    const { data: existing, error: existingError } = await sb
      .from('college_courses')
      .select('id')
      .eq('id', req.params.id)
      .eq('college_id', collegeId)
      .maybeSingle();
    if (existingError) throw existingError;
    if (!existing) {
      res.status(404).json({ error: 'College course not found' });
      return;
    }
    const { error } = await sb.from('college_courses').delete().eq('id', req.params.id);
    if (error) throw error;
    await writeAudit(sb, req.user?.id, 'college.course.deleted', 'college_course', req.params.id, {
      college_id: collegeId,
    });
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to delete college course' });
  }
});

// ---------------------------------------------------------------------------
// Applications (Phase 4 tables — see file header)
// ---------------------------------------------------------------------------
/**
 * Allowed admin status transitions. Admins may never move an application
 * back to draft / submitted, and accepted / rejected are terminal.
 */
export const APPLICATION_TRANSITIONS: Record<string, string[]> = {
  draft: ['under_review', 'documents_required', 'rejected'],
  submitted: ['under_review', 'documents_required', 'rejected'],
  under_review: ['documents_required', 'shortlisted', 'interview_scheduled', 'rejected'],
  documents_required: ['under_review', 'rejected'],
  shortlisted: ['interview_scheduled', 'offer_received', 'rejected'],
  interview_scheduled: ['offer_received', 'rejected'],
  offer_received: ['accepted', 'rejected'],
  accepted: [],
  rejected: [],
};

const applicationsQuerySchema = z.object({
  status: z.string().trim().max(50).optional(),
  ...paginationSchema,
});

collegeAdminRouter.get(
  '/:collegeId/applications',
  validateQuery(applicationsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const query = q<z.infer<typeof applicationsQuerySchema>>(req);
    try {
      const { data, error } = await sb
        .from('applications')
        .select('*')
        .eq('college_id', collegeId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      let rows = (data ?? []) as Row[];
      if (query.status) rows = rows.filter((r) => r.status === query.status);
      const total = rows.length;
      const { from, to } = paginationRange(query.page, query.limit);
      res.json(paginatedResponse(rows.slice(from, to + 1), total, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      // Table missing (Phase 4 migration not run yet) — say so honestly.
      if (e.code === '42P01' || e.code === 'PGRST205') {
        res.status(503).json({ error: 'Applications are not available yet' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch applications' });
    }
  },
);

const applicationStatusBodySchema = z.object({
  to_status: z.string().trim().min(1).max(50),
  note: z.string().trim().max(1000).optional().nullable(),
});

collegeAdminRouter.post(
  '/:collegeId/applications/:applicationId/status',
  validateBody(applicationStatusBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const { to_status, note } = b<z.infer<typeof applicationStatusBodySchema>>(req);
    try {
      const { data: application, error: appError } = await sb
        .from('applications')
        .select('*')
        .eq('id', req.params.applicationId)
        .eq('college_id', collegeId)
        .maybeSingle();
      if (appError) throw appError;
      if (!application) {
        res.status(404).json({ error: 'Application not found' });
        return;
      }
      const fromStatus = (application as Row).status as string;
      const allowed = APPLICATION_TRANSITIONS[fromStatus] ?? [];
      if (!allowed.includes(to_status)) {
        res.status(400).json({
          error: `Cannot move an application from ${fromStatus} to ${to_status}`,
        });
        return;
      }
      const { data, error } = await sb
        .from('applications')
        .update({ status: to_status })
        .eq('id', req.params.applicationId)
        .select()
        .maybeSingle();
      if (error) throw error;
      await sb.from('application_status_history').insert({
        application_id: req.params.applicationId,
        from_status: fromStatus,
        to_status,
        note: note ?? null,
        changed_by: req.user!.id,
      });
      // Audit + Redesign: tell the applicant their application moved.
      await notify(sb, (application as Row).user_id as string, {
        type: 'application',
        title: 'Application status updated',
        body: `Your application moved from ${fromStatus} to ${to_status}.`,
        link: `/applications/${req.params.applicationId}`,
      });
      await writeAudit(sb, req.user?.id, 'application.status.changed', 'application', req.params.applicationId, {
        college_id: collegeId,
        from_status: fromStatus,
        to_status,
        note: note ?? null,
      });
      res.json(data ?? application);
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '42P01' || e.code === 'PGRST205') {
        res.status(503).json({ error: 'Applications are not available yet' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to update application status' });
    }
  },
);

// ---------------------------------------------------------------------------
// Reviews (+ official college responses, stored in
// college_review_responses — the reviews table is NOT altered)
// ---------------------------------------------------------------------------
collegeAdminRouter.get(
  '/:collegeId/reviews',
  validateQuery(z.object({ ...paginationSchema })),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const query = q<{ page: number; limit: number }>(req);
    try {
      const { from, to } = paginationRange(query.page, query.limit);
      const { data, error, count } = await sb
        .from('reviews')
        .select('*', { count: 'exact' })
        .eq('college_id', collegeId)
        .order('created_at', { ascending: false })
        .range(from, to);
      if (error) throw error;
      const rows = (data ?? []) as Row[];
      const responses = new Map<string, Row>();
      if (rows.length > 0) {
        const { data: respData, error: respError } = await sb
          .from('college_review_responses')
          .select('*')
          .in('review_id', rows.map((r) => r.id as string));
        if (respError) throw respError;
        for (const row of (respData ?? []) as Row[]) responses.set(row.review_id as string, row);
      }
      res.json({
        ...paginatedResponse(
          rows.map((r) => ({ ...r, college_response: responses.get(r.id as string) ?? null })),
          count ?? 0,
          query.page,
          query.limit,
        ),
      });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch college reviews' });
    }
  },
);

const reviewRespondBodySchema = z.object({ body: z.string().trim().min(1).max(5000) });

collegeAdminRouter.post(
  '/:collegeId/reviews/:reviewId/respond',
  validateBody(reviewRespondBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const { body } = b<z.infer<typeof reviewRespondBodySchema>>(req);
    try {
      const { data: review, error: reviewError } = await sb
        .from('reviews')
        .select('id')
        .eq('id', req.params.reviewId)
        .eq('college_id', collegeId)
        .maybeSingle();
      if (reviewError) throw reviewError;
      if (!review) {
        res.status(404).json({ error: 'Review not found' });
        return;
      }
      // One response per review: replace any previous response.
      const { data: existing, error: existingError } = await sb
        .from('college_review_responses')
        .select('id')
        .eq('review_id', req.params.reviewId)
        .maybeSingle();
      if (existingError) throw existingError;
      let saved: Row;
      if (existing) {
        const { data, error } = await sb
          .from('college_review_responses')
          .update({ body, created_by: req.user!.id })
          .eq('id', (existing as Row).id as string)
          .select()
          .maybeSingle();
        if (error) throw error;
        saved = (data as Row) ?? (existing as Row);
      } else {
        const { data, error } = await sb
          .from('college_review_responses')
          .insert({
            review_id: req.params.reviewId,
            college_id: collegeId,
            body,
            created_by: req.user!.id,
          })
          .select()
          .single();
        if (error) throw error;
        saved = data as Row;
      }
      await writeAudit(sb, req.user?.id, 'college.review.responded', 'review', req.params.reviewId, {
        college_id: collegeId,
      });
      res.status(201).json(saved);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to respond to review' });
    }
  },
);

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
collegeAdminRouter.get(
  '/:collegeId/events',
  validateQuery(z.object({ ...paginationSchema })),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const query = q<{ page: number; limit: number }>(req);
    try {
      const { from, to } = paginationRange(query.page, query.limit);
      const { data, error, count } = await sb
        .from('college_events')
        .select('*', { count: 'exact' })
        .eq('college_id', collegeId)
        .order('event_date', { ascending: true })
        .range(from, to);
      if (error) throw error;
      res.json(paginatedResponse((data ?? []) as Row[], count ?? 0, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch college events' });
    }
  },
);

const eventBodySchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().trim().max(5000).optional().nullable(),
  event_type: z.string().trim().max(100).optional().nullable(),
  event_date: z.string().trim().max(50).optional().nullable(),
  location: z.string().trim().max(500).optional().nullable(),
  registration_url: z.string().trim().url().max(1000).optional().nullable(),
});

collegeAdminRouter.post(
  '/:collegeId/events',
  validateBody(eventBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const body = b<z.infer<typeof eventBodySchema>>(req);
    try {
      const { data, error } = await sb
        .from('college_events')
        .insert({
          college_id: collegeId,
          title: body.title,
          description: body.description ?? null,
          event_type: body.event_type ?? null,
          event_date: body.event_date ?? null,
          location: body.location ?? null,
          registration_url: body.registration_url ?? null,
          created_by: req.user!.id,
        })
        .select()
        .single();
      if (error) throw error;
      await writeAudit(sb, req.user?.id, 'college.event.created', 'college_event', (data as Row).id as string, {
        college_id: collegeId,
      });
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create college event' });
    }
  },
);

collegeAdminRouter.delete('/:collegeId/events/:eventId', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const collegeId = req.params.collegeId;
  try {
    const { data: existing, error: existingError } = await sb
      .from('college_events')
      .select('id')
      .eq('id', req.params.eventId)
      .eq('college_id', collegeId)
      .maybeSingle();
    if (existingError) throw existingError;
    if (!existing) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }
    const { error } = await sb.from('college_events').delete().eq('id', req.params.eventId);
    if (error) throw error;
    await writeAudit(sb, req.user?.id, 'college.event.deleted', 'college_event', req.params.eventId, {
      college_id: collegeId,
    });
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to delete college event' });
  }
});

// ---------------------------------------------------------------------------
// Analytics — real aggregates only (null when there is nothing to average)
// ---------------------------------------------------------------------------
collegeAdminRouter.get('/:collegeId/analytics', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const collegeId = req.params.collegeId;
  try {
    const [appRes, reviewRes, savedCount] = await Promise.all([
      sb.from('applications').select('status').eq('college_id', collegeId),
      sb.from('reviews').select('rating').eq('college_id', collegeId),
      countRows(sb, 'saved_colleges', [['college_id', collegeId]]),
    ]);
    const applicationsByStatus: Record<string, number> = {};
    let applicationsAvailable = true;
    if (appRes.error) {
      applicationsAvailable = false;
    } else {
      for (const row of (appRes.data ?? []) as Row[]) {
        const s = String(row.status ?? 'unknown');
        applicationsByStatus[s] = (applicationsByStatus[s] ?? 0) + 1;
      }
    }
    if (reviewRes.error) throw reviewRes.error;
    const ratings = ((reviewRes.data ?? []) as Row[])
      .map((r) => r.rating as number)
      .filter((n) => typeof n === 'number');
    const avgRating =
      ratings.length > 0 ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null;
    res.json({
      applications_by_status: applicationsByStatus,
      applications_available: applicationsAvailable,
      reviews: {
        count: ratings.length,
        average_rating: avgRating === null ? null : Math.round(avgRating * 100) / 100,
      },
      saved_by_users: savedCount ?? 0,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch college analytics' });
  }
});

// ---------------------------------------------------------------------------
// Institution verification request
// ---------------------------------------------------------------------------
const verifyRequestBodySchema = z.object({
  documents: z
    .array(z.object({ name: z.string().max(300).optional(), url: z.string().url().max(1000) }))
    .max(20)
    .optional()
    .default([]),
});

collegeAdminRouter.post(
  '/:collegeId/verify-request',
  validateBody(verifyRequestBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const collegeId = req.params.collegeId;
    const { documents } = b<z.infer<typeof verifyRequestBodySchema>>(req);
    try {
      const { data: pending, error: pendingError } = await sb
        .from('institution_verifications')
        .select('id')
        .eq('college_id', collegeId)
        .eq('status', 'pending')
        .maybeSingle();
      if (pendingError) throw pendingError;
      if (pending) {
        res.status(409).json({ error: 'An institution verification request is already pending for this college' });
        return;
      }
      const { data, error } = await sb
        .from('institution_verifications')
        .insert({
          college_id: collegeId,
          requested_by: req.user!.id,
          status: 'pending',
          documents,
        })
        .select()
        .single();
      if (error) throw error;
      await writeAudit(sb, req.user?.id, 'college.verification.requested', 'institution_verification', (data as Row).id as string, {
        college_id: collegeId,
      });
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to request institution verification' });
    }
  },
);
