import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Award, CalendarDays, ExternalLink } from 'lucide-react'
import { api } from '../lib/api'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { DemoBadgeIf } from '../components/DemoBadge'
import { Badge } from '../components/ui/badge'

export function ScholarshipDetailPage() {
  const { id = '' } = useParams()
  const scholarship = useQuery({
    queryKey: ['scholarship', id],
    queryFn: () => api.getScholarship(id),
    enabled: !!id,
  })

  if (scholarship.isPending) {
    return (
      <div className="container-x py-8"><LoadingSkeleton lines={6} /></div>
    )
  }
  if (scholarship.isError || !scholarship.data) {
    return (
      <div className="container-x py-8">
        <ErrorState error={scholarship.error} onRetry={() => scholarship.refetch()} title="Could not load this scholarship" />
        <p className="mt-4 text-sm text-muted">
          <Link to="/scholarships" className="font-semibold text-royal hover:underline">← Back to Scholarships</Link>
        </p>
      </div>
    )
  }

  const s = scholarship.data
  const deadlinePassed = s.deadline ? new Date(s.deadline) < new Date() : false

  return (
    <div className="container-x py-8">
      <Link to="/scholarships" className="text-sm font-semibold text-royal hover:underline">← Back to Scholarships</Link>
      <div className="card mt-4 p-6">
        <div className="flex flex-wrap items-start gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-violet text-white">
            <Award className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-3xl font-extrabold text-ink">{s.name}</h1>
            <p className="mt-1 text-muted">{s.provider ?? 'Provider not listed'}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {s.category && <Badge tone="violet">{s.category}</Badge>}
          <DemoBadgeIf status={s.verification_status} />
          {s.deadline && (
            <Badge tone={deadlinePassed ? 'red' : 'green'}>
              <CalendarDays className="h-3 w-3" aria-hidden />
              {deadlinePassed ? 'Deadline passed: ' : 'Deadline: '}
              {new Date(s.deadline).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
            </Badge>
          )}
        </div>
        {s.benefits && (
          <div className="mt-5">
            <h2 className="font-semibold text-ink">Benefits</h2>
            <p className="mt-1 leading-relaxed text-muted">{s.benefits}</p>
          </div>
        )}
        {s.eligibility ? (
          <div className="mt-5">
            <h2 className="font-semibold text-ink">Eligibility</h2>
            <p className="mt-1 leading-relaxed text-muted">{s.eligibility}</p>
          </div>
        ) : (
          <div className="mt-5">
            <EmptyState title="Eligibility not listed" description="Eligibility details have not been published here — check the official provider page." />
          </div>
        )}
        {s.official_link ? (
          <a href={s.official_link} target="_blank" rel="noreferrer" className="mt-6 inline-flex items-center gap-1.5 rounded-lg bg-navy px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo">
            Apply on the official page <ExternalLink className="h-4 w-4" aria-hidden />
          </a>
        ) : (
          <p className="mt-6 text-sm text-muted">No official application link listed for this scholarship yet.</p>
        )}
        <p className="mt-4 text-xs text-muted">
          College360 does not process applications. Confirm eligibility, deadlines and documents on the provider’s official page before applying.
        </p>
      </div>
    </div>
  )
}
