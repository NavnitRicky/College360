// Typed fetch client for the College360 roommate listings API
// (audit/redesign programme). Same fetch pattern as lib/api.ts:
// VITE_API_URL base, Bearer token from AuthContext getToken,
// ApiClientError on failure — never fake data.
//
// Backend contract (backend/src/routes/roommates.ts, migration 011):
// budget_min / budget_max (rupees per month, either may be null),
// looking_for (free text), move_in_date (YYYY-MM-DD). The list/detail
// responses also carry college_name + lister (public profile).
import { API_URL, ApiClientError, authHeaders } from './api'
import type { Paginated, PublicProfile } from './types'

export interface RoommateListing {
  id: string
  user_id: string
  college_id?: string | null
  college_name?: string | null
  title: string
  description?: string | null
  budget_min?: number | null
  budget_max?: number | null
  location?: string | null
  looking_for?: string | null
  move_in_date?: string | null
  status: 'open' | 'closed'
  created_at?: string
  updated_at?: string
  lister?: PublicProfile | null
}

/** Human-readable budget range, e.g. "₹5,000 – ₹8,000 / mo" or "Budget not stated". */
export function formatBudgetRange(listing: RoommateListing): string {
  const fmt = (n: number) => `₹${n.toLocaleString('en-IN')}`
  const min = listing.budget_min ?? null
  const max = listing.budget_max ?? null
  if (min !== null && max !== null) return min === max ? `${fmt(min)} / mo` : `${fmt(min)} – ${fmt(max)} / mo`
  if (min !== null) return `${fmt(min)}+ / mo`
  if (max !== null) return `up to ${fmt(max)} / mo`
  return 'Budget not stated'
}

/** Lower end of the stated budget (or the ceiling when only that is set), else null. */
export function listingBudget(listing: RoommateListing): number | null {
  return listing.budget_min ?? listing.budget_max ?? null
}

export interface RoommateInput {
  college_id?: string | null
  title: string
  description?: string | null
  budget_min?: number | null
  budget_max?: number | null
  location?: string | null
  looking_for?: string | null
  move_in_date?: string | null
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

export const roommatesApi = {
  /** Public listings, open ones first. `max_budget` is rupees per month. */
  list: (f: { college_id?: string; max_budget?: number; page?: number; limit?: number } = {}) =>
    request<Paginated<RoommateListing>>(
      `/api/roommates${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
    ),

  get: (id: string) => request<RoommateListing>(`/api/roommates/${encodeURIComponent(id)}`),

  create: (token: string, input: RoommateInput) =>
    request<RoommateListing>('/api/roommates', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  update: (token: string, id: string, input: RoommateInput) =>
    request<RoommateListing>(`/api/roommates/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  remove: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/roommates/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  /** Close a listing (kept visible as closed, no longer accepting interest). */
  close: (token: string, id: string) =>
    request<RoommateListing>(`/api/roommates/${encodeURIComponent(id)}/close`, {
      method: 'POST',
      headers: authHeaders(token),
    }),
}
