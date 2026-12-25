// /colleges/:slug/student-connect — Verified Student Connect for one college.
// Free vs premium clearly distinguished, filterable verified-mentor grid,
// free-connect request dialog, and the premium booking wizard (category ->
// query -> duration/subscription -> server price -> Razorpay -> verify ->
// confirmation with SLA countdown). Prices/status are server-authoritative.
import { useMemo, useRef, useState } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { BRANCH_OPTIONS, LANGUAGE_OPTIONS, SPECIALIZATION_OPTIONS } from '../lib/options'
import { Link, useLocation, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  GraduationCap,
  Loader2,
  MapPin,
  MessageSquare,
  Search,
  Sparkles,
  TriangleAlert,
  Users,
} from 'lucide-react'
import { ApiClientError } from '../lib/api'
import { getCollegeProfile } from '../lib/apiCollegeProfile'
import { formatPrice, openRazorpayCheckout, type RazorpaySuccessResponse } from '../lib/apiMentoring'
import {
  DURATION_MODEL_LABELS,
  MENTOR_SORT_OPTIONS,
  MIN_RATING_OPTIONS,
  PER_MINUTE_MAX,
  PER_MINUTE_MIN,
  SC_CATEGORIES,
  SUBSCRIPTION_MAX,
  SUBSCRIPTION_MIN,
  categoryLabel,
  formatDateTime,
  formatMoneyPaise,
  studentConnectApi,
  type AvailabilityStatus,
  type BookingResponse,
  type CollegeConnectSummary,
  type Consultation,
  type ConsultationDurationModel,
  type MentorFilters,
  type MentorSort,
  type ScCategory,
  type ScMentor,
} from '../lib/apiStudentConnect'
import { useAuth } from '../context/AuthContext'
import { MentorApplyCta } from '../components/MentorApplyCta'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { Input, Select, Textarea } from '../components/ui/input'
import {
  BookingStatusPill,
  FreeRequestStatusPill,
  MentorCard,
  MessageThreadLink,
  SlaCountdown,
  pricingLines,
} from '../components/StudentConnectWidgets'

