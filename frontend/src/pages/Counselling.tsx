// /counselling — counselling tracker: one record per exam + year, with
// round tracking, allotment status, document verification and an
// ordered college/course preference list (up/down reorder).
// Deadlines come from the exam's published dates when the exam is known;
// otherwise the page says so honestly.
import { useMemo, useState } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { CATEGORY_OPTIONS, EXAM_OPTIONS, graduationYearOptions } from '../lib/options'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Loader2,
  Minus,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { apiAdmissions, type AllotmentStatus } from '../lib/apiAdmissions'
import { formatDate } from '../lib/calculators'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Input, Select } from '../components/ui/input'

const recordSchema = z.object({
  exam: z.string().trim().min(1, 'Enter the exam name, e.g. JEE Main.').max(100),
  rank: z.preprocess(
    (v) => (v === '' || v === undefined || v === null || Number.isNaN(Number(v)) ? undefined : Number(v)),
    z.number().int().positive().optional(),
  ),
  category: z.string().trim().max(100).optional(),
  year: z.preprocess(
    (v) => (v === '' || v === undefined || v === null || Number.isNaN(Number(v)) ? new Date().getFullYear() : Number(v)),
    z.number().int().min(2000).max(2100),
  ),
})

type RecordValues = z.infer<typeof recordSchema>

const ALLOTMENT_LABELS: Record<AllotmentStatus, string> = {
  none: 'No allotment yet',
  allotted: 'Allotted',
  accepted: 'Accepted',
  upgraded: 'Upgraded',
  withdrawn: 'Withdrawn',
}

const DOCUMENT_CHECKLIST = [
  'Class 10 marksheet & certificate',
  'Class 12 marksheet & certificate',
  'Entrance exam scorecard / admit card',
  'Category certificate (if applicable)',
  'Domicile certificate (if applicable)',
  'Photo ID (Aadhaar / PAN / passport)',
  'Passport-size photographs',
]

