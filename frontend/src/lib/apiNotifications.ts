// Typed fetch client for the College360 notifications API
// (audit/redesign programme). Same fetch pattern as lib/api.ts:
// VITE_API_URL base, Bearer token from AuthContext getToken,
// ApiClientError on failure — never fake data.
import { API_URL, ApiClientError, authHeaders } from './api'

export interface NotificationItem {
  id: string
  type: string
  title: string
  body?: string | null
  link?: string | null
  read_at?: string | null
  created_at?: string
}

export interface NotificationsResponse {
  data: NotificationItem[]
  unread_count: number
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

export const notificationsApi = {
  /** The caller's notifications, newest first, with the unread count. */
  list: (token: string) =>
    request<NotificationsResponse>('/api/notifications', { headers: authHeaders(token) }),

  /** Mark one notification as read. */
  markRead: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  /** Mark all of the caller's notifications as read. */
  markAllRead: (token: string) =>
    request<{ ok: boolean }>('/api/notifications/read-all', {
      method: 'POST',
      headers: authHeaders(token),
    }),
}
