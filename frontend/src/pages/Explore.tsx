import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkCheck, Eye, MapPin, Scale, Search, SlidersHorizontal, X } from 'lucide-react'
import { api, type ListCollegesParams } from '../lib/api'
import { COLLEGE_STREAMS, streamLabel } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { getRecentlyViewed } from '../lib/recentlyViewed'
import { COMPARE_MAX, COMPARE_MIN, clearCompareIds, getCompareIds, toggleCompareId } from '../lib/compare'
import { CollegeCard } from '../components/CollegeCard'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { CollegeCardSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { FilterPanel, countActiveFilters, type FilterValues } from '../components/FilterPanel'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'
import { Dialog } from '../components/ui/dialog'

const PAGE_SIZE = 12

const FILTER_KEYS: (keyof FilterValues)[] = [
  'type', 'state', 'city', 'district', 'university', 'affiliation', 'stream',
  'course', 'specialization', 'exam', 'min_fee', 'max_fee', 'nirf', 'naac',
]
const BOOL_KEYS: (keyof FilterValues)[] = ['ugc', 'aicte', 'hostel', 'placement']

function filtersFromParams(params: URLSearchParams): FilterValues {
  const f = {} as FilterValues
  for (const k of FILTER_KEYS) (f[k] as string) = params.get(k) ?? ''
  for (const k of BOOL_KEYS) (f[k] as boolean) = params.get(k) === 'true'
  return f
}

/**
 * Premium college discovery. All search/filter/sort/page state lives in the
 * URL search params, so results are shareable and Back works; the query is
 * GET /api/colleges with the full Discovery filter contract.
 */
export function ExplorePage() {
  const [params, setParams] = useSearchParams()
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const resultsRef = useRef<HTMLDivElement>(null)

  const [showFilters, setShowFilters] = useState(false)
  const [loginPrompt, setLoginPrompt] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [compareIds, setCompareIds] = useState<string[]>(() => getCompareIds())
  const [savingId, setSavingId] = useState<string | null>(null)
  const [recent] = useState(getRecentlyViewed())

  const q = params.get('q') ?? ''
  const sort = params.get('sort') ?? ''
  const page = Math.max(1, Number(params.get('page')) || 1)
  const filters = useMemo(() => filtersFromParams(params), [params])
  const activeCount = countActiveFilters(filters)

  // Hero search drafts, re-synced when the URL changes underneath us.
  const [draftQ, setDraftQ] = useState(q)
  const [draftCity, setDraftCity] = useState(filters.city)
  useEffect(() => setDraftQ(q), [q])
  useEffect(() => setDraftCity(filters.city), [filters.city])

  /** Merge changes into the URL (null/''/false removes the param). */
  const update = (changes: Record<string, string | boolean | null>, resetPage = true) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '' || v === false) next.delete(k)
      else next.set(k, String(v))
    }
    if (resetPage) next.delete('page')
    setParams(next)
  }

  const onFiltersChange = (f: FilterValues) => {
    const changes: Record<string, string | boolean | null> = {}
    for (const k of [...FILTER_KEYS, ...BOOL_KEYS]) changes[k] = f[k] as string | boolean
    update(changes)
  }

  const clearAll = () => setParams({})

  const onSearch = (e: FormEvent) => {
    e.preventDefault()
    update({ q: draftQ.trim(), city: draftCity.trim() })
  }

  const apiFilters: ListCollegesParams = useMemo(
    () => ({
      q: q || undefined,
      state: filters.state || undefined,
      city: filters.city || undefined,
      district: filters.district || undefined,
      university: filters.university || undefined,
      affiliation: filters.affiliation || undefined,
      course: filters.course || undefined,
      specialization: filters.specialization || undefined,
      type: filters.type || undefined,
      exam: filters.exam || undefined,
      stream: filters.stream || undefined,
      naac: filters.naac || undefined,
      nirf: filters.nirf || undefined,
      ugc: filters.ugc || undefined,
      aicte: filters.aicte || undefined,
      min_fee: filters.min_fee ? Number(filters.min_fee) : undefined,
      max_fee: filters.max_fee ? Number(filters.max_fee) : undefined,
      hostel: filters.hostel || undefined,
      placement: filters.placement || undefined,
      sort: sort || undefined,
      page,
      limit: PAGE_SIZE,
    }),
    [q, filters, sort, page],
  )

  const colleges = useQuery({
    queryKey: ['colleges', apiFilters],
    queryFn: () => api.listColleges(apiFilters),
    placeholderData: keepPreviousData,
  })

  const saved = useQuery({
    queryKey: ['saved'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] as never[] }
      return api.listSaved(token)
    },
    enabled: !!user,
  })
  const savedIds = useMemo(() => new Set((saved.data?.data ?? []).map((c) => c.id)), [saved.data])

  const toggleSave = async (college: { id: string; name: string }) => {
    if (!user) {
      setLoginPrompt(true)
      return
    }
    const token = await getToken()
    if (!token) {
      setLoginPrompt(true)
      return
    }
    setSavingId(college.id)
    setNote(null)
    try {
      if (savedIds.has(college.id)) await api.unsaveCollege(token, college.id)
      else await api.saveCollege(token, college.id)
      await queryClient.invalidateQueries({ queryKey: ['saved'] })
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Could not update your saved list. Please try again.')
    } finally {
      setSavingId(null)
    }
  }

  const toggleCompare = (college: { id: string }) => {
    const next = toggleCompareId(college.id)
    if (next === null) {
      setNote(`You can compare up to ${COMPARE_MAX} colleges. Remove one to add another.`)
    } else {
      setCompareIds(next)
      setNote(null)
    }
  }

  // Mobile filter drawer: Escape closes, body scroll locks while open.
  useEffect(() => {
    if (!showFilters) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowFilters(false)
    }
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  }, [showFilters])

  const chips: { key: string; label: string; clear: () => void }[] = []
  if (q) chips.push({ key: 'q', label: `“${q}”`, clear: () => update({ q: null }) })
  const chipLabels: [keyof FilterValues, (v: string) => string][] = [
    ['state', (v) => v],
    ['city', (v) => `City: ${v}`],
    ['district', (v) => `District: ${v}`],
    ['type', (v) => (v === 'government' ? 'Government' : v[0].toUpperCase() + v.slice(1))],
    ['stream', (v) => streamLabel(v)],
    ['university', (v) => `University: ${v}`],
    ['affiliation', (v) => `Affiliation: ${v}`],
    ['course', (v) => v],
    ['specialization', (v) => `Specialization: ${v}`],
    ['exam', (v) => `Exam: ${v}`],
    ['naac', (v) => `NAAC ${v}`],
    ['nirf', (v) => `NIRF top ${v}`],
    ['min_fee', (v) => `Fees ≥ ₹${Number(v).toLocaleString('en-IN')}`],
    ['max_fee', (v) => `Fees ≤ ₹${Number(v).toLocaleString('en-IN')}`],
  ]
  for (const [k, label] of chipLabels) {
    const v = filters[k] as string
    if (v) chips.push({ key: k, label: label(v), clear: () => update({ [k]: null }) })
  }
  const boolChips: [keyof FilterValues, string][] = [
    ['ugc', 'UGC recognized'],
    ['aicte', 'AICTE approved'],
    ['hostel', 'Hostel available'],
    ['placement', 'Placement data listed'],
  ]
  for (const [k, label] of boolChips) {
    if (filters[k]) chips.push({ key: k, label, clear: () => update({ [k]: null }) })
  }

  const total = colleges.data?.total
  const resultText = colleges.isPending
    ? 'Searching colleges…'
    : total != null
      ? `${total} college${total === 1 ? '' : 's'} found${colleges.isFetching ? ' · updating…' : ''}`
      : ''

  return (
    <div className="container-x py-6 sm:py-8">
      {/* Hero search */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-navy via-indigo to-violet px-4 py-8 text-white shadow-lift sm:px-8 sm:py-10">
        <div aria-hidden className="absolute -right-16 -top-20 h-64 w-64 rounded-full bg-white/10" />
        <div aria-hidden className="absolute -bottom-24 right-40 h-56 w-56 rounded-full bg-cyan/20" />
        <div className="relative">
          <p className="eyebrow text-cyan">College discovery</p>
          <h1 className="mt-2 max-w-2xl text-3xl font-extrabold tracking-tight sm:text-4xl">
            Find the college that fits your future
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-white/80 sm:text-base">
            Search by college name, city, district, state, university, course, type or entrance
            exam — then filter by fees, rankings and accreditation. Demo figures are always
            labelled, never presented as verified.
          </p>
          <form
            onSubmit={onSearch}
            role="search"
            className="mt-6 flex flex-col gap-2 rounded-2xl bg-white p-2 shadow-lift sm:flex-row"
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden />
              <Input
                value={draftQ}
                onChange={(e) => setDraftQ(e.target.value)}
                placeholder="College, course, university or exam…"
                aria-label="Search by college name, course, university, type or exam"
                className="h-12 border-0 pl-10 text-base shadow-none focus:ring-0"
              />
            </div>
            <div className="relative min-w-0 sm:w-52 sm:shrink-0">
              <MapPin className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden />
              <Input
                value={draftCity}
                onChange={(e) => setDraftCity(e.target.value)}
                placeholder="City"
                aria-label="City"
                className="h-12 border-0 pl-10 text-base shadow-none focus:ring-0"
              />
            </div>
            <Button type="submit" size="lg" className="w-full shrink-0 sm:w-auto">
              <Search className="h-4 w-4" aria-hidden /> Search
            </Button>
          </form>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-white/70">Popular streams</span>
            {COLLEGE_STREAMS.slice(0, 6).map((s) => (
              <button
                key={s.value}
                type="button"
                aria-pressed={filters.stream === s.value}
                onClick={() => update({ stream: filters.stream === s.value ? null : s.value })}
                className={`inline-flex min-h-9 items-center rounded-full border px-3 py-1 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                  filters.stream === s.value
                    ? 'border-white bg-white text-navy'
                    : 'border-white/40 text-white hover:bg-white/10'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Toolbar */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            className="lg:hidden"
            onClick={() => setShowFilters(true)}
            aria-expanded={showFilters}
            aria-haspopup="dialog"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden /> Filters
            {activeCount > 0 && (
              <span className="rounded-full bg-navy px-1.5 py-0.5 text-[11px] font-bold text-white">{activeCount}</span>
            )}
          </Button>
          <p className="min-w-0 break-words text-sm font-medium text-ink" aria-live="polite">{resultText}</p>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <label htmlFor="sort" className="shrink-0 text-sm font-medium text-ink">Sort by</label>
          <Select
            id="sort"
            value={sort}
            onChange={(e) => update({ sort: e.target.value || null })}
            className="min-w-0 flex-1 sm:w-44 sm:flex-none"
          >
            <option value="">Relevance</option>
            <option value="name">Name (A–Z)</option>
            <option value="nirf">NIRF rank</option>
            <option value="established">Established (oldest)</option>
            <option value="fees_asc">Fees: low to high</option>
            <option value="fees_desc">Fees: high to low</option>
          </Select>
        </div>
      </div>

      {/* Active filter chips */}
      {chips.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Active filters">
          {chips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex max-w-full items-center gap-1 break-words rounded-full bg-navy-50 py-1 pl-3 pr-1.5 text-xs font-medium text-navy"
            >
              {chip.label}
              <button
                type="button"
                onClick={chip.clear}
                aria-label={`Remove filter ${chip.label}`}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition hover:bg-navy-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={clearAll}
            className="inline-flex min-h-9 items-center rounded px-1 text-xs font-semibold text-royal hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            Clear all
          </button>
        </div>
      )}

      <div className="mt-5 grid gap-6 lg:grid-cols-[300px_1fr]">
        {/* Desktop sidebar */}
        <aside className="hidden lg:sticky lg:top-24 lg:block lg:self-start">
          <FilterPanel values={filters} onChange={onFiltersChange} onReset={clearAll} />
          {recent.length > 0 && (
            <div className="card mt-4 p-4">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <Eye className="h-4 w-4 text-royal" aria-hidden /> Recently viewed
              </h2>
              <ul className="mt-3 space-y-2">
                {recent.map((c) => (
                  <li key={c.slug}>
                    <Link to={`/colleges/${c.slug}`} className="text-sm text-royal hover:underline">
                      {c.name}
                    </Link>
                    <p className="text-xs text-muted">{c.city}, {c.state}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>

        {/* Results */}
        <div ref={resultsRef}>
          {note && (
            <p className="mb-4 flex items-start justify-between gap-3 break-words rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-800" role="status">
              {note}
              <button
                type="button"
                onClick={() => setNote(null)}
                aria-label="Dismiss message"
                className="shrink-0 rounded p-1.5 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </p>
          )}
          {colleges.isPending ? (
            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true">
              {Array.from({ length: 6 }).map((_, i) => (
                <CollegeCardSkeleton key={i} />
              ))}
            </div>
          ) : colleges.isError ? (
            <ErrorState error={colleges.error} onRetry={() => colleges.refetch()} title="Could not load colleges" />
          ) : colleges.data.data.length === 0 ? (
            <EmptyState
              title="No colleges match your search"
              description="No college on College360 matches this combination yet. Try removing some filters or searching a different college, course or city — we never fill gaps with invented listings."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="outline" onClick={clearAll}>Clear all filters</Button>
                  <Link to="/explore">
                    <Button>Browse all colleges</Button>
                  </Link>
                </div>
              }
            />
          ) : (
            <>
              <div className={`grid gap-5 sm:grid-cols-2 xl:grid-cols-3 ${colleges.isFetching ? 'opacity-70 transition-opacity' : ''}`}>
                {colleges.data.data.map((c) => (
                  <CollegeCard
                    key={c.id}
                    college={c}
                    saved={savedIds.has(c.id)}
                    saving={savingId === c.id}
                    onToggleSave={toggleSave}
                    inCompare={compareIds.includes(c.id)}
                    onToggleCompare={toggleCompare}
                  />
                ))}
              </div>
              <Pagination
                page={page}
                totalPages={colleges.data.totalPages}
                onPage={(p) => {
                  update({ page: p > 1 ? String(p) : null }, false)
                  resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }}
              />
            </>
          )}
        </div>
      </div>

      {/* Mobile filter drawer */}
      {showFilters && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="College filters">
          <button
            type="button"
            aria-label="Close filters"
            className="absolute inset-0 h-full w-full cursor-default bg-navy/60"
            onClick={() => setShowFilters(false)}
          />
          <div className="absolute inset-y-0 left-0 flex w-[88%] max-w-sm flex-col bg-surface shadow-lift">
            <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
              <h2 className="flex items-center gap-2 text-base font-bold text-ink">
                <SlidersHorizontal className="h-4 w-4 text-royal" aria-hidden /> Filters
                {activeCount > 0 && (
                  <span className="rounded-full bg-navy px-2 py-0.5 text-xs font-bold text-white">{activeCount}</span>
                )}
              </h2>
              <Button variant="ghost" size="sm" className="min-h-10 min-w-10" onClick={() => setShowFilters(false)} aria-label="Close filters">
                <X className="h-5 w-5" aria-hidden />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <FilterPanel values={filters} onChange={onFiltersChange} onReset={clearAll} idPrefix="fm" />
            </div>
            <div className="flex gap-2 border-t border-slate-200 bg-white p-4">
              <Button variant="outline" className="flex-1" onClick={clearAll}>
                Clear all
              </Button>
              <Button className="flex-1" onClick={() => setShowFilters(false)}>
                {total != null ? `Show ${total} result${total === 1 ? '' : 's'}` : 'Show results'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Sticky compare bar */}
      {compareIds.length > 0 && (
        <div className="sticky bottom-4 z-40 mt-8 flex flex-col gap-3 rounded-2xl bg-navy px-4 py-3 text-white shadow-lift sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <Scale className="h-4 w-4 text-cyan" aria-hidden />
            {compareIds.length} of {COMPARE_MAX} selected to compare
            {compareIds.length < COMPARE_MIN && (
              <span className="text-white/70">— pick {COMPARE_MIN - compareIds.length} more to compare</span>
            )}
          </p>
          <div className="flex items-center justify-between gap-2 sm:justify-start">
            <button
              type="button"
              onClick={() => {
                setCompareIds(clearCompareIds())
                setNote(null)
              }}
              className="inline-flex min-h-10 items-center rounded-lg px-3 py-1.5 text-sm font-medium text-white/80 transition hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              Clear
            </button>
            {compareIds.length >= COMPARE_MIN ? (
              <Link
                to="/compare"
                className="inline-flex min-h-10 items-center rounded-lg bg-white px-4 py-1.5 text-sm font-bold text-navy transition hover:bg-navy-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Compare now
              </Link>
            ) : (
              <span className="inline-flex min-h-10 items-center rounded-lg bg-white/20 px-4 py-1.5 text-sm font-bold text-white/60" aria-disabled="true">
                Compare now
              </span>
            )}
          </div>
        </div>
      )}

      <Dialog open={loginPrompt} onClose={() => setLoginPrompt(false)} title="Log in to save colleges">
        <p className="text-sm text-muted">
          Saving colleges needs a free account so your list is stored against your profile.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link to="/login" className="min-w-[140px] flex-1">
            <Button className="w-full">
              <BookmarkCheck className="h-4 w-4" aria-hidden /> Log in
            </Button>
          </Link>
          <Link to="/register" className="min-w-[140px] flex-1">
            <Button variant="outline" className="w-full">Create account</Button>
          </Link>
        </div>
      </Dialog>
    </div>
  )
}
