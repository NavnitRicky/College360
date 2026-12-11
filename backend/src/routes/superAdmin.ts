/**
 * Super admin dashboard (Phase 5, brief §26).
 *   Mounted later at /api/admin (see app.ts integration snippet in the
 *   Phase 5 report). Every route uses requireAuth + requireSuperAdmin —
 *   the caller must be listed in SUPER_ADMIN_EMAILS. No endpoint ever
 *   returns env values or secrets.
 *
 * Tables referenced from other phases:
 *   applications — Phase 4 (007_admissions.sql); payments + sessions —
 *   Phase 3 (005_mentoring.sql, which landed during this build: the
 *   payments table exists with purpose IN ('mentoring_session',
 *   'application_fee', 'counselling') and status IN ('created', 'paid',
 *   'failed'), amount in paise; the sessions table is actually named
 *   session_bookings). 007_admissions.sql did NOT exist when this file
 *   was written, so every read of applications is defensive: a missing
 *   table is reported as unavailable instead of inventing data.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { notify } from '../lib/notifications';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { isSuperAdminEmail, requireSuperAdmin } from '../middleware/requireAdmin';
import {
  b,
  dbErrorStatus,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const superAdminRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

superAdminRouter.use(requireAuth, requireSuperAdmin);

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

/** Exact count; null when the table/query is unavailable (e.g. Phase 3/4 not run yet). */
async function safeCount(sb: Sb, table: string, filters: Array<[string, unknown]> = []): Promise<number | null> {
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

/** All rows of a table (selected columns); null when unavailable. */
async function safeFetch(sb: Sb, table: string, columns = '*'): Promise<Row[] | null> {
  try {
    const { data, error } = await sb.from(table).select(columns);
    if (error) return null;
    return (data ?? []) as unknown as Row[];
  } catch {
    return null;
  }
}

function paginate<T>(rows: T[], page: number, limit: number) {
  const { from, to } = paginationRange(page, limit);
  return paginatedResponse(rows.slice(from, to + 1), rows.length, page, limit);
}

function sortDesc(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
}

// ---------------------------------------------------------------------------
// Overview — platform counts from real rows only
// ---------------------------------------------------------------------------
superAdminRouter.get('/overview', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const [students, alumni, colleges, applications, sessions, payments, pendingStudentVer, pendingInstVer, openReports, openReviewReports] =
      await Promise.all([
        safeCount(sb, 'student_profiles'),
        safeCount(sb, 'alumni_profiles'),
        safeCount(sb, 'colleges'),
        safeCount(sb, 'applications'),
        safeCount(sb, 'session_bookings'),
        safeFetch(sb, 'payments', 'status, amount'),
        safeCount(sb, 'student_verifications', [['status', 'pending']]),
        safeCount(sb, 'institution_verifications', [['status', 'pending']]),
        safeCount(sb, 'reports', [['status', 'pending']]),
        safeCount(sb, 'review_reports', [['status', 'pending']]),
      ]);
    const paymentsByStatus: Record<string, { count: number; total_amount: number }> = {};
    if (payments) {
      for (const row of payments) {
        const s = String(row.status ?? 'unknown');
        const entry = paymentsByStatus[s] ?? { count: 0, total_amount: 0 };
        entry.count += 1;
        entry.total_amount += typeof row.amount === 'number' ? row.amount : 0;
        paymentsByStatus[s] = entry;
      }
    }
    const overview: Record<string, unknown> = {
      users: (students ?? 0) + (alumni ?? 0),
      students: students ?? 0,
      alumni: alumni ?? 0,
      colleges: colleges ?? 0,
      pending_verifications: (pendingStudentVer ?? 0) + (pendingInstVer ?? 0),
      pending_student_verifications: pendingStudentVer ?? 0,
      pending_institution_verifications: pendingInstVer ?? 0,
      open_reports: (openReports ?? 0) + (openReviewReports ?? 0),
      payments_by_status: paymentsByStatus,
      payments_available: payments !== null,
    };
    // Applications / sessions are omitted until their Phase 3/4 tables exist.
    if (applications !== null) overview.applications = applications;
    // Phase 3 calls the sessions table session_bookings; expose both keys.
    if (sessions !== null) {
      overview.sessions = sessions;
      overview.session_bookings = sessions;
    }
    res.json(overview);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch admin overview' });
  }
});

