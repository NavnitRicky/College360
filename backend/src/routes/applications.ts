/**
 * Applications (Phase 4, brief §16–18).
 *   GET  /api/admission-info?college_id — public read of per-college
 *        admission facts (fee, deadline, process, eligibility, documents).
 *   GET  /api/applications — auth; the caller's applications, newest first.
 *   GET  /api/applications/:id — auth; owner only, with documents +
 *        status history.
 *   POST /api/applications — auth; creates a draft application
 *        (409 on a duplicate user + college + course).
 *   PUT  /api/applications/:id — auth; owner, only while status='draft'.
 *   DELETE /api/applications/:id — auth; owner, only while 'draft'.
 *   POST /api/applications/:id/submit — owner, draft only: fee > 0 goes
 *        to 'payment_pending', otherwise straight to 'submitted'.
 *   POST /api/applications/:id/create-payment-order — owner, only when
 *        'payment_pending'. Amount comes from admission_information
 *        server-side (rupees → paise); the client never supplies it.
 *   POST /api/applications/:id/verify-payment — owner; HMAC check +
 *        live Razorpay fetch (status must be 'captured', order + amount
 *        must match). Idempotent for the same payment id.
 *   POST /api/applications/:id/withdraw — owner, from any live status.
 *   GET  /api/applications/:id/documents — owner.
 *   POST /api/applications/:id/documents/request-upload — owner; returns
 *        a signed Storage upload URL (private bucket
 *        'application-documents', created by hand in the dashboard).
 *   POST /api/applications/:id/documents/confirm — owner; records the
 *        uploaded document after re-validating type/size.
 *
 * Status transitions are enforced server-side with an explicit
 * allowed-transitions map; anything else is a 400. There is deliberately
 * NO status-change endpoint for college admins / super admins here —
 * that belongs to Phase 5.
 *
 * Mandatory approval workflow: only status='published' colleges are
 * public (NULL status = pre-013 row/fixture, treated as published, as
 * in colleges.ts). Creating an application for an unpublished college
 * 404s like a missing college; submit / create-payment-order re-check
 * published + participating, so a college unpublished after the draft
 * was created cannot take submissions or fees. The public
 * admission-info read only returns rows for published colleges.
 * Owner-scoped paths on an existing application (read, edit/delete
 * draft, documents, withdraw, verify an already-captured payment)
 * stay available so applicants are never stranded mid-flow.
 *
 * Razorpay: backend/src/lib/razorpay.ts (Phase 3). getRazorpayClient()
 * returns null when RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are unset and
 * the payment endpoints answer 503 — payments are never faked.
 */
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { getSupabase } from '../lib/supabase';
import { notify } from '../lib/notifications';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  getRazorpayClient,
  verifyRazorpaySignature,
} from '../lib/razorpay';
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

export const applicationsRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

export const APPLICATION_STATUSES = [
  'draft',
  'submitted',
  'payment_pending',
  'under_review',
  'documents_required',
  'shortlisted',
  'interview_scheduled',
  'offer_received',
  'accepted',
  'rejected',
  'withdrawn',
] as const;

type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** Explicit server-side transition rules. Anything not listed is a 400. */
const ALLOWED_TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  draft: ['submitted', 'payment_pending'],
  payment_pending: ['submitted', 'withdrawn'],
  submitted: ['withdrawn'],
  under_review: ['withdrawn'],
  documents_required: ['withdrawn'],
  shortlisted: ['withdrawn'],
  interview_scheduled: ['withdrawn'],
  offer_received: ['withdrawn'],
  accepted: [],
  rejected: [],
  withdrawn: [],
};

class InvalidTransitionError extends Error {}

const DOCUMENT_BUCKET = 'application-documents';
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);

function generateApplicationNumber(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (const byte of bytes) suffix += alphabet[byte % alphabet.length];
  return `C360-${new Date().getFullYear()}-${suffix}`;
}

async function loadApplication(sb: Sb, id: string): Promise<Row | null> {
  const { data, error } = await sb.from('applications').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** 404 when missing, 403 when the row belongs to someone else. */
function requireOwner(app: Row | null, userId: string, res: Response): app is Row {
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return false;
  }
  if (app.user_id !== userId) {
    res.status(403).json({ error: 'You can only access your own applications' });
    return false;
  }
  return true;
}

