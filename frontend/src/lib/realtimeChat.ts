// Real-time chat helpers (migration 020).
//
// Delivery model: the backend API stays the write path and source of
// truth; Supabase Realtime postgres_changes on `messages` (participants-
// only RLS, 004) pushes INSERT/UPDATE events to each participant's
// browser with their own JWT, so no user can receive another pair's
// messages. Typing indicators use a private Broadcast channel
// (topic `typing:<conversation_id>`, authorized in 020) and are never
// stored.
//
// Message status semantics (honest, WhatsApp-style):
//   sent      — row persisted, delivered_at null        (single tick)
//   delivered — receiver client got it (Realtime/fetch) (double tick)
//   read      — receiver opened the conversation        (blue double tick)
import { API_URL } from './api'
import { supabase } from './supabase'
import type { Message } from './types'

/** Ensure Realtime evaluates RLS with the current user's JWT. */
export async function setRealtimeAuth(): Promise<boolean> {
  if (!supabase) return false
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) return false
  await supabase.realtime.setAuth(token)
  return true
}

async function postConversationAction(
  getToken: () => Promise<string | null>,
  conversationId: string,
  action: 'read' | 'delivered',
): Promise<void> {
  try {
    const token = await getToken()
    if (!token) return
    await fetch(`${API_URL}/api/conversations/${encodeURIComponent(conversationId)}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    })
  } catch {
    // Best-effort: status marking must never break the chat view.
  }
}

export function markConversationRead(
  getToken: () => Promise<string | null>,
  conversationId: string,
): Promise<void> {
  return postConversationAction(getToken, conversationId, 'read')
}

export function markConversationDelivered(
  getToken: () => Promise<string | null>,
  conversationId: string,
): Promise<void> {
  return postConversationAction(getToken, conversationId, 'delivered')
}

/**
 * Merge a message (from fetch, send response, or Realtime) into a list,
 * de-duplicated by id and kept in created_at order. Realtime and the
 * send response can deliver the same row twice — this is the guard.
 */
export function mergeMessage(list: Message[], incoming: Message): Message[] {
  const existing = list.findIndex((m) => m.id === incoming.id)
  if (existing >= 0) {
    const next = [...list]
    // Realtime payloads carry media_path but no signed media_url —
    // never let them wipe a media_url we already fetched.
    next[existing] = {
      ...next[existing],
      ...incoming,
      media_url: incoming.media_url ?? next[existing].media_url ?? null,
    }
    return next
  }
  const next = [...list, incoming]
  next.sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))
  return next
}

/** Apply a status UPDATE (delivered_at / read_at) to a message list. */
export function applyMessageUpdate(list: Message[], updated: Message): Message[] {
  if (!list.some((m) => m.id === updated.id)) return list
  return list.map((m) =>
    m.id === updated.id
      ? { ...m, ...updated, media_url: updated.media_url ?? m.media_url ?? null }
      : m,
  )
}
