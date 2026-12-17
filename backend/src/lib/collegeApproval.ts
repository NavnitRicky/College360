/**
 * Mandatory college approval workflow (migration 016) — shared helpers.
 *
 * Rule: every new college needs explicit super-admin approval before it
 * is public. Only status='published' is public; draft / pending_review /
 * info_requested / rejected / suspended / archived never are. Intake
 * channels: admin_manual, admin_import, owner_submission, and
 * government_import (reserved; ingestion later, same approval gate).
 *
 * Data verification (verification_status/label), listing approval
 * (status) and ownership verification (college_claims) are three
 * separate things: approving a claim grants college-admin access and
 * never changes status; approving data verification never publishes.
 *
 * Every status transition goes through applyCollegeTransition() so the
 * college_approval_events history row and the audit_logs row are always
 * written together with the status change. Both history writes are
 * best-effort (like the existing audit writes): a missing table
 * pre-migration must not break the action, but failures are logged.
 */
import { z } from 'zod';
import type { getSupabase } from './supabase';
import { notify } from './notifications';
import { collegeKey } from './collegeImport';

export type Row = Record<string, unknown>;
export type Sb = NonNullable<ReturnType<typeof getSupabase>>;

/** Private bucket for owner submission / claim documents (user-created). */
export const SUBMISSION_DOCUMENTS_BUCKET = 'college-submission-documents';
export const MAX_SUBMISSION_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const SUBMISSION_DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);

/**
 * Intake/review columns that must never appear in a public college
 * payload (migration 016 also withholds SELECT on them from the anon /
 * authenticated roles). Public mappers strip these; admin/owner
 * endpoints return them deliberately.
 */
export const PRIVATE_COLLEGE_FIELDS = [
  'intake_channel',
  'submitted_by',
  'submitted_at',
  'approved_by',
  'approved_at',
  'review_reason',
  'submission_documents',
] as const;

/** Copy of a college row without the private intake/review fields. */
export function stripPrivateCollegeFields<T extends Row>(row: T): Row {
  const out: Row = { ...row };
  for (const field of PRIVATE_COLLEGE_FIELDS) delete out[field];
  return out;
}

// ---------------------------------------------------------------------------
// Documents ({ name, storage_path } in the private bucket)
// ---------------------------------------------------------------------------

export const submissionDocumentSchema = z.object({
  name: z.string().trim().min(1).max(255),
  storage_path: z.string().trim().min(1).max(500),
});
export type SubmissionDocument = z.infer<typeof submissionDocumentSchema>;

export const submissionDocumentsSchema = z.array(submissionDocumentSchema).max(20);

/**
 * Documents as stored may be malformed on old rows; normalise defensively
 * to [{ name, storage_path }] and drop anything else.
 */
export function normalizeDocuments(value: unknown): SubmissionDocument[] {
  if (!Array.isArray(value)) return [];
  const out: SubmissionDocument[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const doc = item as Row;
    const storagePath =
      typeof doc.storage_path === 'string'
        ? doc.storage_path
        : typeof doc.path === 'string'
          ? doc.path
          : null;
    if (!storagePath) continue;
    out.push({
      name: typeof doc.name === 'string' && doc.name ? doc.name : storagePath.split('/').pop() ?? 'document',
      storage_path: storagePath,
    });
  }
  return out;
}

/** Append new documents, de-duplicated by storage_path. */
export function mergeDocuments(
  existing: unknown,
  incoming: SubmissionDocument[],
): SubmissionDocument[] {
  const merged = normalizeDocuments(existing);
  const seen = new Set(merged.map((d) => d.storage_path));
  for (const doc of incoming) {
    if (!seen.has(doc.storage_path)) {
      merged.push(doc);
      seen.add(doc.storage_path);
    }
  }
  return merged;
}

/**
 * Upload paths are issued as `<userId>/<uuid>-<file>`; a document whose
 * path does not start with the caller's id was not issued to them and
 * must not be attachable to their submission/claim.
 */