async function loadAdmissionInfo(sb: Sb, collegeId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('admission_information')
    .select('*')
    .eq('college_id', collegeId)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

async function writeHistory(
  sb: Sb,
  applicationId: string,
  fromStatus: string | null,
  toStatus: string,
  changedBy: string,
  note?: string,
): Promise<void> {
  const { error } = await sb.from('application_status_history').insert({
    application_id: applicationId,
    from_status: fromStatus,
    to_status: toStatus,
    changed_by: changedBy,
    note: note ?? null,
  });
  if (error) throw error;
}

async function transitionApplication(
  sb: Sb,
  app: Row,
  to: ApplicationStatus,
  userId: string,
  note?: string,
): Promise<Row> {
  const from = app.status as ApplicationStatus;
  if (!(ALLOWED_TRANSITIONS[from] ?? []).includes(to)) {
    throw new InvalidTransitionError(`Cannot move an application from '${from}' to '${to}'`);
  }
  const { data, error } = await sb
    .from('applications')
    .update({ status: to })
    .eq('id', app.id as string)
    .select()
    .single();
  if (error) throw error;
  await writeHistory(sb, app.id as string, from, to, userId, note);
  // Audit + Redesign: tell the applicant their application moved.
  await notify(sb, app.user_id as string, {
    type: 'application',
    title: 'Application status updated',
    body: `Your application ${app.application_number as string} moved from ${from} to ${to}.`,
    link: `/applications/${app.id as string}`,
  });
  return data as Row;
}

/**
 * Audit + Redesign: a college accepts direct applications only while
 * `colleges.participating` is true (011, default false). A missing /
 * false value is treated as not participating — the column is NOT NULL
 * DEFAULT false in the database, so only rows seeded before 011 (or
 * in tests) can lack it, and they must not slip through.
 *
 * Mandatory approval workflow: the college must also be public —
 * status='published', or NULL for pre-013 rows/fixtures. Re-checked at
 * submit and payment-order time, not only at draft creation.
 */
async function isCollegeAcceptingApplications(sb: Sb, collegeId: string): Promise<boolean> {
  const { data, error } = await sb
    .from('colleges')
    .select('id, participating, status')
    .eq('id', collegeId)
    .maybeSingle();
  if (error) throw error;
  const college = data as Row | null;
  if (!college) return false;
  if (college.status && college.status !== 'published') return false;
  return college.participating === true;
}

const NOT_PARTICIPATING_MESSAGE =
  'This college is not accepting direct applications through College360 yet. Please apply through the college\u2019s official admission portal instead.';

/** Attach college_name / college_slug / course_name to application rows. */
async function enrichApplications(sb: Sb, rows: Row[]): Promise<Row[]> {
  const collegeIds = [...new Set(rows.map((r) => r.college_id as string).filter(Boolean))];
  const courseIds = [...new Set(rows.map((r) => r.course_id as string).filter(Boolean))];
  const [collegesRes, coursesRes] = await Promise.all([
    collegeIds.length > 0
      ? sb.from('colleges').select('id, name, slug').in('id', collegeIds)
      : Promise.resolve({ data: [], error: null }),
    courseIds.length > 0
      ? sb.from('courses').select('id, name').in('id', courseIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (collegesRes.error) throw collegesRes.error;
  if (coursesRes.error) throw coursesRes.error;
  const colleges = new Map(
    ((collegesRes.data ?? []) as Row[]).map((c) => [c.id as string, c]),
  );
  const courses = new Map(
    ((coursesRes.data ?? []) as Row[]).map((c) => [c.id as string, c]),
  );
  return rows.map((r) => ({
    ...r,
    college_name: (colleges.get(r.college_id as string)?.name as string) ?? null,
    college_slug: (colleges.get(r.college_id as string)?.slug as string) ?? null,
    course_name: r.course_id ? ((courses.get(r.course_id as string)?.name as string) ?? null) : null,
  }));
}

async function loadApplicationDetail(sb: Sb, app: Row): Promise<Row> {
  const [enriched] = await enrichApplications(sb, [app]);
  const [{ data: documents, error: documentsError }, { data: history, error: historyError }] =
    await Promise.all([
      sb
        .from('application_documents')
        .select('*')
        .eq('application_id', app.id as string)
        .order('created_at', { ascending: false }),
      sb
        .from('application_status_history')
        .select('*')
        .eq('application_id', app.id as string)
        .order('created_at', { ascending: true }),
    ]);
  if (documentsError) throw documentsError;
  if (historyError) throw historyError;
  return { ...enriched, documents: documents ?? [], history: history ?? [] };
}

function parseApplicationId(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid application id' });
    return null;
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// GET /api/admission-info — public read
// ---------------------------------------------------------------------------
const admissionInfoQuerySchema = z.object({
  college_id: uuidSchema.optional(),
  ...paginationSchema,
});

applicationsRouter.get(
  '/admission-info',
  validateQuery(admissionInfoQuerySchema),
  async (req: Request, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const query = q<z.infer<typeof admissionInfoQuerySchema>>(req);
    try {
      let builder = sb
        .from('admission_information')
        .select('*')
        .order('created_at', { ascending: false });
      if (query.college_id) builder = builder.eq('college_id', query.college_id);
      const { data, error } = await builder;
      if (error) throw error;
      // Published colleges only (see header note): an unpublished
      // college_id returns the same empty page as an unknown one.
      // Filtered in memory so the paginated total stays exact.
      const rows = (data ?? []) as Row[];
      const collegeIds = [...new Set(rows.map((r) => r.college_id as string).filter(Boolean))];
      const published = new Set<string>();
      if (collegeIds.length > 0) {
        const { data: colleges, error: collegesError } = await sb
          .from('colleges')
          .select('id, status')
          .in('id', collegeIds)
          .or('status.eq.published,status.is.null');
        if (collegesError) throw collegesError;
        for (const c of (colleges ?? []) as Row[]) {
          if (!c.status || c.status === 'published') published.add(c.id as string);
        }
      }
      const visible = rows.filter((r) => published.has(r.college_id as string));
      const { from, to } = paginationRange(query.page, query.limit);
      res.json(paginatedResponse(visible.slice(from, to + 1), visible.length, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch admission information' });
    }
  },
);

// ---------------------------------------------------------------------------
// GET /api/applications — mine, newest first, paginated
// ---------------------------------------------------------------------------
const applicationsQuerySchema = z.object({
  status: z.enum(APPLICATION_STATUSES).optional(),
  ...paginationSchema,
});

applicationsRouter.get(
  '/applications',
  requireAuth,
  validateQuery(applicationsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const query = q<z.infer<typeof applicationsQuerySchema>>(req);
    try {
      const { from, to } = paginationRange(query.page, query.limit);
      let builder = sb
        .from('applications')
        .select('*', { count: 'exact' })
        .eq('user_id', req.user!.id)
        .order('created_at', { ascending: false })
        .range(from, to);
      if (query.status) builder = builder.eq('status', query.status);
      const { data, error, count } = await builder;
      if (error) throw error;
      const rows = (data ?? []) as Row[];
      res.json({
        ...paginatedResponse(await enrichApplications(sb, rows), count ?? 0, query.page, query.limit),
      });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch applications' });
    }
  },
);

// ---------------------------------------------------------------------------
// GET /api/applications/:id — owner only, with documents + history
// ---------------------------------------------------------------------------
applicationsRouter.get('/applications/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseApplicationId(req, res);
  if (!id) return;
  try {
    const app = await loadApplication(sb, id);
    if (!requireOwner(app, req.user!.id, res)) return;
    res.json(await loadApplicationDetail(sb, app));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch application' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/applications — create a draft
// ---------------------------------------------------------------------------
const createApplicationBodySchema = z.object({
  college_id: uuidSchema,
  course_id: uuidSchema.optional().nullable(),
  personal_details: z.record(z.unknown()).default({}),
  academic_details: z.record(z.unknown()).default({}),
});

type CreateApplicationBody = z.infer<typeof createApplicationBodySchema>;

applicationsRouter.post(
  '/applications',
  requireAuth,
  validateBody(createApplicationBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<CreateApplicationBody>(req);
    const courseId = body.course_id ?? null;
    try {
      const { data: college, error: collegeError } = await sb
        .from('colleges')
        .select('id, participating, status')
        .eq('id', body.college_id)
        .maybeSingle();
      if (collegeError) throw collegeError;
      // Unpublished colleges are indistinguishable from missing ones.
      if (!college || ((college as Row).status && (college as Row).status !== 'published')) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      // Audit + Redesign: direct applications only for participating colleges.
      if ((college as Row).participating !== true) {
        res.status(400).json({ error: NOT_PARTICIPATING_MESSAGE });
        return;
      }
      if (courseId) {
        const { data: course, error: courseError } = await sb
          .from('courses')
          .select('id')
          .eq('id', courseId)
          .maybeSingle();
        if (courseError) throw courseError;
        if (!course) {
          res.status(404).json({ error: 'Course not found' });
          return;
        }
      }
      // One application per user per college + course (the DB also enforces
      // this with a unique index; the pre-check gives the friendly 409).
      const { data: existing, error: existingError } = await sb
        .from('applications')
        .select('id, course_id')
        .eq('user_id', req.user!.id)
        .eq('college_id', body.college_id);
      if (existingError) throw existingError;
      const duplicate = ((existing ?? []) as Row[]).some(
        (r) => (r.course_id as string | null) === courseId,
      );
      if (duplicate) {
        res.status(409).json({
          error:
            'You already have an application for this college and course. A withdrawn application blocks re-application.',
        });
        return;
      }
      // application_number is random; retry on the (very unlikely)
      // collision reported by the unique constraint.
      let inserted: Row | null = null;
      for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
        const { data, error } = await sb
          .from('applications')
          .insert({
            user_id: req.user!.id,
            college_id: body.college_id,
            course_id: courseId,
            status: 'draft',
            application_number: generateApplicationNumber(),
            personal_details: body.personal_details,
            academic_details: body.academic_details,
          })
          .select()
          .single();
        if (!error) {
          inserted = data as Row;
          break;
        }
        if (error.code === '23505' && String(error.message ?? '').includes('applications_number_unique')) {
          continue;
        }
        if (error.code === '23505') {
          res.status(409).json({ error: 'You already have an application for this college and course.' });
          return;
        }
        throw error;
      }
      if (!inserted) {
        res.status(500).json({ error: 'Could not create application, please try again' });
        return;
      }
      await writeHistory(sb, inserted.id as string, null, 'draft', req.user!.id, 'Application created');
      res.status(201).json(inserted);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create application' });
    }
  },
);

// ---------------------------------------------------------------------------
// PUT /api/applications/:id — owner, draft only
// ---------------------------------------------------------------------------
const updateApplicationBodySchema = z
  .object({
    personal_details: z.record(z.unknown()).optional(),
    academic_details: z.record(z.unknown()).optional(),
  })
  .refine((v) => v.personal_details !== undefined || v.academic_details !== undefined, {
    message: 'Provide personal_details and/or academic_details to update',
  });

applicationsRouter.put(
  '/applications/:id',
  requireAuth,
  validateBody(updateApplicationBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseApplicationId(req, res);
    if (!id) return;
    const body = b<z.infer<typeof updateApplicationBodySchema>>(req);
    try {
      const app = await loadApplication(sb, id);
      if (!requireOwner(app, req.user!.id, res)) return;
      if (app.status !== 'draft') {
        res.status(400).json({ error: 'Only a draft application can be edited' });
        return;
      }
      const updates: Record<string, unknown> = {};
      if (body.personal_details !== undefined) updates.personal_details = body.personal_details;
      if (body.academic_details !== undefined) updates.academic_details = body.academic_details;
      const { data, error } = await sb
        .from('applications')
        .update(updates)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      res.json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to update application' });
    }
  },
);

// ---------------------------------------------------------------------------
// DELETE /api/applications/:id — owner, draft only
// ---------------------------------------------------------------------------
applicationsRouter.delete('/applications/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseApplicationId(req, res);
  if (!id) return;
  try {
    const app = await loadApplication(sb, id);
    if (!requireOwner(app, req.user!.id, res)) return;
    if (app.status !== 'draft') {
      res.status(400).json({ error: 'Only a draft application can be deleted' });
      return;
    }
    const { error } = await sb.from('applications').delete().eq('id', id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to delete application' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/applications/:id/submit — draft → submitted / payment_pending
// ---------------------------------------------------------------------------
applicationsRouter.post('/applications/:id/submit', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseApplicationId(req, res);
  if (!id) return;
  try {
    const app = await loadApplication(sb, id);
    if (!requireOwner(app, req.user!.id, res)) return;
    if (app.status !== 'draft') {
      res.status(400).json({ error: 'Only a draft application can be submitted' });
      return;
    }
    // Audit + Redesign: the college may have stopped participating
    // (or been unpublished) after the draft was created — re-check.
    if (!(await isCollegeAcceptingApplications(sb, app.college_id as string))) {
      res.status(400).json({ error: NOT_PARTICIPATING_MESSAGE });
      return;
    }
    const info = await loadAdmissionInfo(sb, app.college_id as string);
    const fee = (info?.application_fee as number | undefined) ?? 0;
    const to: ApplicationStatus = fee > 0 ? 'payment_pending' : 'submitted';
    const updated = await transitionApplication(
      sb,
      app,
      to,
      req.user!.id,
      fee > 0 ? 'Submitted — application fee payment pending' : 'Submitted',
    );
    res.json(updated);
  } catch (err) {
    if (err instanceof InvalidTransitionError) {
      res.status(400).json({ error: err.message });
      return;
    }
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to submit application' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/applications/:id/create-payment-order
// Amount comes from admission_information server-side (rupees → paise).
// Reuses an existing unpaid order for the same application.
// ---------------------------------------------------------------------------
applicationsRouter.post(
  '/applications/:id/create-payment-order',
  requireAuth,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseApplicationId(req, res);
    if (!id) return;
    try {
      const app = await loadApplication(sb, id);
      if (!requireOwner(app, req.user!.id, res)) return;
      if (app.status !== 'payment_pending') {
        res.status(400).json({ error: 'This application is not awaiting payment' });
        return;
      }
      // Audit + Redesign: no fee may be taken for a non-participating
      // or unpublished college.
      if (!(await isCollegeAcceptingApplications(sb, app.college_id as string))) {
        res.status(400).json({ error: NOT_PARTICIPATING_MESSAGE });
        return;
      }
      const info = await loadAdmissionInfo(sb, app.college_id as string);
      const fee = (info?.application_fee as number | undefined) ?? 0;
      if (!fee || fee <= 0) {
        res.status(400).json({ error: 'No application fee is due for this college' });
        return;
      }
      const amountPaise = fee * 100;
      // Reuse an unpaid order created earlier for this application.
      const { data: existingPayment, error: existingError } = await sb
        .from('payments')
        .select('*')
        .eq('purpose', 'application_fee')
        .eq('purpose_id', id)
        .eq('status', 'created')
        .order('created_at', { ascending: false })
        .limit(1);
      if (existingError) throw existingError;
      const existing = ((existingPayment ?? []) as Row[])[0];
      const keyId = getEnv().razorpayKeyId;
      if (existing && (existing.amount as number) === amountPaise) {
        res.json({
          order_id: existing.razorpay_order_id,
          amount: existing.amount,
          currency: existing.currency ?? 'INR',
          key_id: keyId,
        });
        return;
      }
      if (!getRazorpayClient()) {
        res.status(503).json({ error: 'Payments are not configured yet' });
        return;
      }
      let order: { id: string; amount: number; currency: string };
      try {
        order = await createRazorpayOrder({
          amountPaise,
          receipt: (app.application_number as string).slice(0, 40),
        });
      } catch {
        res.status(502).json({ error: 'Could not create a payment order, please try again' });
        return;
      }
      const { error: paymentError } = await sb.from('payments').insert({
        user_id: req.user!.id,
        purpose: 'application_fee',
        purpose_id: id,
        razorpay_order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        status: 'created',
      });
      if (paymentError) throw paymentError;
      res.json({ order_id: order.id, amount: order.amount, currency: order.currency, key_id: keyId });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create payment order' });
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/applications/:id/verify-payment
// HMAC check, then a live Razorpay fetch: the payment must be 'captured'
// for this order and for the exact amount. Idempotent for the same
// payment id; a different payment id on an already-paid order is a 409.
// ---------------------------------------------------------------------------
const verifyPaymentBodySchema = z.object({
  razorpay_order_id: z.string().trim().min(1),
  razorpay_payment_id: z.string().trim().min(1),
  razorpay_signature: z.string().trim().min(1),
});

applicationsRouter.post(
  '/applications/:id/verify-payment',
  requireAuth,
  validateBody(verifyPaymentBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseApplicationId(req, res);
    if (!id) return;
    const body = b<z.infer<typeof verifyPaymentBodySchema>>(req);
    try {
      const app = await loadApplication(sb, id);
      if (!requireOwner(app, req.user!.id, res)) return;
      const { data: paymentRow, error: paymentError } = await sb
        .from('payments')
        .select('*')
        .eq('razorpay_order_id', body.razorpay_order_id)
        .eq('purpose', 'application_fee')
        .eq('purpose_id', id)
        .maybeSingle();
      if (paymentError) throw paymentError;
      const payment = paymentRow as Row | null;
      if (!payment) {
        res.status(404).json({ error: 'Payment order not found for this application' });
        return;
      }
      // Idempotency: already paid for this payment id → success again.
      if (payment.status === 'paid') {
        if (payment.razorpay_payment_id === body.razorpay_payment_id) {
          res.json({ verified: true });
          return;
        }
        res.status(409).json({ error: 'This order has already been paid with a different payment' });
        return;
      }
      if (app.status !== 'payment_pending') {
        res.status(400).json({ error: 'This application is not awaiting payment' });
        return;
      }
      if (
        !verifyRazorpaySignature({
          orderId: body.razorpay_order_id,
          paymentId: body.razorpay_payment_id,
          signature: body.razorpay_signature,
        })
      ) {
        res.status(400).json({ error: 'Payment signature verification failed' });
        return;
      }
      if (!getRazorpayClient()) {
        res.status(503).json({ error: 'Payments are not configured yet' });
        return;
      }
      const live = await fetchRazorpayPayment(body.razorpay_payment_id);
      if (
        !live ||
        live.status !== 'captured' ||
        live.order_id !== body.razorpay_order_id ||
        live.amount !== (payment.amount as number)
      ) {
        res.status(402).json({ error: 'Payment has not been captured for this order' });
        return;
      }
      const { error: updatePaymentError } = await sb
        .from('payments')
        .update({
          status: 'paid',
          razorpay_payment_id: body.razorpay_payment_id,
          verified_at: new Date().toISOString(),
        })
        .eq('id', payment.id as string);
      if (updatePaymentError) throw updatePaymentError;
      const { data: updatedApp, error: updateAppError } = await sb
        .from('applications')
        .update({ payment_id: payment.id as string, status: 'submitted' })
        .eq('id', id)
        .select()
        .single();
      if (updateAppError) throw updateAppError;
      await writeHistory(sb, id, 'payment_pending', 'submitted', req.user!.id, 'Application fee verified via Razorpay');
      await notify(sb, app.user_id as string, {
        type: 'application',
        title: 'Application fee verified',
        body: `Your application ${app.application_number as string} fee was verified and the application was submitted.`,
        link: `/applications/${id}`,
      });
      void updatedApp;
      res.json({ verified: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to verify payment' });
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/applications/:id/withdraw
// ---------------------------------------------------------------------------
applicationsRouter.post('/applications/:id/withdraw', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseApplicationId(req, res);
  if (!id) return;
  try {
    const app = await loadApplication(sb, id);
    if (!requireOwner(app, req.user!.id, res)) return;
    const updated = await transitionApplication(sb, app, 'withdrawn', req.user!.id, 'Withdrawn by applicant');
    res.json(updated);
  } catch (err) {
    if (err instanceof InvalidTransitionError) {
      res.status(400).json({ error: err.message });
      return;
    }
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to withdraw application' });
  }
});

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------
const documentRequestBodySchema = z.object({
  document_type: z.string().trim().min(1).max(100),
  file_name: z.string().trim().min(1).max(255),
  file_size: z.number().int().positive(),
  mime_type: z.string().trim().min(1).max(100),
});

type DocumentRequestBody = z.infer<typeof documentRequestBodySchema>;

function documentValidationError(body: DocumentRequestBody): string | null {
  if (!ALLOWED_MIME_TYPES.has(body.mime_type)) {
    return 'Only PDF, JPG and PNG documents are accepted';
  }
  if (body.file_size > MAX_DOCUMENT_BYTES) {
    return 'Documents must be 10 MB or smaller';
  }
  return null;
}

/**
 * The in-memory test fake has no `storage` member; the real supabase-js
 * client always does. A missing storage client (or a missing bucket)
 * is a 503 with a clear message, never a crash.
 */
type StorageBucket = {
  createSignedUploadUrl: (
    path: string,
    expiresIn: number,
  ) => Promise<{
    data: { signedUrl: string; token: string; path: string } | null;
    error: { message: string } | null;
  }>;
};

function getStorageBucket(sb: Sb, bucket: string): StorageBucket | null {
  const storage = (sb as unknown as { storage?: { from: (b: string) => StorageBucket } }).storage;
  if (!storage || typeof storage.from !== 'function') return null;
  try {
    return storage.from(bucket);
  } catch {
    return null;
  }
}

applicationsRouter.get('/applications/:id/documents', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseApplicationId(req, res);
  if (!id) return;
  try {
    const app = await loadApplication(sb, id);
    if (!requireOwner(app, req.user!.id, res)) return;
    const { data, error } = await sb
      .from('application_documents')
      .select('*')
      .eq('application_id', id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ data: data ?? [] });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch documents' });
  }
});

applicationsRouter.post(
  '/applications/:id/documents/request-upload',
  requireAuth,
  validateBody(documentRequestBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseApplicationId(req, res);
    if (!id) return;
    const body = b<DocumentRequestBody>(req);
    const validationError = documentValidationError(body);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }
    try {
      const app = await loadApplication(sb, id);
      if (!requireOwner(app, req.user!.id, res)) return;
      const bucket = getStorageBucket(sb, DOCUMENT_BUCKET);
      if (!bucket) {
        res.status(503).json({ error: 'Document storage is not configured' });
        return;
      }
      const safeName = body.file_name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
      const path = `${req.user!.id}/${id}/${crypto.randomUUID()}-${safeName}`;
      let signed: { signedUrl: string; token: string; path: string };
      try {
        const { data, error } = await bucket.createSignedUploadUrl(path, 3600);
        if (error || !data) {
          res.status(503).json({
            error:
              'Document storage bucket "application-documents" is not set up yet. Create a private bucket with that name in the Supabase dashboard (Storage → New bucket).',
          });
          return;
        }
        signed = data;
      } catch {
        res.status(503).json({
          error:
            'Document storage bucket "application-documents" is not set up yet. Create a private bucket with that name in the Supabase dashboard (Storage → New bucket).',
        });
        return;
      }
      res.json({ uploadUrl: signed.signedUrl, path: signed.path, token: signed.token });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to prepare document upload' });
    }
  },
);

applicationsRouter.post(
  '/applications/:id/documents/confirm',
  requireAuth,
  validateBody(
    documentRequestBodySchema.extend({ path: z.string().trim().min(1).max(500) }),
  ),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseApplicationId(req, res);
    if (!id) return;
    const body = b<DocumentRequestBody & { path: string }>(req);
    const validationError = documentValidationError(body);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }
    try {
      const app = await loadApplication(sb, id);
      if (!requireOwner(app, req.user!.id, res)) return;
      // The upload path must be one this user was issued for this
      // application — a path for another user/application is rejected.
      if (!body.path.startsWith(`${req.user!.id}/${id}/`)) {
        res.status(400).json({ error: 'Invalid upload path for this application' });
        return;
      }
      const { data, error } = await sb
        .from('application_documents')
        .insert({
          application_id: id,
          document_type: body.document_type,
          storage_path: body.path,
          file_name: body.file_name,
          file_size: body.file_size,
          mime_type: body.mime_type,
          uploaded_by: req.user!.id,
        })
        .select()
        .single();
      if (error) throw error;
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to record document' });
    }
  },
);
