import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from './ui/button'

export function Pagination({
  page,
  totalPages,
  onPage,
}: {
  page: number
  totalPages: number
  onPage: (page: number) => void
}) {
  if (totalPages <= 1) return null
  const pages: number[] = []
  const start = Math.max(1, Math.min(page - 2, totalPages - 4))
  for (let p = start; p <= Math.min(totalPages, start + 4); p++) pages.push(p)
  return (
    <nav aria-label="Pagination" className="mt-8 flex flex-col items-center gap-3 sm:flex-row sm:justify-between">
      <p className="text-sm text-muted" aria-live="polite">
        Page {page} of {totalPages}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-1">
      <Button variant="outline" size="sm" className="min-h-10 min-w-10" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
        <ChevronLeft className="h-4 w-4" />
      </Button>
      {pages.map((p) => (
        <Button
          key={p}
          variant={p === page ? 'primary' : 'outline'}
          size="sm"
          onClick={() => onPage(p)}
          aria-current={p === page ? 'page' : undefined}
          className="min-h-10 min-w-10"
        >
          {p}
        </Button>
      ))}
      <Button
        variant="outline"
        size="sm"
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
        aria-label="Next page"
        className="min-h-10 min-w-10"
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
      </div>
    </nav>
  )
}
