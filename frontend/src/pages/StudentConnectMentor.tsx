// /student-connect/mentor — mentor dashboard: verification status, new
// premium booking requests (accept/decline), active consultations
// (start/complete), free-connect inbox, earnings, payouts, reviews and
// availability. Notification deep links (/student-connect/inbox,
// /mentor/consultations, /mentor/earnings, /mentor/payouts) land here too.
import { useEffect, useRef, useState } from 'react'
import { humanizeStatus } from '../lib/labels'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BadgeCheck,
  Bell,
  CheckCircle2,
  IndianRupee,
  Loader2,
  MessageSquare,
  Play,
  Star,
  TriangleAlert,
  Wallet,
} from 'lucide-react'
import { ApiClientError } from '../lib/api'
import {
  formatDate,
  formatDateTime,
  formatMoneyPaise,
  studentConnectApi,
  type AvailabilityStatus,
  type Consultation,
  type ScMentorFull,
} from '../lib/apiStudentConnect'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { setRealtimeAuth } from '../lib/realtimeChat'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { MentorApplyCta } from '../components/MentorApplyCta'
import { ActionDialog } from '../components/ApprovalWidgets'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { Input, Select } from '../components/ui/input'
import {
  AvailabilityEditor,
  AvailabilityPill,
  ConsultationSummary,
  MessageThreadLink,
  VerificationStatusPill,
} from '../components/StudentConnectWidgets'

type Section = 'requests' | 'active' | 'inbox' | 'history' | 'earnings' | 'reviews' | 'availability'

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'requests', label: 'New booking requests' },
  { id: 'active', label: 'Active consultations' },
  { id: 'inbox', label: 'Free-connect inbox' },
  { id: 'history', label: 'History' },
  { id: 'earnings', label: 'Earnings & payouts' },
  { id: 'reviews', label: 'Ratings & reviews' },
  { id: 'availability', label: 'Availability & profile' },
]

function initialSection(pathname: string, param: string | null, requestId?: string | null): Section {
  // Notification deep link /student-connect/inbox?request=<id>.
  if (requestId) return 'inbox'
  if (param && SECTIONS.some((s) => s.id === param)) return param as Section
  if (pathname.endsWith('/inbox')) return 'inbox'
  if (pathname.endsWith('/earnings') || pathname.endsWith('/payouts')) return 'earnings'
  if (pathname.endsWith('/consultations')) return 'requests'
  return 'requests'
}

