// Shared connection state + Connect / Message buttons (026 LinkedIn-style).
// State comes from GET /api/connections/status/:userId (one query):
// none -> Connect (with optional personal note), outgoing -> Withdraw,
// incoming -> Accept/Decline, accepted -> Message + Remove,
// blocked_by_me -> Unblock, unavailable -> disabled (never reveals a block
// by the other member). Logged-out users are sent to /login.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, Check, MessageSquare, UserMinus, UserPlus, X } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import type { ConnectionPairState } from '../lib/types'
import { Button } from './ui/button'
import { Dialog } from './ui/dialog'
import { Textarea } from './ui/input'

export type ConnectionState = ConnectionPairState

/** Connection state between the caller and another user. */
export function useConnectionWith(otherUserId: string | null) {
  const { user, getToken } = useAuth()
  const me = user?.id ?? null
  const enabled = !!user && !!otherUserId && otherUserId !== me
  const query = useQuery({
    queryKey: ['connection-status', otherUserId],
    queryFn: async () => {
      const token = await getToken()
      if (!token || !otherUserId) return null
      return api.connectionStatus(token, otherUserId)
    },
    enabled,
    staleTime: 30_000,
  })
  return {
    state: (query.data?.state ?? 'none') as ConnectionPairState,
    connectionId: query.data?.connection_id ?? null,
    note: query.data?.note ?? null,
    loading: enabled && query.isPending,
    isSelf: !!me && otherUserId === me,
  }
}

/** Create (or reuse) the 1:1 conversation with a user, returning its id. */
export async function startConversation(
  getToken: () => Promise<string | null>,
  userId: string,
): Promise<string> {
  const token = await getToken()
  if (!token) throw new ApiClientError('Log in to message this student.', 401)
  const conv = await api.createConversation(token, userId)
  return conv.id
}

