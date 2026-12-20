import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, Clock, GraduationCap, ListChecks } from 'lucide-react'
import { api } from '../lib/api'
import { Badge } from '../components/ui/badge'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Card, CardContent, CardHeader } from '../components/ui/card'

export function CourseDetailPage() {
  const { id = '' } = useParams()
  const course = useQuery({
    queryKey: ['course', id],
    queryFn: () => api.getCourse(id),
    enabled: !!id,
  })

  if (course.isPending) {
    return (
      <div className="container-x py-8"><LoadingSkeleton lines={6} /></div>
    )
  }
  if (course.isError || !course.data) {
    return (
      <div className="container-x py-8">
        <ErrorState error={course.error} onRetry={() => course.refetch()} title="Could not load this course" />
        <p className="mt-4 text-sm text-muted">
          <Link to="/courses" className="font-semibold text-royal hover:underline">← Back to Courses</Link>
        </p>
      </div>
    )
  }

  const c = course.data
  return (
    <div className="container-x py-8">
      <Link to="/courses" className="text-sm font-semibold text-royal hover:underline">← Back to Courses</Link>
      <div className="card mt-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start gap-3">
          <span className="icon-chip-lg">
            <BookOpen className="h-6 w-6" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="page-title">{c.name}</h1>
            <p className="mt-1 break-words text-slate-600">{c.degree ?? c.category}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Badge tone="violet">{c.category}</Badge>
          {c.duration_years != null && (
            <Badge tone="outline"><Clock className="h-3 w-3" aria-hidden /> {c.duration_years} years</Badge>
          )}
        </div>
        {c.description ? (
          <p className="mt-5 leading-relaxed text-ink">{c.description}</p>
        ) : (
          <p className="mt-5 text-muted">No description available for this course yet.</p>
        )}
        {c.eligibility && (
          <p className="mt-4 text-sm"><span className="font-semibold text-ink">Eligibility: </span><span className="text-muted">{c.eligibility}</span></p>
        )}
      </div>

      <div className="mt-6 grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Specializations" />
          <CardContent>
            {c.specializations && c.specializations.length > 0 ? (
              <ul className="space-y-2">
                {c.specializations.map((s) => (
                  <li key={s.id} className="flex items-start gap-2 text-sm">
                    <ListChecks className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                    <span className="min-w-0 break-words"><span className="font-semibold text-ink">{s.name}</span>{s.description ? ` — ${s.description}` : ''}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No specializations listed" description="Specializations for this course have not been added yet." />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader title="Entrance exams" />
          <CardContent>
            {c.entrance_exams && c.entrance_exams.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {c.entrance_exams.map((e) => (
                  <Badge key={e} tone="blue">{e}</Badge>
                ))}
              </div>
            ) : (
              <EmptyState title="No entrance exams listed" description="Accepted entrance exams for this course have not been listed yet." />
            )}
            <Link to="/exams" className="mt-4 inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-royal hover:underline">
              <GraduationCap className="h-4 w-4" aria-hidden /> Browse all entrance exams
            </Link>
          </CardContent>
        </Card>
      </div>

      <p className="mt-6 text-sm text-muted">
        Looking for colleges that offer this course?{' '}
        <Link to={`/explore?course=${encodeURIComponent(c.name)}`} className="font-semibold text-royal hover:underline">
          Search colleges offering {c.name} →
        </Link>
      </p>
    </div>
  )
}
