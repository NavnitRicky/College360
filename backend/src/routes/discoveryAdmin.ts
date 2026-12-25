/**
 * Discovery/Profile admin API — mounted at /api/discovery-admin.
 *
 * Authorisation (every route requires auth):
 *   * Super admin (email in SUPER_ADMIN_EMAILS): all colleges, create /
 *     delete / import / data-source management.
 *   * College admin (row in college_admins): own college(s) only — any
 *     cross-college access is 403. Cannot create colleges, cannot change
 *     `participating`, cannot import.
 *
 * Surfaces: /me scope, college CRUD + publish/unpublish/archive, full
 * admin profile, generic whitelisted section CRUD (images, fees,
 * placements, facilities, faculty, rankings, accreditations, links,
 * nearby, documents, verification, courses, admissions), signed image
 * uploads (bucket college-images, <=10 MB), multi-step drafts with
 * publish, data-source registry, dataset import preview/commit (never
 * overwrites; new colleges land pending_review) and sync logs.
 * Mutations write best-effort audit_logs rows.
 *
 * Approval workflow (016): listing status changes ONLY through workflow
 * endpoints — PATCH never changes status for anyone. Publish/unpublish/
 * archive are super-admin only and write college_approval_events.
 * Admin manual create lands as a draft unless approve_and_publish=true
 * (explicit "Approve and Publish", recorded in history + audit).
 * Imports land pending_review. A college admin publishing a draft for
 * an unpublished college submits it for review (pending_review)
 * instead of forcing it public; an already-published college stays
 * published. College admins cannot change status, verification
 * fields, participating, or any intake/review field.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { isSuperAdminEmail } from '../middleware/requireAdmin';
import { dbErrorStatus, serviceUnavailable, uuidSchema } from '../middleware/validate';
import {
  COLLEGE_STATUSES,
  COLLEGE_TYPES,
  IMAGE_CATEGORIES,
  NEARBY_PLACE_TYPES,
  VERIFICATION_LABELS,
  VERIFICATION_STATUSES,
  collegeKey,
  slugify,
  uniqueSlug,
  validateImportRows,
  verificationLabelForStatus,
} from '../lib/collegeImport';
import { safeAdmissionInfo, safeCollegeRows } from './colleges';
import { bucketNotReady, collegeImagesBucket, getStorageBucket } from './reviews';
import {
  APPROVABLE_FROM,
  applyCollegeTransition,
  approveUpdate,
  notifySubmitter,
  stripPrivateCollegeFields,
  writeApprovalEvent,
} from '../lib/collegeApproval';

export const discoveryAdminRouter = Router();
discoveryAdminRouter.use(requireAuth);

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isSuper(req: AuthedRequest): boolean {
  return isSuperAdminEmail(req.user?.email);
}

/** College ids the caller administers via college_admins (empty pre-009). */
async function administeredCollegeIds(sb: Sb, userId: string): Promise<string[]> {
  try {
    const { data, error } = await sb.from('college_admins').select('college_id').eq('user_id', userId);
    if (error) return [];
    return ((data ?? []) as Row[]).map((r) => r.college_id as string);
  } catch {
    return [];
  }
}

/**
 * Gate for college-scoped routes. Sends 400/403 and returns false when the
 * caller may not touch this college (super admin, or college_admins row).
 */
async function assertCollegeAccess(
  sb: Sb,
  req: AuthedRequest,
  res: Response,
  collegeId: string,
): Promise<boolean> {
  if (!uuidSchema.safeParse(collegeId).success) {
    res.status(400).json({ error: 'Invalid college id' });
    return false;
  }
  if (isSuper(req) && (process.env.SUPER_ADMIN_REQUIRE_MFA !== 'true' || req.user?.aal === 'aal2')) return true;
  const mine = await administeredCollegeIds(sb, req.user!.id);
  if (!mine.includes(collegeId)) {
    res.status(403).json({ error: 'College admin access required for this college' });
    return false;
  }
  return true;
}

function requireSuper(req: AuthedRequest, res: Response): boolean {
  if (!isSuper(req)) {
    res.status(403).json({ error: 'Super admin access required' });
    return false;
  }
  // Same optional MFA gate as requireSuperAdmin (021): when enabled, a
  // super admin session must be MFA-verified (aal2) on these routes too.
  if (process.env.SUPER_ADMIN_REQUIRE_MFA === 'true' && req.user?.aal !== 'aal2') {
    res.status(403).json({
      error: 'Multi-factor authentication required for super admin access',
      code: 'mfa_required',
    });
    return false;
  }
  return true;
}

/** Best-effort audit row; a failed audit write never fails the action. */
async function writeAudit(
  sb: Sb,
  req: AuthedRequest,
  action: string,
  entityType: string,
  entityId: string | null,
  metadata: Row = {},
): Promise<void> {
  try {
    await sb.from('audit_logs').insert({
      user_id: req.user?.id ?? null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      metadata,
    });
  } catch {
    // Audit is append-only bookkeeping; never break the admin action.
  }
}

async function loadCollege(sb: Sb, collegeId: string): Promise<Row | null> {
  const { data, error } = await sb.from('colleges').select('*').eq('id', collegeId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** All colleges' id/name/city/slug for dedupe + slug allocation. */
async function collegeIndex(sb: Sb): Promise<Row[]> {
  const { data, error } = await sb.from('colleges').select('id, name, city, slug');
  if (error) throw error;
  return (data ?? []) as Row[];
}

// ---------------------------------------------------------------------------
// College field whitelist + validation
// ---------------------------------------------------------------------------

const nullableString = (max: number) => z.string().trim().max(max).optional().nullable();

const collegeFieldsSchema = z.object({
  name: z.string().trim().min(1).max(300).optional(),
  slug: z.string().trim().min(1).max(200).optional(),
  type: z.enum(COLLEGE_TYPES).optional(),
  state: z.string().trim().min(1).max(100).optional(),
  city: z.string().trim().min(1).max(100).optional(),
  district: nullableString(100),
  university_id: z.string().uuid().optional().nullable(),
  address: nullableString(1000),
  website: nullableString(500),
  email: nullableString(200),
  phone: nullableString(50),
  established_year: z.number().int().min(1800).max(2100).optional().nullable(),
  affiliation: nullableString(300),
  nirf_rank: z.number().int().positive().optional().nullable(),
  naac_grade: nullableString(20),
  description: nullableString(10000),
  logo_url: nullableString(2000),
  cover_url: nullableString(2000),
  hostel_available: z.boolean().optional(),
  participating: z.boolean().optional(),
  verification_status: z.enum(VERIFICATION_STATUSES).optional(),
  source_url: nullableString(2000),
  academic_year: nullableString(20),
  stream: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  ugc_recognized: z.boolean().optional().nullable(),
  aicte_approved: z.boolean().optional().nullable(),
  status: z.enum(COLLEGE_STATUSES).optional(),
  verification_label: z.enum(VERIFICATION_LABELS).optional().nullable(),
  source_name: nullableString(200),
  verified_at: nullableString(100),
  verified_by: nullableString(200),
  about_history: nullableString(20000),
  about_vision: nullableString(20000),
  about_mission: nullableString(20000),
  about_philosophy: nullableString(20000),
  about_achievements: nullableString(20000),
  about_milestones: nullableString(20000),
  campus_overview: nullableString(20000),
  academic_environment: nullableString(20000),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  map_url: nullableString(2000),
  admission_email: nullableString(200),
  admission_phone: nullableString(50),
});

type CollegeFields = z.infer<typeof collegeFieldsSchema>;

/** Parse a college body; sends 400 and returns null on invalid input. */
function parseCollegeBody(req: AuthedRequest, res: Response): CollegeFields | null {
  const parsed = collegeFieldsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid college fields' });
    return null;
  }
  // Drop undefined keys so PATCH only touches supplied fields. Unknown
  // keys are stripped by zod (whitelist).
  return Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as CollegeFields;
}

/**
 * Create a college from validated fields with slug allocation + name/city
 * dedupe. `extra` carries workflow columns (status, intake_channel,
 * submitted_by/at, approved_by/at) decided by the caller — never taken
 * from the request body directly. Returns { college } or { conflict }.
 */
async function createCollege(
  sb: Sb,
  fields: CollegeFields,
  extra: Row = {},
): Promise<{ college: Row } | { conflict: true }> {
  const existing = await collegeIndex(sb);
  const key = collegeKey(fields.name, fields.city);
  if (existing.some((c) => collegeKey(c.name, c.city) === key)) return { conflict: true };
  const takenSlugs = new Set(existing.map((c) => c.slug as string));
  const slug = uniqueSlug(
    slugify(fields.slug ?? `${fields.name ?? ''} ${fields.city ?? ''}`),
    takenSlugs,
  );
  const { status: _ignoredStatus, ...rest } = fields;
  const insertRow: Row = {
    ...rest,
    slug,
    status: 'draft',
    verification_label: fields.verification_label ?? 'pending_verification',
    ...extra,
  };
  const { data, error } = await sb.from('colleges').insert(insertRow).select().single();
  if (error) throw error;
  return { college: data as Row };
}

/**
 * Intake/review fields (submission documents, submitter, review reason…)
 * are super-admin/owner only: strip them from college-admin responses.
 */
function sanitizeCollegeForCaller(req: AuthedRequest, row: Row): Row {
  return isSuper(req) ? row : stripPrivateCollegeFields(row);
}

// ---------------------------------------------------------------------------
// GET /me — caller scope
// ---------------------------------------------------------------------------
discoveryAdminRouter.get('/me', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const superAdmin = isSuper(req);
  const collegeIds = superAdmin ? [] : await administeredCollegeIds(sb, req.user!.id);
  res.json({
    isSuperAdmin: superAdmin,
    is_super_admin: superAdmin,
    collegeIds,
    college_ids: collegeIds,
    user: { id: req.user!.id, email: req.user!.email ?? null },
  });
});

