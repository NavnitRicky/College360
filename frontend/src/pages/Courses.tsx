import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, Clock, GraduationCap } from 'lucide-react'
import { api } from '../lib/api'
import { COURSE_CATEGORIES } from '../lib/types'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Input, Select } from '../components/ui/input'
import { Badge } from '../components/ui/badge'
import { Card, CardContent } from '../components/ui/card'

export function CoursesPage() {
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(params.get('q') ?? '')
  const category = params.get('category') ?? ''

  const courses = useQuery({
    queryKey: ['courses', q, category],
    queryFn: () => api.listCourses(q || undefined, category || undefined),
  })

  return (
    <div className="container-x py-8">
      <h1 className="page-title">Courses</h1>
      <p className="page-subtitle">Browse courses offered by colleges across India.</p>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search courses…"
          aria-label="Search courses"
          className="min-w-0 flex-1"
        />
        <Select
          value={category}
          onChange={(e) => {
            const next = new URLSearchParams(params)
            if (e.target.value) next.set('category', e.target.value)
            else next.delete('category')
            setParams(next)
          }}
          aria-label="Course category"
          className="w-full min-w-0 sm:w-56"
        >
          <option value="">All categories</option>
          {COURSE_CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </Select>
      </div>

      <div className="mt-6">
        {courses.isPending ? (
          <LoadingSkeleton lines={6} />
        ) : courses.isError ? (
          <ErrorState error={courses.error} onRetry={() => courses.refetch()} title="Could not load courses" />
        ) : courses.data.data.length === 0 ? (
          <EmptyState
            title="No courses found"
            description="Try a different search term or category."
          />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {courses.data.data.map((course) => (
              <Card key={course.id} className="flex flex-col p-4 transition sm:p-5 hover:border-slate-300 hover:shadow-md">
                <CardContent className="flex flex-1 flex-col px-0 py-0">
                  <div className="flex items-start gap-3">
                    <span className="icon-chip">
                      <BookOpen className="h-5 w-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <Link to={`/courses/${course.id}`} className="break-words font-bold text-navy hover:text-royal">
                        {course.name}
                      </Link>
                      <p className="mt-0.5 text-sm text-muted">{course.degree ?? course.category}</p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Badge tone="violet">{course.category}</Badge>
                    {course.duration_years != null && (
                      <Badge tone="outline">
                        <Clock className="h-3 w-3" aria-hidden /> {course.duration_years} years
                      </Badge>
                    )}
                  </div>
                  {course.description && (
                    <p className="mt-3 line-clamp-2 text-sm text-muted">{course.description}</p>
                  )}
                  <Link
                    to={`/courses/${course.id}`}
                    className="mt-4 inline-flex min-h-10 items-center gap-1 text-sm font-medium text-royal hover:underline"
                  >
                    <GraduationCap className="h-4 w-4" aria-hidden /> View course details
                  </Link>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
