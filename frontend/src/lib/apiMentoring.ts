// Typed fetch client for the College360 Mentoring API (Phase 3, brief §13).
// Same fetch pattern as lib/api.ts: VITE_API_URL base, Bearer token from
// AuthContext getToken, ApiClientError on failure — never fake data.
//
// Razorpay Checkout is loaded dynamically (checkout.razorpay.com) only
// when a paid booking is being paid for. The frontend never decides
// whether a payment succeeded: after Checkout returns, /payments/verify
// is called and only a verified response marks the booking paid.

import { API_URL, ApiClientError, authHeaders } from './api'
import type { Paginated, PublicProfile } from './types'

export interface MentorProfile {
  id: string
  user_id: string
  college_id?: string | null
  college_name?: string | null
  course?: string | null
  branch?: string | null
  academic_year?: number | null
  graduation_year?: number | null
  bio?: string | null
  skills: string[]
  price_15?: number | null
  price_30?: number | null
  price_60?: number | null
  is_mentor: boolean
  verified: boolean
  rating_avg?: number | null
  rating_count: number
  created_at?: string
  updated_at?: string
  profile: PublicProfile
}

export interface AvailabilitySlot {
  id: string
  mentor_id: string
  day_of_week: number
  start_time: string
  end_time: string
  created_at?: string
}

export interface SessionReview {
  id: string
  booking_id: string
  reviewer_id: string
  rating: number
  body?: string | null
  created_at?: string
  reviewer?: PublicProfile | null
}

export interface MentorDetail {
  mentor: MentorProfile
  availability: AvailabilitySlot[]
  reviews: SessionReview[]
}

export type SessionStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'completed' | 'no_show'

export interface SessionBooking {
  id: string
  mentor_id: string
  student_id: string
  duration_min: 15 | 30 | 60
  scheduled_at: string
  price_paise: number
  payment_id?: string | null
  status: SessionStatus
  meeting_url?: string | null
  created_at?: string
  updated_at?: string
  /** Set by GET /api/sessions: whether I booked it or mentor it. */
  role?: 'student' | 'mentor'
  other_party?: PublicProfile | null
  mentor?: { id: string; user_id: string; course?: string | null; branch?: string | null; verified: boolean } | null
  /** Set by the book endpoint: true when a payment is required. */
  payment_required?: boolean
}

export interface PaymentRecord {
  id: string
  user_id: string
  purpose: string
  purpose_id?: string | null
  razorpay_order_id?: string | null
  razorpay_payment_id?: string | null
  amount: number
  currency: string
  status: 'created' | 'paid' | 'failed'
  verified_at?: string | null
  created_at?: string
  updated_at?: string
}

export interface MentorEarnings {
  total_paise: number
  total_rupees: number
  completed_sessions: number
  paid_sessions: number
}

export interface MentorUpsertInput {
  college_id?: string | null
  course?: string | null
  branch?: string | null
  academic_year?: number | null
  graduation_year?: number | null
  bio?: string | null
  skills?: string[]
  price_15?: number | null
  price_30?: number | null
  price_60?: number | null
}

export interface AvailabilitySlotInput {
  day_of_week: number
  start_time: string
  end_time: string
}

export interface CreateOrderResponse {
  order_id: string
  amount: number
  currency: string
  key_id: string
}

export interface RazorpaySuccessResponse {
  razorpay_order_id: string
  razorpay_payment_id: string
  razorpay_signature: string
}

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

/** Price in paise -> display string. null / 0 means the mentor charges nothing. */
export function formatPrice(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || paise <= 0) return 'Free'
  return `₹${(paise / 100).toLocaleString('en-IN')}`
}