// ---------------------------------------------------------------------------
// Users — student_profiles + alumni_profiles merged
// ---------------------------------------------------------------------------
const usersQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  role: z.enum(['student', 'alumni']).optional(),
  ...paginationSchema,
});

superAdminRouter.get('/users', validateQuery(usersQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<z.infer<typeof usersQuerySchema>>(req);
  try {
    const [students, alumni, colleges] = await Promise.all([
      safeFetch(sb, 'student_profiles'),
      safeFetch(sb, 'alumni_profiles'),
      safeFetch(sb, 'colleges', 'id, name'),
    ]);
    const collegeNames = new Map((colleges ?? []).map((c) => [c.id as string, c.name as string]));
    const needle = query.q?.toLowerCase();
    type AdminUser = {
      user_id: string;
      name: string | null;
      college_id: string | null;
      college_name: string | null;
      role: 'student' | 'alumni';
      verified: boolean;
      created_at?: string;
    };
    const users: AdminUser[] = [];
    if (query.role !== 'alumni') {
      for (const s of students ?? []) {
        users.push({
          user_id: s.user_id as string,
          name: (s.full_name as string) ?? null,
          college_id: (s.college_id as string) ?? null,
          college_name: s.college_id ? (collegeNames.get(s.college_id as string) ?? null) : null,
          role: 'student',
          verified: Boolean(s.verified),
          created_at: s.created_at as string | undefined,
        });
      }
    }
    if (query.role !== 'student') {
      for (const a of alumni ?? []) {
        users.push({
          user_id: a.user_id as string,
          name: null,
          college_id: (a.college_id as string) ?? null,
          college_name: a.college_id ? (collegeNames.get(a.college_id as string) ?? null) : null,
          role: 'alumni',
          verified: Boolean(a.verified),
          created_at: a.created_at as string | undefined,
        });
      }
    }
    const filtered = needle
      ? users.filter(
          (u) =>
            (u.name ?? '').toLowerCase().includes(needle) ||
            u.user_id.toLowerCase().includes(needle) ||
            (u.college_name ?? '').toLowerCase().includes(needle),
        )
      : users;
    res.json(paginate(sortDesc(filtered as unknown as Row[]) as unknown as AdminUser[], query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch users' });
  }
});

// ---------------------------------------------------------------------------
// Colleges
// ---------------------------------------------------------------------------
const collegesQuerySchema = z.object({
  verification_status: z.string().trim().max(50).optional(),
  ...paginationSchema,
});

superAdminRouter.get('/colleges', validateQuery(collegesQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<z.infer<typeof collegesQuerySchema>>(req);
  try {
    const rows = await safeFetch(sb, 'colleges');
    if (rows === null) throw new Error('colleges unavailable');
    const filtered = query.verification_status
      ? rows.filter((r) => r.verification_status === query.verification_status)
      : rows;
    res.json(paginate(sortDesc(filtered), query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch colleges' });
  }
});

const collegeVerifyBodySchema = z.object({
  status: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(1000).optional().nullable(),
});

// ---------------------------------------------------------------------------
// PATCH /api/admin/colleges/:id — Audit + Redesign: set `participating`
// ---------------------------------------------------------------------------
const collegeParticipatingBodySchema = z.object({
  participating: z.boolean(),
});

superAdminRouter.patch(
  '/colleges/:id',
  validateBody(collegeParticipatingBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { participating } = b<z.infer<typeof collegeParticipatingBodySchema>>(req);
    try {
      const { data: college, error: collegeError } = await sb
        .from('colleges')
        .select('id')
        .eq('id', req.params.id)
        .maybeSingle();
      if (collegeError) throw collegeError;
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      const { data, error } = await sb
        .from('colleges')
        .update({ participating })
        .eq('id', req.params.id)
        .select()
        .maybeSingle();
      if (error) throw error;
      await writeAudit(sb, req.user?.id, 'college.participating.changed', 'college', req.params.id, {
        participating,
      });
      res.json(data ?? college);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to update college' });
    }
  },
);

superAdminRouter.post(
  '/colleges/:collegeId/verify',
  validateBody(collegeVerifyBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { status, reason } = b<z.infer<typeof collegeVerifyBodySchema>>(req);
    try {
      const { data: college, error: collegeError } = await sb
        .from('colleges')
        .select('id')
        .eq('id', req.params.collegeId)
        .maybeSingle();
      if (collegeError) throw collegeError;
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      const verificationStatus = status === 'approved' ? 'officially_verified' : 'rejected';
      const { data, error } = await sb
        .from('colleges')
        .update({ verification_status: verificationStatus })
        .eq('id', req.params.collegeId)
        .select()
        .maybeSingle();
      if (error) throw error;
      await writeAudit(sb, req.user?.id, `college.verification.${status}`, 'college', req.params.collegeId, {
        verification_status: verificationStatus,
        reason: reason ?? null,
      });
      res.json(data ?? college);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to verify college' });
    }
  },
);

// ---------------------------------------------------------------------------
// Student verifications queue
// ---------------------------------------------------------------------------
const verificationsQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
  ...paginationSchema,
});

superAdminRouter.get('/verifications', validateQuery(verificationsQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<z.infer<typeof verificationsQuerySchema>>(req);
  try {
    const rows = await safeFetch(sb, 'student_verifications');
    if (rows === null) throw new Error('student_verifications unavailable');
    const filtered = query.status ? rows.filter((r) => r.status === query.status) : rows;
    res.json(paginate(sortDesc(filtered), query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch verifications' });
  }
});

const verificationReviewBodySchema = z.object({
  status: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(1000).optional().nullable(),
});

superAdminRouter.post(
  '/verifications/:id/review',
  validateBody(verificationReviewBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { status, reason } = b<z.infer<typeof verificationReviewBodySchema>>(req);
    try {
      const { data: verification, error: verError } = await sb
        .from('student_verifications')
        .select('*')
        .eq('id', req.params.id)
        .maybeSingle();
      if (verError) throw verError;
      if (!verification) {
        res.status(404).json({ error: 'Verification request not found' });
        return;
      }
      const { data, error } = await sb
        .from('student_verifications')
        .update({ status, reviewed_by: req.user?.email ?? req.user?.id })
        .eq('id', req.params.id)
        .select()
        .maybeSingle();
      if (error) throw error;
      const verified = status === 'approved';
      const userId = (verification as Row).user_id as string;
      // Set the flag on whichever profile the user has (student, alumni, or both).
      await sb.from('student_profiles').update({ verified }).eq('user_id', userId);
      await sb.from('alumni_profiles').update({ verified }).eq('user_id', userId);
      // Audit + Redesign: tell the requester the decision.
      await notify(sb, userId, {
        type: 'verification',
        title: `Enrolment verification ${status}`,
        body:
          status === 'approved'
            ? 'Your enrolment verification was approved.'
            : 'Your enrolment verification was rejected.' + (reason ? ` Reason: ${reason}` : ''),
        link: '/verification',
      });
      await writeAudit(sb, req.user?.id, `student.verification.${status}`, 'student_verification', req.params.id, {
        user_id: userId,
        reason: reason ?? null,
      });
      res.json(data ?? verification);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to review verification' });
    }
  },
);

// ---------------------------------------------------------------------------
// Institution verifications queue
// ---------------------------------------------------------------------------
superAdminRouter.get(
  '/institution-verifications',
  validateQuery(verificationsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const query = q<z.infer<typeof verificationsQuerySchema>>(req);
    try {
      const rows = await safeFetch(sb, 'institution_verifications');
      if (rows === null) throw new Error('institution_verifications unavailable');
      const filtered = query.status ? rows.filter((r) => r.status === query.status) : rows;
      res.json(paginate(sortDesc(filtered), query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch institution verifications' });
    }
  },
);

superAdminRouter.post(
  '/institution-verifications/:id/review',
  validateBody(verificationReviewBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { status, reason } = b<z.infer<typeof verificationReviewBodySchema>>(req);
    try {
      const { data: verification, error: verError } = await sb
        .from('institution_verifications')
        .select('*')
        .eq('id', req.params.id)
        .maybeSingle();
      if (verError) throw verError;
      if (!verification) {
        res.status(404).json({ error: 'Institution verification request not found' });
        return;
      }
      const { data, error } = await sb
        .from('institution_verifications')
        .update({ status, reviewed_by: req.user?.email ?? req.user?.id, reason: reason ?? null })
        .eq('id', req.params.id)
        .select()
        .maybeSingle();
      if (error) throw error;
      const verificationStatus = status === 'approved' ? 'officially_verified' : 'rejected';
      await sb
        .from('colleges')
        .update({ verification_status: verificationStatus })
        .eq('id', (verification as Row).college_id as string);
      // Audit + Redesign: tell the college admin who requested it.
      await notify(sb, (verification as Row).requested_by as string, {
        type: 'verification',
        title: `Institution verification ${status}`,
        body:
          status === 'approved'
            ? 'Your institution verification was approved.'
            : 'Your institution verification was rejected.' + (reason ? ` Reason: ${reason}` : ''),
        link: '/admin',
      });
      await writeAudit(sb, req.user?.id, `institution.verification.${status}`, 'institution_verification', req.params.id, {
        college_id: (verification as Row).college_id,
        verification_status: verificationStatus,
        reason: reason ?? null,
      });
      res.json(data ?? verification);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to review institution verification' });
    }
  },
);

// ---------------------------------------------------------------------------
// Reports — general reports + review reports, merged
// ---------------------------------------------------------------------------
const reportsQuerySchema = z.object({
  status: z.enum(['pending', 'reviewed', 'dismissed']).optional(),
  kind: z.enum(['general', 'review']).optional(),
  ...paginationSchema,
});

type MergedReport = Row & { kind: 'general' | 'review' };

superAdminRouter.get('/reports', validateQuery(reportsQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<z.infer<typeof reportsQuerySchema>>(req);
  try {
    const [general, reviewReports] = await Promise.all([
      safeFetch(sb, 'reports'),
      safeFetch(sb, 'review_reports'),
    ]);
    const merged: MergedReport[] = [];
    if (query.kind !== 'review') {
      for (const r of general ?? []) merged.push({ ...r, kind: 'general' });
    }
    if (query.kind !== 'general') {
      for (const r of reviewReports ?? []) merged.push({ ...r, kind: 'review' });
    }
    const filtered = query.status ? merged.filter((r) => r.status === query.status) : merged;
    res.json(paginate(sortDesc(filtered), query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch reports' });
  }
});

const reportReviewBodySchema = z.object({
  status: z.enum(['reviewed', 'dismissed']),
  action: z.enum(['none', 'delete_content']).default('none'),
  kind: z.enum(['general', 'review']).optional(),
});

async function deleteReportedContent(sb: Sb, report: MergedReport): Promise<void> {
  if (report.kind === 'review') {
    const { error } = await sb.from('reviews').delete().eq('id', report.review_id as string);
    if (error) throw error;
    return;
  }
  if (report.target_type === 'post') {
    const { error } = await sb.from('community_posts').delete().eq('id', report.target_id as string);
    if (error) throw error;
    return;
  }
  if (report.target_type === 'comment') {
    const { error } = await sb.from('comments').delete().eq('id', report.target_id as string);
    if (error) throw error;
    return;
  }
  // 'user' targets have no deletable content row — nothing to delete.
  throw new Error('Cannot delete content for a user report');
}

superAdminRouter.post(
  '/reports/:id/review',
  validateBody(reportReviewBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { status, action, kind } = b<z.infer<typeof reportReviewBodySchema>>(req);
    try {
      // Find the report: kind narrows the table, otherwise try general first.
      let report: MergedReport | null = null;
      let table = '';
      const tables: Array<'general' | 'review'> =
        kind === 'general' ? ['general'] : kind === 'review' ? ['review'] : ['general', 'review'];
      for (const k of tables) {
        const { data, error } = await sb
          .from(k === 'general' ? 'reports' : 'review_reports')
          .select('*')
          .eq('id', req.params.id)
          .maybeSingle();
        if (error) throw error;
        if (data) {
          report = { ...(data as Row), kind: k };
          table = k === 'general' ? 'reports' : 'review_reports';
          break;
        }
      }
      if (!report) {
        res.status(404).json({ error: 'Report not found' });
        return;
      }
      if (action === 'delete_content') {
        try {
          await deleteReportedContent(sb, report);
        } catch {
          res.status(400).json({ error: 'Cannot delete the reported content for this report' });
          return;
        }
      }
      const { data, error } = await sb
        .from(table)
        .update({ status })
        .eq('id', req.params.id)
        .select()
        .maybeSingle();
      if (error) throw error;
      // Audit + Redesign: tell the reporter their report was reviewed.
      if (report.reporter_id) {
        await notify(sb, report.reporter_id as string, {
          type: 'report',
          title: 'Your report was reviewed',
          body:
            status === 'reviewed'
              ? 'A report you submitted was reviewed by the moderation team.'
              : 'A report you submitted was dismissed by the moderation team.',
          link: '/community',
        });
      }
      await writeAudit(sb, req.user?.id, `report.${status}`, 'report', req.params.id, {
        kind: report.kind,
        action,
        target_type: report.target_type ?? 'review',
        target_id: report.target_id ?? report.review_id ?? null,
      });
      res.json({ ...(data as Row | null) ?? report, kind: report.kind });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to review report' });
    }
  },
);

// ---------------------------------------------------------------------------
// Reviews (moderation)
// ---------------------------------------------------------------------------
const adminReviewsQuerySchema = z.object({
  college_id: z.string().trim().max(100).optional(),
  flagged: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  ...paginationSchema,
});

superAdminRouter.get('/reviews', validateQuery(adminReviewsQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<z.infer<typeof adminReviewsQuerySchema>>(req);
  try {
    const [reviews, reviewReports] = await Promise.all([
      safeFetch(sb, 'reviews'),
      safeFetch(sb, 'review_reports', 'review_id, status'),
    ]);
    if (reviews === null) throw new Error('reviews unavailable');
    const flaggedIds = new Set(
      (reviewReports ?? []).filter((r) => r.status === 'pending').map((r) => r.review_id as string),
    );
    let filtered = reviews;
    if (query.college_id) filtered = filtered.filter((r) => r.college_id === query.college_id);
    if (query.flagged === true) filtered = filtered.filter((r) => flaggedIds.has(r.id as string));
    if (query.flagged === false) filtered = filtered.filter((r) => !flaggedIds.has(r.id as string));
    res.json(
      paginate(
        sortDesc(filtered).map((r) => ({ ...r, flagged: flaggedIds.has(r.id as string) })),
        query.page,
        query.limit,
      ),
    );
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch reviews' });
  }
});

superAdminRouter.delete('/reviews/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const { data: review, error: reviewError } = await sb
      .from('reviews')
      .select('id, college_id')
      .eq('id', req.params.id)
      .maybeSingle();
    if (reviewError) throw reviewError;
    if (!review) {
      res.status(404).json({ error: 'Review not found' });
      return;
    }
    const { error } = await sb.from('reviews').delete().eq('id', req.params.id);
    if (error) throw error;
    await writeAudit(sb, req.user?.id, 'review.deleted', 'review', req.params.id, {
      college_id: (review as Row).college_id,
    });
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to delete review' });
  }
});

// ---------------------------------------------------------------------------
// Payments & refunds (payments table is Phase 3, 005_mentoring.sql)
// ---------------------------------------------------------------------------
const paymentsQuerySchema = z.object({
  status: z.string().trim().max(50).optional(),
  purpose: z.string().trim().max(100).optional(),
  ...paginationSchema,
});

superAdminRouter.get('/payments', validateQuery(paymentsQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<z.infer<typeof paymentsQuerySchema>>(req);
  try {
    const rows = await safeFetch(sb, 'payments');
    if (rows === null) {
      res.status(503).json({ error: 'Payments are not available yet' });
      return;
    }
    let filtered = rows;
    if (query.status) filtered = filtered.filter((r) => r.status === query.status);
    if (query.purpose) filtered = filtered.filter((r) => r.purpose === query.purpose);
    res.json(paginate(sortDesc(filtered), query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch payments' });
  }
});

const refundCreateBodySchema = z.object({
  payment_id: z.string().uuid(),
  amount: z.number().int().positive(),
  reason: z.string().trim().max(1000).optional().nullable(),
});

superAdminRouter.post('/refunds', validateBody(refundCreateBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { payment_id, amount, reason } = b<z.infer<typeof refundCreateBodySchema>>(req);
  try {
    const { data: payment, error: paymentError } = await sb
      .from('payments')
      .select('id, user_id')
      .eq('id', payment_id)
      .maybeSingle();
    if (paymentError) throw paymentError;
    if (!payment) {
      res.status(404).json({ error: 'Payment not found' });
      return;
    }
    const { data, error } = await sb
      .from('refunds')
      .insert({
        payment_id,
        user_id: (payment as Row).user_id as string,
        amount,
        reason: reason ?? null,
        status: 'pending',
      })
      .select()
      .single();
    if (error) throw error;
    await writeAudit(sb, req.user?.id, 'refund.created', 'refund', (data as Row).id as string, {
      payment_id,
      amount,
    });
    res.status(201).json(data);
  } catch (err) {
    const e = err as { code?: string };
    if (e.code === '42P01' || e.code === 'PGRST205') {
      res.status(503).json({ error: 'Payments are not available yet' });
      return;
    }
    res.status(dbErrorStatus(e)).json({ error: 'Failed to create refund' });
  }
});

const refundReviewBodySchema = z.object({
  status: z.enum(['approved', 'rejected', 'processed']),
  reason: z.string().trim().max(1000).optional().nullable(),
});

superAdminRouter.post(
  '/refunds/:id/review',
  validateBody(refundReviewBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { status, reason } = b<z.infer<typeof refundReviewBodySchema>>(req);
    try {
      const { data: refund, error: refundError } = await sb
        .from('refunds')
        .select('id, user_id')
        .eq('id', req.params.id)
        .maybeSingle();
      if (refundError) throw refundError;
      if (!refund) {
        res.status(404).json({ error: 'Refund not found' });
        return;
      }
      const { data, error } = await sb
        .from('refunds')
        .update({ status, reason: reason ?? null })
        .eq('id', req.params.id)
        .select()
        .maybeSingle();
      if (error) throw error;
      // Audit + Redesign: tell the user the refund decision.
      if ((refund as Row).user_id) {
        await notify(sb, (refund as Row).user_id as string, {
          type: 'refund',
          title: `Refund ${status}`,
          body: `Your refund request was ${status}.`,
          link: '/payments',
        });
      }
      await writeAudit(sb, req.user?.id, `refund.${status}`, 'refund', req.params.id, {
        reason: reason ?? null,
      });
      res.json(data ?? refund);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to review refund' });
    }
  },
);

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------
const auditQuerySchema = z.object({
  action: z.string().trim().max(200).optional(),
  entity_type: z.string().trim().max(100).optional(),
  ...paginationSchema,
});

superAdminRouter.get('/audit-logs', validateQuery(auditQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<z.infer<typeof auditQuerySchema>>(req);
  try {
    const rows = await safeFetch(sb, 'audit_logs');
    if (rows === null) throw new Error('audit_logs unavailable');
    let filtered = rows;
    if (query.action) filtered = filtered.filter((r) => r.action === query.action);
    if (query.entity_type) filtered = filtered.filter((r) => r.entity_type === query.entity_type);
    res.json(paginate(sortDesc(filtered), query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch audit logs' });
  }
});

// ---------------------------------------------------------------------------
// Settings — never returns env values or secrets, only whether any super
// admin is configured.
// ---------------------------------------------------------------------------
superAdminRouter.get('/settings', (_req: AuthedRequest, res: Response) => {
  const configured = (process.env.SUPER_ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean).length > 0;
  res.json({ superAdminConfigured: configured });
});

export { isSuperAdminEmail };
