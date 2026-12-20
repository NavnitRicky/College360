import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Award, CalendarDays, ExternalLink } from 'lucide-react'
import { api } from '../lib/api'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Input, Select } from '../components/ui/input'
import { Badge } from '../components/ui/badge'
import { Card, CardContent } from '../components/ui/card'
import { DemoBadgeIf } from '../components/DemoBadge'

const CATEGORIES = ['Government', 'Private', 'Merit-based', 'Need-based', 'State', 'Institutional']

export function ScholarshipsPage() {
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const scholarships = useQuery({
    queryKey: ['scholarships', q, category],
    queryFn: () => api.listScholarships(q || undefined, category || undefined),
  })

  return (
    <div className="container-x py-8">
      <h1 className="page-title">Scholarships</h1>
      <p className="page-subtitle">
        Scholarships and funding opportunities. Always confirm eligibility and deadlines on the official provider page.
      </p>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search scholarships…" aria-label="Search scholarships" className="min-w-0 flex-1" />
        <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Scholarship category" className="w-full min-w-0 sm:w-56">
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </Select>
      </div>

      <div className="mt-6">
        {scholarships.isPending ? (
          <LoadingSkeleton lines={6} />
        ) : scholarships.isError ? (
          <ErrorState error={scholarships.error} onRetry={() => scholarships.refetch()} title="Could not load scholarships" />
        ) : scholarships.data.data.length === 0 ? (
          <EmptyState title="No scholarships found" description="Try a different search term or category." />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {scholarships.data.data.map((s) => (
              <Card key={s.id} className="p-4 transition sm:p-5 hover:border-slate-300 hover:shadow-md">
                <CardContent className="px-0 py-0">
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet">
                      <Award className="h-5 w-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <Link to={`/scholarships/${s.id}`} className="break-words font-bold text-navy hover:text-royal">{s.name}</Link>
                      <p className="mt-0.5 break-words text-sm text-muted">{s.provider ?? 'Provider not listed'}</p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {s.category && <Badge tone="violet">{s.category}</Badge>}
                    <DemoBadgeIf status={s.verification_status} />
                  </div>
                  {s.benefits && <p className="mt-3 line-clamp-2 text-sm text-muted">{s.benefits}</p>}
                  {s.deadline && (
                    <p className="mt-3 flex items-start gap-1.5 text-sm text-muted">
                      <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                      Deadline: {new Date(s.deadline).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
                    </p>
                  )}
                  <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1">
                    <Link to={`/scholarships/${s.id}`} className="inline-flex min-h-10 items-center text-sm font-semibold text-royal hover:underline">View details →</Link>
                    {s.official_link && (
                      <a href={s.official_link} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-royal hover:underline">
                        Official page <ExternalLink className="h-3.5 w-3.5" aria-hidden />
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
