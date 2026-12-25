// /mentor/availability — manage mentoring availability + prices (Phase 3).
// Also the "become a mentor" entry point: if the caller has no mentor
// profile yet, the page shows the sign-up form first (PUT /api/mentors/me).
// Weekly slots are replaced wholesale (PUT /api/mentors/me/availability);
// prices are edited in rupees here and stored as paise by the API.
import { useEffect, useState } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { BRANCH_OPTIONS, COURSE_OPTIONS } from '../lib/options'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { GraduationCap, Plus, Trash2, Wallet } from 'lucide-react'
import { api } from '../lib/api'
import {
  DAY_NAMES,
  mentoringApi,
  type AvailabilitySlotInput,
} from '../lib/apiMentoring'
import { ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Badge } from '../components/ui/badge'
import { Card, CardContent, CardHeader } from '../components/ui/card'

interface BecomeMentorValues {
  college_id: string
  course: string
  branch: string
  academic_year: string
  bio: string
  skills: string
  price_15: string
  price_30: string
  price_60: string
}

function BecomeMentorForm({ onDone }: { onDone: () => void }) {
  const { getToken } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const { control, register, handleSubmit } = useForm<BecomeMentorValues>({
    defaultValues: {
      college_id: '',
      course: '',
      branch: '',
      academic_year: '',
      bio: '',
      skills: '',
      price_15: '',
      price_30: '',
      price_60: '',
    },
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-filter'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const submit = handleSubmit(async (v) => {
    setError(null)
    setSubmitting(true)
    try {
      const token = await getToken()
      if (!token) throw new Error('Your session expired. Please sign in again.')
      const toPaise = (s: string): number | null => {
        const n = Number(s)
        return s.trim() === '' || Number.isNaN(n) ? null : Math.round(n * 100)
      }
      await mentoringApi.updateMyMentor(token, {
        college_id: v.college_id || null,
        course: v.course.trim() || null,
        branch: v.branch.trim() || null,
        academic_year: v.academic_year ? Number(v.academic_year) : null,
        bio: v.bio.trim() || null,
        skills: v.skills
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        price_15: toPaise(v.price_15),
        price_30: toPaise(v.price_30),
        price_60: toPaise(v.price_60),
      })
      onDone()
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not create your mentor profile.')
    } finally {
      setSubmitting(false)
    }
  })

  return (
    <Card>
      <CardHeader
        title="Become a mentor"
        subtitle="List yourself in the mentor directory. Students will be able to book 1:1 sessions with you — free, or at the prices you set. Only verified students or alumni can list as mentors; complete student verification from your profile first if you have not already."
      />
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="bm-college">
                College
              </label>
              <Controller
                name="college_id"
                control={control}
                render={({ field }) => (
                  <Select id="bm-college" value={field.value} onChange={(e) => field.onChange(e.target.value)}>
                    <option value="">Select your college</option>
                    {(colleges.data?.data ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                )}
              />
            </div>
            <div>
              <label className="label" htmlFor="bm-year">
                Academic year
              </label>
              <Controller
                name="academic_year"
                control={control}
                render={({ field }) => (
                  <Select id="bm-year" value={field.value} onChange={(e) => field.onChange(e.target.value)}>
                    <option value="">Select year</option>
                    {[1, 2, 3, 4, 5, 6].map((y) => (
                      <option key={y} value={y}>
                        Year {y}
                      </option>
                    ))}
                  </Select>
                )}
              />
            </div>
            <div>
              <label className="label" htmlFor="bm-course">
                Course
              </label>
              <Controller name="course" control={control} render={({ field }) => (
  <OptionSelect id="bm-course" value={field.value ?? ''} onChange={field.onChange} options={COURSE_OPTIONS} placeholder="Select course" />
)} />
            </div>
            <div>
              <label className="label" htmlFor="bm-branch">
                Branch
              </label>
              <Controller name="branch" control={control} render={({ field }) => (
  <OptionSelect id="bm-branch" value={field.value ?? ''} onChange={field.onChange} options={BRANCH_OPTIONS} placeholder="Select branch" />
)} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="bm-bio">
              About you
            </label>
            <Textarea
              id="bm-bio"
              placeholder="What can you help students with?"
              {...register('bio')}
            />
          </div>
          <div>
            <label className="label" htmlFor="bm-skills">
              Skills (comma separated)
            </label>
            <Input id="bm-skills" placeholder="React, DSA, Interview prep" {...register('skills')} />
          </div>
          <div>
            <span className="label">Session prices (₹, leave blank for free)</span>
            <div className="mt-1 grid grid-cols-3 gap-2 sm:gap-3">
              <Input type="number" min="0" step="1" placeholder="15 min" {...register('price_15')} aria-label="Price for 15 minutes in rupees" />
              <Input type="number" min="0" step="1" placeholder="30 min" {...register('price_30')} aria-label="Price for 30 minutes in rupees" />
              <Input type="number" min="0" step="1" placeholder="60 min" {...register('price_60')} aria-label="Price for 60 minutes in rupees" />
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <Button type="submit" className="w-full sm:w-auto" disabled={submitting}>
            <GraduationCap className="h-4 w-4" aria-hidden /> {submitting ? 'Creating…' : 'Become a mentor'}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}

export function AvailabilityManagerPage() {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [slots, setSlots] = useState<AvailabilitySlotInput[]>([])
  const [slotsDirty, setSlotsDirty] = useState(false)
  const [slotsError, setSlotsError] = useState<string | null>(null)
  const [savingSlots, setSavingSlots] = useState(false)
  const [price15, setPrice15] = useState('')
  const [price30, setPrice30] = useState('')
  const [price60, setPrice60] = useState('')
  const [pricesError, setPricesError] = useState<string | null>(null)
  const [savingPrices, setSavingPrices] = useState(false)
  const [pricesSaved, setPricesSaved] = useState(false)

  // My public mentor profile (also tells us whether I am a mentor yet).
  const myMentor = useQuery({
    queryKey: ['mentor', user?.id],
    queryFn: () => mentoringApi.getMentor(user!.id),
    enabled: Boolean(user?.id),
    retry: false,
  })

  const availability = useQuery({
    queryKey: ['my-availability'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please sign in.')
      return mentoringApi.getMyAvailability(token)
    },
    enabled: myMentor.data !== undefined,
    retry: false,
  })

  const earnings = useQuery({
    queryKey: ['my-earnings'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please sign in.')
      return mentoringApi.getMyEarnings(token)
    },
    enabled: myMentor.data !== undefined,
    retry: false,
  })

  useEffect(() => {
    if (availability.data) {
      setSlots(
        availability.data.data.map((s) => ({
          day_of_week: s.day_of_week,
          start_time: s.start_time.slice(0, 5),
          end_time: s.end_time.slice(0, 5),
        })),
      )
      setSlotsDirty(false)
    }
  }, [availability.data])

  useEffect(() => {
    const m = myMentor.data?.mentor
    if (m) {
      const toRupees = (p?: number | null) => (typeof p === 'number' && p > 0 ? String(p / 100) : '')
      setPrice15(toRupees(m.price_15))
      setPrice30(toRupees(m.price_30))
      setPrice60(toRupees(m.price_60))
    }
  }, [myMentor.data])

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ['mentor', user?.id] })
    queryClient.invalidateQueries({ queryKey: ['my-availability'] })
    queryClient.invalidateQueries({ queryKey: ['my-earnings'] })
    queryClient.invalidateQueries({ queryKey: ['mentors'] })
  }

  const updateSlot = (i: number, patch: Partial<AvailabilitySlotInput>) => {
    setSlots((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)))
    setSlotsDirty(true)
  }

  const saveSlots = async () => {
    setSlotsError(null)
    for (const s of slots) {
      if (s.end_time <= s.start_time) {
        setSlotsError('Each slot must end after it starts.')
        return
      }
    }
    const seen = new Set<string>()
    for (const s of slots) {
      const key = `${s.day_of_week}|${s.start_time}`
      if (seen.has(key)) {
        setSlotsError('Two slots share the same day and start time.')
        return
      }
      seen.add(key)
    }
    setSavingSlots(true)
    try {
      const token = await getToken()
      if (!token) throw new Error('Your session expired. Please sign in again.')
      await mentoringApi.updateMyAvailability(token, slots)
      setSlotsDirty(false)
      await refreshAll()
    } catch (err) {
      setSlotsError(err instanceof ApiClientError ? err.message : 'Could not save availability.')
    } finally {
      setSavingSlots(false)
    }
  }

  const savePrices = async () => {
    setPricesError(null)
    setPricesSaved(false)
    const toPaise = (s: string): number | null => {
      const n = Number(s)
      return s.trim() === '' || Number.isNaN(n) || n < 0 ? null : Math.round(n * 100)
    }
    setSavingPrices(true)
    try {
      const token = await getToken()
      if (!token) throw new Error('Your session expired. Please sign in again.')
      await mentoringApi.updateMyMentor(token, {
        price_15: toPaise(price15),
        price_30: toPaise(price30),
        price_60: toPaise(price60),
      })
      setPricesSaved(true)
      await refreshAll()
    } catch (err) {
      setPricesError(err instanceof ApiClientError ? err.message : 'Could not save prices.')
    } finally {
      setSavingPrices(false)
    }
  }

  if (myMentor.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }

  if (myMentor.isError || !myMentor.data) {
    return (
      <div className="container-x py-8">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Mentor settings</h1>
        <p className="mt-1 text-slate-600">Set your weekly availability and session prices.</p>
        <div className="mt-6">
          <BecomeMentorForm onDone={refreshAll} />
        </div>
      </div>
    )
  }

  const mentor = myMentor.data.mentor

  return (
    <div className="container-x py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Mentor settings</h1>
          <p className="mt-1 text-slate-600">
            Your weekly slots and prices, as students see them on{' '}
            <Link to={`/mentors/${mentor.user_id}`} className="font-medium text-royal hover:underline">
              your mentor profile
            </Link>
            .
          </p>
        </div>
        <Link to="/sessions" className="w-full sm:w-auto">
          <Button variant="outline" className="w-full sm:w-auto">My sessions</Button>
        </Link>
      </div>

      {earnings.data && (
        <Card className="mt-6">
          <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <span className="flex min-w-0 flex-1 basis-52 items-center gap-2 text-sm text-muted">
              <Wallet className="h-4 w-4 shrink-0" aria-hidden />
              Earnings from completed sessions
            </span>
            <span className="text-xl font-extrabold text-ink">₹{earnings.data.total_rupees.toLocaleString('en-IN')}</span>
            <Badge tone="green">
              {earnings.data.paid_sessions} paid · {earnings.data.completed_sessions} completed
            </Badge>
          </CardContent>
        </Card>
      )}

      <div className="mt-6 grid min-w-0 gap-6 lg:grid-cols-[1fr_360px]">
        <Card className="min-w-0">
          <CardHeader title="Weekly availability" subtitle="Recurring slots. Saving replaces your whole week." />
          <CardContent>
            {availability.isPending && <LoadingSkeleton lines={4} />}
            {availability.isError && (
              <ErrorState error={availability.error} onRetry={() => availability.refetch()} />
            )}
            {availability.data && (
              <div className="space-y-3">
                {slots.length === 0 && (
                  <EmptyState
                    title="No slots yet"
                    description="Add at least one weekly slot so students can book you."
                  />
                )}
                {slots.map((slot, i) => (
                  <div key={i} className="grid grid-cols-[1fr_110px_110px_auto] items-center gap-2 max-sm:grid-cols-2">
                    <Select
                      value={String(slot.day_of_week)}
                      onChange={(e) => updateSlot(i, { day_of_week: Number(e.target.value) })}
                      aria-label={`Day for slot ${i + 1}`}
                    >
                      {DAY_NAMES.map((d, idx) => (
                        <option key={d} value={idx}>
                          {d}
                        </option>
                      ))}
                    </Select>
                    <Input
                      type="time"
                      value={slot.start_time}
                      onChange={(e) => updateSlot(i, { start_time: e.target.value })}
                      aria-label={`Start time for slot ${i + 1}`}
                    />
                    <Input
                      type="time"
                      value={slot.end_time}
                      onChange={(e) => updateSlot(i, { end_time: e.target.value })}
                      aria-label={`End time for slot ${i + 1}`}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-11 min-w-11 justify-self-end sm:min-h-8 sm:min-w-0"
                      onClick={() => {
                        setSlots((prev) => prev.filter((_, idx) => idx !== i))
                        setSlotsDirty(true)
                      }}
                      aria-label={`Remove slot ${i + 1}`}
                    >
                      <Trash2 className="h-4 w-4 text-danger" aria-hidden />
                    </Button>
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-10 sm:min-h-8 flex-1 sm:flex-none"
                    onClick={() => {
                      setSlots((prev) => [...prev, { day_of_week: 1, start_time: '10:00', end_time: '11:00' }])
                      setSlotsDirty(true)
                    }}
                  >
                    <Plus className="h-4 w-4" aria-hidden /> Add slot
                  </Button>
                  <Button size="sm" className="min-h-10 sm:min-h-8 flex-1 sm:flex-none" disabled={!slotsDirty || savingSlots} onClick={saveSlots}>
                    {savingSlots ? 'Saving…' : 'Save availability'}
                  </Button>
                </div>
                {slotsError && (
                  <p role="alert" className="text-sm text-danger">
                    {slotsError}
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader title="Session prices" subtitle="In rupees. Leave a price blank to offer that duration for free." />
          <CardContent>
            <div className="space-y-3">
              <div>
                <label className="label" htmlFor="price-15">
                  15 minutes (₹)
                </label>
                <Input
                  id="price-15"
                  type="number"
                  min="0"
                  step="1"
                  value={price15}
                  onChange={(e) => setPrice15(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="price-30">
                  30 minutes (₹)
                </label>
                <Input
                  id="price-30"
                  type="number"
                  min="0"
                  step="1"
                  value={price30}
                  onChange={(e) => setPrice30(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="price-60">
                  60 minutes (₹)
                </label>
                <Input
                  id="price-60"
                  type="number"
                  min="0"
                  step="1"
                  value={price60}
                  onChange={(e) => setPrice60(e.target.value)}
                />
              </div>
              {pricesError && (
                <p role="alert" className="text-sm text-danger">
                  {pricesError}
                </p>
              )}
              {pricesSaved && <p className="text-sm text-green-700">Prices saved.</p>}
              <Button size="sm" className="min-h-10 sm:min-h-8 w-full sm:w-auto" disabled={savingPrices} onClick={savePrices}>
                {savingPrices ? 'Saving…' : 'Save prices'}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
