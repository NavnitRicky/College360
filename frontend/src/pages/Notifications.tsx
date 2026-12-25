// /notifications — the caller's notifications (audit/redesign programme).
// Unread items are highlighted; clicking one marks it read and follows
// its link (internal links stay in the app, external links open in a
// new tab). "Mark all read" calls the real endpoint. Every item comes
// from GET /api/notifications — no fake notifications.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, BellRing, CheckCheck, ExternalLink, Heart, MessageSquare, Repeat2, ThumbsUp, UserCheck, UserPlus, Users } from 'lucide-react'
import { notificationsApi, type NotificationItem } from '../lib/apiNotifications'
import { ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Badge } from '../components/ui/badge'

function timeAgo(iso?: string): string {
  if (!iso) return ''
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function iconForType(type: string | undefined, unread: boolean) {
  const cls = 'h-4 w-4'
  switch (type) {
    case 'connection_request':
      return <UserPlus className={cls} aria-hidden />
    case 'connection_accepted':
    case 'connection':
      return <UserCheck className={cls} aria-hidden />
    case 'follow':
      return <Users className={cls} aria-hidden />
    case 'post_like':
      return <Heart className={cls} aria-hidden />
    case 'post_comment':
      return <MessageSquare className={cls} aria-hidden />
    case 'post_share':
      return <Repeat2 className={cls} aria-hidden />
    case 'skill_endorsement':
      return <ThumbsUp className={cls} aria-hidden />
    default:
      return unread ? <BellRing className={cls} aria-hidden /> : <Bell className={cls} aria-hidden />
  }
}

function NotificationRow({
  item,
  onRead,
  busy,
}: {
  item: NotificationItem
  onRead: (item: NotificationItem) => void
  busy: boolean
}) {
  const unread = !item.read_at
  const link = item.link?.trim() || null
  const isInternal = link?.startsWith('/') ?? false

  const body = (
    <>
      <span className="flex items-start gap-3">
        <span
          className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
            unread ? 'bg-[#1E2A78] text-white' : 'bg-slate-100 text-slate-500'
          }`}
          aria-hidden
        >
          {iconForType(item.type, unread)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className={`min-w-0 break-words text-sm ${unread ? 'font-bold text-slate-900' : 'font-medium text-slate-900'}`}>
              {item.title}
            </span>
            {unread && <Badge tone="blue">Unread</Badge>}
            <span className="shrink-0 text-xs text-slate-500">{timeAgo(item.created_at)}</span>
          </span>
          {item.body && <span className="mt-0.5 block break-words text-sm text-slate-600">{item.body}</span>}
          {link && (
            <span className="mt-1 flex items-center gap-1 text-xs font-semibold text-royal">
              {isInternal ? 'Open' : 'Open link'}
              {!isInternal && <ExternalLink className="h-3 w-3" aria-hidden />}
            </span>
          )}
        </span>
      </span>
    </>
  )

  const rowClass = `block min-h-11 w-full rounded-2xl border px-3 py-3 text-left transition-all sm:px-4 ${
    unread
      ? 'border-slate-300 bg-white shadow-sm hover:shadow-md'
      : 'border-slate-200 bg-white shadow-sm hover:border-slate-300'
  }`

  if (link && isInternal) {
    return (
      <li>
        <Link to={link} className={rowClass} onClick={() => onRead(item)}>
          {body}
        </Link>
      </li>
    )
  }
  if (link) {
    return (
      <li>
        <a href={link} target="_blank" rel="noreferrer" className={rowClass} onClick={() => onRead(item)}>
          {body}
        </a>
      </li>
    )
  }
  return (
    <li>
      <button type="button" className={rowClass} disabled={busy} onClick={() => onRead(item)} aria-label={`Mark “${item.title}” as read`}>
        {body}
      </button>
    </li>
  )
}

export function NotificationsPage() {
  const { getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [markingAll, setMarkingAll] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const notifications = useQuery({
    queryKey: ['notifications'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view your notifications.', 401)
      return notificationsApi.list(token)
    },
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['notifications'] })

  const markOneRead = async (item: NotificationItem) => {
    // Clicking a message notification opens the conversation directly
    // (the row is a Link to /messages/:id); invalidate that thread so
    // the latest messages load even if a stale copy is cached. If the
    // user is already in that conversation, Realtime has already
    // appended the message in place.
    const messageMatch = item.link?.match(/^\/messages\/([0-9a-fA-F-]{36})/)
    if (messageMatch) {
      void queryClient.invalidateQueries({ queryKey: ['messages', messageMatch[1]] })
      void queryClient.invalidateQueries({ queryKey: ['conversations'] })
    }
    if (item.read_at) return
    setError(null)
    setBusyId(item.id)
    try {
      const token = await getToken()
      if (!token) return
      await notificationsApi.markRead(token, item.id)
      await refresh()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Could not mark the notification as read.')
    } finally {
      setBusyId(null)
    }
  }

  const markAllRead = async () => {
    setError(null)
    setMarkingAll(true)
    try {
      const token = await getToken()
      if (!token) return
      await notificationsApi.markAllRead(token)
      await refresh()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Could not mark all notifications as read.')
    } finally {
      setMarkingAll(false)
    }
  }

  const unreadCount = notifications.data?.unread_count ?? 0
  const items = notifications.data?.data ?? []

  return (
    <div className="container-x max-w-3xl py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Notifications</h1>
          <p className="mt-1 text-slate-600">
            {unreadCount > 0
              ? `You have ${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}.`
              : 'You are all caught up.'}
          </p>
        </div>
        {unreadCount > 0 && (
          <Button variant="outline" size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto" disabled={markingAll} onClick={markAllRead}>
            <CheckCheck className="h-4 w-4" aria-hidden /> {markingAll ? 'Marking…' : 'Mark all read'}
          </Button>
        )}
      </div>

      {error && (
        <p className="mt-4 rounded-lg bg-red-50 px-4 py-2 text-sm text-danger" role="alert">
          {error}
        </p>
      )}

      <div className="mt-6">
        {notifications.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : notifications.isError ? (
          <ErrorState error={notifications.error} onRetry={() => notifications.refetch()} title="Could not load notifications" />
        ) : items.length === 0 ? (
          <EmptyState
            title="No notifications yet"
            description="Session reminders, application updates, connection requests and replies from mentors will appear here."
            icon={<Bell className="h-6 w-6" aria-hidden />}
            action={
              <Button variant="outline" size="sm" onClick={() => navigate('/network')}>
                Browse the network
              </Button>
            }
          />
        ) : (
          <ul className="space-y-3">
            {items.map((item) => (
              <NotificationRow key={item.id} item={item} onRead={markOneRead} busy={busyId === item.id} />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
