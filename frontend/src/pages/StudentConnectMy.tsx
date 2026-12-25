// /student-connect/my — the student's Student Connect home: active
// conversations, premium bookings with SLA countdowns, free-connect
// requests, subscription minutes + plans, payment history, and booking
// actions (cancel, refund request, confirm, review).
import { useState } from 'react'
import { humanizeStatus } from '../lib/labels'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Loader2,
  MessageSquare,
  Sparkles,
  Star,
  TriangleAlert,
  Wallet,
} from 'lucide-react'
import { ApiClientError } from '../lib/api'
import { formatPrice, openRazorpayCheckout, type RazorpaySuccessResponse } from '../lib/apiMentoring'
import {
  formatDate,
  formatDateTime,
  formatMoneyPaise,
  studentConnectApi,
  type Consultation,
  type ScReview,
  type SubscriptionPlan,
} from '../lib/apiStudentConnect'
import { useAuth } from '../context/AuthContext'
import { ActionDialog } from '../components/ApprovalWidgets'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { Textarea } from '../components/ui/input'
import {
  ConsultationSummary,
  FreeRequestStatusPill,
  MessageThreadLink,
} from '../components/StudentConnectWidgets'

type Section = 'bookings' | 'conversations' | 'free' | 'subscriptions' | 'payments'
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'bookings', label: 'Premium bookings' },
  { id: 'conversations', label: 'Conversations' },
  { id: 'free', label: 'Free-connect requests' },
  { id: 'subscriptions', label: 'Subscriptions' },
  { id: 'payments', label: 'Payment history' },
]

const ACTIVE_STATUSES = [
  'payment_pending',
  'confirmed',
  'mentor_notified',
  'accepted',
  'contact_pending',
  'consultation_started',
  'sla_breached',
  'refund_pending',
]

