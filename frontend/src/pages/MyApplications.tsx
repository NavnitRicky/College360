// /applications — the caller's applications with status badges + filters.
// Links through to the detail page; new applications start from /admissions.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { FilePlus2, GraduationCap } from 'lucide-react'
import { ApiClientError } from '../lib/api'
import { apiAdmissions, APPLICATION_STATUS_LABELS, type ApplicationStatus } from '../lib/apiAdmissions'
import { formatDate } from '../lib/calculators'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent } from '../components/ui/card'
import { Select } from '../components/ui/input'

const STATUS_TONES: Record<ApplicationStatus, 'default' | 'blue' | 'amber' | 'violet' | 'cyan' | 'green' | 'red'> = {
  draft: 'default',
  submitted: 'blue',
  payment_pending: 'amber',
  under_review: 'violet',
  documents_required: 'amber',
  shortlisted: 'cyan',
  interview_scheduled: 'violet',
  offer_received: 'green',
  accepted: 'green',
  rejected: 'red',
  withdrawn: 'default',
}

export function MyApplicationsPage() {
  const { getToken } = useAuth()
  const [status, setStatus] = useState<ApplicationStatus | ''>('')
  const [page, setPage] = useState(1)

  const applications = useQuery({
    queryKey: ['my-applications', status, page],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view your applications.', 401)
      return apiAdmissions.listApplications(token, {
        status: status || undefined,
        page,
        limit: 20,
      })
    },
  })

  return (
    <div className="container-x py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">My applications</h1>
          <p className="mt-1 text-slate-600">Track every college application, its status and its documents.</p>
        </div>
        <Link to="/admissions" className="w-full sm:w-auto">
          <Button className="w-full sm:w-auto">
            <FilePlus2 className="h-4 w-4" aria-hidden /> New application
          </Button>
        </Link>
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
        <label className="label mb-0" htmlFor="status-filter">Status</label>
        <Select
          id="status-filter"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as ApplicationStatus | '')
            setPage(1)
          }}
          className="sm:w-56"
        >
          <option value="">All statuses</option>
          {(Object.keys(APPLICATION_STATUS_LABELS) as ApplicationStatus[]).map((s) => (
            <option key={s} value={s}>
              {APPLICATION_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
      </div>

      <div className="mt-6">
        {applications.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : applications.isError ? (
          <ErrorState error={applications.error} onRetry={() => applications.refetch()} title="Could not load your applications" />
        ) : applications.data.data.length === 0 ? (
          <EmptyState
            title={status ? `No ${APPLICATION_STATUS_LABELS[status].toLowerCase()} applications` : 'No applications yet'}
            description={
              status
                ? 'Try a different status filter, or start a new application.'
                : 'You have not applied to any college yet. Browse admissions to find a college and apply.'
            }
            icon={<GraduationCap className="h-6 w-6" aria-hidden />}
            action={
              <Link to="/admissions">
                <Button>Browse admissions</Button>
              </Link>
            }
          />
        ) : (
          <>
            <div className="grid gap-4">
              {applications.data.data.map((a) => (
                <Card key={a.id}>
                  <CardContent className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                    <div className="min-w-0 flex-1 basis-52">
                      <p className="break-words font-semibold text-ink">
                        {a.college_slug ? (
                          <Link to={`/colleges/${a.college_slug}`} className="text-navy hover:text-royal">
                            {a.college_name ?? 'College'}
                          </Link>
                        ) : (
                          (a.college_name ?? 'College')
                        )}
                        {a.course_name ? ` — ${a.course_name}` : ''}
                      </p>
                      <p className="mt-0.5 break-all text-sm text-muted">
                        {a.application_number}
                        {a.created_at ? ` · Applied ${formatDate(a.created_at)}` : ''}
                      </p>
                    </div>
                    <div className="flex w-full flex-wrap items-center justify-between gap-3 sm:w-auto sm:justify-start">
                      <Badge tone={STATUS_TONES[a.status]} className="shrink-0">{APPLICATION_STATUS_LABELS[a.status]}</Badge>
                      <Link to={`/applications/${a.id}`} className="flex-1 sm:flex-none">
                        <Button variant="outline" size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto">View details</Button>
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
            <Pagination page={page} totalPages={applications.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>
    </div>
  )
}