export function ConnectButton({
  userId,
  size = 'sm',
  className = '',
  displayName,
}: {
  userId: string
  size?: 'sm' | 'md'
  className?: string
  displayName?: string
}) {
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { state, connectionId, loading, isSelf } = useConnectionWith(userId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [noteOpen, setNoteOpen] = useState(false)
  const [note, setNote] = useState('')
  const [removeOpen, setRemoveOpen] = useState(false)

  if (isSelf) return null

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['connections'] })
    await queryClient.invalidateQueries({ queryKey: ['connection-status', userId] })
    await queryClient.invalidateQueries({ queryKey: ['connection-suggestions'] })
    await queryClient.invalidateQueries({ queryKey: ['student', userId] })
  }

  const run = async (fn: (token: string) => Promise<unknown>, after?: () => void) => {
    setError(null)
    const token = await getToken()
    if (!token) {
      navigate('/login', { state: { from: window.location.pathname } })
      return
    }
    setBusy(true)
    try {
      await fn(token)
      await refresh()
      after?.()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const goToMessage = async () => {
    setError(null)
    setBusy(true)
    try {
      const id = await startConversation(getToken, userId)
      navigate(`/messages/${id}`)
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Could not start a conversation. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!user) {
    return (
      <Button size={size} className={`min-h-10 sm:min-h-8 ${className}`} onClick={() => navigate('/login', { state: { from: window.location.pathname } })}>
        <UserPlus className="h-4 w-4" aria-hidden /> Connect
      </Button>
    )
  }
  if (loading) {
    return (
      <Button size={size} className={`min-h-10 sm:min-h-8 ${className}`} disabled>
        Loading…
      </Button>
    )
  }

  const who = displayName?.trim() ? displayName.trim() : 'this member'

  return (
    <span className={`inline-flex max-w-full flex-wrap items-center gap-2 ${className}`}>
      {state === 'none' && (
        <Button size={size} className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => setNoteOpen(true)}>
          <UserPlus className="h-4 w-4" aria-hidden /> Connect
        </Button>
      )}
      {state === 'outgoing' && connectionId && (
        <>
          <Button size={size} variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled>
            <Check className="h-4 w-4" aria-hidden /> Request sent
          </Button>
          <Button
            size={size}
            variant="ghost"
            className="min-h-10 flex-1 sm:min-h-8 sm:flex-none"
            disabled={busy}
            onClick={() => run((t) => api.withdrawConnection(t, connectionId))}
          >
            Withdraw
          </Button>
        </>
      )}
      {state === 'incoming' && connectionId && (
        <>
          <Button size={size} className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => run((t) => api.acceptConnection(t, connectionId))}>
            <Check className="h-4 w-4" aria-hidden /> Accept
          </Button>
          <Button size={size} variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => run((t) => api.rejectConnection(t, connectionId))}>
            <X className="h-4 w-4" aria-hidden /> Decline
          </Button>
        </>
      )}
      {state === 'accepted' && (
        <>
          <Button size={size} variant="secondary" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={goToMessage}>
            <MessageSquare className="h-4 w-4" aria-hidden /> {busy ? 'Opening…' : 'Message'}
          </Button>
          {connectionId && (
            <Button size={size} variant="ghost" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => setRemoveOpen(true)} aria-label={`Remove connection with ${who}`}>
              <UserMinus className="h-4 w-4" aria-hidden /> Remove
            </Button>
          )}
        </>
      )}
      {state === 'blocked_by_me' && (
        <Button size={size} variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => run((t) => api.unblockUser(t, userId))}>
          <Ban className="h-4 w-4" aria-hidden /> {busy ? 'Working…' : 'Unblock'}
        </Button>
      )}
      {state === 'unavailable' && (
        <Button size={size} variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled>
          Unavailable
        </Button>
      )}
      {error && <span className="w-full break-words text-xs text-danger" role="alert">{error}</span>}

      <Dialog open={noteOpen} onClose={() => setNoteOpen(false)} title={`Connect with ${who}`}>
        <p className="text-sm text-muted">
          Add a personal note so they know why you want to connect — optional, like LinkedIn.
        </p>
        <div className="mt-3">
          <label htmlFor={`connect-note-${userId}`} className="label">Note (optional)</label>
          <Textarea
            id={`connect-note-${userId}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Hi! We are in the same college/course and I would love to connect…"
            maxLength={300}
            rows={3}
          />
          <p className="mt-1 text-right text-xs text-muted">{note.length}/300</p>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            className="min-h-11 flex-1 sm:min-h-9"
            disabled={busy}
            onClick={() =>
              run(
                (t) => api.sendConnectionRequest(t, userId, note.trim() || null),
                () => {
                  setNoteOpen(false)
                  setNote('')
                },
              )
            }
          >
            {busy ? 'Sending…' : note.trim() ? 'Send with note' : 'Send request'}
          </Button>
          <Button variant="outline" className="min-h-11 flex-1 sm:min-h-9" disabled={busy} onClick={() => setNoteOpen(false)}>
            Cancel
          </Button>
        </div>
      </Dialog>

      <Dialog open={removeOpen} onClose={() => setRemoveOpen(false)} title="Remove connection?">
        <p className="text-sm text-muted">
          {who} will no longer be your connection and you will not be able to message each other
          until one of you connects again. They are not notified.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="danger"
            className="min-h-11 flex-1 sm:min-h-9"
            disabled={busy || !connectionId}
            onClick={() =>
              connectionId &&
              run((t) => api.removeConnection(t, connectionId), () => setRemoveOpen(false))
            }
          >
            {busy ? 'Removing…' : 'Remove connection'}
          </Button>
          <Button variant="outline" className="min-h-11 flex-1 sm:min-h-9" disabled={busy} onClick={() => setRemoveOpen(false)}>
            Cancel
          </Button>
        </div>
      </Dialog>
    </span>
  )
}

/** Display name for a public profile — alumni rows have no full_name. */
export function profileDisplayName(p: { full_name: string | null } | null | undefined): string {
  return p?.full_name?.trim() ? p.full_name : 'College360 member'
}

/** One-line summary: college · course/branch · year, skipping blanks.
 * Aspiring students show their target college / exam instead of an
 * enrolled college (019 networking discovery). */
export function profileSummary(p: {
  college_name: string | null
  course: string | null
  branch: string | null
  academic_year: number | null
  graduation_year: number | null
  current_position: string | null
  company: string | null
  member_type?: string | null
  target_college_name?: string | null
  target_exam?: string | null
  headline?: string | null
}): string {
  const parts: string[] = []
  if (p.headline?.trim()) parts.push(p.headline.trim())
  if (p.member_type === 'aspiring_student') {
    parts.push('Aspiring student')
    if (p.target_college_name) parts.push(`Target: ${p.target_college_name}`)
    if (p.target_exam) parts.push(`Preparing for ${p.target_exam}`)
    const course = [p.course, p.branch].filter(Boolean).join(' — ')
    if (course) parts.push(course)
    return parts.join(' · ')
  }
  if (p.member_type === 'passed_out') parts.push('Passed out')
  if (p.college_name) parts.push(p.college_name)
  const course = [p.course, p.branch].filter(Boolean).join(' — ')
  if (course) parts.push(course)
  if (p.academic_year) parts.push(`Year ${p.academic_year}`)
  if (p.graduation_year) parts.push(`Class of ${p.graduation_year}`)
  const role = [p.current_position, p.company].filter(Boolean).join(' at ')
  if (role) parts.push(role)
  return parts.join(' · ')
}
