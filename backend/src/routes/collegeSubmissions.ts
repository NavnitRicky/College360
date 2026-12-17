/**
 * Owner intake for the mandatory college approval workflow (migration
 * 016) — mounted at /api/college-submissions and /api/college-claims.
 * Every route requires auth.
 *
 * Submissions: a signed-in college owner submits a NEW college with
 * supporting documents. It is created as status='pending_review',
 * intake_channel='owner_submission' and is NOT public until a super
 * admin explicitly approves it in the review queue
 * (GET /api/admin/review-queue). A duplicate name+city does not reject
 * the submission — it is flagged for the reviewing admin instead.
 *
 * Claims: ownership verification for an EXISTING college, kept separate
 * from listing approval. Approving a claim (super admin) grants
 * college-admin access; it never changes the college's listing status.
 *
 * Documents for both flows upload through
 * POST /api/college-submissions/documents/upload-url into the private
 * 'college-submission-documents' bucket (PDF/JPG/PNG, <=10 MB). Until
 * the user creates that bucket the endpoint answers an honest 503.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { dbErrorStatus, serviceUnavailable, uuidSchema } from '../middleware/validate';
import { COLLEGE_TYPES, slugify, uniqueSlug } from '../lib/collegeImport';
import {
  MAX_SUBMISSION_DOCUMENT_BYTES,
  SUBMISSION_BUCKET_NOT_READY,
  SUBMISSION_DOCUMENTS_BUCKET,
  SUBMISSION_DOCUMENT_MIME_TYPES,
  documentsBelongToUser,
  getSubmissionBucket,
  mergeDocuments,
  normalizeDocuments,
  submissionDocumentsSchema,
  writeApprovalAudit,
  writeApprovalEvent,
  type Row,
  type Sb,
} from '../lib/collegeApproval';

export const collegeSubmissionsRouter = Router();
export const collegeClaimsRouter = Router();
collegeSubmissionsRouter.use(requireAuth);
collegeClaimsRouter.use(requireAuth);

function zodError(res: Response, error: z.ZodError): void {
  const first = error.issues[0];
  res.status(400).json({
    error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid request body',
  });
}

async function loadCollege(sb: Sb, collegeId: string): Promise<Row | null> {
  const { data, error } = await sb.from('colleges').select('*').eq('id', collegeId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

// ---------------------------------------------------------------------------
// POST /documents/upload-url — signed upload into the private bucket.
// Shared by submissions and claims. Body: { file_name, content_type,
// file_size? } (mime_type accepted as an alias for content_type).
// ---------------------------------------------------------------------------
const uploadUrlBodySchema = z
  .object({
    file_name: z.string().trim().min(1).max(255),
    content_type: z.string().trim().min(1).max(100).optional(),
    mime_type: z.string().trim().min(1).max(100).optional(),
    file_size: z.number().int().positive().optional(),
  })
  .transform((v) => ({
    file_name: v.file_name,
    content_type: (v.content_type ?? v.mime_type ?? '').toLowerCase() === 'image/jpg'
      ? 'image/jpeg'
      : (v.content_type ?? v.mime_type ?? '').toLowerCase(),
    file_size: v.file_size,
  }));

collegeSubmissionsRouter.post('/documents/upload-url', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const parsed = uploadUrlBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    zodError(res, parsed.error);
    return;
  }
  const body = parsed.data;
  if (!SUBMISSION_DOCUMENT_MIME_TYPES.has(body.content_type)) {
    res.status(400).json({ error: 'Only PDF, JPG and PNG documents are accepted' });
    return;
  }
  if (body.file_size !== undefined && body.file_size > MAX_SUBMISSION_DOCUMENT_BYTES) {
    res.status(400).json({ error: 'Documents must be 10 MB or smaller' });
    return;
  }
  try {
    const bucket = getSubmissionBucket(sb);
    if (!bucket) {
      res.status(503).json({ error: SUBMISSION_BUCKET_NOT_READY });
      return;
    }
    const safeName = body.file_name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
    const path = `${req.user!.id}/${crypto.randomUUID()}-${safeName}`;
    let signed: { signedUrl: string; token: string; path: string };
    try {
      const { data, error } = await bucket.createSignedUploadUrl(path, 3600);
      if (error || !data) {
        res.status(503).json({ error: SUBMISSION_BUCKET_NOT_READY });
        return;
      }
      signed = data;
    } catch {
      res.status(503).json({ error: SUBMISSION_BUCKET_NOT_READY });
      return;
    }
    res.json({
      storage_path: signed.path,
      path: signed.path,
      upload_url: signed.signedUrl,
      uploadUrl: signed.signedUrl,
      token: signed.token,
      bucket: SUBMISSION_DOCUMENTS_BUCKET,
      max_bytes: MAX_SUBMISSION_DOCUMENT_BYTES,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to prepare document upload' });
  }
});

// ---------------------------------------------------------------------------
// Submissions
// ---------------------------------------------------------------------------
const nullableString = (max: number) => z.string().trim().max(max).optional().nullable();

const submissionBodySchema = z.object({
  name: z.string().trim().min(1).max(300),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(100),
  district: nullableString(100),
  type: z.enum(COLLEGE_TYPES).optional(),
  affiliation: nullableString(300),
  website: nullableString(500),
  email: nullableString(200),
  phone: nullableString(50),
  established_year: z.number().int().min(1800).max(2100).optional().nullable(),
  description: nullableString(10000),
  message: nullableString(5000),
  documents: submissionDocumentsSchema.optional().default([]),
});

/** Public-to-the-owner shape of one of their submissions. */
function submissionShape(row: Row): Row {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    city: row.city,
    state: row.state,
    status: row.status,
    review_reason: row.review_reason ?? null,
    submitted_at: row.submitted_at ?? null,
    documents: normalizeDocuments(row.submission_documents),
  };
}