// ---------------------------------------------------------------------------
// College CRUD
// ---------------------------------------------------------------------------

/** Admin list: super sees all, college admin sees own. ?status=&q= filters. */
discoveryAdminRouter.get('/colleges', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    let query = sb.from('colleges').select('*').order('name', { ascending: true });
    if (!isSuper(req)) {
      const mine = await administeredCollegeIds(sb, req.user!.id);
      if (mine.length === 0) {
        res.json({ data: [], total: 0 });
        return;
      }
      query = query.in('id', mine);
    }
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    if (status && (COLLEGE_STATUSES as readonly string[]).includes(status)) {
      query = query.eq('status', status);
    }
    const { data, error } = await query;
    if (error) throw error;
    let rows = (data ?? []) as Row[];
    const qParam = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    if (qParam) {
      rows = rows.filter(
        (c) =>
          String(c.name ?? '').toLowerCase().includes(qParam) ||
          String(c.city ?? '').toLowerCase().includes(qParam),
      );
    }
    res.json({ data: rows.map((r) => sanitizeCollegeForCaller(req, r)), total: rows.length });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch colleges' });
  }
});

/**
 * Create a college (super admin only). Default: draft, intake_channel
 * admin_manual. Publishing at create time requires the explicit
 * approve_and_publish=true ("Approve and Publish") — recorded in the
 * approval history and audit log. A bare status='published' is rejected
 * so publication is always that explicit, recorded decision.
 * status='pending_review' submits the new college to the review queue.
 */
discoveryAdminRouter.post('/colleges', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  if (!requireSuper(req, res)) return;
  const fields = parseCollegeBody(req, res);
  if (!fields) return;
  if (!fields.name || !fields.type || !fields.state || !fields.city) {
    res.status(400).json({ error: 'name, type, state and city are required' });
    return;
  }
  const approveAndPublish = (req.body as Row | undefined)?.approve_and_publish === true;
  if (fields.status === 'published' && !approveAndPublish) {
    res.status(400).json({
      error: 'Use approve_and_publish: true to approve and publish a new college; status cannot be set to published directly',
    });
    return;
  }
  if (
    fields.status !== undefined &&
    !['draft', 'pending_review', 'published'].includes(fields.status)
  ) {
    res.status(400).json({ error: `A new college cannot be created with status ${fields.status}` });
    return;
  }
  if (approveAndPublish && fields.status !== undefined && fields.status !== 'published') {
    res.status(400).json({ error: 'approve_and_publish conflicts with the requested status' });
    return;
  }
  const now = new Date().toISOString();
  const status = approveAndPublish ? 'published' : (fields.status ?? 'draft');
  try {
    const result = await createCollege(sb, fields, {
      status,
      intake_channel: 'admin_manual',
      submitted_by: req.user!.id,
      submitted_at: now,
      ...(approveAndPublish ? approveUpdate(req.user!.id) : {}),
    });
    if ('conflict' in result) {
      res.status(409).json({ error: 'A college with this name already exists in this city' });
      return;
    }
    await writeApprovalEvent(sb, {
      collegeId: result.college.id as string,
      actorId: req.user!.id,
      action: approveAndPublish ? 'approved' : status === 'pending_review' ? 'submitted' : 'created',
      fromStatus: null,
      toStatus: status,
      metadata: { via: 'admin_create', approve_and_publish: approveAndPublish },
    });
    await writeAudit(sb, req, 'discovery.college.create', 'college', result.college.id as string, {
      name: fields.name,
      status: result.college.status,
      approve_and_publish: approveAndPublish,
    });
    res.status(201).json(result.college);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to create college' });
  }
});

/**
 * Update whitelisted college fields. Authority (016): PATCH never
 * changes listing status for anyone — status moves only through the
 * approval workflow endpoints. College admins additionally cannot
 * change participating or the verification fields; intake/review fields
 * (intake_channel, submitted_by, approved_by, review_reason,
 * submission_documents, …) are not in the whitelist at all. A super
 * admin setting verification_status='rejected' on a published college
 * suspends the listing in the same update, so a rejected college never
 * stays public through this path either.
 */
