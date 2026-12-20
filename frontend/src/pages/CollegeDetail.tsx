// College detail / profile page (Discovery module).
// Tabbed premium profile: Overview, Gallery, About, Courses, Admissions,
// Fees & Scholarships, Placements, Infrastructure, Faculty, Reviews,
// Location, Links & Documents. Every section renders only real backend
// data (see lib/apiCollegeProfile.ts) with honest empty states — no fake
// photos, placements, faculty or nearby places. Demo records stay badged.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BadgeCheck, BedDouble, BookOpen, Bookmark, BookmarkCheck, Briefcase,
  Building2, Bus, CalendarDays, Check, Download, Dumbbell, ExternalLink,
  FileText, FlaskConical, Globe, GraduationCap, IndianRupee, Link2, Mail,
  MapPin, Monitor, Navigation, Phone, Scale, Search, Share2, ShieldCheck,
  Star, Trophy, Users, UtensilsCrossed, Wifi,
} from 'lucide-react'
import { api } from '../lib/api'
import {
  formatDate, getCollegeProfile, safeExternalUrl, titleCase,
  type CollegeProfile, type PlacementRow,
} from '../lib/apiCollegeProfile'
import { useAuth } from '../context/AuthContext'
import { recordViewed } from '../lib/recentlyViewed'
import { getCompareIds, toggleCompareId } from '../lib/compare'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'
import { DemoBadge, DemoBadgeIf } from '../components/DemoBadge'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Dialog } from '../components/ui/dialog'
import { CollegeReviews } from '../components/CollegeReviews'
import { studentConnectApi } from '../lib/apiStudentConnect'
import { CollegeGallery } from '../components/CollegeGallery'
import { PlacementChart, overallPlacementRows } from '../components/PlacementChart'

const inr = (n?: number | null) => (n == null ? '—' : `₹${n.toLocaleString('en-IN')}`)
const lpa = (n?: number | null) => (n == null ? '—' : `${n} LPA`)

const VERIFICATION_LABELS: Record<string, string> = {
  officially_verified: 'Officially verified',
  independently_corroborated: 'Independently corroborated',
  college_reported: 'College reported',
  student_reported: 'Student reported',
  pending_verification: 'Pending verification',
  outdated: 'Outdated — recheck',
  rejected: 'Rejected',
  demo: 'Demo data — not verified',
}

function verificationLabel(status?: string | null, label?: string | null): string | null {
  if (label) return label
  if (!status) return null
  return VERIFICATION_LABELS[status] ?? titleCase(status)
}

function VerificationBadge({
  status,
  label,
  className = '',
}: {
  status?: string | null
  label?: string | null
  className?: string
}) {
  const text = verificationLabel(status, label)
  if (!text) return null
  if (status === 'demo') return <DemoBadge className={className} />
  const verified = status === 'officially_verified' || status === 'independently_corroborated'
  return (
    <Badge tone={verified ? 'green' : 'amber'} className={className}>
      {verified ? <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> : <ShieldCheck className="h-3.5 w-3.5" aria-hidden />}
      {text}
    </Badge>
  )
}

function SourceLine({
  sourceName,
  sourceUrl,
  verifiedAt,
  academicYear,
}: {
  sourceName?: string | null
  sourceUrl?: string | null
  verifiedAt?: string | null
  academicYear?: string | null
}) {
  const url = safeExternalUrl(sourceUrl)
  const parts: ReactNode[] = []
  if (sourceName || url) {
    parts.push(
      <span key="src">
        Source:{' '}
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className="font-medium text-royal hover:underline">
            {sourceName ?? 'Official source'}
          </a>
        ) : (
          sourceName
        )}
      </span>,
    )
  }
  if (academicYear) parts.push(<span key="yr">Academic year {academicYear}</span>)
  if (verifiedAt) parts.push(<span key="va">Verified {formatDate(verifiedAt)}</span>)
  if (parts.length === 0) return null
  return (
    <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
      {parts.map((p, i) => (
        <span key={i} className="flex min-w-0 items-center gap-3 break-words">
          {i > 0 && <span aria-hidden>·</span>}
          {p}
        </span>
      ))}
    </p>
  )
}

/** Render rich text safely as plain paragraphs (tags stripped, never HTML). */
function Paragraphs({ text, className = '' }: { text?: string | null; className?: string }) {
  if (!text?.trim()) return null
  const plain = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
  const paras = plain.split(/\n{2,}|\n/).map((p) => p.trim()).filter(Boolean)
  return (
    <div className={`space-y-3 ${className}`}>
      {paras.map((p, i) => (
        <p key={i} className="break-words leading-relaxed text-ink">{p}</p>
      ))}
    </div>
  )
}

function FactCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="card p-4">
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 break-words font-semibold text-ink">{children}</dd>
    </div>
  )
}

function SectionHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-4">
      <h2 className="section-title">{title}</h2>
      {subtitle && <p className="section-subtitle">{subtitle}</p>}
    </div>
  )
}

/** Official admission portal URL, if the backend provides one. */
function officialPortalUrl(c: CollegeProfile): string | null {
  const fromAdmission = safeExternalUrl(c.admission_info?.application_url)
  if (fromAdmission) return fromAdmission
  const admissionLink = c.links.find((l) =>
    /admission|apply|application/i.test(`${l.link_type ?? ''} ${l.label ?? ''}`),
  )
  return safeExternalUrl(admissionLink?.url) ?? safeExternalUrl(c.website)
}

/**
 * Participating-institution rule: direct application only for participating
 * colleges; everyone else is sent to the official portal, or told honestly
 * that no application link is available.
 */
function ApplyCta({ c, slug, className = '' }: { c: CollegeProfile; slug: string; className?: string }) {
  if (c.participating) {
    return (
      <Link to={`/applications/new?college=${encodeURIComponent(slug)}`} className={className}>
        <Button className="w-full">Apply now</Button>
      </Link>
    )
  }
  const portal = officialPortalUrl(c)
  if (portal) {
    return (
      <a href={portal} target="_blank" rel="noreferrer" className={className}>
        <Button className="w-full">
          Apply on official portal <ExternalLink className="h-4 w-4" aria-hidden />
        </Button>
      </a>
    )
  }
  return (
    <span className={className}>
      <Button className="w-full" disabled title="No official application link is listed for this college yet">
        Apply
      </Button>
      <span className="mt-1 block text-center text-xs text-muted">
        No official application link listed yet
      </span>
    </span>
  )
}

function enquiryTarget(c: CollegeProfile): { href: string; label: string } | null {
  const email = c.admission_email ?? c.admission_info?.admission_contact_email ?? c.email
  if (email) return { href: `mailto:${email}?subject=${encodeURIComponent(`Admission enquiry — ${c.name}`)}`, label: 'Enquire' }
  const phone = c.admission_phone ?? c.admission_info?.admission_contact_phone ?? c.phone
  if (phone) return { href: `tel:${phone}`, label: 'Call college' }
  return null
}

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'about', label: 'About' },
  { id: 'courses', label: 'Courses' },
  { id: 'admissions', label: 'Admissions' },
  { id: 'fees', label: 'Fees & Scholarships' },
  { id: 'placements', label: 'Placements' },
  { id: 'infrastructure', label: 'Infrastructure' },
  { id: 'faculty', label: 'Faculty' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'student-connect', label: 'Student Connect' },
  { id: 'location', label: 'Location' },
  { id: 'links', label: 'Links & Documents' },
] as const

type TabId = (typeof TABS)[number]['id']