collegeSubmissionsRouter.post('/', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const parsed = submissionBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    zodError(res, parsed.error);
    return;
  }
  const body = parsed.data;
  if (!documentsBelongToUser(body.documents, req.user!.id)) {
    res.status(400).json({ error: 'Documents must be uploaded through the document upload endpoint first' });
    return;
  }
  try {
    // Slug allocation only — a duplicate name+city is accepted here and
    // flagged in the admin review queue, never rejected at submission.
    const { data: existing, error: indexError } = await sb.from('colleges').select('slug');
    if (indexError) throw indexError;
    const takenSlugs = new Set(((existing ?? []) as Row[]).map((c) => c.slug as string));
    const slug = uniqueSlug(slugify(`${body.name} ${body.city}`), takenSlugs);
    const now = new Date().toISOString();
    const { data, error } = await sb
      .from('colleges')
      .insert({
        name: body.name,
        slug,
        city: body.city,
        state: body.state,
        district: body.district ?? null,
        // colleges.type is NOT NULL; the owner may omit it and the
        // reviewing admin corrects it before approval.
        type: body.type ?? 'private',
        affiliation: body.affiliation ?? null,
        website: body.website ?? null,
        email: body.email ?? null,
        phone: body.phone ?? null,
        established_year: body.established_year ?? null,
        description: body.description ?? null,
        status: 'pending_review',
        intake_channel: 'owner_submission',
        submitted_by: req.user!.id,
        submitted_at: now,
        participating: false,
        verification_status: 'pending_verification',
        verification_label: 'college_submitted',
        submission_documents: body.documents,
      })
      .select()
      .single();
    if (error) throw error;
    const college = data as Row;
    await writeApprovalEvent(sb, {
      collegeId: college.id as string,
      actorId: req.user!.id,
      action: 'submitted',
      fromStatus: null,
      toStatus: 'pending_review',
      metadata: {
        via: 'owner_submission',
        message: body.message ?? null,
        documents: body.documents.length,
      },
    });
    await writeApprovalAudit(sb, req.user!.id, 'college.submission.created', 'college', college.id as string, {
      name: body.name,
      city: body.city,
      documents: body.documents.length,
    });
    res.status(201).json({ college: submissionShape(college) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to submit college' });
  }
});