discoveryAdminRouter.patch('/colleges/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const collegeId = req.params.id;
  try {
    if (!(await assertCollegeAccess(sb, req, res, collegeId))) return;
    const fields = parseCollegeBody(req, res);
    if (!fields) return;
    const current = await loadCollege(sb, collegeId);
    if (!current) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    if (fields.status !== undefined) {
      if (fields.status !== current.status) {
        res.status(400).json({
          error:
            'Listing status cannot be changed here. Use the approval workflow: ' +
            'POST /api/admin/review-queue/:collegeId/approve|reject|request-info|suspend|reinstate ' +
            'or the super-admin publish/unpublish/archive endpoints.',
        });
        return;
      }
      delete fields.status;
    }
    if (!isSuper(req)) {
      if (
        fields.participating !== undefined &&
        fields.participating !== (current.participating === true)
      ) {
        res.status(403).json({ error: 'Only a super admin can change participating' });
        return;
      }
      if (
        fields.verification_status !== undefined &&
        fields.verification_status !== current.verification_status
      ) {
        res.status(403).json({ error: 'Only a super admin can change verification_status' });
        return;
      }
      if (
        fields.verification_label !== undefined &&
        fields.verification_label !== (current.verification_label ?? null)
      ) {
        res.status(403).json({ error: 'Only a super admin can change verification_label' });
        return;
      }
    }
    if (fields.slug && fields.slug !== current.slug) {
      const existing = await collegeIndex(sb);
      if (existing.some((c) => c.id !== collegeId && c.slug === fields.slug)) {
        res.status(409).json({ error: 'Slug already in use' });
        return;
      }
    }
    if (Object.keys(fields).length === 0) {
      res.json(sanitizeCollegeForCaller(req, current));
      return;
    }
    const suspendForVerification =
      fields.verification_status === 'rejected' && current.status === 'published';
    const update: Row = { ...fields };
    if (fields.verification_status !== undefined && fields.verification_label === undefined) {
      update.verification_label = verificationLabelForStatus(fields.verification_status);
      if (fields.verification_status === 'officially_verified') {
        update.verified_at = new Date().toISOString();
        update.verified_by = req.user!.id;
      }
    }
    if (suspendForVerification) {
      update.status = 'suspended';
      update.review_reason = 'Data verification was rejected';
    }
    const { data, error } = await sb
      .from('colleges')
      .update(update)
      .eq('id', collegeId)
      .select()
      .single();
    if (error) throw error;
    if (suspendForVerification) {
      await writeApprovalEvent(sb, {
        collegeId,
        actorId: req.user!.id,
        action: 'suspended',
        fromStatus: 'published',
        toStatus: 'suspended',
        reason: 'Data verification was rejected',
        metadata: { via: 'verification_rejected' },
      });
      await notifySubmitter(
        sb,
        data as Row,
        'College listing suspended',
        `"${String(current.name ?? 'Your college')}" was suspended because its data verification was rejected.`,
      );
    }
    await writeAudit(sb, req, 'discovery.college.update', 'college', collegeId, {
      fields: Object.keys(fields),
    });
    res.json(sanitizeCollegeForCaller(req, data as Row));
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update college' });
  }
});

/**
 * Status transitions (016): super-admin only, routed through the
 * approval history. publish = approve (only from pending_review /
 * info_requested / draft; already-published is idempotent). unpublish
 * returns a published / pending / info-requested college to draft.
 * archive works from any non-archived status. Rejected/suspended
 * colleges must be reinstated to pending_review and re-approved —
 * publish refuses them so there is no shortcut around review.
 */
const STATUS_TRANSITIONS: Record<
  string,
  { toStatus: string; action: string; from: string[]; idempotentFrom: string }
> = {
  publish: {
    toStatus: 'published',
    action: 'approved',
    from: [...APPROVABLE_FROM] as string[],
    idempotentFrom: 'published',
  },
  unpublish: {
    toStatus: 'draft',
    action: 'unpublished',
    from: ['published', 'pending_review', 'info_requested'],
    idempotentFrom: 'draft',
  },
  archive: {
    toStatus: 'archived',
    action: 'archived',
    from: ['draft', 'pending_review', 'published', 'info_requested', 'rejected', 'suspended'],
    idempotentFrom: 'archived',
  },
};

for (const [endpoint, transition] of Object.entries(STATUS_TRANSITIONS)) {
  discoveryAdminRouter.post(`/colleges/:id/${endpoint}`, async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    if (!requireSuper(req, res)) return;
    const collegeId = req.params.id;
    if (!uuidSchema.safeParse(collegeId).success) {
      res.status(400).json({ error: 'Invalid college id' });
      return;
    }
    try {
      const current = await loadCollege(sb, collegeId);
      if (!current) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      if (current.status === transition.idempotentFrom) {
        res.json(current);
        return;
      }
      if (!transition.from.includes(String(current.status))) {
        res.status(409).json({
          error: `Cannot ${endpoint} a college with status ${String(current.status)}` +
            (endpoint === 'publish'
              ? '; reinstate it to pending_review and approve it through the review queue'
              : ''),
        });
        return;
      }
      const updated = await applyCollegeTransition(sb, {
        college: current,
        actorId: req.user!.id,
        toStatus: transition.toStatus,
        action: transition.action,
        extraUpdate: endpoint === 'publish' ? approveUpdate(req.user!.id) : {},
        metadata: { via: `discovery_${endpoint}` },
        auditAction: `discovery.college.${endpoint}`,
      });
      if (endpoint === 'publish') {
        await notifySubmitter(
          sb,
          updated,
          'College approved and published',
          `"${String(current.name ?? 'Your college')}" was approved and is now publicly listed on College360.`,
        );
      }
      res.json(updated);
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: `Failed to ${endpoint} college` });
    }
  });
}

