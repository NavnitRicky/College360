// Typed fetch client for the College360 follows API (audit/redesign programme).
// Same fetch pattern as lib/api.ts: VITE_API_URL base, Bearer token from
// AuthContext getToken, ApiClientError on failure — never fake data.
// Follows are separate from connections: following someone shows their
// public activity in your feed; connecting is needed to message them.
import { API_URL, ApiClientError, authHeaders } from './api'
import type { PublicProfile } from './types'

export interface FollowStatus {
  following: boolean
  followers_count: number
  following_count: number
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

export const followsApi = {
  /** Follow another student (auth). */
  follow: (token: string, userId: string) =>
    request<{ ok: boolean }>(`/api/students/${encodeURIComponent(userId)}/follow`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  /** Unfollow another student (auth). */
  unfollow: (token: string, userId: string) =>
    request<{ ok: boolean }>(`/api/students/${encodeURIComponent(userId)}/follow`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  /** Public follower list for a student (paginated). */
  listFollowers: (userId: string, page = 1, limit = 20, token?: string | null) =>
    request<{ data: PublicProfile[]; total: number; page: number; totalPages: number }>(
      `/api/students/${encodeURIComponent(userId)}/followers?page=${page}&limit=${limit}`,
      token ? { headers: authHeaders(token) } : undefined,
    ),

  /** Public following list for a student (paginated). */
  listFollowing: (userId: string, page = 1, limit = 20, token?: string | null) =>
    request<{ data: PublicProfile[]; total: number; page: number; totalPages: number }>(
      `/api/students/${encodeURIComponent(userId)}/following?page=${page}&limit=${limit}`,
      token ? { headers: authHeaders(token) } : undefined,
    ),

  /** Whether the caller follows this student, plus both counts (auth). */
  getFollowStatus: (token: string, userId: string) =>
    request<FollowStatus>(`/api/students/${encodeURIComponent(userId)}/follow-status`, {
      headers: authHeaders(token),
    }),
}
