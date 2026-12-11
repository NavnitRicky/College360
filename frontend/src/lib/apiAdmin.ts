// Typed fetch client for the Phase 5 admin dashboards (college admin +
// super admin). Fetch pattern copied from ./api.ts: base URL from
// VITE_API_URL, ApiClientError on any failure, honest error states in
// the UI instead of fake data. All calls need a Supabase JWT.
import { API_URL, ApiClientError, authHeaders } from './api'
import type { Paginated } from './types'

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

// --- Shared shapes -----------------------------------------------------------

export interface AdminCollegeSummary {
  id: string
  name: string
  slug: string
  verification_status: string
}

export interface CollegeOverview {
  college: AdminCollegeSummary
  counts: {
    courses: number
    applications: number
    applications_available: boolean
    reviews: number
    events: number
    saved_by_users: number
  }
  latest_applications: AdminApplication[]
}

export interface CollegeCourseLink {
  id: string
  college_id: string
  course_id: string
  specialization_id: string | null
  fees_annual: number | null
  intake: number | null
  duration_years: number | null
  eligibility: string | null
  course?: { id: string; name: string; category: string; degree?: string | null } | null
  fees?: {
    tuition_annual: number | null
    hostel_annual: number | null
    mess_annual: number | null
    exam_fee: number | null
    transport_annual: number | null
    other_charges: number | null
    academic_year: string | null
  } | null
  created_at?: string
}

export interface CourseFeesInput {
  tuition_annual?: number | null
  hostel_annual?: number | null
  mess_annual?: number | null
  exam_fee?: number | null
  transport_annual?: number | null
  other_charges?: number | null
  academic_year?: string | null
}

export interface AdminApplication {
  id: string
  college_id: string
  user_id: string
  course_id?: string | null
  status: string
  created_at?: string
  updated_at?: string
}

export interface AdminReview {
  id: string
  college_id: string
  user_id: string | null
  rating: number
  title: string | null
  body: string | null
  created_at?: string
  college_response?: {
    id: string
    body: string
    created_by: string | null
    created_at?: string
  } | null
  flagged?: boolean
}

export interface CollegeEvent {
  id: string
  college_id: string
  title: string
  description: string | null
  event_type: string | null
  event_date: string | null
  location: string | null
  registration_url: string | null
  created_at?: string
}

export interface CollegeAnalytics {
  applications_by_status: Record<string, number>
  applications_available: boolean
  reviews: { count: number; average_rating: number | null }
  saved_by_users: number
}

export interface CollegeProfileInput {
  description?: string | null
  website?: string | null
  email?: string | null
  phone?: string | null
  address?: string | null
  hostel_available?: boolean
}

/** Allowed next statuses per current status (mirrors the backend map). */
export const APPLICATION_NEXT: Record<string, string[]> = {
  draft: ['under_review', 'documents_required', 'rejected'],
  submitted: ['under_review', 'documents_required', 'rejected'],
  under_review: ['documents_required', 'shortlisted', 'interview_scheduled', 'rejected'],
  documents_required: ['under_review', 'rejected'],
  shortlisted: ['interview_scheduled', 'offer_received', 'rejected'],
  interview_scheduled: ['offer_received', 'rejected'],
  offer_received: ['accepted', 'rejected'],
  accepted: [],
  rejected: [],
}

export const APPLICATION_STATUSES = [
  'draft',
  'submitted',
  'under_review',
  'documents_required',
  'shortlisted',
  'interview_scheduled',
  'offer_received',
  'accepted',
  'rejected',
]

export interface SuperAdminOverview {
  users: number
  students: number
  alumni: number
  colleges: number
  applications?: number
  sessions?: number
  session_bookings?: number
  pending_verifications: number
  pending_student_verifications: number
  pending_institution_verifications: number
  open_reports: number
  payments_by_status: Record<string, { count: number; total_amount: number }>
  payments_available: boolean
}

export interface AdminUserRow {
  user_id: string
  name: string | null
  college_id: string | null
  college_name: string | null
  role: 'student' | 'alumni'
  verified: boolean
  created_at?: string
}

export interface AdminCollegeRow {
  id: string
  name: string
  slug: string
  type: string
  state: string
  city: string
  verification_status: string
  /** Audit/redesign: direct applications only when true (default false). */
  participating?: boolean
  created_at?: string
}

export interface StudentVerificationRow {
  id: string
  user_id: string
  college_id: string | null
  document_url: string | null
  status: 'pending' | 'approved' | 'rejected'
  reviewed_by: string | null
  created_at?: string
}

