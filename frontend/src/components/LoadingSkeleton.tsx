/** Skeleton placeholders shown while TanStack Query is loading. */
export function LoadingSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="h-5 animate-pulse rounded bg-slate-200" style={{ width: `${92 - i * 9}%` }} />
      ))}
    </div>
  )
}

export function CollegeCardSkeleton() {
  return (
    <div className="card animate-pulse p-5" aria-busy="true" aria-label="Loading college">
      <div className="mb-3 h-6 w-3/4 rounded bg-slate-200" />
      <div className="mb-2 h-4 w-1/2 rounded bg-slate-200" />
      <div className="mb-4 h-4 w-2/3 rounded bg-slate-200" />
      <div className="flex gap-2">
        <div className="h-6 w-16 rounded-full bg-slate-200" />
        <div className="h-6 w-20 rounded-full bg-slate-200" />
      </div>
    </div>
  )
}
