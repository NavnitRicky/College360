// Shared connection state + Connect / Message buttons (Phase 2 networking).
// The backend has no "connection with user X" endpoint, so the state is
// derived from the three connection lists (pending / accepted / blocked).
// A button either works or is not rendered; logged-out users are sent to
// /login instead of seeing a dead Connect button.
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { Check, MessageSquare, UserPlus } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import type { Connection, ConnectionsResponse, PendingConnections } from '../lib/types'
import { Button } from './ui/button'

export type ConnectionState = 'none' | 'outgoing' | 'incoming' | 'accepted' | 'blocked'

function isPendingList(res: ConnectionsResponse): res is PendingConnections {
  return 'incoming' in res
}

function findPair(
  lists: (ConnectionsResponse | undefined)[],
  otherUserId: string,
): { state: ConnectionState; connection?: Connection } {
  for (const res of lists) {
    if (!res) continue
    const items = isPendingList(res) ? [...res.incoming, ...res.outgoing] : res.data
    const row = items.find((c) => c.other_user_id === otherUserId)
    if (row) {
      if (row.status === 'accepted') return { state: 'accepted', connection: row }
      if (row.status === 'blocked') return { state: 'blocked', connection: row }
      // pending: direction decides incoming vs outgoing
      return { state: row.requester_id === otherUserId ? 'incoming' : 'outgoing', connection: row }
    }
  }
  return { state: 'none' }
}

/** Connection state between the caller and another user (null = self / logged out). */
export function useConnectionWith(otherUserId: string | null) {
  const { user, getToken } = useAuth()
  const me = user?.id ?? null
  const enabled = !!user && !!otherUserId && otherUserId !== me
  const results = useQueries({
    queries: (['pending', 'accepted', 'blocked'] as const).map((status) => ({
      queryKey: ['connections', status],
      queryFn: async () => {
        const token = await getToken()
        if (!token) return null
        return api.listConnections(token, status)
      },
      enabled,
      staleTime: 30_000,
    })),
  })
  const found = useMemo(
    () => (enabled && otherUserId ? findPair(results.map((r) => r.data ?? undefined), otherUserId) : { state: 'none' as ConnectionState }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, otherUserId, results[0].data, results[1].data, results[2].data],
  )
  return {
    state: found.state,
    connection: found.connection,
    loading: enabled && results.some((r) => r.isPending),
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
}: {
  userId: string
  size?: 'sm' | 'md'
  className?: string
}) {
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { state, connection, loading, isSelf } = useConnectionWith(userId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (isSelf) return null

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['connections'] })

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

  return (
    <span className={`inline-flex max-w-full flex-wrap items-center gap-2 ${className}`}>
      {state === 'none' && (
        <Button size={size} className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => run((t) => api.sendConnectionRequest(t, userId))}>
          <UserPlus className="h-4 w-4" aria-hidden /> {busy ? 'Sending…' : 'Connect'}
        </Button>
      )}
      {state === 'outgoing' && (
        <Button size={size} variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled>
          <Check className="h-4 w-4" aria-hidden /> Request sent
        </Button>
      )}
      {state === 'incoming' && connection && (
        <>
          <Button
            size={size}
            className="min-h-10 flex-1 sm:min-h-8 sm:flex-none"
            disabled={busy}
            onClick={() => run((t) => api.acceptConnection(t, connection.id))}
          >
            <Check className="h-4 w-4" aria-hidden /> Accept
          </Button>
          <Button
            size={size}
            variant="outline"
            className="min-h-10 flex-1 sm:min-h-8 sm:flex-none"
            disabled={busy}
            onClick={() => run((t) => api.rejectConnection(t, connection.id))}
          >
            Decline
          </Button>
        </>
      )}
      {state === 'accepted' && (
        <Button size={size} variant="secondary" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={goToMessage}>
          <MessageSquare className="h-4 w-4" aria-hidden /> {busy ? 'Opening…' : 'Message'}
        </Button>
      )}
      {state === 'blocked' && (
        <Button size={size} variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled>
          Blocked
        </Button>
      )}
      {error && <span className="w-full break-words text-xs text-danger" role="alert">{error}</span>}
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
}): string {
  const parts: string[] = []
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