collegeSubmissionsRouter.get('/mine', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const { data, error } = await sb
      .from('colleges')
      .select('*')
      .eq('submitted_by', req.user!.id)
      .eq('intake_channel', 'owner_submission')
      .order('submitted_at', { ascending: false });
    if (error) throw error;
    res.json({ submissions: ((data ?? []) as Row[]).map(submissionShape) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch your submissions' });
  }
});

const respondBodySchema = z.object({
  message: nullableString(5000),
  documents: submissionDocumentsSchema.optional().default([]),
});

collegeSubmissionsRouter.post('/:id/respond', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const collegeId = req.params.id;
  if (!uuidSchema.safeParse(collegeId).success) {
    res.status(400).json({ error: 'Invalid college id' });
    return;
  }
  const parsed = respondBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    zodError(res, parsed.error);
    return;
  }
  if (!documentsBelongToUser(parsed.data.documents, req.user!.id)) {
    res.status(400).json({ error: 'Documents must be uploaded through the document upload endpoint first' });
    return;
  }
  try {
    const college = await loadCollege(sb, collegeId);
    if (!college || college.submitted_by !== req.user!.id || college.intake_channel !== 'owner_submission') {
      res.status(404).json({ error: 'Submission not found' });
      return;
    }
    if (college.status !== 'info_requested') {
      res.status(409).json({ error: 'This submission is not waiting for more information' });
      return;
    }
    const { data, error } = await sb
      .from('colleges')
      .update({
        status: 'pending_review',
        review_reason: null,
        submitted_at: new Date().toISOString(),
        submission_documents: mergeDocuments(college.submission_documents, parsed.data.documents),
      })
      .eq('id', collegeId)
      .select()
      .single();
    if (error) throw error;
    await writeApprovalEvent(sb, {
      collegeId,
      actorId: req.user!.id,
      action: 'info_provided',
      fromStatus: 'info_requested',
      toStatus: 'pending_review',
      metadata: { message: parsed.data.message ?? null, documents: parsed.data.documents.length },
    });
    await writeApprovalAudit(sb, req.user!.id, 'college.submission.info_provided', 'college', collegeId, {
      documents: parsed.data.documents.length,
    });
    res.json({ college: submissionShape(data as Row) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to respond to the review request' });
  }
});

// ---------------------------------------------------------------------------
// Claims (ownership verification — never changes listing status)
// ---------------------------------------------------------------------------
const claimBodySchema = z.object({
  college_id: z.string().uuid(),
  message: nullableString(5000),
  documents: submissionDocumentsSchema.optional().default([]),
});

