// Typed fetch client for College360's mandatory college approval workflow:
// owner college submissions, ownership claims, the super-admin review queue
// and the claims queue. Same fetch pattern as ./apiDiscoveryAdmin.ts: base
// URL from VITE_API_URL, ApiClientError on any failure, honest errors
// instead of fake data. Every call needs a Supabase JWT (Bearer), passed in
// by the caller.
//
// Approval rule: a college is public ONLY when its status is 'published'
// (displayed as "Approved"). Every other status stays out of Explore,
// search and listings until a super admin approves it.
import { API_URL, ApiClientError, authHeaders } from './api'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new ApiClientError(
      'Could not reach the College360 server. Check your connection and that the backend is running.',
      0,
    )
  }
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body && typeof (body as { error: unknown }).error === 'string'
        ? (body as { error: string }).error
        : body && typeof body === 'object' && 'message' in body && typeof (body as { message: unknown }).message === 'string'
          ? (body as { message: string }).message
          : `Request failed (${res.status})`
    throw new ApiClientError(msg, res.status)
  }
  return body as T
}

function toQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v))
  }
  const s = qs.toString()
  return s ? `?${s}` : ''
}

const enc = encodeURIComponent

// ---------------------------------------------------------------------------
// Status / channel / flag labels (shared by owner + admin UI)
// ---------------------------------------------------------------------------

export type CollegeStatus =
  | 'draft'
  | 'pending_review'
  | 'published'
  | 'info_requested'
  | 'rejected'
  | 'suspended'
  | 'archived'

/** Display labels — 'published' is shown as "Approved" everywhere. */
export const COLLEGE_STATUS_LABELS: Record<CollegeStatus, string> = {
  draft: 'Draft',
  pending_review: 'Pending review',
  published: 'Approved',
  info_requested: 'Info requested',
  rejected: 'Rejected',
  suspended: 'Suspended',
  archived: 'Archived',
}

/** Badge tones, matching components/ui/badge.tsx. */
export type BadgeTone = 'default' | 'navy' | 'blue' | 'violet' | 'cyan' | 'green' | 'amber' | 'red' | 'outline'

export const COLLEGE_STATUS_TONES: Record<CollegeStatus, BadgeTone> = {
  draft: 'default',
  pending_review: 'amber',
  published: 'green',
  info_requested: 'blue',
  rejected: 'red',
  suspended: 'red',
  archived: 'default',
}

function prettify(value: string): string {
  const s = value.replace(/[_-]+/g, ' ').trim()
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : value
}

export function collegeStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown'
  return (COLLEGE_STATUS_LABELS as Record<string, string>)[status] ?? prettify(status)
}

export function collegeStatusTone(status: string | null | undefined): BadgeTone {
  if (!status) return 'default'
  return (COLLEGE_STATUS_TONES as Record<string, BadgeTone>)[status] ?? 'default'
}

/** Intake channels — how a college entered the review queue. */
export const INTAKE_CHANNELS = [
  { value: 'admin_manual', label: 'Admin manual' },
  { value: 'admin_import', label: 'Admin import' },
  { value: 'owner_submission', label: 'Owner submission' },
  { value: 'government_import', label: 'Government import' },
] as const

const CHANNEL_LABELS: Record<string, string> = {
  admin_manual: 'Admin manual',
  manual: 'Admin manual',
  admin: 'Admin manual',
  admin_import: 'Admin import',
  import: 'Admin import',
  bulk_import: 'Admin import',
  owner_submission: 'Owner submission',
  owner: 'Owner submission',
  submission: 'Owner submission',
  government_import: 'Government import',
  government: 'Government import',
  gov_import: 'Government import',
  official_import: 'Government import',
}

export function channelLabel(channel: string | null | undefined): string {
  if (!channel) return '—'
  return CHANNEL_LABELS[channel] ?? prettify(channel)
}

const FLAG_LABELS: Record<string, string> = {
  possible_duplicate: 'Possible duplicate',
  duplicate: 'Possible duplicate',
  duplicate_candidate: 'Possible duplicate',
  missing_documents: 'Missing documents',
  no_documents: 'No documents',
  incomplete: 'Incomplete details',
  incomplete_details: 'Incomplete details',
  unverified_source: 'Unverified source',
  missing_contact: 'Missing contact details',
  invalid_website: 'Website looks invalid',
}

export function flagLabel(flag: string): string {
  return FLAG_LABELS[flag] ?? prettify(flag)
}

/** Claim statuses. Approving a claim grants college-admin access; it does
 *  not change the college's listing approval. */
export const CLAIM_STATUS_LABELS: Record<string, string> = {
  pending: 'Pending review',
  pending_review: 'Pending review',
  info_requested: 'Info requested',
  approved: 'Approved',
  rejected: 'Rejected',
}

