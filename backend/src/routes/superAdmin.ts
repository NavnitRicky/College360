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
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';
import { COLLEGE_STATUSES, INTAKE_CHANNELS, verificationLabelForStatus } from '../lib/collegeImport';
import {
  APPROVABLE_FROM,
  applyCollegeTransition,
  approveUpdate,
  collegeFlags,
  documentsWithDownloadUrls,
  duplicateCandidates,
  notifySubmitter,
  writeApprovalAudit,
  writeApprovalEvent,
} from '../lib/collegeApproval';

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

/**
 * Data-verification decision (016 separation of concerns): approval sets
 * verification_status='officially_verified' as a data-provenance signal
 * ONLY — it never publishes a pending college. Rejection sets
 * verification_status='rejected' and, if the college is currently
 * published, also suspends the listing so a rejected college never
 * stays public. Returns the updated college row.
 */
async function applyVerificationDecision(
  sb: Sb,
  actorId: string,
  college: Row,
  status: 'approved' | 'rejected',
  reason: string | null | undefined,
  via: string,
): Promise<Row> {
  const verificationStatus = status === 'approved' ? 'officially_verified' : 'rejected';
  const suspend = status === 'rejected' && college.status === 'published';
  const reviewReason = suspend ? reason?.trim() || 'Data verification was rejected' : undefined;
  // Sync ALL verification fields atomically: public cards read
  // verification_label, admin reads verification_status — approving here
  // must immediately reflect on the public side, no stale pending label.
  const update: Row = {
    verification_status: verificationStatus,
    verification_label: verificationLabelForStatus(verificationStatus),
    verified_at: status === 'approved' ? new Date().toISOString() : null,
    verified_by: status === 'approved' ? actorId : null,
  };
  if (suspend) {
    update.status = 'suspended';
    update.review_reason = reviewReason;
  }
  const { data, error } = await sb
    .from('colleges')
    .update(update)
    .eq('id', college.id as string)
    .select()
    .maybeSingle();
  if (error) throw error;
  const updated = (data as Row | null) ?? { ...college, ...update };
  await writeApprovalEvent(sb, {
    collegeId: college.id as string,
    actorId,
    action: suspend ? 'suspended' : `verification_${status}`,
    fromStatus: typeof college.status === 'string' ? college.status : null,
    toStatus: typeof updated.status === 'string' ? updated.status : null,
    reason: reason ?? null,
    metadata: { via, verification_status: verificationStatus },
  });
  if (suspend) {
    await notifySubmitter(
      sb,
      updated,
      'College listing suspended',
      `"${String(college.name ?? 'Your college')}" was suspended because its data verification was rejected. Reason: ${reviewReason}`,
    );
  }
  return updated;
}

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
        .select('*')
        .eq('id', req.params.collegeId)
        .maybeSingle();
      if (collegeError) throw collegeError;
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      // Approving verification never publishes; rejecting it suspends a
      // published listing (see applyVerificationDecision).
      const updated = await applyVerificationDecision(
        sb,
        req.user!.id,
        college as Row,
        status,
        reason,
        status === 'rejected' ? 'verification_rejected' : 'college_verify',
      );
      await writeAudit(sb, req.user?.id, `college.verification.${status}`, 'college', req.params.collegeId, {
        verification_status: updated.verification_status,
        listing_status: updated.status ?? null,
        reason: reason ?? null,
      });
      res.json(updated);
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
      // Data verification only (016): approval sets the verification
      // signal and never publishes; rejection suspends a published
      // listing so it does not stay public.
      const { data: collegeRow } = await sb
        .from('colleges')
        .select('*')
        .eq('id', (verification as Row).college_id as string)
        .maybeSingle();
      let verificationStatus = status === 'approved' ? 'officially_verified' : 'rejected';
      if (collegeRow) {
        const updatedCollege = await applyVerificationDecision(
          sb,
          req.user!.id,
          collegeRow as Row,
          status,
          reason,
          status === 'rejected'
            ? 'institution_verification_rejected'
            : 'institution_verification',
        );
        verificationStatus = String(updatedCollege.verification_status ?? verificationStatus);
      }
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
// College approval review queue (016) — super admin only (router-wide gate).
// Every new college needs explicit approval here before it is public.
// Bulk approve only ever approves UNFLAGGED records (no duplicate
// candidate, no missing name/city/state); flagged ones are skipped and
// reported, never silently approved. Reinstate returns a suspended /
// rejected college to pending_review for fresh approval — it never goes
// straight back to published.
// ---------------------------------------------------------------------------

