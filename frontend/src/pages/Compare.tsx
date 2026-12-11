import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkCheck, Scale, Trash2, X } from 'lucide-react'
import { api } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { COMPARE_MAX, COMPARE_MIN, getCompareIds, setCompareIds } from '../lib/compare'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { DemoBadgeIf } from '../components/DemoBadge'
import { Badge } from '../components/ui/badge'

/** Compare 2–5 colleges side by side. Selection lives in localStorage
 *  (lib/compare.ts); data comes from GET /api/compare. */
export function ComparePage() {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [ids, setIds] = useState<string[]>(() => getCompareIds())
  const [name, setName] = useState('')
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Keep the local list in sync if another tab/page changed it.
  useEffect(() => {
    setIds(getCompareIds())
  }, [])

  const compare = useQuery({
    queryKey: ['compare', ids],
    queryFn: () => api.compare(ids),
    enabled: ids.length >= COMPARE_MIN,
  })

  const colleges = useMemo(() => compare.data?.data ?? [], [compare.data])

  const remove = (id: string) => {
    const next = ids.filter((x) => x !== id)
    setIds(next)
    setCompareIds(next)
  }

  const saveComparison = async () => {
    if (!user) {
      setSaveMsg('Log in to save this comparison.')
      return
    }
    const token = await getToken()
    if (!token) {
      setSaveMsg('Log in to save this comparison.')
      return
    }
    if (!name.trim()) {
      setSaveMsg('Give the comparison a name first.')
      return
    }
    setSaving(true)
    try {
      await api.saveComparison(token, name.trim(), ids)
      await queryClient.invalidateQueries({ queryKey: ['comparisons'] })
      setSaveMsg('Comparison saved — find it on your Dashboard.')
      setName('')
    } catch (e) {
      setSaveMsg(e instanceof Error ? e.message : 'Could not save the comparison.')
    } finally {
      setSaving(false)
    }
  }

  // Rows of the side-by-side table; a row is "different" when values vary.
  const rows: { label: string; get: (c: (typeof colleges)[number]) => string; demo: (c: (typeof colleges)[number]) => boolean }[] = [
    { label: 'Type', get: (c) => c.type, demo: () => false },
    { label: 'Location', get: (c) => `${c.city}, ${c.state}`, demo: () => false },
    { label: 'Established', get: (c) => (c.established_year ? String(c.established_year) : 'Not listed'), demo: () => false },
    { label: 'Affiliation', get: (c) => c.affiliation ?? 'Not listed', demo: () => false },
    { label: 'NIRF rank', get: (c) => (c.nirf_rank != null ? String(c.nirf_rank) : 'Not listed'), demo: (c) => c.verification_status === 'demo' },
    { label: 'NAAC grade', get: (c) => c.naac_grade ?? 'Not listed', demo: () => false },
    { label: 'Hostel', get: (c) => (c.hostel_available ? 'Available' : 'Not listed'), demo: () => false },
    {
      label: 'Courses offered',
      get: (c) => (c.courses.length > 0 ? String(c.courses.length) : 'None listed'),
      demo: () => false,
    },
    {
      label: 'Lowest annual fee',
      get: (c) => {
        const fees = c.courses.map((x) => x.fees_annual).filter((f): f is number => f != null)
        return fees.length ? `₹${Math.min(...fees).toLocaleString('en-IN')}` : 'Not listed'
      },
      demo: (c) => c.courses.some((x) => x.verification_status === 'demo'),
    },
  ]

  return (
    <div className="container-x py-8">
      <h1 className="page-title flex items-center gap-2">
        <Scale className="h-7 w-7 text-royal" aria-hidden /> Compare colleges
      </h1>
      <p className="page-subtitle">
        Compare {COMPARE_MIN}–{COMPARE_MAX} colleges side by side. Add colleges from Explore or a college page.
      </p>

      {ids.length < COMPARE_MIN ? (
        <div className="mt-6">
          <EmptyState
            title={`Select at least ${COMPARE_MIN} colleges to compare`}
            description={`You have ${ids.length} selected. Browse Explore and tick “Add to compare” on college cards, or use “Add to compare” on a college page.`}
            action={
              <Link to="/explore">
                <Button>Browse colleges</Button>
              </Link>
            }
          />
          {ids.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {ids.map((id) => (
                <Badge key={id} tone="outline">
                  {id.slice(0, 8)}…
                  <button type="button" onClick={() => remove(id)} aria-label="Remove from compare" className="ml-1">
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </Badge>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-6">
          {compare.isPending ? (
            <LoadingSkeleton lines={8} />
          ) : compare.isError ? (
            <ErrorState error={compare.error} onRetry={() => compare.refetch()} title="Could not load the comparison" />
          ) : (
            <>
              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
                <table className="w-full min-w-[640px] border-collapse text-sm">
                  <caption className="sr-only">
                    Side-by-side comparison of the selected colleges. Rows where the colleges differ are highlighted.
                  </caption>
                  <thead>
                    <tr className="bg-navy text-white">
                      <th className="p-4 text-left font-semibold">Criteria</th>
                      {colleges.map((c) => (
                        <th key={c.id} className="p-4 text-left align-top">
                          <Link to={`/colleges/${c.slug}`} className="font-bold text-white hover:underline">
                            {c.name}
                          </Link>
                          <button
                            type="button"
                            onClick={() => remove(c.id)}
                            className="mt-1 flex items-center gap-1 text-xs text-slate-300 hover:text-white"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden /> Remove
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const values = colleges.map((c) => row.get(c))
                      const differs = new Set(values).size > 1
                      return (
                        <tr key={row.label} className={`border-t border-slate-100 ${differs ? 'bg-amber-50/60' : ''}`}>
                          <th className="p-4 text-left font-semibold text-ink">
                            {row.label}
                            {differs && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">differs</span>}
                          </th>
                          {colleges.map((c) => (
                            <td key={c.id} className="p-4 align-top">
                              <span className={differs ? 'font-semibold text-ink' : 'text-muted'}>{row.get(c)}</span>
                              {row.demo(c) && <div className="mt-1"><DemoBadgeIf status="demo" /></div>}
                            </td>
                          ))}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <div className="card mt-6 flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <label htmlFor="compare-name" className="label">Save this comparison (optional)</label>
                  <Input
                    id="compare-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. My top 3 engineering colleges"
                  />
                </div>
                <Button onClick={saveComparison} disabled={saving}>
                  <BookmarkCheck className="h-4 w-4" aria-hidden /> {saving ? 'Saving…' : 'Save comparison'}
                </Button>
              </div>
              {saveMsg && (
                <p className="mt-3 text-sm text-muted" role="status">
                  {saveMsg} {!user && <Link to="/login" className="font-semibold text-royal hover:underline">Log in</Link>}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