/** Price in paise for one duration on a mentor profile (null = free). */
export function priceForDuration(mentor: MentorProfile, durationMin: 15 | 30 | 60): number {
  const v = durationMin === 15 ? mentor.price_15 : durationMin === 30 ? mentor.price_30 : mentor.price_60
  return typeof v === 'number' && v > 0 ? v : 0
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export const mentoringApi = {
  listMentors: (f: {
    q?: string
    college?: string
    branch?: string
    year?: number
    sort?: 'rating' | 'price_low' | 'price_high' | 'newest'
    page?: number
    limit?: number
  } = {}) =>
    request<Paginated<MentorProfile>>(
      `/api/mentors${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
    ),

  getMentor: (userId: string) => request<MentorDetail>(`/api/mentors/${encodeURIComponent(userId)}`),

  updateMyMentor: (token: string, input: MentorUpsertInput) =>
    request<MentorProfile>('/api/mentors/me', {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  getMyAvailability: (token: string) =>
    request<{ data: AvailabilitySlot[] }>('/api/mentors/me/availability', {
      headers: authHeaders(token),
    }),

  updateMyAvailability: (token: string, slots: AvailabilitySlotInput[]) =>
    request<{ data: AvailabilitySlot[] }>('/api/mentors/me/availability', {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify({ slots }),
    }),

  getMyEarnings: (token: string) =>
    request<MentorEarnings>('/api/mentors/me/earnings', { headers: authHeaders(token) }),

  bookSession: (
    token: string,
    mentorUserId: string,
    input: { duration_min: 15 | 30 | 60; scheduled_at: string },
  ) =>
    request<SessionBooking>(`/api/mentors/${encodeURIComponent(mentorUserId)}/book`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  listSessions: (token: string) =>
    request<{ data: SessionBooking[] }>('/api/sessions', { headers: authHeaders(token) }),

  getSession: (token: string, id: string) =>
    request<SessionBooking>(`/api/sessions/${encodeURIComponent(id)}`, {
      headers: authHeaders(token),
    }),

  acceptSession: (token: string, id: string, meeting_url?: string) =>
    request<SessionBooking>(`/api/sessions/${encodeURIComponent(id)}/accept`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(meeting_url ? { meeting_url } : {}),
    }),

  rejectSession: (token: string, id: string) =>
    request<SessionBooking>(`/api/sessions/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  cancelSession: (token: string, id: string) =>
    request<SessionBooking>(`/api/sessions/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  completeSession: (token: string, id: string) =>
    request<SessionBooking>(`/api/sessions/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  reviewSession: (token: string, id: string, input: { rating: number; body?: string | null }) =>
    request<SessionReview>(`/api/sessions/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  // --- Payments (Razorpay) ---
  createOrder: (token: string, purpose_id: string) =>
    request<CreateOrderResponse>('/api/payments/create-order', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ purpose: 'mentoring_session', purpose_id }),
    }),

  verifyPayment: (token: string, input: RazorpaySuccessResponse) =>
    request<{ verified: boolean }>('/api/payments/verify', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  listMyPayments: (token: string, page = 1, limit = 20) =>
    request<Paginated<PaymentRecord>>(`/api/payments/me${toQuery({ page, limit })}`, {
      headers: authHeaders(token),
    }),
}

// ---------------------------------------------------------------------------
// Razorpay Checkout (loaded dynamically — only for paid bookings)
// ---------------------------------------------------------------------------

interface RazorpayCheckoutOptions {
  key: string
  amount: number
  currency: string
  name: string
  description: string
  order_id: string
  handler: (response: RazorpaySuccessResponse) => void
  modal?: { ondismiss?: () => void }
  theme?: { color?: string }
}

type RazorpayConstructor = new (options: RazorpayCheckoutOptions) => { open: () => void }

/**
 * The Checkout constructor on window. (Another phase file also touches
 * window.Razorpay, so this reads it through a local cast instead of a
 * second `declare global`, which would conflict.)
 */
function getRazorpayConstructor(): RazorpayConstructor | undefined {
  return (window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay
}

function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false)
  if (getRazorpayConstructor()) return Promise.resolve(true)
  return new Promise((resolve) => {
    const script = document.createElement('script')
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'
    script.async = true
    script.onload = () => resolve(Boolean(getRazorpayConstructor()))
    script.onerror = () => resolve(false)
    document.body.appendChild(script)
  })
}

/**
 * Open Razorpay Checkout for an order created by /payments/create-order.
 * Resolves with the Checkout success payload (to be passed to
 * /payments/verify) or rejects when the user closes Checkout or the
 * script fails to load. Never marks anything paid by itself.
 */
export async function openRazorpayCheckout(order: CreateOrderResponse): Promise<RazorpaySuccessResponse> {
  const loaded = await loadRazorpayScript()
  const RazorpayCtor = getRazorpayConstructor()
  if (!loaded || !RazorpayCtor) {
    throw new Error('Could not load the Razorpay payment window. Check your connection and try again.')
  }
  return new Promise<RazorpaySuccessResponse>((resolve, reject) => {
    const checkout = new RazorpayCtor({
      key: order.key_id,
      amount: order.amount,
      currency: order.currency,
      name: 'College360 Mentoring',
      description: 'Mentoring session',
      order_id: order.order_id,
      handler: (response) => resolve(response),
      modal: { ondismiss: () => reject(new Error('Payment window closed before completing the payment.')) },
      theme: { color: '#0B1F4B' },
    })
    checkout.open()
  })
}
