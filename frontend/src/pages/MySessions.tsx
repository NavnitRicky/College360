// /sessions — my mentoring sessions (Phase 3 — Mentoring).
// Booker view (sessions I booked) and mentor view (sessions I mentor)
// in one list, with status actions: accept / reject / cancel /
// complete / review. Every action calls the API and refreshes the list.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { CalendarClock, Check, Clock, Star, Video, X } from 'lucide-react'
import { formatPrice, mentoringApi, type SessionBooking, type SessionStatus } from '../lib/apiMentoring'
import { ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Badge } from '../components/ui/badge'

const STATUS_TONE: Record<SessionStatus, 'amber' | 'blue' | 'green' | 'red' | 'default'> = {
  pending: 'amber',
  accepted: 'blue',
  rejected: 'red',
  cancelled: 'default',
  completed: 'green',
  no_show: 'red',
}

const STATUS_LABEL: Record<SessionStatus, string> = {
  pending: 'Pending',
  accepted: 'Accepted',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  completed: 'Completed',
  no_show: 'No show',
}

function formatWhen(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function ReviewForm({
  session,
  onDone,
}: {
  session: SessionBooking
  onDone: () => void
}) {
  const { getToken } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const { control, register, handleSubmit } = useForm<{ rating: number; body: string }>({
    defaultValues: { rating: 5, body: '' },
  })

  const submit = handleSubmit(async (values) => {
    setError(null)
    setSubmitting(true)
    try {
      const token = await getToken()
      if (!token) throw new Error('Your session expired. Please sign in again.')
      await mentoringApi.reviewSession(token, session.id, {
        rating: values.rating,
        body: values.body.trim() || null,
      })
      onDone()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not submit the review.')
    } finally {
      setSubmitting(false)
    }
  })

  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div>
        <label className="label" htmlFor={`rating-${session.id}`}>
          Your rating
        </label>
        <Controller
          name="rating"
          control={control}
          render={({ field }) => (
            <Select
              id={`rating-${session.id}`}
              value={String(field.value)}
              onChange={(e) => field.onChange(Number(e.target.value))}
            >
              {[5, 4, 3, 2, 1].map((r) => (
                <option key={r} value={r}>
                  {r} star{r === 1 ? '' : 's'}
                </option>
              ))}
            </Select>
          )}
        />
      </div>
      <div>
        <label className="label" htmlFor={`review-body-${session.id}`}>
          What was the session like? (optional)
        </label>
        <Textarea
          id={`review-body-${session.id}`}
          placeholder="Share what helped, so other students can judge."
          {...register('body')}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button type="submit" size="sm" className="min-h-10 sm:min-h-8 w-full sm:w-auto" disabled={submitting}>
        <Star className="h-4 w-4" aria-hidden /> {submitting ? 'Submitting…' : 'Submit review'}
      </Button>
    </form>
  )
}

