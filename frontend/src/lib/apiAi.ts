// Typed fetch client for the College360 AI assistant (Phase 6, brief §21).
// Base URL comes from VITE_API_URL, default http://localhost:8080 — same
// pattern as lib/api.ts. Never returns fake data: on any failure it throws
// ApiClientError (imported from ./api so ErrorState recognises it) and the
// UI shows an honest error state instead.

import { API_URL, ApiClientError, authHeaders } from './api'

export type AiSourceType = 'college' | 'course' | 'scholarship' | 'exam' | 'cutoff' | 'placement'

export interface AiSource {
  type: AiSourceType
  id: string
  name: string
}

export interface AiStatus {
  configured: boolean
}

export interface AiChatTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface AiChatResponse {
  reply: string
  sources: AiSource[]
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

export const apiAi = {
  /** No auth required — true only when the backend has GROQ_API_KEY set. */
  getStatus: () => request<AiStatus>('/api/ai/status'),

  /** Grounded chat (auth). History is the last 10 turns at most. */
  chat: (token: string, message: string, history?: AiChatTurn[]) =>
    request<AiChatResponse>('/api/ai/chat', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ message, history: history ?? [] }),
    }),
}