const CLAIM_STATUS_TONES: Record<string, BadgeTone> = {
  pending: 'amber',
  pending_review: 'amber',
  info_requested: 'blue',
  approved: 'green',
  rejected: 'red',
}

export function claimStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown'
  return CLAIM_STATUS_LABELS[status] ?? prettify(status)
}

export function claimStatusTone(status: string | null | undefined): BadgeTone {
  if (!status) return 'default'
  return CLAIM_STATUS_TONES[status] ?? 'default'
}

const HISTORY_ACTION_LABELS: Record<string, string> = {
  submitted: 'Submitted for review',
  created: 'Created',
  approved: 'Approved',
  rejected: 'Rejected',
  info_requested: 'Information requested',
  responded: 'Owner responded',
  suspended: 'Suspended',
  reinstated: 'Reinstated',
  archived: 'Archived',
  bulk_approved: 'Approved (bulk)',
  edited: 'Edited',
}

export function historyActionLabel(action: string | null | undefined): string {
  if (!action) return 'Status change'
  return HISTORY_ACTION_LABELS[action] ?? prettify(action)
}

// ---------------------------------------------------------------------------
// Shapes (mirror the approval API contract)
// ---------------------------------------------------------------------------

export interface SubmissionDocument {
  name: string
  storage_path: string
  download_url?: string | null
}

export interface CollegeSubmissionInput {
  name: string
  city: string
  state: string
  district?: string
  type?: string
  affiliation?: string
  website?: string
  email?: string
  phone?: string
  established_year?: number
  description?: string
  message?: string
  documents?: SubmissionDocument[]
}

export interface MySubmission {
  id: string
  name: string
  city: string
  state: string
  status: CollegeStatus | string
  review_reason?: string | null
  submitted_at?: string | null
  documents?: SubmissionDocument[]
}

export interface MyClaim {
  id: string
  college_id: string
  college_name: string
  status: string
  reason?: string | null
  created_at?: string | null
}

export interface ReviewQueueRow {
  id: string
  name: string
  city: string
  state: string
  status: CollegeStatus | string
  intake_channel?: string | null
  submitted_by?: string | null
  submitted_at?: string | null
  source_name?: string | null
  flagged?: boolean
  flags?: string[]
}

export interface ReviewQueueResponse {
  colleges: ReviewQueueRow[]
  total: number
  page: number
  limit: number
}

/** Full college record as returned by the review workspace endpoint.
 *  Known fields are typed; anything else the backend sends passes through. */
export interface ReviewCollege {
  id: string
  name: string
  slug?: string | null
  city?: string | null
  state?: string | null
  district?: string | null
  type?: string | null
  stream?: string[] | string | null
  description?: string | null
  affiliation?: string | null
  website?: string | null
  email?: string | null
  phone?: string | null
  address?: string | null
  established_year?: number | null
  naac_grade?: string | null
  nirf_rank?: number | null
  status?: CollegeStatus | string | null
  intake_channel?: string | null
  submitted_by?: string | null
  submitted_at?: string | null
  source_name?: string | null
  submission_message?: string | null
  message?: string | null
  review_reason?: string | null
  flagged?: boolean
  flags?: string[]
  submission_documents?: SubmissionDocument[]
  created_at?: string | null
  updated_at?: string | null
  [key: string]: unknown
}

export interface DuplicateCandidate {
  id: string
  name: string
  city?: string | null
  state?: string | null
  status?: CollegeStatus | string | null
}

export interface ApprovalHistoryEntry {
  id: string
  action: string
  from_status?: string | null
  to_status?: string | null
  reason?: string | null
  actor_id?: string | null
  created_at?: string | null
}

export interface ReviewDetailResponse {
  college: ReviewCollege
  duplicates: DuplicateCandidate[]
  history: ApprovalHistoryEntry[]
}

export interface BulkApproveResult {
  id: string
  outcome: 'approved' | 'skipped_flagged' | 'error' | string
  flags?: string[]
  error?: string
}

export interface BulkApproveResponse {
  results: BulkApproveResult[]
  approved_count: number
  skipped_count: number
}

