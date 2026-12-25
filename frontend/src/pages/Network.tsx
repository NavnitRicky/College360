// /network — public student directory (Phase 2 networking).
// Search + filters (college, course, branch, year), paginated cards with a
// verification badge and a Connect button. No dummy data: an empty result
// is an honest empty state.
import { useMemo, useState } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { BRANCH_OPTIONS, COURSE_OPTIONS } from '../lib/options'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, Search, Sparkles, Users } from 'lucide-react'
import { api } from '../lib/api'
import { ConnectButton, profileDisplayName, profileSummary } from '../components/ConnectButton'
import { FollowButton } from '../components/FollowButton'
import { MemberTypeBadge, MutualConnectionsLine } from '../components/MemberSocial'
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

export function NetworkPage() {
  const [q, setQ] = useState('')
  const [collegeId, setCollegeId] = useState('')
  const [course, setCourse] = useState('')
  const [branch, setBranch] = useState('')
  const [year, setYear] = useState('')
  const [memberType, setMemberType] = useState('')
  const [page, setPage] = useState(1)
  const { user, getToken } = useAuth()

  const filters = useMemo(
    () => ({
      q: q.trim() || undefined,
      college_id: collegeId || undefined,
      course: course.trim() || undefined,
      branch: branch.trim() || undefined,
      year: year ? Number(year) : undefined,
      member_type: (memberType || undefined) as 'current_student' | 'aspiring_student' | 'passed_out' | undefined,
      page,
      limit: PAGE_SIZE,
    }),
    [q, collegeId, course, branch, year, memberType, page],
  )

  const students = useQuery({
    queryKey: ['students', filters, user?.id ?? 'anon'],
    queryFn: async () => api.listStudents(filters, await getToken()),
  })

  const suggestions = useQuery({
    queryKey: ['connection-suggestions', user?.id ?? 'anon'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] }
      return api.connectionSuggestions(token, 6)
    },
    enabled: !!user,
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-filter'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const resetFilters = () => {
    setQ('')
    setCollegeId('')
    setCourse('')
    setBranch('')
    setYear('')
    setMemberType('')
    setPage(1)
  }

  const hasFilters = q.trim() !== '' || collegeId !== '' || course.trim() !== '' || branch.trim() !== '' || year !== '' || memberType !== ''

  return (
    <div className="container-x py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Discover people</h1>
      <p className="mt-1 text-slate-600">
        Find current students, aspiring students preparing for admissions and exams, passed-out students and alumni
        across colleges. Connect to message them, or follow them to keep up with their public
        activity — only public profiles are listed here.
      </p>

      {user && (suggestions.data?.data.length ?? 0) > 0 && (
        <section className="mt-6" aria-label="People you may know">
          <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-slate-900">
            <Sparkles className="h-5 w-5 text-royal" aria-hidden /> People you may know
          </h2>
          <p className="mt-1 text-sm text-muted">
            Based on your real college, course, target college, exam and mutual connections.
          </p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {suggestions.data!.data.map((s) => (
              <article key={s.user_id} className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition-all hover:border-slate-300 hover:shadow-md">
                <div className="flex items-start gap-3">
                  <ProfileAvatar profile={s} size="md" />
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate font-bold text-ink">
                      <Link to={`/network/${s.user_id}`} className="hover:underline">{profileDisplayName(s)}</Link>
                    </h3>
                    <p className="mt-0.5 break-words text-sm text-muted">{profileSummary(s) || 'Profile details not listed'}</p>
                  </div>
                </div>
                {s.suggestion_reasons.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {s.suggestion_reasons.slice(0, 3).map((reason) => (
                      <Badge key={reason} tone="blue">{reason}</Badge>
                    ))}
                  </div>
                )}
                <MutualConnectionsLine mutuals={s.mutual_connections} />
                <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                  <ConnectButton userId={s.user_id} displayName={profileDisplayName(s)} className="flex-1 sm:flex-none" />
                  <FollowButton userId={s.user_id} className="flex-1 sm:flex-none" />
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <form
        className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_200px_160px_160px_110px_170px_auto]"
        onSubmit={(e) => {
          e.preventDefault()
          setPage(1)
        }}
      >
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by name, course, branch or exam…"
            aria-label="Search students"
            className="pl-10"
          />
        </div>
        <Select
          value={collegeId}
          onChange={(e) => {
            setCollegeId(e.target.value)
            setPage(1)
          }}
          aria-label="Filter by college"
        >
          <option value="">All colleges</option>
          {(colleges.data?.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
<OptionSelect value={course} onChange={(v) => { setCourse(v); setPage(1) }} options={COURSE_OPTIONS} placeholder="All courses" ariaLabel="Filter by course" />
<OptionSelect value={branch} onChange={(v) => { setBranch(v); setPage(1) }} options={BRANCH_OPTIONS} placeholder="All branches" ariaLabel="Filter by branch" />
        <Select
          value={year}
          onChange={(e) => {
            setYear(e.target.value)
            setPage(1)
          }}
          aria-label="Filter by academic year"
        >
          <option value="">Any year</option>
          {[1, 2, 3, 4, 5, 6].map((y) => (
            <option key={y} value={y}>
              Year {y}
            </option>
          ))}
        </Select>
        <Select
          value={memberType}
          onChange={(e) => {
            setMemberType(e.target.value)
            setPage(1)
          }}
          aria-label="Filter by member type"
        >
          <option value="">All members</option>
          <option value="current_student">Current students</option>
          <option value="aspiring_student">Aspiring students</option>
          <option value="passed_out">Passed out</option>
        </Select>
        <Button type="submit">Search</Button>
      </form>
      {hasFilters && (
        <p className="mt-3">
          <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8" onClick={resetFilters}>
            Clear all filters
          </Button>
        </p>
      )}

      <p className="mt-6 text-sm text-muted" aria-live="polite">
        {students.data ? `${students.data.total} member${students.data.total === 1 ? '' : 's'} found` : ''}
      </p>

      <div className="mt-3">
        {students.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : students.isError ? (
          <ErrorState error={students.error} onRetry={() => students.refetch()} title="Could not load students" />
        ) : students.data.data.length === 0 ? (
          <EmptyState
            title="No members match your search"
            description="Try removing some filters or searching a different name, course, branch or exam."
            icon={<Users className="h-6 w-6" aria-hidden />}
            action={hasFilters ? <Button variant="outline" onClick={resetFilters}>Clear all filters</Button> : undefined}
          />
        ) : (
          <>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {students.data.data.map((s) => (
                <article key={s.user_id} className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 transition-all hover:border-slate-300 hover:shadow-md">
                  <div className="flex items-start gap-3">
                    <ProfileAvatar profile={s} size="md" />
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate font-bold text-ink">
                        <Link to={`/network/${s.user_id}`} className="hover:underline">
                          {profileDisplayName(s)}
                        </Link>
                      </h2>
                      <p className="mt-0.5 break-words text-sm text-muted">{profileSummary(s) || 'Profile details not listed'}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <MemberTypeBadge profile={s} />
                    {s.verified && (
                      <Badge tone="green">
                        <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Verified student
                      </Badge>
                    )}
                    {(s.member_type === 'aspiring_student' ? (s.interests ?? []) : s.skills).slice(0, 3).map((tag) => (
                      <Badge key={tag} tone="outline">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                  {s.bio && <p className="line-clamp-2 text-sm text-muted">{s.bio}</p>}
                  <MutualConnectionsLine mutuals={s.mutual_connections} />
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                    <ConnectButton userId={s.user_id} displayName={profileDisplayName(s)} className="flex-1 sm:flex-none" />
                    <FollowButton userId={s.user_id} className="flex-1 sm:flex-none" />
                    <Link to={`/network/${s.user_id}`} className="flex-1 sm:flex-none">
                      <Button variant="outline" size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto">
                        View profile
                      </Button>
                    </Link>
                  </div>
                </article>
              ))}
            </div>
            <Pagination page={page} totalPages={students.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>
    </div>
  )
}