async function loadAllColleges(sb: Sb): Promise<Row[]> {
  const { data, error } = await sb.from('colleges').select('*');
  if (error) throw error;
  return (data ?? []) as Row[];
}

async function loadCollegeById(sb: Sb, collegeId: string): Promise<Row | null> {
  const { data, error } = await sb.from('colleges').select('*').eq('id', collegeId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

function reviewQueueShape(college: Row, all: Row[]): Row {
  const flags = collegeFlags(college, all);
  return {
    id: college.id,
    name: college.name ?? null,
    city: college.city ?? null,
    state: college.state ?? null,
    status: college.status ?? null,
    intake_channel: college.intake_channel ?? null,
    submitted_by: college.submitted_by ?? null,
    submitted_at: college.submitted_at ?? null,
    source_name: college.source_name ?? null,
    flagged: flags.length > 0,
    flags,
  };
}

const reviewQueueQuerySchema = z.object({
  status: z.enum([...COLLEGE_STATUSES, 'all']).default('pending_review'),
  channel: z.enum(INTAKE_CHANNELS).optional(),
  q: z.string().trim().max(200).optional(),
  ...paginationSchema,
});

superAdminRouter.get(
  '/review-queue',
  validateQuery(reviewQueueQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const query = q<z.infer<typeof reviewQueueQuerySchema>>(req);
    try {
      const all = await loadAllColleges(sb);
      let filtered = all;
      if (query.status !== 'all') filtered = filtered.filter((c) => c.status === query.status);
      if (query.channel) filtered = filtered.filter((c) => c.intake_channel === query.channel);
      if (query.q) {
        const needle = query.q.toLowerCase();
        filtered = filtered.filter(
          (c) =>
            String(c.name ?? '').toLowerCase().includes(needle) ||
            String(c.city ?? '').toLowerCase().includes(needle) ||
            String(c.state ?? '').toLowerCase().includes(needle),
        );
      }
      // Newest submissions first; rows without submitted_at (pre-016) last.
      filtered = [...filtered].sort((a, b) => {
        const bySubmitted = String(b.submitted_at ?? '').localeCompare(String(a.submitted_at ?? ''));
        if (bySubmitted !== 0) return bySubmitted;
        return String(a.name ?? '').localeCompare(String(b.name ?? ''));
      });
      const { from, to } = paginationRange(query.page, query.limit);
      res.json({
        colleges: filtered.slice(from, to + 1).map((c) => reviewQueueShape(c, all)),
        total: filtered.length,
        page: query.page,
        limit: query.limit,
      });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch review queue' });
    }
  },
);

superAdminRouter.get('/review-queue/:collegeId', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const collegeId = req.params.collegeId;
  if (!uuidSchema.safeParse(collegeId).success) {
    res.status(400).json({ error: 'Invalid college id' });
    return;
  }
  try {
    const all = await loadAllColleges(sb);
    const college = all.find((c) => c.id === collegeId) ?? null;
    if (!college) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const { data: events, error: eventsError } = await sb
      .from('college_approval_events')
      .select('*')
      .eq('college_id', collegeId)
      .order('created_at', { ascending: false });
    // Pre-016 the history table may not exist yet: empty history, not 500.
    const history = eventsError ? [] : ((events ?? []) as Row[]);
    const flags = collegeFlags(college, all);
    // The submitter's message is stored on the 'submitted' approval
    // event (there is no message column on colleges); surface the
    // latest submitted/info_provided message for the review workspace.
    const messageEvent = history.find(
      (e) =>
        (e.action === 'submitted' || e.action === 'info_provided') &&
        typeof (e.metadata as Row | undefined)?.message === 'string' &&
        ((e.metadata as Row).message as string).trim(),
    );
    res.json({
      college: {
        ...college,
        submission_message: messageEvent
          ? ((messageEvent.metadata as Row).message as string)
          : null,
        submission_documents: await documentsWithDownloadUrls(sb, college.submission_documents),
        flagged: flags.length > 0,
        flags,
      },
      duplicates: duplicateCandidates(college, all).map((d) => ({
        id: d.id,
        name: d.name ?? null,
        city: d.city ?? null,
        state: d.state ?? null,
        status: d.status ?? null,
      })),
      history,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch college for review' });
  }
});

const reasonBodySchema = z.object({
  reason: z.string().trim().min(1, 'reason is required').max(2000),
});
const messageBodySchema = z.object({
  message: z.string().trim().min(1, 'message is required').max(2000),
});

/** Load the queue college or send 400/404. Null = response already sent. */
async function queueCollege(
  sb: Sb,
  req: AuthedRequest,
  res: Response,
): Promise<Row | null> {
  const collegeId = req.params.collegeId;
  if (!uuidSchema.safeParse(collegeId).success) {
    res.status(400).json({ error: 'Invalid college id' });
    return null;
  }
  const college = await loadCollegeById(sb, collegeId);
  if (!college) {
    res.status(404).json({ error: 'College not found' });
    return null;
  }
  return college;
}

async function approveCollege(sb: Sb, actorId: string, college: Row, metadata: Row = {}): Promise<Row> {
  const updated = await applyCollegeTransition(sb, {
    college,
    actorId,
    toStatus: 'published',
    action: 'approved',
    extraUpdate: approveUpdate(actorId),
    metadata,
  });
  await notifySubmitter(
    sb,
    updated,
    'College approved and published',
    `"${String(college.name ?? 'Your college')}" was approved and is now publicly listed on College360.`,
  );
  return updated;
}

superAdminRouter.post('/review-queue/:collegeId/approve', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const college = await queueCollege(sb, req, res);
    if (!college) return;
    if (!(APPROVABLE_FROM as readonly string[]).includes(String(college.status))) {
      res.status(409).json({
        error: `Only a pending_review, info_requested or draft college can be approved (current status: ${String(college.status)})`,
      });
      return;
    }
    const updated = await approveCollege(sb, req.user!.id, college, { via: 'review_queue' });
    res.json({ college: updated });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to approve college' });
  }
});

superAdminRouter.post(
  '/review-queue/:collegeId/reject',
  validateBody(reasonBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { reason } = b<z.infer<typeof reasonBodySchema>>(req);
    try {
      const college = await queueCollege(sb, req, res);
      if (!college) return;
      if (!['pending_review', 'info_requested', 'draft'].includes(String(college.status))) {
        res.status(409).json({
          error: `Only a pending_review, info_requested or draft college can be rejected (current status: ${String(college.status)}); suspend a published college instead`,
        });
        return;
      }
      const updated = await applyCollegeTransition(sb, {
        college,
        actorId: req.user!.id,
        toStatus: 'rejected',
        action: 'rejected',
        reason,
        extraUpdate: { review_reason: reason },
        metadata: { via: 'review_queue' },
      });
      await notifySubmitter(
        sb,
        updated,
        'College submission rejected',
        `"${String(college.name ?? 'Your college')}" was not approved for listing. Reason: ${reason}`,
      );
      res.json({ college: updated });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to reject college' });
    }
  },
);

superAdminRouter.post(
  '/review-queue/:collegeId/request-info',
  validateBody(messageBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { message } = b<z.infer<typeof messageBodySchema>>(req);
    try {
      const college = await queueCollege(sb, req, res);
      if (!college) return;
      if (!['pending_review', 'draft', 'info_requested'].includes(String(college.status))) {
        res.status(409).json({
          error: `More information can only be requested for a pending_review, draft or info_requested college (current status: ${String(college.status)})`,
        });
        return;
      }
      const updated = await applyCollegeTransition(sb, {
        college,
        actorId: req.user!.id,
        toStatus: 'info_requested',
        action: 'info_requested',
        reason: message,
        extraUpdate: { review_reason: message },
        metadata: { via: 'review_queue' },
      });
      await notifySubmitter(
        sb,
        updated,
        'More information needed for your college submission',
        `The review team needs more information about "${String(college.name ?? 'your college')}": ${message}`,
      );
      res.json({ college: updated });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to request more information' });
    }
  },
);

superAdminRouter.post(
  '/review-queue/:collegeId/suspend',
  validateBody(reasonBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { reason } = b<z.infer<typeof reasonBodySchema>>(req);
    try {
      const college = await queueCollege(sb, req, res);
      if (!college) return;
      if (college.status !== 'published') {
        res.status(409).json({
          error: `Only a published college can be suspended (current status: ${String(college.status)})`,
        });
        return;
      }
      const updated = await applyCollegeTransition(sb, {
        college,
        actorId: req.user!.id,
        toStatus: 'suspended',
        action: 'suspended',
        reason,
        extraUpdate: { review_reason: reason },
        metadata: { via: 'review_queue' },
      });
      await notifySubmitter(
        sb,
        updated,
        'College listing suspended',
        `"${String(college.name ?? 'Your college')}" was suspended and is no longer publicly listed. Reason: ${reason}`,
      );
      // Also tell the college's admins (ownership holders), if any.
      try {
        const { data: admins } = await sb
          .from('college_admins')
          .select('user_id')
          .eq('college_id', college.id as string);
        for (const admin of (admins ?? []) as Row[]) {
          if (admin.user_id && admin.user_id !== college.submitted_by) {
            await notify(sb, admin.user_id as string, {
              type: 'college_submission',
              title: 'College listing suspended',
              body: `"${String(college.name ?? 'Your college')}" was suspended and is no longer publicly listed. Reason: ${reason}`,
              link: '/my-submissions',
              metadata: { college_id: college.id, status: 'suspended' },
            });
          }
        }
      } catch {
        // Admin notification is best-effort; the suspension already stands.
      }
      res.json({ college: updated });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to suspend college' });
    }
  },
);

superAdminRouter.post('/review-queue/:collegeId/reinstate', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const college = await queueCollege(sb, req, res);
    if (!college) return;
    if (!['suspended', 'rejected'].includes(String(college.status))) {
      res.status(409).json({
        error: `Only a suspended or rejected college can be reinstated (current status: ${String(college.status)})`,
      });
      return;
    }
    // Back to pending_review for a FRESH approval — never straight to
    // published.
    const updated = await applyCollegeTransition(sb, {
      college,
      actorId: req.user!.id,
      toStatus: 'pending_review',
      action: 'reinstated',
      extraUpdate: { review_reason: null, submitted_at: new Date().toISOString() },
      metadata: { via: 'review_queue' },
    });
    await notifySubmitter(
      sb,
      updated,
      'College listing reinstated for review',
      `"${String(college.name ?? 'Your college')}" was returned to the review queue and will be publicly listed again once re-approved.`,
    );
    res.json({ college: updated });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to reinstate college' });
  }
});

const bulkApproveBodySchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
});

superAdminRouter.post(
  '/review-queue/bulk-approve',
  validateBody(bulkApproveBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { ids } = b<z.infer<typeof bulkApproveBodySchema>>(req);
    try {
      const all = await loadAllColleges(sb);
      const byId = new Map(all.map((c) => [c.id as string, c]));
      const results: Row[] = [];
      let approvedCount = 0;
      let skippedCount = 0;
      for (const id of [...new Set(ids)]) {
        const college = byId.get(id);
        if (!college) {
          results.push({ id, outcome: 'error', error: 'College not found' });
          continue;
        }
        if (!(APPROVABLE_FROM as readonly string[]).includes(String(college.status))) {
          results.push({
            id,
            outcome: 'error',
            error: `Cannot approve a college with status ${String(college.status)}`,
          });
          continue;
        }
        // Flagged records (duplicate candidate / missing required
        // fields) are NEVER bulk-approved; they need individual review.
        const flags = collegeFlags(college, all);
        if (flags.length > 0) {
          skippedCount += 1;
          results.push({ id, outcome: 'skipped_flagged', flags });
          continue;
        }
        try {
          await approveCollege(sb, req.user!.id, college, { via: 'bulk_approve' });
          approvedCount += 1;
          results.push({ id, outcome: 'approved' });
        } catch (err) {
          results.push({
            id,
            outcome: 'error',
            error: err instanceof Error ? err.message : 'Approval failed',
          });
        }
      }
      res.json({ results, approved_count: approvedCount, skipped_count: skippedCount });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to bulk-approve colleges' });
    }
  },
);

