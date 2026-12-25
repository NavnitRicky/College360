// Shared Verified Student Connect widgets: verified badge, status pills,
// SLA countdown, mentor card, pricing lines, availability editor and a
// college picker. Built only on the existing design system.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  BadgeCheck,
  Clock,
  GraduationCap,
  Languages,
  MapPin,
  MessageSquare,
  Plus,
  Search,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react'
import { api } from '../lib/api'
import { humanizeStatus } from '../lib/labels'
import { formatPrice } from '../lib/apiMentoring'
import {
  AVAILABILITY_LABELS,
  DURATION_MODEL_LABELS,
  availabilityTone,
  bookingLabel,
  bookingTone,
  formatDateTime,
  freeRequestLabel,
  freeRequestTone,
  verificationLabel,
  verificationTone,
  type AvailabilitySlot,
  type AvailabilityStatus,
  type Consultation,
  type ResolvedPrice,
  type ScMentor,
} from '../lib/apiStudentConnect'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Input, Select } from './ui/input'
import { ProfileAvatar } from './ProfileAvatar'

export function VerifiedStudentBadge({ className = '' }: { className?: string }) {
  return (
    <Badge tone="green" className={className}>
      <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Verified Student
    </Badge>
  )
}

export function BookingStatusPill({ status }: { status: string | null | undefined }) {
  return <Badge tone={bookingTone(status)}>{bookingLabel(status)}</Badge>
}

export function VerificationStatusPill({ status }: { status: string | null | undefined }) {
  return <Badge tone={verificationTone(status)}>{verificationLabel(status)}</Badge>
}

export function FreeRequestStatusPill({ status }: { status: string | null | undefined }) {
  return <Badge tone={freeRequestTone(status)}>{freeRequestLabel(status)}</Badge>
}

export function AvailabilityPill({ status }: { status: string | null | undefined }) {
  const label =
    status === 'available' || status === 'busy' || status === 'offline'
      ? AVAILABILITY_LABELS[status]
      : 'Availability unknown'
  return (
    <Badge tone={availabilityTone(status)}>
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          status === 'available' ? 'bg-green-600' : status === 'busy' ? 'bg-amber-600' : 'bg-slate-400'
        }`}
        aria-hidden
      />
      {label}
    </Badge>
  )
}

function formatRemaining(ms: number): string {
  const totalSec = Math.floor(ms / 1000)
  const d = Math.floor(totalSec / 86400)
  const h = Math.floor((totalSec % 86400) / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m ${String(s).padStart(2, '0')}s`
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`
  return `${s}s`
}

/**
 * Live countdown to the server SLA deadline. Ticks every second; the
 * deadline itself always comes from the server (sla_deadline_at), and
 * seconds_remaining from the last fetch seeds the display so a skewed
 * client clock does not invent time.
 */
export function SlaCountdown({
  deadline,
  secondsRemaining,
  label = 'Mentor must start by',
  className = '',
}: {
  deadline: string | null | undefined
  secondsRemaining?: number | null
  label?: string
  className?: string
}) {
  const [now, setNow] = useState(() => Date.now())
  const seed = useRef<{ at: number; seconds: number } | null>(null)
  useEffect(() => {
    if (secondsRemaining !== null && secondsRemaining !== undefined) {
      seed.current = { at: Date.now(), seconds: secondsRemaining }
    }
  }, [secondsRemaining, deadline])
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])
  if (!deadline) return null
  const deadlineMs = Date.parse(deadline)
  if (Number.isNaN(deadlineMs)) return null
  let remainingMs = deadlineMs - now
  if (seed.current) {
    remainingMs = seed.current.seconds * 1000 - (now - seed.current.at)
  }
  const overdue = remainingMs <= 0
  return (
    <p
      className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm ${overdue ? 'font-medium text-danger' : 'text-slate-700'} ${className}`}
      aria-label={
        overdue
          ? `${label} ${formatDateTime(deadline)} — deadline passed`
          : `${label} ${formatDateTime(deadline)}, ${formatRemaining(remainingMs)} remaining`
      }
    >
      <Clock className="h-4 w-4 shrink-0" aria-hidden />
      <span>
        {label} <strong className="font-semibold">{formatDateTime(deadline)}</strong>
      </span>
      <span aria-hidden className={overdue ? '' : 'font-semibold text-royal'}>
        {overdue ? '· deadline passed' : `· ${formatRemaining(remainingMs)} left`}
      </span>
    </p>
  )
}