/** Hard delete (super admin only). Frontend should prefer archive. */
discoveryAdminRouter.delete('/colleges/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  if (!requireSuper(req, res)) return;
  const collegeId = req.params.id;
  if (!uuidSchema.safeParse(collegeId).success) {
    res.status(400).json({ error: 'Invalid college id' });
    return;
  }
  try {
    const current = await loadCollege(sb, collegeId);
    if (!current) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const { error } = await sb.from('colleges').delete().eq('id', collegeId);
    if (error) throw error;
    await writeAudit(sb, req, 'discovery.college.delete', 'college', collegeId, {
      name: current.name,
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to delete college' });
  }
});

/** Full admin profile — every section, even for unpublished colleges. */
// Both /colleges/:id and /colleges/:id/full return the full admin profile.
for (const fullPath of ['/colleges/:id/full', '/colleges/:id']) {
discoveryAdminRouter.get(fullPath, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const collegeId = req.params.id;
  try {
    if (!(await assertCollegeAccess(sb, req, res, collegeId))) return;
    const college = await loadCollege(sb, collegeId);
    if (!college) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const [
      images, fees, placements, facilities, faculty, rankings, accreditations,
      links, nearby, documents, verification, courses, courseFees,
      placementReports, recruiters, admissionInfo,
    ] = await Promise.all([
      safeCollegeRows(sb, 'college_images', collegeId),
      safeCollegeRows(sb, 'college_fees', collegeId),
      safeCollegeRows(sb, 'college_placements', collegeId),
      safeCollegeRows(sb, 'college_facilities', collegeId),
      safeCollegeRows(sb, 'college_faculty', collegeId),
      safeCollegeRows(sb, 'college_rankings', collegeId),
      safeCollegeRows(sb, 'college_accreditations', collegeId),
      safeCollegeRows(sb, 'college_links', collegeId),
      safeCollegeRows(sb, 'college_nearby', collegeId),
      safeCollegeRows(sb, 'college_documents', collegeId),
      safeCollegeRows(sb, 'college_verification', collegeId),
      safeCollegeRows(sb, 'college_courses', collegeId),
      safeCollegeRows(sb, 'course_fees', collegeId),
      safeCollegeRows(sb, 'placement_reports', collegeId),
      safeCollegeRows(sb, 'recruiters', collegeId),
      safeAdmissionInfo(sb, collegeId),
    ]);
    // Enrich college_courses rows with catalogue name/degree/category for admin UI.
    try {
      const courseIds = [...new Set(courses.map((r) => r.course_id).filter(Boolean))] as string[];
      if (courseIds.length) {
        const { data: cat } = await sb.from('courses').select('id, name, degree, category').in('id', courseIds);
        const byId = new Map(((cat ?? []) as Row[]).map((c) => [c.id as string, c]));
        for (const r of courses) {
          const c = byId.get(r.course_id as string);
          if (c) { r.course_name = c.name; r.degree = c.degree; r.category = c.category; }
        }
      }
    } catch { /* catalogue lookup is best-effort */ }
    // Intake/review fields are super-admin only (016).
    const visibleCollege = sanitizeCollegeForCaller(req, college);
    res.json({
      college: visibleCollege,
      ...visibleCollege,
      images,
      fees,
      college_fees: fees,
      placements,
      placement_rows: placements,
      admissions: admissionInfo ? [admissionInfo] : [],
      facilities,
      faculty,
      rankings,
      accreditations,
      links,
      nearby,
      documents,
      verification,
      courses,
      course_fees: courseFees,
      placement_reports: placementReports,
      recruiters,
      admission_info: admissionInfo,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch college profile' });
  }
});
}

// ---------------------------------------------------------------------------
// Generic section CRUD (whitelisted columns per section)
// ---------------------------------------------------------------------------

type FieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'any';

interface SectionConfig {
  table: string;
  fields: Record<string, FieldType>;
  /** Fields that must be present (non-null) on create. */
  required?: string[];
  /** Enum checks: field -> allowed values. */
  enums?: Record<string, readonly string[]>;
}

const VERIFICATION_FIELDS: Record<string, FieldType> = {
  verification_status: 'string',
  source_name: 'string',
  source_url: 'string',
  academic_year: 'string',
  verified_at: 'string',
  verified_by: 'string',
};

const SECTIONS: Record<string, SectionConfig> = {
  images: {
    table: 'college_images',
    required: ['category'],
    enums: { category: IMAGE_CATEGORIES, verification_status: VERIFICATION_STATUSES },
    fields: {
      category: 'string', caption: 'string', storage_path: 'string', image_url: 'string',
      is_cover: 'boolean', sort_order: 'number', uploaded_by: 'string', uploaded_at: 'string',
      ...VERIFICATION_FIELDS,
    },
  },
  fees: {
    table: 'college_fees',
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      course_id: 'string', course_name: 'string', academic_year: 'string',
      tuition_fee: 'number', admission_fee: 'number', registration_fee: 'number',
      examination_fee: 'number', hostel_fee: 'number', mess_fee: 'number',
      transport_fee: 'number', other_fee: 'number', total_estimated: 'number',
      verification_status: 'string', source_name: 'string', source_url: 'string',
      verified_at: 'string', verified_by: 'string',
    },
  },
  placements: {
    table: 'college_placements',
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      academic_year: 'string', department: 'string', placement_percentage: 'number',
      highest_package_lpa: 'number', average_package_lpa: 'number',
      median_package_lpa: 'number', lowest_package_lpa: 'number',
      internship_info: 'string', source_document_url: 'string',
      verification_status: 'string', source_name: 'string', source_url: 'string',
      verified_at: 'string', verified_by: 'string',
    },
  },
  facilities: {
    table: 'college_facilities',
    required: ['name'],
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      facility_type: 'string', name: 'string', description: 'string', image_url: 'string',
      is_available: 'boolean', capacity: 'string', details: 'string',
      ...VERIFICATION_FIELDS,
    },
  },
  faculty: {
    table: 'college_faculty',
    required: ['name'],
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      name: 'string', photo_url: 'string', designation: 'string', department: 'string',
      qualification: 'string', specialization: 'string', experience_years: 'number',
      research_interests: 'string', source_url: 'string',
      verification_status: 'string', source_name: 'string', academic_year: 'string',
      verified_at: 'string', verified_by: 'string',
    },
  },
  rankings: {
    table: 'college_rankings',
    required: ['ranking_body'],
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      ranking_body: 'string', rank: 'number', category: 'string', academic_year: 'string',
      source_url: 'string', verification_status: 'string', source_name: 'string',
      verified_at: 'string', verified_by: 'string',
    },
  },
  accreditations: {
    table: 'college_accreditations',
    required: ['body'],
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      body: 'string', grade: 'string', status: 'string', valid_until: 'string',
      source_url: 'string', ...VERIFICATION_FIELDS,
    },
  },
  links: {
    table: 'college_links',
    required: ['url'],
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      link_type: 'string', label: 'string', url: 'string', sort_order: 'number',
      ...VERIFICATION_FIELDS,
    },
  },
  nearby: {
    table: 'college_nearby',
    required: ['name'],
    enums: { place_type: NEARBY_PLACE_TYPES, verification_status: VERIFICATION_STATUSES },
    fields: {
      place_type: 'string', name: 'string', distance_km: 'number', address: 'string',
      map_url: 'string', ...VERIFICATION_FIELDS,
    },
  },
  documents: {
    table: 'college_documents',
    required: ['title'],
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      title: 'string', document_type: 'string', url: 'string', storage_path: 'string',
      ...VERIFICATION_FIELDS,
    },
  },
  verification: {
    table: 'college_verification',
    required: ['section'],
    enums: { status: VERIFICATION_LABELS },
    fields: {
      section: 'string', status: 'string', source_name: 'string', source_url: 'string',
      verified_at: 'string', verified_by: 'string', academic_year: 'string', notes: 'string',
    },
  },
  courses: {
    table: 'college_courses',
    required: ['course_id'],
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      course_id: 'string', specialization_id: 'string', specialization: 'string',
      fees_annual: 'number', intake: 'number', duration_years: 'number',
      eligibility: 'string', admission_process: 'string', entrance_exam: 'string',
      official_url: 'string', verification_status: 'string', source_url: 'string',
      academic_year: 'string', last_updated: 'string',
    },
  },
  admissions: {
    table: 'admission_information',
    enums: { verification_status: VERIFICATION_STATUSES },
    fields: {
      application_fee: 'number', admission_process: 'string', eligibility: 'string',
      documents_required: 'array', counselling_info: 'string',
      application_deadline: 'string', application_url: 'string',
      opening_date: 'string', closing_date: 'string', deadlines: 'any',
      admission_contact_name: 'string', admission_contact_email: 'string',
      admission_contact_phone: 'string', academic_year: 'string',
      verification_status: 'string', source_url: 'string', source_name: 'string',
      verified_at: 'string', verified_by: 'string',
    },
  },
};

/**
 * Whitelist + type-check a section payload. Unknown keys are stripped
 * (never stored); wrong types / bad enum values are a 400. Returns null
 * when a response has been sent.
 */
function pickSectionFields(
  config: SectionConfig,
  body: unknown,
  res: Response,
  forCreate: boolean,
): Row | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Request body must be an object' });
    return null;
  }
  const raw = { ...(body as Row) };
  // Alias: required_documents -> documents_required (007 column name).
  if (raw.documents_required === undefined && raw.required_documents !== undefined) {
    raw.documents_required = raw.required_documents;
  }
  if (typeof raw.documents_required === 'string') {
    raw.documents_required = raw.documents_required.split(/[,\n]/).map((v) => v.trim()).filter(Boolean);
  }
  if (raw.fees_annual === undefined && raw.annual_fees !== undefined) raw.fees_annual = raw.annual_fees;
  const out: Row = {};
  for (const [field, type] of Object.entries(config.fields)) {
    const value = raw[field];
    if (value === undefined) continue;
    if (value !== null) {
      const ok =
        type === 'any' ||
        (type === 'string' && typeof value === 'string') ||
        (type === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
        (type === 'boolean' && typeof value === 'boolean') ||
        (type === 'array' && Array.isArray(value)) ||
        (type === 'object' && typeof value === 'object' && !Array.isArray(value));
      if (!ok) {
        res.status(400).json({ error: `${field} must be a ${type}` });
        return null;
      }
      const allowed = config.enums?.[field];
      if (allowed && typeof value === 'string' && !allowed.includes(value)) {
        res.status(400).json({ error: `${field} must be one of ${allowed.join(', ')}` });
        return null;
      }
    }
    out[field] = value;
  }
  if (forCreate) {
    for (const field of config.required ?? []) {
      if (out[field] === undefined || out[field] === null || out[field] === '') {
        res.status(400).json({ error: `${field} is required` });
        return null;
      }
    }
  }
  return out;
}