function SessionCard({
  session,
  onAction,
  busyId,
  reviewingId,
  onReviewToggle,
  onReviewed,
  reviewed,
}: {
  session: SessionBooking
  onAction: (action: 'accept' | 'reject' | 'cancel' | 'complete', session: SessionBooking, meetingUrl?: string) => void
  busyId: string | null
  reviewingId: string | null
  onReviewToggle: (id: string | null) => void
  onReviewed: (id: string) => void
  reviewed: boolean
}) {
  const [meetingUrl, setMeetingUrl] = useState('')
  const busy = busyId === session.id
  const isMentor = session.role === 'mentor'
  const name = session.other_party?.full_name ?? (isMentor ? 'A student' : 'A mentor')
  const detail = session.other_party
    ? [session.other_party.course, session.other_party.branch].filter(Boolean).join(' · ')
    : ''
  const showReviewForm = reviewingId === session.id

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 transition-all hover:border-slate-300 hover:shadow-md">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex w-full min-w-0 flex-1 items-start gap-3 sm:w-auto">
          <ProfileAvatar profile={session.other_party} size="md" />
          <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words font-semibold text-ink">{name}</span>
            <Badge tone={isMentor ? 'violet' : 'blue'}>{isMentor ? 'You mentor' : 'You booked'}</Badge>
            <Badge tone={STATUS_TONE[session.status]}>{STATUS_LABEL[session.status]}</Badge>
          </div>
          {detail && <p className="mt-0.5 truncate text-sm text-muted">{detail}</p>}
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-muted">
            <CalendarClock className="h-4 w-4 shrink-0" aria-hidden />
            {formatWhen(session.scheduled_at)} · {session.duration_min} min ·{' '}
            {formatPrice(session.price_paise)}
          </p>
          {session.meeting_url && (
            <p className="mt-1 flex items-center gap-1.5 text-sm">
              <Video className="h-4 w-4 shrink-0 text-royal" aria-hidden />
              <Link to={`/sessions/${session.id}/room`} className="font-medium text-royal hover:underline">
                Join the session room
              </Link>
            </p>
          )}
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {session.status === 'accepted' && (
            <Link to={`/sessions/${session.id}/room`} className="flex-1 sm:flex-none">
              <Button size="sm" variant="secondary" className="min-h-10 w-full sm:min-h-8 sm:w-auto">
                <Video className="h-4 w-4" aria-hidden /> Session room
              </Button>
            </Link>
          )}
          {isMentor && session.status === 'pending' && (
            <>
              <Input
                className="w-full min-w-0 basis-full sm:w-56 sm:basis-auto"
                placeholder="Meeting link (optional)"
                value={meetingUrl}
                onChange={(e) => setMeetingUrl(e.target.value)}
                aria-label="Meeting link for this session"
              />
              <Button size="sm" className="min-h-10 sm:min-h-8 flex-1 sm:flex-none" disabled={busy} onClick={() => onAction('accept', session, meetingUrl.trim() || undefined)}>
                <Check className="h-4 w-4" aria-hidden /> {busy ? 'Working…' : 'Accept'}
              </Button>
              <Button size="sm" variant="outline" className="min-h-10 sm:min-h-8 flex-1 sm:flex-none" disabled={busy} onClick={() => onAction('reject', session)}>
                <X className="h-4 w-4" aria-hidden /> Reject
              </Button>
            </>
          )}
          {(session.status === 'pending' || session.status === 'accepted') && (
            <Button size="sm" variant="ghost" className="min-h-10 sm:min-h-8 flex-1 sm:flex-none" disabled={busy} onClick={() => onAction('cancel', session)}>
              Cancel
            </Button>
          )}
          {isMentor && session.status === 'accepted' && (
            <Button size="sm" className="min-h-10 sm:min-h-8 flex-1 sm:flex-none" disabled={busy} onClick={() => onAction('complete', session)}>
              <Check className="h-4 w-4" aria-hidden /> Mark complete
            </Button>
          )}
          {!isMentor && session.status === 'completed' && !showReviewForm && !reviewed && (
            <Button size="sm" variant="outline" className="min-h-10 sm:min-h-8 flex-1 sm:flex-none" onClick={() => onReviewToggle(session.id)}>
              <Star className="h-4 w-4" aria-hidden /> Review
            </Button>
          )}
          {!isMentor && session.status === 'completed' && reviewed && (
            <Badge tone="green">Reviewed</Badge>
          )}
        </div>
      </div>
      {showReviewForm && (
        <ReviewForm
          session={session}
          onDone={() => {
            onReviewed(session.id)
            onReviewToggle(null)
          }}
        />
      )}
    </div>
  )
}

export function MySessionsPage() {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [reviewingId, setReviewingId] = useState<string | null>(null)
  const [reviewedIds, setReviewedIds] = useState<Set<string>>(new Set())

  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please sign in to view your sessions.')
      return mentoringApi.listSessions(token)
    },
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['sessions'] })

  const runAction = async (
    action: 'accept' | 'reject' | 'cancel' | 'complete',
    session: SessionBooking,
    meetingUrl?: string,
  ) => {
    setActionError(null)
    setBusyId(session.id)
    try {
      const token = await getToken()
      if (!token) throw new Error('Your session expired. Please sign in again.')
      if (action === 'accept') await mentoringApi.acceptSession(token, session.id, meetingUrl)
      if (action === 'reject') await mentoringApi.rejectSession(token, session.id)
      if (action === 'cancel') await mentoringApi.cancelSession(token, session.id)
      if (action === 'complete') await mentoringApi.completeSession(token, session.id)
      await refresh()
    } catch (err) {
      setActionError(
        err instanceof ApiClientError
          ? err.message
          : 'That action could not be completed. Please try again.',
      )
    } finally {
      setBusyId(null)
    }
  }

  const list = sessions.data?.data ?? []

  return (
    <div className="container-x py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">My sessions</h1>
      <p className="mt-1 text-slate-600">
        Sessions you booked and sessions you mentor. Accept a booking to confirm it; the mentor shares the
        meeting link once accepted. Session reminders arrive as{' '}
        <Link to="/notifications" className="font-semibold text-royal hover:underline">notifications</Link>.
      </p>

      {actionError && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-danger">
          {actionError}
        </p>
      )}

      <div className="mt-6 space-y-4">
        {sessions.isPending && <LoadingSkeleton lines={5} />}
        {sessions.isError && <ErrorState error={sessions.error} onRetry={() => sessions.refetch()} />}
        {sessions.data && sessions.data.data.length === 0 && (
          <EmptyState
            title="No sessions yet"
            description="You have not booked a session and no one has booked you yet."
            icon={<Clock className="h-6 w-6" aria-hidden />}
            action={
              <Link to="/mentors">
                <Button size="sm">Find a mentor</Button>
              </Link>
            }
          />
        )}
        {sessions.data &&
          list.map((s) => (
            <SessionCard
              key={s.id}
              session={s}
              onAction={runAction}
              busyId={busyId}
              reviewingId={reviewingId}
              onReviewToggle={setReviewingId}
              onReviewed={(id) => setReviewedIds((prev) => new Set(prev).add(id))}
              reviewed={reviewedIds.has(s.id)}
            />
          ))}
      </div>
    </div>
  )
}
