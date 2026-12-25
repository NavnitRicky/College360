// /mentors — public mentor directory (Phase 3 — Mentoring).
// Search + filters (college, branch, year) + sort; mentor cards with
// rating, price and verified badge; links to the mentor profile.
// No dummy data: an empty result is an honest empty state.
import { useMemo, useState } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { BRANCH_OPTIONS } from '../lib/options'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, GraduationCap, Search, Star } from 'lucide-react'
import { api } from '../lib/api'
import { formatPrice, mentoringApi, type MentorProfile } from '../lib/apiMentoring'
import { useAuth } from '../context/AuthContext'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'
import { Badge } from '../components/ui/badge'

const PAGE_SIZE = 12

function MentorCard({ mentor }: { mentor: MentorProfile }) {
  const name = mentor.profile.full_name ?? 'Mentor'
  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 transition-all hover:border-slate-300 hover:shadow-md">
      <div className="flex items-start gap-3">
        <ProfileAvatar profile={mentor.profile} size="md" />
        <div className="min-w-0 flex-1">
          <Link to={`/mentors/${mentor.user_id}`} className="block truncate font-semibold text-ink hover:underline">
            {name}
          </Link>
          <p className="truncate text-sm text-muted">
            {[mentor.course, mentor.branch].filter(Boolean).join(' · ') || 'Mentor'}
          </p>
          {mentor.college_name && <p className="truncate text-sm text-muted">{mentor.college_name}</p>}
        </div>
      </div>
      {mentor.bio && <p className="mt-3 line-clamp-3 break-words text-sm text-muted">{mentor.bio}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {mentor.verified && (
          <Badge tone="green">
            <BadgeCheck className="h-3 w-3" aria-hidden /> Verified
          </Badge>
        )}
        {mentor.rating_avg !== null && mentor.rating_avg !== undefined ? (
          <Badge tone="amber">
            <Star className="h-3 w-3" aria-hidden /> {mentor.rating_avg.toFixed(1)} ({mentor.rating_count})
          </Badge>
        ) : (
          <Badge tone="outline">No reviews yet</Badge>
        )}
        {mentor.skills.slice(0, 3).map((s) => (
          <Badge key={s} tone="blue">
            {s}
          </Badge>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <div className="min-w-0 text-sm">
          <span className="text-muted">30 min · </span>
          <span className="font-semibold text-ink">{formatPrice(mentor.price_30)}</span>
        </div>
        <Link to={`/mentors/${mentor.user_id}`} className="shrink-0">
          <Button size="sm" className="min-h-10 sm:min-h-8">View profile</Button>
        </Link>
      </div>
    </div>
  )
}

export function MentorsPage() {
  const { user } = useAuth()
  const [q, setQ] = useState('')
  const [collegeId, setCollegeId] = useState('')
  const [branch, setBranch] = useState('')
  const [year, setYear] = useState('')
  const [sort, setSort] = useState<'rating' | 'price_low' | 'price_high' | 'newest'>('rating')
  const [page, setPage] = useState(1)

  const filters = useMemo(
    () => ({
      q: q.trim() || undefined,
      college: collegeId || undefined,
      branch: branch.trim() || undefined,
      year: year ? Number(year) : undefined,
      sort,
      page,
      limit: PAGE_SIZE,
    }),
    [q, collegeId, branch, year, sort, page],
  )

  const mentors = useQuery({
    queryKey: ['mentors', filters],
    queryFn: () => mentoringApi.listMentors(filters),
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-filter'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const resetFilters = () => {
    setQ('')
    setCollegeId('')
    setBranch('')
    setYear('')
    setSort('rating')
    setPage(1)
  }

  const hasFilters =
    q.trim() !== '' || collegeId !== '' || branch.trim() !== '' || year !== '' || sort !== 'rating'

  return (
    <div className="container-x py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Find a mentor</h1>
          <p className="mt-1 text-slate-600">
            Book a 1:1 session with a student or alumnus from a college — for guidance on courses, exams, or
            careers.
          </p>
        </div>
        {user && (
          <Link to="/mentor/availability" className="w-full sm:w-auto">
            <Button variant="outline" className="w-full sm:w-auto">
              <GraduationCap className="h-4 w-4" aria-hidden /> Become a mentor
            </Button>
          </Link>
        )}
      </div>

      <form
        className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_220px_180px_120px_180px_auto]"
        onSubmit={(e) => {
          e.preventDefault()
          setPage(1)
        }}
      >
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            className="pl-9"
            placeholder="Search by course, branch, or keyword…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search mentors"
          />
        </div>
        <Select value={collegeId} onChange={(e) => setCollegeId(e.target.value)} aria-label="Filter by college">
          <option value="">All colleges</option>
          {(colleges.data?.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
<OptionSelect value={branch} onChange={setBranch} options={BRANCH_OPTIONS} placeholder="All branches" ariaLabel="Filter by branch" />
        <Select value={year} onChange={(e) => setYear(e.target.value)} aria-label="Filter by year">
          <option value="">Any year</option>
          {[1, 2, 3, 4, 5, 6].map((y) => (
            <option key={y} value={y}>
              Year {y}
            </option>
          ))}
        </Select>
        <Select
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
          aria-label="Sort mentors"
        >
          <option value="rating">Top rated</option>
          <option value="price_low">Price: low to high</option>
          <option value="price_high">Price: high to low</option>
          <option value="newest">Newest first</option>
        </Select>
        <Button type="submit">Search</Button>
      </form>

      {hasFilters && (
        <div className="mt-3">
          <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8" onClick={resetFilters}>
            Clear filters
          </Button>
        </div>
      )}

      <div className="mt-6">
        {mentors.isPending && <LoadingSkeleton lines={6} />}
        {mentors.isError && <ErrorState error={mentors.error} onRetry={() => mentors.refetch()} />}
        {mentors.data && mentors.data.total === 0 && (
          <EmptyState
            title="No mentors found"
            description="No mentors match these filters yet. Try a different search, or check back later — mentors join as students sign up."
            action={hasFilters ? <Button variant="outline" onClick={resetFilters}>Clear filters</Button> : undefined}
          />
        )}
        {mentors.data && mentors.data.total > 0 && (
          <>
            <p className="mb-4 text-sm text-muted">
              {mentors.data.total} mentor{mentors.data.total === 1 ? '' : 's'} found
            </p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {mentors.data.data.map((m) => (
                <MentorCard key={m.id} mentor={m} />
              ))}
            </div>
            <Pagination page={mentors.data.page} totalPages={mentors.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>
    </div>
  )
}