/** Resolve course_name/degree/category to a courses catalogue row (create if absent). */
async function resolveCourseBody(sb: Sb, body: unknown): Promise<unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const raw = { ...(body as Row) };
  if (raw.course_id || typeof raw.course_name !== 'string' || !raw.course_name.trim()) return raw;
  const name = raw.course_name.trim();
  const { data: existing } = await sb.from('courses').select('id, name').ilike('name', name).limit(1);
  let id = ((existing ?? []) as Row[])[0]?.id as string | undefined;
  if (!id) {
    const { data, error } = await sb.from('courses').insert({
      name,
      degree: typeof raw.degree === 'string' ? raw.degree : null,
      category: typeof raw.category === 'string' ? raw.category : 'Engineering',
      duration_years: typeof raw.duration_years === 'number' ? raw.duration_years : null,
      eligibility: typeof raw.eligibility === 'string' ? raw.eligibility : null,
    }).select().single();
    if (error) throw error;
    id = (data as Row).id as string;
  }
  raw.course_id = id;
  return raw;
}

/** Resolve :section or send 404. */
function sectionConfig(req: AuthedRequest, res: Response): { name: string; config: SectionConfig } | null {
  const name = req.params.section;
  const config = SECTIONS[name];
  if (!config) {
    res.status(404).json({ error: `Unknown section "${name}"` });
    return null;
  }
  return { name, config };
}

/** Insert one section row for a college (admissions upserts by college). */
async function insertSectionRow(
  sb: Sb,
  sectionName: string,
  config: SectionConfig,
  collegeId: string,
  fields: Row,
): Promise<Row> {
  if (sectionName === 'admissions') {
    const { data, error } = await sb
      .from(config.table)
      .upsert({ college_id: collegeId, ...fields }, { onConflict: 'college_id' })
      .select()
      .single();
    if (error) throw error;
    return data as Row;
  }
  const { data, error } = await sb
    .from(config.table)
    .insert({ college_id: collegeId, ...fields })
    .select()
    .single();
  if (error) throw error;
  return data as Row;
}

discoveryAdminRouter.get('/colleges/:id/:section', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const resolved = sectionConfig(req, res);
  if (!resolved) return;
  try {
    if (!(await assertCollegeAccess(sb, req, res, req.params.id))) return;
    const rows = await safeCollegeRows(sb, resolved.config.table, req.params.id);
    res.json({ data: rows, total: rows.length });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch section' });
  }
});

discoveryAdminRouter.post('/colleges/:id/:section', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const resolved = sectionConfig(req, res);
  if (!resolved) return;
  const collegeId = req.params.id;
  try {
    if (!(await assertCollegeAccess(sb, req, res, collegeId))) return;
    const college = await loadCollege(sb, collegeId);
    if (!college) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const fields = pickSectionFields(resolved.config, resolved.name === 'courses' ? await resolveCourseBody(sb, req.body) : req.body, res, true);
    if (!fields) return;
    const row = await insertSectionRow(sb, resolved.name, resolved.config, collegeId, fields);
    await writeAudit(sb, req, `discovery.section.${resolved.name}.create`, resolved.config.table, row.id as string, {
      college_id: collegeId,
    });
    res.status(201).json(row);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to create section item' });
  }
});

/** Load a section item and verify it belongs to the college (else 404). */
async function loadSectionItem(
  sb: Sb,
  config: SectionConfig,
  collegeId: string,
  itemId: string,
  res: Response,
): Promise<Row | null> {
  if (!uuidSchema.safeParse(itemId).success) {
    res.status(400).json({ error: 'Invalid item id' });
    return null;
  }
  const { data, error } = await sb.from(config.table).select('*').eq('id', itemId).maybeSingle();
  if (error) throw error;
  const row = (data as Row | null) ?? null;
  if (!row || row.college_id !== collegeId) {
    res.status(404).json({ error: 'Section item not found for this college' });
    return null;
  }
  return row;
}

discoveryAdminRouter.patch(
  '/colleges/:id/:section/:itemId',
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const resolved = sectionConfig(req, res);
    if (!resolved) return;
    const collegeId = req.params.id;
    try {
      if (!(await assertCollegeAccess(sb, req, res, collegeId))) return;
      const existing = await loadSectionItem(sb, resolved.config, collegeId, req.params.itemId, res);
      if (!existing) return;
      const fields = pickSectionFields(resolved.config, req.body, res, false);
      if (!fields) return;
      if (Object.keys(fields).length === 0) {
        res.json(existing);
        return;
      }
      const { data, error } = await sb
        .from(resolved.config.table)
        .update(fields)
        .eq('id', req.params.itemId)
        .eq('college_id', collegeId)
        .select()
        .single();
      if (error) throw error;
      await writeAudit(sb, req, `discovery.section.${resolved.name}.update`, resolved.config.table, req.params.itemId, {
        college_id: collegeId,
        fields: Object.keys(fields),
      });
      res.json(data);
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update section item' });
    }
  },
);

discoveryAdminRouter.delete(
  '/colleges/:id/:section/:itemId',
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const resolved = sectionConfig(req, res);
    if (!resolved) return;
    const collegeId = req.params.id;
    try {
      if (!(await assertCollegeAccess(sb, req, res, collegeId))) return;
      const existing = await loadSectionItem(sb, resolved.config, collegeId, req.params.itemId, res);
      if (!existing) return;
      const { error } = await sb
        .from(resolved.config.table)
        .delete()
        .eq('id', req.params.itemId)
        .eq('college_id', collegeId);
      if (error) throw error;
      await writeAudit(sb, req, `discovery.section.${resolved.name}.delete`, resolved.config.table, req.params.itemId, {
        college_id: collegeId,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to delete section item' });
    }
  },
);

// ---------------------------------------------------------------------------
// Image uploads — signed URL + confirm (bucket college-images, <=10 MB)
// Gallery paths: <collegeId>/<category>/...; faculty photos reuse the same
// flow with purpose='faculty' and path <collegeId>/faculty/... (confirm
// then just returns the path/URL for the faculty row's photo_url).
// ---------------------------------------------------------------------------
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const IMAGE_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const imageUploadBodySchema = z
  .object({
    file_name: z.string().trim().min(1).max(255).optional(),
    fileName: z.string().trim().min(1).max(255).optional(),
    mime_type: z.string().trim().min(1).max(100).optional(),
    mimeType: z.string().trim().min(1).max(100).optional(),
    file_size: z.number().int().positive().optional(),
    fileSize: z.number().int().positive().optional(),
    size: z.number().int().positive().optional(),
    category: z.enum(IMAGE_CATEGORIES).optional(),
    purpose: z.enum(['gallery', 'faculty', 'brand']).optional(),
  })
  .transform((v) => ({
    file_name: v.file_name ?? v.fileName ?? 'image',
    mime_type: v.mime_type ?? v.mimeType ?? '',
    file_size: v.file_size ?? v.fileSize ?? v.size ?? 0,
    category: v.category,
    purpose: v.purpose ?? 'gallery',
  }));

discoveryAdminRouter.post(
  '/colleges/:id/images/request-upload',
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const collegeId = req.params.id;
    const parsed = imageUploadBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid upload request' });
      return;
    }
    const body = parsed.data;
    const ext = IMAGE_MIME_TO_EXT[body.mime_type];
    if (!ext) {
      res.status(400).json({ error: 'Only JPEG, PNG and WebP images are accepted' });
      return;
    }
    if (!body.file_size || body.file_size > MAX_IMAGE_BYTES) {
      res.status(400).json({ error: 'Images must be 10 MB or smaller' });
      return;
    }
    if (body.purpose === 'gallery' && !body.category) {
      res.status(400).json({ error: 'category is required for gallery uploads' });
      return;
    }
    try {
      if (!(await assertCollegeAccess(sb, req, res, collegeId))) return;
      const college = await loadCollege(sb, collegeId);
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      const bucket = getStorageBucket(sb, collegeImagesBucket());
      if (!bucket) {
        bucketNotReady(res);
        return;
      }
      const folder = body.purpose === 'faculty' || body.purpose === 'brand' ? body.purpose : (body.category as string);
      const path = `${collegeId}/${folder}/${crypto.randomUUID()}.${ext}`;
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
        category: body.category ?? null,
        purpose: body.purpose,
      });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to prepare image upload' });
    }
  },
);

