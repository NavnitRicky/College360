// Super-admin "Student Connect Management" tab: mentor verification
// queue, premium bookings, review moderation, pricing & settings,
// subscription plans, payouts, SLA sweep/breaches and analytics. All data is real backend
// data; empty states are honest. Money inputs are rupees, converted to
// integer paise before sending (server is the authority).
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BarChart3,
  Clock,
  IndianRupee,
  Loader2,
  Search,
  Settings2,
  ShieldCheck,
  Star,
  TriangleAlert,
  Wallet,
} from 'lucide-react'
import {
  BOOKING_LABELS,
  DURATION_MODELS,
  DURATION_MODEL_LABELS,
  SC_CATEGORIES,
  VERIFICATION_LABELS,
  categoryLabel,
  formatDate,
  formatDateTime,
  formatMoneyPaise,
  studentConnectApi,
  type AdminConsultationDetail,
  type BookingStatus,
  type Consultation,
  type DurationModel,
  type MentorVerificationStatus,
  type PricingRow,
  type ScMentorFull,
  type ScReview,
  type ScSettings,
  type SubscriptionPlan,
} from '../lib/apiStudentConnect'
import { ActionDialog, DocumentList } from './ApprovalWidgets'
import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingSkeleton } from './LoadingSkeleton'
import { Pagination } from './Pagination'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Dialog } from './ui/dialog'
import { Input, Select, Textarea } from './ui/input'
import {
  BookingStatusPill,
  CollegePicker,
  ConsultationSummary,
  VerificationStatusPill,
  type PickedCollege,
} from './StudentConnectWidgets'

type Section = 'mentors' | 'bookings' | 'reviews' | 'pricing' | 'payouts' | 'sla' | 'analytics'
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'mentors', label: 'Mentor verification' },
  { id: 'bookings', label: 'Bookings' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'pricing', label: 'Pricing & settings' },
  { id: 'payouts', label: 'Payouts' },
  { id: 'sla', label: 'SLA' },
  { id: 'analytics', label: 'Analytics' },
]

const rupeesToPaise = (v: string): number | null => {
  const n = Number(v)
  if (v.trim() === '' || Number.isNaN(n) || n < 0) return null
  return Math.round(n * 100)
}
const paiseToRupees = (paise: number | null | undefined): string =>
  paise === null || paise === undefined ? '' : String(paise / 100)

export function StudentConnectAdminTab({ tokenOrThrow }: { tokenOrThrow: () => Promise<string> }) {
  const [section, setSection] = useState<Section>('mentors')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const queryClient = useQueryClient()

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['sc-admin'] })
  }
  const helpers = {
    tokenOrThrow,
    onSuccess: async (msg: string) => {
      setNotice(msg)
      setError(null)
      await refresh()
    },
    onError: (e: unknown) =>
      setError(e instanceof Error ? e.message : 'That action failed. Please refresh and try again.'),
  }

  return (
    <div>
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="tablist" aria-label="Student Connect management sections">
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
      {notice && (
        <p className="mt-4 rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {error}
        </p>
      )}
      <div className="mt-6">
        {section === 'mentors' && <MentorQueue {...helpers} />}
        {section === 'bookings' && <BookingsAdmin {...helpers} />}
        {section === 'reviews' && <ReviewsAdmin {...helpers} />}
        {section === 'pricing' && <PricingAdmin {...helpers} />}
        {section === 'payouts' && <PayoutsAdmin {...helpers} />}
        {section === 'sla' && <SlaAdmin {...helpers} />}
        {section === 'analytics' && <AnalyticsAdmin tokenOrThrow={tokenOrThrow} />}
      </div>
    </div>
  )
}

interface Helpers {
  tokenOrThrow: () => Promise<string>
  onSuccess: (msg: string) => Promise<void>
  onError: (e: unknown) => void
}

// ---------------------------------------------------------------------------
// Mentor verification queue
// ---------------------------------------------------------------------------

type MentorAction = 'approve' | 'reject' | 'request-info' | 'suspend' | 'reinstate'
const MENTOR_ACTIONS: Record<
  MentorAction,
  { label: string; requireReason: boolean; danger?: boolean; description: string }
> = {
  approve: {
    label: 'Approve mentor',
    requireReason: false,
    description: 'The mentor becomes a Verified Student and is listed publicly for their college.',
  },
  reject: {
    label: 'Reject application',
    requireReason: true,
    danger: true,
    description: 'The mentor is told the reason and can update their application and resubmit.',
  },
  'request-info': {
    label: 'Request more information',
    requireReason: true,
    description: 'The mentor is told exactly what to fix or upload, then resubmits for verification.',
  },
  suspend: {
    label: 'Suspend mentor',
    requireReason: true,
    danger: true,
    description: 'The mentor is immediately unlisted and cannot self-reinstate. Existing bookings are not auto-cancelled.',
  },
  reinstate: {
    label: 'Reinstate mentor',
    requireReason: false,
    description: 'The mentor returns straight to verified and listed.',
  },
}

