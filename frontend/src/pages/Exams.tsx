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
      <h1 className="text-3xl font-extrabold text-ink">Entrance exams</h1>
      <p className="mt-1 text-muted">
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
              <Card key={e.id} className="p-5">
                <CardContent className="px-0 py-0">
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-navy-50 text-navy">
                      <ClipboardList className="h-5 w-5" aria-hidden />
                    </span>
                    <div>
                      <Link to={`/exams/${e.slug}`} className="font-bold text-navy hover:text-royal">
                        {e.name}
                      </Link>
                      <p className="mt-0.5 text-sm text-muted">{e.conducting_body ?? 'Conducting body not listed'}</p>
                    </div>
                  </div>
                  <div className="mt-3"><DemoBadgeIf status={e.verification_status} /></div>
                  {e.description && <p className="mt-3 line-clamp-2 text-sm text-muted">{e.description}</p>}
                  {e.dates && e.dates.length > 0 && (
                    <p className="mt-3 flex items-center gap-1.5 text-sm text-muted">
                      <CalendarDays className="h-4 w-4 text-royal" aria-hidden />
                      {e.dates.length} date{e.dates.length === 1 ? '' : 's'} listed
                    </p>
                  )}
                  <div className="mt-4 flex gap-4">
                    <Link to={`/exams/${e.slug}`} className="text-sm font-semibold text-royal hover:underline">
                      View details →
                    </Link>
                    {e.website && (
                      <a href={e.website.startsWith('http') ? e.website : `https://${e.website}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-sm font-semibold text-royal hover:underline">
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