const imageConfirmBodySchema = z.object({
  storage_path: z.string().trim().min(1).max(500).optional(),
  path: z.string().trim().min(1).max(500).optional(),
  category: z.enum(IMAGE_CATEGORIES).optional(),
  purpose: z.enum(['gallery', 'faculty', 'brand']).optional(),
  caption: z.string().trim().max(500).optional().nullable(),
  image_url: z.string().trim().max(2000).optional().nullable(),
  is_cover: z.boolean().optional(),
  sort_order: z.number().int().optional(),
});

discoveryAdminRouter.post(
  '/colleges/:id/images/confirm',
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const collegeId = req.params.id;
    const parsed = imageConfirmBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid confirm request' });
      return;
    }
    const body = parsed.data;
    const storagePath = body.storage_path ?? body.path;
    if (!storagePath) {
      res.status(400).json({ error: 'storage_path is required' });
      return;
    }
    if (!storagePath.startsWith(`${collegeId}/`)) {
      res.status(400).json({ error: 'Invalid upload path for this college' });
      return;
    }
    try {
      if (!(await assertCollegeAccess(sb, req, res, collegeId))) return;
      let imageUrl = body.image_url ?? null;
      if (!imageUrl) {
        const bucket = getStorageBucket(sb, collegeImagesBucket());
        try {
          imageUrl = bucket?.getPublicUrl?.(storagePath).data.publicUrl ?? null;
        } catch {
          imageUrl = null;
        }
      }
      if (body.purpose === 'faculty' || body.purpose === 'brand') {
        // Faculty photo: no gallery row — caller stores image_url on the
        // faculty record.
        res.json({ storage_path: storagePath, image_url: imageUrl, purpose: body.purpose });
        return;
      }
      if (!body.category) {
        res.status(400).json({ error: 'category is required' });
        return;
      }
      const { data, error } = await sb
        .from('college_images')
        .insert({
          college_id: collegeId,
          category: body.category,
          caption: body.caption ?? null,
          storage_path: storagePath,
          image_url: imageUrl,
          is_cover: body.is_cover ?? false,
          sort_order: body.sort_order ?? 0,
          uploaded_by: req.user!.id,
        })
        .select()
        .single();
      if (error) throw error;
      await writeAudit(sb, req, 'discovery.section.images.create', 'college_images', (data as Row).id as string, {
        college_id: collegeId,
        category: body.category,
      });
      res.status(201).json(data);
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to save image' });
    }
  },
);

// ---------------------------------------------------------------------------
// Drafts — multi-step college form state (own drafts, or super admin)
// form_data shape: { college: {...fields}, sections: { fees: [...], ... } }
// ('basic' is accepted as an alias for 'college'; section arrays may also
// sit at the top level of form_data.)
// ---------------------------------------------------------------------------
const draftBodySchema = z.object({
  title: z.string().trim().max(300).optional().nullable(),
  form_data: z.record(z.string(), z.unknown()).optional(),
  current_step: z.number().int().min(1).max(50).optional(),
  college_id: z.string().uuid().optional().nullable(),
  status: z.enum(['draft', 'archived']).optional(),
});

async function loadDraft(sb: Sb, draftId: string): Promise<Row | null> {
  const { data, error } = await sb.from('college_drafts').select('*').eq('id', draftId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** Own draft or super admin; sends 400/403/404 and returns null otherwise. */
async function assertDraftAccess(
  sb: Sb,
  req: AuthedRequest,
  res: Response,
  draftId: string,
): Promise<Row | null> {
  if (!uuidSchema.safeParse(draftId).success) {
    res.status(400).json({ error: 'Invalid draft id' });
    return null;
  }
  const draft = await loadDraft(sb, draftId);
  if (!draft) {
    res.status(404).json({ error: 'Draft not found' });
    return null;
  }
  if (!isSuper(req) && draft.created_by !== req.user!.id) {
    res.status(403).json({ error: 'This draft belongs to another admin' });
    return null;
  }
  return draft;
}

discoveryAdminRouter.get('/drafts', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    let query = sb.from('college_drafts').select('*').order('updated_at', { ascending: false });
    if (!isSuper(req)) query = query.eq('created_by', req.user!.id);
    const { data, error } = await query;
    if (error) throw error;
    res.json({ data: data ?? [], total: (data ?? []).length });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch drafts' });
  }
});

discoveryAdminRouter.post('/drafts', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const parsed = draftBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid draft' });
    return;
  }
  try {
    if (parsed.data.college_id) {
      if (!(await assertCollegeAccess(sb, req, res, parsed.data.college_id))) return;
    }
    const { data, error } = await sb
      .from('college_drafts')
      .insert({
        created_by: req.user!.id,
        college_id: parsed.data.college_id ?? null,
        title: parsed.data.title ?? null,
        current_step: parsed.data.current_step ?? 1,
        form_data: parsed.data.form_data ?? {},
        status: 'draft',
      })
      .select()
      .single();
    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to create draft' });
  }
});

discoveryAdminRouter.get('/drafts/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const draft = await assertDraftAccess(sb, req, res, req.params.id);
    if (!draft) return;
    res.json(draft);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch draft' });
  }
});

for (const draftUpdateMethod of ['put', 'patch'] as const) {
discoveryAdminRouter[draftUpdateMethod]('/drafts/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const parsed = draftBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid draft' });
    return;
  }
  try {
    const draft = await assertDraftAccess(sb, req, res, req.params.id);
    if (!draft) return;
    if (parsed.data.college_id) {
      if (!(await assertCollegeAccess(sb, req, res, parsed.data.college_id))) return;
    }
    const patch: Row = {};
    for (const key of ['title', 'form_data', 'current_step', 'college_id', 'status'] as const) {
      if (parsed.data[key] !== undefined) patch[key] = parsed.data[key];
    }
    if (Object.keys(patch).length === 0) {
      res.json(draft);
      return;
    }
    const { data, error } = await sb
      .from('college_drafts')
      .update(patch)
      .eq('id', req.params.id)
      .select()
      .single();
    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update draft' });
  }
});
}

discoveryAdminRouter.delete('/drafts/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const draft = await assertDraftAccess(sb, req, res, req.params.id);
    if (!draft) return;
    const { error } = await sb.from('college_drafts').delete().eq('id', req.params.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to delete draft' });
  }
});

/**
 * Publish a draft: create (super admin) or update (own college) the
 * college from form_data.college/basic, insert section arrays, mark the
 * draft published.
 *
 * Approval rules (016): a SUPER admin draft-publish is an explicit
 * approve-and-publish (event 'approved', via draft_publish), or
 * 'archived' when the form says so. A college admin can never force a
 * college public: if it is already published it stays published (edits
 * to a live listing), otherwise the draft publish submits it for
 * super-admin review (status pending_review, event 'submitted') —
 * including from rejected/suspended/info_requested, which re-enters
 * review rather than republishing. College admins also cannot change
 * participating or verification fields through a draft.
 */
