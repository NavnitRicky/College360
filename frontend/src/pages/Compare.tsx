import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkCheck, ExternalLink, Plus, Scale, Trash2, Trophy, X } from 'lucide-react'
import { api } from '../lib/api'
import { verificationDisplayLabel } from '../lib/labels'
import { streamLabel, streamList, type CompareCollege } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { COMPARE_MAX, COMPARE_MIN, clearCompareIds, getCompareIds, removeCompareId } from '../lib/compare'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { DemoBadgeIf } from '../components/DemoBadge'
import { Badge } from '../components/ui/badge'

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`
const NOT_LISTED = 'Not listed'

function locationOf(c: CompareCollege) {
  return [...new Set([c.city, c.district, c.state].filter(Boolean))].join(', ')
}

/** Lowest listed annual fee + whether it is demo data. Verified starting_fee wins. */
function lowestFee(c: CompareCollege): { value: number; demo: boolean; verified: boolean } | null {
  if (c.starting_fee_verified && c.starting_fee != null) {
    return { value: c.starting_fee, demo: false, verified: true }
  }
  const candidates: { value: number; demo: boolean }[] = []
  for (const course of c.courses ?? []) {
    if (course.fees_annual != null) {
      candidates.push({ value: course.fees_annual, demo: course.verification_status === 'demo' })
    }
  }
  for (const fee of [...(c.college_fees ?? []), ...(c.fees ?? [])]) {
    if (fee.tuition_annual != null) {
      candidates.push({ value: fee.tuition_annual, demo: fee.verification_status === 'demo' })
    }
  }
  if (candidates.length === 0) return null
  const best = candidates.reduce((a, b) => (b.value < a.value ? b : a))
  return { ...best, verified: false }
}

/** Latest placement row (placement_rows preferred, falls back to placements). */
function latestPlacement(c: CompareCollege) {
  const rows = (c.placement_rows?.length ? c.placement_rows : c.placements) ?? []
  return rows[0] ?? null
}

function facilityNames(c: CompareCollege): string[] {
  return (c.facilities ?? [])
    .map((f) => (typeof f === 'string' ? f : f.available === false ? null : f.name))
    .filter((n): n is string => !!n)
}

function officialLinks(c: CompareCollege): { label: string; url: string }[] {
  const out: { label: string; url: string }[] = []
  if (c.website) out.push({ label: 'Official website', url: c.website })
  const links = c.links
  if (Array.isArray(links)) {
    for (const l of links) {
      if (l.url && l.url !== c.website) {
        out.push({ label: l.label || l.title || l.link_type || l.type || 'Official link', url: l.url })
      }
    }
  } else if (links && typeof links === 'object') {
    for (const [k, v] of Object.entries(links)) {
      if (v && v !== c.website) out.push({ label: k.replace(/[_-]+/g, ' '), url: v })
    }
  }
  return out
}

function admissionText(c: CompareCollege): { text: string; demo: boolean } {
  const rows = Array.isArray(c.admission_info)
    ? c.admission_info
    : c.admission_info
      ? [c.admission_info]
      : []
  if (rows.length === 0) {
    // Fall back to eligibility/exams already on the course rows.
    const elig = [...new Set((c.courses ?? []).map((x) => x.eligibility).filter(Boolean))]
    return elig.length
      ? { text: elig.slice(0, 2).join(' · '), demo: false }
      : { text: NOT_LISTED, demo: false }
  }
  const parts: string[] = []
  for (const r of rows.slice(0, 3)) {
    const bits = [
      r.course_name,
      r.eligibility,
      r.entrance_exam || r.exam_name ? `Exam: ${r.entrance_exam || r.exam_name}` : null,
      r.admission_process || r.process,
      r.application_deadline || r.deadline ? `Deadline: ${r.application_deadline || r.deadline}` : null,
    ].filter(Boolean)
    if (bits.length) parts.push(bits.join(' — '))
  }
  return {
    text: parts.length ? parts.join('\n') : NOT_LISTED,
    demo: rows.some((r) => r.verification_status === 'demo'),
  }
}

function scholarshipText(c: CompareCollege): { text: string; demo: boolean } {
  const names = (c.scholarships ?? [])
    .map((s) => (typeof s === 'string' ? s : [s.name, s.benefits].filter(Boolean).join(' — ')))
    .filter(Boolean)
  if (names.length) {
    return {
      text: names.slice(0, 4).join('\n'),
      demo: (c.scholarships ?? []).some((s) => typeof s !== 'string' && s.verification_status === 'demo'),
    }
  }
  const rows = Array.isArray(c.admission_info)
    ? c.admission_info
    : c.admission_info
      ? [c.admission_info]
      : []
  const fromAdmission = rows.map((r) => r.scholarships || r.scholarship_info).filter(Boolean)
  return fromAdmission.length
    ? { text: fromAdmission.join('\n'), demo: rows.some((r) => r.verification_status === 'demo') }
    : { text: NOT_LISTED, demo: false }
}

interface Row {
  label: string
  /** Plain value — drives the "differs" highlight. */
  get: (c: CompareCollege) => string
  demo?: (c: CompareCollege) => boolean
  /** Optional rich rendering (links, lists). */
  render?: (c: CompareCollege) => ReactNode
  /** College id with the best real (non-demo) value, if any. */
  bestId?: string | null
  bestLabel?: string
}

/** Id of the college with the best non-demo numeric value (min or max). */
function bestOf(
  colleges: CompareCollege[],
  value: (c: CompareCollege) => number | null,
  mode: 'min' | 'max',
): string | null {
  let bestId: string | null = null
  let bestVal: number | null = null
  for (const c of colleges) {
    const v = value(c)
    if (v == null) continue
    if (bestVal == null || (mode === 'min' ? v < bestVal : v > bestVal)) {
      bestVal = v
      bestId = c.id
    }
  }
  // Only highlight when at least two real values compete.
  const competing = colleges.filter((c) => value(c) != null).length
  return competing >= 2 ? bestId : null
}

/** Compare 2–5 colleges side by side. Selection lives in localStorage
 *  (lib/compare.ts); data comes from GET /api/compare. */
export function ComparePage() {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [ids, setIds] = useState<string[]>(() => getCompareIds())
  const [name, setName] = useState('')
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setIds(getCompareIds())
  }, [])

  const compare = useQuery({
    queryKey: ['compare', ids],
    queryFn: () => api.compare(ids),
    enabled: ids.length >= COMPARE_MIN,
  })

  const colleges = useMemo(() => compare.data?.data ?? [], [compare.data])

  const remove = (id: string) => setIds(removeCompareId(id))
  const clearAll = () => setIds(clearCompareIds())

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

  const rows: Row[] = useMemo(() => {
    const list = (items: string[], empty = NOT_LISTED) => (items.length ? items.join(', ') : empty)
    return [
      {
        label: 'Type',
        get: (c) => (c.type === 'government' ? 'Government' : c.type[0].toUpperCase() + c.type.slice(1)),
      },
      {
        label: 'Streams',
        get: (c) => list(streamList(c.stream).map(streamLabel)),
      },
      { label: 'Location', get: locationOf },
      {
        label: 'Established',
        get: (c) => (c.established_year ? String(c.established_year) : NOT_LISTED),
      },
      {
        label: 'University / affiliation',
        get: (c) => c.university_name || c.university || c.affiliation || NOT_LISTED,
      },
      {
        label: 'Accreditation',
        get: (c) => {
          const bits = [
            c.naac_grade ? `NAAC ${c.naac_grade}` : null,
            c.ugc_recognized ? 'UGC recognized' : null,
            c.aicte_approved ? 'AICTE approved' : null,
            ...(c.accreditations ?? []).map((a) =>
              [a.body || a.name, a.grade || a.status].filter(Boolean).join(' '),
            ),
          ].filter(Boolean) as string[]
          return list([...new Set(bits)])
        },
        demo: (c) => (c.accreditations ?? []).some((a) => a.verification_status === 'demo'),
      },
      {
        label: 'NIRF rank',
        get: (c) => (c.nirf_rank != null ? String(c.nirf_rank) : NOT_LISTED),
        demo: (c) => c.verification_status === 'demo' && c.nirf_rank != null,
        // Best only from real (non-demo) ranks.
        bestId: bestOf(colleges, (c) => (c.verification_status === 'demo' ? null : c.nirf_rank ?? null), 'min'),
        bestLabel: 'Best NIRF',
      },
      {
        label: 'Other rankings',
        get: (c) =>
          list(
            (c.rankings ?? [])
              .filter((r) => r.rank != null)
              .map(
                (r) =>
                  `${r.body || r.source || r.name || 'Ranking'}${r.category ? ` (${r.category})` : ''}: ${r.rank}${r.year || r.academic_year ? ` (${r.year || r.academic_year})` : ''}`,
              ),
          ),
        demo: (c) => (c.rankings ?? []).some((r) => r.verification_status === 'demo'),
      },
      {
        label: 'Courses',
        get: (c) => {
          const popular = (c.popular_courses ?? []).filter(Boolean)
          if (popular.length) return popular.slice(0, 6).join(', ')
          const names = [...new Set((c.courses ?? []).map((x) => x.course_name).filter(Boolean))]
          return names.length
            ? `${names.slice(0, 6).join(', ')}${names.length > 6 ? ` (+${names.length - 6} more)` : ''}`
            : 'None listed'
        },
      },
      {
        label: 'Courses offered (count)',
        get: (c) => ((c.courses ?? []).length > 0 ? String(c.courses.length) : 'None listed'),
      },
      {
        label: 'Lowest annual fee',
        get: (c) => {
          const fee = lowestFee(c)
          if (!fee) return NOT_LISTED
          return `${inr(fee.value)} / year${fee.verified ? ' (verified)' : ''}`
        },
        demo: (c) => lowestFee(c)?.demo ?? false,
        // Best only from verified / non-demo fees.
        bestId: bestOf(
          colleges,
          (c) => {
            const fee = lowestFee(c)
            return fee && !fee.demo ? fee.value : null
          },
          'min',
        ),
        bestLabel: 'Lowest fee',
      },
      {
        label: 'Hostel',
        get: (c) => (c.hostel_available ? 'Available' : NOT_LISTED),
      },
      {
        label: 'Placements',
        get: (c) => {
          const p = latestPlacement(c)
          if (!p) return NOT_LISTED
          const bits = [
            p.average_package_lpa != null ? `Avg ${p.average_package_lpa} LPA` : null,
            p.highest_package_lpa != null ? `Highest ${p.highest_package_lpa} LPA` : null,
            p.median_package_lpa != null ? `Median ${p.median_package_lpa} LPA` : null,
            p.placement_percentage != null ? `${p.placement_percentage}% placed` : null,
            p.academic_year ? `(${p.academic_year})` : null,
          ].filter(Boolean)
          return bits.length ? bits.join(' · ') : NOT_LISTED
        },
        demo: (c) => latestPlacement(c)?.verification_status === 'demo',
        // Best only from real (non-demo) average packages.
        bestId: bestOf(
          colleges,
          (c) => {
            const p = latestPlacement(c)
            return p && p.verification_status !== 'demo' ? p.average_package_lpa ?? null : null
          },
          'max',
        ),
        bestLabel: 'Best avg package',
      },
      {
        label: 'Infrastructure & facilities',
        get: (c) => list(facilityNames(c).slice(0, 10)),
        demo: (c) =>
          (c.facilities ?? []).some((f) => typeof f !== 'string' && f.verification_status === 'demo'),
      },
      {
        label: 'Scholarships',
        get: (c) => scholarshipText(c).text,
        demo: (c) => scholarshipText(c).demo,
      },
      {
        label: 'Admission requirements',
        get: (c) => admissionText(c).text,
        demo: (c) => admissionText(c).demo,
      },
      {
        label: 'Direct application',
        get: (c) =>
          c.participating
            ? 'Apply directly on College360'
            : 'Via official college portal (see links)',
      },
      {
        label: 'Official links',
        get: (c) => list(officialLinks(c).map((l) => l.label)),
        render: (c) => {
          const links = officialLinks(c)
          if (links.length === 0) return <span className="text-muted">{NOT_LISTED}</span>
          return (
            <ul className="space-y-1">
              {links.map((l) => (
                <li key={`${l.label}-${l.url}`}>
                  <a
                    href={l.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 break-words font-medium text-royal hover:underline"
                  >
                    {l.label} <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
                  </a>
                </li>
              ))}
            </ul>
          )
        },
      },
      {
        label: 'Data verification',
        get: (c) =>
          c.verification_status === 'demo'
            ? 'Demo data — not verified'
            : [verificationDisplayLabel(c.verification_status, c.verification_label), c.source_name]
                .filter(Boolean)
                .join(' · '),
      },
    ]
  }, [colleges])

  return (
    <div className="container-x py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
          <h1 className="page-title flex items-center gap-2">
            <Scale className="h-7 w-7 shrink-0 text-royal" aria-hidden /> Compare colleges
          </h1>
          <p className="page-subtitle">
            Compare {COMPARE_MIN}–{COMPARE_MAX} colleges side by side — fees, rankings, placements,
            facilities and admission requirements. “Best” highlights use verified/non-demo data only.
          </p>
        </div>
        {ids.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {ids.length < COMPARE_MAX && (
              <Link to="/explore">
                <Button variant="outline" size="sm">
                  <Plus className="h-4 w-4" aria-hidden /> Add college
                </Button>
              </Link>
            )}
            <Button variant="ghost" size="sm" onClick={clearAll}>
              Clear all
            </Button>
          </div>
        )}
      </div>

      {ids.length < COMPARE_MIN ? (
        <div className="mt-6">
          <EmptyState
            title={`Select at least ${COMPARE_MIN} colleges to compare`}
            description={`You have ${ids.length} selected. Browse Explore and use “Compare” on college cards, or “Add to compare” on a college page.`}
            action={
              <Link to="/explore">
                <Button>Browse colleges</Button>
              </Link>
            }
          />
          {ids.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted">Selected:</span>
              {ids.map((id) => (
                <Badge key={id} tone="outline">
                  {id.slice(0, 8)}…
                  <button
                    type="button"
                    onClick={() => remove(id)}
                    aria-label="Remove from compare"
                    className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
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
          ) : colleges.length === 0 ? (
            <EmptyState
              title="These colleges could not be loaded"
              description="The selected colleges may have been removed. Clear the selection and pick colleges from Explore."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="outline" onClick={clearAll}>Clear selection</Button>
                  <Link to="/explore">
                    <Button>Browse colleges</Button>
                  </Link>
                </div>
              }
            />
          ) : (
            <>
              {colleges.length < ids.length && (
                <p className="mb-4 rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-800" role="status">
                  {ids.length - colleges.length} selected college(s) could not be loaded and are not
                  shown — they may have been removed.
                </p>
              )}
              <p className="mb-2 text-xs text-muted lg:hidden">Scroll sideways to see all colleges — criteria stay pinned.</p>
              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
                <table
                  className="w-full border-collapse text-sm"
                >
                  <caption className="sr-only">
                    Side-by-side comparison of the selected colleges. Rows where the colleges differ
                    are highlighted, and the best verified fee, NIRF rank and average package are marked.
                  </caption>
                  <thead>
                    <tr className="bg-gradient-to-r from-navy to-indigo text-white">
                      <th className="sticky left-0 z-20 w-[120px] min-w-[120px] break-words bg-navy p-3 text-left align-top font-semibold shadow-[2px_0_6px_rgba(11,31,75,0.25)] sm:w-[180px] sm:min-w-[180px] sm:p-4">
                        Criteria
                        <span className="mt-1 block text-xs font-normal text-white/70">
                          {colleges.length} of {COMPARE_MAX} colleges
                        </span>
                      </th>
                      {colleges.map((c) => (
                        <th key={c.id} className="min-w-[200px] p-3 text-left align-top sm:min-w-[240px] sm:p-4">
                          <div className="flex items-start gap-3">
                            {c.logo_url ? (
                              <img
                                src={c.logo_url}
                                alt=""
                                className="h-10 w-10 shrink-0 rounded-lg bg-white object-contain p-1"
                                loading="lazy"
                                onError={(e) => {
                                  ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                                }}
                              />
                            ) : null}
                            <div className="min-w-0">
                              <Link to={`/colleges/${c.slug}`} className="break-words font-bold leading-snug text-white hover:underline">
                                {c.name}
                              </Link>
                              <p className="mt-0.5 text-xs font-normal text-white/70">{locationOf(c)}</p>
                            </div>
                          </div>
                          <div className="mt-2">
                            <DemoBadgeIf status={c.verification_status} />
                          </div>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <Link
                              to={`/colleges/${c.slug}`}
                              className="inline-flex min-h-9 items-center rounded-lg bg-white px-2.5 py-1 text-xs font-bold text-navy transition hover:bg-navy-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                            >
                              View details
                            </Link>
                            <button
                              type="button"
                              onClick={() => remove(c.id)}
                              aria-label={`Remove ${c.name} from compare`}
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-white/40 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden /> Remove
                            </button>
                          </div>
                        </th>
                      ))}
                      {colleges.length < COMPARE_MAX && (
                        <th className="min-w-[140px] p-3 text-left align-top sm:min-w-[180px] sm:p-4">
                          <Link
                            to="/explore"
                            className="flex h-full min-h-[96px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/40 px-3 py-4 text-center text-sm font-medium text-white transition hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                          >
                            <Plus className="h-5 w-5" aria-hidden />
                            Add a college
                            <span className="text-xs font-normal text-white/70">from Explore</span>
                          </Link>
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const values = colleges.map((c) => row.get(c))
                      const differs = new Set(values).size > 1
                      return (
                        <tr key={row.label} className={`border-t border-slate-100 ${differs ? 'bg-amber-50/50' : ''}`}>
                          <th
                            scope="row"
                            className={`sticky left-0 z-10 w-[120px] min-w-[120px] break-words p-3 text-left align-top font-semibold text-ink shadow-[2px_0_6px_rgba(11,31,75,0.08)] sm:w-[180px] sm:min-w-[180px] sm:p-4 ${
                              differs ? 'bg-amber-50' : 'bg-white'
                            }`}
                          >
                            {row.label}
                            {differs && (
                              <span className="mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800 sm:ml-2 sm:mt-0">
                                differs
                              </span>
                            )}
                          </th>
                          {colleges.map((c) => {
                            const isBest = row.bestId === c.id
                            return (
                              <td
                                key={c.id}
                                className={`min-w-[200px] p-3 align-top sm:min-w-[240px] sm:p-4 ${isBest ? 'bg-green-50' : ''}`}
                              >
                                {row.render ? (
                                  row.render(c)
                                ) : (
                                  <span
                                    className={`whitespace-pre-line break-words ${
                                      row.get(c) === NOT_LISTED
                                        ? 'text-muted'
                                        : differs || isBest
                                          ? 'font-semibold text-ink'
                                          : 'text-muted'
                                    }`}
                                  >
                                    {row.get(c)}
                                  </span>
                                )}
                                {isBest && (
                                  <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 align-middle text-[11px] font-bold text-green-800 sm:ml-2 sm:mt-0">
                                    <Trophy className="h-3 w-3" aria-hidden /> {row.bestLabel ?? 'Best'}
                                  </span>
                                )}
                                {row.demo?.(c) && (
                                  <div className="mt-1.5">
                                    <DemoBadgeIf status="demo" />
                                  </div>
                                )}
                              </td>
                            )
                          })}
                          {colleges.length < COMPARE_MAX && <td className="min-w-[140px] p-3 sm:min-w-[180px] sm:p-4" aria-hidden />}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <div className="card mt-6 flex flex-col gap-3 p-4 sm:flex-row sm:items-end sm:p-5">
                <div className="min-w-0 flex-1">
                  <label htmlFor="compare-name" className="label">Save this comparison (optional)</label>
                  <Input
                    id="compare-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. My top 3 engineering colleges"
                  />
                </div>
                <Button onClick={saveComparison} disabled={saving} className="w-full sm:w-auto">
                  <BookmarkCheck className="h-4 w-4" aria-hidden /> {saving ? 'Saving…' : 'Save comparison'}
                </Button>
              </div>
              {saveMsg && (
                <p className="mt-3 text-sm text-muted" role="status">
                  {saveMsg}{' '}
                  {!user && (
                    <Link to="/login" className="font-semibold text-royal hover:underline">
                      Log in
                    </Link>
                  )}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
