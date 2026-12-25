// Typed fetch client for Verified Student Connect (Stage C frontend).
// Backend: /api/student-connect (routes/studentConnect.ts, Stages A+B).
// Same house pattern as lib/apiMentoring.ts / lib/apiApproval.ts: base URL
// from VITE_API_URL, Bearer JWT from AuthContext getToken, ApiClientError
// on failure — never fake data. Prices/status are always server-side;
// money is integer paise everywhere.
import { API_URL, ApiClientError, authHeaders } from './api'
import type { Paginated } from './types'
import type { BadgeTone, SubmissionDocument } from './apiApproval'

export type { SubmissionDocument }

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

const enc = encodeURIComponent
const BASE = '/api/student-connect'

// ---------------------------------------------------------------------------
// Constants (mirror backend lib/studentConnect.ts + studentConnectPremium.ts)
// ---------------------------------------------------------------------------

export const SC_CATEGORIES = [
  { value: 'admission_process', label: 'Admission Process' },
  { value: 'course_branch_selection', label: 'Course and Branch Selection' },
  { value: 'placements_careers', label: 'Placements and Career Opportunities' },
  { value: 'campus_life', label: 'Campus Life' },
  { value: 'hostel_accommodation', label: 'Hostel and Accommodation' },
  { value: 'scholarships_fees', label: 'Scholarships and Fees' },
  { value: 'faculty_academics', label: 'Faculty and Academics' },
  { value: 'internships', label: 'Internships' },
  { value: 'personal_experience', label: 'Personal Experience' },
  { value: 'other', label: 'Other' },
] as const
export type ScCategory = (typeof SC_CATEGORIES)[number]['value']

export function categoryLabel(value: string | null | undefined): string {
  return SC_CATEGORIES.find((c) => c.value === value)?.label ?? prettify(value)
}

export const DURATION_MODELS = ['per_minute', 'thirty_min', 'hourly'] as const
export type DurationModel = (typeof DURATION_MODELS)[number]
export type ConsultationDurationModel = DurationModel | 'subscription'

export const DURATION_MODEL_LABELS: Record<ConsultationDurationModel, string> = {
  per_minute: 'Per minute',
  thirty_min: '30 minutes',
  hourly: '60 minutes (hourly)',
  subscription: 'Subscription minutes',
}

export const PER_MINUTE_MIN = 5
export const PER_MINUTE_MAX = 120
export const SUBSCRIPTION_MIN = 5
export const SUBSCRIPTION_MAX = 120

export type AvailabilityStatus = 'available' | 'busy' | 'offline'
export const AVAILABILITY_LABELS: Record<AvailabilityStatus, string> = {
  available: 'Available now',
  busy: 'Busy',
  offline: 'Offline',
}

export type MentorVerificationStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'info_requested'
  | 'suspended'

export type BookingStatus =
  | 'payment_pending'
  | 'confirmed'
  | 'mentor_notified'
  | 'accepted'
  | 'contact_pending'
  | 'consultation_started'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'refund_pending'
  | 'refunded'
  | 'sla_breached'

export type FreeRequestStatus = 'pending' | 'accepted' | 'declined' | 'cancelled'

function prettify(value: string | null | undefined): string {
  if (!value) return 'Unknown'
  const s = value.replace(/[_-]+/g, ' ').trim()
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : value
}

export const VERIFICATION_LABELS: Record<MentorVerificationStatus, string> = {
  pending: 'Pending verification',
  approved: 'Verified mentor',
  rejected: 'Not approved',
  info_requested: 'More information requested',
  suspended: 'Suspended',
}
const VERIFICATION_TONES: Record<string, BadgeTone> = {
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
  info_requested: 'blue',
  suspended: 'red',
}
export const verificationLabel = (s: string | null | undefined) =>
  (VERIFICATION_LABELS as Record<string, string>)[s ?? ''] ?? prettify(s)
export const verificationTone = (s: string | null | undefined): BadgeTone =>
  VERIFICATION_TONES[s ?? ''] ?? 'default'