export function StudentConnectMyPage() {
  const { user, getToken } = useAuth()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const [section, setSectionState] = useState<Section>(() => {
    const p = params.get('section')
    if (p && SECTIONS.some((s) => s.id === p)) return p as Section
    if (location.pathname.endsWith('/consultations')) return 'bookings'
    return 'bookings'
  })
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
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['sc-my-consultations'] }),
      queryClient.invalidateQueries({ queryKey: ['sc-my-free-requests'] }),
      queryClient.invalidateQueries({ queryKey: ['sc-my-subscriptions'] }),
    ])
  }
  const onSuccess = async (msg: string) => {
    setNotice(msg)
    setActionError(null)
    await refresh()
  }
  const onError = (e: unknown) =>
    setActionError(e instanceof Error ? e.message : 'That action failed. Please refresh and try again.')

  const consultations = useQuery({
    queryKey: ['sc-my-consultations'],
    queryFn: async () => studentConnectApi.myConsultations(await tokenOrThrow()),
    enabled: !!user,
  })
  const freeRequests = useQuery({
    queryKey: ['sc-my-free-requests'],
    queryFn: async () => studentConnectApi.myFreeRequests(await tokenOrThrow()),
    enabled: !!user,
  })
  const subscriptions = useQuery({
    queryKey: ['sc-my-subscriptions'],
    queryFn: async () => studentConnectApi.mySubscriptions(await tokenOrThrow()),
    enabled: !!user,
  })
  const plans = useQuery({
    queryKey: ['sc-subscription-plans'],
    queryFn: async () => studentConnectApi.subscriptionPlans(await tokenOrThrow()),
    enabled: !!user && section === 'subscriptions',
  })

  const [cancelTarget, setCancelTarget] = useState<Consultation | null>(null)
  const [refundTarget, setRefundTarget] = useState<Consultation | null>(null)
  const [confirmTarget, setConfirmTarget] = useState<Consultation | null>(null)
  const [reviewTarget, setReviewTarget] = useState<Consultation | null>(null)

  const cancelMutation = useMutation({
    mutationFn: async (reason: string) => {
      if (!cancelTarget) throw new Error('No booking selected.')
      return studentConnectApi.cancelConsultation(await tokenOrThrow(), cancelTarget.id, reason || null)
    },
    onSuccess: async (c) => {
      setCancelTarget(null)
      await onSuccess(
        c.status === 'refund_pending'
          ? `Booking ${c.booking_code} cancelled — a refund is queued for admin processing.`
          : `Booking ${c.booking_code} cancelled.`,
      )
    },
    onError,
  })
  const refundMutation = useMutation({
    mutationFn: async (reason: string) => {
      if (!refundTarget) throw new Error('No booking selected.')
      return studentConnectApi.requestRefund(await tokenOrThrow(), refundTarget.id, reason || null)
    },
    onSuccess: async (c) => {
      setRefundTarget(null)
      await onSuccess(
        c.status === 'refunded'
          ? `Refund completed for booking ${c.booking_code} (subscription minutes restored where applicable).`
          : `Refund requested for booking ${c.booking_code}. Admin will review and process it.`,
      )
    },
    onError,
  })
  const confirmMutation = useMutation({
    mutationFn: async () => {
      if (!confirmTarget) throw new Error('No booking selected.')
      return studentConnectApi.confirmConsultation(await tokenOrThrow(), confirmTarget.id)
    },
    onSuccess: async (c) => {
      setConfirmTarget(null)
      await onSuccess(`Consultation ${c.booking_code} confirmed. Thank you — you can leave a review now.`)
    },
    onError,
  })
  const cancelFreeMutation = useMutation({
    mutationFn: async (id: string) => studentConnectApi.cancelFreeRequest(await tokenOrThrow(), id),
    onSuccess: () => void onSuccess('Free-connect request cancelled.'),
    onError,
  })

  const all = consultations.data?.data ?? []
  const activeBookings = all.filter((c) => ACTIVE_STATUSES.includes(c.status))
  const pastBookings = all.filter((c) => !ACTIVE_STATUSES.includes(c.status))
  const free = freeRequests.data?.data ?? []
  const conversations = [
    ...free
      .filter((r) => r.status === 'accepted' && r.conversation_id)
      .map((r) => ({
        key: `free-${r.id}`,
        title: r.mentor?.full_name ?? 'Verified student',
        subtitle: `Free connect · ${r.college_name ?? 'College'}`,
        conversationId: r.conversation_id as string,
        date: r.responded_at ?? r.created_at,
      })),
    ...all
      .filter((c) => c.conversation_id && !['cancelled', 'expired', 'refunded'].includes(c.status))
      .map((c) => ({
        key: `premium-${c.id}`,
        title: c.mentor?.full_name ?? 'Verified student',
        subtitle: `Premium · ${c.category_label} · ${c.booking_code}`,
        conversationId: c.conversation_id as string,
        date: c.created_at,
      })),
  ]
  const activeSubs = (subscriptions.data?.data ?? []).filter((s) => s.status === 'active')
  const remainingMinutes = activeSubs.reduce((n, s) => n + s.minutes_remaining, 0)

  const bookingActions = (c: Consultation) => {
    const canCancel = ['payment_pending', 'mentor_notified', 'confirmed', 'accepted', 'contact_pending'].includes(c.status)
    const canRefund =
      ['accepted', 'contact_pending', 'consultation_started', 'completed', 'sla_breached', 'mentor_notified', 'confirmed'].includes(c.status) &&
      (!!c.payment || !!c.subscription_id)
    const canConfirm =
      (['accepted', 'contact_pending', 'consultation_started'].includes(c.status)) ||
      (c.status === 'completed' && !c.user_confirmed_at)
    const myReview = c.my_review ?? null
    const canReview = c.status === 'completed' && !myReview
    const editableUntil = myReview?.editable_until
      ? Date.parse(myReview.editable_until)
      : myReview?.created_at
        ? Date.parse(myReview.created_at) + 7 * 24 * 60 * 60 * 1000
        : NaN
    const canEditReview =
      c.status === 'completed' && !!myReview && !Number.isNaN(editableUntil) && Date.now() <= editableUntil
    return (
      <div className="mt-4">
        {myReview && (
          <div className="mb-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
            <p className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-900">Your rating:</span>
              <span className="inline-flex items-center gap-0.5" aria-label={`${myReview.rating} out of 5 stars`}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star
                    key={n}
                    className={`h-4 w-4 ${n <= myReview.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`}
                    aria-hidden
                  />
                ))}
              </span>
              <span>{myReview.rating} / 5</span>
              {myReview.created_at && <span className="text-muted">· {formatDate(myReview.created_at)}</span>}
            </p>
            {myReview.body && <p className="mt-1 whitespace-pre-wrap break-words">{myReview.body}</p>}
            {myReview.is_hidden ? (
              <p className="mt-1 text-xs text-muted">
                This review was hidden by admin and does not count toward the mentor&apos;s rating.
              </p>
            ) : canEditReview ? (
              <p className="mt-1 text-xs text-muted">
                You can edit this rating until {formatDate(myReview.editable_until)}.
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted">The 7-day edit window for this rating has closed.</p>
            )}
          </div>
        )}
        <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
        <MessageThreadLink conversationId={c.conversation_id} label="Message mentor" />
        {canConfirm && (
          <Button size="sm" onClick={() => setConfirmTarget(c)}>
            <CheckCircle2 className="h-4 w-4" aria-hidden />
            {c.status === 'completed' ? 'Confirm consultation happened' : 'Confirm consultation done'}
          </Button>
        )}
        {canReview && (
          <Button variant="outline" size="sm" onClick={() => setReviewTarget(c)}>
            <Star className="h-4 w-4" aria-hidden /> Rate &amp; review
          </Button>
        )}
        {canEditReview && (
          <Button variant="outline" size="sm" onClick={() => setReviewTarget(c)}>
            <Star className="h-4 w-4" aria-hidden /> Edit rating
          </Button>
        )}
        {canCancel && (
          <Button variant="outline" size="sm" className="text-danger hover:bg-red-50" onClick={() => setCancelTarget(c)}>
            Cancel booking
          </Button>
        )}
        {canRefund && c.status !== 'refund_pending' && (
          <Button variant="outline" size="sm" onClick={() => setRefundTarget(c)}>
            Request refund
          </Button>
        )}
        {c.status === 'payment_pending' && (
          <p className="basis-full self-center text-xs text-muted">
            Payment is not verified yet. Reopen the college page booking to retry payment, or cancel
            this booking — you will not be charged twice for the same booking.
          </p>
        )}
        </div>
      </div>
    )
  }

  return (
    <div className="container-x py-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="eyebrow">Verified Student Connect</p>
          <h1 className="page-title mt-1">My Student Connect</h1>
          <p className="page-subtitle">
            Your premium bookings, free-connect requests, conversations and subscription minutes.
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
          <Link to="/student-connect" className="btn-primary">
            <Sparkles className="h-4 w-4" aria-hidden /> Find a verified student
          </Link>
          <Link to="/student-connect/mentor" className="btn-secondary">Mentor dashboard</Link>
        </div>
      </div>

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

      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <div className="card p-4">
          <p className="text-sm text-muted">Active premium bookings</p>
          <p className="mt-1 text-2xl font-extrabold text-ink">
            {consultations.isPending ? '…' : activeBookings.length}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-sm text-muted">Open conversations</p>
          <p className="mt-1 text-2xl font-extrabold text-ink">
            {consultations.isPending || freeRequests.isPending ? '…' : conversations.length}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-sm text-muted">Subscription minutes left</p>
          <p className="mt-1 text-2xl font-extrabold text-ink">
            {subscriptions.isPending ? '…' : remainingMinutes}
          </p>
        </div>
      </div>

      <div className="-mx-1 mt-6 flex gap-2 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="tablist" aria-label="My Student Connect sections">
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
          </Button>
        ))}
      </div>

      <div className="mt-6">
        {section === 'bookings' && (
          consultations.isPending ? (
            <LoadingSkeleton lines={5} />
          ) : consultations.isError ? (
            <ErrorState error={consultations.error} onRetry={() => consultations.refetch()} title="Could not load your bookings" />
          ) : all.length === 0 ? (
            <EmptyState
              title="No premium bookings yet"
              description="Book a verified student from a college Student Connect page — the response deadline is shown before you pay."
              icon={<Sparkles className="h-6 w-6" aria-hidden />}
              action={<Link to="/student-connect" className="btn-primary">Find a college</Link>}
            />
          ) : (
            <div className="space-y-8">
              {activeBookings.length > 0 && (
                <section aria-labelledby="my-active-bookings">
                  <h2 id="my-active-bookings" className="section-title mb-3">Active bookings</h2>
                  <div className="space-y-4">
                    {activeBookings.map((c) => (
                      <ConsultationSummary key={c.id} consultation={c}>
                        {bookingActions(c)}
                      </ConsultationSummary>
                    ))}
                  </div>
                </section>
              )}
              {pastBookings.length > 0 && (
                <section aria-labelledby="my-past-bookings">
                  <h2 id="my-past-bookings" className="section-title mb-3">Booking history</h2>
                  <div className="space-y-4">
                    {pastBookings.map((c) => (
                      <ConsultationSummary key={c.id} consultation={c}>
                        {bookingActions(c)}
                      </ConsultationSummary>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )
        )}

        {section === 'conversations' && (
          consultations.isPending || freeRequests.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : consultations.isError || freeRequests.isError ? (
            <ErrorState
              error={consultations.error ?? freeRequests.error}
              onRetry={() => { void consultations.refetch(); void freeRequests.refetch() }}
              title="Could not load conversations"
            />
          ) : conversations.length === 0 ? (
            <EmptyState
              title="No Student Connect conversations yet"
              description="When a mentor accepts your free request, or your premium booking is confirmed, the message thread appears here."
              icon={<MessageSquare className="h-6 w-6" aria-hidden />}
              action={<Link to="/student-connect" className="btn-primary">Find a verified student</Link>}
            />
          ) : (
            <ul className="space-y-3">
              {conversations.map((conv) => (
                <li key={conv.key} className="card flex flex-col gap-3 p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-medium text-slate-900">{conv.title}</p>
                    <p className="text-sm text-slate-600">
                      {conv.subtitle}
                      {conv.date ? ` · ${formatDate(conv.date)}` : ''}
                    </p>
                  </div>
                  <MessageThreadLink conversationId={conv.conversationId} label="Open conversation" />
                </li>
              ))}
            </ul>
          )
        )}

        {section === 'free' && (
          freeRequests.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : freeRequests.isError ? (
            <ErrorState error={freeRequests.error} onRetry={() => freeRequests.refetch()} title="Could not load free-connect requests" />
          ) : free.length === 0 ? (
            <EmptyState
              title="No free-connect requests yet"
              description="Free connect has no guaranteed response, but it costs nothing to ask a verified student."
              icon={<MessageSquare className="h-6 w-6" aria-hidden />}
              action={<Link to="/student-connect" className="btn-primary">Find a college</Link>}
            />
          ) : (
            <ul className="space-y-4">
              {free.map((r) => (
                <li key={r.id} className="card p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h3 className="break-words text-base font-semibold text-slate-900">
                        {r.mentor ? r.mentor.full_name ?? 'Verified student' : 'Open request'}
                        {r.college_name ? <span className="font-normal text-muted"> · {r.college_name}</span> : null}
                      </h3>
                      <p className="mt-0.5 text-xs text-muted">Sent {formatDateTime(r.created_at)}</p>
                    </div>
                    <FreeRequestStatusPill status={r.status} />
                  </div>
                  <p className="mt-3 whitespace-pre-wrap break-words text-sm text-slate-700">{r.message}</p>
                  <div className="mt-4 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
                    {r.status === 'accepted' && <MessageThreadLink conversationId={r.conversation_id} />}
                    {r.status === 'pending' && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-danger hover:bg-red-50"
                        disabled={cancelFreeMutation.isPending}
                        onClick={() => cancelFreeMutation.mutate(r.id)}
                      >
                        Cancel request
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )
        )}

        {section === 'subscriptions' && (
          <div className="space-y-8">
            <section aria-labelledby="my-subscriptions">
              <h2 id="my-subscriptions" className="section-title">Your subscriptions</h2>
              {subscriptions.isPending ? (
                <div className="mt-4"><LoadingSkeleton lines={3} /></div>
              ) : subscriptions.isError ? (
                <div className="mt-4">
                  <ErrorState error={subscriptions.error} onRetry={() => subscriptions.refetch()} title="Could not load subscriptions" />
                </div>
              ) : subscriptions.data.data.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No subscriptions yet"
                    description="Minute plans let you book premium consultations without paying each time, when admin has enabled them."
                    icon={<Wallet className="h-6 w-6" aria-hidden />}
                  />
                </div>
              ) : (
                <ul className="mt-4 grid gap-4 sm:grid-cols-2">
                  {subscriptions.data.data.map((sub) => (
                    <li key={sub.id} className="card p-4 sm:p-5">
                      <div className="flex items-start justify-between gap-3">
                        <h3 className="min-w-0 break-words font-semibold text-slate-900">{sub.plan?.name ?? 'Subscription'}</h3>
                        <Badge tone={sub.status === 'active' ? 'green' : sub.status === 'payment_pending' ? 'amber' : 'default'} className="shrink-0">
                          {humanizeStatus(sub.status)}
                        </Badge>
                      </div>
                      <p className="mt-2 text-2xl font-extrabold text-ink">
                        {sub.minutes_remaining} <span className="text-sm font-medium text-muted">of {sub.minutes_total} minutes left</span>
                      </p>
                      <div
                        className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"
                        role="progressbar"
                        aria-valuenow={sub.minutes_remaining}
                        aria-valuemin={0}
                        aria-valuemax={sub.minutes_total}
                        aria-label="Minutes remaining"
                      >
                        <div
                          className="h-full bg-royal"
                          style={{ width: `${sub.minutes_total > 0 ? Math.min(100, (sub.minutes_remaining / sub.minutes_total) * 100) : 0}%` }}
                        />
                      </div>
                      <p className="mt-2 text-sm text-slate-600">
                        {sub.minutes_used} minutes used
                        {sub.expires_at ? ` · Expires ${formatDate(sub.expires_at)}` : ''}
                        {sub.college_id ? ' · Valid for one college' : ' · Valid for all colleges'}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="buy-plans">
              <h2 id="buy-plans" className="section-title">Buy minute plans</h2>
              {plans.isPending ? (
                <div className="mt-4"><LoadingSkeleton lines={3} /></div>
              ) : plans.isError ? (
                <div className="mt-4">
                  <ErrorState error={plans.error} onRetry={() => plans.refetch()} title="Could not load subscription plans" />
                </div>
              ) : !plans.data.subscription_enabled ? (
                <p className="mt-3 text-sm text-slate-700" role="status">
                  Subscriptions are currently switched off by admin. You can still book premium
                  consultations per booking from a college page.
                </p>
              ) : plans.data.data.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No subscription plans available yet"
                    description="Admin has not published any minute plans. Per-booking premium consultations still work from college pages."
                    icon={<Wallet className="h-6 w-6" aria-hidden />}
                  />
                </div>
              ) : (
                <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {plans.data.data.map((plan) => (
                    <PlanCard
                      key={plan.id}
                      plan={plan}
                      onPurchased={(msg) => void onSuccess(msg)}
                      onError={onError}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {section === 'payments' && (
          consultations.isPending || subscriptions.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : consultations.isError ? (
            <ErrorState error={consultations.error} onRetry={() => consultations.refetch()} title="Could not load payment history" />
          ) : (
            (() => {
              const rows = [
                ...all
                  .filter((c) => c.payment || c.price_paise > 0 || c.subscription_id)
                  .map((c) => ({
                    key: `c-${c.id}`,
                    title: `Premium consultation ${c.booking_code}`,
                    subtitle: `${c.mentor?.full_name ?? 'Verified student'} · ${c.category_label}`,
                    amount: c.subscription_id
                      ? `${c.duration_minutes} subscription minutes`
                      : formatMoneyPaise(c.payment?.amount ?? c.price_paise),
                    status: c.subscription_id ? c.status : (c.payment?.status ?? c.status),
                    date: c.payment?.verified_at ?? c.created_at,
                  })),
                ...(subscriptions.data?.data ?? []).map((sub) => ({
                  key: `s-${sub.id}`,
                  title: `Subscription — ${sub.plan?.name ?? 'minute plan'}`,
                  subtitle: `${sub.minutes_total} minutes`,
                  amount: sub.plan ? formatMoneyPaise(sub.plan.price_paise) : '—',
                  status: sub.status,
                  date: sub.created_at,
                })),
              ].sort((a, b) => Date.parse(b.date ?? '') - Date.parse(a.date ?? ''))
              if (rows.length === 0) {
                return (
                  <EmptyState
                    title="No payments yet"
                    description="Premium consultation and subscription payments will be listed here with their server-verified status."
                    icon={<Wallet className="h-6 w-6" aria-hidden />}
                  />
                )
              }
              return (
                <div className="card overflow-x-auto">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-muted">
                        <th className="px-4 py-3 font-medium">Item</th>
                        <th className="px-4 py-3 font-medium">Amount</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium">Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.key} className="border-b border-slate-100 last:border-0">
                          <td className="px-4 py-3">
                            <span className="font-medium text-ink">{r.title}</span>
                            <span className="block text-xs text-muted">{r.subtitle}</span>
                          </td>
                          <td className="px-4 py-3">{r.amount}</td>
                          <td className="px-4 py-3">
                            <Badge tone={r.status === 'paid' || r.status === 'active' || r.status === 'completed' ? 'green' : r.status === 'payment_pending' || r.status === 'refund_pending' ? 'amber' : 'default'}>
                              {humanizeStatus(r.status)}
                            </Badge>
                          </td>
                          <td className="px-4 py-3">{formatDate(r.date)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            })()
          )
        )}
      </div>

      <ActionDialog
        open={!!cancelTarget}
        title="Cancel this booking?"
        description={
          cancelTarget
            ? `Booking ${cancelTarget.booking_code}: before mentor acceptance a full refund is queued; after acceptance the refund needs admin approval. Subscription minutes are restored where applicable.`
            : undefined
        }
        confirmLabel="Cancel booking"
        confirmVariant="danger"
        requireText
        textLabel="Reason"
        textPlaceholder="Why are you cancelling?"
        textHint="Required — this is recorded with the cancellation."
        busy={cancelMutation.isPending}
        error={actionError}
        onClose={() => setCancelTarget(null)}
        onConfirm={(reason) => cancelMutation.mutate(reason)}
      />
      <ActionDialog
        open={!!refundTarget}
        title="Request a refund?"
        description={
          refundTarget
            ? `Booking ${refundTarget.booking_code} will be sent to admin for a refund decision. The booking pauses while the refund is reviewed.`
            : undefined
        }
        confirmLabel="Request refund"
        requireText
        textLabel="Reason"
        textPlaceholder="What went wrong?"
        textHint="Required — admin reads this when deciding the refund."
        busy={refundMutation.isPending}
        error={actionError}
        onClose={() => setRefundTarget(null)}
        onConfirm={(reason) => refundMutation.mutate(reason)}
      />
      <ActionDialog
        open={!!confirmTarget}
        title="Confirm consultation"
        description={
          confirmTarget
            ? confirmTarget.status === 'completed'
              ? `Confirm that consultation ${confirmTarget.booking_code} happened. This releases the mentor's earning.`
              : `Mark consultation ${confirmTarget.booking_code} as done. Only do this after you have actually spoken with the mentor.`
            : undefined
        }
        confirmLabel="Confirm"
        busy={confirmMutation.isPending}
        error={actionError}
        onClose={() => setConfirmTarget(null)}
        onConfirm={() => confirmMutation.mutate()}
      />
      {reviewTarget && (
        <ReviewDialog
          consultation={reviewTarget}
          onClose={() => setReviewTarget(null)}
          onDone={async (msg) => {
            setReviewTarget(null)
            await onSuccess(msg)
          }}
          onError={onError}
        />
      )}
    </div>
  )
}

function PlanCard({
  plan,
  onPurchased,
  onError,
}: {
  plan: SubscriptionPlan
  onPurchased: (msg: string) => void
  onError: (e: unknown) => void
}) {
  const { getToken } = useAuth()
  const [busy, setBusy] = useState(false)
  const [pendingVerify, setPendingVerify] = useState<{ id: string; payment: RazorpaySuccessResponse } | null>(null)

  async function buy() {
    if (busy) return
    setBusy(true)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Please log in again to buy a plan.', 401)
      if (pendingVerify) {
        const verified = await studentConnectApi.verifySubscriptionPayment(token, pendingVerify.id, pendingVerify.payment)
        if (!verified.subscription) throw new Error('Verification did not return your subscription. Check above before paying again.')
        setPendingVerify(null)
        onPurchased(`Subscription active: ${verified.subscription.minutes_remaining} minutes available.`)
        return
      }
      const purchase = await studentConnectApi.purchaseSubscription(token, plan.id)
      if (!purchase.order) {
        onPurchased(`Subscription active: ${purchase.subscription.minutes_remaining} minutes available.`)
        return
      }
      const payment = await openRazorpayCheckout(purchase.order)
      setPendingVerify({ id: purchase.subscription.id, payment })
      const verified = await studentConnectApi.verifySubscriptionPayment(token, purchase.subscription.id, payment)
      if (!verified.subscription) throw new Error('Verification did not return your subscription. Do not pay again — retry verification.')
      setPendingVerify(null)
      onPurchased(`Subscription active: ${verified.subscription.minutes_remaining} minutes available.`)
    } catch (e) {
      onError(
        e instanceof ApiClientError && e.status === 503
          ? new Error(`${e.message} No payment was taken.`)
          : e,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="card flex flex-col p-4 sm:p-5">
      <h3 className="break-words font-semibold text-slate-900">{plan.name}</h3>
      <p className="mt-2 text-2xl font-extrabold text-ink">
        {formatPrice(plan.price_paise)}
        <span className="mt-1 block text-sm font-medium text-muted sm:ml-2 sm:mt-0 sm:inline">
          {plan.included_minutes} minutes · valid {plan.validity_days} days
        </span>
      </p>
      <p className="mt-1 text-sm text-slate-600">
        {plan.college_id ? 'Valid for one college (shown at booking).' : 'Valid for all colleges.'}{' '}
        Minutes are deducted per premium booking; unused minutes expire with the plan.
      </p>
      <Button className="mt-4 w-full" disabled={busy} onClick={() => void buy()}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
        {pendingVerify ? 'Retry payment verification' : `Buy for ${formatPrice(plan.price_paise)}`}
      </Button>
    </article>
  )
}

function ReviewDialog({
  consultation,
  onClose,
  onDone,
  onError,
}: {
  consultation: Consultation
  onClose: () => void
  onDone: (msg: string) => Promise<void>
  onError: (e: unknown) => void
}) {
  const { getToken } = useAuth()
  const existing: ScReview | null = consultation.my_review ?? null
  const [rating, setRating] = useState(existing?.rating ?? 5)
  const [body, setBody] = useState(existing?.body ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Please log in again.', 401)
      const input = { rating, body: body.trim() || null }
      const res = existing
        ? await studentConnectApi.editReview(token, consultation.id, input)
        : await studentConnectApi.reviewConsultation(token, consultation.id, input)
      await onDone(
        existing
          ? `Rating updated. ${consultation.mentor?.full_name ?? 'Your mentor'} is now rated ${res.mentor_rating_avg.toFixed(1)} / 5 from ${res.mentor_rating_count} review${res.mentor_rating_count === 1 ? '' : 's'}.`
          : `Review submitted. ${consultation.mentor?.full_name ?? 'Your mentor'} is now rated ${res.mentor_rating_avg.toFixed(1)} / 5. You can edit it for 7 days.`,
      )
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not submit your review.'
      setError(msg)
      onError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${existing ? 'Edit your rating for' : 'Review'} ${consultation.mentor?.full_name ?? 'your mentor'}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <fieldset>
          <legend className="label">Your rating *</legend>
          <div className="flex gap-1" role="radiogroup" aria-label="Rating out of 5">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={rating === n}
                aria-label={`${n} star${n === 1 ? '' : 's'}`}
                onClick={() => setRating(n)}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-lg p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <Star className={`h-7 w-7 ${n <= rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`} aria-hidden />
              </button>
            ))}
          </div>
        </fieldset>
        <div className="mt-4">
          <label htmlFor="review-body" className="label">Review (optional)</label>
          <Textarea
            id="review-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            maxLength={2000}
            placeholder="How helpful was the consultation?"
          />
        </div>
        {error && (
          <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
            {error}
          </p>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {existing ? 'Save rating' : 'Submit review'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
