// Typed fetch client for the College360 backend API (see CONTRACT.md).
// Base URL comes from VITE_API_URL, default http://localhost:8080.
// Never returns fake data: on any failure it throws ApiClientError and the
// UI shows an honest error state instead.

import type {
  CollegeDetail,
  CollegeSummary,
  Course,
  Exam,
  Paginated,
  SavedComparison,
  Scholarship,
} from './types'

export const API_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ||
  'http://localhost:8080'

export class ApiClientError extends Error {
  status: number
  constructor(message: string, status = 0) {
    super(message)
    this.name = 'ApiClientError'
    this.status = status
  }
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

/** Auth header for protected endpoints — Supabase JWT from the auth context. */
export function authHeaders(token: string | null | undefined): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export interface CollegeFilters {
  q?: string
  state?: string
  city?: string
  type?: string
  course?: string
  min_fee?: number
  max_fee?: number
  nirf?: string
  naac?: string
  hostel?: boolean
  exam?: string
  sort?: string
  page?: number
  limit?: number
}

function toQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v))
  }
  const s = qs.toString()
  return s ? `?${s}` : ''
}

export const api = {
  health: () => request<{ ok: boolean }>('/api/health'),

  listColleges: (f: CollegeFilters = {}) =>
    request<Paginated<CollegeSummary>>(`/api/colleges${toQuery(f as Record<string, string | number | boolean | undefined>)}`),

  getCollege: (slug: string) => request<CollegeDetail>(`/api/colleges/${encodeURIComponent(slug)}`),

  listCourses: (q?: string, category?: string) =>
    request<{ data: Course[] }>(`/api/courses${toQuery({ q, category })}`),

  getCourse: (id: string) => request<Course>(`/api/courses/${encodeURIComponent(id)}`),

  listExams: () => request<{ data: Exam[] }>('/api/exams'),

  getExam: (slug: string) => request<Exam>(`/api/exams/${encodeURIComponent(slug)}`),

  listScholarships: (q?: string, category?: string) =>
    request<{ data: Scholarship[] }>(`/api/scholarships${toQuery({ q, category })}`),

  getScholarship: (id: string) =>
    request<Scholarship>(`/api/scholarships/${encodeURIComponent(id)}`),

  compare: (ids: string[]) =>
    request<{ data: CollegeDetail[] }>(`/api/compare${toQuery({ ids: ids.join(',') })}`),

  // --- Protected (Bearer Supabase JWT) ---
  listSaved: (token: string) =>
    request<{ data: CollegeSummary[] }>('/api/saved', { headers: authHeaders(token) }),

  saveCollege: (token: string, college_id: string) =>
    request<{ ok: boolean }>('/api/saved', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ college_id }),
    }),

  unsaveCollege: (token: string, collegeId: string) =>
    request<{ ok: boolean }>(`/api/saved/${encodeURIComponent(collegeId)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  listComparisons: (token: string) =>
    request<{ data: SavedComparison[] }>('/api/comparisons', { headers: authHeaders(token) }),

  saveComparison: (token: string, name: string, college_ids: string[]) =>
    request<SavedComparison>('/api/comparisons', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ name, college_ids }),
    }),

  deleteComparison: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/comparisons/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),
}