discoveryAdminRouter.post('/drafts/:id/publish', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const draft = await assertDraftAccess(sb, req, res, req.params.id);
    if (!draft) return;
    const formData = (draft.form_data ?? {}) as Row;
    const collegeRaw =
      (formData.college as Row | undefined) ??
      (formData.basic as Row | undefined) ??
      formData;
    const parsedFields = collegeFieldsSchema.safeParse(collegeRaw ?? {});
    if (!parsedFields.success) {
      const first = parsedFields.error.issues[0];
      res.status(400).json({
        error: `Draft college fields are invalid: ${first ? `${first.path.join('.')}: ${first.message}` : 'unknown'}`,
      });
      return;
    }
    const fields = Object.fromEntries(
      Object.entries(parsedFields.data).filter(([, v]) => v !== undefined),
    ) as CollegeFields;
    const formStatus = fields.status;
    delete fields.status;
    const superAdmin = isSuper(req);
    const now = new Date().toISOString();

    const targetCollegeId =
      (draft.college_id as string | null) ??
      (typeof collegeRaw?.id === 'string' ? (collegeRaw.id as string) : null);

    let college: Row;
    let submittedForReview = false;
    if (targetCollegeId) {
      if (!(await assertCollegeAccess(sb, req, res, targetCollegeId))) return;
      const current = await loadCollege(sb, targetCollegeId);
      if (!current) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      if (!superAdmin) {
        if (
          fields.participating !== undefined &&
          fields.participating !== (current.participating === true)
        ) {
          delete fields.participating;
        }
        if (
          fields.verification_status !== undefined &&
          fields.verification_status !== current.verification_status
        ) {
          delete fields.verification_status;
        }
        if (
          fields.verification_label !== undefined &&
          fields.verification_label !== (current.verification_label ?? null)
        ) {
          delete fields.verification_label;
        }
      }
      const update: Row = { ...fields };
      let eventAction: string | null = null;
      if (superAdmin) {
        if (formStatus === 'archived') {
          update.status = 'archived';
          eventAction = current.status === 'archived' ? null : 'archived';
        } else {
          update.status = 'published';
          Object.assign(update, approveUpdate(req.user!.id));
          eventAction = current.status === 'published' ? null : 'approved';
        }
      } else if (current.status === 'published') {
        // Edits to an already-approved, live listing stay live.
        update.status = 'published';
      } else {
        // Never force publication: submit (or resubmit) for review.
        update.status = 'pending_review';
        update.review_reason = null;
        update.submitted_at = now;
        if (!current.submitted_by) update.submitted_by = req.user!.id;
        if (!current.intake_channel) update.intake_channel = 'admin_manual';
        eventAction = current.status === 'info_requested' ? 'info_provided' : 'submitted';
        submittedForReview = true;
      }
      const { data, error } = await sb
        .from('colleges')
        .update(update)
        .eq('id', targetCollegeId)
        .select()
        .single();
      if (error) throw error;
      college = data as Row;
      if (eventAction) {
        await writeApprovalEvent(sb, {
          collegeId: targetCollegeId,
          actorId: req.user!.id,
          action: eventAction,
          fromStatus: typeof current.status === 'string' ? current.status : null,
          toStatus: update.status as string,
          metadata: { via: 'draft_publish', draft_id: req.params.id },
        });
        if (eventAction === 'approved') {
          await notifySubmitter(
            sb,
            college,
            'College approved and published',
            `"${String(college.name ?? 'Your college')}" was approved and is now publicly listed on College360.`,
          );
        }
      }
    } else {
      if (!requireSuper(req, res)) return;
      if (!fields.name || !fields.type || !fields.state || !fields.city) {
        res.status(400).json({ error: 'Draft is missing required college fields: name, type, state, city' });
        return;
      }
      const status = formStatus === 'archived' ? 'archived' : 'published';
      const result = await createCollege(sb, fields, {
        status,
        intake_channel: 'admin_manual',
        submitted_by: req.user!.id,
        submitted_at: now,
        ...(status === 'published' ? approveUpdate(req.user!.id) : {}),
      });
      if ('conflict' in result) {
        res.status(409).json({ error: 'A college with this name already exists in this city' });
        return;
      }
      college = result.college;
      await writeApprovalEvent(sb, {
        collegeId: college.id as string,
        actorId: req.user!.id,
        action: status === 'published' ? 'approved' : 'archived',
        fromStatus: null,
        toStatus: status,
        metadata: { via: 'draft_publish', draft_id: req.params.id },
      });
    }
    const collegeId = college.id as string;

    // Section arrays: form_data.sections.<name> or form_data.<name>.
    const sectionsRaw = ((formData.sections as Row | undefined) ?? formData) as Row;
    const sectionResults: Record<string, number> = {};
    const sectionErrors: string[] = [];
    for (const [sectionName, config] of Object.entries(SECTIONS)) {
      const items = sectionsRaw[sectionName];
      if (!Array.isArray(items)) continue;
      let inserted = 0;
      for (const item of items) {
        // Reuse the whitelist; collect errors instead of failing the publish.
        const captured: { status?: number; body?: { error?: string } } = {};
        const fakeRes = {
          status(code: number) {
            captured.status = code;
            return this;
          },
          json(body: { error?: string }) {
            captured.body = body;
            return this;
          },
        } as unknown as Response;
        const picked = pickSectionFields(config, sectionName === 'courses' ? await resolveCourseBody(sb, item) : item, fakeRes, sectionName !== 'admissions');
        if (!picked) {
          sectionErrors.push(`${sectionName}: ${captured.body?.error ?? 'invalid item'}`);
          continue;
        }
        try {
          await insertSectionRow(sb, sectionName, config, collegeId, picked);
          inserted += 1;
        } catch (err) {
          sectionErrors.push(`${sectionName}: ${(err as { message?: string }).message ?? 'insert failed'}`);
        }
      }
      if (inserted > 0) sectionResults[sectionName] = inserted;
    }

    const { data: updatedDraft, error: draftError } = await sb
      .from('college_drafts')
      .update({ status: 'published', college_id: collegeId })
      .eq('id', req.params.id)
      .select()
      .single();
    if (draftError) throw draftError;
    await writeAudit(sb, req, 'discovery.draft.publish', 'college', collegeId, {
      draft_id: req.params.id,
      sections: sectionResults,
      college_status: college.status,
      submitted_for_review: submittedForReview,
    });
    res.json({
      college: sanitizeCollegeForCaller(req, college),
      draft: updatedDraft,
      sections: sectionResults,
      section_errors: sectionErrors,
      // True when a college admin's draft went to the review queue
      // instead of publishing (016 approval gate).
      submitted_for_review: submittedForReview,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to publish draft' });
  }
});

// ---------------------------------------------------------------------------
// Data sources registry (GET: any admin; write: super admin)
// ---------------------------------------------------------------------------
const dataSourceFieldsSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  url: z.string().trim().max(2000).optional().nullable(),
  type: z.string().trim().max(100).optional().nullable(),
  source_type: z.string().trim().max(100).optional().nullable(),
  official_url: z.string().trim().max(2000).optional().nullable(),
  import_method: z.string().trim().max(100).optional().nullable(),
  last_synced_at: z.string().trim().max(100).optional().nullable(),
  academic_year: z.string().trim().max(20).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  description: z.string().trim().max(2000).optional().nullable(),
  is_active: z.boolean().optional(),
});

