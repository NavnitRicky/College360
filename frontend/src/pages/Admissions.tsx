// /admissions — admission guides, per-college admission information,
// deadlines, a client-side eligibility checker and the cutoffs browser.
// Public page. All figures come from the API (admission_information /
// cutoffs); where data is missing the page says so instead of guessing.
import { useMemo, useState } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { CATEGORY_OPTIONS, EXAM_OPTIONS, graduationYearOptions } from '../lib/options'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  BookOpen,
  CalendarDays,
  CheckCircle2,
  CircleHelp,
  FileText,
  GraduationCap,
  IndianRupee,
  ListChecks,
  Scale,
  Search,
  XCircle,
} from 'lucide-react'
import { api } from '../lib/api'
import { apiAdmissions } from '../lib/apiAdmissions'
import { formatDate, formatINR } from '../lib/calculators'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Input, Select } from '../components/ui/input'
import { DemoBadgeIf } from '../components/DemoBadge'
import type { VerificationStatus } from '../lib/types'

/** Only participating colleges get the direct apply flow on College360;
 * everyone else links out to the college's own admission portal. */
function isParticipating(college: { participating?: boolean } | null | undefined): boolean {
  return college?.participating === true
}

function verificationLabel(status: VerificationStatus): string {
  switch (status) {
    case 'officially_verified':
      return 'Officially verified'
    case 'independently_corroborated':
      return 'Independently corroborated'
    case 'college_reported':
      return 'College reported'
    case 'student_reported':
      return 'Student reported'
    case 'pending_verification':
      return 'Pending verification'
    case 'outdated':
      return 'Outdated'
    case 'rejected':
      return 'Rejected'
    case 'demo':
      return 'Demo data'
    default:
      return status
  }
}

function verificationTone(status: VerificationStatus): 'green' | 'blue' | 'cyan' | 'violet' | 'amber' | 'red' | 'default' {
  switch (status) {
    case 'officially_verified':
      return 'green'
    case 'independently_corroborated':
      return 'blue'
    case 'college_reported':
      return 'cyan'
    case 'student_reported':
      return 'violet'
    case 'pending_verification':
      return 'amber'
    case 'outdated':
      return 'amber'
    case 'rejected':
      return 'red'
    case 'demo':
      return 'amber'
    default:
      return 'default'
  }
}

/** Percentages mentioned in a college's published eligibility text. */
function extractPercentages(text: string | null | undefined): number[] {
  if (!text) return []
  const out: number[] = []
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
    const n = Number(m[1])
    if (Number.isFinite(n)) out.push(n)
  }
  return out
}

const GUIDES = [
  {
    icon: GraduationCap,
    title: 'Entrance exams first',
    body: 'Most admissions run through a national or state entrance exam (JEE Main / Advanced, NEET, CUET, CLAT and others). Check the exam page for dates, then apply to colleges that accept that exam.',
  },
  {
    icon: ListChecks,
    title: 'Counselling rounds',
    body: 'After results, seats are allotted in rounds. You list your college and course preferences in order, and each round allots the highest preference your rank reaches. Track your record on the Counselling page.',
  },
  {
    icon: FileText,
    title: 'Documents ready',
    body: 'Keep 10th and 12th marksheets, category / domicile certificates, a photo ID and passport photos ready before counselling starts — document verification is a step in every round.',
  },
  {
    icon: IndianRupee,
    title: 'Fees and scholarships',
    body: 'Application fees are charged by the college (some are free). Tuition, hostel and other costs vary widely — use the cost and EMI calculators on the Scholarship Tools page before you commit.',
  },
]