export function StudentConnectMentorPage() {
  const { user, getToken } = useAuth()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const highlightRequestId = params.get('request')
  const [section, setSectionState] = useState<Section>(() =>
    initialSection(location.pathname, params.get('section'), highlightRequestId),
  )
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const queryClient = useQueryClient()

  const setSection = (next: Section) => {
    setSectionState(next)
    setParams({ section: next }, { replace: true })
  }

  const tokenOrThrow = async () => {
    const token = await getToken()
    if (!token) throw new ApiClientError('Please log in again.', 401)
    return token
  }
  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['sc-mentor-dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['sc-mentor-consultations'] }),
      queryClient.invalidateQueries({ queryKey: ['sc-free-inbox'] }),
      queryClient.invalidateQueries({ queryKey: ['sc-my-mentor'] }),
      queryClient.invalidateQueries({ queryKey: ['sc-mentor-earnings'] }),
    ])
  }
  const onActionSuccess = async (msg: string) => {
    setNotice(msg)
    setActionError(null)
    await invalidateAll()
  }
  const onActionError = (e: unknown) =>
    setActionError(e instanceof Error ? e.message : 'That action failed. Please refresh and try again.')

  const me = useQuery({
    queryKey: ['sc-my-mentor'],
    queryFn: async (): Promise<ScMentorFull | null> => {
      try {
        return await studentConnectApi.myMentor(await tokenOrThrow())
      } catch (e) {
        if (e instanceof ApiClientError && e.status === 404) return null
        throw e
      }
    },
    enabled: !!user,
    retry: false,
  })
  const isMentor = !!me.data
  const approved = me.data?.verification_status === 'approved'

  const dashboard = useQuery({
    queryKey: ['sc-mentor-dashboard'],
    queryFn: async () => studentConnectApi.mentorDashboard(await tokenOrThrow()),
    enabled: isMentor,
    retry: false,
  })
  const consultations = useQuery({
    queryKey: ['sc-mentor-consultations'],
    queryFn: async () => studentConnectApi.mentorConsultations(await tokenOrThrow(), { page: 1, limit: 100 }),
    enabled: isMentor,
  })
  const inbox = useQuery({
    queryKey: ['sc-free-inbox'],
    queryFn: async () => studentConnectApi.freeInbox(await tokenOrThrow()),
    enabled: approved,
    retry: false,
  })
  const earnings = useQuery({
    queryKey: ['sc-mentor-earnings'],
    queryFn: async () => studentConnectApi.mentorEarnings(await tokenOrThrow()),
    enabled: isMentor && section === 'earnings',
  })
  const payouts = useQuery({
    queryKey: ['sc-mentor-payouts'],
    queryFn: async () => studentConnectApi.mentorPayouts(await tokenOrThrow()),
    enabled: isMentor && section === 'earnings',
  })
  const reviews = useQuery({
    queryKey: ['sc-mentor-reviews'],
    queryFn: async () => studentConnectApi.mentorReviews(await tokenOrThrow()),
    enabled: isMentor && section === 'reviews',
  })

  // Real-time inbox: a new notification for me (e.g. a free-connect
  // request) refreshes the inbox + dashboard counts instantly, with no
  // manual refresh. RLS scopes the stream to my own rows; the Header's
  // global subscription is a separate channel and only updates the bell.
  useEffect(() => {
    if (!supabase || !user) return
    const sb = supabase
    let cancelled = false
    const channel = sb.channel(`mentor-inbox:${user.id}`).on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
        filter: `user_id=eq.${user.id}`,
      },
      () => {
        void queryClient.invalidateQueries({ queryKey: ['sc-free-inbox'] })
        void queryClient.invalidateQueries({ queryKey: ['sc-mentor-dashboard'] })
      },
    )
    void (async () => {
      const authed = await setRealtimeAuth()
      if (!cancelled && authed) channel.subscribe()
    })()
    return () => {
      cancelled = true
      void sb.removeChannel(channel)
    }
  }, [user, queryClient])

  // Notification deep link (?request=<id>): land on the inbox even if
  // this page was already open on another section, then scroll the
  // highlighted card into view once it has loaded (once per request).
  useEffect(() => {
    if (highlightRequestId) setSectionState('inbox')
  }, [highlightRequestId])
  const scrolledToRequestRef = useRef<string | null>(null)
  const inboxRows = inbox.data?.data
  useEffect(() => {
    if (!highlightRequestId || section !== 'inbox' || !inboxRows) return
    if (scrolledToRequestRef.current === highlightRequestId) return
    const el = document.getElementById(`free-request-${highlightRequestId}`)
    if (el) {
      scrolledToRequestRef.current = highlightRequestId
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [highlightRequestId, section, inboxRows])

  // --- Actions ---
  const [meetingAction, setMeetingAction] = useState<{ kind: 'accept' | 'start'; consultation: Consultation } | null>(null)
  const [meetingUrl, setMeetingUrl] = useState('')
  const [declineTarget, setDeclineTarget] = useState<Consultation | null>(null)
  const [completeTarget, setCompleteTarget] = useState<Consultation | null>(null)

  const meetingMutation = useMutation({
    mutationFn: async () => {
      if (!meetingAction) throw new Error('No consultation selected.')
      const token = await tokenOrThrow()
      const url = meetingUrl.trim() || null
      return meetingAction.kind === 'accept'
        ? studentConnectApi.acceptConsultation(token, meetingAction.consultation.id, url)
        : studentConnectApi.startConsultation(token, meetingAction.consultation.id, url)
    },
    onSuccess: async () => {
      const kind = meetingAction?.kind
      setMeetingAction(null)
      setMeetingUrl('')
      await onActionSuccess(
        kind === 'accept'
          ? 'Booking accepted. Please start the consultation before the deadline.'
          : 'Consultation started. The student can see the meeting link and message thread.',
      )
    },
    onError: onActionError,
  })
  const declineMutation = useMutation({
    mutationFn: async (reason: string) => {
      if (!declineTarget) throw new Error('No consultation selected.')
      return studentConnectApi.declineConsultation(await tokenOrThrow(), declineTarget.id, reason || null)
    },
    onSuccess: async () => {
      setDeclineTarget(null)
      await onActionSuccess('Booking declined. The student will be refunded or reassigned by admin.')
    },
    onError: onActionError,
  })
  const completeMutation = useMutation({
    mutationFn: async () => {
      if (!completeTarget) throw new Error('No consultation selected.')
      return studentConnectApi.completeConsultation(await tokenOrThrow(), completeTarget.id)
    },
    onSuccess: async () => {
      setCompleteTarget(null)
      await onActionSuccess('Consultation marked completed. Your earning becomes payable after student confirmation or the release window.')
    },
    onError: onActionError,
  })
  const freeMutation = useMutation({
    mutationFn: async (input: { id: string; action: 'accept' | 'decline' }) => {
      const token = await tokenOrThrow()
      return input.action === 'accept'
        ? studentConnectApi.acceptFreeRequest(token, input.id)
        : studentConnectApi.declineFreeRequest(token, input.id)
    },
    onSuccess: async (req) => {
      await onActionSuccess(
        req.status === 'accepted'
          ? 'Free-connect request accepted — a message thread is open with the student.'
          : 'Free-connect request declined.',
      )
    },
    onError: onActionError,
  })
  const availabilityMutation = useMutation({
    mutationFn: async (slots: { day_of_week: number; start_time: string; end_time: string }[]) =>
      studentConnectApi.setAvailability(await tokenOrThrow(), slots),
    onSuccess: () => void onActionSuccess('Availability saved.'),
    onError: onActionError,
  })
  const statusMutation = useMutation({
    mutationFn: async (status: AvailabilityStatus) =>
      studentConnectApi.setAvailabilityStatus(await tokenOrThrow(), status),
    onSuccess: () => void onActionSuccess('Availability status updated.'),
    onError: onActionError,
  })

  if (me.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }
  if (me.isError) {
    return (
      <div className="container-x py-8">
        <ErrorState error={me.error} onRetry={() => me.refetch()} title="Could not load your mentor dashboard" />
      </div>
    )
  }
  if (!me.data) {
    return (
      <div className="container-x py-8">
        <EmptyState
          title="You are not a Student Connect mentor yet"
          description="Verified Student mentors are currently enrolled students whose college ID admin has verified. If you study at a college, apply with your college ID and your bookings, earnings and free-connect inbox will appear here."
          icon={<BadgeCheck className="h-6 w-6" aria-hidden />}
          action={<MentorApplyCta className="btn-primary" />}
        />
      </div>
    )
  }

  const mentor = me.data
  const all = consultations.data?.data ?? []
  const newRequests = all.filter((c) => ['mentor_notified', 'confirmed'].includes(c.status))
  const active = all.filter((c) => ['accepted', 'contact_pending', 'consultation_started'].includes(c.status))
  const history = all.filter(
    (c) => !['mentor_notified', 'confirmed', 'accepted', 'contact_pending', 'consultation_started'].includes(c.status),
  )
  const d = dashboard.data

  const consultationActions = (c: Consultation) => (
    <div className="mt-4 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
      {['mentor_notified', 'confirmed'].includes(c.status) && (
        <>
          <Button size="sm" onClick={() => { setMeetingAction({ kind: 'accept', consultation: c }); setMeetingUrl(c.meeting_url ?? '') }}>
            <CheckCircle2 className="h-4 w-4" aria-hidden /> Accept booking
          </Button>
          <Button variant="outline" size="sm" className="text-danger hover:bg-red-50" onClick={() => setDeclineTarget(c)}>
            Decline
          </Button>
        </>
      )}
      {['accepted', 'contact_pending', 'mentor_notified', 'confirmed'].includes(c.status) && (
        <Button size="sm" variant={['mentor_notified', 'confirmed'].includes(c.status) ? 'outline' : 'primary'} onClick={() => { setMeetingAction({ kind: 'start', consultation: c }); setMeetingUrl(c.meeting_url ?? '') }}>
          <Play className="h-4 w-4" aria-hidden /> Start consultation
        </Button>
      )}
      {c.status === 'consultation_started' && (
        <Button size="sm" onClick={() => setCompleteTarget(c)}>
          <CheckCircle2 className="h-4 w-4" aria-hidden /> Mark completed
        </Button>
      )}
      <MessageThreadLink conversationId={c.conversation_id} label="Message student" />
    </div>
  )

  return (
    <div className="container-x py-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="eyebrow">Verified Student Connect</p>
          <h1 className="page-title mt-1">Mentor dashboard</h1>
          <p className="page-subtitle break-words">
            {mentor.full_name ?? 'Mentor'}
            {mentor.college_name ? ` · ${mentor.college_name}` : ''}
            {[mentor.course, mentor.branch].filter(Boolean).length > 0
              ? ` · ${[mentor.course, mentor.branch].filter(Boolean).join(' · ')}`
              : ''}
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <VerificationStatusPill status={mentor.verification_status} />
          {approved && <AvailabilityPill status={mentor.availability_status} />}
          <Link to="/notifications" className="btn-secondary flex-1 sm:flex-none">
            <Bell className="h-4 w-4" aria-hidden /> Notifications
          </Link>
        </div>
      </div>

      {!approved && (
        <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
          Your application is <strong className="font-medium">{humanizeStatus((mentor.verification_status ?? 'pending'))}</strong>.
          {mentor.review_reason ? ` Admin note: ${mentor.review_reason}` : ''} Bookings and the
          free-connect inbox open once admin verifies you.{' '}
          <Link to="/student-connect/apply" className="font-medium text-royal hover:underline">
            View or update your application
          </Link>
        </p>
      )}
      {notice && (
        <p className="mt-4 rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900" role="status">
          {notice}
        </p>
      )}
      {actionError && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {actionError}
        </p>
      )}

      {dashboard.isPending ? (
        <div className="mt-6"><LoadingSkeleton lines={3} /></div>
      ) : dashboard.isError ? (
        <div className="mt-6">
          <ErrorState error={dashboard.error} onRetry={() => dashboard.refetch()} title="Could not load dashboard summary" />
        </div>
      ) : d ? (
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: 'New booking requests', value: d.new_requests },
            { label: 'Active consultations', value: d.active_consultations },
            { label: 'Free-connect inbox', value: d.free_inbox_count },
            { label: 'Completed consultations', value: d.completed_consultations },
            { label: 'Earnings pending', value: formatMoneyPaise(d.earnings.pending_paise) },
            { label: 'Earnings payable', value: formatMoneyPaise(d.earnings.payable_paise) },
            { label: 'Earnings paid out', value: formatMoneyPaise(d.earnings.paid_paise) },
            {
              label: 'Rating',
              value: d.rating_count > 0 ? `${d.rating_avg.toFixed(1)} / 5 (${d.rating_count})` : 'No reviews yet',
            },
          ].map((stat) => (
            <div key={stat.label} className="card p-4">
              <p className="text-sm text-muted">{stat.label}</p>
              <p className="mt-1 break-words text-2xl font-extrabold text-ink">{stat.value}</p>
            </div>
          ))}
          {d.sla_breached > 0 && (
            <p className="text-sm font-medium text-danger sm:col-span-2 lg:col-span-4" role="alert">
              {d.sla_breached} booking{d.sla_breached === 1 ? '' : 's'} missed the response deadline.
              Admin may reassign or refund those bookings.
            </p>
          )}
        </div>
      ) : null}

      <div className="-mx-1 mt-6 flex gap-2 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="tablist" aria-label="Mentor dashboard sections">
        {SECTIONS.map((s) => (
          <Button
            key={s.id}
            variant={section === s.id ? 'primary' : 'outline'}
            size="sm"
            role="tab"
            aria-selected={section === s.id}
            onClick={() => setSection(s.id)}
            className="shrink-0"
          >
            {s.label}
            {s.id === 'requests' && newRequests.length > 0 ? ` (${newRequests.length})` : ''}
            {s.id === 'inbox' && (inbox.data?.data.length ?? 0) > 0 ? ` (${inbox.data?.data.length})` : ''}
          </Button>
        ))}
      </div>

      <div className="mt-6">
        {(section === 'requests' || section === 'active' || section === 'history') && (
          consultations.isPending ? (
            <LoadingSkeleton lines={5} />
          ) : consultations.isError ? (
            <ErrorState error={consultations.error} onRetry={() => consultations.refetch()} title="Could not load your consultations" />
          ) : (
            (() => {
              const list = section === 'requests' ? newRequests : section === 'active' ? active : history
              if (list.length === 0) {
                return (
                  <EmptyState
                    title={
                      section === 'requests'
                        ? 'No new booking requests'
                        : section === 'active'
                          ? 'No active consultations'
                          : 'No past consultations yet'
                    }
                    description={
                      approved
                        ? 'Premium bookings assigned to you will appear here with the student question and response deadline.'
                        : 'Bookings open once your mentor application is verified.'
                    }
                    icon={<MessageSquare className="h-6 w-6" aria-hidden />}
                  />
                )
              }
              return (
                <div className="space-y-4">
                  {list.map((c) => (
                    <ConsultationSummary key={c.id} consultation={c} showStudent>
                      {consultationActions(c)}
                    </ConsultationSummary>
                  ))}
                </div>
              )
            })()
          )
        )}

        {section === 'inbox' && (
          !approved ? (
            <EmptyState
              title="Free-connect inbox opens after verification"
              description="Once admin approves your mentor application, free-connect requests for you and your college will appear here."
              icon={<MessageSquare className="h-6 w-6" aria-hidden />}
              action={<Link to="/student-connect/apply" className="btn-primary">View application</Link>}
            />
          ) : inbox.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : inbox.isError ? (
            <ErrorState error={inbox.error} onRetry={() => inbox.refetch()} title="Could not load your free-connect inbox" />
          ) : inbox.data.data.length === 0 ? (
            <EmptyState
              title="No free-connect requests waiting"
              description={
                highlightRequestId
                  ? 'That request is no longer waiting — it may already have been accepted, declined or withdrawn. New requests sent to you, and open requests for your college, will appear here oldest first.'
                  : 'Requests sent to you, and open requests for your college, will appear here oldest first.'
              }
              icon={<MessageSquare className="h-6 w-6" aria-hidden />}
            />
          ) : (
            <>
              {highlightRequestId &&
                !inbox.data.data.some((r) => r.id === highlightRequestId) && (
                  <p
                    className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
                    role="status"
                  >
                    That request is no longer waiting in your inbox — it may already have been
                    accepted, declined or withdrawn. Your current waiting requests are below.
                  </p>
                )}
              <ul className="space-y-4">
                {inbox.data.data.map((r) => {
                  const highlighted = r.id === highlightRequestId
                  return (
                    <li
                      key={r.id}
                      id={`free-request-${r.id}`}
                      className={`card scroll-mt-24 p-4 sm:p-5 ${
                        highlighted ? 'bg-blue-50/60 ring-2 ring-royal' : ''
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <ProfileAvatar profile={r.requester} size="md" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <h3 className="min-w-0 break-words text-base font-semibold text-slate-900">
                              {r.requester?.full_name ?? 'Student'}
                              {highlighted && (
                                <Badge tone="amber" className="ml-2">New request</Badge>
                              )}
                              {r.mentor_id ? (
                                <Badge tone="blue" className="ml-2">Sent to you</Badge>
                              ) : (
                                <Badge tone="outline" className="ml-2">Open to your college</Badge>
                              )}
                              {r.status !== 'pending' && (
                                <Badge tone="outline" className="ml-2">{r.status}</Badge>
                              )}
                            </h3>
                            <span className="shrink-0 text-xs text-muted">{formatDateTime(r.created_at)}</span>
                          </div>
                          <p className="mt-0.5 text-sm text-slate-600">
                            {[r.requester?.course, r.requester?.branch].filter(Boolean).join(' · ') || 'Course not listed'}
                            {r.requester?.academic_year ? ` · Year ${r.requester.academic_year}` : ''}
                            {r.requester?.college_name ? ` · ${r.requester.college_name}` : ''}
                            {r.college_name && r.college_name !== r.requester?.college_name
                              ? ` · ${r.college_name}`
                              : ''}
                          </p>
                        </div>
                      </div>
                      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">{r.message}</p>
                      <div className="mt-4 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
                        {r.status === 'pending' && (
                          <Button size="sm" disabled={freeMutation.isPending} onClick={() => freeMutation.mutate({ id: r.id, action: 'accept' })}>
                            {freeMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                            Accept &amp; open chat
                          </Button>
                        )}
                        {r.conversation_id && (
                          <Link to={`/messages/${r.conversation_id}`} className="btn-secondary">
                            <MessageSquare className="h-4 w-4" aria-hidden /> Open chat
                          </Link>
                        )}
                        {r.status === 'pending' &&
                          (r.mentor_id ? (
                            <Button
                              variant="outline"
                              size="sm"
                              className="text-danger hover:bg-red-50"
                              disabled={freeMutation.isPending}
                              onClick={() => freeMutation.mutate({ id: r.id, action: 'decline' })}
                            >
                              Decline
                            </Button>
                          ) : (
                            <p className="self-center text-xs text-muted">
                              Open requests cannot be declined — they stay available to other mentors of your college.
                            </p>
                          ))}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </>
          )
        )}

        {section === 'earnings' && (
          <div className="space-y-6">
            <section aria-labelledby="mentor-earnings-title">
              <h2 id="mentor-earnings-title" className="section-title flex items-center gap-2">
                <IndianRupee className="h-5 w-5 text-royal" aria-hidden /> Earnings
              </h2>
              {earnings.isPending ? (
                <div className="mt-4"><LoadingSkeleton lines={4} /></div>
              ) : earnings.isError ? (
                <div className="mt-4">
                  <ErrorState error={earnings.error} onRetry={() => earnings.refetch()} title="Could not load earnings" />
                </div>
              ) : (
                <>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    {[
                      { label: 'Pending', value: earnings.data.summary.pending_paise },
                      { label: 'Payable', value: earnings.data.summary.payable_paise },
                      { label: 'Paid', value: earnings.data.summary.paid_paise },
                      { label: 'Reversed', value: earnings.data.summary.reversed_paise },
                    ].map((x) => (
                      <div key={x.label} className="card p-4">
                        <p className="text-sm text-muted">{x.label}</p>
                        <p className="mt-1 break-words text-xl font-extrabold text-ink">{formatMoneyPaise(x.value)}</p>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 text-sm text-muted">
                    Pending earnings become payable after the student confirms the consultation or the
                    release window passes. Admin records payouts manually — no money moves automatically.
                  </p>
                  {earnings.data.data.length === 0 ? (
                    <div className="mt-4">
                      <EmptyState title="No earnings yet" description="Completed premium consultations will create earning rows here." icon={<Wallet className="h-6 w-6" aria-hidden />} />
                    </div>
                  ) : (
                    <div className="card mt-4 overflow-x-auto">
                      <table className="w-full min-w-[640px] text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 text-muted">
                            <th className="px-4 py-3 font-medium">Date</th>
                            <th className="px-4 py-3 font-medium">Gross</th>
                            <th className="px-4 py-3 font-medium">Commission</th>
                            <th className="px-4 py-3 font-medium">You earn</th>
                            <th className="px-4 py-3 font-medium">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {earnings.data.data.map((e) => (
                            <tr key={e.id} className="border-b border-slate-100 last:border-0">
                              <td className="px-4 py-3">{formatDate(e.created_at)}</td>
                              <td className="px-4 py-3">{formatMoneyPaise(e.gross_paise)}</td>
                              <td className="px-4 py-3">{formatMoneyPaise(e.commission_paise)}</td>
                              <td className="px-4 py-3 font-medium">{formatMoneyPaise(e.net_paise)}</td>
                              <td className="px-4 py-3"><Badge tone={e.status === 'paid' ? 'green' : e.status === 'payable' ? 'blue' : e.status === 'reversed' ? 'red' : 'amber'}>{e.status}</Badge></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </section>

            <section aria-labelledby="mentor-payouts-title">
              <h2 id="mentor-payouts-title" className="section-title flex items-center gap-2">
                <Wallet className="h-5 w-5 text-royal" aria-hidden /> Payout history
              </h2>
              {payouts.isPending ? (
                <div className="mt-4"><LoadingSkeleton lines={3} /></div>
              ) : payouts.isError ? (
                <div className="mt-4">
                  <ErrorState error={payouts.error} onRetry={() => payouts.refetch()} title="Could not load payouts" />
                </div>
              ) : payouts.data.data.length === 0 ? (
                <div className="mt-4">
                  <EmptyState title="No payouts yet" description="When admin pays out your payable earnings, the record will appear here." icon={<Wallet className="h-6 w-6" aria-hidden />} />
                </div>
              ) : (
                <ul className="mt-4 space-y-3">
                  {payouts.data.data.map((p) => (
                    <li key={p.id} className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                      <span className="min-w-0 flex-1 break-words">
                        <strong className="font-semibold text-ink">{formatMoneyPaise(p.amount_paise)}</strong>
                        {p.method_note ? <span className="text-slate-600"> · {p.method_note}</span> : null}
                        <span className="block text-xs text-muted">
                          {p.processed_at ? `Processed ${formatDateTime(p.processed_at)}` : `Created ${formatDateTime(p.created_at)}`}
                        </span>
                      </span>
                      <Badge tone={p.status === 'processed' ? 'green' : p.status === 'failed' ? 'red' : 'amber'} className="shrink-0">{p.status}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}

        {section === 'reviews' && (
          reviews.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : reviews.isError ? (
            <ErrorState error={reviews.error} onRetry={() => reviews.refetch()} title="Could not load reviews" />
          ) : (
            <>
              <p className="flex items-center gap-2 text-sm text-slate-700">
                <Star className="h-5 w-5 fill-amber-400 text-amber-400" aria-hidden />
                {reviews.data.rating_count > 0
                  ? `${reviews.data.rating_avg.toFixed(1)} / 5 from ${reviews.data.rating_count} review${reviews.data.rating_count === 1 ? '' : 's'}`
                  : 'No reviews yet — completed premium consultations can be rated by students.'}
              </p>
              {reviews.data.data.length > 0 && (
                <ul className="mt-4 space-y-3">
                  {reviews.data.data.map((r) => (
                    <li key={r.id} className="card p-4">
                      <p className="flex items-center gap-1 text-sm font-medium text-ink" aria-label={`${r.rating} out of 5 stars`}>
                        {Array.from({ length: 5 }).map((_, i) => (
                          <Star key={i} className={`h-4 w-4 ${i < r.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`} aria-hidden />
                        ))}
                        <span className="ml-2 text-xs font-normal text-muted">{formatDate(r.created_at)}</span>
                      </p>
                      {r.body && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700">{r.body}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )
        )}

        {section === 'availability' && (
          <div className="card p-4 sm:p-5">
            <h2 className="section-title">Availability &amp; profile</h2>
            <p className="section-subtitle">
              Profile details (name, branch, expertise, documents) are edited on your application page.
            </p>
            <div className="mt-4 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
              <Link to="/student-connect/apply" className="btn-secondary">Edit mentor profile</Link>
              <Link to="/notifications" className="btn-secondary">
                <Bell className="h-4 w-4" aria-hidden /> Notifications
              </Link>
            </div>
            {(mentor.verification_status === 'approved' || mentor.verification_status === 'pending') ? (
              <>
                <div className="mt-5 w-full sm:max-w-xs">
                  <label htmlFor="mentor-availability-status" className="label">Availability status</label>
                  <Select
                    id="mentor-availability-status"
                    value={mentor.availability_status}
                    disabled={statusMutation.isPending}
                    onChange={(e) => statusMutation.mutate(e.target.value as AvailabilityStatus)}
                  >
                    <option value="available">Available now</option>
                    <option value="busy">Busy</option>
                    <option value="offline">Offline</option>
                  </Select>
                </div>
                <div className="mt-5">
                  <AvailabilityEditor
                    initial={mentor.availability}
                    busy={availabilityMutation.isPending}
                    onSave={(slots) => availabilityMutation.mutate(slots)}
                  />
                </div>
              </>
            ) : (
              <p className="mt-4 text-sm text-slate-700">
                Availability can be set while your application is pending or approved.
              </p>
            )}
          </div>
        )}
      </div>

      <Dialog
        open={!!meetingAction}
        onClose={() => setMeetingAction(null)}
        title={meetingAction?.kind === 'start' ? 'Start consultation' : 'Accept booking'}
      >
        <p className="text-sm leading-relaxed text-slate-600">
          {meetingAction?.kind === 'start'
            ? 'Starting tells the student the consultation has begun and stops the response-deadline countdown. Add a meeting link if you will talk on a call; otherwise use the message thread.'
            : 'Accepting commits you to start before the deadline shown on the booking. You can add a meeting link now or when you start.'}
        </p>
        <div className="mt-3">
          <label htmlFor="meeting-url" className="label">Meeting link (optional)</label>
          <Input
            id="meeting-url"
            value={meetingUrl}
            onChange={(e) => setMeetingUrl(e.target.value)}
            placeholder="https://meet.google.com/…"
            inputMode="url"
          />
        </div>
        {actionError && (
          <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">{actionError}</p>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
          <Button variant="outline" size="sm" onClick={() => setMeetingAction(null)} disabled={meetingMutation.isPending}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={meetingMutation.isPending || (!!meetingUrl.trim() && !/^https?:\/\//i.test(meetingUrl.trim()))}
            onClick={() => meetingMutation.mutate()}
          >
            {meetingMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {meetingAction?.kind === 'start' ? 'Start now' : 'Accept booking'}
          </Button>
        </div>
        {!!meetingUrl.trim() && !/^https?:\/\//i.test(meetingUrl.trim()) && (
          <p className="mt-2 text-xs text-danger">Meeting link must start with http:// or https://.</p>
        )}
      </Dialog>

      <ActionDialog
        open={!!declineTarget}
        title="Decline this booking?"
        description={
          declineTarget
            ? `Booking ${declineTarget.booking_code} will be cancelled and the student refunded (or reassigned by admin). This cannot be undone.`
            : undefined
        }
        confirmLabel="Decline booking"
        confirmVariant="danger"
        requireText
        textLabel="Reason (shown to the student)"
        textPlaceholder="e.g. I am travelling this week and cannot take this consultation."
        textHint="Required — this is shown to the student."
        busy={declineMutation.isPending}
        error={actionError}
        onClose={() => setDeclineTarget(null)}
        onConfirm={(reason) => declineMutation.mutate(reason)}
      />

      <ActionDialog
        open={!!completeTarget}
        title="Mark consultation completed?"
        description={
          completeTarget
            ? `Booking ${completeTarget.booking_code} will be marked completed. The student can then confirm and review it, and your earning will be created.`
            : undefined
        }
        confirmLabel="Mark completed"
        busy={completeMutation.isPending}
        error={actionError}
        onClose={() => setCompleteTarget(null)}
        onConfirm={() => completeMutation.mutate()}
      />
    </div>
  )
}
