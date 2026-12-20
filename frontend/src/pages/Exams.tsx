import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, ClipboardList, ExternalLink } from 'lucide-react'
import { api } from '../lib/api'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Card, CardContent } from '../components/ui/card'
import { DemoBadgeIf } from '../components/DemoBadge'

export function ExamsPage() {
  const exams = useQuery({ queryKey: ['exams'], queryFn: api.listExams })

  return (
    <div className="container-x py-8">
      <h1 className="page-title">Entrance exams</h1>
      <p className="page-subtitle">
        Major entrance exams for admission in India. Always verify dates on the official exam website.
      </p>
      <div className="mt-6">
        {exams.isPending ? (
          <LoadingSkeleton lines={6} />
        ) : exams.isError ? (
          <ErrorState error={exams.error} onRetry={() => exams.refetch()} title="Could not load exams" />
        ) : exams.data.data.length === 0 ? (
          <EmptyState title="No exams listed yet" description="Entrance exams will appear here once they are added." />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {exams.data.data.map((e) => (
              <Card key={e.id} className="p-4 transition sm:p-5 hover:border-slate-300 hover:shadow-md">
                <CardContent className="px-0 py-0">
                  <div className="flex items-start gap-3">
                    <span className="icon-chip">
                      <ClipboardList className="h-5 w-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <Link to={`/exams/${e.slug}`} className="break-words font-bold text-navy hover:text-royal">
                        {e.name}
                      </Link>
                      <p className="mt-0.5 break-words text-sm text-muted">{e.conducting_body ?? 'Conducting body not listed'}</p>
                    </div>
                  </div>
                  <div className="mt-3"><DemoBadgeIf status={e.verification_status} /></div>
                  {e.description && <p className="mt-3 line-clamp-2 text-sm text-muted">{e.description}</p>}
                  {e.dates && e.dates.length > 0 && (
                    <p className="mt-3 flex items-start gap-1.5 text-sm text-muted">
                      <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                      {e.dates.length} date{e.dates.length === 1 ? '' : 's'} listed
                    </p>
                  )}
                  <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1">
                    <Link to={`/exams/${e.slug}`} className="inline-flex min-h-10 items-center text-sm font-semibold text-royal hover:underline">
                      View details →
                    </Link>
                    {e.website && (
                      <a href={e.website.startsWith('http') ? e.website : `https://${e.website}`} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-royal hover:underline">
                        Official site <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                      </a>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