/** Claim shape for the claimant (college_name resolved by the caller). */
function claimShape(row: Row, collegeName: string | null): Row {
  return {
    id: row.id,
    college_id: row.college_id,
    college_name: collegeName,
    status: row.status,
    message: row.message ?? null,
    reason: row.reason ?? null,
    documents: normalizeDocuments(row.documents),
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

async function collegeNames(sb: Sb, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (ids.length === 0) return names;
  const { data, error } = await sb.from('colleges').select('id, name').in('id', ids);
  if (error) throw error;
  for (const row of (data ?? []) as Row[]) names.set(row.id as string, row.name as string);
  return names;
}

collegeClaimsRouter.post('/', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const parsed = claimBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    zodError(res, parsed.error);
    return;
  }
  const body = parsed.data;
  if (!documentsBelongToUser(body.documents, req.user!.id)) {
    res.status(400).json({ error: 'Documents must be uploaded through the document upload endpoint first' });
    return;
  }
  try {
    const college = await loadCollege(sb, body.college_id);
    if (!college) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const { data: adminRow, error: adminError } = await sb
      .from('college_admins')
      .select('id')
      .eq('college_id', body.college_id)
      .eq('user_id', req.user!.id)
      .maybeSingle();
    if (adminError) throw adminError;
    if (adminRow) {
      res.status(409).json({ error: 'You already administer this college' });
      return;
    }
    const { data: openClaims, error: openError } = await sb
      .from('college_claims')
      .select('id, status')
      .eq('college_id', body.college_id)
      .eq('claimant_id', req.user!.id)
      .in('status', ['pending', 'info_requested']);
    if (openError) throw openError;
    if ((openClaims ?? []).length > 0) {
      res.status(409).json({ error: 'You already have an open claim for this college' });
      return;
    }
    const { data, error } = await sb
      .from('college_claims')
      .insert({
        college_id: body.college_id,
        claimant_id: req.user!.id,
        status: 'pending',
        message: body.message ?? null,
        documents: body.documents,
      })
      .select()
      .single();
    if (error) {
      if ((error as { code?: string }).code === '23505') {
        res.status(409).json({ error: 'You already have an open claim for this college' });
        return;
      }
      throw error;
    }
    const claim = data as Row;
    await writeApprovalEvent(sb, {
      collegeId: body.college_id,
      actorId: req.user!.id,
      action: 'claim_submitted',
      fromStatus: typeof college.status === 'string' ? college.status : null,
      toStatus: typeof college.status === 'string' ? college.status : null,
      metadata: { claim_id: claim.id, documents: body.documents.length },
    });
    await writeApprovalAudit(sb, req.user!.id, 'college.claim.created', 'college_claim', claim.id as string, {
      college_id: body.college_id,
      documents: body.documents.length,
    });
    res.status(201).json({ claim: claimShape(claim, college.name as string) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to submit claim' });
  }
});

collegeClaimsRouter.get('/mine', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const { data, error } = await sb
      .from('college_claims')
      .select('*')
      .eq('claimant_id', req.user!.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const claims = (data ?? []) as Row[];
    const names = await collegeNames(sb, [...new Set(claims.map((c) => c.college_id as string))]);
    res.json({
      claims: claims.map((c) => claimShape(c, names.get(c.college_id as string) ?? null)),
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch your claims' });
  }
});

collegeClaimsRouter.post('/:id/respond', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const claimId = req.params.id;
  if (!uuidSchema.safeParse(claimId).success) {
    res.status(400).json({ error: 'Invalid claim id' });
    return;
  }
  const parsed = respondBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    zodError(res, parsed.error);
    return;
  }
  if (!documentsBelongToUser(parsed.data.documents, req.user!.id)) {
    res.status(400).json({ error: 'Documents must be uploaded through the document upload endpoint first' });
    return;
  }
  try {
    const { data: claimData, error: claimError } = await sb
      .from('college_claims')
      .select('*')
      .eq('id', claimId)
      .maybeSingle();
    if (claimError) throw claimError;
    const claim = (claimData as Row | null) ?? null;
    if (!claim || claim.claimant_id !== req.user!.id) {
      res.status(404).json({ error: 'Claim not found' });
      return;
    }
    if (claim.status !== 'info_requested') {
      res.status(409).json({ error: 'This claim is not waiting for more information' });
      return;
    }
    const update: Row = {
      status: 'pending',
      reason: null,
      documents: mergeDocuments(claim.documents, parsed.data.documents),
    };
    if (parsed.data.message) {
      update.message = claim.message
        ? `${String(claim.message)}\n\n${parsed.data.message}`
        : parsed.data.message;
    }
    const { data, error } = await sb
      .from('college_claims')
      .update(update)
      .eq('id', claimId)
      .select()
      .single();
    if (error) throw error;
    const college = await loadCollege(sb, claim.college_id as string);
    await writeApprovalEvent(sb, {
      collegeId: claim.college_id as string,
      actorId: req.user!.id,
      action: 'claim_info_provided',
      fromStatus: typeof college?.status === 'string' ? college.status : null,
      toStatus: typeof college?.status === 'string' ? college.status : null,
      metadata: { claim_id: claimId, documents: parsed.data.documents.length },
    });
    await writeApprovalAudit(sb, req.user!.id, 'college.claim.info_provided', 'college_claim', claimId, {
      college_id: claim.college_id,
    });
    res.json({ claim: claimShape(data as Row, (college?.name as string) ?? null) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to respond to the claim review request' });
  }
});
