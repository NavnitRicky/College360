import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bookmark, BookmarkCheck, Building2, CalendarDays, ExternalLink,
  Globe, GraduationCap, IndianRupee, Mail, MapPin, Phone, Scale, Star, Trophy, Users,
} from 'lucide-react'
import { api } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { recordViewed } from '../lib/recentlyViewed'
import { getCompareIds, toggleCompareId } from '../lib/compare'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Tabs } from '../components/ui/tabs'
import { Card, CardContent } from '../components/ui/card'
import { DemoBadge, DemoBadgeIf } from '../components/DemoBadge'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Dialog } from '../components/ui/dialog'
import { CollegeReviews } from '../components/CollegeReviews'

const inr = (n?: number | null) =>
  n == null ? '—' : `₹${n.toLocaleString('en-IN')}`

export function CollegeDetailPage() {
  const { slug = '' } = useParams()
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [loginPrompt, setLoginPrompt] = useState(false)
  const [compareNote, setCompareNote] = useState<string | null>(null)
  const [inCompare, setInCompare] = useState(() => getCompareIds().includes(''))

  const college = useQuery({
    queryKey: ['college', slug],
    queryFn: () => api.getCollege(slug),
    enabled: !!slug,
  })

  useEffect(() => {
    if (college.data) {
      recordViewed({ slug: college.data.slug, name: college.data.name, city: college.data.city, state: college.data.state })
    }
  }, [college.data])

  useEffect(() => {
    if (college.data) setInCompare(getCompareIds().includes(college.data.id))
  }, [college.data])

  const saved = useQuery({
    queryKey: ['saved'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] as never[] }
      return api.listSaved(token)
    },
    enabled: !!user,
  })
  const isSaved = college.data ? (saved.data?.data ?? []).some((c) => c.id === college.data!.id) : false

  const requireLogin = async (): Promise<string | null> => {
    if (!user) {
      setLoginPrompt(true)
      return null
    }
    const token = await getToken()
    if (!token) {
      setLoginPrompt(true)
      return null
    }
    return token
  }

  const toggleSave = async () => {
    if (!college.data) return
    const token = await requireLogin()
    if (!token) return
    if (isSaved) await api.unsaveCollege(token, college.data.id)
    else await api.saveCollege(token, college.data.id)
    await queryClient.invalidateQueries({ queryKey: ['saved'] })
  }

  const toggleCompare = () => {
    if (!college.data) return
    const next = toggleCompareId(college.data.id)
    if (next === null) {
      setCompareNote('You can compare up to 5 colleges. Remove one to add another.')
    } else {
      setInCompare(next.includes(college.data.id))
      setCompareNote(null)
    }
  }

  if (college.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }
  if (college.isError || !college.data) {
    return (
      <div className="container-x py-8">
        <ErrorState
          error={college.error}
          onRetry={() => college.refetch()}
          title="Could not load this college"
        />
        <p className="mt-4 text-sm text-muted">
          <Link to="/explore" className="font-semibold text-royal hover:underline">← Back to Explore</Link>
        </p>
      </div>
    )
  }

  const c = college.data
  const avgRating =
    c.reviews.length > 0
      ? (c.reviews.reduce((s, r) => s + r.rating, 0) / c.reviews.length).toFixed(1)
      : null

  const tabs = [
    {
      id: 'overview',
      label: 'Overview',
      content: (
        <div className="space-y-4">
          {c.description ? (
            <p className="leading-relaxed text-ink">{c.description}</p>
          ) : (
            <EmptyState title="No description available yet" description="The college has not provided an overview description." />
          )}
          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="card p-4"><dt className="text-xs font-semibold uppercase text-muted">Type</dt><dd className="mt-1 font-semibold capitalize">{c.type}</dd></div>
            <div className="card p-4"><dt className="text-xs font-semibold uppercase text-muted">Affiliation</dt><dd className="mt-1 font-semibold">{c.affiliation ?? 'Not listed'}</dd></div>
            <div className="card p-4"><dt className="text-xs font-semibold uppercase text-muted">Established</dt><dd className="mt-1 font-semibold">{c.established_year ?? 'Not listed'}</dd></div>
            <div className="card p-4"><dt className="text-xs font-semibold uppercase text-muted">NAAC grade</dt><dd className="mt-1 font-semibold">{c.naac_grade ?? 'Not listed'}</dd></div>
          </dl>
          <DemoBadgeIf status={c.verification_status} />
        </div>
      ),
    },
    {
      id: 'courses',
      label: 'Courses',
      content:
        c.courses.length === 0 ? (
          <EmptyState title="No courses listed yet" description="Course listings for this college have not been added." />
        ) : (
          <div className="space-y-3">
            {c.courses.map((course) => (
              <div key={course.id} className="card flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-semibold text-ink">
                    {course.course_name}
                    {course.specialization_name ? ` — ${course.specialization_name}` : ''}
                  </p>
                  <p className="text-sm text-muted">
                    {course.degree ?? course.category ?? ''} · {course.duration_years ? `${course.duration_years} years` : 'Duration not listed'}
                    {course.intake ? ` · Intake ${course.intake}` : ''}
                  </p>
                  {course.eligibility && <p className="mt-1 text-xs text-muted">Eligibility: {course.eligibility}</p>}
                </div>
                <div className="flex items-center gap-2">
                  {course.fees_annual != null && (
                    <span className="flex items-center gap-1 text-sm font-semibold text-navy">
                      <IndianRupee className="h-4 w-4" aria-hidden />{course.fees_annual.toLocaleString('en-IN')}/yr
                    </span>
                  )}
                  <DemoBadgeIf status={course.verification_status} />
                </div>
              </div>
            ))}
          </div>
        ),
    },
    {
      id: 'admissions',
      label: 'Admissions',
      content:
        c.courses.length === 0 ? (
          <EmptyState
            title="No admission details available yet"
            description="Eligibility, entrance exams and cutoffs for this college have not been published here. Check the college's official website for the latest admission information."
          />
        ) : (
          <div className="space-y-3">
            {c.courses.map((course) => (
              <div key={course.id} className="card p-4">
                <p className="font-semibold text-ink">{course.course_name}</p>
                <p className="mt-1 text-sm text-muted">
                  Eligibility: {course.eligibility ?? 'Not listed'}
                </p>
                <DemoBadgeIf status={course.verification_status} className="mt-2" />
              </div>
            ))}
            <p className="text-sm text-muted">
              Admission dates and cutoffs are not listed here — verify them on the college’s official website.
            </p>
          </div>
        ),
    },
    {
      id: 'fees',
      label: 'Fees',
      content:
        c.fees.length === 0 ? (
          <EmptyState
            title="No fee structure available yet"
            description="The fee breakdown for this college has not been published. Confirm fees on the college's official website."
          />
        ) : (
          <div className="space-y-3">
            {c.fees.map((f) => (
              <div key={f.id} className="card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-ink">{f.course_name ?? 'Course fees'}</p>
                  <DemoBadgeIf status={f.verification_status} />
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
                  <div><dt className="text-muted">Tuition / year</dt><dd className="font-semibold">{inr(f.tuition_annual)}</dd></div>
                  <div><dt className="text-muted">Hostel / year</dt><dd className="font-semibold">{inr(f.hostel_annual)}</dd></div>
                  <div><dt className="text-muted">Mess / year</dt><dd className="font-semibold">{inr(f.mess_annual)}</dd></div>
                  <div><dt className="text-muted">Exam fee</dt><dd className="font-semibold">{inr(f.exam_fee)}</dd></div>
                  <div><dt className="text-muted">Transport / year</dt><dd className="font-semibold">{inr(f.transport_annual)}</dd></div>
                  <div><dt className="text-muted">Other charges</dt><dd className="font-semibold">{inr(f.other_charges)}</dd></div>
                </dl>
                {f.academic_year && <p className="mt-2 text-xs text-muted">Academic year: {f.academic_year}</p>}
              </div>
            ))}
            <p className="text-xs text-muted">
              Fee figures marked demo are sample values from the seed data and have not been verified.
            </p>
          </div>
        ),
    },
    {
      id: 'placements',
      label: 'Placements',
      content:
        c.placements.length === 0 ? (
          <EmptyState
            title="No placement data available yet"
            description="Placement statistics for this college have not been published here. Check the college's official placement reports."
          />
        ) : (
          <div className="space-y-3">
            {c.placements.map((p) => (
              <div key={p.id} className="card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-ink">Placement report {p.academic_year ? `· ${p.academic_year}` : ''}</p>
                  <DemoBadgeIf status={p.verification_status} />
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                  <div><dt className="text-muted">Placed</dt><dd className="font-semibold">{p.placement_percentage != null ? `${p.placement_percentage}%` : '—'}</dd></div>
                  <div><dt className="text-muted">Highest package</dt><dd className="font-semibold">{p.highest_package_lpa != null ? `${p.highest_package_lpa} LPA` : '—'}</dd></div>
                  <div><dt className="text-muted">Average package</dt><dd className="font-semibold">{p.average_package_lpa != null ? `${p.average_package_lpa} LPA` : '—'}</dd></div>
                  <div><dt className="text-muted">Median package</dt><dd className="font-semibold">{p.median_package_lpa != null ? `${p.median_package_lpa} LPA` : '—'}</dd></div>
                </dl>
              </div>
            ))}
            {c.recruiters.length > 0 && (
              <div className="card p-4">
                <h3 className="font-semibold text-ink">Top recruiters</h3>
                <div className="mt-2 flex flex-wrap gap-2">
                  {c.recruiters.map((r) => (
                    <Badge key={r.id} tone="outline">{r.name}{r.sector ? ` · ${r.sector}` : ''}</Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        ),
    },
    {
      id: 'faculty',
      label: 'Faculty',
      content: (
        <EmptyState
          title="No faculty information available yet"
          description="Faculty details for this college have not been published here."
        />
      ),
    },
    {
      id: 'infrastructure',
      label: 'Infrastructure',
      content: (
        <EmptyState
          title="No infrastructure details available yet"
          description="Campus infrastructure details (labs, library, sports facilities) have not been published here."
        />
      ),
    },
    {
      id: 'hostel',
      label: 'Hostel',
      content: c.hostel_available ? (
        <Card>
          <CardContent>
            <p className="flex items-center gap-2 font-semibold text-ink">
              <Building2 className="h-5 w-5 text-royal" aria-hidden /> Hostel available
            </p>
            <p className="mt-2 text-sm text-muted">
              This college reports hostel facilities. Room types, charges and availability are not listed here —
              confirm them with the college directly.
            </p>
          </CardContent>
        </Card>
      ) : (
        <EmptyState
          title="No hostel information available"
          description="This college has not listed hostel facilities on College360."
        />
      ),
    },
    {
      id: 'student-life',
      label: 'Student Life',
      content: (
        <EmptyState
          title="No student life details available yet"
          description="Clubs, fests and campus life details for this college have not been published here."
        />
      ),
    },
    {
      id: 'reviews',
      label: 'Reviews',
      // Real reviews API (Phase 2): averages from real rows only, honest
      // empty state, write/helpful/report/delete. See CollegeReviews.
      content: <CollegeReviews slug={slug} />,
    },
    {
      id: 'connect',
      label: 'Connect',
      content: (
        <div className="card space-y-3 p-5">
          <h3 className="font-semibold text-ink">Contact the college</h3>
          <ul className="space-y-2 text-sm">
            {c.website && (
              <li>
                <a href={c.website.startsWith('http') ? c.website : `https://${c.website}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 font-medium text-royal hover:underline">
                  <Globe className="h-4 w-4" aria-hidden /> {c.website} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
              </li>
            )}
            {c.email && (
              <li>
                <a href={`mailto:${c.email}`} className="flex items-center gap-2 font-medium text-royal hover:underline">
                  <Mail className="h-4 w-4" aria-hidden /> {c.email}
                </a>
              </li>
            )}
            {c.phone && (
              <li>
                <a href={`tel:${c.phone}`} className="flex items-center gap-2 font-medium text-royal hover:underline">
                  <Phone className="h-4 w-4" aria-hidden /> {c.phone}
                </a>
              </li>
            )}
            {c.address && (
              <li className="flex items-start gap-2 text-muted">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {c.address}, {c.city}, {c.state}
              </li>
            )}
          </ul>
          {!c.website && !c.email && !c.phone && !c.address && (
            <p className="text-sm text-muted">No contact details listed for this college yet.</p>
          )}
        </div>
      ),
    },
  ]

  return (
    <div className="container-x py-8">
      <Link to="/explore" className="text-sm font-semibold text-royal hover:underline">← Back to Explore</Link>

      <div className="card mt-4 overflow-hidden">
        {c.cover_url && (
          <img
            src={c.cover_url}
            alt={`${c.name} campus`}
            className="h-48 w-full object-cover sm:h-56"
            loading="lazy"
            onError={(e) => {
              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
            }}
          />
        )}
        <div className="bg-navy px-6 py-8 text-white">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="cyan" className="capitalize">{c.type}</Badge>
                {c.nirf_rank != null && (
                  <Badge tone="blue">
                    <Trophy className="h-3 w-3" aria-hidden /> NIRF {c.nirf_rank}
                  </Badge>
                )}
                <DemoBadgeIf status={c.verification_status} />
              </div>
              <h1 className="mt-3 flex items-start gap-3 text-2xl font-bold leading-tight tracking-tight sm:text-3xl">
                {c.logo_url ? (
                  <img
                    src={c.logo_url}
                    alt={`${c.name} logo`}
                    className="mt-1 h-9 w-9 shrink-0 rounded-lg border border-white/20 bg-white object-contain p-0.5"
                    loading="lazy"
                    onError={(e) => {
                      ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                    }}
                  />
                ) : (
                  <GraduationCap className="mt-1 h-8 w-8 shrink-0" aria-hidden />
                )}{' '}
                {c.name}
              </h1>
              <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-300">
                <span className="flex items-center gap-1"><MapPin className="h-4 w-4" aria-hidden /> {c.city}, {c.state}</span>
                {c.established_year && (
                  <span className="flex items-center gap-1"><CalendarDays className="h-4 w-4" aria-hidden /> Est. {c.established_year}</span>
                )}
                {c.affiliation && <span className="flex items-center gap-1"><Users className="h-4 w-4" aria-hidden /> {c.affiliation}</span>}
                {avgRating && (
                  <span className="flex items-center gap-1"><Star className="h-4 w-4 fill-amber-400 text-amber-400" aria-hidden /> {avgRating}/5 from {c.reviews.length} review{c.reviews.length === 1 ? '' : 's'}</span>
                )}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Button variant="secondary" onClick={toggleSave}>
                {isSaved ? <BookmarkCheck className="h-4 w-4" aria-hidden /> : <Bookmark className="h-4 w-4" aria-hidden />}
                {isSaved ? 'Saved' : 'Save college'}
              </Button>
              <Button
                variant="ghostLight"
                onClick={toggleCompare}
              >
                <Scale className="h-4 w-4" aria-hidden /> {inCompare ? 'Remove from compare' : 'Add to compare'}
              </Button>
            </div>
          </div>
          {compareNote && <p className="mt-3 text-sm text-amber-300" role="status">{compareNote}</p>}
          {c.nirf_rank != null && c.verification_status === 'demo' && (
            <p className="mt-3 flex items-center gap-2 text-xs text-amber-300">
              <DemoBadge /> The NIRF rank shown is a sample value.
            </p>
          )}
        </div>

        <div className="px-6 pt-5">
          <Tabs tabs={tabs} defaultTab="overview" />
        </div>
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <Button variant="outline" onClick={() => navigate('/compare')}>
          <Scale className="h-4 w-4" aria-hidden /> Compare this college with others
        </Button>
        <Link to={`/applications/new?college=${encodeURIComponent(slug)}`}>
          <Button>Start an application</Button>
        </Link>
        <Link to="/admissions">
          <Button variant="outline">Admissions centre</Button>
        </Link>
      </div>

      <Dialog open={loginPrompt} onClose={() => setLoginPrompt(false)} title="Log in to save colleges">
        <p className="text-sm text-muted">Saving colleges needs a free account so your list is stored against your profile.</p>
        <div className="mt-4 flex gap-2">
          <Link to="/login" className="flex-1"><Button className="w-full">Log in</Button></Link>
          <Link to="/register" className="flex-1"><Button variant="outline" className="w-full">Create account</Button></Link>
        </div>
      </Dialog>
    </div>
  )
}
