// /connections — the caller's connection requests and connections (protected).
// Incoming requests (Accept / Reject), outgoing requests (pending state),
// accepted connections (Message + View profile + Block), blocked list
// (Unblock). Every action calls the API and refreshes the lists.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, Check, MessageSquare, UserCheck, UserMinus, UserPlus, Users, X } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import type { Connection } from '../lib/types'
import { profileDisplayName, profileSummary, startConversation } from '../components/ConnectButton'
import { FollowButton } from '../components/FollowButton'
import { MutualConnectionsLine } from '../components/MemberSocial'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Badge } from '../components/ui/badge'

function ConnectionRow({
  conn,
  kind,
  onAction,
  busyId,
}: {
  conn: Connection
  kind: 'incoming' | 'outgoing' | 'accepted' | 'blocked'
  onAction: (action: 'accept' | 'reject' | 'block' | 'unblock' | 'message' | 'withdraw' | 'remove', conn: Connection) => void
  busyId: string | null
}) {
  const p = conn.other_profile
  const busy = busyId === conn.id
  return (
    <li className="flex flex-col items-stretch justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:flex-wrap sm:items-center transition-all hover:border-slate-300 hover:shadow-md">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <ProfileAvatar profile={p} size="md" />
        <div className="min-w-0 flex-1">
          <Link to={`/network/${conn.other_user_id}`} className="block truncate font-semibold text-ink hover:underline">
            {profileDisplayName(p)}
          </Link>
          <p className="truncate text-sm text-muted">{profileSummary(p) || 'Profile details not listed'}</p>
          {p.verified && (
            <Badge tone="green" className="mt-1">Verified</Badge>
          )}
          {conn.note && (
            <p className="mt-1 break-words rounded-lg bg-slate-50 px-2.5 py-1.5 text-sm text-slate-600">
              “{conn.note}”
            </p>
          )}
          <MutualConnectionsLine mutuals={conn.mutual_connections} className="mt-1" />
        </div>
      </div>
      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        {kind === 'incoming' && (
          <>
            <Button size="sm" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => onAction('accept', conn)}>
              <Check className="h-4 w-4" aria-hidden /> {busy ? 'Working…' : 'Accept'}
            </Button>
            <Button size="sm" variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => onAction('reject', conn)}>
              <X className="h-4 w-4" aria-hidden /> Decline
            </Button>
          </>
        )}
        {kind === 'outgoing' && (
          <>
            <Badge tone="amber" className="max-w-full text-left leading-relaxed">Request sent — waiting for a reply</Badge>
            <Button size="sm" variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => onAction('withdraw', conn)}>
              {busy ? 'Working…' : 'Withdraw'}
            </Button>
          </>
        )}
        {kind === 'accepted' && (
          <>
            <Button size="sm" variant="secondary" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => onAction('message', conn)}>
              <MessageSquare className="h-4 w-4" aria-hidden /> Message
            </Button>
            <FollowButton userId={conn.other_user_id} className="flex-1 sm:flex-none" />
            <Link to={`/network/${conn.other_user_id}`} className="flex-1 sm:flex-none">
              <Button size="sm" variant="outline" className="min-h-10 w-full sm:min-h-8 sm:w-auto">View profile</Button>
            </Link>
            <Button size="sm" variant="ghost" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => onAction('remove', conn)} aria-label={`Remove connection with ${profileDisplayName(p)}`}>
              <UserMinus className="h-4 w-4" aria-hidden /> Remove
            </Button>
            <Button size="sm" variant="ghost" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => onAction('block', conn)} aria-label={`Block ${profileDisplayName(p)}`}>
              <Ban className="h-4 w-4 text-danger" aria-hidden /> Block
            </Button>
          </>
        )}
        {kind === 'blocked' && (
          <Button size="sm" variant="outline" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={busy} onClick={() => onAction('unblock', conn)}>
            Unblock
          </Button>
        )}
      </div>
    </li>
  )
}

