// /scholarships/tools — scholarship eligibility checker + cost, EMI and
// ROI calculators. Every figure is computed live from real data: the
// scholarships table, the selected college's real fees and placement
// averages, and the user's own inputs. Eligibility is only ever matched
// on fields a scholarship row actually carries (category + deadline) —
// marks, income and domicile are always flagged for a manual check on
// the official page, never guessed.
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Award,
  BadgeCheck,
  Calculator,
  CircleHelp,
  IndianRupee,
  PiggyBank,
  Scale,
  TrendingUp,
  XCircle,
} from 'lucide-react'
import { api } from '../lib/api'
import { apiAdmissions } from '../lib/apiAdmissions'
import {
  emi,
  formatINR,
  matchScholarship,
  roi,
  totalCost,
  type CollegeFeeBreakdown,
} from '../lib/calculators'
import { INDIAN_STATES } from '../lib/types'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Input, Select } from '../components/ui/input'
import { DemoBadgeIf } from '../components/DemoBadge'

const INCOME_BANDS = ['Below ₹1 lakh', '₹1–2.5 lakh', '₹2.5–5 lakh', '₹5–8 lakh', 'Above ₹8 lakh']
const CATEGORIES = ['General', 'OBC', 'SC', 'ST', 'EWS', 'Minority', 'PwD']

type VerdictFilter = 'all' | 'match' | 'unknown' | 'out'

