// /sessions/:id/room — the session room (Phase 3 — Mentoring).
// Shows the mentor's meeting link as a join link (opens in a new tab)
// when one has been shared. Honest states otherwise: the page never
// pretends a call is connected. Video calling itself needs a provider
// key (DAILY_API_KEY) — until one is configured, sessions run on the
// external meeting link the mentor shares.
import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, Clock, ExternalLink, Video, VideoOff } from 'lucide-react'
import { formatPrice, mentoringApi } from '../lib/apiMentoring'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Badge } from '../components/ui/badge'
import { Card, CardContent, CardHeader } from '../components/ui/card'

export function SessionRoomPage() {
  const { id } = useParams<{ id: string }>()
  const { getToken } = useAuth()

  const sessionQuery = useQuery({
    queryKey: ['session', id],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please sign in to open this session room.')
      return mentoringApi.getSession(token, id ?? '')
    },
    enabled: Boolean(id),
  })

  if (sessionQuery.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }

  if (sessionQuery.isError || !sessionQuery.data) {
    return (
      <div className="container-x py-8">
        <ErrorState
          error={sessionQuery.error}
          title="Session not found"
          onRetry={() => sessionQuery.refetch()}
        />
      </div>
    )
  }

  const session = sessionQuery.data
  const otherName = session.other_party?.full_name ?? 'The other participant'
  const when = new Date(session.scheduled_at).toLocaleString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

  return (
    <div className="container-x py-8">
      <Link to="/sessions" className="text-sm font-medium text-royal hover:underline">
        ← Back to my sessions
      </Link>

      <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">Session room</h1>
      <p className="mt-1 break-words text-slate-600">
        {session.role === 'mentor' ? 'You are mentoring ' : 'Your mentor is '}
        {otherName} · {when} · {session.duration_min} min · {formatPrice(session.price_paise)}
      </p>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader title="Video call" subtitle="Sessions run on the meeting link the mentor shares." />
          <CardContent>
            {session.meeting_url ? (
              <div className="flex flex-col items-start gap-4">
                <p className="text-sm text-muted">
                  The mentor has shared a meeting link for this session. It opens in a new tab — the call
                  itself runs on the meeting provider, not inside College360.
                </p>
                <a href={session.meeting_url} target="_blank" rel="noreferrer" className="block w-full sm:inline-block sm:w-auto">
                  <Button className="w-full sm:w-auto">
                    <Video className="h-4 w-4" aria-hidden /> Join the meeting
                    <ExternalLink className="h-4 w-4" aria-hidden />
                  </Button>
                </a>
                <p className="break-all text-xs text-muted">{session.meeting_url}</p>
              </div>
            ) : (
              <EmptyState
                title="No meeting link yet"
                description={
                  session.role === 'mentor'
                    ? 'You have not shared a meeting link for this session yet. Accept the session from My sessions and add a link there.'
                    : 'The mentor has not shared a meeting link for this session yet. Check back closer to the session time — the link appears here once they share it.'
                }
                icon={<VideoOff className="h-6 w-6" aria-hidden />}
                action={
                  <Link to="/sessions">
                    <Button size="sm" variant="outline">
                      Go to my sessions
                    </Button>
                  </Link>
                }
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader title="Session details" />
          <CardContent className="space-y-3 text-sm">
            <p className="flex items-start gap-2">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 break-words">
                {when} · {session.duration_min} minutes
              </span>
            </p>
            <p className="flex items-start gap-2">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0">
                Status: <Badge tone={session.status === 'accepted' ? 'blue' : session.status === 'completed' ? 'green' : 'amber'}>{session.status}</Badge>
              </span>
            </p>
            <p className="text-muted">
              Price: <span className="font-medium text-ink">{formatPrice(session.price_paise)}</span>
              {session.payment_id ? ' · paid' : session.price_paise > 0 ? ' · payment pending' : ''}
            </p>
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-muted">
              Built-in video calling is not set up yet — it needs a video provider key (DAILY_API_KEY).
              Until then, sessions use the mentor&apos;s external meeting link above.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
