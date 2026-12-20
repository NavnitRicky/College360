// /mentors/:userId — mentor profile (Phase 3 — Mentoring).
// Profile, weekly availability, session reviews, and the booking form
// (duration picker 15/30/60 + date/time). Paid bookings go through
// Razorpay Checkout: create-order -> Checkout -> /payments/verify.
// The booking is only treated as paid when /verify answers
// { verified: true }; a verify failure shows an honest error and never
// marks anything paid. When Razorpay is not configured, the page says
// so instead of pretending payment works.
import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, CalendarClock, CheckCircle2, Clock, Star, Video } from 'lucide-react'
import {
  DAY_NAMES,
  formatPrice,
  mentoringApi,
  openRazorpayCheckout,
  priceForDuration,
} from '../lib/apiMentoring'
import { ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Badge } from '../components/ui/badge'
import { Card, CardContent, CardHeader } from '../components/ui/card'

const DURATIONS = [15, 30, 60] as const

type BookingPhase = 'idle' | 'booking' | 'paying' | 'verifying' | 'done'

export function MentorProfilePage() {
  const { userId } = useParams<{ userId: string }>()
  const { user, getToken } = useAuth()
  const navigate = useNavigate()

  const [duration, setDuration] = useState<(typeof DURATIONS)[number]>(30)
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  const [phase, setPhase] = useState<BookingPhase>('idle')
  const [formError, setFormError] = useState<string | null>(null)
  const [paymentsConfigured, setPaymentsConfigured] = useState(true)

  const mentorQuery = useQuery({
    queryKey: ['mentor', userId],
    queryFn: () => mentoringApi.getMentor(userId ?? ''),
    enabled: Boolean(userId),
  })

  const mentor = mentorQuery.data?.mentor
  const price = mentor ? priceForDuration(mentor, duration) : 0
  const isOwnProfile = Boolean(user && mentor && user.id === mentor.user_id)

  const availabilityByDay = useMemo(() => {
    const groups = new Map<number, { start_time: string; end_time: string }[]>()
    for (const slot of mentorQuery.data?.availability ?? []) {
      const list = groups.get(slot.day_of_week) ?? []
      list.push({ start_time: slot.start_time, end_time: slot.end_time })
      groups.set(slot.day_of_week, list)
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0])
  }, [mentorQuery.data?.availability])

  const today = new Date().toISOString().slice(0, 10)

  const book = async () => {
    setFormError(null)
    if (!user) {
      navigate('/login')
      return
    }
    if (!mentor || !userId) return
    if (!date || !time) {
      setFormError('Pick a date and a time for the session.')
      return
    }
    const scheduled = new Date(`${date}T${time}:00`)
    if (Number.isNaN(scheduled.getTime()) || scheduled.getTime() <= Date.now()) {
      setFormError('Pick a date and time in the future.')
      return
    }
    const token = await getToken()
    if (!token) {
      setFormError('Your session expired. Please sign in again.')
      return
    }
    setPhase('booking')
    try {
      const booking = await mentoringApi.bookSession(token, userId, {
        duration_min: duration,
        scheduled_at: scheduled.toISOString(),
      })
      if (!booking.payment_required) {
        setPhase('done')
        navigate('/sessions')
        return
      }
      // Paid booking: create the order, then Checkout, then verify.
      let order
      try {
        order = await mentoringApi.createOrder(token, booking.id)
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 503) {
          setPaymentsConfigured(false)
          setFormError(
            'Payments are not configured yet, so this paid session cannot be booked right now. ' +
              'Your booking request was saved as pending — please try again once payments are set up.',
          )
          setPhase('idle')
          return
        }
        throw err
      }
      setPhase('paying')
      const checkoutResult = await openRazorpayCheckout(order)
      setPhase('verifying')
      const verified = await mentoringApi.verifyPayment(token, checkoutResult)
      if (!verified.verified) {
        throw new Error('The payment could not be verified. No money was marked as paid — please try again.')
      }
      setPhase('done')
      navigate('/sessions')
    } catch (err) {
      setPhase('idle')
      if (err instanceof ApiClientError) {
        setFormError(err.message)
      } else if (err instanceof Error) {
        setFormError(err.message)
      } else {
        setFormError('Booking failed. Please try again.')
      }
    }
  }

  if (mentorQuery.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={8} />
      </div>
    )
  }

  if (mentorQuery.isError || !mentor) {
    return (
      <div className="container-x py-8">
        <ErrorState
          error={mentorQuery.error}
          title="Mentor not found"
          onRetry={() => mentorQuery.refetch()}
        />
      </div>
    )
  }

  const name = mentor.profile.full_name ?? 'Mentor'
  const reviews = mentorQuery.data.reviews

  return (
    <div className="container-x py-8">
      <Link to="/mentors" className="text-sm font-medium text-royal hover:underline">
        ← Back to mentors
      </Link>

      <div className="mt-4 grid min-w-0 gap-6 lg:grid-cols-[1fr_360px]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardContent className="flex flex-wrap items-start gap-3 sm:gap-4">
              <ProfileAvatar profile={mentor.profile} size="lg" />
              <div className="min-w-0 flex-1 basis-52">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="min-w-0 break-words text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">{name}</h1>
                  {mentor.verified && (
                    <Badge tone="green">
                      <BadgeCheck className="h-3 w-3" aria-hidden /> Verified mentor
                    </Badge>
                  )}
                </div>
                <p className="mt-1 break-words text-muted">
                  {[mentor.course, mentor.branch].filter(Boolean).join(' · ')}
                  {mentor.college_name ? ` · ${mentor.college_name}` : ''}
                  {mentor.graduation_year ? ` · Class of ${mentor.graduation_year}` : ''}
                </p>
                {mentor.rating_avg !== null && mentor.rating_avg !== undefined ? (
                  <p className="mt-1 flex items-center gap-1 text-sm font-medium text-ink">
                    <Star className="h-4 w-4 text-amber-500" aria-hidden />
                    {mentor.rating_avg.toFixed(1)} · {mentor.rating_count} review
                    {mentor.rating_count === 1 ? '' : 's'}
                  </p>
                ) : (
                  <p className="mt-1 text-sm text-muted">No session reviews yet</p>
                )}
                {mentor.bio && <p className="mt-3 break-words text-ink">{mentor.bio}</p>}
                {mentor.skills.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {mentor.skills.map((s) => (
                      <Badge key={s} tone="blue">
                        {s}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader title="Weekly availability" subtitle="Recurring slots — pick a matching date and time when booking." />
            <CardContent>
              {availabilityByDay.length === 0 ? (
                <p className="text-sm text-muted">This mentor has not set weekly availability yet.</p>
              ) : (
                <ul className="space-y-2">
                  {availabilityByDay.map(([day, slots]) => (
                    <li key={day} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="w-24 shrink-0 font-medium text-ink sm:w-28">{DAY_NAMES[day]}</span>
                      {slots.map((s) => (
                        <Badge key={`${s.start_time}-${s.end_time}`} tone="outline">
                          <Clock className="h-3 w-3" aria-hidden /> {s.start_time.slice(0, 5)} –{' '}
                          {s.end_time.slice(0, 5)}
                        </Badge>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader title="Session reviews" subtitle="Reviews from students who completed a session." />
            <CardContent>
              {reviews.length === 0 ? (
                <p className="text-sm text-muted">No session reviews yet.</p>
              ) : (
                <ul className="space-y-4">
                  {reviews.map((r) => (
                    <li key={r.id} className="border-b border-slate-100 pb-4 last:border-0 last:pb-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="flex shrink-0 items-center gap-0.5 text-sm font-semibold text-ink">
                          <Star className="h-4 w-4 text-amber-500" aria-hidden /> {r.rating} / 5
                        </span>
                        <span className="min-w-0 break-words text-sm text-muted">
                          {r.reviewer?.full_name ?? 'A student'}
                        </span>
                      </div>
                      {r.body && <p className="mt-1 break-words text-sm text-ink">{r.body}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0">
          <Card>
            <CardHeader
              title="Book a session"
              subtitle={
                isOwnProfile
                  ? 'This is your own mentor profile — you cannot book yourself.'
                  : 'Choose a duration, date and time. The mentor confirms before the session is final.'
              }
            />
            <CardContent>
              {isOwnProfile ? (
                <EmptyState
                  title="This is your profile"
                  description="Manage your slots and prices from your availability page."
                  action={
                    <Link to="/mentor/availability">
                      <Button size="sm">Manage availability</Button>
                    </Link>
                  }
                />
              ) : (
                <div className="space-y-4">
                  <div>
                    <label className="label" id="duration-label">
                      Duration
                    </label>
                    <div className="mt-1 flex flex-wrap gap-2" role="group" aria-labelledby="duration-label">
                      {DURATIONS.map((d) => (
                        <Button
                          key={d}
                          variant={duration === d ? 'primary' : 'outline'}
                          size="sm"
                          className="min-h-11 min-w-0 flex-1 px-1.5 sm:min-h-8 sm:flex-none sm:px-3"
                          onClick={() => setDuration(d)}
                          aria-pressed={duration === d}
                        >
                          {d} min · {formatPrice(priceForDuration(mentor, d))}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <div className="grid gap-3 min-[480px]:grid-cols-2">
                    <div>
                      <label className="label" htmlFor="session-date">
                        Date
                      </label>
                      <Input
                        id="session-date"
                        type="date"
                        min={today}
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="label" htmlFor="session-time">
                        Time
                      </label>
                      <Input
                        id="session-time"
                        type="time"
                        value={time}
                        onChange={(e) => setTime(e.target.value)}
                      />
                    </div>
                  </div>
                  <p className="flex items-start gap-2 text-sm text-muted">
                    <Video className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    Sessions run on a video call — the mentor shares the meeting link once they accept.
                  </p>
                  {formError && (
                    <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-danger">
                      {formError}
                    </p>
                  )}
                  {!paymentsConfigured && price > 0 && (
                    <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                      Payments are not configured yet, so paid sessions cannot be completed right now. Free
                      sessions can still be booked.
                    </p>
                  )}
                  <Button
                    className="w-full"
                    disabled={phase !== 'idle' || !user}
                    onClick={book}
                  >
                    <CalendarClock className="h-4 w-4" aria-hidden />
                    {phase === 'booking'
                      ? 'Creating booking…'
                      : phase === 'paying'
                        ? 'Waiting for payment…'
                        : phase === 'verifying'
                          ? 'Verifying payment…'
                          : price > 0
                            ? `Book & pay ${formatPrice(price)}`
                            : 'Book free session'}
                  </Button>
                  {!user && (
                    <p className="text-center text-sm text-muted">
                      <Link to="/login" className="font-medium text-royal hover:underline">
                        Sign in
                      </Link>{' '}
                      to book a session.
                    </p>
                  )}
                  {phase === 'done' && (
                    <p className="flex items-start gap-2 text-sm text-green-700">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> Booking created — see your sessions.
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}