export function documentsBelongToUser(docs: SubmissionDocument[], userId: string): boolean {
  return docs.every((d) => d.storage_path.startsWith(`${userId}/`));
}

// ---------------------------------------------------------------------------
// Storage (signed upload/download URLs; honest null/503 when not set up)
// ---------------------------------------------------------------------------

type StorageBucket = {
  createSignedUploadUrl: (
    path: string,
    expiresIn: number,
  ) => Promise<{
    data: { signedUrl: string; token: string; path: string } | null;
    error: { message: string } | null;
  }>;
  createSignedUrl?: (
    path: string,
    expiresIn: number,
  ) => Promise<{
    data: { signedUrl: string } | null;
    error: { message: string } | null;
  }>;
};

export function getSubmissionBucket(sb: Sb): StorageBucket | null {
  const storage = (sb as unknown as { storage?: { from: (b: string) => StorageBucket } }).storage;
  if (!storage || typeof storage.from !== 'function') return null;
  try {
    return storage.from(SUBMISSION_DOCUMENTS_BUCKET);
  } catch {
    return null;
  }
}

export const SUBMISSION_BUCKET_NOT_READY =
  `Document storage bucket "${SUBMISSION_DOCUMENTS_BUCKET}" is not set up yet. ` +
  'Create a private bucket with that name in the Supabase dashboard ' +
  '(Storage → New bucket, do NOT make it public), then retry.';

/**
 * Attach a short-lived signed download URL to each document. download_url
 * is null when storage is unavailable (bucket not created yet) — the
 * document metadata still returns so the admin sees what was submitted.
 */
export async function documentsWithDownloadUrls(
  sb: Sb,
  value: unknown,
): Promise<Array<SubmissionDocument & { download_url: string | null }>> {
  const docs = normalizeDocuments(value);
  const bucket = getSubmissionBucket(sb);
  return Promise.all(
    docs.map(async (doc) => {
      let downloadUrl: string | null = null;
      if (bucket?.createSignedUrl) {
        try {
          const { data, error } = await bucket.createSignedUrl(doc.storage_path, 3600);
          if (!error && data?.signedUrl) downloadUrl = data.signedUrl;
        } catch {
          downloadUrl = null;
        }
      }
      return { ...doc, download_url: downloadUrl };
    }),
  );
}

// ---------------------------------------------------------------------------
// History + audit (best-effort, logged, never break the action)
// ---------------------------------------------------------------------------

export interface ApprovalEventInput {
  collegeId: string;
  actorId: string | null;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason?: string | null;
  metadata?: Row;
}