export function ConnectionsPage() {
  const { getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const fetchList = (status: 'pending' | 'accepted' | 'blocked') => async () => {
    const token = await getToken()
    if (!token) throw new ApiClientError('Log in to view your connections.', 401)
    return api.listConnections(token, status)
  }

  const pending = useQuery({ queryKey: ['connections', 'pending'], queryFn: fetchList('pending') })
  const accepted = useQuery({ queryKey: ['connections', 'accepted'], queryFn: fetchList('accepted') })
  const blocked = useQuery({
    queryKey: ['connections', 'blocked-users'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view your connections.', 401)
      return api.listBlockedUsers(token)
    },
  })

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['connections'] })
    await queryClient.invalidateQueries({ queryKey: ['connection-status'] })
    await queryClient.invalidateQueries({ queryKey: ['connection-suggestions'] })
  }

  const onAction = async (action: 'accept' | 'reject' | 'block' | 'unblock' | 'message' | 'withdraw' | 'remove', conn: Connection) => {
    setError(null)
    const token = await getToken()
    if (!token) return
    setBusyId(conn.id)
    try {
      if (action === 'message') {
        const id = await startConversation(getToken, conn.other_user_id)
        navigate(`/messages/${id}`)
        return
      }
      if (action === 'accept') await api.acceptConnection(token, conn.id)
      if (action === 'reject') await api.rejectConnection(token, conn.id)
      if (action === 'withdraw') await api.withdrawConnection(token, conn.id)
      if (action === 'remove') await api.removeConnection(token, conn.id)
      if (action === 'block') await api.blockUser(token, conn.other_user_id)
      if (action === 'unblock') await api.unblockUser(token, conn.other_user_id)
      await refresh()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
    } finally {
      setBusyId(null)
    }
  }

  const incoming = pending.data && 'incoming' in pending.data ? pending.data.incoming : []
  const outgoing = pending.data && 'incoming' in pending.data ? pending.data.outgoing : []
  const acceptedList = accepted.data && 'data' in accepted.data ? accepted.data.data : []
  const blockedList: Connection[] = (blocked.data?.data ?? []).map((b) => ({
    id: b.id,
    requester_id: '',
    addressee_id: b.other_user_id,
    status: 'blocked' as const,
    other_user_id: b.other_user_id,
    other_profile: b.other_profile,
  }))
  const anyError = pending.error ?? accepted.error ?? blocked.error
  const anyPending = pending.isPending || accepted.isPending || blocked.isPending

  return (
    <div className="container-x py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Connections</h1>
      <p className="mt-1 text-slate-600">
        People you have connected with, and requests waiting for you.
        {acceptedList.length > 0 && (
          <> You have <strong>{acceptedList.length} connection{acceptedList.length === 1 ? '' : 's'}</strong>.</>
        )}
      </p>

      {error && (
        <p className="mt-4 rounded-lg bg-red-50 px-4 py-2 text-sm text-danger" role="alert">{error}</p>
      )}

      {anyPending ? (
        <div className="mt-6"><LoadingSkeleton lines={5} /></div>
      ) : anyError ? (
        <div className="mt-6">
          <ErrorState
            error={anyError}
            onRetry={() => {
              pending.refetch()
              accepted.refetch()
              blocked.refetch()
            }}
            title="Could not load connections"
          />
        </div>
      ) : (
        <div className="mt-6 space-y-8">
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold tracking-tight text-slate-900">
              <UserPlus className="h-5 w-5 text-royal" aria-hidden /> Incoming requests
              {incoming.length > 0 && <Badge tone="blue">{incoming.length}</Badge>}
            </h2>
            {incoming.length === 0 ? (
              <EmptyState title="No incoming requests" description="When someone asks to connect with you, their request will appear here." />
            ) : (
              <ul className="space-y-3">
                {incoming.map((c) => (
                  <ConnectionRow key={c.id} conn={c} kind="incoming" onAction={onAction} busyId={busyId} />
                ))}
              </ul>
            )}
          </section>

          <section>
            <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold tracking-tight text-slate-900">
              <Users className="h-5 w-5 text-royal" aria-hidden /> Requests you sent
            </h2>
            {outgoing.length === 0 ? (
              <EmptyState title="No outgoing requests" description="Connect with students from the Network page and your pending requests will show here." />
            ) : (
              <ul className="space-y-3">
                {outgoing.map((c) => (
                  <ConnectionRow key={c.id} conn={c} kind="outgoing" onAction={onAction} busyId={busyId} />
                ))}
              </ul>
            )}
          </section>

          <section>
            <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold tracking-tight text-slate-900">
              <UserCheck className="h-5 w-5 text-royal" aria-hidden /> Connected
              {acceptedList.length > 0 && <Badge tone="blue">{acceptedList.length}</Badge>}
            </h2>
            {acceptedList.length === 0 ? (
              <EmptyState
                title="No connections yet"
                description="Accept a request or connect with students from the Network page."
                action={<Link to="/network"><Button>Browse the network</Button></Link>}
              />
            ) : (
              <ul className="space-y-3">
                {acceptedList.map((c) => (
                  <ConnectionRow key={c.id} conn={c} kind="accepted" onAction={onAction} busyId={busyId} />
                ))}
              </ul>
            )}
          </section>

          {blockedList.length > 0 && (
            <section>
              <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold tracking-tight text-slate-900">
                <Ban className="h-5 w-5 text-royal" aria-hidden /> Blocked
              </h2>
              <ul className="space-y-3">
                {blockedList.map((c) => (
                  <ConnectionRow key={c.id} conn={c} kind="blocked" onAction={onAction} busyId={busyId} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  )
}