// ---------------------------------------------------------------------------
// Ownership claims review (016) — approving grants college-admin access
// ONLY; it must not change colleges.status or verification fields.
// ---------------------------------------------------------------------------
const claimsQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'info_requested', 'all']).default('pending'),
});

async function adminClaimShape(sb: Sb, claim: Row, collegeName: string | null): Promise<Row> {
  return {
    id: claim.id,
    college_id: claim.college_id,
    college_name: collegeName,
    claimant_id: claim.claimant_id,
    status: claim.status,
    message: claim.message ?? null,
    reason: claim.reason ?? null,
    documents: await documentsWithDownloadUrls(sb, claim.documents),
    reviewed_by: claim.reviewed_by ?? null,
    created_at: claim.created_at ?? null,
    updated_at: claim.updated_at ?? null,
  };
}

superAdminRouter.get('/claims', validateQuery(claimsQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<z.infer<typeof claimsQuerySchema>>(req);
  try {
    let claimQuery = sb.from('college_claims').select('*').order('created_at', { ascending: false });
    if (query.status !== 'all') claimQuery = claimQuery.eq('status', query.status);
    const { data, error } = await claimQuery;
    if (error) throw error;
    const claims = (data ?? []) as Row[];
    const collegeIds = [...new Set(claims.map((c) => c.college_id as string))];
    const names = new Map<string, string>();
    if (collegeIds.length > 0) {
      const { data: colleges, error: collegesError } = await sb
        .from('colleges')
        .select('id, name')
        .in('id', collegeIds);
      if (collegesError) throw collegesError;
      for (const c of (colleges ?? []) as Row[]) names.set(c.id as string, c.name as string);
    }
    res.json({
      claims: await Promise.all(
        claims.map((c) => adminClaimShape(sb, c, names.get(c.college_id as string) ?? null)),
      ),
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch claims' });
  }
});

/** Load a claim or send 400/404. Null = response already sent. */
async function loadClaim(sb: Sb, req: AuthedRequest, res: Response): Promise<Row | null> {
  if (!uuidSchema.safeParse(req.params.id).success) {
    res.status(400).json({ error: 'Invalid claim id' });
    return null;
  }
  const { data, error } = await sb.from('college_claims').select('*').eq('id', req.params.id).maybeSingle();
  if (error) throw error;
  const claim = (data as Row | null) ?? null;
  if (!claim) {
    res.status(404).json({ error: 'Claim not found' });
    return null;
  }
  return claim;
}

async function decideClaim(
  sb: Sb,
  actorId: string,
  claim: Row,
  status: 'approved' | 'rejected' | 'info_requested',
  reason: string | null,
): Promise<Row> {
  const { data, error } = await sb
    .from('college_claims')
    .update({ status, reason, reviewed_by: actorId })
    .eq('id', claim.id as string)
    .select()
    .single();
  if (error) throw error;
  const updated = data as Row;
  const college = await loadCollegeById(sb, claim.college_id as string);
  await writeApprovalEvent(sb, {
    collegeId: claim.college_id as string,
    actorId,
    action: `claim_${status}`,
    fromStatus: typeof college?.status === 'string' ? college.status : null,
    toStatus: typeof college?.status === 'string' ? college.status : null,
    reason,
    metadata: { claim_id: claim.id, claimant_id: claim.claimant_id },
  });
  await writeApprovalAudit(sb, actorId, `college.claim.${status}`, 'college_claim', claim.id as string, {
    college_id: claim.college_id,
    claimant_id: claim.claimant_id,
    reason,
  });
  const collegeName = String(college?.name ?? 'the college');
  const notification =
    status === 'approved'
      ? {
          title: 'College claim approved',
          body: `Your claim for "${collegeName}" was approved. You can now administer this college on College360.`,
        }
      : status === 'rejected'
        ? {
            title: 'College claim rejected',
            body: `Your claim for "${collegeName}" was rejected. Reason: ${reason}`,
          }
        : {
            title: 'More information needed for your college claim',
            body: `The review team needs more information about your claim for "${collegeName}": ${reason}`,
          };
  await notify(sb, claim.claimant_id as string, {
    type: 'college_claim',
    ...notification,
    link: '/my-submissions',
    metadata: { claim_id: claim.id, college_id: claim.college_id, status },
  });
  return updated;
}

superAdminRouter.post('/claims/:id/approve', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const claim = await loadClaim(sb, req, res);
    if (!claim) return;
    if (!['pending', 'info_requested'].includes(String(claim.status))) {
      res.status(409).json({ error: `Only a pending claim can be approved (current status: ${String(claim.status)})` });
      return;
    }
    // Grant college-admin access if not already held. Listing status and
    // verification fields are deliberately NOT touched.
    const { data: existing, error: existingError } = await sb
      .from('college_admins')
      .select('id')
      .eq('college_id', claim.college_id as string)
      .eq('user_id', claim.claimant_id as string)
      .maybeSingle();
    if (existingError) throw existingError;
    if (!existing) {
      const { error: insertError } = await sb.from('college_admins').insert({
        college_id: claim.college_id,
        user_id: claim.claimant_id,
        role: 'admin',
      });
      if (insertError && (insertError as { code?: string }).code !== '23505') throw insertError;
    }
    const updated = await decideClaim(sb, req.user!.id, claim, 'approved', null);
    const college = await loadCollegeById(sb, claim.college_id as string);
    res.json({ claim: await adminClaimShape(sb, updated, (college?.name as string) ?? null) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to approve claim' });
  }
});

superAdminRouter.post(
  '/claims/:id/reject',
  validateBody(reasonBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { reason } = b<z.infer<typeof reasonBodySchema>>(req);
    try {
      const claim = await loadClaim(sb, req, res);
      if (!claim) return;
      if (!['pending', 'info_requested'].includes(String(claim.status))) {
        res.status(409).json({ error: `Only a pending claim can be rejected (current status: ${String(claim.status)})` });
        return;
      }
      const updated = await decideClaim(sb, req.user!.id, claim, 'rejected', reason);
      const college = await loadCollegeById(sb, claim.college_id as string);
      res.json({ claim: await adminClaimShape(sb, updated, (college?.name as string) ?? null) });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to reject claim' });
    }
  },
);

superAdminRouter.post(
  '/claims/:id/request-info',
  validateBody(messageBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { message } = b<z.infer<typeof messageBodySchema>>(req);
    try {
      const claim = await loadClaim(sb, req, res);
      if (!claim) return;
      if (!['pending', 'info_requested'].includes(String(claim.status))) {
        res.status(409).json({
          error: `More information can only be requested for a pending claim (current status: ${String(claim.status)})`,
        });
        return;
      }
      const updated = await decideClaim(sb, req.user!.id, claim, 'info_requested', message);
      const college = await loadCollegeById(sb, claim.college_id as string);
      res.json({ claim: await adminClaimShape(sb, updated, (college?.name as string) ?? null) });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to request more information for claim' });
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