export async function writeApprovalEvent(sb: Sb, event: ApprovalEventInput): Promise<void> {
  try {
    const { error } = await sb.from('college_approval_events').insert({
      college_id: event.collegeId,
      actor_id: event.actorId,
      action: event.action,
      from_status: event.fromStatus,
      to_status: event.toStatus,
      reason: event.reason ?? null,
      metadata: event.metadata ?? {},
    });
    if (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to write college approval event', {
        collegeId: event.collegeId,
        action: event.action,
        error: error.message,
      });
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Failed to write college approval event', {
      collegeId: event.collegeId,
      action: event.action,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function writeApprovalAudit(
  sb: Sb,
  userId: string | null,
  action: string,
  entityType: string,
  entityId: string | null,
  metadata: Row = {},
): Promise<void> {
  try {
    const { error } = await sb.from('audit_logs').insert({
      user_id: userId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      metadata,
    });
    if (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to write audit log', { action, error: error.message });
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Failed to write audit log', {
      action,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ---------------------------------------------------------------------------
// Status transitions
// ---------------------------------------------------------------------------

export interface CollegeTransition {
  /** Current college row (must carry id + status). */
  college: Row;
  actorId: string;
  toStatus: string;
  /** Approval-history action: approved / rejected / info_requested / … */
  action: string;
  reason?: string | null;
  metadata?: Row;
  /** Extra college columns to set in the same update (approved_by, …). */
  extraUpdate?: Row;
  /** audit_logs action; defaults to `college.approval.<action>`. */
  auditAction?: string;
}

/**
 * Apply one listing-status transition: update colleges, append the
 * approval-history event, write the audit row. Returns the updated row.
 * Callers validate that the transition is allowed from the current
 * status and send notifications.
 */
export async function applyCollegeTransition(sb: Sb, t: CollegeTransition): Promise<Row> {
  const collegeId = t.college.id as string;
  const fromStatus = typeof t.college.status === 'string' ? t.college.status : null;
  const { data, error } = await sb
    .from('colleges')
    .update({ status: t.toStatus, ...(t.extraUpdate ?? {}) })
    .eq('id', collegeId)
    .select()
    .single();
  if (error) throw error;
  await writeApprovalEvent(sb, {
    collegeId,
    actorId: t.actorId,
    action: t.action,
    fromStatus,
    toStatus: t.toStatus,
    reason: t.reason ?? null,
    metadata: t.metadata ?? {},
  });
  await writeApprovalAudit(sb, t.actorId, t.auditAction ?? `college.approval.${t.action}`, 'college', collegeId, {
    from_status: fromStatus,
    to_status: t.toStatus,
    reason: t.reason ?? null,
    ...(t.metadata ?? {}),
  });
  return data as Row;
}

/** Approve = publish. Only from pending_review / info_requested / draft. */
export const APPROVABLE_FROM = ['pending_review', 'info_requested', 'draft'] as const;

export function approveUpdate(actorId: string): Row {
  return {
    approved_by: actorId,
    approved_at: new Date().toISOString(),
    review_reason: null,
  };
}

// ---------------------------------------------------------------------------
// Review flags (duplicate candidate / missing required fields)
// ---------------------------------------------------------------------------

/**
 * Human-readable reasons a college needs individual admin review and must
 * therefore never be bulk-approved: a duplicate candidate (another
 * college with the same normalised name+city) or a missing name/city/
 * state. `all` is every college's id/name/city/state.
 */
export function collegeFlags(college: Row, all: Row[]): string[] {
  const flags: string[] = [];
  const name = typeof college.name === 'string' ? college.name.trim() : '';
  const city = typeof college.city === 'string' ? college.city.trim() : '';
  const state = typeof college.state === 'string' ? college.state.trim() : '';
  if (!name) flags.push('Missing name');
  if (!city) flags.push('Missing city');
  if (!state) flags.push('Missing state');
  if (name && city) {
    const key = collegeKey(name, city);
    const duplicates = all.filter(
      (c) => c.id !== college.id && collegeKey(c.name, c.city) === key,
    );
    if (duplicates.length > 0) {
      flags.push(
        `Possible duplicate of ${duplicates
          .map((d) => `"${String(d.name ?? '')}" (${String(d.city ?? '')})`)
          .join(', ')}`,
      );
    }
  }
  return flags;
}

/** Other colleges with the same normalised name+city (duplicate candidates). */
export function duplicateCandidates(college: Row, all: Row[]): Row[] {
  if (!college.name || !college.city) return [];
  const key = collegeKey(college.name, college.city);
  return all.filter((c) => c.id !== college.id && collegeKey(c.name, c.city) === key);
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

/** Notify the submitter (if any) about a listing decision. */
export async function notifySubmitter(
  sb: Sb,
  college: Row,
  title: string,
  body: string,
): Promise<void> {
  const submittedBy = typeof college.submitted_by === 'string' ? college.submitted_by : null;
  if (!submittedBy) return;
  await notify(sb, submittedBy, {
    type: 'college_submission',
    title,
    body,
    link: '/my-submissions',
    metadata: { college_id: college.id, status: college.status ?? null },
  });
}