discoveryAdminRouter.get('/data-sources', async (_req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const { data, error } = await sb.from('data_sources').select('*').order('name', { ascending: true });
    if (error) throw error;
    res.json({ data: data ?? [], total: (data ?? []).length });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch data sources' });
  }
});

discoveryAdminRouter.post('/data-sources', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  if (!requireSuper(req, res)) return;
  const parsed = dataSourceFieldsSchema.safeParse(req.body ?? {});
  if (!parsed.success || !parsed.data.name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  try {
    const { data: existing, error: existingError } = await sb.from('data_sources').select('id, name');
    if (existingError) throw existingError;
    if (
      ((existing ?? []) as Row[]).some(
        (s) => String(s.name).toLowerCase() === parsed.data.name!.toLowerCase(),
      )
    ) {
      res.status(409).json({ error: 'A data source with this name already exists' });
      return;
    }
    const fields = Object.fromEntries(
      Object.entries(parsed.data).filter(([, v]) => v !== undefined),
    );
    const { data, error } = await sb.from('data_sources').insert(fields).select().single();
    if (error) throw error;
    await writeAudit(sb, req, 'discovery.data_source.create', 'data_source', (data as Row).id as string, {
      name: parsed.data.name,
    });
    res.status(201).json(data);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to create data source' });
  }
});

discoveryAdminRouter.patch('/data-sources/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  if (!requireSuper(req, res)) return;
  if (!uuidSchema.safeParse(req.params.id).success) {
    res.status(400).json({ error: 'Invalid data source id' });
    return;
  }
  const parsed = dataSourceFieldsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid data source fields' });
    return;
  }
  try {
    const fields = Object.fromEntries(
      Object.entries(parsed.data).filter(([, v]) => v !== undefined),
    );
    if (Object.keys(fields).length === 0) {
      res.status(400).json({ error: 'No fields to update' });
      return;
    }
    const { data, error } = await sb
      .from('data_sources')
      .update(fields)
      .eq('id', req.params.id)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    await writeAudit(sb, req, 'discovery.data_source.update', 'data_source', req.params.id, {
      fields: Object.keys(fields),
    });
    res.json(data);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update data source' });
  }
});

// ---------------------------------------------------------------------------
// Dataset import — preview (validate/dedupe, no writes) and commit
// (create-only; new colleges land pending_review for super-admin
// approval — imports never publish directly; existing colleges are
// NEVER overwritten). Super admin only.
// ---------------------------------------------------------------------------
const importBodySchema = z.object({
  source_name: z.string().trim().max(200).optional().nullable(),
  academic_year: z.string().trim().max(20).optional().nullable(),
  mode: z.enum(['create_only']).optional(),
  rows: z.array(z.unknown()).max(1000),
});

function parseImportBody(req: AuthedRequest, res: Response): z.infer<typeof importBodySchema> | null {
  const parsed = importBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    res.status(400).json({
      error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid import request (rows array required)',
    });
    return null;
  }
  return parsed.data;
}

discoveryAdminRouter.post('/import/preview', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  if (!requireSuper(req, res)) return;
  const body = parseImportBody(req, res);
  if (!body) return;
  try {
    const existing = await collegeIndex(sb);
    const result = validateImportRows(body.rows, existing);
    res.json({ source_name: body.source_name ?? null, academic_year: body.academic_year ?? null, ...result });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to preview import' });
  }
});

discoveryAdminRouter.post('/import/commit', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  if (!requireSuper(req, res)) return;
  const body = parseImportBody(req, res);
  if (!body) return;
  const startedAt = new Date().toISOString();
  try {
    const existing = await collegeIndex(sb);
    const result = validateImportRows(body.rows, existing);
    const takenSlugs = new Set(existing.map((c) => c.slug as string));
    let imported = 0;
    let failed = 0;
    const errors: Array<{ index: number; error: string }> = [];
    const createdIds: string[] = [];
    for (const row of result.rows) {
      if (row.status !== 'valid' || !row.normalized) continue;
      const slug = uniqueSlug(
        slugify(`${String(row.normalized.name)} ${String(row.normalized.city)}`),
        takenSlugs,
      );
      takenSlugs.add(slug);
      const insertRow: Row = {
        ...row.normalized,
        slug,
        // 016: imports enter the approval queue, never public directly.
        status: 'pending_review',
        intake_channel: 'admin_import',
        submitted_by: req.user!.id,
        submitted_at: new Date().toISOString(),
        verification_status: 'pending_verification',
        verification_label: 'pending_verification',
        source_name: body.source_name ?? null,
        academic_year: body.academic_year ?? null,
      };
      const { data, error } = await sb.from('colleges').insert(insertRow).select().single();
      if (error) {
        failed += 1;
        errors.push({ index: row.index, error: error.message ?? 'Insert failed' });
      } else {
        imported += 1;
        createdIds.push((data as Row).id as string);
        await writeApprovalEvent(sb, {
          collegeId: (data as Row).id as string,
          actorId: req.user!.id,
          action: 'submitted',
          fromStatus: null,
          toStatus: 'pending_review',
          metadata: { via: 'import', source_name: body.source_name ?? null },
        });
      }
    }
    // Sync log (best-effort: a missing api_sync_logs table pre-013 must not
    // fail an otherwise successful import — log_id is then null).
    let logId: string | null = null;
    try {
      let dataSourceId: string | null = null;
      if (body.source_name) {
        const { data: sources } = await sb.from('data_sources').select('id, name');
        const match = ((sources ?? []) as Row[]).find(
          (s) => String(s.name).toLowerCase() === body.source_name!.toLowerCase(),
        );
        dataSourceId = (match?.id as string) ?? null;
        if (match) {
          await sb
            .from('data_sources')
            .update({ last_synced_at: new Date().toISOString(), academic_year: body.academic_year ?? null })
            .eq('id', match.id as string);
        }
      }
      const { data: log, error: logError } = await sb
        .from('api_sync_logs')
        .insert({
          data_source_id: dataSourceId,
          source_name: body.source_name ?? null,
          academic_year: body.academic_year ?? null,
          status: failed > 0 ? 'partial' : 'completed',
          records_imported: imported,
          records_updated: 0,
          records_skipped: result.duplicates + result.invalid,
          records_failed: failed,
          errors,
          started_at: startedAt,
          finished_at: new Date().toISOString(),
          created_by: req.user!.id,
        })
        .select()
        .single();
      if (!logError && log) logId = (log as Row).id as string;
    } catch {
      logId = null;
    }
    await writeAudit(sb, req, 'discovery.import.commit', 'api_sync_log', logId, {
      source_name: body.source_name ?? null,
      imported,
      duplicates: result.duplicates,
      invalid: result.invalid,
      failed,
    });
    res.json({
      total: result.total,
      imported,
      created: imported,
      pending_review_created: imported,
      created_ids: createdIds,
      // Imported colleges are pending super-admin approval (016).
      status: 'pending_review',
      note: 'Imported colleges are pending super-admin approval in the review queue before they appear publicly.',
      duplicates: result.duplicates,
      invalid: result.invalid,
      skipped: result.duplicates + result.invalid,
      failed,
      errors,
      log_id: logId,
      sync_log_id: logId,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to commit import' });
  }
});

discoveryAdminRouter.get('/sync-logs', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  if (!requireSuper(req, res)) return;
  try {
    const { data, error } = await sb
      .from('api_sync_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) {
      // Pre-013: no sync logs exist yet.
      res.json({ data: [], total: 0 });
      return;
    }
    res.json({ data: data ?? [], total: (data ?? []).length });
  } catch {
    res.json({ data: [], total: 0 });
  }
});