export function ScholarshipToolsPage() {
  // --- Eligibility checker state ---
  const [profileCategory, setProfileCategory] = useState('')
  const [profileState, setProfileState] = useState('')
  const [profileMarks, setProfileMarks] = useState('')
  const [profileIncome, setProfileIncome] = useState('')
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>('all')

  // --- Cost / EMI / ROI state ---
  const [costCollegeSlug, setCostCollegeSlug] = useState('')
  const [costCourseId, setCostCourseId] = useState('')
  const [costYears, setCostYears] = useState('4')
  const [loanPrincipal, setLoanPrincipal] = useState('')
  const [loanRate, setLoanRate] = useState('9')
  const [loanMonths, setLoanMonths] = useState('60')
  const [roiYears, setRoiYears] = useState('5')

  const scholarships = useQuery({
    queryKey: ['scholarships', 'tools'],
    queryFn: () => apiAdmissions.listScholarshipsForTools(),
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-tools'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const costCollege = useQuery({
    queryKey: ['college', costCollegeSlug],
    queryFn: () => api.getCollege(costCollegeSlug),
    enabled: !!costCollegeSlug,
  })

  const profile = useMemo(
    () => ({
      category: profileCategory || undefined,
      state: profileState || undefined,
      marksPct: profileMarks === '' ? undefined : Number(profileMarks),
      annualIncomeLakh: undefined, // income band is shown, not parsed into a number
    }),
    [profileCategory, profileState, profileMarks],
  )

  const checked = useMemo(() => {
    const rows = scholarships.data?.data ?? []
    return rows.map((s) => ({ scholarship: s, match: matchScholarship(s, profile) }))
  }, [scholarships.data, profile])

  const filtered = useMemo(() => {
    if (verdictFilter === 'all') return checked
    return checked.filter(({ match }) =>
      verdictFilter === 'match' ? match.matched === true : verdictFilter === 'out' ? match.matched === false : match.matched === null,
    )
  }, [checked, verdictFilter])

  const counts = useMemo(
    () => ({
      match: checked.filter(({ match }) => match.matched === true).length,
      unknown: checked.filter(({ match }) => match.matched === null).length,
      out: checked.filter(({ match }) => match.matched === false).length,
    }),
    [checked],
  )

  // --- Cost calculator (real fees for the selected college + course) ---
  const selectedCourse = useMemo(
    () => costCollege.data?.courses.find((c) => c.course_id === costCourseId) ?? null,
    [costCollege.data, costCourseId],
  )
  const feeRow = useMemo(
    () => costCollege.data?.fees.find((f) => f.course_id === costCourseId) ?? null,
    [costCollege.data, costCourseId],
  )
  const fees: CollegeFeeBreakdown = useMemo(() => {
    if (feeRow) {
      return {
        tuition_annual: feeRow.tuition_annual,
        hostel_annual: feeRow.hostel_annual,
        mess_annual: feeRow.mess_annual,
        exam_fee: feeRow.exam_fee,
        transport_annual: feeRow.transport_annual,
        other_charges: feeRow.other_charges,
      }
    }
    return { tuition_annual: selectedCourse?.fees_annual ?? null }
  }, [feeRow, selectedCourse])
  const years = Number(costYears) || 0
  const cost = totalCost(fees, years)
  const hasAnyFee = Object.values(fees).some((v) => typeof v === 'number' && v > 0)

  // --- EMI calculator ---
  const principal = Number(loanPrincipal) || 0
  const monthlyEmi = emi(principal, Number(loanRate) || 0, Number(loanMonths) || 0)
  const totalPayable = monthlyEmi * (Number(loanMonths) || 0)
  const totalInterest = totalPayable - principal

  // --- ROI calculator (real average package for the college) ---
  const avgPackage = costCollege.data?.placements?.[0]?.average_package_lpa ?? null
  const roiResult = roi(cost, avgPackage ?? 0, Number(roiYears) || 0)

  return (
    <div className="container-x py-8">
      <h1 className="page-title">Scholarship &amp; cost tools</h1>
      <p className="page-subtitle max-w-3xl">
        Check scholarship eligibility, work out what a course really costs, and plan a loan — all from
        real college data and your own inputs. Nothing here is estimated on your behalf.
      </p>

      {/* Eligibility checker */}
      <section aria-label="Scholarship eligibility checker" className="mt-8">
        <Card>
          <CardHeader
            title="Scholarship eligibility checker"
            subtitle="Matches your profile against the scholarships College360 lists. Only category and deadline can be checked automatically — marks, income and domicile live in the official eligibility text, so those always need a manual check."
          />
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="label" htmlFor="profile-category">Category</label>
                <Select id="profile-category" value={profileCategory} onChange={(e) => setProfileCategory(e.target.value)}>
                  <option value="">Select…</option>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="label" htmlFor="profile-state">State of domicile</label>
                <Select id="profile-state" value={profileState} onChange={(e) => setProfileState(e.target.value)}>
                  <option value="">Select…</option>
                  {INDIAN_STATES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="label" htmlFor="profile-marks">Marks (%)</label>
                <Input id="profile-marks" type="number" min={0} max={100} step="0.1" value={profileMarks} onChange={(e) => setProfileMarks(e.target.value)} placeholder="e.g. 82" />
              </div>
              <div>
                <label className="label" htmlFor="profile-income">Annual family income</label>
                <Select id="profile-income" value={profileIncome} onChange={(e) => setProfileIncome(e.target.value)}>
                  <option value="">Select…</option>
                  {INCOME_BANDS.map((b) => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Filter by verdict">
              {(
                [
                  ['all', `All (${checked.length})`],
                  ['match', `Likely match (${counts.match})`],
                  ['unknown', `Check manually (${counts.unknown})`],
                  ['out', `Ruled out (${counts.out})`],
                ] as Array<[VerdictFilter, string]>
              ).map(([v, label]) => (
                <Button key={v} variant={verdictFilter === v ? 'primary' : 'outline'} size="sm" className="min-h-10 min-w-0 flex-1 basis-[calc(50%-0.25rem)] px-2 sm:min-h-8 sm:flex-none sm:basis-auto sm:px-3" onClick={() => setVerdictFilter(v)}>
                  {label}
                </Button>
              ))}
            </div>

            <div className="mt-5">
              {scholarships.isPending ? (
                <LoadingSkeleton lines={4} />
              ) : scholarships.isError ? (
                <ErrorState error={scholarships.error} onRetry={() => scholarships.refetch()} title="Could not load scholarships" />
              ) : filtered.length === 0 ? (
                <EmptyState
                  title="No scholarships in this group"
                  description="Try a different filter, or enter more of your profile above — an empty category cannot be checked."
                />
              ) : (
                <ul className="space-y-3">
                  {filtered.map(({ scholarship: s, match }) => (
                    <li key={s.id} className="rounded-2xl border border-slate-200 bg-white px-3 py-3 sm:px-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 basis-52">
                          <p className="flex items-start gap-2 break-words font-semibold text-ink">
                            <Award className="mt-0.5 h-4 w-4 shrink-0 text-violet" aria-hidden />
                            {s.name}
                          </p>
                          <p className="mt-0.5 break-words text-sm text-muted">
                            {s.provider ?? 'Provider not listed'}
                            {s.category ? ` · ${s.category}` : ''}
                            {s.deadline ? ` · Deadline ${new Date(s.deadline).toLocaleDateString('en-IN')}` : ''}
                          </p>
                        </div>
                        {match.matched === true ? (
                          <Badge tone="green" className="shrink-0"><BadgeCheck className="h-3 w-3" aria-hidden /> Likely match</Badge>
                        ) : match.matched === false ? (
                          <Badge tone="red" className="shrink-0"><XCircle className="h-3 w-3" aria-hidden /> Ruled out</Badge>
                        ) : (
                          <Badge tone="amber" className="shrink-0"><CircleHelp className="h-3 w-3" aria-hidden /> Check manually</Badge>
                        )}
                      </div>
                      {match.reasons.length > 0 && (
                        <ul className="mt-2 space-y-0.5 text-sm text-muted">
                          {match.reasons.map((r) => (
                            <li key={r} className="break-words">• {r}</li>
                          ))}
                        </ul>
                      )}
                      {match.checkManually.length > 0 && (
                        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                          {match.checkManually.join(' ')}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <DemoBadgeIf status={s.verification_status} />
                        {s.official_link && (
                          <a href={s.official_link} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center text-sm font-semibold text-royal hover:underline sm:min-h-0">
                            Official page →
                          </a>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Cost calculator */}
      <section aria-label="Cost calculator" className="mt-8">
        <Card>
          <CardHeader
            title="Course cost calculator"
            subtitle="Total cost from the college's real fee breakdown — tuition, hostel, mess, exam, transport and other charges, times the course length."
          />
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="label" htmlFor="cost-college">College</label>
                <Select
                  id="cost-college"
                  value={costCollegeSlug}
                  onChange={(e) => { setCostCollegeSlug(e.target.value); setCostCourseId('') }}
                >
                  <option value="">Select a college…</option>
                  {colleges.data?.data.map((c) => (
                    <option key={c.id} value={c.slug}>{c.name}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="label" htmlFor="cost-course">Course</label>
                <Select
                  id="cost-course"
                  value={costCourseId}
                  onChange={(e) => setCostCourseId(e.target.value)}
                  disabled={!costCollege.data}
                >
                  <option value="">Select a course…</option>
                  {(costCollege.data?.courses ?? []).map((c) => (
                    <option key={c.course_id} value={c.course_id}>{c.course_name}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="label" htmlFor="cost-years">Course length (years)</label>
                <Input id="cost-years" type="number" min={1} max={10} step={1} value={costYears} onChange={(e) => setCostYears(e.target.value)} />
              </div>
            </div>

            <div className="mt-5">
              {!costCollegeSlug || !costCourseId ? (
                <p className="text-sm text-muted">Choose a college and course to see the real fee breakdown.</p>
              ) : costCollege.isPending ? (
                <LoadingSkeleton lines={3} />
              ) : costCollege.isError ? (
                <ErrorState error={costCollege.error} onRetry={() => costCollege.refetch()} title="Could not load this college" />
              ) : !hasAnyFee ? (
                <p className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-muted">
                  <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                  No fee breakdown is published for this course yet — the total cannot be calculated from
                  real data. Check the college&apos;s official fee structure.
                </p>
              ) : (
                <div>
                  <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
                    {(
                      [
                        ['Tuition / year', fees.tuition_annual],
                        ['Hostel / year', fees.hostel_annual],
                        ['Mess / year', fees.mess_annual],
                        ['Exam fee / year', fees.exam_fee],
                        ['Transport / year', fees.transport_annual],
                        ['Other charges / year', fees.other_charges],
                      ] as Array<[string, number | null | undefined]>
                    ).map(([label, v]) => (
                      <div key={label} className="rounded-lg bg-slate-50 px-3 py-2">
                        <dt className="text-muted">{label}</dt>
                        <dd className="break-words font-semibold text-ink">{typeof v === 'number' && v > 0 ? formatINR(v) : 'Not listed'}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-bold text-ink sm:text-lg">
                    <IndianRupee className="h-5 w-5 shrink-0 text-royal" aria-hidden />
                    Total for {years} {years === 1 ? 'year' : 'years'}: {formatINR(cost)}
                  </p>
                  {feeRow && <p className="mt-1 text-xs text-muted">Fee year: {feeRow.academic_year ?? 'not stated'} <DemoBadgeIf status={feeRow.verification_status} /></p>}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </section>

      {/* EMI + ROI */}
      <section aria-label="EMI and ROI calculators" className="mt-8 grid min-w-0 gap-6 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader title="EMI calculator" subtitle="Monthly instalment for an education loan." />
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="label" htmlFor="loan-principal">Loan amount (₹)</label>
                <Input id="loan-principal" type="number" min={0} step={1000} value={loanPrincipal} onChange={(e) => setLoanPrincipal(e.target.value)} placeholder={cost > 0 ? String(cost) : 'e.g. 800000'} />
              </div>
              <div>
                <label className="label" htmlFor="loan-rate">Interest rate (% / year)</label>
                <Input id="loan-rate" type="number" min={0} max={30} step="0.1" value={loanRate} onChange={(e) => setLoanRate(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="loan-months">Tenure (months)</label>
                <Input id="loan-months" type="number" min={1} max={240} step={1} value={loanMonths} onChange={(e) => setLoanMonths(e.target.value)} />
              </div>
            </div>
            {principal > 0 && (Number(loanMonths) || 0) > 0 ? (
              <div className="mt-5 space-y-1 text-sm">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-bold text-ink sm:text-lg">
                  <Calculator className="h-5 w-5 shrink-0 text-royal" aria-hidden />
                  EMI: {formatINR(Math.round(monthlyEmi))} / month
                </p>
                <p className="text-muted">Total payable: {formatINR(Math.round(totalPayable))}</p>
                <p className="text-muted">Total interest: {formatINR(Math.round(Math.max(totalInterest, 0)))}</p>
                {cost > 0 && principal !== cost && (
                  <p className="text-xs text-muted">
                    Tip: the cost calculator above totals {formatINR(cost)} for this course — set the loan
                    amount to that to plan the full loan.
                  </p>
                )}
              </div>
            ) : (
              <p className="mt-5 text-sm text-muted">Enter a loan amount and tenure to see the EMI.</p>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader
            title="ROI calculator"
            subtitle="How the course cost compares with the college's published average package."
          />
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="roi-college">College (uses its average package)</label>
                <Select
                  id="roi-college"
                  value={costCollegeSlug}
                  onChange={(e) => { setCostCollegeSlug(e.target.value); setCostCourseId('') }}
                >
                  <option value="">Select a college…</option>
                  {colleges.data?.data.map((c) => (
                    <option key={c.id} value={c.slug}>{c.name}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="label" htmlFor="roi-years">Years of work to compare</label>
                <Input id="roi-years" type="number" min={1} max={20} step={1} value={roiYears} onChange={(e) => setRoiYears(e.target.value)} />
              </div>
            </div>
            <div className="mt-5">
              {!costCollegeSlug ? (
                <p className="text-sm text-muted">Choose a college above — the ROI uses that college&apos;s published average package.</p>
              ) : !cost || cost <= 0 ? (
                <p className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-muted">
                  <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                  Pick a course in the cost calculator first — ROI needs a real total cost.
                </p>
              ) : avgPackage === null || avgPackage <= 0 ? (
                <p className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-muted">
                  <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                  {costCollege.data?.name ?? 'This college'} has no published average package, so ROI cannot
                  be calculated from real data.
                </p>
              ) : roiResult.roiPercent === null || roiResult.paybackYears === null ? (
                <p className="text-sm text-muted">ROI cannot be calculated from the current inputs.</p>
              ) : (
                <div className="space-y-1 text-sm">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-bold text-ink sm:text-lg">
                    <TrendingUp className="h-5 w-5 shrink-0 text-royal" aria-hidden />
                    {roiResult.roiPercent >= 0 ? '+' : ''}
                    {roiResult.roiPercent.toFixed(0)}% return over {roiYears} {Number(roiYears) === 1 ? 'year' : 'years'}
                  </p>
                  <p className="text-muted">
                    Total cost {formatINR(cost)} · average package {avgPackage} LPA · cost recovered in about{' '}
                    {roiResult.paybackYears.toFixed(1)} years of average salary.
                  </p>
                  <p className="flex items-start gap-2 text-xs text-muted">
                    <Scale className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                    A rough guide only: salaries vary by branch, role and year, and this ignores living
                    costs, loan interest and salary growth.
                  </p>
                </div>
              )}
            </div>
            <p className="mt-4 flex items-start gap-2 text-xs text-muted">
              <PiggyBank className="h-4 w-4 shrink-0 text-royal" aria-hidden />
              Figures use the college&apos;s published fees and average package — where either is missing,
              the tool says so instead of estimating.
            </p>
          </CardContent>
        </Card>
      </section>
    </div>
  )
}