export function AdmissionsPage() {
  const [collegeSlug, setCollegeSlug] = useState('')
  const [deadlinePage, setDeadlinePage] = useState(1)
  const [cutoffCollege, setCutoffCollege] = useState('')
  const [cutoffExam, setCutoffExam] = useState('')
  const [cutoffYear, setCutoffYear] = useState('')
  const [cutoffPage, setCutoffPage] = useState(1)
  const [checkMarks, setCheckMarks] = useState('')
  const [checkCategory, setCheckCategory] = useState('')
  const [checkExam, setCheckExam] = useState('')

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-admissions'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const selectedCollege = useMemo(
    () => colleges.data?.data.find((c) => c.slug === collegeSlug) ?? null,
    [colleges.data, collegeSlug],
  )

  const admissionInfo = useQuery({
    queryKey: ['admission-info', selectedCollege?.id],
    queryFn: () => apiAdmissions.listAdmissionInfo(selectedCollege!.id, 1, 1),
    enabled: !!selectedCollege,
  })

  const deadlines = useQuery({
    queryKey: ['admission-info', 'deadlines', deadlinePage],
    queryFn: () => apiAdmissions.listAdmissionInfo(undefined, deadlinePage, 20),
  })

  const cutoffCollegeId = useMemo(
    () => colleges.data?.data.find((c) => c.slug === cutoffCollege)?.id,
    [colleges.data, cutoffCollege],
  )

  const cutoffs = useQuery({
    queryKey: ['cutoffs', cutoffCollegeId, cutoffExam, cutoffYear, cutoffPage],
    queryFn: () =>
      apiAdmissions.listCutoffs({
        college_id: cutoffCollegeId,
        exam: cutoffExam || undefined,
        year: cutoffYear ? Number(cutoffYear) : undefined,
        page: cutoffPage,
        limit: 20,
      }),
  })

  const info = admissionInfo.data?.data[0] ?? null
  const percentages = extractPercentages(info?.eligibility)
  const marks = checkMarks === '' ? null : Number(checkMarks)
  const checkResult =
    info && marks !== null && !Number.isNaN(marks) && percentages.length > 0
      ? marks >= Math.max(...percentages)
        ? 'meets'
        : marks >= Math.min(...percentages)
          ? 'partial'
          : 'below'
      : null

  const sortedDeadlines = useMemo(() => {
    const rows = deadlines.data?.data ?? []
    return [...rows].sort((a, b) => {
      if (!a.application_deadline) return 1
      if (!b.application_deadline) return -1
      return a.application_deadline.localeCompare(b.application_deadline)
    })
  }, [deadlines.data])

  return (
    <div className="container-x py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Admissions</h1>
      <p className="mt-1 max-w-3xl text-slate-600">
        How admissions work, what each college asks for, application deadlines and published cutoffs.
        Everything here comes from the colleges&apos; own published information — where it is missing,
        the page says so.
      </p>

      {/* Admission guides */}
      <section aria-label="Admission guides" className="mt-8">
        <h2 className="flex items-start gap-2 text-lg font-semibold tracking-tight text-slate-900">
          <BookOpen className="mt-0.5 h-5 w-5 shrink-0 text-royal" aria-hidden /> Admission guides
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {GUIDES.map((g) => (
            <Card key={g.title} className="min-w-0 p-4 sm:p-5">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-navy-50 text-navy">
                  <g.icon className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="break-words font-semibold text-ink">{g.title}</h3>
                  <p className="mt-1 text-sm text-muted">{g.body}</p>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>

      {/* Per-college admission information */}
      <section aria-label="College admission information" className="mt-10">
        <h2 className="flex items-start gap-2 text-lg font-semibold tracking-tight text-slate-900">
          <GraduationCap className="mt-0.5 h-5 w-5 shrink-0 text-royal" aria-hidden /> Admission information by college
        </h2>
        <div className="mt-4">
          <label className="label" htmlFor="admissions-college">Choose a college</label>
          <Select
            id="admissions-college"
            value={collegeSlug}
            onChange={(e) => setCollegeSlug(e.target.value)}
            className="sm:w-96"
          >
            <option value="">Select a college…</option>
            {colleges.data?.data.map((c) => (
              <option key={c.id} value={c.slug}>
                {c.name} — {c.city}, {c.state}
              </option>
            ))}
          </Select>
        </div>

        <div className="mt-4">
          {!selectedCollege ? (
            <EmptyState
              title="No college selected"
              description="Choose a college above to see its application fee, deadline, process, eligibility and required documents."
              icon={<Search className="h-6 w-6" aria-hidden />}
            />
          ) : admissionInfo.isPending ? (
            <LoadingSkeleton lines={5} />
          ) : admissionInfo.isError ? (
            <ErrorState error={admissionInfo.error} onRetry={() => admissionInfo.refetch()} title="Could not load admission information" />
          ) : !info ? (
            <EmptyState
              title="No admission information published yet"
              description={`${selectedCollege.name} has not published admission information on College360 yet. Check the college's official website for the latest details.`}
              action={
                <Link to={`/colleges/${selectedCollege.slug}`}>
                  <Button variant="outline" size="sm">View college profile</Button>
                </Link>
              }
            />
          ) : (
            <Card>
              <CardHeader
                title={selectedCollege.name}
                subtitle={`${selectedCollege.city}, ${selectedCollege.state}`}
                action={
                  isParticipating(selectedCollege) ? (
                    <Link to={`/applications/new?college=${selectedCollege.slug}`} className="block max-sm:w-full">
                      <Button size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto">Apply now</Button>
                    </Link>
                  ) : info.application_url ? (
                    <a href={info.application_url} target="_blank" rel="noreferrer" className="block max-sm:w-full">
                      <Button size="sm" variant="outline" className="min-h-10 w-full sm:min-h-8 sm:w-auto">Apply on the college portal</Button>
                    </a>
                  ) : undefined
                }
              />
              <CardContent>
                {!isParticipating(selectedCollege) && (
                  <p className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
                    {selectedCollege.name} is not taking direct applications on College360 yet — it is
                    not a participating institution. Apply through the college&apos;s own admission portal
                    using the link below, and use the information on this page to prepare.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Badge tone={verificationTone(info.verification_status)}>
                    {verificationLabel(info.verification_status)}
                  </Badge>
                  <DemoBadgeIf status={info.verification_status} />
                  {info.academic_year && <Badge tone="outline">Academic year {info.academic_year}</Badge>}
                </div>
                <dl className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div>
                    <dt className="text-sm font-medium text-muted">Application fee</dt>
                    <dd className="mt-0.5 break-words font-semibold text-ink">
                      {info.application_fee > 0 ? formatINR(info.application_fee) : 'Free'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">Application deadline</dt>
                    <dd className="mt-0.5 break-words font-semibold text-ink">{formatDate(info.application_deadline)}</dd>
                  </div>
                  {info.admission_process && (
                    <div className="sm:col-span-2">
                      <dt className="text-sm font-medium text-muted">Admission process</dt>
                      <dd className="mt-0.5 whitespace-pre-line break-words text-sm text-ink">{info.admission_process}</dd>
                    </div>
                  )}
                  {info.eligibility && (
                    <div className="sm:col-span-2">
                      <dt className="text-sm font-medium text-muted">Eligibility</dt>
                      <dd className="mt-0.5 whitespace-pre-line break-words text-sm text-ink">{info.eligibility}</dd>
                    </div>
                  )}
                  {info.documents_required.length > 0 && (
                    <div className="sm:col-span-2">
                      <dt className="text-sm font-medium text-muted">Documents required</dt>
                      <dd className="mt-1 flex flex-wrap gap-2">
                        {info.documents_required.map((d) => (
                          <Badge key={d} tone="outline">{d}</Badge>
                        ))}
                      </dd>
                    </div>
                  )}
                  {info.counselling_info && (
                    <div className="sm:col-span-2">
                      <dt className="text-sm font-medium text-muted">Counselling information</dt>
                      <dd className="mt-0.5 whitespace-pre-line break-words text-sm text-ink">{info.counselling_info}</dd>
                    </div>
                  )}
                </dl>
                <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1">
                  {info.application_url && (
                    <a href={info.application_url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center text-sm font-semibold text-royal hover:underline sm:min-h-0">
                      Official application page →
                    </a>
                  )}
                  {info.source_url && (
                    <a href={info.source_url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center text-sm font-semibold text-royal hover:underline sm:min-h-0">
                      Source →
                    </a>
                  )}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </section>

      {/* Eligibility checker */}
      {info && (
        <section aria-label="Eligibility checker" className="mt-8">
          <Card>
            <CardHeader
              title="Eligibility checker"
              subtitle={`Checks your profile against ${selectedCollege?.name ?? 'this college'}'s published eligibility text. It only reads the percentages the college itself states — anything else needs the official text.`}
            />
            <CardContent>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="label" htmlFor="check-marks">Your marks (%)</label>
                  <Input
                    id="check-marks"
                    type="number"
                    min={0}
                    max={100}
                    step="0.1"
                    value={checkMarks}
                    onChange={(e) => setCheckMarks(e.target.value)}
                    placeholder="e.g. 82"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="check-exam">Entrance exam</label>
                  <OptionSelect id="check-exam" value={checkExam} onChange={setCheckExam} options={EXAM_OPTIONS} placeholder="Select exam" />
                </div>
                <div>
                  <label className="label" htmlFor="check-category">Category</label>
                  <OptionSelect id="check-category" value={checkCategory} onChange={setCheckCategory} options={CATEGORY_OPTIONS} placeholder="Select category" />
                </div>
              </div>
              <div className="mt-4 rounded-lg bg-slate-50 px-4 py-3 text-sm">
                {percentages.length === 0 ? (
                  <p className="flex items-start gap-2 text-muted">
                    <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                    The published eligibility text states no percentage threshold, so no automatic check is
                    possible. Read the eligibility text above and compare it with your profile.
                  </p>
                ) : checkResult === null ? (
                  <p className="flex items-start gap-2 text-muted">
                    <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                    The eligibility text mentions {percentages.map((p) => `${p}%`).join(', ')}. Enter your marks
                    above to compare.
                  </p>
                ) : checkResult === 'meets' ? (
                  <p className="flex items-start gap-2 font-medium text-green-700">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    Your marks meet the percentage thresholds mentioned in the eligibility text
                    ({percentages.map((p) => `${p}%`).join(', ')}). This is not an admission decision — the
                    college&apos;s full eligibility (exam, category, subjects) still applies.
                  </p>
                ) : checkResult === 'partial' ? (
                  <p className="flex items-start gap-2 font-medium text-amber-700">
                    <Scale className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    Your marks meet some, but not all, of the percentage thresholds mentioned
                    ({percentages.map((p) => `${p}%`).join(', ')}). Read the full eligibility text above.
                  </p>
                ) : (
                  <p className="flex items-start gap-2 font-medium text-red-700">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    Your marks are below the percentage thresholds mentioned in the eligibility text
                    ({percentages.map((p) => `${p}%`).join(', ')}).
                  </p>
                )}
                {(checkExam || checkCategory) && (
                  <p className="mt-2 text-muted">
                    Exam and category are not auto-checked: the college&apos;s eligibility text is free text, so
                    compare those yourself against the text above.
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        </section>
      )}

      {/* Deadlines */}
      <section aria-label="Application deadlines" className="mt-10">
        <h2 className="flex items-start gap-2 text-lg font-semibold tracking-tight text-slate-900">
          <CalendarDays className="mt-0.5 h-5 w-5 shrink-0 text-royal" aria-hidden /> Application deadlines
        </h2>
        <div className="mt-4">
          {deadlines.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : deadlines.isError ? (
            <ErrorState error={deadlines.error} onRetry={() => deadlines.refetch()} title="Could not load deadlines" />
          ) : sortedDeadlines.length === 0 ? (
            <EmptyState
              title="No application deadlines published yet"
              description="No college has published admission information on College360 yet. Deadlines will appear here once they are added from official sources."
            />
          ) : (
            <>
              <div className="grid gap-3">
                {sortedDeadlines.map((row) => {
                  const college = colleges.data?.data.find((c) => c.id === row.college_id)
                  return (
                    <Card key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
                      <div className="min-w-0 flex-1 basis-52">
                        <p className="break-words font-semibold text-ink">
                          {college ? (
                            <Link to={`/colleges/${college.slug}`} className="text-navy hover:text-royal">
                              {college.name}
                            </Link>
                          ) : (
                            'College'
                          )}
                        </p>
                        <p className="text-sm text-muted">
                          {row.application_fee > 0 ? `Fee ${formatINR(row.application_fee)}` : 'Free application'}
                          {row.academic_year ? ` · ${row.academic_year}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <Badge tone={verificationTone(row.verification_status)}>
                          {verificationLabel(row.verification_status)}
                        </Badge>
                        <span className="text-sm font-semibold text-ink">{formatDate(row.application_deadline)}</span>
                      </div>
                    </Card>
                  )
                })}
              </div>
              <Pagination page={deadlinePage} totalPages={deadlines.data?.totalPages ?? 1} onPage={setDeadlinePage} />
            </>
          )}
        </div>
      </section>

      {/* Cutoffs browser */}
      <section aria-label="Cutoffs" className="mt-10">
        <h2 className="flex items-start gap-2 text-lg font-semibold tracking-tight text-slate-900">
          <Scale className="mt-0.5 h-5 w-5 shrink-0 text-royal" aria-hidden /> Published cutoffs
        </h2>
        <p className="mt-1 text-sm text-muted">
          Closing ranks published by colleges. Cutoffs are added only by a College360 admin from official
          sources — nothing here is estimated.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          <Select value={cutoffCollege} onChange={(e) => { setCutoffCollege(e.target.value); setCutoffPage(1) }} aria-label="Filter cutoffs by college">
            <option value="">All colleges</option>
            {colleges.data?.data.map((c) => (
              <option key={c.id} value={c.slug}>{c.name}</option>
            ))}
          </Select>
          <OptionSelect value={cutoffExam} onChange={(v) => { setCutoffExam(v); setCutoffPage(1) }} options={EXAM_OPTIONS} placeholder="All exams" ariaLabel="Filter cutoffs by exam" />
          <OptionSelect value={cutoffYear} onChange={(v) => { setCutoffYear(v); setCutoffPage(1) }} options={graduationYearOptions()} placeholder="All years" allowOther={false} ariaLabel="Filter cutoffs by year" />
          <Button variant="outline" onClick={() => { setCutoffCollege(''); setCutoffExam(''); setCutoffYear(''); setCutoffPage(1) }}>
            Clear filters
          </Button>
        </div>
        <div className="mt-4">
          {cutoffs.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : cutoffs.isError ? (
            <ErrorState error={cutoffs.error} onRetry={() => cutoffs.refetch()} title="Could not load cutoffs" />
          ) : cutoffs.data.data.length === 0 ? (
            <EmptyState
              title="No cutoffs published yet"
              description="No closing ranks have been added for these filters. Cutoffs appear here once an admin adds them from officially published values."
            />
          ) : (
            <>
              <div className="max-w-full overflow-x-auto rounded-xl border border-slate-100 bg-white shadow-soft">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-muted">
                      <th className="px-3 py-3 font-medium sm:px-4">College</th>
                      <th className="px-3 py-3 font-medium sm:px-4">Exam</th>
                      <th className="px-3 py-3 font-medium sm:px-4">Year</th>
                      <th className="px-3 py-3 font-medium sm:px-4">Round</th>
                      <th className="px-3 py-3 font-medium sm:px-4">Closing rank</th>
                      <th className="px-3 py-3 font-medium sm:px-4">Verification</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cutoffs.data.data.map((c) => {
                      const college = colleges.data?.data.find((col) => col.id === c.college_id)
                      return (
                        <tr key={c.id} className="border-b border-slate-50 last:border-0">
                          <td className="px-3 py-3 font-medium text-ink sm:px-4">{college?.name ?? 'College'}</td>
                          <td className="px-3 py-3 text-muted sm:px-4">{c.exam}{c.category ? ` · ${c.category}` : ''}</td>
                          <td className="px-3 py-3 text-muted sm:px-4">{c.year}{c.academic_year ? ` (${c.academic_year})` : ''}</td>
                          <td className="px-3 py-3 text-muted sm:px-4">{c.round ?? '—'}</td>
                          <td className="px-3 py-3 font-semibold text-ink sm:px-4">{c.cutoff_rank.toLocaleString('en-IN')}</td>
                          <td className="px-3 py-3 sm:px-4">
                            <span className="flex flex-wrap items-center gap-2">
                              <Badge tone={verificationTone(c.verification_status)}>
                                {verificationLabel(c.verification_status)}
                              </Badge>
                              <DemoBadgeIf status={c.verification_status} />
                              {c.source_url && (
                                <a href={c.source_url} target="_blank" rel="noreferrer" className="text-xs font-semibold text-royal hover:underline">
                                  Source →
                                </a>
                              )}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination page={cutoffPage} totalPages={cutoffs.data.totalPages} onPage={setCutoffPage} />
            </>
          )}
        </div>
      </section>
    </div>
  )
}
