// Typed fetch client for the College360 Phase 4 admissions API
// (see backend/src/routes/{applications,counselling,cutoffs}.ts).
// Same request pattern as lib/api.ts: on any failure it throws
// ApiClientError and the UI shows an honest error state instead.
// Never returns fake data.

import { API_URL, ApiClientError, authHeaders } from './api'
import type { Paginated, Scholarship, VerificationStatus } from './types'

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

// ---------------------------------------------------------------------------
// Types (mirror supabase/migrations/007_admissions.sql)
// ---------------------------------------------------------------------------

export type ApplicationStatus =
  | 'draft'
  | 'submitted'
  | 'payment_pending'
  | 'under_review'
  | 'documents_required'
  | 'shortlisted'
  | 'interview_scheduled'
  | 'offer_received'
  | 'accepted'
  | 'rejected'
  | 'withdrawn'

export interface AdmissionInformation {
  id: string
  college_id: string
  application_fee: number
  admission_process?: string | null
  eligibility?: string | null
  documents_required: string[]
  counselling_info?: string | null
  application_deadline?: string | null
  application_url?: string | null
  academic_year?: string | null
  verification_status: VerificationStatus
  source_url?: string | null
  created_at?: string
  updated_at?: string
}

export interface Application {
  id: string
  user_id: string
  college_id: string
  course_id?: string | null
  status: ApplicationStatus
  payment_id?: string | null
  application_number: string
  personal_details: Record<string, unknown>
  academic_details: Record<string, unknown>
  created_at?: string
  updated_at?: string
  college_name?: string | null
  college_slug?: string | null
  course_name?: string | null
}

export interface ApplicationDocument {
  id: string
  application_id: string
  document_type: string
  storage_path: string
  file_name: string
  file_size: number
  mime_type: string
  uploaded_by: string
  created_at?: string
}

export interface ApplicationStatusHistory {
  id: string
  application_id: string
  from_status: string | null
  to_status: string
  changed_by?: string | null
  note?: string | null
  created_at?: string
}

export interface ApplicationDetail extends Application {
  documents: ApplicationDocument[]
  history: ApplicationStatusHistory[]
}

export interface CreateApplicationInput {
  college_id: string
  course_id?: string | null
  personal_details: Record<string, unknown>
  academic_details: Record<string, unknown>
}

export interface PaymentOrder {
  order_id: string
  amount: number // paise
  currency: string
  key_id?: string | null
}

export type AllotmentStatus = 'none' | 'allotted' | 'accepted' | 'upgraded' | 'withdrawn'

export interface CounsellingRecord {
  id: string
  user_id: string
  exam: string
  rank?: number | null
  category?: string | null
  year: number
  current_round: number
  allotment_status: AllotmentStatus
  document_verified: boolean
  created_at?: string
  updated_at?: string
}

export interface CounsellingPreference {
  id: string
  record_id: string
  college_id: string
  course_id?: string | null
  preference_order: number
  status: 'pending' | 'allotted' | 'accepted' | 'rejected'
  created_at?: string
  college_name?: string | null
  course_name?: string | null
}

export interface Cutoff {
  id: string
  college_id: string
  course_id?: string | null
  exam: string
  category?: string | null
  year: number
  round?: string | null
  cutoff_rank: number
  source_url?: string | null
  academic_year?: string | null
  verification_status: VerificationStatus
  created_at?: string
  updated_at?: string
}