export const BOOKING_LABELS: Record<BookingStatus, string> = {
  payment_pending: 'Payment pending',
  confirmed: 'Confirmed',
  mentor_notified: 'Mentor notified',
  accepted: 'Accepted by mentor',
  contact_pending: 'Awaiting contact',
  consultation_started: 'Consultation in progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
  expired: 'Expired',
  refund_pending: 'Refund pending',
  refunded: 'Refunded',
  sla_breached: 'Response deadline missed',
}
const BOOKING_TONES: Record<string, BadgeTone> = {
  payment_pending: 'amber',
  confirmed: 'blue',
  mentor_notified: 'blue',
  accepted: 'cyan',
  contact_pending: 'cyan',
  consultation_started: 'violet',
  completed: 'green',
  cancelled: 'default',
  expired: 'default',
  refund_pending: 'amber',
  refunded: 'default',
  sla_breached: 'red',
}
export const bookingLabel = (s: string | null | undefined) =>
  (BOOKING_LABELS as Record<string, string>)[s ?? ''] ?? prettify(s)
export const bookingTone = (s: string | null | undefined): BadgeTone =>
  BOOKING_TONES[s ?? ''] ?? 'default'

export const FREE_REQUEST_LABELS: Record<FreeRequestStatus, string> = {
  pending: 'Waiting for a mentor',
  accepted: 'Accepted',
  declined: 'Declined',
  cancelled: 'Cancelled',
}
const FREE_TONES: Record<string, BadgeTone> = {
  pending: 'amber',
  accepted: 'green',
  declined: 'red',
  cancelled: 'default',
}
export const freeRequestLabel = (s: string | null | undefined) =>
  (FREE_REQUEST_LABELS as Record<string, string>)[s ?? ''] ?? prettify(s)
export const freeRequestTone = (s: string | null | undefined): BadgeTone =>
  FREE_TONES[s ?? ''] ?? 'default'

export const availabilityTone = (s: string | null | undefined): BadgeTone =>
  s === 'available' ? 'green' : s === 'busy' ? 'amber' : 'default'

