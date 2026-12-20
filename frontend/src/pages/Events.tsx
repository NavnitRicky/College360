// /events — public college event discovery (audit/redesign programme).
// Filters: event type, college, upcoming-only. A signed-in user can
// switch to "My registrations" (GET /api/events/me/registrations).
// No fake events: an empty result is an honest empty state.
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, MapPin, Search } from 'lucide-react'
import { api } from '../lib/api'
import { eventsApi } from '../lib/apiEvents'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Button } from '../components/ui/button'
import { Select } from '../components/ui/input'
import { Badge } from '../components/ui/badge'

const PAGE_SIZE = 12

const EVENT_TYPES = ['open_day', 'workshop', 'webinar', 'seminar', 'cultural', 'sports', 'tech_fest', 'other']

function formatWhen(iso?: string | null): string {
  if (!iso) return 'Date to be announced'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'Date to be announced'
  return d.toLocaleString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function EventsPage() {
  const { user, getToken } = useAuth()
  const [eventType, setEventType] = useState('')
  const [collegeId, setCollegeId] = useState('')
  const [upcomingOnly, setUpcomingOnly] = useState(true)
  const [page, setPage] = useState(1)
  const [view, setView] = useState<'all' | 'mine'>('all')

  const today = useMemo(() => new Date().toISOString().slice(0, 10), [])

  const filters = useMemo(
    () => ({
      event_type: eventType || undefined,
      college_id: collegeId || undefined,
      from: upcomingOnly ? today : undefined,
      page,
      limit: PAGE_SIZE,
    }),
    [eventType, collegeId, upcomingOnly, today, page],
  )

  const events = useQuery({
    queryKey: ['events', filters],
    queryFn: () => eventsApi.listEvents(filters),
    enabled: view === 'all',
  })

  const myRegistrations = useQuery({
    queryKey: ['my-event-registrations'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Log in to view your registrations.')
      return eventsApi.myRegistrations(token)
    },
    enabled: view === 'mine' && !!user,
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-filter'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const resetFilters = () => {
    setEventType('')
    setCollegeId('')
    setUpcomingOnly(true)
    setPage(1)
  }

  const hasFilters = eventType !== '' || collegeId !== '' || !upcomingOnly
  const mine = myRegistrations.data?.data ?? []

  return (
    <div className="container-x py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">College events</h1>
      <p className="mt-1 text-slate-600">
        Open days, workshops, webinars and fests run by colleges on College360. Register here — no
        external sign-up needed unless the college links one.
      </p>

      {user && (
        <div className="mt-6 flex gap-2" role="tablist" aria-label="Event views">
          <Button variant={view === 'all' ? 'primary' : 'outline'} size="sm" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" role="tab" aria-selected={view === 'all'} onClick={() => setView('all')}>
            All events
          </Button>
          <Button variant={view === 'mine' ? 'primary' : 'outline'} size="sm" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" role="tab" aria-selected={view === 'mine'} onClick={() => setView('mine')}>
            My registrations
          </Button>
        </div>
      )}

      {view === 'all' ? (
        <>
          <div className="mt-6 grid gap-3 sm:grid-cols-[220px_1fr_auto_auto]">
            <Select
              value={eventType}
              onChange={(e) => {
                setEventType(e.target.value)
                setPage(1)
              }}
              aria-label="Filter by event type"
            >
              <option value="">All event types</option>
              {EVENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t.replace(/_/g, ' ')}
                </option>
              ))}
            </Select>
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
            <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 sm:min-h-0">
              <input
                type="checkbox"
                checked={upcomingOnly}
                onChange={(e) => {
                  setUpcomingOnly(e.target.checked)
                  setPage(1)
                }}
                className="h-5 w-5 shrink-0 accent-royal sm:h-4 sm:w-4"
              />
              Upcoming only
            </label>
            {hasFilters && (
              <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8" onClick={resetFilters}>
                Clear filters
              </Button>
            )}
          </div>

          <p className="mt-6 text-sm text-slate-600" aria-live="polite">
            {events.data ? `${events.data.total} event${events.data.total === 1 ? '' : 's'} found` : ''}
          </p>

          <div className="mt-3">
            {events.isPending ? (
              <LoadingSkeleton lines={5} />
            ) : events.isError ? (
              <ErrorState error={events.error} onRetry={() => events.refetch()} title="Could not load events" />
            ) : events.data.data.length === 0 ? (
              <EmptyState
                title="No events found"
                description="No events match these filters. Try removing a filter, or check back — colleges add events as they plan them."
                icon={<CalendarDays className="h-6 w-6" aria-hidden />}
                action={hasFilters ? <Button variant="outline" onClick={resetFilters}>Clear filters</Button> : undefined}
              />
            ) : (
              <>
                <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {events.data.data.map((e) => (
                    <article
                      key={e.id}
                      className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 transition-all hover:border-slate-300 hover:shadow-md"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        {e.event_type && <Badge tone="violet">{e.event_type.replace(/_/g, ' ')}</Badge>}
                        <span className="flex items-center gap-1 text-xs text-slate-600">
                          <CalendarDays className="h-3.5 w-3.5 shrink-0" aria-hidden /> {formatWhen(e.event_date)}
                        </span>
                      </div>
                      <h2 className="break-words text-lg font-semibold tracking-tight text-slate-900">
                        <Link to={`/events/${e.id}`} className="hover:underline">
                          {e.title}
                        </Link>
                      </h2>
                      {e.description && <p className="line-clamp-2 text-sm text-slate-600">{e.description}</p>}
                      <div className="mt-auto space-y-1 text-sm text-slate-600">
                        {e.college_name && <p className="break-words font-medium text-slate-900">{e.college_name}</p>}
                        {e.location && (
                          <p className="flex items-start gap-1">
                            <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{e.location}</span>
                          </p>
                        )}
                      </div>
                      <div className="pt-1">
                        <Link to={`/events/${e.id}`} className="block sm:inline-block">
                          <Button size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto">View details</Button>
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>
                <Pagination page={page} totalPages={events.data.totalPages} onPage={setPage} />
              </>
            )}
          </div>
        </>
      ) : (
        <div className="mt-6">
          {myRegistrations.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : myRegistrations.isError ? (
            <ErrorState error={myRegistrations.error} onRetry={() => myRegistrations.refetch()} title="Could not load your registrations" />
          ) : mine.length === 0 ? (
            <EmptyState
              title="No registrations yet"
              description="Events you register for will appear here."
              icon={<CalendarDays className="h-6 w-6" aria-hidden />}
              action={
                <Button size="sm" onClick={() => setView('all')}>
                  <Search className="h-4 w-4" aria-hidden /> Browse events
                </Button>
              }
            />
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {mine.map((e) => (
                <article
                  key={e.id}
                  className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 transition-all hover:border-slate-300 hover:shadow-md"
                >
                  <span className="flex items-center gap-1 text-xs text-slate-600">
                    <CalendarDays className="h-3.5 w-3.5 shrink-0" aria-hidden /> {formatWhen(e.event_date)}
                  </span>
                  <h2 className="break-words text-lg font-semibold tracking-tight text-slate-900">
                    <Link to={`/events/${e.id}`} className="hover:underline">
                      {e.title}
                    </Link>
                  </h2>
                  {e.college_name && <p className="break-words text-sm font-medium text-slate-900">{e.college_name}</p>}
                  <div className="mt-auto pt-1">
                    <Link to={`/events/${e.id}`} className="block sm:inline-block">
                      <Button size="sm" variant="outline" className="min-h-10 w-full sm:min-h-8 sm:w-auto">View details</Button>
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