/** Enabled, priced duration models from the server pricing summary. */
export function pricingLines(pricing: ResolvedPrice[]): { model: string; text: string }[] {
  return pricing
    .filter((p) => p.enabled && p.price_paise !== null)
    .map((p) => ({
      model: p.duration_model,
      text:
        p.duration_model === 'per_minute'
          ? `${formatPrice(p.price_paise)}/min`
          : `${formatPrice(p.price_paise)} / ${p.duration_model === 'thirty_min' ? '30 min' : '60 min'}`,
    }))
}

export function MentorCard({
  mentor,
  pricing,
  premiumAvailable,
  freeEnabled,
  onFreeConnect,
  onPremiumBook,
  showCollege = false,
}: {
  mentor: ScMentor
  pricing?: ResolvedPrice[]
  premiumAvailable?: boolean
  freeEnabled?: boolean
  onFreeConnect?: (mentor: ScMentor) => void
  onPremiumBook?: (mentor: ScMentor) => void
  showCollege?: boolean
}) {
  const lines = pricing ? pricingLines(pricing) : []
  const canFree = freeEnabled !== false && mentor.free_connect_enabled
  const canPremium = premiumAvailable === true && mentor.premium_enabled
  return (
    <article className="card flex flex-col p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <ProfileAvatar
          profile={{ avatar_url: mentor.photo_url, full_name: mentor.full_name }}
          size="lg"
        />
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-base font-semibold text-slate-900">
            {mentor.full_name ?? 'Verified student'}
          </h3>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {mentor.verified && <VerifiedStudentBadge />}
            <AvailabilityPill status={mentor.availability_status} />
          </div>
          {mentor.rating_count > 0 ? (
            <p className="mt-1.5 flex items-center gap-1 text-sm text-slate-600">
              <Star className="h-4 w-4 fill-amber-400 text-amber-400" aria-hidden />
              {mentor.rating_avg.toFixed(1)} / 5 ({mentor.rating_count} review
              {mentor.rating_count === 1 ? '' : 's'})
            </p>
          ) : (
            <p className="mt-1.5 text-sm text-muted">No reviews yet</p>
          )}
        </div>
      </div>

      <dl className="mt-4 space-y-1.5 break-words text-sm text-slate-700">
        {showCollege && mentor.college_name && (
          <div className="flex gap-2">
            <dt className="sr-only">College</dt>
            <dd className="flex min-w-0 items-center gap-1.5 break-words">
              <GraduationCap className="h-4 w-4 shrink-0 text-muted" aria-hidden />
              {mentor.college_name}
            </dd>
          </div>
        )}
        <div className="flex gap-2">
          <dt className="sr-only">Course and branch</dt>
          <dd>
            {[mentor.course, mentor.branch].filter(Boolean).join(' · ') || 'Course not listed'}
            {mentor.specialization ? ` — ${mentor.specialization}` : ''}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="sr-only">Year</dt>
          <dd>
            {mentor.current_year ? `Year ${mentor.current_year}` : 'Year not listed'}
            {mentor.graduation_year ? ` · Graduating ${mentor.graduation_year}` : ''}
          </dd>
        </div>
        {mentor.languages.length > 0 && (
          <div className="flex gap-2">
            <dt className="sr-only">Languages</dt>
            <dd className="flex min-w-0 items-center gap-1.5 break-words">
              <Languages className="h-4 w-4 shrink-0 text-muted" aria-hidden />
              {mentor.languages.join(', ')}
            </dd>
          </div>
        )}
      </dl>

      {mentor.intro && <p className="mt-3 line-clamp-3 break-words text-sm leading-relaxed text-slate-600">{mentor.intro}</p>}

      {mentor.expertise.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Expertise">
          {mentor.expertise.slice(0, 6).map((e) => (
            <li key={e}>
              <Badge tone="outline">{e}</Badge>
            </li>
          ))}
        </ul>
      )}

      {lines.length > 0 && (
        <p className="mt-3 text-sm text-slate-700">
          <span className="font-medium">Premium:</span> {lines.map((l) => l.text).join(' · ')}
        </p>
      )}
      {!mentor.premium_enabled && (
        <p className="mt-3 text-sm text-muted">Not accepting premium consultations right now.</p>
      )}
      {!mentor.free_connect_enabled && (
        <p className="mt-1 text-sm text-muted">Not accepting free connect requests right now.</p>
      )}

      {(onFreeConnect || onPremiumBook) && (
        <div className="mt-4 flex flex-col gap-2 pt-1 sm:flex-row">
          {onFreeConnect && (
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              disabled={!canFree}
              title={canFree ? undefined : 'Free connect is not available for this mentor right now'}
              onClick={() => onFreeConnect(mentor)}
            >
              <MessageSquare className="h-4 w-4" aria-hidden /> Free connect
            </Button>
          )}
          {onPremiumBook && (
            <Button
              size="sm"
              className="flex-1"
              disabled={!canPremium}
              title={canPremium ? undefined : 'Premium booking is not available right now'}
              onClick={() => onPremiumBook(mentor)}
            >
              <Sparkles className="h-4 w-4" aria-hidden /> Book premium
            </Button>
          )}
        </div>
      )}
    </article>
  )
}

