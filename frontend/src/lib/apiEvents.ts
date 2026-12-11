// Typed fetch client for the College360 public events API
// (audit/redesign programme). Same fetch pattern as lib/api.ts:
// VITE_API_URL base, Bearer token from AuthContext getToken,
// ApiClientError on failure — never fake data.
// Events are created by college admins (see lib/apiAdmin.ts); this
// client covers public discovery and the caller's registrations.
import { API_URL, ApiClientError, authHeaders } from './api'
import type { Paginated } from './types'

export interface CollegeEventItem {
  id: string
  college_id: string
  college_name?: string | null
  title: string
  description?: string | null
  event_type?: string | null
  event_date?: string | null
  location?: string | null
  registration_url?: string | null
  created_by?: string | null
  created_at?: string
}

/** Event detail: the public fields plus the caller's registration state. */
export interface EventDetail extends CollegeEventItem {
  registered_by_me?: boolean
  registration_count?: number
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

/** True when the event has already happened (registration is closed). */
export function isEventPast(event: { event_date?: string | null }): boolean {
  if (!event.event_date) return false
  const when = new Date(event.event_date).getTime()
  return Number.isFinite(when) && when < Date.now()
}

export const eventsApi = {
  /** Public event list. `from` is an ISO date — only events on/after it. */
  listEvents: (f: {
    event_type?: string
    college_id?: string
    from?: string
    page?: number
    limit?: number
  } = {}) =>
    request<Paginated<CollegeEventItem>>(
      `/api/events${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
    ),

  /** One event. Pass a token when signed in so registered_by_me is set. */
  getEvent: (id: string, token?: string | null) =>
    request<EventDetail>(`/api/events/${encodeURIComponent(id)}`, {
      headers: authHeaders(token),
    }),

  /** Register for an event (auth). */
  register: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/events/${encodeURIComponent(id)}/register`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  /** Cancel a registration (auth). */
  unregister: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/events/${encodeURIComponent(id)}/register`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  /** Events the caller is registered for (auth). */
  myRegistrations: (token: string) =>
    request<{ data: CollegeEventItem[] }>('/api/events/me/registrations', {
      headers: authHeaders(token),
    }),
}