export function CollegeStudentConnectPage() {
  const { slug = '' } = useParams()
  const { user, getToken } = useAuth()
  const location = useLocation()
  const queryClient = useQueryClient()
  const [loginPrompt, setLoginPrompt] = useState(false)
  const [freeTarget, setFreeTarget] = useState<ScMentor | 'open' | null>(null)
  const [bookingMentor, setBookingMentor] = useState<ScMentor | null>(null)

  const [draft, setDraft] = useState({ q: '', branch: '', specialization: '', language: '', year: '', availability: '', sort: 'availability', minRating: '' })
  const [filters, setFilters] = useState<MentorFilters>({})
  const [page, setPage] = useState(1)

  const college = useQuery({
    queryKey: ['college', slug],
    queryFn: () => getCollegeProfile(slug),
    enabled: !!slug,
  })
  const collegeId = college.data?.id
  const summary = useQuery({
    queryKey: ['sc-college-summary', collegeId],
    queryFn: () => studentConnectApi.collegeSummary(collegeId as string),
    enabled: !!collegeId,
  })
  const mentors = useQuery({
    queryKey: ['sc-college-mentors', collegeId, filters, page],
    queryFn: () => studentConnectApi.collegeMentors(collegeId as string, { ...filters, page, limit: 24 }),
    enabled: !!collegeId,
  })
  const myFree = useQuery({
    queryKey: ['sc-my-free-requests'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] }
      return studentConnectApi.myFreeRequests(token)
    },
    enabled: !!user,
  })

  const grouped = useMemo(() => {
    const groups = new Map<string, ScMentor[]>()
    for (const m of mentors.data?.data ?? []) {
      const key = m.branch?.trim() || m.course?.trim() || 'Other departments'
      groups.set(key, [...(groups.get(key) ?? []), m])
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [mentors.data])

  const requireLogin = () => {
    if (!user) {
      setLoginPrompt(true)
      return true
    }
    return false
  }

  if (college.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }
  if (college.isError) {
    const notFound = college.error instanceof ApiClientError && college.error.status === 404
    return (
      <div className="container-x py-8">
        {notFound ? (
          <EmptyState
            title="College not found"
            description="This college is not published on College360, so Student Connect is not available for it."
            icon={<GraduationCap className="h-6 w-6" aria-hidden />}
            action={<Link to="/student-connect" className="btn-primary">Browse Student Connect colleges</Link>}
          />
        ) : (
          <ErrorState error={college.error} onRetry={() => college.refetch()} title="Could not load this college" />
        )}
      </div>
    )
  }

  const c = college.data
  const s = summary.data
  const lines = s ? pricingLines(s.pricing) : []
  const myRequestsHere = (myFree.data?.data ?? []).filter((r) => r.college_id === c.id)

  return (
    <div className="container-x py-8">
      <Link to={`/colleges/${encodeURIComponent(slug)}`} className="inline-flex max-w-full items-center gap-1 break-words text-sm font-semibold text-royal hover:underline">
        <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden /> Back to {c.name}
      </Link>

      <header className="mt-4 flex flex-wrap items-start gap-3 sm:gap-4">
        {c.logo_url ? (
          <img
            src={c.logo_url}
            alt={`${c.name} logo`}
            className="h-14 w-14 shrink-0 rounded-2xl border border-slate-200 bg-white object-contain p-1 sm:h-16 sm:w-16"
            onError={(e) => {
              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
            }}
          />
        ) : (
          <span className="icon-chip-lg shrink-0">
            <GraduationCap className="h-7 w-7" aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1 basis-[calc(100%-4.25rem)] sm:basis-auto">
          <p className="eyebrow">Verified Student Connect</p>
          <h1 className="page-title mt-0.5 break-words">{c.name}</h1>
          <p className="page-subtitle flex flex-wrap items-center gap-x-4 gap-y-1">
            {[c.city, c.state].filter(Boolean).length > 0 && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-4 w-4" aria-hidden /> {[c.city, c.state].filter(Boolean).join(', ')}
              </span>
            )}
            {s && (
              <span className="inline-flex items-center gap-1">
                <Users className="h-4 w-4" aria-hidden /> {s.mentor_count} verified student
                {s.mentor_count === 1 ? '' : 's'}
              </span>
            )}
          </p>
        </div>
        <MentorApplyCta college={c} className="btn-secondary w-full md:w-auto" />
      </header>
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-slate-600">
        Only admin-verified current students of {c.name} are listed here — for free connect and
        premium consultations both. Unverified students appear only in the normal Network
        directory and community, never in this list.
      </p>

      {summary.isPending ? (
        <div className="mt-6">
          <LoadingSkeleton lines={4} />
        </div>
      ) : summary.isError ? (
        <div className="mt-6">
          <ErrorState error={summary.error} onRetry={() => summary.refetch()} title="Could not load Student Connect for this college" />
        </div>
      ) : s ? (
        <>
          <div className="mt-6 grid gap-5 md:grid-cols-2">
            <section className="card p-4 sm:p-5" aria-labelledby="college-sc-free">
              <h2 id="college-sc-free" className="section-title flex items-center gap-2">
                <MessageSquare className="h-5 w-5 text-royal" aria-hidden /> Free connect
              </h2>
              {s.free_connect_enabled ? (
                <>
                  <p className="mt-2 text-sm leading-relaxed text-slate-700">
                    Message a verified student for free. <strong className="font-medium">There is no
                    guaranteed response</strong> — mentors reply when they can. If one accepts, you chat
                    in College360 messages. Ratings are only for completed premium consultations,
                    not free connect.
                  </p>
                  <Button
                    variant="outline"
                    className="mt-4 w-full sm:w-auto"
                    onClick={() => {
                      if (!requireLogin()) setFreeTarget('open')
                    }}
                  >
                    <MessageSquare className="h-4 w-4" aria-hidden /> Send an open request to this college
                  </Button>
                </>
              ) : (
                <p className="mt-2 text-sm leading-relaxed text-slate-700" role="status">
                  Free connect is currently switched off by admin for Student Connect.
                </p>
              )}
            </section>

            <section className="card border-royal/40 p-4 sm:p-5" aria-labelledby="college-sc-premium">
              <h2 id="college-sc-premium" className="section-title flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-royal" aria-hidden /> Premium consultation
              </h2>
              {s.premium_booking_available ? (
                <>
                  <p className="mt-2 text-sm leading-relaxed text-slate-700">
                    Book a specific verified student. The mentor must start within{' '}
                    <strong className="font-medium">{s.sla_hours} hour{s.sla_hours === 1 ? '' : 's'}</strong>{' '}
                    of your confirmed booking — the exact deadline is shown before you pay and counted
                    down after. If they miss it, admin can reassign or refund you.
                  </p>
                  {lines.length > 0 && (
                    <p className="mt-2 text-sm text-slate-700">
                      <span className="font-medium">Prices:</span> {lines.map((l) => l.text).join(' · ')}
                    </p>
                  )}
                  {s.subscription_enabled && (
                    <p className="mt-1 text-sm text-slate-700">
                      Subscription minute plans are also available —{' '}
                      <Link to="/student-connect/my?section=subscriptions" className="font-medium text-royal hover:underline">
                        see plans
                      </Link>
                      .
                    </p>
                  )}
                  <p className="mt-3 text-sm text-muted">
                    Choose “Book premium” on a mentor below. After a completed premium consultation
                    you can rate your mentor (editable for 7 days).
                  </p>
                </>
              ) : (
                <p className="mt-2 text-sm leading-relaxed text-slate-700" role="status">
                  {s.premium_enabled
                    ? 'Premium booking is not available yet — admin has not configured pricing for this college. Free connect above still works when mentors are listed.'
                    : 'Premium consultations are currently switched off by admin.'}
                </p>
              )}
              {(s.cancellation_policy || s.refund_policy) && (
                <div className="mt-3 space-y-1 text-xs leading-relaxed text-muted">
                  {s.cancellation_policy && <p><span className="font-medium">Cancellation:</span> {s.cancellation_policy}</p>}
                  {s.refund_policy && <p><span className="font-medium">Refunds:</span> {s.refund_policy}</p>}
                </div>
              )}
            </section>
          </div>

          {bookingMentor && (
            <PremiumBookingWizard
              summary={s}
              mentor={bookingMentor}
              onClose={() => setBookingMentor(null)}
              onBooked={() => {
                void queryClient.invalidateQueries({ queryKey: ['sc-my-consultations'] })
              }}
            />
          )}

          <section className="mt-10" aria-labelledby="college-sc-mentors">
            <h2 id="college-sc-mentors" className="section-title break-words">
              Verified students at {c.name}
            </h2>
            <p className="section-subtitle">
              Only students whose college ID admin has verified are listed here.
            </p>

            <form
              className="card mt-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault()
                setPage(1)
                setFilters({
                  q: draft.q.trim() || undefined,
                  branch: draft.branch.trim() || undefined,
                  specialization: draft.specialization.trim() || undefined,
                  language: draft.language.trim() || undefined,
                  year: draft.year ? Number(draft.year) : undefined,
                  availability: (draft.availability || undefined) as AvailabilityStatus | undefined,
                  sort: draft.sort !== 'availability' ? (draft.sort as MentorSort) : undefined,
                  min_rating: draft.minRating ? Number(draft.minRating) : undefined,
                })
              }}
            >
              <div>
                <label htmlFor="sc-filter-q" className="label">Search</label>
                <Input id="sc-filter-q" value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} placeholder="Name, branch, expertise…" />
              </div>
              <div>
                <label htmlFor="sc-filter-branch" className="label">Department / branch</label>
                <OptionSelect id="sc-filter-branch" value={draft.branch} onChange={(v) => setDraft({ ...draft, branch: v })} options={BRANCH_OPTIONS} placeholder="All branches" />
              </div>
              <div>
                <label htmlFor="sc-filter-spec" className="label">Specialization</label>
                <OptionSelect id="sc-filter-spec" value={draft.specialization} onChange={(v) => setDraft({ ...draft, specialization: v })} options={SPECIALIZATION_OPTIONS} placeholder="All specializations" />
              </div>
              <div>
                <label htmlFor="sc-filter-year" className="label">Year</label>
                <Select id="sc-filter-year" value={draft.year} onChange={(e) => setDraft({ ...draft, year: e.target.value })}>
                  <option value="">Any year</option>
                  {[1, 2, 3, 4, 5, 6].map((y) => (
                    <option key={y} value={y}>Year {y}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label htmlFor="sc-filter-lang" className="label">Language</label>
                <OptionSelect id="sc-filter-lang" value={draft.language} onChange={(v) => setDraft({ ...draft, language: v })} options={LANGUAGE_OPTIONS} placeholder="All languages" />
              </div>
              <div>
                <label htmlFor="sc-filter-avail" className="label">Availability</label>
                <Select id="sc-filter-avail" value={draft.availability} onChange={(e) => setDraft({ ...draft, availability: e.target.value })}>
                  <option value="">Any availability</option>
                  <option value="available">Available now</option>
                  <option value="busy">Busy</option>
                  <option value="offline">Offline</option>
                </Select>
              </div>
              <div>
                <label htmlFor="sc-filter-sort" className="label">Sort by</label>
                <Select id="sc-filter-sort" value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: e.target.value })}>
                  {MENTOR_SORT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label htmlFor="sc-filter-min-rating" className="label">Minimum rating</label>
                <Select id="sc-filter-min-rating" value={draft.minRating} onChange={(e) => setDraft({ ...draft, minRating: e.target.value })}>
                  {MIN_RATING_OPTIONS.map((o) => (
                    <option key={o.value || 'any'} value={o.value}>{o.label}</option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-3 [&>button]:flex-1 sm:[&>button]:flex-none">
                <Button type="submit" size="sm">
                  <Search className="h-4 w-4" aria-hidden /> Apply filters
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setDraft({ q: '', branch: '', specialization: '', language: '', year: '', availability: '', sort: 'availability', minRating: '' })
                    setFilters({})
                    setPage(1)
                  }}
                >
                  Clear filters
                </Button>
              </div>
            </form>

            <div className="mt-5">
              {mentors.isPending ? (
                <LoadingSkeleton lines={5} />
              ) : mentors.isError ? (
                <ErrorState error={mentors.error} onRetry={() => mentors.refetch()} title="Could not load verified students" />
              ) : mentors.data.data.length === 0 ? (
                <EmptyState
                  title={
                    Object.keys(filters).length > 0
                      ? 'No verified students match these filters'
                      : 'No verified students yet for this college'
                  }
                  description={
                    Object.keys(filters).length > 0
                      ? 'Try widening your filters, or send an open free-connect request to the college.'
                      : 'Mentors appear here once a current student of this college applies and admin verifies their college ID.'
                  }
                  icon={<Users className="h-6 w-6" aria-hidden />}
                  action={<MentorApplyCta college={c} className="btn-primary" label="Become a Verified Student & earn" />}
                />
              ) : (
                <>
                  {filters.sort === 'rating' || filters.sort === 'reviews' ? (
                    <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                      {mentors.data.data.map((m) => (
                        <MentorCard
                          key={m.id}
                          mentor={m}
                          pricing={s.pricing}
                          premiumAvailable={s.premium_booking_available}
                          freeEnabled={s.free_connect_enabled}
                          onFreeConnect={(mentor) => {
                            if (!requireLogin()) setFreeTarget(mentor)
                          }}
                          onPremiumBook={(mentor) => {
                            if (!requireLogin()) setBookingMentor(mentor)
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    grouped.map(([group, list]) => (
                    <div key={group} className="mb-8">
                      <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted">{group}</h3>
                      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                        {list.map((m) => (
                          <MentorCard
                            key={m.id}
                            mentor={m}
                            pricing={s.pricing}
                            premiumAvailable={s.premium_booking_available}
                            freeEnabled={s.free_connect_enabled}
                            onFreeConnect={(mentor) => {
                              if (!requireLogin()) setFreeTarget(mentor)
                            }}
                            onPremiumBook={(mentor) => {
                              if (!requireLogin()) setBookingMentor(mentor)
                            }}
                          />
                        ))}
                      </div>
                    </div>
                    ))
                  )}
                  <Pagination page={mentors.data.page} totalPages={mentors.data.totalPages} onPage={setPage} />
                </>
              )}
            </div>
          </section>

          {user && myRequestsHere.length > 0 && (
            <section className="mt-10" aria-labelledby="college-sc-my-requests">
              <h2 id="college-sc-my-requests" className="section-title">Your free-connect requests here</h2>
              <ul className="mt-4 space-y-3">
                {myRequestsHere.map((r) => (
                  <li key={r.id} className="card flex flex-wrap items-start justify-between gap-3 p-4">
                    <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                      <p className="text-sm font-medium text-slate-900">
                        {r.mentor ? `To ${r.mentor.full_name ?? 'verified student'}` : 'Open request to this college'}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-600">{r.message}</p>
                      <p className="mt-1 text-xs text-muted">Sent {formatDateTime(r.created_at)}</p>
                    </div>
                    <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-col sm:items-end">
                      <FreeRequestStatusPill status={r.status} />
                      {r.status === 'accepted' && <MessageThreadLink conversationId={r.conversation_id} />}
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-sm">
                <Link to="/student-connect/my" className="font-medium text-royal hover:underline">
                  Manage all your Student Connect activity →
                </Link>
              </p>
            </section>
          )}
        </>
      ) : null}

      {freeTarget && s && (
        <FreeConnectDialog
          collegeId={c.id}
          collegeName={c.name}
          target={freeTarget === 'open' ? null : freeTarget}
          onClose={() => setFreeTarget(null)}
          onSent={() => void queryClient.invalidateQueries({ queryKey: ['sc-my-free-requests'] })}
        />
      )}

      <Dialog open={loginPrompt} onClose={() => setLoginPrompt(false)} title="Log in to connect">
        <p className="text-sm leading-relaxed text-slate-600">
          Connecting with a verified student needs a free College360 account, so mentors know who they
          are talking to and your conversations are saved.
        </p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <Link to="/login" state={{ from: location.pathname }} className="min-w-0 flex-1">
            <Button className="w-full">Log in</Button>
          </Link>
          <Link to="/register" state={{ from: location.pathname }} className="min-w-0 flex-1">
            <Button variant="outline" className="w-full">Create account</Button>
          </Link>
        </div>
      </Dialog>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Free connect dialog
// ---------------------------------------------------------------------------

function FreeConnectDialog({
  collegeId,
  collegeName,
  target,
  onClose,
  onSent,
}: {
  collegeId: string
  collegeName: string
  target: ScMentor | null
  onClose: () => void
  onSent: () => void
}) {
  const { getToken } = useAuth()
  const [message, setMessage] = useState('')
  const [sent, setSent] = useState(false)
  const mutation = useMutation({
    mutationFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Please log in again to send a connect request.', 401)
      return studentConnectApi.createFreeRequest(token, {
        college_id: collegeId,
        mentor_id: target?.id ?? null,
        message: message.trim(),
      })
    },
    onSuccess: () => {
      setSent(true)
      onSent()
    },
  })
  return (
    <Dialog
      open
      onClose={onClose}
      title={target ? `Free connect with ${target.full_name ?? 'verified student'}` : `Free connect — ${collegeName}`}
    >
      {sent ? (
        <div>
          <p className="flex items-start gap-2 text-sm leading-relaxed text-slate-700" role="status">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-green-600" aria-hidden />
            Your request was sent. Free connect has no guaranteed response — if a mentor accepts, you
            will get a notification and can chat in Messages.
          </p>
          <div className="mt-4 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
            <Link to="/student-connect/my" className="btn-primary">View my requests</Link>
            <Button variant="outline" onClick={onClose}>Close</Button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (message.trim() && !mutation.isPending) mutation.mutate()
          }}
        >
          <p className="text-sm leading-relaxed text-slate-600">
            {target
              ? `Introduce yourself and say what you want to ask ${target.full_name ?? 'this student'}.`
              : 'Your request will be visible to verified students of this college; any of them can accept.'}{' '}
            Free connect has no guaranteed response time.
          </p>
          <div className="mt-3">
            <label htmlFor="free-connect-message" className="label">Your message *</label>
            <Textarea
              id="free-connect-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={5}
              maxLength={2000}
              placeholder="Hi! I am considering this college for… I wanted to ask about…"
              required
            />
            <p className="mt-1 text-xs text-muted">{message.length}/2000 characters</p>
          </div>
          {mutation.isError && (
            <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
              {mutation.error instanceof Error ? mutation.error.message : 'Could not send your request. Please try again.'}
            </p>
          )}
          <div className="mt-4 flex flex-wrap justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
            <Button variant="outline" size="sm" onClick={onClose} disabled={mutation.isPending}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!message.trim() || mutation.isPending}>
              {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              Send free request
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Premium booking wizard
// ---------------------------------------------------------------------------

function PremiumBookingWizard({
  summary,
  mentor,
  onClose,
  onBooked,
}: {
  summary: CollegeConnectSummary
  mentor: ScMentor
  onClose: () => void
  onBooked: () => void
}) {
  const { user, getToken } = useAuth()
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [category, setCategory] = useState<ScCategory>('admission_process')
  const [query, setQuery] = useState('')
  const enabledModels = summary.pricing.filter((p) => p.enabled && p.price_paise !== null)
  const [model, setModel] = useState<ConsultationDurationModel>(
    enabledModels[0]?.duration_model ?? 'thirty_min',
  )
  const [minutes, setMinutes] = useState(30)
  const [subscriptionId, setSubscriptionId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [booking, setBooking] = useState<BookingResponse | null>(null)
  const [confirmed, setConfirmed] = useState<Consultation | null>(null)
  const [pendingVerify, setPendingVerify] = useState<RazorpaySuccessResponse | null>(null)
  const idempotencyKey = useRef(
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `sc-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )

  const subscriptions = useQuery({
    queryKey: ['sc-my-subscriptions'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] }
      return studentConnectApi.mySubscriptions(token)
    },
    enabled: !!user && summary.subscription_enabled,
  })
  const eligibleSubs = (subscriptions.data?.data ?? []).filter(
    (sub) =>
      sub.status === 'active' &&
      sub.minutes_remaining >= SUBSCRIPTION_MIN &&
      (!sub.college_id || sub.college_id === summary.college.id),
  )

  const priceFor = (m: ConsultationDurationModel): number | null => {
    if (m === 'subscription') return 0
    const row = summary.pricing.find((p) => p.duration_model === m)
    if (!row || row.price_paise === null) return null
    return m === 'per_minute' ? row.price_paise * minutes : row.price_paise
  }
  const durationMinutes =
    model === 'thirty_min' ? 30 : model === 'hourly' ? 60 : minutes
  const estimate = priceFor(model)
  const selectedSub = eligibleSubs.find((s2) => s2.id === subscriptionId) ?? eligibleSubs[0]

  const tokenOrThrow = async () => {
    const token = await getToken()
    if (!token) throw new ApiClientError('Please log in again to book a consultation.', 401)
    return token
  }

  async function createBooking() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const token = await tokenOrThrow()
      const res = await studentConnectApi.bookConsultation(
        token,
        {
          mentor_id: mentor.id,
          category,
          query: query.trim(),
          duration_model: model,
          duration_minutes: model === 'per_minute' || model === 'subscription' ? minutes : undefined,
          subscription_id: model === 'subscription' ? (selectedSub?.id ?? null) : null,
        },
        idempotencyKey.current,
      )
      setBooking(res)
      onBooked()
      if (!res.payment_required) {
        setConfirmed(res.consultation)
        setStep(3)
      }
    } catch (e) {
      setError(
        e instanceof ApiClientError && e.status === 503
          ? `${e.message} No payment was taken.`
          : e instanceof Error
            ? e.message
            : 'Could not create the booking. No payment was taken.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function payAndVerify(existingVerify?: RazorpaySuccessResponse) {
    if (!booking?.order || busy) return
    setBusy(true)
    setError(null)
    try {
      const token = await tokenOrThrow()
      const payment = existingVerify ?? (await openRazorpayCheckout(booking.order))
      setPendingVerify(payment)
      const verified = await studentConnectApi.verifyConsultationPayment(
        token,
        booking.consultation.id,
        payment,
      )
      if (!verified.consultation) {
        throw new Error('Payment verification did not return your booking. Check My Student Connect before paying again.')
      }
      setConfirmed(verified.consultation)
      setPendingVerify(null)
      setStep(3)
      onBooked()
    } catch (e) {
      setError(
        pendingVerify || existingVerify
          ? `Your payment may have gone through, but verification failed: ${e instanceof Error ? e.message : 'unknown error'} Do not pay again — retry verification, or check My Student Connect.`
          : e instanceof Error
            ? `${e.message} Your booking is saved as payment pending; you can retry payment without creating a duplicate.`
            : 'Payment was not completed. Your booking is saved as payment pending.',
      )
    } finally {
      setBusy(false)
    }
  }

  const stepLabel = step === 1 ? 'Step 1 of 2 — consultation details' : step === 2 ? 'Step 2 of 2 — review and pay' : 'Booking confirmed'

  return (
    <section className="card mt-6 border-royal/40 p-4 sm:p-5" aria-labelledby="premium-booking-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="eyebrow">{stepLabel}</p>
          <h2 id="premium-booking-title" className="section-title mt-0.5 break-words">
            Premium consultation with {mentor.full_name ?? 'verified student'}
          </h2>
          <p className="mt-1 flex items-start gap-1.5 text-sm text-slate-600">
            <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            Mentor must start within {summary.sla_hours} hour{summary.sla_hours === 1 ? '' : 's'} of
            confirmed payment.
          </p>
        </div>
        <Button variant="outline" size="sm" className="shrink-0" onClick={onClose} disabled={busy}>
          Close
        </Button>
      </div>

      {error && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {error}
        </p>
      )}

      {step === 1 && (
        <form
          className="mt-5 space-y-5"
          onSubmit={(e) => {
            e.preventDefault()
            setError(null)
            if (!query.trim()) return setError('Please write your question for the mentor.')
            if (model === 'subscription' && !selectedSub)
              return setError('Choose an active subscription, or pick a paid duration model.')
            if (model === 'subscription' && selectedSub && minutes > selectedSub.minutes_remaining)
              return setError(`You have ${selectedSub.minutes_remaining} subscription minutes left — choose ${selectedSub.minutes_remaining} or fewer.`)
            setStep(2)
          }}
        >
          <fieldset>
            <legend className="label">What do you want to discuss? *</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {SC_CATEGORIES.map((cat) => (
                <label
                  key={cat.value}
                  className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-sm sm:min-h-0 sm:py-2 ${
                    category === cat.value ? 'border-royal bg-navy-50 font-medium text-navy' : 'border-slate-300 bg-white text-slate-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="sc-category"
                    value={cat.value}
                    checked={category === cat.value}
                    onChange={() => setCategory(cat.value)}
                    className="h-4 w-4 shrink-0 accent-[#1E2A78]"
                  />
                  {cat.label}
                </label>
              ))}
            </div>
          </fieldset>

          <div>
            <label htmlFor="premium-query" className="label">Your question *</label>
            <Textarea
              id="premium-query"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              rows={4}
              maxLength={5000}
              placeholder="Describe what you need help with, so the mentor can prepare…"
              required
            />
            <p className="mt-1 text-xs text-muted">{query.length}/5000 characters. The mentor sees this before accepting.</p>
          </div>

          <fieldset>
            <legend className="label">Duration *</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {enabledModels.map((p) => (
                <label
                  key={p.duration_model}
                  className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-sm sm:min-h-0 sm:py-2 ${
                    model === p.duration_model ? 'border-royal bg-navy-50 font-medium text-navy' : 'border-slate-300 bg-white text-slate-700'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      type="radio"
                      name="sc-duration"
                      value={p.duration_model}
                      checked={model === p.duration_model}
                      onChange={() => setModel(p.duration_model)}
                      className="h-4 w-4 shrink-0 accent-[#1E2A78]"
                    />
                    {DURATION_MODEL_LABELS[p.duration_model]}
                  </span>
                  <span className="shrink-0 text-right">
                    {p.duration_model === 'per_minute'
                      ? `${formatPrice(p.price_paise)}/min`
                      : formatPrice(p.price_paise)}
                  </span>
                </label>
              ))}
              {summary.subscription_enabled && (
                <label
                  className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-sm sm:min-h-0 sm:py-2 ${
                    model === 'subscription' ? 'border-royal bg-navy-50 font-medium text-navy' : 'border-slate-300 bg-white text-slate-700'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      type="radio"
                      name="sc-duration"
                      value="subscription"
                      checked={model === 'subscription'}
                      onChange={() => setModel('subscription')}
                      className="h-4 w-4 shrink-0 accent-[#1E2A78]"
                    />
                    Subscription minutes
                  </span>
                  <span className="shrink-0 text-right">
                    {eligibleSubs.length > 0
                      ? `${eligibleSubs.reduce((n, s2) => n + s2.minutes_remaining, 0)} min left`
                      : 'No active plan'}
                  </span>
                </label>
              )}
            </div>
            {enabledModels.length === 0 && !summary.subscription_enabled && (
              <p className="text-sm text-danger" role="alert">
                No premium duration model is currently priced. Please use free connect instead.
              </p>
            )}
          </fieldset>

          {(model === 'per_minute' || model === 'subscription') && (
            <div>
              <label htmlFor="premium-minutes" className="label">
                Minutes ({model === 'per_minute' ? PER_MINUTE_MIN : SUBSCRIPTION_MIN}–
                {model === 'per_minute' ? PER_MINUTE_MAX : SUBSCRIPTION_MAX})
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  id="premium-minutes"
                  type="range"
                  min={model === 'per_minute' ? PER_MINUTE_MIN : SUBSCRIPTION_MIN}
                  max={model === 'per_minute' ? PER_MINUTE_MAX : SUBSCRIPTION_MAX}
                  step={5}
                  value={minutes}
                  onChange={(e) => setMinutes(Number(e.target.value))}
                  className="min-w-0 flex-1 basis-full accent-[#1E2A78] sm:min-w-48 sm:basis-auto"
                  aria-describedby="premium-minutes-value"
                />
                <Input
                  type="number"
                  className="w-24 shrink-0"
                  min={model === 'per_minute' ? PER_MINUTE_MIN : SUBSCRIPTION_MIN}
                  max={model === 'per_minute' ? PER_MINUTE_MAX : SUBSCRIPTION_MAX}
                  value={minutes}
                  onChange={(e) => setMinutes(Number(e.target.value))}
                  aria-label="Minutes"
                />
                <span id="premium-minutes-value" className="min-w-0 flex-1 text-sm text-slate-700 sm:flex-none">
                  {minutes} minutes
                  {model === 'per_minute' && estimate !== null ? ` · ${formatMoneyPaise(estimate)}` : ''}
                </span>
              </div>
            </div>
          )}

          {model === 'subscription' && (
            <div>
              {subscriptions.isPending ? (
                <p className="text-sm text-muted" aria-busy="true">Loading your subscriptions…</p>
              ) : eligibleSubs.length === 0 ? (
                <p className="text-sm text-slate-700">
                  You have no active subscription with minutes left for this college.{' '}
                  <Link to="/student-connect/my?section=subscriptions" className="font-medium text-royal hover:underline">
                    Buy a minute plan
                  </Link>{' '}
                  or choose a paid duration above.
                </p>
              ) : (
                <>
                  <label htmlFor="premium-subscription" className="label">Subscription to use</label>
                  <Select
                    id="premium-subscription"
                    value={selectedSub?.id ?? ''}
                    onChange={(e) => setSubscriptionId(e.target.value)}
                  >
                    {eligibleSubs.map((sub) => (
                      <option key={sub.id} value={sub.id}>
                        {sub.plan?.name ?? 'Subscription'} — {sub.minutes_remaining} of {sub.minutes_total} minutes left
                      </option>
                    ))}
                  </Select>
                </>
              )}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">Review booking</Button>
          </div>
        </form>
      )}

      {step === 2 && (
        <div className="mt-5">
          <dl className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-2 [&_dd]:break-words">
            <div><dt className="text-muted">Mentor</dt><dd className="font-medium text-ink">{mentor.full_name ?? 'Verified student'}</dd></div>
            <div><dt className="text-muted">College</dt><dd className="font-medium text-ink">{summary.college.name}</dd></div>
            <div><dt className="text-muted">Category</dt><dd className="font-medium text-ink">{categoryLabel(category)}</dd></div>
            <div>
              <dt className="text-muted">Duration</dt>
              <dd className="font-medium text-ink">{durationMinutes} minutes ({DURATION_MODEL_LABELS[model]})</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-muted">Your question</dt>
              <dd className="whitespace-pre-wrap break-words text-ink">{query.trim()}</dd>
            </div>
            <div>
              <dt className="text-muted">{booking?.order ? 'Amount to pay (server-confirmed)' : 'Estimated amount'}</dt>
              <dd className="text-lg font-bold text-ink">
                {model === 'subscription'
                  ? `${minutes} subscription minutes`
                  : booking?.order
                    ? formatMoneyPaise(booking.order.amount)
                    : estimate !== null
                      ? formatMoneyPaise(estimate)
                      : 'Confirmed by server before payment'}
              </dd>
              {!booking && model !== 'subscription' && (
                <p className="mt-0.5 text-xs text-muted">
                  Final price is set by the server (category pricing may apply) and shown on the
                  payment order before you pay.
                </p>
              )}
            </div>
            <div>
              <dt className="text-muted">Response deadline</dt>
              <dd className="font-medium text-ink">
                Within {summary.sla_hours} hour{summary.sla_hours === 1 ? '' : 's'} of confirmed payment
              </dd>
            </div>
          </dl>
          {(summary.cancellation_policy || summary.refund_policy) && (
            <div className="mt-3 space-y-1 text-xs leading-relaxed text-muted">
              {summary.cancellation_policy && <p><span className="font-medium">Cancellation:</span> {summary.cancellation_policy}</p>}
              {summary.refund_policy && <p><span className="font-medium">Refunds:</span> {summary.refund_policy}</p>}
            </div>
          )}
          {booking?.deduplicated && (
            <p className="mt-3 text-sm text-slate-700" role="status">
              This matches a booking you already started, so we reused it instead of creating a duplicate.
            </p>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
            {!booking && (
              <Button variant="outline" onClick={() => setStep(1)} disabled={busy}>
                Back
              </Button>
            )}
            {!booking ? (
              <Button onClick={() => void createBooking()} disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                {model === 'subscription' ? 'Confirm booking with minutes' : 'Create booking'}
              </Button>
            ) : booking.payment_required && booking.order ? (
              pendingVerify ? (
                <Button onClick={() => void payAndVerify(pendingVerify)} disabled={busy}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                  Retry payment verification
                </Button>
              ) : (
                <Button onClick={() => void payAndVerify()} disabled={busy}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                  Pay {formatMoneyPaise(booking.order.amount)} with Razorpay
                </Button>
              )
            ) : null}
          </div>
          {booking?.payment_required && (
            <p className="mt-2 break-words text-left text-xs text-muted sm:text-right">
              Booking {booking.consultation.booking_code} is saved as payment pending until Razorpay
              payment is verified by our server.
            </p>
          )}
        </div>
      )}

      {step === 3 && confirmed && (
        <div className="mt-5">
          <p className="flex items-start gap-2 text-sm leading-relaxed text-slate-700" role="status">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-green-600" aria-hidden />
            Your premium consultation is confirmed. The mentor has been notified and must start by the
            deadline below.
          </p>
          <dl className="mt-4 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-2 [&_dd]:break-words">
            <div><dt className="text-muted">Booking ID</dt><dd className="font-semibold text-ink">{confirmed.booking_code}</dd></div>
            <div>
              <dt className="text-muted">Status</dt>
              <dd><BookingStatusPill status={confirmed.status} /></dd>
            </div>
            <div><dt className="text-muted">College</dt><dd className="font-medium text-ink">{confirmed.college_name ?? summary.college.name}</dd></div>
            <div><dt className="text-muted">Mentor</dt><dd className="font-medium text-ink">{confirmed.mentor?.full_name ?? mentor.full_name}</dd></div>
            <div><dt className="text-muted">Category</dt><dd className="font-medium text-ink">{confirmed.category_label}</dd></div>
            <div><dt className="text-muted">Duration</dt><dd className="font-medium text-ink">{confirmed.duration_minutes} minutes</dd></div>
            <div>
              <dt className="text-muted">Amount paid</dt>
              <dd className="font-medium text-ink">
                {confirmed.subscription_id
                  ? `${confirmed.duration_minutes} subscription minutes`
                  : confirmed.price_paise > 0
                    ? formatMoneyPaise(confirmed.payment?.amount ?? confirmed.price_paise)
                    : 'No charge'}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Expected contact by</dt>
              <dd className="font-medium text-ink">{formatDateTime(confirmed.sla_deadline_at)}</dd>
            </div>
          </dl>
          {confirmed.sla_deadline_at && (
            <SlaCountdown
              deadline={confirmed.sla_deadline_at}
              secondsRemaining={confirmed.seconds_remaining}
              className="mt-3"
            />
          )}
          <div className="mt-5 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
            <MessageThreadLink conversationId={confirmed.conversation_id} label="Message your mentor" />
            <Link to="/student-connect/my" className="btn-primary">View my bookings</Link>
            <Button variant="outline" onClick={onClose}>Done</Button>
          </div>
          <Badge tone="outline" className="mt-4 max-w-full break-all">Keep your booking ID {confirmed.booking_code} for support</Badge>
        </div>
      )}
    </section>
  )
}