/** Paise -> ₹ display that keeps ₹0 honest (unlike formatPrice's "Free"). */
export function formatMoneyPaise(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '—'
  const rupees = paise / 100
  return `₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: Number.isInteger(rupees) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

// ---------------------------------------------------------------------------
// Shapes (mirror backend mappers exactly)
// ---------------------------------------------------------------------------

export interface ScCollegeSummary {
  id: string
  name: string | null
  slug: string | null
  type: string | null
  city: string | null
  state: string | null
  logo_url: string | null
  cover_image_url: string | null
}

export interface ResolvedPrice {
  duration_model: DurationModel
  enabled: boolean
  price_paise: number | null
  source: 'college_category' | 'college' | 'category' | 'global' | 'settings_default' | null
}

export interface CollegeConnectSummary {
  college: ScCollegeSummary
  free_connect_enabled: boolean
  premium_enabled: boolean
  premium_booking_available: boolean
  subscription_enabled: boolean
  sla_hours: number
  mentor_count: number
  categories: string[]
  category_options: { value: string; label: string }[]
  pricing: ResolvedPrice[]
  cancellation_policy: string | null
  refund_policy: string | null
}

export interface AvailabilitySlot {
  day_of_week: number
  start_time: string
  end_time: string
}

/** Public whitelist mentor shape (backend publicMentor). */
export interface ScMentor {
  id: string
  college_id: string | null
  college_name: string | null
  full_name: string | null
  photo_url: string | null
  course: string | null
  branch: string | null
  specialization: string | null
  current_year: number | null
  graduation_year: number | null
  expertise: string[]
  languages: string[]
  intro: string | null
  availability_status: AvailabilityStatus
  availability: AvailabilitySlot[]
  rating_avg: number
  rating_count: number
  free_connect_enabled: boolean
  premium_enabled: boolean
  verified: boolean
  verification_status: MentorVerificationStatus | null
}

export interface MentorEvent {
  id: string
  mentor_id: string
  actor_id: string | null
  action: string
  from_status: string | null
  to_status: string | null
  reason: string | null
  metadata?: Record<string, unknown>
  created_at: string | null
}

/** Owner/admin mentor shape (backend fullMentor + events). */
export interface ScMentorFull extends ScMentor {
  user_id: string | null
  email: string | null
  phone: string | null
  registration_number: string | null
  documents: SubmissionDocument[]
  reviewed_by: string | null
  reviewed_at: string | null
  review_reason: string | null
  created_at: string | null
  updated_at: string | null
  events?: MentorEvent[]
}

export interface MentorApplyInput {
  college_id: string
  full_name: string
  photo_url?: string | null
  email: string
  phone: string
  registration_number: string
  course: string
  branch: string
  specialization?: string | null
  current_year: number
  graduation_year: number
  expertise: string[]
  languages: string[]
  intro?: string | null
  documents: { name: string; storage_path: string }[]
  free_connect_enabled?: boolean
  premium_enabled?: boolean
}

export type MentorSort = 'availability' | 'rating' | 'reviews'

export const MENTOR_SORT_OPTIONS: { value: MentorSort; label: string }[] = [
  { value: 'availability', label: 'Available first' },
  { value: 'rating', label: 'Highest rated' },
  { value: 'reviews', label: 'Most reviews' },
]

export const MIN_RATING_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'Any rating' },
  { value: '3', label: '3 stars & up' },
  { value: '3.5', label: '3.5 stars & up' },
  { value: '4', label: '4 stars & up' },
  { value: '4.5', label: '4.5 stars & up' },
]

export interface MentorFilters {
  branch?: string
  department?: string
  specialization?: string
  year?: number
  language?: string
  availability?: AvailabilityStatus
  /** Default 'availability'; 'rating' puts unrated mentors last. */
  sort?: MentorSort
  /** Only mentors with real reviews averaging at least this. */
  min_rating?: number
  q?: string
  page?: number
  limit?: number
}

export interface FreeRequest {
  id: string
  college_id: string
  college_name: string | null
  requester_id: string
  mentor_id: string | null
  mentor: ScMentor | null
  message: string
  status: FreeRequestStatus
  conversation_id: string | null
  responded_by: string | null
  responded_at: string | null
  created_at: string | null
  updated_at: string | null
  /** Mentor inbox only: public profile of the requester. */
  requester?: {
    user_id: string
    full_name: string | null
    college_name: string | null
    course: string | null
    branch: string | null
    academic_year: number | null
    avatar_url: string | null
    verified: boolean
  } | null
}

export interface ConsultationPayment {
  id: string
  status: string
  amount: number
  currency: string
  razorpay_order_id: string | null
  razorpay_payment_id: string | null
  verified_at: string | null
}

export interface Consultation {
  id: string
  booking_code: string
  user_id: string
  mentor_id: string
  mentor: ScMentor | null
  college_id: string
  college_name: string | null
  category: string
  category_label: string
  query: string
  duration_model: ConsultationDurationModel
  duration_minutes: number
  price_paise: number
  commission_percent: number | null
  mentor_earning_paise: number | null
  subscription_id: string | null
  status: BookingStatus
  sla_deadline_at: string | null
  mentor_notified_at: string | null
  accepted_at: string | null
  consultation_started_at: string | null
  completed_at: string | null
  user_confirmed_at: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  refund_id: string | null
  conversation_id: string | null
  meeting_url: string | null
  sla_breached_at: string | null
  created_at: string | null
  updated_at: string | null
  sla_status: 'breached' | 'not_started' | 'met' | 'awaiting_mentor' | 'closed'
  seconds_remaining: number | null
  is_overdue: boolean
  /** Mentor/admin viewers only. */
  student?: {
    user_id: string
    full_name: string | null
    course: string | null
    branch: string | null
    academic_year: number | null
  }
  /** User/admin viewers only. */
  payment?: ConsultationPayment | null
  /** Student's own premium review for this booking (user viewer). */
  my_review?: ScReview | null
}

export interface ConsultationEvent {
  id: string
  consultation_id: string
  actor_id: string | null
  action: string
  from_status: string | null
  to_status: string | null
  reason: string | null
  created_at: string | null
}

export interface AdminConsultationDetail extends Consultation {
  events: ConsultationEvent[]
  refund: Record<string, unknown> | null
  earning: Earning | null
  reassigned_from_mentor_id: string | null
}

export interface RazorpayOrder {
  order_id: string
  amount: number
  currency: string
  key_id: string
}

export interface BookingResponse {
  consultation: Consultation
  payment_required: boolean
  order: RazorpayOrder | null
  subscription?: ScSubscription
  deduplicated: boolean
}

export interface VerifyPaymentInput {
  razorpay_order_id: string
  razorpay_payment_id: string
  razorpay_signature: string
}

export interface SubscriptionPlan {
  id: string
  name: string
  college_id: string | null
  price_paise: number
  validity_days: number
  included_minutes: number
  is_active: boolean
  created_at?: string | null
  updated_at?: string | null
}

export interface ScSubscription {
  id: string
  user_id: string
  plan_id: string
  plan: {
    id: string
    name: string
    college_id: string | null
    price_paise: number
    validity_days: number
    included_minutes: number
    is_active: boolean
  } | null
  college_id: string | null
  payment_id: string | null
  minutes_total: number
  minutes_used: number
  minutes_remaining: number
  starts_at: string | null
  expires_at: string | null
  status: string
  created_at: string | null
  updated_at: string | null
}

export interface Earning {
  id: string
  mentor_id: string
  consultation_id: string
  gross_paise: number
  commission_paise: number
  net_paise: number
  status: string
  payout_id: string | null
  created_at: string | null
  updated_at?: string | null
}

export interface Payout {
  id: string
  mentor_id: string
  amount_paise: number
  status: 'pending' | 'processed' | 'failed' | string
  method_note: string | null
  processed_by: string | null
  processed_at: string | null
  created_at: string | null
  updated_at?: string | null
}

export interface ScReview {
  id: string
  consultation_id: string
  mentor_id: string
  reviewer_id?: string
  rating: number
  body: string | null
  created_at: string | null
  updated_at?: string | null
  /** Own review can be edited until this time (7 days after submit). */
  editable_until?: string | null
  /** Own/admin views only; hidden reviews never reach the mentor. */
  is_hidden?: boolean
  hidden_reason?: string | null
  hidden_by?: string | null
  hidden_at?: string | null
  /** Admin list labels. */
  mentor_name?: string | null
  reviewer_name?: string | null
  booking_code?: string | null
}

export interface MentorDashboard {
  mentor_id: string
  verification_status: MentorVerificationStatus
  availability_status: AvailabilityStatus
  rating_avg: number
  rating_count: number
  new_requests: number
  active_consultations: number
  completed_consultations: number
  sla_breached: number
  free_inbox_count: number
  earnings: { pending_paise: number; payable_paise: number; paid_paise: number }
}

export interface ScSettings {
  id: number
  free_connect_enabled: boolean
  premium_enabled: boolean
  sla_hours: number
  commission_percent: number | null
  cancellation_policy: string | null
  refund_policy: string | null
  per_minute_enabled: boolean
  thirty_min_enabled: boolean
  hourly_enabled: boolean
  subscription_enabled: boolean
  per_minute_price_paise: number | null
  thirty_min_price_paise: number | null
  hourly_price_paise: number | null
  reminder_minutes_before_deadline: number
  sla_breach_auto_refund: boolean
  created_at: string | null
  updated_at: string | null
}

export interface PricingRow {
  id: string
  college_id: string | null
  category: string | null
  duration_model: DurationModel
  price_paise: number
  is_active: boolean
  created_at?: string | null
  updated_at?: string | null
}

export interface ScAnalytics {
  mentors: { total: number; verified: number; pending: number; by_status: Record<string, number> }
  free_connect: { requests: number; conversations: number; by_status: Record<string, number> }
  premium: {
    bookings_total: number
    by_status: Record<string, number>
    pending: number
    completed: number
    by_category: Record<string, number>
    popular_categories: { category: string; count: number }[]
    by_college: { college_id: string; college_name: string | null; bookings: number }[]
  }
  revenue: {
    paid_paise: number
    consultation_paise: number
    subscription_paise: number
    paid_payments: number
  }
  earnings: {
    pending_paise: number
    payable_paise: number
    paid_paise: number
    commission_paise: number
  }
  sla: { breached: number; settled: number; breach_rate: number }
  refunds: { pending: number; pending_paise: number; processed: number }
  subscriptions: { total: number; by_status: Record<string, number> }
  alerts: {
    refund_pending: number
    sla_breached: number
    awaiting_mentor: number
    mentor_applications_pending: number
  }
  bounded: { rows_per_table_limit: number }
}

export interface SlaSweepResult {
  ok: boolean
  reminders_sent: number
  sla_breached: number
  expired: number
  earnings_released: number
  subscriptions_expired: number
}

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

const post = <T,>(token: string, path: string, body?: unknown, extraHeaders?: Record<string, string>) =>
  request<T>(path, {
    method: 'POST',
    headers: { ...authHeaders(token), ...(extraHeaders ?? {}) },
    body: JSON.stringify(body ?? {}),
  })
const put = <T,>(token: string, path: string, body: unknown) =>
  request<T>(path, { method: 'PUT', headers: authHeaders(token), body: JSON.stringify(body) })
const get = <T,>(token: string, path: string) => request<T>(path, { headers: authHeaders(token) })

export const studentConnectApi = {
  // --- Public ---
  collegeSummary: (collegeId: string) =>
    request<CollegeConnectSummary>(`${BASE}/colleges/${enc(collegeId)}`),

  collegeMentors: (collegeId: string, f: MentorFilters = {}) =>
    request<Paginated<ScMentor>>(
      `${BASE}/colleges/${enc(collegeId)}/mentors${toQuery(f as Record<string, string | number | undefined>)}`,
    ),

  searchMentors: (f: MentorFilters & { college_id?: string } = {}) =>
    request<Paginated<ScMentor>>(
      `${BASE}/mentors/search${toQuery(f as Record<string, string | number | undefined>)}`,
    ),

  // --- Mentor application / profile (auth) ---
  requestDocumentUpload: (token: string, input: { file_name: string; content_type: string; file_size?: number }) =>
    post<{ storage_path: string; upload_url: string; bucket: string; max_bytes: number }>(
      token,
      `${BASE}/documents/upload-url`,
      input,
    ),

  applyAsMentor: (token: string, input: MentorApplyInput) =>
    post<ScMentorFull>(token, `${BASE}/mentors/apply`, input),

  /** 404 ApiClientError when the caller has no mentor application yet. */
  myMentor: (token: string) => get<ScMentorFull>(token, `${BASE}/mentors/me`),

  setAvailability: (token: string, slots: AvailabilitySlot[]) =>
    put<{ availability: AvailabilitySlot[] }>(token, `${BASE}/mentors/me/availability`, { slots }),

  setAvailabilityStatus: (token: string, availability_status: AvailabilityStatus) =>
    put<{ availability_status: AvailabilityStatus }>(token, `${BASE}/mentors/me/availability-status`, {
      availability_status,
    }),

  // --- Free connect (auth) ---
  createFreeRequest: (token: string, input: { college_id: string; mentor_id?: string | null; message: string }) =>
    post<FreeRequest>(token, `${BASE}/free-requests`, input),

  myFreeRequests: (token: string) => get<{ data: FreeRequest[] }>(token, `${BASE}/free-requests/mine`),
  freeInbox: (token: string) => get<{ data: FreeRequest[] }>(token, `${BASE}/free-requests/inbox`),
  acceptFreeRequest: (token: string, id: string) =>
    post<FreeRequest>(token, `${BASE}/free-requests/${enc(id)}/accept`),
  declineFreeRequest: (token: string, id: string) =>
    post<FreeRequest>(token, `${BASE}/free-requests/${enc(id)}/decline`),
  cancelFreeRequest: (token: string, id: string) =>
    post<FreeRequest>(token, `${BASE}/free-requests/${enc(id)}/cancel`),

  // --- Premium consultations (student, auth) ---
  bookConsultation: (
    token: string,
    input: {
      mentor_id: string
      category: ScCategory
      query: string
      duration_model: ConsultationDurationModel
      duration_minutes?: number
      subscription_id?: string | null
    },
    idempotencyKey?: string,
  ) =>
    post<BookingResponse>(
      token,
      `${BASE}/consultations`,
      input,
      idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    ),

  verifyConsultationPayment: (token: string, id: string, input: VerifyPaymentInput) =>
    post<{ verified: boolean; consultation: Consultation | null }>(
      token,
      `${BASE}/consultations/${enc(id)}/verify-payment`,
      input,
    ),

  myConsultations: (token: string) => get<{ data: Consultation[] }>(token, `${BASE}/consultations/mine`),
  consultation: (token: string, id: string) => get<Consultation>(token, `${BASE}/consultations/${enc(id)}`),
  confirmConsultation: (token: string, id: string) =>
    post<Consultation>(token, `${BASE}/consultations/${enc(id)}/confirm`),
  cancelConsultation: (token: string, id: string, reason?: string | null) =>
    post<Consultation>(token, `${BASE}/consultations/${enc(id)}/cancel`, { reason: reason ?? null }),
  requestRefund: (token: string, id: string, reason?: string | null) =>
    post<Consultation>(token, `${BASE}/consultations/${enc(id)}/refund-request`, { reason: reason ?? null }),
  reviewConsultation: (token: string, id: string, input: { rating: number; body?: string | null }) =>
    post<{ review: ScReview; mentor_rating_avg: number; mentor_rating_count: number }>(
      token,
      `${BASE}/consultations/${enc(id)}/review`,
      input,
    ),
  /** Edit own premium review within 7 days of submitting it. */
  editReview: (token: string, id: string, input: { rating: number; body?: string | null }) =>
    put<{ review: ScReview; mentor_rating_avg: number; mentor_rating_count: number }>(
      token,
      `${BASE}/consultations/${enc(id)}/review`,
      input,
    ),

  // --- Premium consultations (mentor, auth) ---
  mentorConsultations: (token: string, f: { status?: BookingStatus; page?: number; limit?: number } = {}) =>
    get<Paginated<Consultation>>(
      token,
      `${BASE}/mentor/consultations${toQuery(f as Record<string, string | number | undefined>)}`,
    ),
  acceptConsultation: (token: string, id: string, meeting_url?: string | null) =>
    post<Consultation>(token, `${BASE}/consultations/${enc(id)}/accept`, { meeting_url: meeting_url ?? null }),
  declineConsultation: (token: string, id: string, reason?: string | null) =>
    post<Consultation>(token, `${BASE}/consultations/${enc(id)}/decline`, { reason: reason ?? null }),
  startConsultation: (token: string, id: string, meeting_url?: string | null) =>
    post<Consultation>(token, `${BASE}/consultations/${enc(id)}/start`, { meeting_url: meeting_url ?? null }),
  completeConsultation: (token: string, id: string) =>
    post<Consultation>(token, `${BASE}/consultations/${enc(id)}/complete`),

  mentorDashboard: (token: string) => get<MentorDashboard>(token, `${BASE}/mentor/dashboard`),
  mentorEarnings: (token: string) =>
    get<{
      data: Earning[]
      summary: { pending_paise: number; payable_paise: number; paid_paise: number; reversed_paise: number }
    }>(token, `${BASE}/mentor/earnings`),
  mentorPayouts: (token: string) => get<{ data: Payout[] }>(token, `${BASE}/mentor/payouts`),
  mentorReviews: (token: string) =>
    get<{ data: ScReview[]; rating_avg: number; rating_count: number }>(token, `${BASE}/mentor/reviews`),

  // --- Subscriptions (auth) ---
  subscriptionPlans: (token: string) =>
    get<{ subscription_enabled: boolean; data: SubscriptionPlan[] }>(token, `${BASE}/subscription-plans`),
  purchaseSubscription: (token: string, plan_id: string) =>
    post<{ subscription: ScSubscription; order: RazorpayOrder | null; deduplicated: boolean }>(
      token,
      `${BASE}/subscriptions/purchase`,
      { plan_id },
    ),
  verifySubscriptionPayment: (token: string, id: string, input: VerifyPaymentInput) =>
    post<{ verified: boolean; subscription: ScSubscription | null }>(
      token,
      `${BASE}/subscriptions/${enc(id)}/verify-payment`,
      input,
    ),
  mySubscriptions: (token: string) => get<{ data: ScSubscription[] }>(token, `${BASE}/subscriptions/mine`),

  // --- Super admin ---
  adminMentors: (
    token: string,
    f: { status?: MentorVerificationStatus; college_id?: string; q?: string; page?: number; limit?: number } = {},
  ) =>
    get<Paginated<ScMentorFull>>(
      token,
      `${BASE}/admin/mentors${toQuery(f as Record<string, string | number | undefined>)}`,
    ),
  adminMentor: (token: string, id: string) => get<ScMentorFull>(token, `${BASE}/admin/mentors/${enc(id)}`),
  adminMentorDecision: (
    token: string,
    id: string,
    action: 'approve' | 'reject' | 'request-info' | 'suspend' | 'reinstate',
    reason?: string | null,
  ) => post<ScMentorFull>(token, `${BASE}/admin/mentors/${enc(id)}/${action}`, { reason: reason ?? null }),

  adminSettings: (token: string) => get<ScSettings>(token, `${BASE}/admin/settings`),
  updateAdminSettings: (token: string, input: Partial<Omit<ScSettings, 'id' | 'created_at' | 'updated_at'>>) =>
    put<ScSettings>(token, `${BASE}/admin/settings`, input),

  adminPricing: (
    token: string,
    f: { college_id?: string; category?: string; duration_model?: DurationModel; is_active?: boolean } = {},
  ) => {
    const qs = new URLSearchParams()
    if (f.college_id) qs.set('college_id', f.college_id)
    if (f.category) qs.set('category', f.category)
    if (f.duration_model) qs.set('duration_model', f.duration_model)
    if (f.is_active !== undefined) qs.set('is_active', String(f.is_active))
    const s = qs.toString()
    return get<{ data: PricingRow[] }>(token, `${BASE}/admin/pricing${s ? `?${s}` : ''}`)
  },
  createPricing: (
    token: string,
    input: {
      college_id?: string | null
      category?: string | null
      duration_model: DurationModel
      price_paise: number
      is_active: boolean
    },
  ) => post<PricingRow>(token, `${BASE}/admin/pricing`, input),
  updatePricing: (token: string, id: string, input: Partial<Omit<PricingRow, 'id' | 'created_at' | 'updated_at'>>) =>
    put<PricingRow>(token, `${BASE}/admin/pricing/${enc(id)}`, input),
  deletePricing: (token: string, id: string) =>
    request<{ ok: boolean }>(`${BASE}/admin/pricing/${enc(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  adminConsultations: (
    token: string,
    f: { status?: BookingStatus; college_id?: string; mentor_id?: string; q?: string; page?: number; limit?: number } = {},
  ) =>
    get<Paginated<Consultation>>(
      token,
      `${BASE}/admin/consultations${toQuery(f as Record<string, string | number | undefined>)}`,
    ),
  adminConsultation: (token: string, id: string) =>
    get<AdminConsultationDetail>(token, `${BASE}/admin/consultations/${enc(id)}`),
  adminReassign: (token: string, id: string, mentor_id: string, reason?: string | null) =>
    post<Consultation>(token, `${BASE}/admin/consultations/${enc(id)}/reassign`, {
      mentor_id,
      reason: reason ?? null,
    }),
  adminCancelConsultation: (token: string, id: string, input: { reason?: string | null; refund?: boolean }) =>
    post<Consultation>(token, `${BASE}/admin/consultations/${enc(id)}/cancel`, input),
  adminRefund: (token: string, id: string, reason?: string | null) =>
    post<{
      consultation: Consultation
      refund: Record<string, unknown> | null
      minutes_restored: number
      razorpay_initiated: boolean
      razorpay_status: string | null
      earning_reversed: boolean
      error: string | null
      already_refunded?: boolean
    }>(token, `${BASE}/admin/consultations/${enc(id)}/refund`, { reason: reason ?? null }),
  adminRefundReject: (token: string, id: string, reason?: string | null) =>
    post<Consultation>(token, `${BASE}/admin/consultations/${enc(id)}/refund-reject`, { reason: reason ?? null }),

  adminSubscriptionPlans: (token: string) =>
    get<{ data: SubscriptionPlan[] }>(token, `${BASE}/admin/subscription-plans`),
  createSubscriptionPlan: (
    token: string,
    input: {
      name: string
      college_id?: string | null
      price_paise: number
      validity_days: number
      included_minutes: number
      is_active: boolean
    },
  ) => post<SubscriptionPlan>(token, `${BASE}/admin/subscription-plans`, input),
  updateSubscriptionPlan: (
    token: string,
    id: string,
    input: Partial<Omit<SubscriptionPlan, 'id' | 'created_at' | 'updated_at'>>,
  ) => put<SubscriptionPlan>(token, `${BASE}/admin/subscription-plans/${enc(id)}`, input),
  deleteSubscriptionPlan: (token: string, id: string) =>
    request<{ ok: boolean }>(`${BASE}/admin/subscription-plans/${enc(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  adminPayouts: (token: string, f: { mentor_id?: string; status?: string; page?: number; limit?: number } = {}) =>
    get<Paginated<Payout>>(token, `${BASE}/admin/payouts${toQuery(f as Record<string, string | number | undefined>)}`),
  createPayout: (
    token: string,
    input: { mentor_id: string; method_note?: string | null; status?: 'pending' | 'processed' },
  ) =>
    post<{ payout: Payout; earnings_paid: number; earnings_reserved: number }>(
      token,
      `${BASE}/admin/payouts`,
      input,
    ),
  markPayoutProcessed: (token: string, id: string) =>
    post<Payout>(token, `${BASE}/admin/payouts/${enc(id)}/mark-processed`),
  markPayoutFailed: (token: string, id: string) =>
    post<Payout>(token, `${BASE}/admin/payouts/${enc(id)}/mark-failed`),

  adminReviews: (
    token: string,
    f: { hidden?: 'all' | 'visible' | 'hidden'; mentor_id?: string; page?: number; limit?: number } = {},
  ) =>
    get<Paginated<ScReview>>(
      token,
      `${BASE}/admin/reviews${toQuery(f as Record<string, string | number | undefined>)}`,
    ),
  adminHideReview: (token: string, id: string, reason: string) =>
    post<{ review: ScReview; mentor_rating_avg: number; mentor_rating_count: number }>(
      token,
      `${BASE}/admin/reviews/${enc(id)}/hide`,
      { reason },
    ),
  adminUnhideReview: (token: string, id: string) =>
    post<{ review: ScReview; mentor_rating_avg: number; mentor_rating_count: number }>(
      token,
      `${BASE}/admin/reviews/${enc(id)}/unhide`,
      {},
    ),

  adminAnalytics: (token: string) => get<ScAnalytics>(token, `${BASE}/admin/analytics`),
  adminSlaSweep: (token: string) => post<SlaSweepResult>(token, `${BASE}/admin/sla-sweep`),
}

/**
 * Upload one mentor verification document into the private
 * student-connect-documents bucket via a signed URL. A 503 (bucket not
 * created yet) surfaces as an honest ApiClientError — never dropped.
 * Mirrors uploadSubmissionDocument in lib/apiApproval.ts.
 */
export async function uploadStudentConnectDocument(
  token: string,
  file: File,
): Promise<SubmissionDocument> {
  const grant = await studentConnectApi.requestDocumentUpload(token, {
    file_name: file.name,
    content_type: file.type,
    file_size: file.size,
  })
  if (!grant.upload_url || !grant.storage_path) {
    throw new ApiClientError(
      'The server did not return an upload URL. Document storage may not be configured yet.',
      503,
    )
  }
  let putRes: Response
  try {
    putRes = await fetch(grant.upload_url, {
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
  if (!putRes.ok) {
    throw new ApiClientError(
      `Upload to storage failed (${putRes.status}). The signed URL may have expired — try again.`,
      putRes.status,
    )
  }
  return { name: file.name, storage_path: grant.storage_path }
}