export function CounsellingPage() {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [prefCollegeSlug, setPrefCollegeSlug] = useState('')
  const [prefCourseId, setPrefCourseId] = useState('')
  const [prefError, setPrefError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const records = useQuery({
    queryKey: ['my-counselling'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view counselling records.', 401)
      return apiAdmissions.listCounselling(token, 1, 50)
    },
  })

  const selected = useMemo(
    () => records.data?.data.find((r) => r.id === selectedId) ?? records.data?.data[0] ?? null,
    [records.data, selectedId],
  )

  const preferences = useQuery({
    queryKey: ['counselling-preferences', selected?.id],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view preferences.', 401)
      return apiAdmissions.listPreferences(token, selected!.id)
    },
    enabled: !!selected,
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-counselling'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const prefCollege = useMemo(
    () => colleges.data?.data.find((c) => c.slug === prefCollegeSlug) ?? null,
    [colleges.data, prefCollegeSlug],
  )

  const prefCollegeDetail = useQuery({
    queryKey: ['college', prefCollegeSlug],
    queryFn: () => api.getCollege(prefCollegeSlug),
    enabled: !!prefCollege,
  })

  const exams = useQuery({
    queryKey: ['exams'],
    queryFn: () => api.listExams(),
    staleTime: 5 * 60_000,
  })

  const matchedExam = useMemo(() => {
    if (!selected || !exams.data) return null
    const needle = selected.exam.trim().toLowerCase()
    return exams.data.data.find((e) => e.name.trim().toLowerCase() === needle) ?? null
  }, [selected, exams.data])

  const examDetail = useQuery({
    queryKey: ['exam', matchedExam?.slug],
    queryFn: () => api.getExam(matchedExam!.slug),
    enabled: !!matchedExam,
  })

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<RecordValues>({
    resolver: zodResolver(recordSchema),
    defaultValues: { exam: '', rank: undefined, category: '', year: new Date().getFullYear() },
  })

  async function saveRecord(values: RecordValues) {
    setFormError(null)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to save a counselling record.', 401)
      const saved = await apiAdmissions.saveCounselling(token, {
        exam: values.exam,
        rank: values.rank ?? null,
        category: values.category || null,
        year: values.year,
      })
      setSelectedId(saved.id)
      reset({ exam: '', rank: undefined, category: '', year: new Date().getFullYear() })
      await queryClient.invalidateQueries({ queryKey: ['my-counselling'] })
    } catch (e) {
      setFormError(e instanceof ApiClientError ? e.message : 'Could not save the counselling record.')
    }
  }

  async function updateSelected(patch: { current_round?: number; allotment_status?: AllotmentStatus; document_verified?: boolean }) {
    if (!selected) return
    setActionError(null)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to update the record.', 401)
      await apiAdmissions.updateCounselling(token, selected.id, patch)
      await queryClient.invalidateQueries({ queryKey: ['my-counselling'] })
    } catch (e) {
      setActionError(e instanceof ApiClientError ? e.message : 'Could not update the record.')
    }
  }

  async function addPreference() {
    if (!selected || !prefCollege) return
    setPrefError(null)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to add a preference.', 401)
      await apiAdmissions.addPreference(token, selected.id, {
        college_id: prefCollege.id,
        course_id: prefCourseId || null,
      })
      setPrefCollegeSlug('')
      setPrefCourseId('')
      await queryClient.invalidateQueries({ queryKey: ['counselling-preferences', selected.id] })
    } catch (e) {
      setPrefError(e instanceof ApiClientError ? e.message : 'Could not add the preference.')
    }
  }

  async function movePreference(index: number, direction: -1 | 1) {
    if (!selected || !preferences.data) return
    const ids = preferences.data.data.map((p) => p.id)
    const target = index + direction
    if (target < 0 || target >= ids.length) return
    const next = [...ids]
    ;[next[index], next[target]] = [next[target], next[index]]
    setActionError(null)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to reorder preferences.', 401)
      await apiAdmissions.reorderPreferences(token, selected.id, next)
      await queryClient.invalidateQueries({ queryKey: ['counselling-preferences', selected.id] })
    } catch (e) {
      setActionError(e instanceof ApiClientError ? e.message : 'Could not reorder preferences.')
    }
  }

  async function deletePreference(prefId: string) {
    if (!selected) return
    setActionError(null)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to remove a preference.', 401)
      await apiAdmissions.deletePreference(token, selected.id, prefId)
      await queryClient.invalidateQueries({ queryKey: ['counselling-preferences', selected.id] })
    } catch (e) {
      setActionError(e instanceof ApiClientError ? e.message : 'Could not remove the preference.')
    }
  }

  return (
    <div className="container-x py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Counselling tracker</h1>
      <p className="mt-1 max-w-3xl text-muted">
        Track your rank, round, allotment and college preferences for each entrance exam — one record per
        exam and year.
      </p>

      <div className="mt-6 grid min-w-0 gap-6 lg:grid-cols-[380px_1fr]">
        {/* Left: records + new record form */}
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Add a counselling record" subtitle="Saving the same exam and year again updates your rank — it never resets your round." />
            <CardContent>
              <form onSubmit={handleSubmit(saveRecord)} className="grid gap-3">
                <div>
                  <label className="label" htmlFor="exam">Exam *</label>
                  <Controller name="exam" control={control} render={({ field }) => (
  <OptionSelect id="exam" value={field.value ?? ''} onChange={field.onChange} options={EXAM_OPTIONS} placeholder="Select exam" />
)} />
                  {errors.exam && <p className="mt-1 text-xs text-red-600">{errors.exam.message}</p>}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:gap-3">
                  <div>
                    <label className="label" htmlFor="rank">Rank</label>
                    <Input id="rank" type="number" min={1} step={1} {...register('rank')} placeholder="e.g. 1234" />
                    {errors.rank && <p className="mt-1 text-xs text-red-600">{errors.rank.message}</p>}
                  </div>
                  <div>
                    <label className="label" htmlFor="year">Year *</label>
                    <Controller name="year" control={control} render={({ field }) => (
                      <OptionSelect id="year" value={field.value ? String(field.value) : ''} onChange={(v) => field.onChange(v ? Number(v) : undefined)} options={graduationYearOptions()} placeholder="Select year" allowOther={false} />
                    )} />
                    {errors.year && <p className="mt-1 text-xs text-red-600">{errors.year.message}</p>}
                  </div>
                </div>
                <div>
                  <label className="label" htmlFor="category">Category</label>
                  <Controller name="category" control={control} render={({ field }) => (
  <OptionSelect id="category" value={field.value ?? ''} onChange={field.onChange} options={CATEGORY_OPTIONS} placeholder="Select category" />
)} />
                </div>
                {formError && (
                  <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{formError}</p>
                )}
                <Button type="submit" className="w-full sm:w-auto" disabled={isSubmitting}>
                  {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                  Save record
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader title="My records" />
            <CardContent>
              {records.isPending ? (
                <LoadingSkeleton lines={3} />
              ) : records.isError ? (
                <ErrorState error={records.error} onRetry={() => records.refetch()} title="Could not load records" />
              ) : records.data.data.length === 0 ? (
                <EmptyState
                  title="No counselling records yet"
                  description="Add your exam, rank and year above to start tracking."
                  icon={<ClipboardList className="h-6 w-6" aria-hidden />}
                />
              ) : (
                <ul className="space-y-2">
                  {records.data.data.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(r.id)}
                        className={`min-h-11 w-full rounded-lg border px-3 py-2.5 text-left transition sm:py-2 ${
                          selected?.id === r.id ? 'border-navy bg-navy-50' : 'border-slate-200 hover:border-navy'
                        }`}
                        aria-current={selected?.id === r.id}
                      >
                        <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                          <span className="min-w-0 break-words font-semibold text-ink">{r.exam} {r.year}</span>
                          <Badge tone={r.allotment_status === 'none' ? 'default' : 'green'} className="shrink-0">
                            {ALLOTMENT_LABELS[r.allotment_status]}
                          </Badge>
                        </span>
                        <span className="mt-0.5 block text-sm text-muted">
                          {r.rank ? `Rank ${r.rank.toLocaleString('en-IN')}` : 'Rank not entered'}
                          {r.category ? ` · ${r.category}` : ''} · Round {r.current_round}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right: selected record detail */}
        <div className="min-w-0 space-y-6">
          {actionError && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>
          )}
          {!selected ? (
            <EmptyState
              title="No record selected"
              description="Add a counselling record to track rounds, allotment and preferences."
              icon={<ClipboardList className="h-6 w-6" aria-hidden />}
            />
          ) : (
            <>
              <Card>
                <CardHeader
                  title={`${selected.exam} ${selected.year}`}
                  subtitle={
                    selected.rank
                      ? `Rank ${selected.rank.toLocaleString('en-IN')}${selected.category ? ` · ${selected.category}` : ''}`
                      : 'Rank not entered yet'
                  }
                />
                <CardContent className="grid gap-5 sm:grid-cols-3">
                  <div>
                    <p className="text-sm font-medium text-muted">Current round</p>
                    <div className="mt-2 flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-11 min-w-11 shrink-0 sm:min-h-8 sm:min-w-0"
                        aria-label="Previous round"
                        disabled={selected.current_round <= 1}
                        onClick={() => updateSelected({ current_round: selected.current_round - 1 })}
                      >
                        <Minus className="h-4 w-4" aria-hidden />
                      </Button>
                      <span className="min-w-[5.5rem] flex-1 text-center text-xl font-bold text-ink sm:flex-none">Round {selected.current_round}</span>
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-11 min-w-11 shrink-0 sm:min-h-8 sm:min-w-0"
                        aria-label="Next round"
                        onClick={() => updateSelected({ current_round: selected.current_round + 1 })}
                      >
                        <Plus className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-muted">Allotment status</p>
                    <Select
                      value={selected.allotment_status}
                      onChange={(e) => updateSelected({ allotment_status: e.target.value as AllotmentStatus })}
                      className="mt-2"
                      aria-label="Allotment status"
                    >
                      {(Object.keys(ALLOTMENT_LABELS) as AllotmentStatus[]).map((s) => (
                        <option key={s} value={s}>{ALLOTMENT_LABELS[s]}</option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-muted">Documents verified</p>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selected.document_verified}
                      onClick={() => updateSelected({ document_verified: !selected.document_verified })}
                      className={`mt-2 inline-flex min-h-11 items-center gap-2 rounded-full px-3 py-2 text-sm font-semibold transition sm:min-h-0 sm:py-1.5 ${
                        selected.document_verified ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      <ShieldCheck className="h-4 w-4" aria-hidden />
                      {selected.document_verified ? 'Verified' : 'Not verified'}
                    </button>
                  </div>
                </CardContent>
              </Card>

              {/* Preferences */}
              <Card>
                <CardHeader
                  title="College preferences"
                  subtitle="Your choices in order — 1 is your first preference. Use the arrows to reorder; the list is saved immediately."
                />
                <CardContent>
                  <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                    <div>
                      <label className="label" htmlFor="pref-college">College</label>
                      <Select
                        id="pref-college"
                        value={prefCollegeSlug}
                        onChange={(e) => { setPrefCollegeSlug(e.target.value); setPrefCourseId('') }}
                      >
                        <option value="">Select a college…</option>
                        {colleges.data?.data.map((c) => (
                          <option key={c.id} value={c.slug}>{c.name}</option>
                        ))}
                      </Select>
                    </div>
                    <div>
                      <label className="label" htmlFor="pref-course">Course (optional)</label>
                      <Select
                        id="pref-course"
                        value={prefCourseId}
                        onChange={(e) => setPrefCourseId(e.target.value)}
                        disabled={!prefCollegeDetail.data}
                      >
                        <option value="">Any course</option>
                        {(prefCollegeDetail.data?.courses ?? []).map((c) => (
                          <option key={c.course_id} value={c.course_id}>{c.course_name}</option>
                        ))}
                      </Select>
                    </div>
                    <Button className="w-full sm:w-auto" onClick={addPreference} disabled={!prefCollege}>
                      Add preference
                    </Button>
                  </div>
                  {prefError && (
                    <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{prefError}</p>
                  )}
                  <div className="mt-4">
                    {preferences.isPending ? (
                      <LoadingSkeleton lines={3} />
                    ) : preferences.isError ? (
                      <ErrorState error={preferences.error} onRetry={() => preferences.refetch()} title="Could not load preferences" />
                    ) : preferences.data.data.length === 0 ? (
                      <EmptyState
                        title="No preferences yet"
                        description="Add colleges above in the order you prefer them. The order matters — counselling allots your highest reachable preference first."
                      />
                    ) : (
                      <ol className="space-y-2">
                        {preferences.data.data.map((p, i) => (
                          <li key={p.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 px-2 py-2 sm:px-3">
                            <span className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy text-xs font-bold text-white">
                                {p.preference_order}
                              </span>
                              <span className="min-w-0">
                                <span className="block break-words text-sm font-semibold text-ink">{p.college_name ?? 'College'}</span>
                                {p.course_name && <span className="block break-words text-xs text-muted">{p.course_name}</span>}
                              </span>
                            </span>
                            <span className="flex shrink-0 items-center gap-0.5 sm:gap-1">
                              <Button variant="ghost" size="sm" className="min-h-10 min-w-10 px-2 sm:min-h-8 sm:min-w-0 sm:px-3" aria-label={`Move ${p.college_name ?? 'preference'} up`} disabled={i === 0} onClick={() => movePreference(i, -1)}>
                                <ArrowUp className="h-4 w-4" aria-hidden />
                              </Button>
                              <Button variant="ghost" size="sm" className="min-h-10 min-w-10 px-2 sm:min-h-8 sm:min-w-0 sm:px-3" aria-label={`Move ${p.college_name ?? 'preference'} down`} disabled={i === preferences.data.data.length - 1} onClick={() => movePreference(i, 1)}>
                                <ArrowDown className="h-4 w-4" aria-hidden />
                              </Button>
                              <Button variant="ghost" size="sm" className="min-h-10 min-w-10 px-2 sm:min-h-8 sm:min-w-0 sm:px-3" aria-label={`Remove ${p.college_name ?? 'preference'}`} onClick={() => deletePreference(p.id)}>
                                <Trash2 className="h-4 w-4 text-red-600" aria-hidden />
                              </Button>
                            </span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Document verification checklist */}
              <Card>
                <CardHeader
                  title="Document verification checklist"
                  subtitle="Keep these ready for verification. Tick the switch above once your documents are verified."
                />
                <CardContent>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {DOCUMENT_CHECKLIST.map((d) => (
                      <li key={d} className="flex items-start gap-2 text-sm text-ink">
                        {selected.document_verified ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden />
                        ) : (
                          <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                        )}
                        {d}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>

              {/* Deadlines */}
              <Card>
                <CardHeader title="Deadlines" subtitle={`Published dates for ${selected.exam}.`} />
                <CardContent>
                  {!matchedExam ? (
                    <p className="flex items-start gap-2 text-sm text-muted">
                      <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                      No published dates for “{selected.exam}” on College360. Check the exam&apos;s official
                      website for its schedule.
                    </p>
                  ) : examDetail.isPending ? (
                    <LoadingSkeleton lines={3} />
                  ) : examDetail.isError ? (
                    <ErrorState error={examDetail.error} onRetry={() => examDetail.refetch()} title="Could not load exam dates" />
                  ) : (examDetail.data.dates ?? []).length === 0 ? (
                    <p className="text-sm text-muted">No dates published for {matchedExam.name} yet.</p>
                  ) : (
                    <ul className="space-y-2">
                      {examDetail.data.dates!.map((d) => (
                        <li key={d.id} className="flex items-start gap-2 text-sm">
                          <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                          <span>
                            <span className="font-semibold text-ink">{d.event_name}</span>
                            {' — '}
                            <span className="text-muted">{formatDate(d.event_date)}</span>
                            {d.description && <span className="block text-muted">{d.description}</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <details className="mt-4 text-sm text-muted">
                    <summary className="min-h-10 cursor-pointer py-2 font-medium text-ink sm:min-h-0 sm:py-0">How rounds work</summary>
                    <p className="mt-2">
                      Each counselling round allots seats by rank and preference order. If you are allotted a
                      seat you can accept it, wait for an upgrade in the next round, or withdraw. Update the
                      round and allotment status above as each round completes.
                    </p>
                  </details>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>

      <p className="mt-6 flex items-start gap-2 text-xs text-muted">
        <ChevronUp className="h-4 w-4 shrink-0 text-royal" aria-hidden />
        Preference order is what counselling uses — put the college and course you want most at the top.
      </p>
    </div>
  )
}