export interface AdminClaim {
  id: string
  college_id: string
  college_name: string
  claimant_id: string
  status: string
  message?: string | null
  reason?: string | null
  documents?: SubmissionDocument[]
  created_at?: string | null
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export const approvalApi = {
  // --- Owner: supporting-document upload grant ---
  requestDocumentUpload: (
    token: string,
    input: { file_name: string; content_type: string },
  ) =>
    request<{ storage_path: string; upload_url: string; token?: string }>(
      '/api/college-submissions/documents/upload-url',
      { method: 'POST', headers: authHeaders(token), body: JSON.stringify(input) },
    ),

  // --- Owner: college submissions ---
  createSubmission: (token: string, input: CollegeSubmissionInput) =>
    request<{ college: MySubmission }>('/api/college-submissions', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  mySubmissions: (token: string) =>
    request<{ submissions: MySubmission[] }>('/api/college-submissions/mine', {
      headers: authHeaders(token),
    }),

  respondToSubmission: (
    token: string,
    id: string,
    input: { message?: string; documents?: SubmissionDocument[] },
  ) =>
    request<{ college?: MySubmission }>(`/api/college-submissions/${enc(id)}/respond`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  // --- Owner: ownership claims ---
  createClaim: (
    token: string,
    input: { college_id: string; message?: string; documents?: SubmissionDocument[] },
  ) =>
    request<{ claim: MyClaim }>('/api/college-claims', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  myClaims: (token: string) =>
    request<{ claims: MyClaim[] }>('/api/college-claims/mine', {
      headers: authHeaders(token),
    }),

  respondToClaim: (
    token: string,
    id: string,
    input: { message?: string; documents?: SubmissionDocument[] },
  ) =>
    request<{ claim?: MyClaim }>(`/api/college-claims/${enc(id)}/respond`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  // --- Super admin: review queue ---
  reviewQueue: (
    token: string,
    f: { status?: string; channel?: string; q?: string; page?: number; limit?: number } = {},
  ) =>
    request<ReviewQueueResponse>(`/api/admin/review-queue${toQuery(f)}`, {
      headers: authHeaders(token),
    }),

  reviewDetail: (token: string, collegeId: string) =>
    request<ReviewDetailResponse>(`/api/admin/review-queue/${enc(collegeId)}`, {
      headers: authHeaders(token),
    }),

  approveCollege: (token: string, collegeId: string) =>
    request<{ college?: ReviewCollege }>(`/api/admin/review-queue/${enc(collegeId)}/approve`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({}),
    }),

  rejectCollege: (token: string, collegeId: string, reason: string) =>
    request<{ college?: ReviewCollege }>(`/api/admin/review-queue/${enc(collegeId)}/reject`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ reason }),
    }),

  requestCollegeInfo: (token: string, collegeId: string, message: string) =>
    request<{ college?: ReviewCollege }>(`/api/admin/review-queue/${enc(collegeId)}/request-info`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ message }),
    }),

  suspendCollege: (token: string, collegeId: string, reason: string) =>
    request<{ college?: ReviewCollege }>(`/api/admin/review-queue/${enc(collegeId)}/suspend`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ reason }),
    }),

  reinstateCollege: (token: string, collegeId: string) =>
    request<{ college?: ReviewCollege }>(`/api/admin/review-queue/${enc(collegeId)}/reinstate`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({}),
    }),

  bulkApprove: (token: string, ids: string[]) =>
    request<BulkApproveResponse>('/api/admin/review-queue/bulk-approve', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ ids }),
    }),

  // --- Super admin: claims queue ---
  adminClaims: (token: string, status?: string) =>
    request<{ claims: AdminClaim[] }>(`/api/admin/claims${toQuery({ status })}`, {
      headers: authHeaders(token),
    }),

  approveClaim: (token: string, id: string) =>
    request<{ claim?: AdminClaim }>(`/api/admin/claims/${enc(id)}/approve`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({}),
    }),

  rejectClaim: (token: string, id: string, reason: string) =>
    request<{ claim?: AdminClaim }>(`/api/admin/claims/${enc(id)}/reject`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ reason }),
    }),

  requestClaimInfo: (token: string, id: string, message: string) =>
    request<{ claim?: AdminClaim }>(`/api/admin/claims/${enc(id)}/request-info`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ message }),
    }),
}

// ---------------------------------------------------------------------------
// Document upload helper — mirrors the application-document pattern in
// pages/ApplicationDetail.tsx: ask the backend for a signed upload URL,
// then PUT the file bytes straight to storage. A 503 from the backend
// (storage bucket not configured) surfaces as an honest ApiClientError;
// the file is never silently dropped.
// ---------------------------------------------------------------------------

export const ACCEPTED_DOCUMENT_MIME = ['application/pdf', 'image/jpeg', 'image/png']
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

export async function uploadSubmissionDocument(
  token: string,
  file: File,
): Promise<SubmissionDocument> {
  const grant = await approvalApi.requestDocumentUpload(token, {
    file_name: file.name,
    content_type: file.type,
  })
  if (!grant.upload_url || !grant.storage_path) {
    throw new ApiClientError(
      'The server did not return an upload URL. Document storage may not be configured yet.',
      503,
    )
  }
  let put: Response
  try {
    put = await fetch(grant.upload_url, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
  } catch {
    throw new ApiClientError(
      'Upload failed — could not reach the storage service. Check your connection and try again.',
      0,
    )
  }
  if (!put.ok) {
    throw new ApiClientError(
      `Upload to storage failed (${put.status}). The signed URL may have expired — try again.`,
      put.status,
    )
  }
  return { name: file.name, storage_path: grant.storage_path }
}