function MentorQueue({ tokenOrThrow, onSuccess, onError }: Helpers) {
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [submittedQ, setSubmittedQ] = useState('')
  const [college, setCollege] = useState<PickedCollege | null>(null)
  const [page, setPage] = useState(1)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [action, setAction] = useState<{ mentor: ScMentorFull; kind: MentorAction } | null>(null)

  const queue = useQuery({
    queryKey: ['sc-admin', 'mentors', status, submittedQ, college?.id, page],
    queryFn: async () =>
      studentConnectApi.adminMentors(await tokenOrThrow(), {
        status: (status || undefined) as MentorVerificationStatus | undefined,
        q: submittedQ || undefined,
        college_id: college?.id,
        page,
        limit: 20,
      }),
  })
  const detail = useQuery({
    queryKey: ['sc-admin', 'mentor-detail', detailId],
    queryFn: async () => studentConnectApi.adminMentor(await tokenOrThrow(), detailId as string),
    enabled: !!detailId,
  })
  const decision = useMutation({
    mutationFn: async (reason: string) => {
      if (!action) throw new Error('No mentor selected.')
      return studentConnectApi.adminMentorDecision(
        await tokenOrThrow(),
        action.mentor.id,
        action.kind,
        reason || null,
      )
    },
    onSuccess: async (mentor) => {
      const kind = action?.kind
      setAction(null)
      await onSuccess(
        `${mentor.full_name ?? 'Mentor'}: ${kind ? MENTOR_ACTIONS[kind].label.toLowerCase() : 'updated'} done. Status is now ${(mentor.verification_status ?? 'pending').replace(/_/g, ' ')}.`,
      )
    },
    onError,
  })

  const actionButtons = (m: ScMentorFull) => (
    <div className="flex flex-wrap gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
      <Button variant="outline" size="sm" onClick={() => setDetailId(m.id)}>
        View details &amp; documents
      </Button>
      {(m.verification_status === 'pending' || m.verification_status === 'info_requested') && (
        <Button size="sm" onClick={() => setAction({ mentor: m, kind: 'approve' })}>Approve</Button>
      )}
      {m.verification_status === 'pending' && (
        <Button variant="outline" size="sm" onClick={() => setAction({ mentor: m, kind: 'request-info' })}>
          Request info
        </Button>
      )}
      {(m.verification_status === 'pending' || m.verification_status === 'info_requested') && (
        <Button variant="outline" size="sm" className="text-danger hover:bg-red-50" onClick={() => setAction({ mentor: m, kind: 'reject' })}>
          Reject
        </Button>
      )}
      {m.verification_status === 'approved' && (
        <Button variant="outline" size="sm" className="text-danger hover:bg-red-50" onClick={() => setAction({ mentor: m, kind: 'suspend' })}>
          Suspend
        </Button>
      )}
      {m.verification_status === 'suspended' && (
        <Button size="sm" onClick={() => setAction({ mentor: m, kind: 'reinstate' })}>Reinstate</Button>
      )}
    </div>
  )

  return (
    <section aria-labelledby="sc-admin-mentors">
      <h2 id="sc-admin-mentors" className="section-title flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 text-royal" aria-hidden /> Mentor verification queue
      </h2>
      <p className="section-subtitle">
        Check the college ID document before approving. Private fields below are admin-only.
      </p>

      <form
        className="card mt-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          setSubmittedQ(q.trim())
          setPage(1)
        }}
      >
        <div>
          <label htmlFor="sc-admin-mentor-status" className="label">Status</label>
          <Select
            id="sc-admin-mentor-status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All statuses</option>
            {Object.entries(VERIFICATION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="sc-admin-mentor-q" className="label">Search</label>
          <Input id="sc-admin-mentor-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, email, registration, branch…" />
        </div>
        <CollegePicker value={college} onChange={(c) => { setCollege(c); setPage(1) }} label="College (optional)" allowClear />
        <div className="flex items-end">
          <Button type="submit" size="sm" className="w-full sm:w-auto">
            <Search className="h-4 w-4" aria-hidden /> Search
          </Button>
        </div>
      </form>

      <div className="mt-5">
        {queue.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : queue.isError ? (
          <ErrorState error={queue.error} onRetry={() => queue.refetch()} title="Could not load mentor queue" />
        ) : queue.data.data.length === 0 ? (
          <EmptyState
            title="No mentor applications match"
            description="Applications appear here as students apply to become verified mentors."
            icon={<ShieldCheck className="h-6 w-6" aria-hidden />}
          />
        ) : (
          <>
            <ul className="space-y-4">
              {queue.data.data.map((m) => (
                <li key={m.id} className="card p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h3 className="break-words text-base font-semibold text-slate-900">{m.full_name ?? 'Mentor applicant'}</h3>
                      <p className="mt-0.5 text-sm text-slate-600">
                        {m.college_name ?? 'College not listed'}
                        {[m.course, m.branch].filter(Boolean).length > 0
                          ? ` · ${[m.course, m.branch].filter(Boolean).join(' · ')}`
                          : ''}
                        {m.current_year ? ` · Year ${m.current_year}` : ''}
                      </p>
                      <p className="mt-0.5 text-xs text-muted">
                        Applied {formatDate(m.created_at)}
                        {m.documents.length > 0 ? ` · ${m.documents.length} document(s)` : ' · No documents'}
                      </p>
                    </div>
                    <VerificationStatusPill status={m.verification_status} />
                  </div>
                  <div className="mt-4">{actionButtons(m)}</div>
                </li>
              ))}
            </ul>
            <Pagination page={queue.data.page} totalPages={queue.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>

      <Dialog open={!!detailId} onClose={() => setDetailId(null)} title="Mentor application detail">
        {detail.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : detail.isError ? (
          <ErrorState error={detail.error} onRetry={() => detail.refetch()} title="Could not load mentor detail" />
        ) : detail.data ? (
          <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-words text-base font-semibold text-slate-900">{detail.data.full_name}</span>
              <VerificationStatusPill status={detail.data.verification_status} />
            </div>
            <dl className="grid gap-2 sm:grid-cols-2">
              {[
                ['College', detail.data.college_name],
                ['Course / branch', [detail.data.course, detail.data.branch].filter(Boolean).join(' · ')],
                ['Specialization', detail.data.specialization],
                ['Year', detail.data.current_year ? `Year ${detail.data.current_year}` : null],
                ['Graduation year', detail.data.graduation_year],
                ['Email (private)', detail.data.email],
                ['Phone (private)', detail.data.phone],
                ['Registration no. (private)', detail.data.registration_number],
                ['Languages', detail.data.languages.join(', ')],
                ['Expertise', detail.data.expertise.join(', ')],
                ['Free connect', detail.data.free_connect_enabled ? 'Enabled' : 'Disabled'],
                ['Premium', detail.data.premium_enabled ? 'Enabled' : 'Disabled'],
                ['Rating', detail.data.rating_count > 0 ? `${detail.data.rating_avg.toFixed(1)} / 5 (${detail.data.rating_count})` : 'No reviews yet'],
                ['Applied', formatDateTime(detail.data.created_at)],
              ].map(([label, value]) => (
                <div key={label as string}>
                  <dt className="text-muted">{label}</dt>
                  <dd className="break-all font-medium text-ink">{value ?? '—'}</dd>
                </div>
              ))}
            </dl>
            {detail.data.intro && (
              <div>
                <h3 className="font-medium text-ink">Intro</h3>
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{detail.data.intro}</p>
              </div>
            )}
            <div>
              <h3 className="font-medium text-ink">Verification documents</h3>
              <div className="mt-1.5">
                <DocumentList documents={detail.data.documents} />
              </div>
              <p className="mt-1 text-xs text-muted">
                Download links are short-lived signed URLs. If a link is missing, document storage may
                not be set up yet.
              </p>
            </div>
            {detail.data.review_reason && (
              <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                <span className="font-medium">Last review reason:</span> {detail.data.review_reason}
              </p>
            )}
            {detail.data.events && detail.data.events.length > 0 && (
              <div>
                <h3 className="font-medium text-ink">History</h3>
                <ul className="mt-1.5 space-y-1 text-slate-600">
                  {detail.data.events.map((ev) => (
                    <li key={ev.id}>
                      {formatDateTime(ev.created_at)} — {ev.action.replace(/_/g, ' ')}
                      {ev.from_status || ev.to_status ? ` (${ev.from_status ?? '—'} → ${ev.to_status ?? '—'})` : ''}
                      {ev.reason ? `: ${ev.reason}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="border-t border-slate-100 pt-3">{actionButtons(detail.data)}</div>
          </div>
        ) : null}
      </Dialog>

      {action && (
        <ActionDialog
          open
          title={`${MENTOR_ACTIONS[action.kind].label} — ${action.mentor.full_name ?? 'mentor'}`}
          description={MENTOR_ACTIONS[action.kind].description}
          confirmLabel={MENTOR_ACTIONS[action.kind].label}
          confirmVariant={MENTOR_ACTIONS[action.kind].danger ? 'danger' : 'primary'}
          requireText={MENTOR_ACTIONS[action.kind].requireReason}
          textLabel="Reason (shown to the mentor)"
          textPlaceholder="Explain clearly — the mentor sees this exact text."
          textHint="Required — this is shown to the mentor."
          busy={decision.isPending}
          onClose={() => setAction(null)}
          onConfirm={(reason) => decision.mutate(reason)}
        />
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

function BookingsAdmin({ tokenOrThrow, onSuccess, onError }: Helpers) {
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [submittedQ, setSubmittedQ] = useState('')
  const [college, setCollege] = useState<PickedCollege | null>(null)
  const [page, setPage] = useState(1)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [reassignTarget, setReassignTarget] = useState<Consultation | null>(null)
  const [cancelTarget, setCancelTarget] = useState<Consultation | null>(null)
  const [refundTarget, setRefundTarget] = useState<Consultation | null>(null)
  const [refundRejectTarget, setRefundRejectTarget] = useState<Consultation | null>(null)

  const bookings = useQuery({
    queryKey: ['sc-admin', 'bookings', status, submittedQ, college?.id, page],
    queryFn: async () =>
      studentConnectApi.adminConsultations(await tokenOrThrow(), {
        status: (status || undefined) as BookingStatus | undefined,
        q: submittedQ || undefined,
        college_id: college?.id,
        page,
        limit: 20,
      }),
  })
  const detail = useQuery({
    queryKey: ['sc-admin', 'booking-detail', detailId],
    queryFn: async () => studentConnectApi.adminConsultation(await tokenOrThrow(), detailId as string),
    enabled: !!detailId,
  })

  const cancelMutation = useMutation({
    mutationFn: async (input: { reason: string; refund: boolean }) => {
      if (!cancelTarget) throw new Error('No booking selected.')
      return studentConnectApi.adminCancelConsultation(await tokenOrThrow(), cancelTarget.id, input)
    },
    onSuccess: async (c) => {
      setCancelTarget(null)
      await onSuccess(`Booking ${c.booking_code} cancelled (status: ${c.status.replace(/_/g, ' ')}).`)
    },
    onError,
  })
  const refundMutation = useMutation({
    mutationFn: async (reason: string) => {
      if (!refundTarget) throw new Error('No booking selected.')
      return studentConnectApi.adminRefund(await tokenOrThrow(), refundTarget.id, reason || null)
    },
    onSuccess: async (res) => {
      setRefundTarget(null)
      await onSuccess(
        res.already_refunded
          ? `Booking ${res.consultation.booking_code} was already refunded.`
          : res.consultation.status === 'refunded'
            ? `Refund completed for ${res.consultation.booking_code}${res.minutes_restored ? ` (${res.minutes_restored} subscription minutes restored)` : ''}.`
            : `Refund initiated for ${res.consultation.booking_code} and is settling with the payment provider${res.error ? ` — note: ${res.error}` : ''}.`,
      )
    },
    onError,
  })
  const refundRejectMutation = useMutation({
    mutationFn: async (reason: string) => {
      if (!refundRejectTarget) throw new Error('No booking selected.')
      return studentConnectApi.adminRefundReject(await tokenOrThrow(), refundRejectTarget.id, reason || null)
    },
    onSuccess: async (c) => {
      setRefundRejectTarget(null)
      await onSuccess(`Refund rejected for ${c.booking_code}; booking restored to ${c.status.replace(/_/g, ' ')}.`)
    },
    onError,
  })

  const actions = (c: Consultation) => (
    <div className="mt-4 flex flex-wrap gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
      <Button variant="outline" size="sm" onClick={() => setDetailId(c.id)}>
        View detail &amp; events
      </Button>
      {['mentor_notified', 'confirmed', 'accepted', 'contact_pending', 'sla_breached', 'refund_pending'].includes(c.status) && (
        <Button variant="outline" size="sm" onClick={() => setReassignTarget(c)}>
          Reassign mentor
        </Button>
      )}
      {['payment_pending', 'mentor_notified', 'confirmed', 'accepted', 'contact_pending', 'consultation_started', 'sla_breached'].includes(c.status) && (
        <Button variant="outline" size="sm" className="text-danger hover:bg-red-50" onClick={() => setCancelTarget(c)}>
          Cancel booking
        </Button>
      )}
      {c.status === 'refund_pending' ? (
        <>
          <Button size="sm" onClick={() => setRefundTarget(c)}>Process refund</Button>
          <Button variant="outline" size="sm" onClick={() => setRefundRejectTarget(c)}>Reject refund</Button>
        </>
      ) : (
        ['sla_breached', 'cancelled', 'completed', 'consultation_started'].includes(c.status) &&
        (c.payment || c.subscription_id) && (
          <Button variant="outline" size="sm" onClick={() => setRefundTarget(c)}>
            Process refund
          </Button>
        )
      )}
    </div>
  )

  return (
    <section aria-labelledby="sc-admin-bookings">
      <h2 id="sc-admin-bookings" className="section-title">Premium bookings</h2>
      <p className="section-subtitle">
        Reassign breached or declined bookings to another verified mentor of the same college, cancel,
        or process/reject refunds.
      </p>
      <form
        className="card mt-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          setSubmittedQ(q.trim())
          setPage(1)
        }}
      >
        <div>
          <label htmlFor="sc-admin-booking-status" className="label">Status</label>
          <Select id="sc-admin-booking-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }}>
            <option value="">All statuses</option>
            {Object.entries(BOOKING_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="sc-admin-booking-q" className="label">Search</label>
          <Input id="sc-admin-booking-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Booking ID, question, category…" />
        </div>
        <CollegePicker value={college} onChange={(c) => { setCollege(c); setPage(1) }} label="College (optional)" allowClear />
        <div className="flex items-end">
          <Button type="submit" size="sm" className="w-full sm:w-auto"><Search className="h-4 w-4" aria-hidden /> Search</Button>
        </div>
      </form>

      <div className="mt-5">
        {bookings.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : bookings.isError ? (
          <ErrorState error={bookings.error} onRetry={() => bookings.refetch()} title="Could not load bookings" />
        ) : bookings.data.data.length === 0 ? (
          <EmptyState title="No bookings match" description="Premium consultations will appear here once students book verified mentors." icon={<IndianRupee className="h-6 w-6" aria-hidden />} />
        ) : (
          <>
            <div className="space-y-4">
              {bookings.data.data.map((c) => (
                <ConsultationSummary key={c.id} consultation={c} showStudent>
                  {actions(c)}
                </ConsultationSummary>
              ))}
            </div>
            <Pagination page={bookings.data.page} totalPages={bookings.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>

      <Dialog open={!!detailId} onClose={() => setDetailId(null)} title="Booking detail">
        {detail.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : detail.isError ? (
          <ErrorState error={detail.error} onRetry={() => detail.refetch()} title="Could not load booking detail" />
        ) : detail.data ? (
          <BookingDetailBody detail={detail.data} actions={actions(detail.data)} />
        ) : null}
      </Dialog>

      {reassignTarget && (
        <ReassignDialog
          consultation={reassignTarget}
          tokenOrThrow={tokenOrThrow}
          onClose={() => setReassignTarget(null)}
          onDone={async (msg) => {
            setReassignTarget(null)
            await onSuccess(msg)
          }}
          onError={onError}
        />
      )}
      {cancelTarget && (
        <AdminCancelDialog
          consultation={cancelTarget}
          busy={cancelMutation.isPending}
          onClose={() => setCancelTarget(null)}
          onConfirm={(reason, refund) => cancelMutation.mutate({ reason, refund })}
        />
      )}
      <ActionDialog
        open={!!refundTarget}
        title={refundTarget ? `Process refund — ${refundTarget.booking_code}` : 'Process refund'}
        description="This attempts a real Razorpay refund (or restores subscription minutes). If Razorpay is not configured or the refund is still settling, the booking stays refund-pending and the outcome is reported honestly."
        confirmLabel="Process refund"
        requireText
        textLabel="Reason"
        textPlaceholder="Why is this being refunded?"
        textHint="Required — recorded with the refund."
        busy={refundMutation.isPending}
        onClose={() => setRefundTarget(null)}
        onConfirm={(reason) => refundMutation.mutate(reason)}
      />
      <ActionDialog
        open={!!refundRejectTarget}
        title={refundRejectTarget ? `Reject refund — ${refundRejectTarget.booking_code}` : 'Reject refund'}
        description="The pending refund is rejected and the booking returns to its pre-refund state (with a fresh response deadline where applicable). The student is notified with your reason."
        confirmLabel="Reject refund"
        confirmVariant="danger"
        requireText
        textLabel="Reason (shown to the student)"
        textPlaceholder="Why is the refund not approved?"
        textHint="Required — this is shown to the student."
        busy={refundRejectMutation.isPending}
        onClose={() => setRefundRejectTarget(null)}
        onConfirm={(reason) => refundRejectMutation.mutate(reason)}
      />
    </section>
  )
}

function BookingDetailBody({ detail, actions }: { detail: AdminConsultationDetail; actions: React.ReactNode }) {
  const refund = detail.refund as { status?: string; amount?: number; reason?: string } | null
  return (
    <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-base font-semibold text-slate-900">{detail.booking_code}</span>
        <BookingStatusPill status={detail.status} />
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        {[
          ['Student', detail.student?.full_name],
          ['Student course / branch', [detail.student?.course, detail.student?.branch].filter(Boolean).join(' · ')],
          ['Mentor', detail.mentor?.full_name],
          ['College', detail.college_name],
          ['Category', detail.category_label],
          ['Duration', `${detail.duration_minutes} min (${DURATION_MODEL_LABELS[detail.duration_model]})`],
          ['Price', detail.subscription_id ? 'Subscription minutes' : formatMoneyPaise(detail.price_paise)],
          ['Commission %', detail.commission_percent],
          ['Mentor earning', detail.mentor_earning_paise !== null ? formatMoneyPaise(detail.mentor_earning_paise) : null],
          ['Booked', formatDateTime(detail.created_at)],
          ['SLA deadline', formatDateTime(detail.sla_deadline_at)],
          ['Accepted', formatDateTime(detail.accepted_at)],
          ['Started', formatDateTime(detail.consultation_started_at)],
          ['Completed', formatDateTime(detail.completed_at)],
          ['Payment status', detail.payment?.status],
          ['Payment amount', detail.payment ? formatMoneyPaise(detail.payment.amount) : null],
          ['Razorpay order', detail.payment?.razorpay_order_id],
          ['Razorpay payment', detail.payment?.razorpay_payment_id],
          ['Refund status', refund?.status],
          ['Refund amount', refund?.amount !== undefined ? formatMoneyPaise(refund.amount) : null],
          ['Earning status', detail.earning?.status],
          ['Cancel reason', detail.cancel_reason],
        ].map(([label, value]) => (
          <div key={label as string}>
            <dt className="text-muted">{label}</dt>
            <dd className="break-words font-medium text-ink">{value ?? '—'}</dd>
          </div>
        ))}
      </dl>
      <div>
        <h3 className="font-medium text-ink">Student question</h3>
        <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{detail.query}</p>
      </div>
      {detail.events.length > 0 && (
        <div>
          <h3 className="font-medium text-ink">Events</h3>
          <ul className="mt-1.5 space-y-1 text-slate-600">
            {detail.events.map((ev) => (
              <li key={ev.id}>
                {formatDateTime(ev.created_at)} — {ev.action.replace(/_/g, ' ')}
                {ev.from_status || ev.to_status ? ` (${ev.from_status ?? '—'} → ${ev.to_status ?? '—'})` : ''}
                {ev.reason ? `: ${ev.reason}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="border-t border-slate-100 pt-3">{actions}</div>
    </div>
  )
}

function ReassignDialog({
  consultation,
  tokenOrThrow,
  onClose,
  onDone,
  onError,
}: {
  consultation: Consultation
  tokenOrThrow: () => Promise<string>
  onClose: () => void
  onDone: (msg: string) => Promise<void>
  onError: (e: unknown) => void
}) {
  const [mentorId, setMentorId] = useState('')
  const [reason, setReason] = useState('')
  const mentors = useQuery({
    queryKey: ['sc-admin', 'reassign-mentors', consultation.college_id],
    queryFn: () => studentConnectApi.collegeMentors(consultation.college_id, { limit: 100, page: 1 }),
  })
  const candidates = (mentors.data?.data ?? []).filter(
    (m) => m.id !== consultation.mentor_id && m.premium_enabled,
  )
  const mutation = useMutation({
    mutationFn: async () =>
      studentConnectApi.adminReassign(await tokenOrThrow(), consultation.id, mentorId, reason.trim() || null),
    onSuccess: async (c) => {
      await onDone(
        `Booking ${c.booking_code} reassigned to ${c.mentor?.full_name ?? 'the new mentor'} with a fresh deadline (${formatDateTime(c.sla_deadline_at)}).`,
      )
    },
    onError,
  })
  return (
    <Dialog open onClose={onClose} title={`Reassign booking ${consultation.booking_code}`}>
      <p className="text-sm leading-relaxed text-slate-600">
        Choose another verified, premium-enabled mentor of {consultation.college_name ?? 'the same college'}.
        The response deadline resets, a fresh message thread is created, and the student and both
        mentors are notified.
      </p>
      <div className="mt-3">
        <label htmlFor="reassign-mentor" className="label">New mentor *</label>
        {mentors.isPending ? (
          <p className="text-sm text-muted" aria-busy="true">Loading verified mentors…</p>
        ) : mentors.isError ? (
          <p className="text-sm text-danger" role="alert">Could not load mentors for this college.</p>
        ) : candidates.length === 0 ? (
          <p className="text-sm text-slate-700" role="status">
            No other verified premium mentor is available at this college right now. Consider a refund instead.
          </p>
        ) : (
          <Select id="reassign-mentor" value={mentorId} onChange={(e) => setMentorId(e.target.value)}>
            <option value="">Select a mentor</option>
            {candidates.map((m) => (
              <option key={m.id} value={m.id}>
                {m.full_name ?? 'Verified student'} — {[m.course, m.branch].filter(Boolean).join(' · ')}
                {m.current_year ? ` · Year ${m.current_year}` : ''} · {m.availability_status}
              </option>
            ))}
          </Select>
        )}
      </div>
      <div className="mt-3">
        <label htmlFor="reassign-reason" className="label">Reason (optional)</label>
        <Textarea id="reassign-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={2000} />
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
        <Button variant="outline" size="sm" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
        <Button size="sm" disabled={!mentorId || mutation.isPending} onClick={() => mutation.mutate()}>
          {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          Reassign booking
        </Button>
      </div>
    </Dialog>
  )
}

function AdminCancelDialog({
  consultation,
  busy,
  onClose,
  onConfirm,
}: {
  consultation: Consultation
  busy: boolean
  onClose: () => void
  onConfirm: (reason: string, refund: boolean) => void
}) {
  const [reason, setReason] = useState('')
  const [refund, setRefund] = useState(true)
  return (
    <Dialog open onClose={onClose} title={`Cancel booking ${consultation.booking_code}`}>
      <p className="text-sm leading-relaxed text-slate-600">
        The student is notified. Paid or subscription bookings queue a refund (or restore minutes)
        unless you switch that off.
      </p>
      <div className="mt-3">
        <label htmlFor="admin-cancel-reason" className="label">Reason *</label>
        <Textarea
          id="admin-cancel-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="Why is admin cancelling this booking?"
        />
      </div>
      <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={refund}
          onChange={(e) => setRefund(e.target.checked)}
          className="mt-0.5 h-4 w-4 accent-[#1E2A78]"
        />
        <span>Queue a refund / restore subscription minutes</span>
      </label>
      <div className="mt-4 flex flex-wrap justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
        <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>Back</Button>
        <Button variant="danger" size="sm" disabled={!reason.trim() || busy} onClick={() => onConfirm(reason.trim(), refund)}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          Cancel booking
        </Button>
      </div>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Pricing & settings (+ subscription plans)
// ---------------------------------------------------------------------------

function PricingAdmin({ tokenOrThrow, onSuccess, onError }: Helpers) {
  const settings = useQuery({
    queryKey: ['sc-admin', 'settings'],
    queryFn: async () => studentConnectApi.adminSettings(await tokenOrThrow()),
  })
  return (
    <div className="space-y-8">
      <section aria-labelledby="sc-admin-settings">
        <h2 id="sc-admin-settings" className="section-title flex items-center gap-2">
          <Settings2 className="h-5 w-5 text-royal" aria-hidden /> Student Connect settings
        </h2>
        <p className="section-subtitle">
          Premium booking stays unavailable to students until premium is on, a duration model is
          enabled, its price is configured, and commission is set. Blank price/commission = not configured.
        </p>
        {settings.isPending ? (
          <div className="mt-4"><LoadingSkeleton lines={5} /></div>
        ) : settings.isError ? (
          <div className="mt-4">
            <ErrorState error={settings.error} onRetry={() => settings.refetch()} title="Could not load settings" />
          </div>
        ) : (
          <SettingsForm
            key={settings.data.updated_at ?? 'settings'}
            initial={settings.data}
            tokenOrThrow={tokenOrThrow}
            onSuccess={onSuccess}
            onError={onError}
          />
        )}
      </section>
      <PricingRowsAdmin tokenOrThrow={tokenOrThrow} onSuccess={onSuccess} onError={onError} />
      <SubscriptionPlansAdmin tokenOrThrow={tokenOrThrow} onSuccess={onSuccess} onError={onError} />
    </div>
  )
}

function SettingsForm({
  initial,
  tokenOrThrow,
  onSuccess,
  onError,
}: Helpers & { initial: ScSettings }) {
  const [form, setForm] = useState({
    free_connect_enabled: initial.free_connect_enabled,
    premium_enabled: initial.premium_enabled,
    sla_hours: String(initial.sla_hours),
    commission_percent: initial.commission_percent === null ? '' : String(initial.commission_percent),
    per_minute_enabled: initial.per_minute_enabled,
    thirty_min_enabled: initial.thirty_min_enabled,
    hourly_enabled: initial.hourly_enabled,
    subscription_enabled: initial.subscription_enabled,
    per_minute_price: paiseToRupees(initial.per_minute_price_paise),
    thirty_min_price: paiseToRupees(initial.thirty_min_price_paise),
    hourly_price: paiseToRupees(initial.hourly_price_paise),
    reminder_minutes: String(initial.reminder_minutes_before_deadline),
    sla_breach_auto_refund: initial.sla_breach_auto_refund,
    cancellation_policy: initial.cancellation_policy ?? '',
    refund_policy: initial.refund_policy ?? '',
  })
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))

  const mutation = useMutation({
    mutationFn: async () => {
      const sla = Number(form.sla_hours)
      if (!Number.isInteger(sla) || sla < 1 || sla > 168) throw new Error('SLA hours must be a whole number between 1 and 168.')
      const commission = form.commission_percent.trim() === '' ? null : Number(form.commission_percent)
      if (commission !== null && (Number.isNaN(commission) || commission < 0 || commission > 100))
        throw new Error('Commission must be between 0 and 100 percent, or blank for not configured.')
      const reminder = Number(form.reminder_minutes)
      if (!Number.isInteger(reminder) || reminder < 0 || reminder > 10080)
        throw new Error('Reminder minutes must be a whole number between 0 and 10080.')
      const price = (v: string, label: string) => {
        if (v.trim() === '') return null
        const paise = rupeesToPaise(v)
        if (paise === null) throw new Error(`${label} must be a valid rupee amount, or blank.`)
        return paise
      }
      return studentConnectApi.updateAdminSettings(await tokenOrThrow(), {
        free_connect_enabled: form.free_connect_enabled,
        premium_enabled: form.premium_enabled,
        sla_hours: sla,
        commission_percent: commission,
        per_minute_enabled: form.per_minute_enabled,
        thirty_min_enabled: form.thirty_min_enabled,
        hourly_enabled: form.hourly_enabled,
        subscription_enabled: form.subscription_enabled,
        per_minute_price_paise: price(form.per_minute_price, 'Per-minute price'),
        thirty_min_price_paise: price(form.thirty_min_price, '30-minute price'),
        hourly_price_paise: price(form.hourly_price, 'Hourly price'),
        reminder_minutes_before_deadline: reminder,
        sla_breach_auto_refund: form.sla_breach_auto_refund,
        cancellation_policy: form.cancellation_policy.trim() || null,
        refund_policy: form.refund_policy.trim() || null,
      })
    },
    onSuccess: () => void onSuccess('Student Connect settings saved.'),
    onError,
  })

  const toggle = (
    key: 'free_connect_enabled' | 'premium_enabled' | 'per_minute_enabled' | 'thirty_min_enabled' | 'hourly_enabled' | 'subscription_enabled' | 'sla_breach_auto_refund',
    label: string,
    hint: string,
  ) => (
    <label className="flex items-start gap-2 text-sm text-slate-700">
      <input
        type="checkbox"
        checked={form[key]}
        onChange={(e) => set({ [key]: e.target.checked } as Partial<typeof form>)}
        className="mt-0.5 h-4 w-4 accent-[#1E2A78]"
      />
      <span>
        <span className="font-medium text-ink">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </label>
  )

  return (
    <form
      className="card mt-4 p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (!mutation.isPending) mutation.mutate()
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {toggle('free_connect_enabled', 'Free connect enabled', 'Students can send free requests (no guaranteed response).')}
        {toggle('premium_enabled', 'Premium consultations enabled', 'Master switch for paid bookings.')}
        {toggle('per_minute_enabled', 'Per-minute model', 'Students pick 5–120 minutes.')}
        {toggle('thirty_min_enabled', '30-minute model', 'Fixed 30-minute consultation.')}
        {toggle('hourly_enabled', 'Hourly model', 'Fixed 60-minute consultation.')}
        {toggle('subscription_enabled', 'Subscriptions enabled', 'Minute plans can be bought and used.')}
        {toggle('sla_breach_auto_refund', 'Auto-refund on SLA breach', 'Queue a refund automatically when a mentor misses the deadline.')}
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <label htmlFor="sc-sla-hours" className="label">Response deadline (SLA hours) *</label>
          <Input id="sc-sla-hours" type="number" min={1} max={168} value={form.sla_hours} onChange={(e) => set({ sla_hours: e.target.value })} required />
          <p className="mt-1 text-xs text-muted">Shown to students before payment. Default 4.</p>
        </div>
        <div>
          <label htmlFor="sc-commission" className="label">Platform commission %</label>
          <Input id="sc-commission" type="number" min={0} max={100} step="0.01" value={form.commission_percent} onChange={(e) => set({ commission_percent: e.target.value })} placeholder="Not configured" />
          <p className="mt-1 text-xs text-muted">Blank = premium booking refuses honestly. Mentor keeps the rest.</p>
        </div>
        <div>
          <label htmlFor="sc-reminder" className="label">Reminder minutes before deadline</label>
          <Input id="sc-reminder" type="number" min={0} max={10080} value={form.reminder_minutes} onChange={(e) => set({ reminder_minutes: e.target.value })} />
        </div>
        <div>
          <label htmlFor="sc-price-minute" className="label">Default per-minute price (₹)</label>
          <Input id="sc-price-minute" type="number" min={0} step="0.01" value={form.per_minute_price} onChange={(e) => set({ per_minute_price: e.target.value })} placeholder="Not configured" />
        </div>
        <div>
          <label htmlFor="sc-price-thirty" className="label">Default 30-minute price (₹)</label>
          <Input id="sc-price-thirty" type="number" min={0} step="0.01" value={form.thirty_min_price} onChange={(e) => set({ thirty_min_price: e.target.value })} placeholder="Not configured" />
        </div>
        <div>
          <label htmlFor="sc-price-hourly" className="label">Default hourly price (₹)</label>
          <Input id="sc-price-hourly" type="number" min={0} step="0.01" value={form.hourly_price} onChange={(e) => set({ hourly_price: e.target.value })} placeholder="Not configured" />
        </div>
        <div className="sm:col-span-2 lg:col-span-3">
          <label htmlFor="sc-cancel-policy" className="label">Cancellation policy text (shown to students)</label>
          <Textarea id="sc-cancel-policy" value={form.cancellation_policy} onChange={(e) => set({ cancellation_policy: e.target.value })} rows={2} maxLength={5000} />
        </div>
        <div className="sm:col-span-2 lg:col-span-3">
          <label htmlFor="sc-refund-policy" className="label">Refund policy text (shown to students)</label>
          <Textarea id="sc-refund-policy" value={form.refund_policy} onChange={(e) => set({ refund_policy: e.target.value })} rows={2} maxLength={5000} />
        </div>
      </div>
      <Button type="submit" className="mt-5 w-full sm:w-auto" disabled={mutation.isPending}>
        {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
        Save settings
      </Button>
    </form>
  )
}

function PricingRowsAdmin({ tokenOrThrow, onSuccess, onError }: Helpers) {
  const rows = useQuery({
    queryKey: ['sc-admin', 'pricing'],
    queryFn: async () => studentConnectApi.adminPricing(await tokenOrThrow()),
  })
  const [editing, setEditing] = useState<PricingRow | null>(null)
  const [college, setCollege] = useState<PickedCollege | null>(null)
  const [category, setCategory] = useState('')
  const [model, setModel] = useState<DurationModel>('thirty_min')
  const [price, setPrice] = useState('')
  const [isActive, setIsActive] = useState(true)
  const [deleteTarget, setDeleteTarget] = useState<PricingRow | null>(null)

  useEffect(() => {
    if (editing) {
      setCollege(
        editing.college_id ? { id: editing.college_id, name: 'Selected college', slug: '' } : null,
      )
      setCategory(editing.category ?? '')
      setModel(editing.duration_model)
      setPrice(paiseToRupees(editing.price_paise))
      setIsActive(editing.is_active)
    }
  }, [editing])

  const save = useMutation({
    mutationFn: async () => {
      const paise = rupeesToPaise(price)
      if (paise === null) throw new Error('Enter a valid price in rupees (0 is allowed for a free model).')
      const token = await tokenOrThrow()
      const input = {
        college_id: college?.id ?? null,
        category: category || null,
        duration_model: model,
        price_paise: paise,
        is_active: isActive,
      }
      return editing
        ? studentConnectApi.updatePricing(token, editing.id, input)
        : studentConnectApi.createPricing(token, input)
    },
    onSuccess: async () => {
      setEditing(null)
      setCollege(null)
      setCategory('')
      setPrice('')
      setIsActive(true)
      await onSuccess('Pricing row saved. Resolution order: college+category, then college, then category, then global, then settings default.')
    },
    onError,
  })
  const remove = useMutation({
    mutationFn: async () => {
      if (!deleteTarget) throw new Error('No pricing row selected.')
      return studentConnectApi.deletePricing(await tokenOrThrow(), deleteTarget.id)
    },
    onSuccess: async () => {
      setDeleteTarget(null)
      await onSuccess('Pricing row deleted.')
    },
    onError,
  })

  return (
    <section aria-labelledby="sc-admin-pricing">
      <h2 id="sc-admin-pricing" className="section-title">Per-college / per-category pricing</h2>
      <p className="section-subtitle">
        Overrides on top of the settings default prices. College blank = all colleges; category blank
        = all categories. One row per college/category/model combination.
      </p>

      <form
        className="card mt-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <CollegePicker value={college} onChange={setCollege} label="College (blank = all colleges)" allowClear />
        <div>
          <label htmlFor="pricing-category" className="label">Category</label>
          <Select id="pricing-category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {SC_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="pricing-model" className="label">Duration model *</label>
          <Select id="pricing-model" value={model} onChange={(e) => setModel(e.target.value as DurationModel)}>
            {DURATION_MODELS.map((m) => (
              <option key={m} value={m}>{DURATION_MODEL_LABELS[m]}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="pricing-price" className="label">Price (₹{model === 'per_minute' ? ' per minute' : ''}) *</label>
          <Input id="pricing-price" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} required placeholder="e.g. 299" />
        </div>
        <label className="flex items-start gap-2 self-end pb-2 text-sm text-slate-700">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#1E2A78]" />
          <span>Active <span className="text-muted">(inactive rows never resolve)</span></span>
        </label>
        <div className="flex flex-wrap items-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
          <Button type="submit" size="sm" disabled={save.isPending}>
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {editing ? 'Save pricing row' : 'Add pricing row'}
          </Button>
          {editing && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setEditing(null)
                setCollege(null)
                setCategory('')
                setPrice('')
              }}
            >
              Cancel edit
            </Button>
          )}
        </div>
      </form>

      <div className="mt-4">
        {rows.isPending ? (
          <LoadingSkeleton lines={3} />
        ) : rows.isError ? (
          <ErrorState error={rows.error} onRetry={() => rows.refetch()} title="Could not load pricing rows" />
        ) : rows.data.data.length === 0 ? (
          <EmptyState
            title="No pricing overrides yet"
            description="Students see the settings default prices until you add college or category overrides here."
            icon={<IndianRupee className="h-6 w-6" aria-hidden />}
          />
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-muted">
                  <th className="px-4 py-3 font-medium">Scope</th>
                  <th className="px-4 py-3 font-medium">Category</th>
                  <th className="px-4 py-3 font-medium">Model</th>
                  <th className="px-4 py-3 font-medium">Price</th>
                  <th className="px-4 py-3 font-medium">Active</th>
                  <th className="px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.data.data.map((row) => (
                  <tr key={row.id} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-3">{row.college_id ? `College ${row.college_id.slice(0, 8)}…` : 'All colleges'}</td>
                    <td className="px-4 py-3">{row.category ? categoryLabel(row.category) : 'All categories'}</td>
                    <td className="px-4 py-3">{DURATION_MODEL_LABELS[row.duration_model]}</td>
                    <td className="px-4 py-3 font-medium">
                      {formatMoneyPaise(row.price_paise)}
                      {row.duration_model === 'per_minute' ? '/min' : ''}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={row.is_active ? 'green' : 'default'}>{row.is_active ? 'Active' : 'Inactive'}</Badge>
                    </td>
                    <td className="px-4 py-3">
                      <span className="flex flex-wrap gap-1">
                        <Button variant="outline" size="sm" onClick={() => setEditing(row)}>Edit</Button>
                        <Button variant="ghost" size="sm" className="text-danger hover:bg-red-50" onClick={() => setDeleteTarget(row)}>
                          Delete
                        </Button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ActionDialog
        open={!!deleteTarget}
        title="Delete this pricing row?"
        description="Students will fall back to the next pricing level (college, category, global, then settings default). Existing bookings keep their booked price."
        confirmLabel="Delete pricing row"
        confirmVariant="danger"
        busy={remove.isPending}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => remove.mutate()}
      />
    </section>
  )
}

function SubscriptionPlansAdmin({ tokenOrThrow, onSuccess, onError }: Helpers) {
  const plans = useQuery({
    queryKey: ['sc-admin', 'plans'],
    queryFn: async () => studentConnectApi.adminSubscriptionPlans(await tokenOrThrow()),
  })
  const [editing, setEditing] = useState<SubscriptionPlan | null>(null)
  const [name, setName] = useState('')
  const [college, setCollege] = useState<PickedCollege | null>(null)
  const [price, setPrice] = useState('')
  const [validity, setValidity] = useState('30')
  const [minutes, setMinutes] = useState('60')
  const [isActive, setIsActive] = useState(true)
  const [deleteTarget, setDeleteTarget] = useState<SubscriptionPlan | null>(null)

  useEffect(() => {
    if (editing) {
      setName(editing.name)
      setCollege(editing.college_id ? { id: editing.college_id, name: 'Selected college', slug: '' } : null)
      setPrice(paiseToRupees(editing.price_paise))
      setValidity(String(editing.validity_days))
      setMinutes(String(editing.included_minutes))
      setIsActive(editing.is_active)
    }
  }, [editing])

  const reset = () => {
    setEditing(null)
    setName('')
    setCollege(null)
    setPrice('')
    setValidity('30')
    setMinutes('60')
    setIsActive(true)
  }
  const save = useMutation({
    mutationFn: async () => {
      const paise = rupeesToPaise(price)
      if (!name.trim()) throw new Error('Plan name is required.')
      if (paise === null || paise <= 0) throw new Error('Plan price must be more than ₹0.')
      const validityDays = Number(validity)
      const included = Number(minutes)
      if (!Number.isInteger(validityDays) || validityDays < 1) throw new Error('Validity must be at least 1 day.')
      if (!Number.isInteger(included) || included < 1) throw new Error('Included minutes must be at least 1.')
      const token = await tokenOrThrow()
      const input = {
        name: name.trim(),
        college_id: college?.id ?? null,
        price_paise: paise,
        validity_days: validityDays,
        included_minutes: included,
        is_active: isActive,
      }
      return editing
        ? studentConnectApi.updateSubscriptionPlan(token, editing.id, input)
        : studentConnectApi.createSubscriptionPlan(token, input)
    },
    onSuccess: async () => {
      reset()
      await onSuccess('Subscription plan saved. Students see active plans only when subscriptions are enabled in settings.')
    },
    onError,
  })
  const remove = useMutation({
    mutationFn: async () => {
      if (!deleteTarget) throw new Error('No plan selected.')
      return studentConnectApi.deleteSubscriptionPlan(await tokenOrThrow(), deleteTarget.id)
    },
    onSuccess: async () => {
      setDeleteTarget(null)
      await onSuccess('Subscription plan deleted.')
    },
    onError,
  })

  return (
    <section aria-labelledby="sc-admin-plans">
      <h2 id="sc-admin-plans" className="section-title">Subscription plans</h2>
      <p className="section-subtitle">
        Minute plans students can buy when subscriptions are enabled. College blank = valid everywhere.
        Plans with purchases cannot be deleted — deactivate them instead.
      </p>
      <form
        className="card mt-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <div>
          <label htmlFor="plan-name" className="label">Plan name *</label>
          <Input id="plan-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 60-minute pack" required maxLength={200} />
        </div>
        <CollegePicker value={college} onChange={setCollege} label="College (blank = all colleges)" allowClear />
        <div>
          <label htmlFor="plan-price" className="label">Price (₹) *</label>
          <Input id="plan-price" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} required placeholder="e.g. 499" />
        </div>
        <div>
          <label htmlFor="plan-minutes" className="label">Included minutes *</label>
          <Input id="plan-minutes" type="number" min={1} value={minutes} onChange={(e) => setMinutes(e.target.value)} required />
        </div>
        <div>
          <label htmlFor="plan-validity" className="label">Validity (days) *</label>
          <Input id="plan-validity" type="number" min={1} max={3650} value={validity} onChange={(e) => setValidity(e.target.value)} required />
        </div>
        <label className="flex items-start gap-2 self-end pb-2 text-sm text-slate-700">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#1E2A78]" />
          <span>Active <span className="text-muted">(visible for purchase)</span></span>
        </label>
        <div className="flex flex-wrap items-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
          <Button type="submit" size="sm" disabled={save.isPending}>
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {editing ? 'Save plan' : 'Add plan'}
          </Button>
          {editing && (
            <Button type="button" variant="outline" size="sm" onClick={reset}>Cancel edit</Button>
          )}
        </div>
      </form>

      <div className="mt-4">
        {plans.isPending ? (
          <LoadingSkeleton lines={3} />
        ) : plans.isError ? (
          <ErrorState error={plans.error} onRetry={() => plans.refetch()} title="Could not load subscription plans" />
        ) : plans.data.data.length === 0 ? (
          <EmptyState title="No subscription plans yet" description="Add a minute plan above; enable subscriptions in settings for students to buy it." icon={<Wallet className="h-6 w-6" aria-hidden />} />
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-muted">
                  <th className="px-4 py-3 font-medium">Plan</th>
                  <th className="px-4 py-3 font-medium">Scope</th>
                  <th className="px-4 py-3 font-medium">Price</th>
                  <th className="px-4 py-3 font-medium">Minutes</th>
                  <th className="px-4 py-3 font-medium">Validity</th>
                  <th className="px-4 py-3 font-medium">Active</th>
                  <th className="px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {plans.data.data.map((plan) => (
                  <tr key={plan.id} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-3 font-medium">{plan.name}</td>
                    <td className="px-4 py-3">{plan.college_id ? `College ${plan.college_id.slice(0, 8)}…` : 'All colleges'}</td>
                    <td className="px-4 py-3">{formatMoneyPaise(plan.price_paise)}</td>
                    <td className="px-4 py-3">{plan.included_minutes}</td>
                    <td className="px-4 py-3">{plan.validity_days} days</td>
                    <td className="px-4 py-3">
                      <Badge tone={plan.is_active ? 'green' : 'default'}>{plan.is_active ? 'Active' : 'Inactive'}</Badge>
                    </td>
                    <td className="px-4 py-3">
                      <span className="flex flex-wrap gap-1">
                        <Button variant="outline" size="sm" onClick={() => setEditing(plan)}>Edit</Button>
                        <Button variant="ghost" size="sm" className="text-danger hover:bg-red-50" onClick={() => setDeleteTarget(plan)}>
                          Delete
                        </Button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ActionDialog
        open={!!deleteTarget}
        title={deleteTarget ? `Delete plan “${deleteTarget.name}”?` : 'Delete plan'}
        description="Plans that students have purchased cannot be deleted — the server will refuse and you should deactivate instead."
        confirmLabel="Delete plan"
        confirmVariant="danger"
        busy={remove.isPending}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => remove.mutate()}
      />
    </section>
  )
}

// ---------------------------------------------------------------------------
// Payouts
// ---------------------------------------------------------------------------

function PayoutsAdmin({ tokenOrThrow, onSuccess, onError }: Helpers) {
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [mentorId, setMentorId] = useState('')
  const [methodNote, setMethodNote] = useState('')
  const [payoutStatus, setPayoutStatus] = useState<'pending' | 'processed'>('processed')
  const [settleTarget, setSettleTarget] = useState<{ id: string; kind: 'processed' | 'failed' } | null>(null)

  const payouts = useQuery({
    queryKey: ['sc-admin', 'payouts', status, page],
    queryFn: async () =>
      studentConnectApi.adminPayouts(await tokenOrThrow(), { status: status || undefined, page, limit: 20 }),
  })
  const mentors = useQuery({
    queryKey: ['sc-admin', 'payout-mentors'],
    queryFn: async () =>
      studentConnectApi.adminMentors(await tokenOrThrow(), { status: 'approved', page: 1, limit: 100 }),
  })
  const mentorName = (id: string) =>
    mentors.data?.data.find((m) => m.id === id)?.full_name ?? `Mentor ${id.slice(0, 8)}…`

  const create = useMutation({
    mutationFn: async () => {
      if (!mentorId) throw new Error('Choose a mentor to pay out.')
      return studentConnectApi.createPayout(await tokenOrThrow(), {
        mentor_id: mentorId,
        method_note: methodNote.trim() || null,
        status: payoutStatus,
      })
    },
    onSuccess: async (res) => {
      setMethodNote('')
      await onSuccess(
        res.payout.status === 'processed'
          ? `Payout of ${formatMoneyPaise(res.payout.amount_paise)} recorded as processed (${res.earnings_paid} earning(s) marked paid). No money moves through the platform — pay the mentor through your usual channel.`
          : `Pending payout of ${formatMoneyPaise(res.payout.amount_paise)} created (${res.earnings_reserved} earning(s) reserved). Mark it processed once you have paid the mentor.`,
      )
    },
    onError,
  })
  const settle = useMutation({
    mutationFn: async () => {
      if (!settleTarget) throw new Error('No payout selected.')
      const token = await tokenOrThrow()
      return settleTarget.kind === 'processed'
        ? studentConnectApi.markPayoutProcessed(token, settleTarget.id)
        : studentConnectApi.markPayoutFailed(token, settleTarget.id)
    },
    onSuccess: async (payout) => {
      setSettleTarget(null)
      await onSuccess(
        payout.status === 'processed'
          ? `Payout of ${formatMoneyPaise(payout.amount_paise)} marked processed; linked earnings are now paid.`
          : `Payout marked failed; linked earnings are payable again.`,
      )
    },
    onError,
  })

  return (
    <section aria-labelledby="sc-admin-payouts">
      <h2 id="sc-admin-payouts" className="section-title flex items-center gap-2">
        <Wallet className="h-5 w-5 text-royal" aria-hidden /> Mentor payouts
      </h2>
      <p className="section-subtitle">
        Payouts are manual records: creating one pays out <em>all</em> of the mentor&apos;s currently
        payable earnings (the server computes the total). Pay the mentor through your usual channel,
        then record it here.
      </p>

      <form
        className="card mt-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!create.isPending) create.mutate()
        }}
      >
        <div>
          <label htmlFor="payout-mentor" className="label">Verified mentor *</label>
          {mentors.isPending ? (
            <p className="text-sm text-muted" aria-busy="true">Loading mentors…</p>
          ) : mentors.isError ? (
            <p className="text-sm text-danger" role="alert">Could not load verified mentors.</p>
          ) : mentors.data.data.length === 0 ? (
            <p className="text-sm text-slate-700">No verified mentors yet.</p>
          ) : (
            <Select id="payout-mentor" value={mentorId} onChange={(e) => setMentorId(e.target.value)} required>
              <option value="">Select a mentor</option>
              {mentors.data.data.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name ?? 'Mentor'}{m.college_name ? ` — ${m.college_name}` : ''}
                </option>
              ))}
            </Select>
          )}
        </div>
        <div>
          <label htmlFor="payout-note" className="label">Method note (optional)</label>
          <Input id="payout-note" value={methodNote} onChange={(e) => setMethodNote(e.target.value)} placeholder="e.g. UPI transfer 18 Dec" maxLength={500} />
        </div>
        <div>
          <label htmlFor="payout-status" className="label">Record as</label>
          <Select id="payout-status" value={payoutStatus} onChange={(e) => setPayoutStatus(e.target.value as 'pending' | 'processed')}>
            <option value="processed">Processed (already paid)</option>
            <option value="pending">Pending (reserve earnings)</option>
          </Select>
        </div>
        <div className="flex items-end">
          <Button type="submit" size="sm" className="w-full sm:w-auto" disabled={!mentorId || create.isPending}>
            {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            Create payout
          </Button>
        </div>
      </form>

      <div className="mt-5 flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 sm:w-52">
          <label htmlFor="payout-filter-status" className="label">Payout status</label>
          <Select id="payout-filter-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }}>
            <option value="">All payouts</option>
            <option value="pending">Pending</option>
            <option value="processed">Processed</option>
            <option value="failed">Failed</option>
          </Select>
        </div>
      </div>

      <div className="mt-4">
        {payouts.isPending ? (
          <LoadingSkeleton lines={4} />
        ) : payouts.isError ? (
          <ErrorState error={payouts.error} onRetry={() => payouts.refetch()} title="Could not load payouts" />
        ) : payouts.data.data.length === 0 ? (
          <EmptyState title="No payouts recorded" description="Payable mentor earnings can be paid out with the form above." icon={<Wallet className="h-6 w-6" aria-hidden />} />
        ) : (
          <>
            <div className="card overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-muted">
                    <th className="px-4 py-3 font-medium">Mentor</th>
                    <th className="px-4 py-3 font-medium">Amount</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Method note</th>
                    <th className="px-4 py-3 font-medium">Date</th>
                    <th className="px-4 py-3 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {payouts.data.data.map((p) => (
                    <tr key={p.id} className="border-b border-slate-100 last:border-0">
                      <td className="px-4 py-3 font-medium">{mentorName(p.mentor_id)}</td>
                      <td className="px-4 py-3">{formatMoneyPaise(p.amount_paise)}</td>
                      <td className="px-4 py-3">
                        <Badge tone={p.status === 'processed' ? 'green' : p.status === 'failed' ? 'red' : 'amber'}>{p.status}</Badge>
                      </td>
                      <td className="px-4 py-3">{p.method_note ?? '—'}</td>
                      <td className="px-4 py-3">{formatDate(p.processed_at ?? p.created_at)}</td>
                      <td className="px-4 py-3">
                        {p.status === 'pending' ? (
                          <span className="flex flex-wrap gap-1">
                            <Button variant="outline" size="sm" onClick={() => setSettleTarget({ id: p.id, kind: 'processed' })}>
                              Mark processed
                            </Button>
                            <Button variant="ghost" size="sm" className="text-danger hover:bg-red-50" onClick={() => setSettleTarget({ id: p.id, kind: 'failed' })}>
                              Mark failed
                            </Button>
                          </span>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={payouts.data.page} totalPages={payouts.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>

      <ActionDialog
        open={!!settleTarget}
        title={settleTarget?.kind === 'processed' ? 'Mark payout processed?' : 'Mark payout failed?'}
        description={
          settleTarget?.kind === 'processed'
            ? 'Linked earnings become paid and the mentor is notified. Only do this after you have actually paid them.'
            : 'Linked earnings become payable again so a new payout can be created.'
        }
        confirmLabel={settleTarget?.kind === 'processed' ? 'Mark processed' : 'Mark failed'}
        confirmVariant={settleTarget?.kind === 'failed' ? 'danger' : 'primary'}
        busy={settle.isPending}
        onClose={() => setSettleTarget(null)}
        onConfirm={() => settle.mutate()}
      />
    </section>
  )
}


// ---------------------------------------------------------------------------
// Review moderation (premium reviews only; migration 025)
// ---------------------------------------------------------------------------

function ReviewsAdmin({ tokenOrThrow, onSuccess, onError }: Helpers) {
  const [hiddenFilter, setHiddenFilter] = useState<'all' | 'visible' | 'hidden'>('all')
  const [page, setPage] = useState(1)
  const [hideTarget, setHideTarget] = useState<ScReview | null>(null)
  const [unhideTarget, setUnhideTarget] = useState<ScReview | null>(null)

  const reviews = useQuery({
    queryKey: ['sc-admin', 'reviews', hiddenFilter, page],
    queryFn: async () =>
      studentConnectApi.adminReviews(await tokenOrThrow(), {
        hidden: hiddenFilter,
        page,
        limit: 20,
      }),
  })

  const hideMutation = useMutation({
    mutationFn: async (reason: string) => {
      if (!hideTarget) throw new Error('No review selected.')
      return studentConnectApi.adminHideReview(await tokenOrThrow(), hideTarget.id, reason)
    },
    onSuccess: async (res) => {
      setHideTarget(null)
      await onSuccess(
        `Review hidden. Mentor rating is now ${res.mentor_rating_avg.toFixed(1)} / 5 from ${res.mentor_rating_count} visible review${res.mentor_rating_count === 1 ? '' : 's'}.`,
      )
    },
    onError,
  })
  const unhideMutation = useMutation({
    mutationFn: async () => {
      if (!unhideTarget) throw new Error('No review selected.')
      return studentConnectApi.adminUnhideReview(await tokenOrThrow(), unhideTarget.id)
    },
    onSuccess: async (res) => {
      setUnhideTarget(null)
      await onSuccess(
        `Review is visible again. Mentor rating is now ${res.mentor_rating_avg.toFixed(1)} / 5 from ${res.mentor_rating_count} visible review${res.mentor_rating_count === 1 ? '' : 's'}.`,
      )
    },
    onError,
  })

  return (
    <section aria-labelledby="sc-admin-reviews">
      <h2 id="sc-admin-reviews" className="section-title flex items-center gap-2">
        <Star className="h-5 w-5 text-royal" aria-hidden /> Premium review moderation
      </h2>
      <p className="section-subtitle">
        Ratings exist only for completed premium consultations — free connect has no rating. Hiding
        a review removes it from the mentor&apos;s rating and review list immediately; the student
        and this audit record keep it. Unhiding restores it and recomputes the rating.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:max-w-md">
        <div>
          <label htmlFor="sc-admin-review-filter" className="label">Show</label>
          <Select
            id="sc-admin-review-filter"
            value={hiddenFilter}
            onChange={(e) => {
              setHiddenFilter(e.target.value as 'all' | 'visible' | 'hidden')
              setPage(1)
            }}
          >
            <option value="all">All reviews</option>
            <option value="visible">Visible only</option>
            <option value="hidden">Hidden only</option>
          </Select>
        </div>
      </div>

      <div className="mt-5">
        {reviews.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : reviews.isError ? (
          <ErrorState
            error={reviews.error}
            onRetry={() => reviews.refetch()}
            title="Could not load reviews"
          />
        ) : reviews.data.data.length === 0 ? (
          <EmptyState
            title={hiddenFilter === 'hidden' ? 'No hidden reviews' : 'No premium reviews yet'}
            description={
              hiddenFilter === 'hidden'
                ? 'Reviews you hide will appear here so you can unhide them later.'
                : 'Reviews appear here after students rate completed premium consultations.'
            }
            icon={<Star className="h-6 w-6" aria-hidden />}
          />
        ) : (
          <>
            <ul className="space-y-4">
              {reviews.data.data.map((r) => (
                <li key={r.id} className="card p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5 text-sm">
                        <span className="inline-flex items-center gap-0.5" aria-label={`${r.rating} out of 5 stars`}>
                          {[1, 2, 3, 4, 5].map((n) => (
                            <Star
                              key={n}
                              className={`h-4 w-4 ${n <= r.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`}
                              aria-hidden
                            />
                          ))}
                        </span>
                        <span className="font-semibold text-slate-900">{r.rating} / 5</span>
                        <span className="text-muted">
                          for {r.mentor_name ?? 'mentor'} · by {r.reviewer_name ?? 'student'}
                          {r.booking_code ? ` · ${r.booking_code}` : ''}
                        </span>
                      </p>
                      <p className="mt-0.5 text-xs text-muted">
                        {formatDateTime(r.created_at)}
                        {r.updated_at ? ` · edited ${formatDateTime(r.updated_at)}` : ''}
                      </p>
                    </div>
                    <Badge tone={r.is_hidden ? 'red' : 'green'} className="shrink-0">
                      {r.is_hidden ? 'Hidden' : 'Visible'}
                    </Badge>
                  </div>
                  {r.body ? (
                    <p className="mt-3 whitespace-pre-wrap break-words text-sm text-slate-700">{r.body}</p>
                  ) : (
                    <p className="mt-3 text-sm text-muted">No written review — rating only.</p>
                  )}
                  {r.is_hidden && (
                    <p className="mt-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
                      Hidden{r.hidden_at ? ` ${formatDateTime(r.hidden_at)}` : ''}
                      {r.hidden_reason ? `: ${r.hidden_reason}` : ''}
                    </p>
                  )}
                  <div className="mt-4 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
                    {r.is_hidden ? (
                      <Button variant="outline" size="sm" onClick={() => setUnhideTarget(r)}>
                        Unhide review
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-danger hover:bg-red-50"
                        onClick={() => setHideTarget(r)}
                      >
                        Hide review
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <Pagination page={reviews.data.page} totalPages={reviews.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>

      <ActionDialog
        open={!!hideTarget}
        title="Hide this review?"
        description="It will stop counting toward the mentor's rating and disappear from the mentor's review list. The student still sees their own rating marked as hidden. You can unhide it later."
        confirmLabel="Hide review"
        confirmVariant="danger"
        requireText
        textLabel="Reason"
        textPlaceholder="Why is this review being hidden?"
        textHint="Required — stored with the moderation record."
        busy={hideMutation.isPending}
        onClose={() => setHideTarget(null)}
        onConfirm={(reason) => hideMutation.mutate(reason)}
      />
      <ActionDialog
        open={!!unhideTarget}
        title="Unhide this review?"
        description="It will count toward the mentor's rating again and reappear in the mentor's review list."
        confirmLabel="Unhide review"
        busy={unhideMutation.isPending}
        onClose={() => setUnhideTarget(null)}
        onConfirm={() => unhideMutation.mutate()}
      />
    </section>
  )
}

// ---------------------------------------------------------------------------
// SLA
// ---------------------------------------------------------------------------

function SlaAdmin({ tokenOrThrow, onSuccess, onError }: Helpers) {
  const analytics = useQuery({
    queryKey: ['sc-admin', 'analytics'],
    queryFn: async () => studentConnectApi.adminAnalytics(await tokenOrThrow()),
  })
  const breached = useQuery({
    queryKey: ['sc-admin', 'sla-breached'],
    queryFn: async () =>
      studentConnectApi.adminConsultations(await tokenOrThrow(), { status: 'sla_breached', page: 1, limit: 50 }),
  })
  const sweep = useMutation({
    mutationFn: async () => studentConnectApi.adminSlaSweep(await tokenOrThrow()),
    onSuccess: async (res) => {
      await onSuccess(
        `SLA sweep done: ${res.reminders_sent} reminder(s) sent, ${res.sla_breached} breach(es) marked, ${res.expired} booking(s) expired, ${res.earnings_released} earning(s) released, ${res.subscriptions_expired} subscription(s) expired.`,
      )
    },
    onError,
  })
  const alerts = analytics.data?.alerts

  return (
    <section aria-labelledby="sc-admin-sla">
      <h2 id="sc-admin-sla" className="section-title flex items-center gap-2">
        <Clock className="h-5 w-5 text-royal" aria-hidden /> Response deadline (SLA)
      </h2>
      <p className="section-subtitle">
        Mentors must start premium consultations within the configured deadline. Breaches are also
        detected lazily whenever bookings are read; run the sweep to send reminders, mark breaches,
        expire unpaid bookings, release earnings and expire subscriptions now.
      </p>

      {analytics.isPending ? (
        <div className="mt-4"><LoadingSkeleton lines={3} /></div>
      ) : analytics.isError ? (
        <div className="mt-4">
          <ErrorState error={analytics.error} onRetry={() => analytics.refetch()} title="Could not load SLA alerts" />
        </div>
      ) : alerts ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: 'SLA breached bookings', value: alerts.sla_breached },
            { label: 'Awaiting mentor', value: alerts.awaiting_mentor },
            { label: 'Refunds pending', value: alerts.refund_pending },
            { label: 'Mentor applications pending', value: alerts.mentor_applications_pending },
          ].map((x) => (
            <div key={x.label} className="card p-4">
              <p className="text-sm text-muted">{x.label}</p>
              <p className={`mt-1 text-2xl font-extrabold ${x.value > 0 ? 'text-danger' : 'text-ink'}`}>{x.value}</p>
            </div>
          ))}
        </div>
      ) : null}

      <Button className="mt-5 w-full sm:w-auto" disabled={sweep.isPending} onClick={() => sweep.mutate()}>
        {sweep.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Clock className="h-4 w-4" aria-hidden />}
        Run SLA sweep now
      </Button>

      <h3 className="section-title mt-8">Breached bookings needing action</h3>
      <p className="section-subtitle">Reassign to another verified mentor or process a refund from the Bookings section.</p>
      <div className="mt-4">
        {breached.isPending ? (
          <LoadingSkeleton lines={4} />
        ) : breached.isError ? (
          <ErrorState error={breached.error} onRetry={() => breached.refetch()} title="Could not load breached bookings" />
        ) : breached.data.data.length === 0 ? (
          <EmptyState title="No breached bookings" description="Every confirmed booking is within its response deadline, or has already been handled." icon={<Clock className="h-6 w-6" aria-hidden />} />
        ) : (
          <div className="space-y-4">
            {breached.data.data.map((c) => (
              <ConsultationSummary key={c.id} consultation={c} showStudent />
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

function AnalyticsAdmin({ tokenOrThrow }: { tokenOrThrow: () => Promise<string> }) {
  const analytics = useQuery({
    queryKey: ['sc-admin', 'analytics'],
    queryFn: async () => studentConnectApi.adminAnalytics(await tokenOrThrow()),
  })
  if (analytics.isPending) return <LoadingSkeleton lines={6} />
  if (analytics.isError) {
    return <ErrorState error={analytics.error} onRetry={() => analytics.refetch()} title="Could not load Student Connect analytics" />
  }
  const a = analytics.data
  const stat = (label: string, value: string | number) => (
    <div key={label} className="card p-4">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-1 break-words text-2xl font-extrabold text-ink">{value}</p>
    </div>
  )
  const breakdown = (title: string, entries: [string, number][], emptyText: string) => (
    <section className="card p-4 sm:p-5" aria-label={title}>
      <h3 className="section-title">{title}</h3>
      {entries.length === 0 ? (
        <p className="mt-2 text-sm text-muted">{emptyText}</p>
      ) : (
        <ul className="mt-3 space-y-1.5 text-sm">
          {entries.map(([label, count]) => (
            <li key={label} className="flex items-center justify-between gap-3">
              <span className="min-w-0 break-words text-slate-700">{label}</span>
              <span className="shrink-0 text-right font-semibold text-ink">{count}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )

  return (
    <section aria-labelledby="sc-admin-analytics">
      <h2 id="sc-admin-analytics" className="section-title flex items-center gap-2">
        <BarChart3 className="h-5 w-5 text-royal" aria-hidden /> Student Connect analytics
      </h2>
      <p className="section-subtitle">
        Real aggregation over Student Connect records (bounded scan of {a.bounded.rows_per_table_limit.toLocaleString('en-IN')} rows per table).
        Revenue counts paid payments only, never price snapshots.
      </p>

      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stat('Mentors total', a.mentors.total)}
        {stat('Verified mentors', a.mentors.verified)}
        {stat('Mentor applications pending', a.mentors.pending)}
        {stat('Free-connect requests', a.free_connect.requests)}
        {stat('Free conversations opened', a.free_connect.conversations)}
        {stat('Premium bookings', a.premium.bookings_total)}
        {stat('Bookings pending', a.premium.pending)}
        {stat('Bookings completed', a.premium.completed)}
        {stat('Revenue (paid)', formatMoneyPaise(a.revenue.paid_paise))}
        {stat('Consultation revenue', formatMoneyPaise(a.revenue.consultation_paise))}
        {stat('Subscription revenue', formatMoneyPaise(a.revenue.subscription_paise))}
        {stat('Paid payments', a.revenue.paid_payments)}
        {stat('Mentor earnings pending', formatMoneyPaise(a.earnings.pending_paise))}
        {stat('Mentor earnings payable', formatMoneyPaise(a.earnings.payable_paise))}
        {stat('Mentor earnings paid', formatMoneyPaise(a.earnings.paid_paise))}
        {stat('Platform commission earned', formatMoneyPaise(a.earnings.commission_paise))}
        {stat('SLA breaches', a.sla.breached)}
        {stat('SLA breach rate', a.sla.settled > 0 ? `${(a.sla.breach_rate * 100).toFixed(1)}% of ${a.sla.settled} settled` : 'No settled bookings yet')}
        {stat('Refunds pending', `${a.refunds.pending} (${formatMoneyPaise(a.refunds.pending_paise)})`)}
        {stat('Refunds processed', a.refunds.processed)}
        {stat('Subscriptions total', a.subscriptions.total)}
      </div>

      {(a.alerts.sla_breached > 0 || a.alerts.refund_pending > 0 || a.alerts.mentor_applications_pending > 0) && (
        <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          Needs attention: {a.alerts.sla_breached} breached booking(s), {a.alerts.refund_pending} pending
          refund(s), {a.alerts.awaiting_mentor} booking(s) awaiting a mentor,{' '}
          {a.alerts.mentor_applications_pending} mentor application(s) to verify.
        </p>
      )}

      <div className="mt-6 grid gap-5 lg:grid-cols-2">
        {breakdown(
          'Bookings by status',
          Object.entries(a.premium.by_status).map(([s, n]) => [BOOKING_LABELS[s as BookingStatus] ?? s, n]),
          'No premium bookings yet.',
        )}
        {breakdown(
          'Popular categories',
          a.premium.popular_categories.map((x) => [categoryLabel(x.category), x.count]),
          'No premium bookings yet.',
        )}
        {breakdown(
          'Bookings by college',
          a.premium.by_college.map((x) => [x.college_name ?? `College ${x.college_id.slice(0, 8)}…`, x.bookings]),
          'No premium bookings yet.',
        )}
        {breakdown(
          'Mentors by verification status',
          Object.entries(a.mentors.by_status).map(([s, n]) => [
            VERIFICATION_LABELS[s as MentorVerificationStatus] ?? s,
            n,
          ]),
          'No mentor applications yet.',
        )}
        {breakdown(
          'Free-connect requests by status',
          Object.entries(a.free_connect.by_status).map(([s, n]) => [s.replace(/_/g, ' '), n]),
          'No free-connect requests yet.',
        )}
        {breakdown(
          'Subscriptions by status',
          Object.entries(a.subscriptions.by_status).map(([s, n]) => [s.replace(/_/g, ' '), n]),
          'No subscriptions yet.',
        )}
      </div>
    </section>
  )
}
