// /events/:id — event detail (audit/redesign programme).
// Register / unregister through the events API. When the event is in
// the past the page says registration is closed honestly instead of
// offering a dead button. If the college also publishes an external
// registration page, that link is shown as well.
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Clock, ExternalLink, MapPin, UserCheck } from 'lucide-react'
import { eventsApi, isEventPast } from '../lib/apiEvents'
import { ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Badge } from '../components/ui/badge'

export function EventDetailPage() {
  const { id = '' } = useParams<{ id: string }>()
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionMsg, setActionMsg] = useState<string | null>(null)

  const event = useQuery({
    queryKey: ['event', id],
    queryFn: async () => {
      const token = await getToken()
      return eventsApi.getEvent(id, token)
    },
    enabled: !!id,
    retry: false,
  })

  // Fallback registration check: some backends do not return
  // registered_by_me on the detail, so check my registrations too.
  const myRegistrations = useQuery({
    queryKey: ['my-event-registrations'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Log in to view your registrations.')
      return eventsApi.myRegistrations(token)
    },
    enabled: !!user,
  })

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['event', id] })
    void queryClient.invalidateQueries({ queryKey: ['my-event-registrations'] })
    void queryClient.invalidateQueries({ queryKey: ['events'] })
  }

  const runRegistration = async (register: boolean) => {
    setActionError(null)
    setActionMsg(null)
    const token = await getToken()
    if (!token) {
      navigate('/login', { state: { from: `/events/${id}` } })
      return
    }
    setBusy(true)
    try {
      if (register) {
        await eventsApi.register(token, id)
        setActionMsg('You are registered for this event.')
      } else {
        await eventsApi.unregister(token, id)
        setActionMsg('Your registration was cancelled.')
      }
      refresh()
    } catch (e) {
      // Already registered / not registered — refresh instead of erroring.
      if (e instanceof ApiClientError && (e.status === 409 || e.status === 404)) {
        refresh()
      } else {
        setActionError(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
      }
    } finally {
      setBusy(false)
    }
  }

  if (event.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }

  if (event.isError || !event.data) {
    return (
      <div className="container-x py-8">
        <ErrorState error={event.error} onRetry={() => event.refetch()} title="Could not load this event" />
        <p className="mt-4 text-sm text-slate-600">
          <Link to="/events" className="font-semibold text-royal hover:underline">← Back to events</Link>
        </p>
      </div>
    )
  }

  const e = event.data
  const past = isEventPast(e)
  const registered =
    e.registered_by_me ?? (myRegistrations.data?.data ?? []).some((r) => r.id === e.id)
  const when = e.event_date
    ? new Date(e.event_date).toLocaleString('en-IN', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Date to be announced'

  return (
    <div className="container-x py-8">
      <Link to="/events" className="inline-flex min-h-10 items-center text-sm font-semibold text-royal hover:underline sm:min-h-0">← Back to events</Link>

      <div className="mt-4 rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="rounded-t-2xl bg-[#0B1F4B] px-4 py-6 text-white sm:px-6 sm:py-8">
          <div className="flex flex-wrap items-center gap-2">
            {e.event_type && <Badge tone="violet">{e.event_type.replace(/_/g, ' ')}</Badge>}
            {past ? (
              <Badge tone="amber">Registration closed — event has passed</Badge>
            ) : registered ? (
              <Badge tone="green">
                <UserCheck className="h-3.5 w-3.5" aria-hidden /> You are registered
              </Badge>
            ) : null}
          </div>
          <h1 className="mt-3 break-words text-xl font-bold tracking-tight sm:text-2xl">{e.title}</h1>
          {e.college_name && <p className="mt-1 break-words text-slate-300">{e.college_name}</p>}
        </div>

        <div className="space-y-6 px-4 py-5 sm:px-6 sm:py-6">
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="flex items-center gap-1.5 font-medium text-slate-600">
                <CalendarDays className="h-4 w-4" aria-hidden /> Date & time
              </dt>
              <dd className="mt-1 break-words font-semibold text-slate-900">{when}</dd>
            </div>
            <div>
              <dt className="flex items-center gap-1.5 font-medium text-slate-600">
                <MapPin className="h-4 w-4" aria-hidden /> Location
              </dt>
              <dd className="mt-1 break-words font-semibold text-slate-900">{e.location ?? 'Not announced yet'}</dd>
            </div>
            <div>
              <dt className="flex items-center gap-1.5 font-medium text-slate-600">
                <Clock className="h-4 w-4" aria-hidden /> Registration
              </dt>
              <dd className="mt-1 break-words font-semibold text-slate-900">
                {past ? 'Closed — this event has passed' : registered ? 'You are registered' : 'Open'}
              </dd>
            </div>
          </dl>

          {e.description ? (
            <section>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">About this event</h2>
              <p className="mt-2 whitespace-pre-line break-words leading-relaxed text-slate-600">{e.description}</p>
            </section>
          ) : (
            <EmptyState
              title="No description yet"
              description="The college has not added a description for this event."
            />
          )}

          {actionError && (
            <p className="rounded-lg bg-red-50 px-4 py-2 text-sm text-danger" role="alert">{actionError}</p>
          )}
          {actionMsg && (
            <p className="rounded-lg bg-green-50 px-4 py-2 text-sm font-medium text-green-700" role="status">{actionMsg}</p>
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-5">
            {past ? (
              <p className="text-sm text-slate-600">
                This event has already taken place, so registration is closed. Browse upcoming events instead.
              </p>
            ) : !user ? (
              <>
                <Button className="flex-1 sm:flex-none" onClick={() => navigate('/login', { state: { from: `/events/${id}` } })}>Log in to register</Button>
                <Link to="/register" className="flex-1 sm:flex-none">
                  <Button variant="outline" className="w-full sm:w-auto">Create account</Button>
                </Link>
              </>
            ) : registered ? (
              <Button variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => runRegistration(false)}>
                {busy ? 'Working…' : 'Cancel my registration'}
              </Button>
            ) : (
              <Button className="w-full sm:w-auto" disabled={busy} onClick={() => runRegistration(true)}>
                {busy ? 'Registering…' : 'Register for this event'}
              </Button>
            )}
            {e.registration_url && (
              <a href={e.registration_url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 break-words text-sm font-semibold text-royal hover:underline sm:min-h-0">
                College registration page <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
