// Placement trend chart — pure SVG, drawn ONLY from real placement rows
// passed in by the caller. No chart library, no invented points: a series
// with no numeric values is omitted entirely, and missing years are gaps
// (the line simply connects the years that do have data).
import type { PlacementRow } from '../lib/apiCollegeProfile'

type SeriesKey = 'highest_package_lpa' | 'average_package_lpa' | 'median_package_lpa'

const SERIES: { key: SeriesKey; label: string; color: string }[] = [
  { key: 'highest_package_lpa', label: 'Highest package', color: '#7C3AED' },
  { key: 'average_package_lpa', label: 'Average package', color: '#2563EB' },
  { key: 'median_package_lpa', label: 'Median package', color: '#06B6D4' },
]

function yearSortValue(row: PlacementRow): number {
  const m = String(row.academic_year ?? '').match(/\d{4}/)
  return m ? Number(m[0]) : 0
}

/**
 * One point per academic year. Department-wise rows for the same year are
 * NOT averaged into a fake overall figure — when several rows share a
 * year, the row without a department (the overall report) wins; if every
 * row is department-wise, the chart is skipped (returns null) and the
 * caller shows the department table instead.
 */
export function overallPlacementRows(rows: PlacementRow[]): PlacementRow[] {
  const byYear = new Map<string, PlacementRow>()
  for (const row of rows) {
    const year = row.academic_year ?? '—'
    const existing = byYear.get(year)
    if (!existing || (existing.department && !row.department)) byYear.set(year, row)
  }
  return [...byYear.values()]
    .filter((r) => !r.department)
    .sort((a, b) => yearSortValue(a) - yearSortValue(b))
}

export function PlacementChart({ rows }: { rows: PlacementRow[] }) {
  const data = overallPlacementRows(rows)
  const hasPackages = data.some((r) => SERIES.some((s) => r[s.key] != null))
  const hasPercent = data.some((r) => r.placement_percentage != null)
  if (data.length === 0 || (!hasPackages && !hasPercent)) return null

  const W = 720
  const H = 300
  const pad = { top: 24, right: hasPercent && hasPackages ? 52 : 24, bottom: 44, left: 52 }
  const innerW = W - pad.left - pad.right
  const innerH = H - pad.top - pad.bottom

  const maxPackage = Math.max(
    1,
    ...data.flatMap((r) => SERIES.map((s) => r[s.key] ?? 0)),
  )
  const yMax = Math.ceil(maxPackage * 1.15)
  const x = (i: number) =>
    data.length === 1 ? pad.left + innerW / 2 : pad.left + (i / (data.length - 1)) * innerW
  const yPkg = (v: number) => pad.top + innerH - (v / yMax) * innerH
  const yPct = (v: number) => pad.top + innerH - (Math.min(100, Math.max(0, v)) / 100) * innerH
  const barW = Math.min(56, innerW / Math.max(data.length, 1) / 2)

  const gridValues = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(yMax * f * 10) / 10)
  const activeSeries = SERIES.filter((s) => data.some((r) => r[s.key] != null))

  return (
    <figure className="card p-4 sm:p-5">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="section-title min-w-0">Placement trend</span>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          {activeSeries.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: s.color }} aria-hidden />
              {s.label} (LPA)
            </span>
          ))}
          {hasPercent && (
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-navy-100 ring-1 ring-navy/30" aria-hidden />
              Placed %
            </span>
          )}
        </span>
      </figcaption>

      <div className="mt-3 overflow-x-auto pb-1">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="min-w-[480px] w-full sm:min-w-[560px]"
          role="img"
          aria-label={`Placement trend by academic year: ${data
            .map(
              (r) =>
                `${r.academic_year ?? 'year not listed'}` +
                (r.highest_package_lpa != null ? `, highest ${r.highest_package_lpa} LPA` : '') +
                (r.average_package_lpa != null ? `, average ${r.average_package_lpa} LPA` : '') +
                (r.median_package_lpa != null ? `, median ${r.median_package_lpa} LPA` : '') +
                (r.placement_percentage != null ? `, ${r.placement_percentage}% placed` : ''),
            )
            .join('; ')}`}
        >
          {/* gridlines + left axis (LPA) */}
          {hasPackages &&
            gridValues.map((v) => (
              <g key={v}>
                <line x1={pad.left} x2={W - pad.right} y1={yPkg(v)} y2={yPkg(v)} stroke="#E2E8F0" strokeWidth="1" />
                <text x={pad.left - 8} y={yPkg(v) + 4} textAnchor="end" fontSize="11" fill="#64748B">
                  {v}
                </text>
              </g>
            ))}
          {/* right axis (%) */}
          {hasPercent &&
            [0, 25, 50, 75, 100].map((v) => (
              <text
                key={v}
                x={W - pad.right + 8}
                y={yPct(v) + 4}
                fontSize="11"
                fill="#64748B"
              >
                {hasPackages ? `${v}%` : v}
              </text>
            ))}
          {!hasPackages && hasPercent && (
            <>
              {[0, 25, 50, 75, 100].map((v) => (
                <line key={v} x1={pad.left} x2={W - pad.right} y1={yPct(v)} y2={yPct(v)} stroke="#E2E8F0" strokeWidth="1" />
              ))}
              <text x={pad.left - 8} y={pad.top - 8} textAnchor="end" fontSize="11" fill="#64748B">%</text>
            </>
          )}

          {/* placement % bars (behind lines) */}
          {hasPercent &&
            data.map((r, i) =>
              r.placement_percentage == null ? null : (
                <g key={`bar-${i}`}>
                  <rect
                    x={x(i) - barW / 2}
                    y={yPct(r.placement_percentage)}
                    width={barW}
                    height={pad.top + innerH - yPct(r.placement_percentage)}
                    rx="4"
                    fill="#D9E2F5"
                  >
                    <title>{`${r.academic_year ?? ''}: ${r.placement_percentage}% placed`}</title>
                  </rect>
                  <text x={x(i)} y={yPct(r.placement_percentage) - 6} textAnchor="middle" fontSize="11" fontWeight="600" fill="#0B1F4B">
                    {r.placement_percentage}%
                  </text>
                </g>
              ),
            )}

          {/* package lines */}
          {activeSeries.map((s) => {
            const points = data
              .map((r, i) => (r[s.key] == null ? null : { x: x(i), y: yPkg(r[s.key] as number), v: r[s.key] as number, year: r.academic_year }))
              .filter((p): p is NonNullable<typeof p> => p !== null)
            return (
              <g key={s.key}>
                {points.length > 1 && (
                  <polyline
                    points={points.map((p) => `${p.x},${p.y}`).join(' ')}
                    fill="none"
                    stroke={s.color}
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {points.map((p, i) => (
                  <g key={i}>
                    <circle cx={p.x} cy={p.y} r="4" fill="#fff" stroke={s.color} strokeWidth="2.5">
                      <title>{`${p.year ?? ''} ${s.label}: ${p.v} LPA`}</title>
                    </circle>
                    <text x={p.x} y={p.y - 10} textAnchor="middle" fontSize="11" fontWeight="600" fill={s.color}>
                      {p.v}
                    </text>
                  </g>
                ))}
              </g>
            )
          })}

          {/* x axis years */}
          {data.map((r, i) => (
            <text key={`yr-${i}`} x={x(i)} y={H - 16} textAnchor="middle" fontSize="12" fill="#334155">
              {r.academic_year ?? '—'}
            </text>
          ))}
        </svg>
      </div>
      <p className="mt-1 text-xs text-muted">
        Packages in lakh per annum (LPA), plotted only for years with published data.
      </p>
    </figure>
  )
}