export const APPLICATION_STATUS_LABELS: Record<ApplicationStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  payment_pending: 'Payment pending',
  under_review: 'Under review',
  documents_required: 'Documents required',
  shortlisted: 'Shortlisted',
  interview_scheduled: 'Interview scheduled',
  offer_received: 'Offer received',
  accepted: 'Accepted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export const apiAdmissions = {
  // Admission information (public read).
  listAdmissionInfo: (collegeId?: string, page = 1, limit = 20) =>
    request<Paginated<AdmissionInformation>>(
      `/api/admission-info${toQuery({ college_id: collegeId, page, limit })}`,
    ),

  // Applications (auth).
  listApplications: (token: string, f: { status?: ApplicationStatus; page?: number; limit?: number } = {}) =>
    request<Paginated<Application>>(
      `/api/applications${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  getApplication: (token: string, id: string) =>
    request<ApplicationDetail>(`/api/applications/${encodeURIComponent(id)}`, {
      headers: authHeaders(token),
    }),

  createApplication: (token: string, input: CreateApplicationInput) =>
    request<Application>('/api/applications', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  updateApplication: (
    token: string,
    id: string,
    input: { personal_details?: Record<string, unknown>; academic_details?: Record<string, unknown> },
  ) =>
    request<Application>(`/api/applications/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  deleteApplication: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/applications/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  submitApplication: (token: string, id: string) =>
    request<Application>(`/api/applications/${encodeURIComponent(id)}/submit`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  createPaymentOrder: (token: string, id: string) =>
    request<PaymentOrder>(`/api/applications/${encodeURIComponent(id)}/create-payment-order`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  verifyPayment: (
    token: string,
    id: string,
    input: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
  ) =>
    request<{ verified: boolean }>(`/api/applications/${encodeURIComponent(id)}/verify-payment`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  withdrawApplication: (token: string, id: string) =>
    request<Application>(`/api/applications/${encodeURIComponent(id)}/withdraw`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  // Documents (auth).
  listDocuments: (token: string, id: string) =>
    request<{ data: ApplicationDocument[] }>(`/api/applications/${encodeURIComponent(id)}/documents`, {
      headers: authHeaders(token),
    }),

  requestUpload: (
    token: string,
    id: string,
    input: { document_type: string; file_name: string; file_size: number; mime_type: string },
  ) =>
    request<{ uploadUrl: string; path: string; token: string }>(
      `/api/applications/${encodeURIComponent(id)}/documents/request-upload`,
      {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify(input),
      },
    ),

  confirmDocument: (
    token: string,
    id: string,
    input: { document_type: string; path: string; file_name: string; file_size: number; mime_type: string },
  ) =>
    request<ApplicationDocument>(`/api/applications/${encodeURIComponent(id)}/documents/confirm`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  // Counselling (auth).
  listCounselling: (token: string, page = 1, limit = 20) =>
    request<Paginated<CounsellingRecord>>(
      `/api/counselling${toQuery({ page, limit })}`,
      { headers: authHeaders(token) },
    ),

  saveCounselling: (
    token: string,
    input: { exam: string; rank?: number | null; category?: string | null; year: number },
  ) =>
    request<CounsellingRecord>('/api/counselling', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  getCounselling: (token: string, id: string) =>
    request<CounsellingRecord>(`/api/counselling/${encodeURIComponent(id)}`, {
      headers: authHeaders(token),
    }),

  updateCounselling: (
    token: string,
    id: string,
    input: {
      current_round?: number
      allotment_status?: AllotmentStatus
      document_verified?: boolean
      rank?: number | null
      category?: string | null
    },
  ) =>
    request<CounsellingRecord>(`/api/counselling/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  listPreferences: (token: string, recordId: string) =>
    request<{ data: CounsellingPreference[] }>(
      `/api/counselling/${encodeURIComponent(recordId)}/preferences`,
      { headers: authHeaders(token) },
    ),

  addPreference: (token: string, recordId: string, input: { college_id: string; course_id?: string | null }) =>
    request<CounsellingPreference>(`/api/counselling/${encodeURIComponent(recordId)}/preferences`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  reorderPreferences: (token: string, recordId: string, preference_ids: string[]) =>
    request<{ data: CounsellingPreference[] }>(
      `/api/counselling/${encodeURIComponent(recordId)}/preferences`,
      {
        method: 'PUT',
        headers: authHeaders(token),
        body: JSON.stringify({ preference_ids }),
      },
    ),

  deletePreference: (token: string, recordId: string, prefId: string) =>
    request<{ ok: boolean }>(
      `/api/counselling/${encodeURIComponent(recordId)}/preferences/${encodeURIComponent(prefId)}`,
      {
        method: 'DELETE',
        headers: authHeaders(token),
      },
    ),

  // Cutoffs (public read; writes are super-admin only).
  listCutoffs: (f: { college_id?: string; course_id?: string; exam?: string; year?: number; page?: number; limit?: number } = {}) =>
    request<Paginated<Cutoff>>(
      `/api/cutoffs${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
    ),

  createCutoff: (
    token: string,
    input: {
      college_id: string
      course_id?: string | null
      exam: string
      category?: string | null
      year: number
      round?: string | null
      cutoff_rank: number
      source_url?: string | null
      academic_year?: string | null
      verification_status?: VerificationStatus
    },
  ) =>
    request<Cutoff>('/api/cutoffs', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  deleteCutoff: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/cutoffs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  // Scholarships reuse the existing Phase 1 endpoint (see lib/api.ts).
  listScholarshipsForTools: (q?: string, category?: string) =>
    request<{ data: Scholarship[] }>(`/api/scholarships${toQuery({ q, category })}`),
}

// ---------------------------------------------------------------------------
// Razorpay Checkout (loaded on demand; never faked in production code).
// The backend creates the order server-side and verifies the payment
// server-side — the frontend only opens Checkout and forwards the
// callback to /verify-payment. A failed verification is never treated
// as paid.
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void }
  }
}

let razorpayScriptPromise: Promise<void> | null = null

export function loadRazorpayScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('Razorpay Checkout needs a browser'))
  if (window.Razorpay) return Promise.resolve()
  if (razorpayScriptPromise) return razorpayScriptPromise
  razorpayScriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => {
      razorpayScriptPromise = null
      reject(new Error('Could not load the Razorpay payment window. Check your connection and try again.'))
    }
    document.body.appendChild(script)
  })
  return razorpayScriptPromise
}

export interface RazorpayCheckoutOptions {
  keyId: string
  orderId: string
  amountPaise: number
  currency: string
  name: string
  description: string
  prefill?: { name?: string; email?: string; contact?: string }
  onSuccess: (resp: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => void
  onDismiss?: () => void
}

export function openRazorpayCheckout(opts: RazorpayCheckoutOptions): void {
  if (!window.Razorpay) throw new Error('Razorpay Checkout is not loaded yet')
  const checkout = new window.Razorpay({
    key: opts.keyId,
    amount: opts.amountPaise,
    currency: opts.currency,
    name: opts.name,
    description: opts.description,
    order_id: opts.orderId,
    prefill: opts.prefill ?? {},
    theme: { color: '#0B1F4B' },
    handler: (resp: unknown) => {
      opts.onSuccess(resp as { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string })
    },
    modal: {
      ondismiss: () => {
        opts.onDismiss?.()
      },
    },
  })
  checkout.open()
}