export interface InstitutionVerificationRow {
  id: string
  college_id: string
  requested_by: string
  status: 'pending' | 'approved' | 'rejected'
  documents: Array<{ name?: string; url: string }>
  reviewed_by: string | null
  reason: string | null
  created_at?: string
}

export interface AdminReportRow {
  id: string
  kind: 'general' | 'review'
  reporter_id?: string
  target_type?: string
  target_id?: string
  review_id?: string
  reason: string
  status: 'pending' | 'reviewed' | 'dismissed'
  created_at?: string
}

export interface AdminPaymentRow {
  id: string
  user_id: string
  purpose: string
  purpose_id: string | null
  amount: number
  currency: string
  status: string
  created_at?: string
}

export interface RefundRow {
  id: string
  payment_id: string | null
  user_id: string
  amount: number
  reason: string | null
  status: 'pending' | 'approved' | 'rejected' | 'processed'
  created_at?: string
}

export interface AuditLogRow {
  id: string
  user_id: string | null
  action: string
  entity_type: string | null
  entity_id: string | null
  metadata: Record<string, unknown>
  created_at?: string
}

export const adminApi = {
  // --- College admin (/api/college-admin/:collegeId) ---
  collegeOverview: (token: string, collegeId: string) =>
    request<CollegeOverview>(`/api/college-admin/${encodeURIComponent(collegeId)}/overview`, {
      headers: authHeaders(token),
    }),

  updateCollegeProfile: (token: string, collegeId: string, input: CollegeProfileInput) =>
    request<Record<string, unknown>>(`/api/college-admin/${encodeURIComponent(collegeId)}/profile`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  listCollegeCourses: (token: string, collegeId: string) =>
    request<{ data: CollegeCourseLink[] }>(`/api/college-admin/${encodeURIComponent(collegeId)}/courses`, {
      headers: authHeaders(token),
    }),

  addCollegeCourse: (
    token: string,
    collegeId: string,
    input: {
      course_id: string
      specialization_id?: string | null
      fees_annual?: number | null
      intake?: number | null
      duration_years?: number | null
      eligibility?: string | null
      fees?: CourseFeesInput
    },
  ) =>
    request<CollegeCourseLink>(`/api/college-admin/${encodeURIComponent(collegeId)}/courses`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  updateCollegeCourse: (
    token: string,
    collegeId: string,
    id: string,
    input: {
      fees_annual?: number | null
      intake?: number | null
      duration_years?: number | null
      eligibility?: string | null
      fees?: CourseFeesInput
    },
  ) =>
    request<CollegeCourseLink>(`/api/college-admin/${encodeURIComponent(collegeId)}/courses/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  deleteCollegeCourse: (token: string, collegeId: string, id: string) =>
    request<{ ok: boolean }>(`/api/college-admin/${encodeURIComponent(collegeId)}/courses/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  listCollegeApplications: (
    token: string,
    collegeId: string,
    f: { status?: string; page?: number; limit?: number } = {},
  ) =>
    request<Paginated<AdminApplication>>(
      `/api/college-admin/${encodeURIComponent(collegeId)}/applications${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  changeApplicationStatus: (token: string, collegeId: string, applicationId: string, to_status: string, note?: string | null) =>
    request<AdminApplication>(
      `/api/college-admin/${encodeURIComponent(collegeId)}/applications/${encodeURIComponent(applicationId)}/status`,
      {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ to_status, note: note ?? null }),
      },
    ),

  listCollegeReviews: (token: string, collegeId: string, page = 1, limit = 20) =>
    request<Paginated<AdminReview>>(
      `/api/college-admin/${encodeURIComponent(collegeId)}/reviews${toQuery({ page, limit })}`,
      { headers: authHeaders(token) },
    ),

  respondToReview: (token: string, collegeId: string, reviewId: string, body: string) =>
    request<{ id: string; body: string }>(
      `/api/college-admin/${encodeURIComponent(collegeId)}/reviews/${encodeURIComponent(reviewId)}/respond`,
      {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ body }),
      },
    ),

  listCollegeEvents: (token: string, collegeId: string, page = 1, limit = 20) =>
    request<Paginated<CollegeEvent>>(
      `/api/college-admin/${encodeURIComponent(collegeId)}/events${toQuery({ page, limit })}`,
      { headers: authHeaders(token) },
    ),

  createCollegeEvent: (
    token: string,
    collegeId: string,
    input: {
      title: string
      description?: string | null
      event_type?: string | null
      event_date?: string | null
      location?: string | null
      registration_url?: string | null
    },
  ) =>
    request<CollegeEvent>(`/api/college-admin/${encodeURIComponent(collegeId)}/events`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  deleteCollegeEvent: (token: string, collegeId: string, eventId: string) =>
    request<{ ok: boolean }>(`/api/college-admin/${encodeURIComponent(collegeId)}/events/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  collegeAnalytics: (token: string, collegeId: string) =>
    request<CollegeAnalytics>(`/api/college-admin/${encodeURIComponent(collegeId)}/analytics`, {
      headers: authHeaders(token),
    }),

  requestInstitutionVerification: (token: string, collegeId: string, documents: Array<{ name?: string; url: string }>) =>
    request<InstitutionVerificationRow>(`/api/college-admin/${encodeURIComponent(collegeId)}/verify-request`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ documents }),
    }),

  // --- Super admin (/api/admin) ---
  superOverview: (token: string) =>
    request<SuperAdminOverview>('/api/admin/overview', { headers: authHeaders(token) }),

  listAdminUsers: (token: string, f: { q?: string; role?: string; page?: number; limit?: number } = {}) =>
    request<Paginated<AdminUserRow>>(
      `/api/admin/users${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  listAdminColleges: (token: string, f: { verification_status?: string; page?: number; limit?: number } = {}) =>
    request<Paginated<AdminCollegeRow>>(
      `/api/admin/colleges${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  verifyCollege: (token: string, collegeId: string, status: 'approved' | 'rejected', reason?: string | null) =>
    request<AdminCollegeRow>(`/api/admin/colleges/${encodeURIComponent(collegeId)}/verify`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ status, reason: reason ?? null }),
    }),

  /** Audit/redesign: mark a college as participating in direct applications (or not). */
  setCollegeParticipating: (token: string, collegeId: string, participating: boolean) =>
    request<AdminCollegeRow>(`/api/admin/colleges/${encodeURIComponent(collegeId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ participating }),
    }),

  listStudentVerifications: (token: string, f: { status?: string; page?: number; limit?: number } = {}) =>
    request<Paginated<StudentVerificationRow>>(
      `/api/admin/verifications${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  reviewStudentVerification: (token: string, id: string, status: 'approved' | 'rejected', reason?: string | null) =>
    request<StudentVerificationRow>(`/api/admin/verifications/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ status, reason: reason ?? null }),
    }),

  listInstitutionVerifications: (token: string, f: { status?: string; page?: number; limit?: number } = {}) =>
    request<Paginated<InstitutionVerificationRow>>(
      `/api/admin/institution-verifications${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  reviewInstitutionVerification: (token: string, id: string, status: 'approved' | 'rejected', reason?: string | null) =>
    request<InstitutionVerificationRow>(`/api/admin/institution-verifications/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ status, reason: reason ?? null }),
    }),

  listReports: (token: string, f: { status?: string; kind?: string; page?: number; limit?: number } = {}) =>
    request<Paginated<AdminReportRow>>(
      `/api/admin/reports${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  reviewReport: (
    token: string,
    id: string,
    input: { status: 'reviewed' | 'dismissed'; action?: 'none' | 'delete_content'; kind?: 'general' | 'review' },
  ) =>
    request<AdminReportRow>(`/api/admin/reports/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  listAdminReviews: (token: string, f: { college_id?: string; flagged?: boolean; page?: number; limit?: number } = {}) =>
    request<Paginated<AdminReview>>(
      `/api/admin/reviews${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  deleteAdminReview: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/admin/reviews/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  listPayments: (token: string, f: { status?: string; purpose?: string; page?: number; limit?: number } = {}) =>
    request<Paginated<AdminPaymentRow>>(
      `/api/admin/payments${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  createRefund: (token: string, input: { payment_id: string; amount: number; reason?: string | null }) =>
    request<RefundRow>('/api/admin/refunds', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  reviewRefund: (token: string, id: string, status: 'approved' | 'rejected' | 'processed', reason?: string | null) =>
    request<RefundRow>(`/api/admin/refunds/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ status, reason: reason ?? null }),
    }),

  listAuditLogs: (token: string, f: { action?: string; entity_type?: string; page?: number; limit?: number } = {}) =>
    request<Paginated<AuditLogRow>>(
      `/api/admin/audit-logs${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  adminSettings: (token: string) =>
    request<{ superAdminConfigured: boolean }>('/api/admin/settings', { headers: authHeaders(token) }),
}