/** Compact consultation summary used by student, mentor and admin lists. */
export function ConsultationSummary({
  consultation,
  showStudent = false,
  children,
}: {
  consultation: Consultation
  showStudent?: boolean
  children?: ReactNode
}) {
  const c = consultation
  const awaiting = ['mentor_notified', 'confirmed', 'accepted', 'contact_pending'].includes(c.status)
  return (
    <article className="card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-base font-semibold text-slate-900">
            {c.category_label}{' '}
            <span className="font-normal text-muted">· {c.booking_code}</span>
          </h3>
          <p className="mt-0.5 text-sm text-slate-600">
            {c.mentor?.full_name ?? 'Verified student'}
            {c.college_name ? ` · ${c.college_name}` : ''} · {c.duration_minutes} min (
            {DURATION_MODEL_LABELS[c.duration_model] ?? c.duration_model})
          </p>
          {showStudent && c.student && (
            <p className="mt-0.5 text-sm text-slate-600">
              Student: {c.student.full_name ?? 'Student'}
              {[c.student.course, c.student.branch].filter(Boolean).length > 0
                ? ` · ${[c.student.course, c.student.branch].filter(Boolean).join(' · ')}`
                : ''}
              {c.student.academic_year ? ` · Year ${c.student.academic_year}` : ''}
            </p>
          )}
        </div>
        <BookingStatusPill status={c.status} />
      </div>
      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">{c.query}</p>
      <div className="mt-3 space-y-1 break-words text-sm text-slate-600">
        <p>
          Booked {formatDateTime(c.created_at)}
          {c.subscription_id
            ? ' · Paid with subscription minutes'
            : c.price_paise > 0
              ? ` · ${formatPrice(c.price_paise)}`
              : ' · No charge'}
          {c.payment ? ` · Payment ${humanizeStatus(c.payment.status)}` : ''}
        </p>
        {awaiting && c.sla_deadline_at && (
          <SlaCountdown deadline={c.sla_deadline_at} secondsRemaining={c.seconds_remaining} />
        )}
        {c.status === 'sla_breached' && (
          <p className="font-medium text-danger">
            The mentor did not start by the deadline
            {c.sla_deadline_at ? ` (${formatDateTime(c.sla_deadline_at)})` : ''}. Admin can reassign
            or refund this booking.
          </p>
        )}
        {c.cancel_reason && <p>Reason: {c.cancel_reason}</p>}
        {c.meeting_url && (
          <p>
            Meeting link:{' '}
            <a href={c.meeting_url} target="_blank" rel="noreferrer" className="font-medium text-royal hover:underline">
              Join consultation
            </a>
          </p>
        )}
      </div>
      {children}
    </article>
  )
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function AvailabilitySlotsList({ slots }: { slots: AvailabilitySlot[] }) {
  if (slots.length === 0) return <p className="text-sm text-muted">No weekly availability slots set.</p>
  return (
    <ul className="space-y-1 text-sm text-slate-700">
      {slots.map((s, i) => (
        <li key={`${s.day_of_week}-${s.start_time}-${i}`}>
          {DAY_NAMES[s.day_of_week] ?? `Day ${s.day_of_week}`}: {s.start_time.slice(0, 5)} –{' '}
          {s.end_time.slice(0, 5)}
        </li>
      ))}
    </ul>
  )
}

/** Weekly availability slot editor (replace-all save, server validates). */
export function AvailabilityEditor({
  initial,
  busy,
  onSave,
}: {
  initial: AvailabilitySlot[]
  busy?: boolean
  onSave: (slots: AvailabilitySlot[]) => void
}) {
  const [slots, setSlots] = useState<AvailabilitySlot[]>(initial)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setSlots(initial), [initial])

  const update = (i: number, patch: Partial<AvailabilitySlot>) =>
    setSlots((prev) => prev.map((s, j) => (j === i ? { ...s, ...patch } : s)))

  const save = () => {
    for (const s of slots) {
      if (!s.start_time || !s.end_time) return setError('Every slot needs a start and end time.')
      if (s.end_time <= s.start_time) return setError('Each slot must end after it starts.')
    }
    const keys = slots.map((s) => `${s.day_of_week}|${s.start_time}`)
    if (new Set(keys).size !== keys.length) return setError('Duplicate slot — remove one of the duplicates.')
    setError(null)
    onSave(slots.map((s) => ({ ...s, start_time: s.start_time.slice(0, 5), end_time: s.end_time.slice(0, 5) })))
  }

  return (
    <div>
      {slots.length === 0 && (
        <p className="text-sm text-muted">No slots yet. Add the weekly times you are usually available.</p>
      )}
      <ul className="space-y-2">
        {slots.map((s, i) => (
          <li key={i} className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1 basis-full sm:min-w-36 sm:basis-auto">
              <label htmlFor={`slot-day-${i}`} className="label">
                Day
              </label>
              <Select
                id={`slot-day-${i}`}
                value={s.day_of_week}
                onChange={(e) => update(i, { day_of_week: Number(e.target.value) })}
              >
                {DAY_NAMES.map((d, di) => (
                  <option key={d} value={di}>
                    {d}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-0 flex-1 sm:flex-none">
              <label htmlFor={`slot-start-${i}`} className="label">
                From
              </label>
              <Input
                id={`slot-start-${i}`}
                type="time"
                value={s.start_time.slice(0, 5)}
                onChange={(e) => update(i, { start_time: e.target.value })}
              />
            </div>
            <div className="min-w-0 flex-1 sm:flex-none">
              <label htmlFor={`slot-end-${i}`} className="label">
                To
              </label>
              <Input
                id={`slot-end-${i}`}
                type="time"
                value={s.end_time.slice(0, 5)}
                onChange={(e) => update(i, { end_time: e.target.value })}
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-danger hover:bg-red-50 sm:w-auto"
              aria-label={`Remove slot ${i + 1}`}
              onClick={() => setSlots((prev) => prev.filter((_, j) => j !== i))}
            >
              <Trash2 className="h-4 w-4" aria-hidden /> Remove
            </Button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="mt-2 text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
        <Button
          variant="outline"
          size="sm"
          disabled={slots.length >= 100}
          onClick={() => setSlots((prev) => [...prev, { day_of_week: 1, start_time: '17:00', end_time: '19:00' }])}
        >
          <Plus className="h-4 w-4" aria-hidden /> Add slot
        </Button>
        <Button size="sm" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save availability'}
        </Button>
      </div>
    </div>
  )
}

export interface PickedCollege {
  id: string
  name: string
  slug: string
  city?: string
  state?: string
}

/**
 * Search-and-pick a published college (existing college search API).
 * Used by mentor application, landing search and admin pricing filters.
 */
export function CollegePicker({
  value,
  onChange,
  label = 'College',
  allowClear = false,
  placeholder = 'Search colleges by name or city…',
}: {
  value: PickedCollege | null
  onChange: (college: PickedCollege | null) => void
  label?: string
  allowClear?: boolean
  placeholder?: string
}) {
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(q.trim()), 300)
    return () => window.clearTimeout(t)
  }, [q])
  const results = useQuery({
    queryKey: ['sc-college-picker', debounced],
    queryFn: () => api.listColleges({ q: debounced || undefined, limit: 10 }),
    enabled: open,
    staleTime: 60_000,
  })
  const listId = useMemo(() => `college-picker-${Math.random().toString(36).slice(2, 8)}`, [])
  return (
    <div className="relative">
      <label htmlFor={listId} className="label">
        {label}
      </label>
      {value ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
          <span className="flex min-w-0 flex-1 items-center gap-2 text-ink">
            <GraduationCap className="h-4 w-4 shrink-0 text-muted" aria-hidden />
            <span className="min-w-0 break-words">
              <strong className="font-medium">{value.name}</strong>
              {value.city || value.state ? (
                <span className="text-muted"> · {[value.city, value.state].filter(Boolean).join(', ')}</span>
              ) : null}
            </span>
          </span>
          <span className="flex shrink-0 flex-wrap gap-1">
            <Button variant="outline" size="sm" onClick={() => { onChange(null); setOpen(true) }}>
              Change
            </Button>
            {allowClear && (
              <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
                Clear
              </Button>
            )}
          </span>
        </div>
      ) : (
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              id={listId}
              className="pl-9"
              value={q}
              placeholder={placeholder}
              autoComplete="off"
              role="combobox"
              aria-expanded={open}
              aria-controls={`${listId}-list`}
              onChange={(e) => {
                setQ(e.target.value)
                setOpen(true)
              }}
              onFocus={() => setOpen(true)}
            />
          </div>
          {open && (
            <div
              id={`${listId}-list`}
              role="listbox"
              aria-label="College results"
              className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-slate-200 bg-white shadow-lift"
            >
              {results.isPending ? (
                <p className="px-3 py-2 text-sm text-muted" aria-busy="true">
                  Searching colleges…
                </p>
              ) : results.isError ? (
                <p className="px-3 py-2 text-sm text-danger" role="alert">
                  Could not search colleges. Check your connection and try again.
                </p>
              ) : results.data.data.length === 0 ? (
                <p className="px-3 py-2 text-sm text-muted">
                  No published colleges match “{debounced}”.
                </p>
              ) : (
                results.data.data.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected="false"
                    className="block min-h-11 w-full px-3 py-2.5 text-left text-sm hover:bg-slate-50 focus:bg-slate-50 focus:outline-none"
                    onClick={() => {
                      onChange({ id: c.id, name: c.name, slug: c.slug, city: c.city, state: c.state })
                      setOpen(false)
                      setQ('')
                    }}
                  >
                    <span className="break-words font-medium text-ink">{c.name}</span>
                    <span className="block text-xs text-muted">
                      {[c.city, c.state].filter(Boolean).join(', ')}
                    </span>
                  </button>
                ))
              )}
              <button
                type="button"
                className="block min-h-10 w-full border-t border-slate-100 px-3 py-2 text-left text-xs font-medium text-muted hover:bg-slate-50"
                onClick={() => setOpen(false)}
              >
                Close results
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function CollegeLocationLine({
  city,
  state,
}: {
  city?: string | null
  state?: string | null
}) {
  const text = [city, state].filter(Boolean).join(', ')
  if (!text) return null
  return (
    <span className="inline-flex items-center gap-1">
      <MapPin className="h-4 w-4" aria-hidden /> {text}
    </span>
  )
}

export function MessageThreadLink({
  conversationId,
  label = 'Open messages',
}: {
  conversationId: string | null | undefined
  label?: string
}) {
  if (!conversationId) return null
  return (
    <Link to={`/messages/${conversationId}`} className="btn-secondary w-full sm:w-auto">
      <MessageSquare className="h-4 w-4" aria-hidden /> {label}
    </Link>
  )
}

export type { AvailabilityStatus }
