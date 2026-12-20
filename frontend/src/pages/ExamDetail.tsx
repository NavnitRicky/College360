import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, ClipboardList, ExternalLink } from 'lucide-react'
import { api } from '../lib/api'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { DemoBadgeIf } from '../components/DemoBadge'
import { Card, CardContent, CardHeader } from '../components/ui/card'

export function ExamDetailPage() {
  const { slug = '' } = useParams()
  const exam = useQuery({
    queryKey: ['exam', slug],
    queryFn: () => api.getExam(slug),
    enabled: !!slug,
  })

  if (exam.isPending) {
    return (
      <div className="container-x py-8"><LoadingSkeleton lines={6} /></div>
    )
  }
  if (exam.isError || !exam.data) {
    return (
      <div className="container-x py-8">
        <ErrorState error={exam.error} onRetry={() => exam.refetch()} title="Could not load this exam" />
        <p className="mt-4 text-sm text-muted">
          <Link to="/exams" className="font-semibold text-royal hover:underline">← Back to Exams</Link>
        </p>
      </div>
    )
  }

  const e = exam.data
  const upcoming = (e.dates ?? []).filter((d) => new Date(d.event_date) >= new Date())
  const past = (e.dates ?? []).filter((d) => new Date(d.event_date) < new Date())

  return (
    <div className="container-x py-8">
      <Link to="/exams" className="text-sm font-semibold text-royal hover:underline">← Back to Exams</Link>
      <div className="card mt-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start gap-3">
          <span className="icon-chip-lg">
            <ClipboardList className="h-6 w-6" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="page-title">{e.name}</h1>
            <p className="mt-1 break-words text-slate-600">{e.conducting_body ?? 'Conducting body not listed'}</p>
          </div>
        </div>
        <div className="mt-3"><DemoBadgeIf status={e.verification_status} /></div>
        {e.description && <p className="mt-4 leading-relaxed text-ink">{e.description}</p>}
        {e.eligibility && (
          <p className="mt-4 text-sm"><span className="font-semibold text-ink">Eligibility: </span><span className="text-muted">{e.eligibility}</span></p>
        )}
        {e.exam_pattern && (
          <p className="mt-2 text-sm"><span className="font-semibold text-ink">Exam pattern: </span><span className="text-muted">{e.exam_pattern}</span></p>
        )}
        {e.website && (
          <a href={e.website.startsWith('http') ? e.website : `https://${e.website}`} target="_blank" rel="noreferrer" className="mt-4 inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-royal hover:underline">
            Official website <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        )}
      </div>

      <Card className="mt-6">
        <CardHeader title="Important dates" subtitle="Verify every date on the official exam website before planning around it." />
        <CardContent>
          {!e.dates || e.dates.length === 0 ? (
            <EmptyState
              title="No dates listed yet"
              description="Important dates for this exam have not been published here. Check the official exam website."
            />
          ) : (
            <>
              {upcoming.length > 0 && (
                <ul className="space-y-3">
                  {upcoming.map((d) => (
                    <li key={d.id} className="flex items-start gap-3 border-b border-slate-100 pb-3">
                      <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                      <div className="min-w-0">
                        <p className="break-words font-semibold text-ink">{d.event_name}</p>
                        <p className="text-sm text-muted">
                          {new Date(d.event_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
                          {d.description ? ` — ${d.description}` : ''}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {past.length > 0 && (
                <p className="mt-4 text-xs text-muted">
                  {past.length} past date{past.length === 1 ? '' : 's'} not shown.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