export function CollegeDetailPage() {
  const { slug = '' } = useParams()
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [loginPrompt, setLoginPrompt] = useState(false)
  const [compareNote, setCompareNote] = useState<string | null>(null)
  const [shareNote, setShareNote] = useState<string | null>(null)
  const [inCompare, setInCompare] = useState(false)
  const [tab, setTab] = useState<TabId>(() => {
    const hash = window.location.hash.replace('#', '') as TabId
    return TABS.some((t) => t.id === hash) ? hash : 'overview'
  })

  const college = useQuery({
    queryKey: ['college', slug],
    queryFn: () => getCollegeProfile(slug),
    enabled: !!slug,
  })

  useEffect(() => {
    if (college.data) {
      recordViewed({
        slug: college.data.slug,
        name: college.data.name,
        city: college.data.city,
        state: college.data.state,
      })
      setInCompare(getCompareIds().includes(college.data.id))
    }
  }, [college.data])

  const selectTab = (id: TabId) => {
    setTab(id)
    window.history.replaceState(null, '', `#${id}`)
  }

  const saved = useQuery({
    queryKey: ['saved'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] as never[] }
      return api.listSaved(token)
    },
    enabled: !!user,
  })
  const isSaved = college.data
    ? (saved.data?.data ?? []).some((c) => c.id === college.data!.id)
    : false

  const toggleSave = async () => {
    if (!college.data) return
    if (!user) {
      setLoginPrompt(true)
      return
    }
    const token = await getToken()
    if (!token) {
      setLoginPrompt(true)
      return
    }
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

  const share = async () => {
    if (!college.data) return
    const url = window.location.href
    const title = `${college.data.name} — College360`
    try {
      if (navigator.share) {
        await navigator.share({ title, url })
        setShareNote(null)
        return
      }
      throw new Error('no-share')
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      try {
        await navigator.clipboard.writeText(url)
        setShareNote('Link copied to clipboard.')
      } catch {
        setShareNote(`Copy this link: ${url}`)
      }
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
        <ErrorState error={college.error} onRetry={() => college.refetch()} title="Could not load this college" />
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
  const website = safeExternalUrl(c.website)
  const enquiry = enquiryTarget(c)
  const tabCounts: Partial<Record<TabId, number>> = {
    gallery: c.images.length,
    courses: c.courses.length,
    faculty: c.faculty.length,
    reviews: c.reviews.length,
  }

  return (
    <div className="container-x pb-28 pt-6 md:pb-10">
      <Link to="/explore" className="text-sm font-semibold text-royal hover:underline">← Back to Explore</Link>

      {/* ---------- Header ---------- */}
      <header className="card mt-4">
        {c.cover_url ? (
          <img
            src={c.cover_url}
            alt={`${c.name} campus`}
            className="h-44 w-full rounded-t-2xl object-cover sm:h-60"
            loading="lazy"
            onError={(e) => {
              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
            }}
          />
        ) : (
          <div className="h-20 rounded-t-2xl bg-gradient-to-r from-navy via-indigo to-royal sm:h-24" aria-hidden />
        )}
        <div className="bg-gradient-to-br from-navy to-indigo px-4 py-6 text-white sm:px-7">
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div className="min-w-0 max-w-3xl flex-1 basis-full lg:basis-auto">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="cyan" className="capitalize">{c.type}</Badge>
                {(c.stream ?? []).map((st) => (
                  <Badge key={st} tone="violet">{titleCase(st)}</Badge>
                ))}
                {c.nirf_rank != null && (
                  <Badge tone="blue"><Trophy className="h-3 w-3" aria-hidden /> NIRF {c.nirf_rank}</Badge>
                )}
                {c.naac_grade && <Badge tone="blue">NAAC {c.naac_grade}</Badge>}
                {c.ugc_recognized && <Badge tone="green">UGC recognised</Badge>}
                {c.aicte_approved && <Badge tone="green">AICTE approved</Badge>}
                <VerificationBadge status={c.verification_status} label={c.verification_label} />
                {c.participating && <Badge tone="cyan">Accepts applications on College360</Badge>}
              </div>
              <h1 className="mt-3 flex items-start gap-3 text-2xl font-bold leading-tight tracking-tight sm:text-3xl">
                {c.logo_url ? (
                  <img
                    src={c.logo_url}
                    alt={`${c.name} logo`}
                    className="mt-0.5 h-11 w-11 shrink-0 rounded-xl border border-white/20 bg-white object-contain p-0.5"
                    loading="lazy"
                    onError={(e) => {
                      ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                    }}
                  />
                ) : (
                  <span className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/10">
                    <GraduationCap className="h-6 w-6" aria-hidden />
                  </span>
                )}
                <span className="min-w-0 break-words">{c.name}</span>
              </h1>
              <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-300">
                <span className="flex min-w-0 items-start gap-1 break-words">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  {[c.address, c.city, c.district, c.state].filter(Boolean).join(', ')}
                </span>
                {c.established_year && (
                  <span className="flex items-center gap-1">
                    <CalendarDays className="h-4 w-4 shrink-0" aria-hidden /> Est. {c.established_year}
                  </span>
                )}
                {(c.affiliation ?? c.university_name) && (
                  <span className="flex min-w-0 items-start gap-1 break-words">
                    <Users className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {c.affiliation ?? c.university_name}
                  </span>
                )}
                {avgRating && (
                  <span className="flex items-center gap-1">
                    <Star className="h-4 w-4 shrink-0 fill-amber-400 text-amber-400" aria-hidden />
                    {avgRating}/5 from {c.reviews.length} review{c.reviews.length === 1 ? '' : 's'}
                  </span>
                )}
              </p>
              <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {website && (
                  <a href={website} target="_blank" rel="noreferrer" className="flex min-w-0 items-start gap-1 break-all font-medium text-cyan-200 hover:underline">
                    <Globe className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {c.website} <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  </a>
                )}
                {c.phone && (
                  <a href={`tel:${c.phone}`} className="flex min-w-0 items-center gap-1 break-all font-medium text-cyan-200 hover:underline">
                    <Phone className="h-4 w-4 shrink-0" aria-hidden /> {c.phone}
                  </a>
                )}
                {c.email && (
                  <a href={`mailto:${c.email}`} className="flex min-w-0 items-center gap-1 break-all font-medium text-cyan-200 hover:underline">
                    <Mail className="h-4 w-4 shrink-0" aria-hidden /> {c.email}
                  </a>
                )}
              </p>
              <div className="[&_a]:text-cyan-200 [&_p]:text-slate-300">
                <SourceLine
                  sourceName={c.source_name}
                  sourceUrl={c.source_url}
                  verifiedAt={c.verified_at}
                  academicYear={c.academic_year}
                />
              </div>
              {c.nirf_rank != null && c.verification_status === 'demo' && (
                <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-amber-300">
                  <DemoBadge /> The NIRF rank shown is a sample value.
                </p>
              )}
            </div>

            <div className="flex w-full flex-col gap-2 sm:w-56">
              <ApplyCta c={c} slug={slug} />
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={toggleSave} aria-pressed={isSaved}>
                  {isSaved ? <BookmarkCheck className="h-4 w-4" aria-hidden /> : <Bookmark className="h-4 w-4" aria-hidden />}
                  {isSaved ? 'Saved' : 'Save'}
                </Button>
                <Button variant="ghostLight" onClick={share}>
                  <Share2 className="h-4 w-4" aria-hidden /> Share
                </Button>
              </div>
              <Button variant="ghostLight" onClick={toggleCompare} aria-pressed={inCompare}>
                <Scale className="h-4 w-4" aria-hidden />
                {inCompare ? 'Remove from compare' : 'Add to compare'}
              </Button>
              <Link to={`/colleges/${encodeURIComponent(slug)}/student-connect`}>
                <Button variant="secondary" className="w-full">
                  <Users className="h-4 w-4" aria-hidden /> Talk to a verified student
                </Button>
              </Link>
              <Link
                to={`/claim-college?collegeId=${encodeURIComponent(c.id)}&name=${encodeURIComponent(c.name)}&city=${encodeURIComponent(c.city)}&state=${encodeURIComponent(c.state)}`}
                className="inline-block py-1.5 text-center text-xs font-medium text-cyan-200 underline-offset-2 hover:underline"
              >
                Is this your college? Claim this college
              </Link>
              {shareNote && (
                <p className="flex flex-wrap items-center gap-1 break-all text-xs text-emerald-300" role="status">
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden /> {shareNote}
                </p>
              )}
              {compareNote && <p className="text-xs text-amber-300" role="status">{compareNote}</p>}
            </div>
          </div>
        </div>

        {/* ---------- Sticky tab nav ---------- */}
        <nav
          aria-label="College profile sections"
          className="sticky top-16 z-30 border-b border-slate-200 bg-white/95 backdrop-blur"
        >
          <div role="tablist" className="flex gap-1 overflow-x-auto px-2 sm:px-5">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => selectTab(t.id)}
                className={`min-h-11 shrink-0 whitespace-nowrap px-3 py-3 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  tab === t.id
                    ? 'border-b-2 border-royal text-royal'
                    : 'border-b-2 border-transparent text-muted hover:text-ink'
                }`}
              >
                {t.label}
                {tabCounts[t.id] ? (
                  <span className="ml-1.5 rounded-full bg-navy-50 px-1.5 py-0.5 text-xs font-semibold text-navy">
                    {tabCounts[t.id]}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </nav>

        <div role="tabpanel" className="px-4 py-5 sm:px-7 sm:py-6">
          {tab === 'overview' && <OverviewTab c={c} onTab={selectTab} />}
          {tab === 'gallery' && (
            <>
              <SectionHeading title="Campus gallery" subtitle="Real photos uploaded for this college." />
              <CollegeGallery images={c.images} collegeName={c.name} />
            </>
          )}
          {tab === 'about' && <AboutTab c={c} />}
          {tab === 'courses' && <CoursesTab c={c} />}
          {tab === 'admissions' && <AdmissionsTab c={c} slug={slug} />}
          {tab === 'fees' && <FeesTab c={c} />}
          {tab === 'placements' && <PlacementsTab c={c} />}
          {tab === 'infrastructure' && <InfrastructureTab c={c} />}
          {tab === 'faculty' && <FacultyTab c={c} />}
          {tab === 'reviews' && (
            <>
              <SectionHeading title="Student reviews" subtitle="Written by students; averages use real reviews only." />
              <CollegeReviews slug={slug} />
            </>
          )}
          {tab === 'student-connect' && <StudentConnectTab c={c} slug={slug} />}
          {tab === 'location' && <LocationTab c={c} />}
          {tab === 'links' && <LinksTab c={c} />}
        </div>
      </header>

      <div className="mt-6 hidden flex-wrap gap-3 md:flex">
        <Button variant="outline" onClick={() => navigate('/compare')}>
          <Scale className="h-4 w-4" aria-hidden /> Compare this college with others
        </Button>
        <Link to="/admissions">
          <Button variant="outline">Admissions centre</Button>
        </Link>
      </div>

      {/* ---------- Sticky mobile admission / enquiry bar ---------- */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-lift backdrop-blur md:hidden">
        <div className="flex items-stretch gap-2">
          <ApplyCta c={c} slug={slug} className="min-w-0 flex-1" />
          {enquiry ? (
            <a href={enquiry.href} className="min-w-0 flex-1">
              <Button variant="outline" className="w-full">{enquiry.label}</Button>
            </a>
          ) : (
            <span className="min-w-0 flex-1">
              <Button variant="outline" className="w-full" disabled title="No enquiry contact is listed for this college yet">
                Enquire
              </Button>
              <span className="mt-1 block text-center text-xs text-muted">No contact listed yet</span>
            </span>
          )}
        </div>
      </div>

      <Dialog open={loginPrompt} onClose={() => setLoginPrompt(false)} title="Log in to save colleges">
        <p className="text-sm text-muted">Saving colleges needs a free account so your list is stored against your profile.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link to="/login" className="min-w-[140px] flex-1"><Button className="w-full">Log in</Button></Link>
          <Link to="/register" className="min-w-[140px] flex-1"><Button variant="outline" className="w-full">Create account</Button></Link>
        </div>
      </Dialog>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function OverviewTab({ c, onTab }: { c: CollegeProfile; onTab: (t: TabId) => void }) {
  const approvals: string[] = []
  if (c.ugc_recognized) approvals.push('UGC recognised')
  if (c.aicte_approved) approvals.push('AICTE approved')
  if (c.naac_grade) approvals.push(`NAAC grade ${c.naac_grade}`)
  for (const a of c.accreditations) {
    if (a.body) approvals.push(`${a.body}${a.grade ? ` — ${a.grade}` : ''}`)
  }
  return (
    <div className="space-y-6">
      <div>
        <SectionHeading title={`About ${c.name}`} />
        {c.description || c.about_campus_overview ? (
          <Paragraphs text={c.description ?? c.about_campus_overview} />
        ) : (
          <EmptyState
            title="No description available yet"
            description="The college has not provided an overview description."
          />
        )}
      </div>

      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <FactCard label="Type"><span className="capitalize">{c.type}</span></FactCard>
        <FactCard label="Established">{c.established_year ?? 'Not listed'}</FactCard>
        <FactCard label="Affiliation">{c.affiliation ?? c.university_name ?? 'Not listed'}</FactCard>
        <FactCard label="Location">{[c.city, c.district, c.state].filter(Boolean).join(', ')}</FactCard>
        {(c.stream?.length ?? 0) > 0 && (
          <FactCard label="Streams">{c.stream!.map((st) => titleCase(st)).join(', ')}</FactCard>
        )}
        <FactCard label="Hostel">{c.hostel_available ? 'Available' : 'Not listed'}</FactCard>
        <FactCard label="Courses listed">{c.courses.length || 'Not listed yet'}</FactCard>
        <FactCard label="Verification">
          <VerificationBadge status={c.verification_status} label={c.verification_label} />
        </FactCard>
      </dl>
      <SourceLine sourceName={c.source_name} sourceUrl={c.source_url} verifiedAt={c.verified_at} academicYear={c.academic_year} />

      {approvals.length > 0 && (
        <div className="card p-4 sm:p-5">
          <h3 className="flex items-center gap-2 font-semibold text-ink">
            <ShieldCheck className="h-5 w-5 text-royal" aria-hidden /> Accreditations &amp; approvals
          </h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {approvals.map((a) => (
              <Badge key={a} tone="green">{a}</Badge>
            ))}
          </div>
          {c.accreditations.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm text-muted">
              {c.accreditations.map((a, i) => {
                const url = safeExternalUrl(a.source_url)
                return (
                  <li key={a.id ?? i}>
                    {a.body}{a.grade ? ` — grade ${a.grade}` : ''}
                    {a.valid_until ? ` · valid until ${formatDate(a.valid_until)}` : ''}
                    {url && (
                      <>
                        {' · '}
                        <a href={url} target="_blank" rel="noreferrer" className="font-medium text-royal hover:underline">Source</a>
                      </>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {(c.rankings.length > 0 || c.nirf_rank != null) && (
        <div className="card p-4 sm:p-5">
          <h3 className="flex items-center gap-2 font-semibold text-ink">
            <Trophy className="h-5 w-5 text-royal" aria-hidden /> Rankings
          </h3>
          <ul className="mt-3 space-y-2 text-sm">
            {c.nirf_rank != null && c.rankings.length === 0 && (
              <li className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-ink">NIRF rank {c.nirf_rank}</span>
                <DemoBadgeIf status={c.verification_status} />
              </li>
            )}
            {c.rankings.map((r, i) => {
              const url = safeExternalUrl(r.source_url)
              return (
                <li key={r.id ?? i} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-semibold text-ink">
                    {r.ranking_body ?? 'Ranking'}{r.rank != null ? ` — #${r.rank}` : ''}
                  </span>
                  {r.category && <Badge tone="outline">{titleCase(r.category)}</Badge>}
                  {r.academic_year && <span className="text-muted">{r.academic_year}</span>}
                  {url && (
                    <a href={url} target="_blank" rel="noreferrer" className="font-medium text-royal hover:underline">Source</a>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {c.verification.length > 0 && (
        <div className="card overflow-hidden">
          <h3 className="px-4 pt-4 sm:px-5 sm:pt-5 font-semibold text-ink">Data verification by section</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[520px] sm:min-w-[560px] text-left text-sm">
              <thead>
                <tr className="border-y border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-2 font-semibold sm:px-5">Section</th>
                  <th className="px-4 py-2 font-semibold sm:px-5">Status</th>
                  <th className="px-4 py-2 font-semibold sm:px-5">Source</th>
                  <th className="px-4 py-2 font-semibold sm:px-5">Year</th>
                  <th className="px-4 py-2 font-semibold sm:px-5">Verified</th>
                </tr>
              </thead>
              <tbody>
                {c.verification.map((v, i) => {
                  const url = safeExternalUrl(v.source_url)
                  return (
                    <tr key={i} className="border-b border-slate-100 last:border-0">
                      <td className="px-4 py-2.5 sm:px-5 font-medium text-ink">{titleCase(v.section)}</td>
                      <td className="px-4 py-2.5 sm:px-5"><VerificationBadge status={v.status} /></td>
                      <td className="px-4 py-2.5 sm:px-5 text-muted">
                        {url ? (
                          <a href={url} target="_blank" rel="noreferrer" className="font-medium text-royal hover:underline">
                            {v.source_name ?? 'Source'}
                          </a>
                        ) : (
                          v.source_name ?? '—'
                        )}
                      </td>
                      <td className="px-4 py-2.5 sm:px-5 text-muted">{v.academic_year ?? '—'}</td>
                      <td className="px-4 py-2.5 sm:px-5 text-muted">{formatDate(v.verified_at) ?? '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => onTab('courses')}>
          <BookOpen className="h-4 w-4" aria-hidden /> View courses
        </Button>
        <Button variant="outline" size="sm" onClick={() => onTab('admissions')}>Admission details</Button>
        <Button variant="outline" size="sm" onClick={() => onTab('gallery')}>Campus photos</Button>
        <Button variant="outline" size="sm" onClick={() => onTab('location')}>
          <MapPin className="h-4 w-4" aria-hidden /> Location &amp; directions
        </Button>
      </div>
    </div>
  )
}

const ABOUT_FIELDS: { key: keyof CollegeProfile; label: string }[] = [
  { key: 'about_history', label: 'History' },
  { key: 'about_vision', label: 'Vision' },
  { key: 'about_mission', label: 'Mission' },
  { key: 'about_philosophy', label: 'Philosophy' },
  { key: 'about_achievements', label: 'Achievements' },
  { key: 'about_milestones', label: 'Milestones' },
  { key: 'about_campus_overview', label: 'Campus overview' },
  { key: 'about_academic_environment', label: 'Academic environment' },
]

function AboutTab({ c }: { c: CollegeProfile }) {
  const present = ABOUT_FIELDS.filter((f) => {
    const v = c[f.key]
    return typeof v === 'string' && v.trim().length > 0
  })
  return (
    <div>
      <SectionHeading title={`About ${c.name}`} />
      {present.length === 0 && !c.description ? (
        <EmptyState
          title="No about information available yet"
          description="History, vision, mission and campus details for this college have not been published here."
        />
      ) : (
        <div className="space-y-5">
          {c.description && present.length > 0 && (
            <div className="card p-4 sm:p-5">
              <h3 className="section-title">Overview</h3>
              <Paragraphs text={c.description} className="mt-2" />
            </div>
          )}
          {present.map((f) => (
            <section key={f.key} className="card p-4 sm:p-5">
              <h3 className="section-title">{f.label}</h3>
              <Paragraphs text={c[f.key] as string} className="mt-2" />
            </section>
          ))}
          {present.length === 0 && c.description && <Paragraphs text={c.description} />}
          <SourceLine sourceName={c.source_name} sourceUrl={c.source_url} verifiedAt={c.verified_at} academicYear={c.academic_year} />
        </div>
      )}
    </div>
  )
}

function CoursesTab({ c }: { c: CollegeProfile }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const categories = useMemo(
    () => [...new Set(c.courses.map((x) => x.category).filter(Boolean) as string[])].sort(),
    [c.courses],
  )
  const visible = c.courses.filter((course) => {
    if (category !== 'all' && course.category !== category) return false
    const q = query.trim().toLowerCase()
    if (!q) return true
    return [course.course_name, course.specialization_name, course.degree, course.category]
      .filter(Boolean)
      .some((v) => (v as string).toLowerCase().includes(q))
  })

  return (
    <div>
      <SectionHeading
        title="Courses offered"
        subtitle={c.courses.length ? `${c.courses.length} course${c.courses.length === 1 ? '' : 's'} listed for this college.` : undefined}
      />
      {c.courses.length === 0 ? (
        <EmptyState title="No courses listed yet" description="Course listings for this college have not been added." />
      ) : (
        <>
          <div className="mb-4 flex flex-col gap-2 sm:flex-row">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search courses or specialisations…"
                aria-label="Search courses"
                className="pl-9"
              />
            </div>
            {categories.length > 1 && (
              <Select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                aria-label="Filter by category"
                className="w-full min-w-0 sm:w-56"
              >
                <option value="all">All categories</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </Select>
            )}
          </div>
          {visible.length === 0 ? (
            <EmptyState title="No courses match your search" description="Try a different search term or category." />
          ) : (
            <ul className="grid gap-3 lg:grid-cols-2">
              {visible.map((course) => {
                const exams = Array.isArray(course.entrance_exams)
                  ? course.entrance_exams
                  : course.entrance_exams
                    ? [course.entrance_exams]
                    : course.entrance_exam
                      ? [course.entrance_exam]
                      : []
                const official = safeExternalUrl(course.official_url ?? course.course_url)
                const seats = course.intake ?? course.seats
                return (
                  <li key={course.id} className="card flex flex-col p-4 sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h3 className="min-w-0 flex-1 break-words font-semibold text-ink">
                        {course.course_name}
                        {course.specialization_name ? ` — ${course.specialization_name}` : ''}
                      </h3>
                      <DemoBadgeIf status={course.verification_status} />
                    </div>
                    <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted">
                      {course.degree && <span>{course.degree}</span>}
                      {course.category && <span>{course.category}</span>}
                      {course.duration_years != null && <span>{course.duration_years} years</span>}
                      {seats != null && <span>{seats} seats</span>}
                    </p>
                    {course.description && <Paragraphs text={course.description} className="mt-2 text-sm" />}
                    <dl className="mt-3 space-y-1.5 text-sm">
                      {course.eligibility && (
                        <div><dt className="inline font-medium text-ink">Eligibility: </dt><dd className="inline text-muted">{course.eligibility}</dd></div>
                      )}
                      {exams.length > 0 && (
                        <div><dt className="inline font-medium text-ink">Entrance exam: </dt><dd className="inline text-muted">{exams.join(', ')}</dd></div>
                      )}
                      {course.admission_process && (
                        <div><dt className="inline font-medium text-ink">Admission: </dt><dd className="inline text-muted">{course.admission_process}</dd></div>
                      )}
                    </dl>
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
                      {course.fees_annual != null ? (
                        <span className="flex items-center gap-1 font-semibold text-navy">
                          <IndianRupee className="h-4 w-4" aria-hidden />
                          {course.fees_annual.toLocaleString('en-IN')}/year
                        </span>
                      ) : (
                        <span className="text-sm text-muted">Fees not listed</span>
                      )}
                      {official && (
                        <a href={official} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-sm font-semibold text-royal hover:underline">
                          Official course page <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                        </a>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

function AdmissionsTab({ c, slug }: { c: CollegeProfile; slug: string }) {
  const info = c.admission_info
  const opening = info?.application_opening_date ?? info?.opening_date
  const closing = info?.application_closing_date ?? info?.closing_date ?? info?.application_deadline
  const documents = Array.isArray(info?.documents_required)
    ? info.documents_required
    : info?.documents_required
      ? info.documents_required.split(/\n|;/).map((d) => d.trim()).filter(Boolean)
      : []
  const exams = useMemo(() => {
    const set = new Set<string>()
    const add = (v?: string[] | string | null) => {
      if (Array.isArray(v)) v.forEach((x) => x && set.add(x))
      else if (v) set.add(v)
    }
    add(info?.entrance_exams)
    for (const course of c.courses) {
      add(course.entrance_exams)
      add(course.entrance_exam)
    }
    return [...set]
  }, [c.courses, info?.entrance_exams])
  const contactName = info?.admission_contact_name
  const contactEmail = info?.admission_contact_email ?? c.admission_email
  const contactPhone = info?.admission_contact_phone ?? c.admission_phone
  const hasInfo = Boolean(
    info && (info.eligibility || info.admission_process || opening || closing ||
      documents.length || info.counselling_info || info.application_fee != null),
  )

  return (
    <div>
      <SectionHeading
        title="Admissions"
        subtitle={
          c.participating
            ? 'This college accepts applications directly on College360.'
            : 'This college does not accept direct applications on College360 — apply through its official portal.'
        }
      />
      <div className="card mb-5 flex flex-col gap-3 bg-navy-50 p-4 sm:flex-row sm:p-5 sm:items-center sm:justify-between">
        <p className="text-sm text-ink">
          {c.participating
            ? 'Start your application here and track it from your dashboard.'
            : officialPortalUrl(c)
              ? 'You will be taken to the college’s official admission portal to apply.'
              : 'No official application link is listed for this college yet. Please contact the college directly.'}
        </p>
        <ApplyCta c={c} slug={slug} className="w-full sm:w-64 sm:shrink-0" />
      </div>

      {!hasInfo && exams.length === 0 && c.courses.length === 0 ? (
        <EmptyState
          title="No admission details available yet"
          description="Eligibility, entrance exams and dates for this college have not been published here. Check the college's official website for the latest admission information."
        />
      ) : (
        <div className="space-y-5">
          {(opening || closing || info?.application_fee != null || info?.academic_year) && (
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {opening && <FactCard label="Applications open">{formatDate(opening)}</FactCard>}
              {closing && <FactCard label="Closing / deadline">{formatDate(closing)}</FactCard>}
              {info?.application_fee != null && <FactCard label="Application fee">{inr(info.application_fee)}</FactCard>}
              {info?.academic_year && <FactCard label="Academic year">{info.academic_year}</FactCard>}
            </dl>
          )}

          {info?.eligibility && (
            <section className="card p-4 sm:p-5">
              <h3 className="section-title">Eligibility</h3>
              <Paragraphs text={info.eligibility} className="mt-2" />
            </section>
          )}
          {info?.admission_process && (
            <section className="card p-4 sm:p-5">
              <h3 className="section-title">Admission process</h3>
              <Paragraphs text={info.admission_process} className="mt-2" />
            </section>
          )}
          {exams.length > 0 && (
            <section className="card p-4 sm:p-5">
              <h3 className="section-title">Entrance exams accepted</h3>
              <div className="mt-3 flex flex-wrap gap-2">
                {exams.map((e) => (
                  <Badge key={e} tone="blue">{e}</Badge>
                ))}
              </div>
            </section>
          )}
          {documents.length > 0 && (
            <section className="card p-4 sm:p-5">
              <h3 className="section-title">Documents required</h3>
              <ul className="mt-3 list-disc space-y-1 pl-5 text-ink">
                {documents.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </section>
          )}
          {info?.counselling_info && (
            <section className="card p-4 sm:p-5">
              <h3 className="section-title">Counselling</h3>
              <Paragraphs text={info.counselling_info} className="mt-2" />
            </section>
          )}

          {!hasInfo && c.courses.length > 0 && (
            <section className="space-y-3">
              <h3 className="section-title">Course-wise eligibility</h3>
              {c.courses.map((course) => (
                <div key={course.id} className="card p-4">
                  <p className="font-semibold text-ink">{course.course_name}</p>
                  <p className="mt-1 text-sm text-muted">Eligibility: {course.eligibility ?? 'Not listed'}</p>
                  <DemoBadgeIf status={course.verification_status} className="mt-2" />
                </div>
              ))}
              <p className="text-sm text-muted">
                Admission dates and cutoffs are not listed here — verify them on the college’s official website.
              </p>
            </section>
          )}

          {(contactName || contactEmail || contactPhone) && (
            <section className="card p-4 sm:p-5">
              <h3 className="section-title">Admission contact</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {contactName && <li className="font-medium text-ink">{contactName}</li>}
                {contactEmail && (
                  <li>
                    <a href={`mailto:${contactEmail}`} className="flex min-w-0 items-start gap-2 break-all font-medium text-royal hover:underline">
                      <Mail className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {contactEmail}
                    </a>
                  </li>
                )}
                {contactPhone && (
                  <li>
                    <a href={`tel:${contactPhone}`} className="flex min-w-0 items-start gap-2 break-all font-medium text-royal hover:underline">
                      <Phone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {contactPhone}
                    </a>
                  </li>
                )}
              </ul>
            </section>
          )}
          <SourceLine sourceUrl={info?.source_url} academicYear={info?.academic_year} />
          {info?.verification_status && <VerificationBadge status={info.verification_status} />}
        </div>
      )}
    </div>
  )
}

function FeesTab({ c }: { c: CollegeProfile }) {
  const hasFees = c.college_fees.length > 0 || c.fees.length > 0
  return (
    <div>
      <SectionHeading title="Fees & scholarships" subtitle="Always confirm the latest fees on the college's official website before paying." />
      {!hasFees ? (
        <EmptyState
          title="No fee structure available yet"
          description="The fee breakdown for this college has not been published. Confirm fees on the college's official website."
        />
      ) : (
        <div className="space-y-5">
          {c.college_fees.map((f, i) => {
            const rows: [string, number | null | undefined][] = [
              ['Tuition', f.tuition_fee],
              ['Admission', f.admission_fee],
              ['Registration', f.registration_fee],
              ['Examination', f.examination_fee],
              ['Hostel', f.hostel_fee],
              ['Mess', f.mess_fee],
              ['Transport', f.transport_fee],
              ['Other', f.other_fee],
            ]
            const shown = rows.filter(([, v]) => v != null)
            return (
              <section key={f.id ?? i} className="card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-5 sm:pt-5">
                  <h3 className="section-title">
                    Fee breakdown{f.academic_year ? ` · ${f.academic_year}` : ''}
                  </h3>
                  <VerificationBadge status={f.verification_status} />
                </div>
                <div className="mt-3 overflow-x-auto px-4 pb-4 sm:px-5 sm:pb-5">
                  <table className="w-full min-w-[300px] sm:min-w-[420px] text-left text-sm">
                    <tbody>
                      {shown.map(([label, v]) => (
                        <tr key={label} className="border-b border-slate-100">
                          <th className="py-2 pr-4 font-medium text-muted">{label}</th>
                          <td className="py-2 text-right font-semibold text-ink">{inr(v)}</td>
                        </tr>
                      ))}
                      {f.total_estimated != null && (
                        <tr className="bg-navy-50">
                          <th className="py-2.5 pr-4 font-semibold text-navy">Total estimated</th>
                          <td className="py-2.5 text-right font-bold text-navy">{inr(f.total_estimated)}</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                  <SourceLine sourceName={f.source_name} sourceUrl={f.source_url} academicYear={f.academic_year} />
                </div>
              </section>
            )
          })}

          {c.fees.length > 0 && (
            <section className="space-y-3">
              <h3 className="section-title">Course-wise fees</h3>
              {c.fees.map((f) => (
                <div key={f.id} className="card p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-ink">{f.course_name ?? 'Course fees'}</p>
                    <DemoBadgeIf status={f.verification_status} />
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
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
            </section>
          )}
        </div>
      )}

      <div className="mt-8">
        <h3 className="section-title">Scholarships</h3>
        {c.scholarships.length === 0 ? (
          <EmptyState
            title="No scholarships listed for this college yet"
            description="Scholarships linked to this college will appear here. You can also browse all scholarships on College360."
            action={
              <Link to="/scholarships">
                <Button variant="outline">Browse scholarships</Button>
              </Link>
            }
          />
        ) : (
          <ul className="mt-3 grid gap-3 lg:grid-cols-2">
            {c.scholarships.map((s) => {
              const link = safeExternalUrl(s.official_link)
              return (
                <li key={s.id} className="card p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="font-semibold text-ink">{s.name}</p>
                    <DemoBadgeIf status={s.verification_status} />
                  </div>
                  <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted">
                    {s.provider && <span>{s.provider}</span>}
                    {s.category && <span>{titleCase(s.category)}</span>}
                    {s.amount != null && <span className="font-semibold text-navy">{typeof s.amount === 'number' ? inr(s.amount) : s.amount}</span>}
                    {s.deadline && <span>Deadline {formatDate(s.deadline)}</span>}
                  </p>
                  {(s.benefits || s.description) && <Paragraphs text={s.benefits ?? s.description} className="mt-2 text-sm" />}
                  {s.eligibility && <p className="mt-2 text-sm text-muted">Eligibility: {s.eligibility}</p>}
                  {link && (
                    <a href={link} target="_blank" rel="noreferrer" className="mt-3 flex items-center gap-1 text-sm font-semibold text-royal hover:underline">
                      Official scholarship page <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

function PlacementsTab({ c }: { c: CollegeProfile }) {
  // Detailed rows win; legacy placement_reports are the fallback so the
  // same year is never shown twice with possibly different numbers.
  const rows: PlacementRow[] =
    c.placement_rows.length > 0
      ? c.placement_rows
      : c.placements.map((p) => ({
          id: p.id,
          academic_year: p.academic_year,
          placement_percentage: p.placement_percentage,
          highest_package_lpa: p.highest_package_lpa,
          average_package_lpa: p.average_package_lpa,
          median_package_lpa: p.median_package_lpa,
          verification_status: p.verification_status,
        }))
  const overall = overallPlacementRows(rows)
  const latest = overall[overall.length - 1]
  const deptRows = rows.filter((r) => r.department)
  const internships = rows.filter((r) => r.internship_info)

  return (
    <div>
      <SectionHeading title="Placements" subtitle="Statistics are shown only where the college has published placement data." />
      {rows.length === 0 ? (
        <EmptyState
          title="No placement data available yet"
          description="Placement statistics for this college have not been published here. Check the college's official placement reports."
        />
      ) : (
        <div className="space-y-5">
          {latest && (
            <div>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h3 className="section-title">
                  Latest reported{latest.academic_year ? ` · ${latest.academic_year}` : ''}
                </h3>
                <VerificationBadge status={latest.verification_status} />
              </div>
              <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <FactCard label="Students placed">
                  {latest.placement_percentage != null ? `${latest.placement_percentage}%` : '—'}
                </FactCard>
                <FactCard label="Highest package">{lpa(latest.highest_package_lpa)}</FactCard>
                <FactCard label="Average package">{lpa(latest.average_package_lpa)}</FactCard>
                <FactCard label="Median package">{lpa(latest.median_package_lpa)}</FactCard>
                <FactCard label="Lowest package">{lpa(latest.lowest_package_lpa)}</FactCard>
              </dl>
              <SourceLine sourceName={latest.source_name} sourceUrl={latest.source_url} academicYear={latest.academic_year} />
            </div>
          )}

          <PlacementChart rows={rows} />

          {overall.length > 0 && (
            <section className="card overflow-hidden">
              <h3 className="px-4 pt-4 sm:px-5 sm:pt-5 section-title">Year-wise placement reports</h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[560px] sm:min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-y border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-muted">
                      <th className="px-4 py-2 font-semibold sm:px-5">Year</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Placed</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Highest</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Average</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Median</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Lowest</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Verification</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...overall].reverse().map((r, i) => (
                      <tr key={r.id ?? i} className="border-b border-slate-100 last:border-0">
                        <td className="px-4 py-2.5 sm:px-5 font-medium text-ink">{r.academic_year ?? '—'}</td>
                        <td className="px-4 py-2.5 sm:px-5">{r.placement_percentage != null ? `${r.placement_percentage}%` : '—'}</td>
                        <td className="px-4 py-2.5 sm:px-5">{lpa(r.highest_package_lpa)}</td>
                        <td className="px-4 py-2.5 sm:px-5">{lpa(r.average_package_lpa)}</td>
                        <td className="px-4 py-2.5 sm:px-5">{lpa(r.median_package_lpa)}</td>
                        <td className="px-4 py-2.5 sm:px-5">{lpa(r.lowest_package_lpa)}</td>
                        <td className="px-4 py-2.5 sm:px-5"><VerificationBadge status={r.verification_status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {deptRows.length > 0 && (
            <section className="card overflow-hidden">
              <h3 className="px-4 pt-4 sm:px-5 sm:pt-5 section-title">Department-wise placements</h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[560px] sm:min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-y border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-muted">
                      <th className="px-4 py-2 font-semibold sm:px-5">Department</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Year</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Placed</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Highest</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Average</th>
                      <th className="px-4 py-2 font-semibold sm:px-5">Median</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deptRows.map((r, i) => (
                      <tr key={r.id ?? i} className="border-b border-slate-100 last:border-0">
                        <td className="px-4 py-2.5 sm:px-5 font-medium text-ink">{r.department}</td>
                        <td className="px-4 py-2.5 sm:px-5">{r.academic_year ?? '—'}</td>
                        <td className="px-4 py-2.5 sm:px-5">{r.placement_percentage != null ? `${r.placement_percentage}%` : '—'}</td>
                        <td className="px-4 py-2.5 sm:px-5">{lpa(r.highest_package_lpa)}</td>
                        <td className="px-4 py-2.5 sm:px-5">{lpa(r.average_package_lpa)}</td>
                        <td className="px-4 py-2.5 sm:px-5">{lpa(r.median_package_lpa)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {internships.length > 0 && (
            <section className="card p-4 sm:p-5">
              <h3 className="flex items-center gap-2 section-title">
                <Briefcase className="h-5 w-5 text-royal" aria-hidden /> Internships
              </h3>
              {internships.map((r, i) => (
                <div key={r.id ?? i} className="mt-2">
                  {r.academic_year && <p className="text-xs font-semibold uppercase tracking-wide text-muted">{r.academic_year}</p>}
                  <Paragraphs text={r.internship_info} className="mt-1" />
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {c.recruiters.length > 0 && (
        <section className="card mt-5 p-4 sm:p-5">
          <h3 className="section-title">Top recruiters</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {c.recruiters.map((r) => (
              <Badge key={r.id} tone="outline">{r.name}{r.sector ? ` · ${r.sector}` : ''}</Badge>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

const FACILITY_ICONS: [RegExp, typeof Building2][] = [
  [/hostel|accommodation/i, BedDouble],
  [/library/i, BookOpen],
  [/lab/i, FlaskConical],
  [/computer|it\b|wifi|internet/i, Monitor],
  [/sport|gym|fitness|playground/i, Dumbbell],
  [/mess|canteen|cafeteria|food/i, UtensilsCrossed],
  [/transport|bus/i, Bus],
  [/wifi/i, Wifi],
]

function facilityIcon(type?: string | null, name?: string | null) {
  const hay = `${type ?? ''} ${name ?? ''}`
  return FACILITY_ICONS.find(([re]) => re.test(hay))?.[1] ?? Building2
}

function InfrastructureTab({ c }: { c: CollegeProfile }) {
  const groups = useMemo(() => {
    const map = new Map<string, CollegeProfile['facilities']>()
    for (const f of c.facilities) {
      const key = titleCase(f.facility_type) || 'Facilities'
      map.set(key, [...(map.get(key) ?? []), f])
    }
    return [...map.entries()]
  }, [c.facilities])

  return (
    <div>
      <SectionHeading title="Infrastructure & facilities" />
      {c.facilities.length === 0 ? (
        <div className="space-y-4">
          <EmptyState
            title="No infrastructure details available yet"
            description="Campus infrastructure details (labs, library, sports facilities) have not been published here."
          />
          {c.hostel_available && (
            <div className="card p-4 sm:p-5">
              <p className="flex items-center gap-2 font-semibold text-ink">
                <BedDouble className="h-5 w-5 text-royal" aria-hidden /> Hostel available
              </p>
              <p className="mt-2 text-sm text-muted">
                This college reports hostel facilities. Room types, charges and availability are not
                listed here — confirm them with the college directly.
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map(([type, facilities]) => (
            <section key={type}>
              <h3 className="section-title">{type}</h3>
              <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {facilities.map((f, i) => {
                  const Icon = facilityIcon(f.facility_type, f.name)
                  const details =
                    f.details && typeof f.details === 'object'
                      ? Object.entries(f.details).filter(([, v]) => v != null && v !== '')
                      : []
                  return (
                    <li key={f.id ?? i} className="card overflow-hidden">
                      {f.image_url && (
                        <img
                          src={f.image_url}
                          alt={f.name ?? `${type} at ${c.name}`}
                          loading="lazy"
                          className="aspect-[16/9] w-full object-cover"
                          onError={(e) => {
                            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      )}
                      <div className="p-4">
                        <p className="flex items-center gap-2 break-words font-semibold text-ink">
                          <span className="icon-chip !h-8 !w-8 shrink-0"><Icon className="h-4 w-4" aria-hidden /></span>
                          {f.name ?? type}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {f.is_available != null && (
                            <Badge tone={f.is_available ? 'green' : 'red'}>
                              {f.is_available ? 'Available' : 'Not available'}
                            </Badge>
                          )}
                          {f.capacity != null && f.capacity !== '' && (
                            <Badge tone="outline">Capacity {f.capacity}</Badge>
                          )}
                        </div>
                        {f.description && <Paragraphs text={f.description} className="mt-2 text-sm" />}
                        {typeof f.details === 'string' && f.details && (
                          <Paragraphs text={f.details} className="mt-2 text-sm" />
                        )}
                        {details.length > 0 && (
                          <dl className="mt-2 space-y-1 text-sm">
                            {details.map(([k, v]) => (
                              <div key={k} className="flex justify-between gap-3">
                                <dt className="min-w-0 break-words text-muted">{titleCase(k)}</dt>
                                <dd className="min-w-0 break-words text-right font-medium text-ink">{String(v)}</dd>
                              </div>
                            ))}
                          </dl>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

function initials(name: string): string {
  return name
    .replace(/^(dr|prof|mr|mrs|ms)\.?\s+/i, '')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('')
}

function FacultyTab({ c }: { c: CollegeProfile }) {
  const [query, setQuery] = useState('')
  const visible = c.faculty.filter((f) => {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return [f.name, f.department, f.designation, f.specialization]
      .filter(Boolean)
      .some((v) => (v as string).toLowerCase().includes(q))
  })
  return (
    <div>
      <SectionHeading
        title="Faculty"
        subtitle={c.faculty.length ? `${c.faculty.length} faculty member${c.faculty.length === 1 ? '' : 's'} listed.` : undefined}
      />
      {c.faculty.length === 0 ? (
        <EmptyState
          title="No faculty information available yet"
          description="Faculty details for this college have not been published here."
        />
      ) : (
        <>
          <div className="relative mb-4 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name, department or specialisation…"
              aria-label="Search faculty"
              className="pl-9"
            />
          </div>
          {visible.length === 0 ? (
            <EmptyState title="No faculty match your search" description="Try a different name or department." />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {visible.map((f, i) => {
                const research = Array.isArray(f.research_interests)
                  ? f.research_interests.join(', ')
                  : f.research_interests
                return (
                  <li key={f.id ?? i} className="card p-4 sm:p-5">
                    <div className="flex items-center gap-3">
                      {f.photo_url ? (
                        <img
                          src={f.photo_url}
                          alt={`Photo of ${f.name}`}
                          loading="lazy"
                          className="h-14 w-14 shrink-0 rounded-full border border-slate-200 object-cover"
                          onError={(e) => {
                            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      ) : (
                        <span
                          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-navy to-royal text-base font-bold text-white"
                          aria-hidden
                        >
                          {initials(f.name)}
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink">{f.name}</p>
                        {f.designation && <p className="break-words text-sm text-royal">{f.designation}</p>}
                        {f.department && <p className="truncate text-sm text-muted">{f.department}</p>}
                      </div>
                    </div>
                    <dl className="mt-3 space-y-1.5 text-sm">
                      {f.qualification && (
                        <div><dt className="inline font-medium text-ink">Qualification: </dt><dd className="inline text-muted">{f.qualification}</dd></div>
                      )}
                      {f.specialization && (
                        <div><dt className="inline font-medium text-ink">Specialisation: </dt><dd className="inline text-muted">{f.specialization}</dd></div>
                      )}
                      {f.experience_years != null && (
                        <div><dt className="inline font-medium text-ink">Experience: </dt><dd className="inline text-muted">{f.experience_years} years</dd></div>
                      )}
                      {research && (
                        <div><dt className="inline font-medium text-ink">Research interests: </dt><dd className="inline text-muted">{research}</dd></div>
                      )}
                    </dl>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

function LocationTab({ c }: { c: CollegeProfile }) {
  const hasCoords = c.latitude != null && c.longitude != null
  const addressText = [c.name, c.address, c.city, c.district, c.state].filter(Boolean).join(', ')
  const destination = hasCoords ? `${c.latitude},${c.longitude}` : addressText
  const embedSrc = hasCoords
    ? `https://www.google.com/maps?q=${encodeURIComponent(destination)}&output=embed`
    : `https://www.google.com/maps?q=${encodeURIComponent(addressText)}&output=embed`
  const directionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`
  const mapUrl = safeExternalUrl(c.map_url)

  const nearbyGroups = useMemo(() => {
    const map = new Map<string, CollegeProfile['nearby']>()
    for (const n of c.nearby) {
      const key = titleCase(n.place_type) || 'Nearby places'
      map.set(key, [...(map.get(key) ?? []), n])
    }
    return [...map.entries()]
  }, [c.nearby])

  return (
    <div>
      <SectionHeading title="Location" subtitle={addressText} />
      <div className="card overflow-hidden">
        <iframe
          title={`Map showing the location of ${c.name}`}
          src={embedSrc}
          className="h-80 w-full border-0 sm:h-96"
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          allowFullScreen
        />
        <div className="flex flex-wrap items-center gap-2 p-4">
          <a href={directionsUrl} target="_blank" rel="noreferrer" className="w-full sm:w-auto">
            <Button className="w-full sm:w-auto">
              <Navigation className="h-4 w-4" aria-hidden /> Get directions
            </Button>
          </a>
          {mapUrl && (
            <a href={mapUrl} target="_blank" rel="noreferrer" className="w-full sm:w-auto">
              <Button variant="outline" className="w-full sm:w-auto">
                <MapPin className="h-4 w-4" aria-hidden /> Open in maps
              </Button>
            </a>
          )}
          {!hasCoords && (
            <p className="text-xs text-muted">
              Exact coordinates are not listed yet, so the map is centred on the college address.
            </p>
          )}
        </div>
      </div>

      <div className="mt-6">
        <h3 className="section-title">Nearby places</h3>
        {c.nearby.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              title="No nearby places listed yet"
              description="Nearby transport, hospitals, markets and other places will appear here once they are added and verified."
            />
          </div>
        ) : (
          <div className="mt-3 space-y-5">
            {nearbyGroups.map(([type, places]) => (
              <section key={type}>
                <h4 className="text-sm font-semibold uppercase tracking-wide text-muted">{type}</h4>
                <ul className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {places.map((n, i) => {
                    const url = safeExternalUrl(n.map_url)
                    return (
                      <li key={n.id ?? i} className="card p-4">
                        <p className="flex items-start justify-between gap-2 break-words font-semibold text-ink">
                          {n.name}
                          {n.distance_km != null && (
                            <Badge tone="blue" className="shrink-0">{n.distance_km} km</Badge>
                          )}
                        </p>
                        {n.address && <p className="mt-1 text-sm text-muted">{n.address}</p>}
                        {url && (
                          <a href={url} target="_blank" rel="noreferrer" className="mt-2 flex items-center gap-1 text-sm font-semibold text-royal hover:underline">
                            <MapPin className="h-3.5 w-3.5" aria-hidden /> View on map
                          </a>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function LinksTab({ c }: { c: CollegeProfile }) {
  const website = safeExternalUrl(c.website)
  const linkGroups = useMemo(() => {
    const map = new Map<string, CollegeProfile['links']>()
    for (const l of c.links) {
      const key = titleCase(l.link_type) || 'Important links'
      map.set(key, [...(map.get(key) ?? []), l])
    }
    return [...map.entries()]
  }, [c.links])

  return (
    <div className="space-y-8">
      <section>
        <SectionHeading title="Important links" subtitle="Official links provided for this college." />
        {c.links.length === 0 && !website ? (
          <EmptyState
            title="No official links listed yet"
            description="Links to the college website, admission portal and other official pages will appear here."
          />
        ) : (
          <div className="space-y-5">
            {website && c.links.length === 0 && (
              <ul className="grid gap-3 sm:grid-cols-2">
                <li>
                  <a
                    href={website}
                    target="_blank"
                    rel="noreferrer"
                    className="card-interactive flex items-center gap-3 p-4 font-medium text-ink"
                  >
                    <span className="icon-chip shrink-0"><Globe className="h-5 w-5" aria-hidden /></span>
                    <span className="min-w-0 break-words">Official website</span>
                    <ExternalLink className="ml-auto h-4 w-4 shrink-0 text-muted" aria-hidden />
                  </a>
                </li>
              </ul>
            )}
            {linkGroups.map(([type, links]) => (
              <div key={type}>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">{type}</h3>
                <ul className="mt-2 grid gap-3 sm:grid-cols-2">
                  {links.map((l, i) => {
                    const url = safeExternalUrl(l.url)
                    if (!url) return null
                    return (
                      <li key={l.id ?? i}>
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="card-interactive flex items-center gap-3 p-4 font-medium text-ink"
                        >
                          <span className="icon-chip shrink-0"><Link2 className="h-5 w-5" aria-hidden /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{l.label ?? titleCase(l.link_type) ?? 'Official link'}</span>
                            <span className="block truncate text-xs font-normal text-muted">{url}</span>
                          </span>
                          <ExternalLink className="ml-auto h-4 w-4 shrink-0 text-muted" aria-hidden />
                        </a>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h3 className="section-title">Documents &amp; prospectus</h3>
        {c.documents.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              icon={<FileText className="h-6 w-6" aria-hidden />}
              title="No documents uploaded yet"
              description="The college prospectus, brochures and official documents will be available for download here."
            />
          </div>
        ) : (
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {c.documents.map((d, i) => {
              const url = safeExternalUrl(d.url)
              if (!url) return null
              return (
                <li key={d.id ?? i}>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    download
                    className="card-interactive flex items-center gap-3 p-4 font-medium text-ink"
                  >
                    <span className="icon-chip shrink-0"><FileText className="h-5 w-5" aria-hidden /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{d.title ?? 'Document'}</span>
                      {d.document_type && (
                        <span className="block text-xs font-normal text-muted">{titleCase(d.document_type)}</span>
                      )}
                    </span>
                    <Download className="ml-auto h-4 w-4 shrink-0 text-muted" aria-hidden />
                  </a>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="card p-4 sm:p-5">
        <h3 className="section-title">Contact the college</h3>
        <ul className="mt-3 space-y-2 text-sm">
          {website && (
            <li>
              <a href={website} target="_blank" rel="noreferrer" className="flex min-w-0 items-start gap-2 break-all font-medium text-royal hover:underline">
                <Globe className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {c.website} <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              </a>
            </li>
          )}
          {(c.admission_email ?? c.email) && (
            <li>
              <a href={`mailto:${c.admission_email ?? c.email}`} className="flex min-w-0 items-start gap-2 break-all font-medium text-royal hover:underline">
                <Mail className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {c.admission_email ?? c.email}
                {c.admission_email && <span className="text-muted">(admissions)</span>}
              </a>
            </li>
          )}
          {(c.admission_phone ?? c.phone) && (
            <li>
              <a href={`tel:${c.admission_phone ?? c.phone}`} className="flex min-w-0 items-start gap-2 break-all font-medium text-royal hover:underline">
                <Phone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {c.admission_phone ?? c.phone}
                {c.admission_phone && <span className="text-muted">(admissions)</span>}
              </a>
            </li>
          )}
          {c.address && (
            <li className="flex items-start gap-2 text-muted">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              {[c.address, c.city, c.district, c.state].filter(Boolean).join(', ')}
            </li>
          )}
        </ul>
        {!website && !c.email && !c.phone && !c.address && (
          <p className="mt-2 text-sm text-muted">No contact details listed for this college yet.</p>
        )}
      </section>
    </div>
  )
}


/**
 * Student Connect tab: real summary from /api/student-connect (mentor
 * count, free/premium availability, SLA) with a link to the full college
 * Student Connect page. Honest states when nothing is configured yet.
 */
function StudentConnectTab({ c, slug }: { c: CollegeProfile; slug: string }) {
  const summary = useQuery({
    queryKey: ['sc-college-summary', c.id],
    queryFn: () => studentConnectApi.collegeSummary(c.id),
  })
  const href = `/colleges/${encodeURIComponent(slug)}/student-connect`
  return (
    <div>
      <SectionHeading
        title={`Talk to a verified student of ${c.name}`}
        subtitle="Current students whose college ID admin has verified — ask about admissions, branches, placements, hostels and campus life."
      />
      {summary.isPending ? (
        <LoadingSkeleton lines={3} />
      ) : summary.isError ? (
        <ErrorState
          error={summary.error}
          onRetry={() => summary.refetch()}
          title="Could not load Student Connect for this college"
        />
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          <div className="card p-4 sm:p-5">
            <h3 className="section-title">Free connect</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-700">
              {summary.data.free_connect_enabled
                ? 'Message a verified student for free. There is no guaranteed response — mentors reply when they can.'
                : 'Free connect is currently switched off by admin.'}
            </p>
            <p className="mt-2 text-sm text-slate-700">
              {summary.data.mentor_count > 0
                ? `${summary.data.mentor_count} verified student${summary.data.mentor_count === 1 ? '' : 's'} listed for this college.`
                : 'No verified students are listed for this college yet.'}
            </p>
          </div>
          <div className="card border-royal/40 p-4 sm:p-5">
            <h3 className="section-title">Premium consultation</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-700">
              {summary.data.premium_booking_available
                ? `Book a specific verified student. The mentor must start within ${summary.data.sla_hours} hour${summary.data.sla_hours === 1 ? '' : 's'} of confirmed payment — the exact deadline and price are shown before you pay.`
                : summary.data.premium_enabled
                  ? 'Premium booking is not available yet — admin has not configured pricing for this college.'
                  : 'Premium consultations are currently switched off by admin.'}
            </p>
          </div>
        </div>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <Link to={href} className="btn-primary w-full justify-center text-center sm:w-auto">
          <Users className="h-4 w-4" aria-hidden /> Open Student Connect
        </Link>
        <Link
          to={`/student-connect/apply?collegeId=${encodeURIComponent(c.id)}&name=${encodeURIComponent(c.name)}&slug=${encodeURIComponent(c.slug)}&city=${encodeURIComponent(c.city ?? '')}&state=${encodeURIComponent(c.state ?? '')}`}
          className="btn-secondary w-full justify-center text-center sm:w-auto"
        >
          I study here — become a mentor
        </Link>
      </div>
    </div>
  )
}
