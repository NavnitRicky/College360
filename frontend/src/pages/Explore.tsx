import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkCheck, Eye, SlidersHorizontal } from 'lucide-react'
import { api, type CollegeFilters } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { getRecentlyViewed } from '../lib/recentlyViewed'
import { getCompareIds, toggleCompareId } from '../lib/compare'
import { SearchBar } from '../components/SearchBar'
import { CollegeCard } from '../components/CollegeCard'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { CollegeCardSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { FilterPanel, EMPTY_FILTERS, type FilterValues } from '../components/FilterPanel'
import { Button } from '../components/ui/button'
import { Select } from '../components/ui/input'
import { Dialog } from '../components/ui/dialog'

const PAGE_SIZE = 12

export function ExplorePage() {
  const [params, setParams] = useSearchParams()
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()

  const [filters, setFilters] = useState<FilterValues>(EMPTY_FILTERS)
  const [sort, setSort] = useState('')
  const [page, setPage] = useState(1)
  const [showFilters, setShowFilters] = useState(false)
  const [loginPrompt, setLoginPrompt] = useState(false)
  const [compareNote, setCompareNote] = useState<string | null>(null)
  const [compareIds, setCompareIds] = useState<string[]>(() => getCompareIds())
  const [savingId, setSavingId] = useState<string | null>(null)
  const [recent, setRecent] = useState(getRecentlyViewed())

  // Seed filter state from the URL once (e.g. state links from Home).
  useEffect(() => {
    const state = params.get('state')
    const city = params.get('city')
    if (state) setFilters((f) => ({ ...f, state }))
    if (city) setFilters((f) => ({ ...f, state: f.state }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const q = params.get('q') ?? ''
  const city = params.get('city') ?? ''

  const apiFilters: CollegeFilters = useMemo(
    () => ({
      q: q || undefined,
      city: city || undefined,
      state: filters.state || undefined,
      type: filters.type || undefined,
      course: filters.course || undefined,
      min_fee: filters.min_fee ? Number(filters.min_fee) : undefined,
      max_fee: filters.max_fee ? Number(filters.max_fee) : undefined,
      nirf: filters.nirf || undefined,
      naac: filters.naac || undefined,
      hostel: filters.hostel || undefined,
      sort: sort || undefined,
      page,
      limit: PAGE_SIZE,
    }),
    [q, city, filters, sort, page],
  )

  const colleges = useQuery({
    queryKey: ['colleges', apiFilters],
    queryFn: () => api.listColleges(apiFilters),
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
    try {
      if (savedIds.has(college.id)) {
        await api.unsaveCollege(token, college.id)
      } else {
        await api.saveCollege(token, college.id)
      }
      await queryClient.invalidateQueries({ queryKey: ['saved'] })
    } finally {
      setSavingId(null)
    }
  }

  const toggleCompare = (id: string) => {
    const next = toggleCompareId(id)
    if (next === null) {
      setCompareNote('You can compare up to 5 colleges. Remove one to add another.')
    } else {
      setCompareIds(next)
      setCompareNote(null)
    }
  }

  const resetFilters = () => {
    setFilters(EMPTY_FILTERS)
    setSort('')
    setPage(1)
    setParams(q ? { q } : {})
  }

  return (
    <div className="container-x py-8">
      <h1 className="page-title">Explore colleges</h1>
      <p className="page-subtitle">
        Search and filter colleges across India. Figures labelled demo are sample values, not verified.
      </p>

      <div className="mt-6">
        <SearchBar initialQuery={q} initialCity={city} />
      </div>

      <div className="mt-6 flex items-center justify-between gap-3">
        <Button
          variant="outline"
          size="sm"
          className="lg:hidden"
          onClick={() => setShowFilters((v) => !v)}
          aria-expanded={showFilters}
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden /> Filters
        </Button>
        <p className="text-sm text-muted" aria-live="polite">
          {colleges.data ? `${colleges.data.total} college${colleges.data.total === 1 ? '' : 's'} found` : ''}
        </p>
        <div className="flex items-center gap-2">
          <label htmlFor="sort" className="text-sm font-medium text-ink">Sort by</label>
          <Select id="sort" value={sort} onChange={(e) => { setSort(e.target.value); setPage(1) }} className="w-44">
            <option value="">Relevance</option>
            <option value="name">Name (A–Z)</option>
            <option value="nirf">NIRF rank</option>
            <option value="established">Established (oldest)</option>
            <option value="fees_asc">Fees: low to high</option>
            <option value="fees_desc">Fees: high to low</option>
          </Select>
        </div>
      </div>

      <div className="mt-4 grid gap-6 lg:grid-cols-[280px_1fr]">
        <aside className={`${showFilters ? 'block' : 'hidden'} lg:sticky lg:top-24 lg:block lg:self-start`}>
          <FilterPanel values={filters} onChange={(f) => { setFilters(f); setPage(1) }} onReset={resetFilters} />
          {compareIds.length > 0 && (
            <div className="card mt-4 p-4">
              <p className="text-sm font-semibold text-slate-900">
                {compareIds.length} college{compareIds.length > 1 ? 's' : ''} selected to compare
              </p>
              <Link to="/compare">
                <Button size="sm" className="mt-3 w-full">Go to Compare</Button>
              </Link>
            </div>
          )}
          {recent.length > 0 && (
            <div className="card mt-4 p-4">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <Eye className="h-4 w-4 text-royal" aria-hidden /> Recently viewed
              </h2>
              <ul className="mt-3 space-y-2">
                {recent.map((c) => (
                  <li key={c.slug}>
                    <Link to={`/colleges/${c.slug}`} className="text-sm text-royal hover:underline" onClick={() => setRecent(getRecentlyViewed())}>
                      {c.name}
                    </Link>
                    <p className="text-xs text-muted">{c.city}, {c.state}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>

        <div>
          {compareNote && (
            <p className="mb-4 rounded-lg bg-amber-50 px-4 py-2 text-sm text-amber-800" role="status">
              {compareNote}
            </p>
          )}
          {colleges.isPending ? (
            <div className="grid gap-5 sm:grid-cols-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <CollegeCardSkeleton key={i} />
              ))}
            </div>
          ) : colleges.isError ? (
            <ErrorState error={colleges.error} onRetry={() => colleges.refetch()} title="Could not load colleges" />
          ) : colleges.data.data.length === 0 ? (
            <EmptyState
              title="No colleges match your search"
              description="Try removing some filters or searching a different college, course or city."
              action={<Button variant="outline" onClick={resetFilters}>Clear all filters</Button>}
            />
          ) : (
            <>
              <div className="grid gap-5 sm:grid-cols-2">
                {colleges.data.data.map((c) => (
                  <div key={c.id} className="flex flex-col gap-2">
                    <CollegeCard
                      college={c}
                      saved={savedIds.has(c.id)}
                      saving={savingId === c.id}
                      onToggleSave={toggleSave}
                    />
                    <label className="flex cursor-pointer items-center gap-2 px-1 text-sm font-medium text-slate-900">
                      <input
                        type="checkbox"
                        checked={compareIds.includes(c.id)}
                        onChange={() => toggleCompare(c.id)}
                        className="h-4 w-4 accent-royal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                      />
                      Add to compare
                    </label>
                  </div>
                ))}
              </div>
              <Pagination page={page} totalPages={colleges.data.totalPages} onPage={setPage} />
            </>
          )}
        </div>
      </div>

      <Dialog open={loginPrompt} onClose={() => setLoginPrompt(false)} title="Log in to save colleges">
        <p className="text-sm text-muted">
          Saving colleges needs a free account so your list is stored against your profile.
        </p>
        <div className="mt-4 flex gap-2">
          <Link to="/login" className="flex-1">
            <Button className="w-full">
              <BookmarkCheck className="h-4 w-4" aria-hidden /> Log in
            </Button>
          </Link>
          <Link to="/register" className="flex-1">
            <Button variant="outline" className="w-full">Create account</Button>
          </Link>
        </div>
      </Dialog>
    </div>
  )
}
