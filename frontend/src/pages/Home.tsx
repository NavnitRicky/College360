import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQueries, useQuery } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import {
  ArrowRight,
  Award,
  BadgeCheck,
  BookOpen,
  Briefcase,
  CalendarDays,
  ChevronDown,
  GraduationCap,
  HelpCircle,
  MapPin,
  MessageSquare,
  Scale,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
} from 'lucide-react'
import { api } from '../lib/api'
import { formatPrice, mentoringApi } from '../lib/apiMentoring'
import { INDIAN_STATES } from '../lib/types'
import type { Review } from '../lib/types'
import { profileDisplayName, profileSummary } from '../components/ConnectButton'
import { SearchBar } from '../components/SearchBar'
import { CollegeCard } from '../components/CollegeCard'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { CollegeCardSkeleton, ListSkeleton } from '../components/LoadingSkeleton'
import { Card, CardContent } from '../components/ui/card'
import { Badge } from '../components/ui/badge'
import { DemoBadgeIf } from '../components/DemoBadge'
import { useMyProfile, type ProfileMemberType } from '../lib/useMyProfile'
import {
  MEMBER_TYPE_LABELS,
  reopenMemberTypeChooser,
  useChosenMemberType,
} from '../lib/memberTypeChoice'

const FAQS = [
  {
    q: 'Where does College360 get its college data?',
    a: 'College data comes from the College360 backend, which stores public information about colleges, courses, fees, placements, exams and scholarships. Every record carries a verification status, and sample (demo) values are labelled "Demo data — not verified" wherever they appear.',
  },
  {
    q: 'Are the fees and placement figures shown here final?',
    a: 'No. Fees and placement figures in the current seed data are sample values for demonstration and are labelled as demo. Always confirm fees, cutoffs and placement statistics on the college’s official website or prospectus before applying.',
  },
  {
    q: 'Do I need an account to browse colleges?',
    a: 'No — browsing, searching, filtering and comparing colleges is free and needs no account. An account is only needed to save colleges and comparisons, which are stored against your profile.',
  },
  {
    q: 'How do I save a college or a comparison?',
    a: 'Create a free account, then use the bookmark icon on any college card or the "Save comparison" button on the Compare page. Your saved items appear on your Dashboard.',
  },
  {
    q: 'Is College360 affiliated with any college or exam body?',
    a: 'No. College360 is an independent discovery platform. Exam names and conducting bodies are listed for information only; always verify dates on the official exam website.',
  },
]

function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-b border-slate-200 py-4">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-10 w-full items-center justify-between gap-4 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <span className="min-w-0 break-words text-base font-semibold text-slate-900">{q}</span>
        <ChevronDown className={`h-5 w-5 shrink-0 text-muted transition ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && <p className="mt-2 text-sm leading-relaxed text-slate-600">{a}</p>}
    </div>
  )
}

function SectionHeading({
  eyebrow,
  title,
  subtitle,
  action,
}: {
  eyebrow: string
  title: string
  subtitle: string
  action?: ReactNode
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 flex-1">
        <p className="eyebrow">{eyebrow}</p>
        <h2 className="mt-1 break-words text-2xl font-bold tracking-tight text-slate-900">{title}</h2>
        <p className="mt-1 max-w-2xl text-sm text-slate-600">{subtitle}</p>
      </div>
      {action}
    </div>
  )
}

function SectionLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="hidden shrink-0 items-center gap-1 text-sm font-medium text-royal hover:underline sm:inline-flex"
    >
      {children} <ArrowRight className="h-4 w-4" aria-hidden />
    </Link>
  )
}

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })

/** How each verification status should be read — explanatory copy only,
 *  no figures. Mirrors CONTRACT.md and the About page. */
const VERIFICATION_STATES = [
  { status: 'Officially verified', text: 'Confirmed against an official college or exam source.' },
  { status: 'Independently corroborated', text: 'Matched across more than one reliable public source.' },
  { status: 'College reported', text: 'Published by the college itself; not yet independently checked.' },
  { status: 'Student reported', text: 'Shared by a student; treat as a lead, not a fact.' },
  { status: 'Pending verification', text: 'Listed, but not yet checked against any source.' },
  { status: 'Demo data — not verified', text: 'Sample values from the seed data. Never treat these as real figures.' },
]


/** Personalised quick actions for the chosen member type (first-visit
 *  chooser, or the real profile type when logged in). */
const TYPE_ACTIONS: Record<
  ProfileMemberType,
  { heading: string; actions: { to: string; title: string; text: string }[] }
> = {
  aspiring_student: {
    heading: 'For aspiring students',
    actions: [
      { to: '/explore', title: 'Explore colleges', text: 'Find colleges by course, city and fees.' },
      { to: '/admissions', title: 'Admissions centre', text: 'Track applications and counselling.' },
      { to: '/student-connect', title: 'Talk to verified students', text: 'Free connect or premium — only admin-verified students are listed.' },
    ],
  },
  current_student: {
    heading: 'For current students',
    actions: [
      { to: '/network', title: 'Student network', text: 'Meet students from your college and beyond — no verification needed.' },
      { to: '/community', title: 'Community', text: 'Posts, questions and campus discussions.' },
      { to: '/student-connect/apply', title: 'Earn as a Verified Student', text: 'Admin verifies your college ID, then aspirants can book you.' },
    ],
  },
  passed_out: {
    heading: 'For passed-out students',
    actions: [
      { to: '/network', title: 'Alumni network', text: 'Reconnect with your college and its students.' },
      { to: '/community', title: 'Community', text: 'Share experience and answer aspirants.' },
      { to: '/explore', title: 'Explore colleges', text: 'See how your college and others are listed.' },
    ],
  },
}

function MemberTypeStrip() {
  const chosen = useChosenMemberType()
  const { memberType: profileType } = useMyProfile()
  const type = profileType ?? chosen
  if (!type) return null
  const config = TYPE_ACTIONS[type]
  return (
    <section className="container-x pt-10" aria-labelledby="home-for-you">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow">For you · {MEMBER_TYPE_LABELS[type]}</p>
          <h2 id="home-for-you" className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            {config.heading}
          </h2>
        </div>
        {!profileType && (
          <button
            type="button"
            onClick={reopenMemberTypeChooser}
            className="shrink-0 py-1 text-sm font-medium text-royal hover:underline"
          >
            Change — I am not a {MEMBER_TYPE_LABELS[type].toLowerCase()}
          </button>
        )}
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-3">
        {config.actions.map((a) => (
          <Link key={a.to + a.title} to={a.to} className="card-interactive block p-4 sm:p-5">
            <p className="flex items-center justify-between gap-2 font-semibold text-slate-900">
              {a.title}
              <ArrowRight className="h-4 w-4 shrink-0 text-royal" aria-hidden />
            </p>
            <p className="mt-1 text-sm leading-relaxed text-slate-600">{a.text}</p>
          </Link>
        ))}
      </div>
    </section>
  )
}

export function HomePage() {
  const popular = useQuery({
    queryKey: ['colleges', 'home-popular'],
    queryFn: () => api.listColleges({ limit: 6, sort: 'nirf' }),
  })
  const courses = useQuery({ queryKey: ['courses', 'home'], queryFn: () => api.listCourses() })
  const exams = useQuery({ queryKey: ['exams', 'home'], queryFn: api.listExams })
  const scholarships = useQuery({
    queryKey: ['scholarships', 'home'],
    queryFn: () => api.listScholarships(),
  })
  const posts = useQuery({
    queryKey: ['posts', 'home'],
    queryFn: () => api.listPosts({ limit: 3, sort: 'latest' }),
  })
  const students = useQuery({
    queryKey: ['students', 'home'],
    queryFn: () => api.listStudents({ limit: 3 }),
  })
  const mentors = useQuery({
    queryKey: ['mentors', 'home'],
    queryFn: () => mentoringApi.listMentors({ limit: 3, sort: 'rating' }),
  })

  // Verified student reviews: real review rows from the featured colleges.
  const featured = popular.data?.data ?? []
  const reviewQueries = useQueries({
    queries: featured.slice(0, 4).map((c) => ({
      queryKey: ['college-reviews', 'home', c.slug],
      queryFn: () => api.listCollegeReviews(c.slug, 1, 5),
      enabled: featured.length > 0,
    })),
  })
  const homeReviews = useMemo(() => {
    const rows: { review: Review; collegeName: string; collegeSlug: string }[] = []
    reviewQueries.forEach((q, i) => {
      const college = featured[i]
      if (!college || !q.data) return
      q.data.data.forEach((r) => rows.push({ review: r, collegeName: college.name, collegeSlug: college.slug }))
    })
    return rows
      .filter((x) => x.review.verified_enrolment || x.review.rating >= 4)
      .sort((a, b) => b.review.rating - a.review.rating)
      .slice(0, 3)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewQueries, popular.data])
  const reviewsLoading = reviewQueries.some((q) => q.isPending)
  const reviewsError = reviewQueries.length > 0 && reviewQueries.every((q) => q.isError)

  const upcomingDeadlines = (exams.data?.data ?? [])
    .flatMap((e) => (e.dates ?? []).map((d) => ({ exam: e, date: d })))
    .filter((x) => new Date(x.date.event_date) >= new Date())
    .sort((a, b) => a.date.event_date.localeCompare(b.date.event_date))
    .slice(0, 4)

  const upcomingScholarships = (scholarships.data?.data ?? [])
    .filter((s) => s.deadline && new Date(s.deadline) >= new Date())
    .sort((a, b) => (a.deadline as string).localeCompare(b.deadline as string))
    .slice(0, 4)
  const scholarshipList = upcomingScholarships.length > 0
    ? upcomingScholarships
    : (scholarships.data?.data ?? []).slice(0, 4)

  return (
    <div>
      {/* (2) Hero */}
      <section className="bg-navy text-white">
        <div className="container-x py-10 sm:py-20">
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
            <Badge tone="cyan" className="mb-4">
              <Sparkles className="h-3 w-3" aria-hidden /> Discover • Compare • Decide
            </Badge>
            <h1 className="max-w-3xl break-words text-3xl font-extrabold leading-tight tracking-tight sm:text-5xl">
              Find the college that fits your future.
            </h1>
            <p className="mt-4 max-w-2xl text-base text-slate-300 sm:text-lg">
              Explore colleges across India, compare courses, fees and placements,
              and track entrance exams and scholarships — with every figure
              labelled honestly.
            </p>
            <div className="mt-8 max-w-3xl rounded-2xl bg-white p-2 shadow-lift">
              <SearchBar size="lg" />
            </div>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <Link to="/explore" className="btn-secondary w-full justify-center px-5 py-2.5 text-base sm:w-auto">
                Explore colleges <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
              <Link to="/compare" className="btn-ghost-light w-full justify-center px-5 py-2.5 text-base sm:w-auto">
                <Scale className="h-4 w-4" aria-hidden /> Compare colleges
              </Link>
            </div>
            <div className="mt-10 grid gap-4 border-t border-white/10 pt-6 sm:grid-cols-3">
              {[
                { icon: ShieldCheck, title: 'Honest data', text: 'Demo figures are always labelled — never presented as real.' },
                { icon: Scale, title: 'Side-by-side compare', text: 'Compare up to 5 colleges on fees, courses and more.' },
                { icon: CalendarDays, title: 'Exams & deadlines', text: 'Track entrance exam dates and scholarship deadlines.' },
              ].map((f) => (
                <div key={f.title} className="flex items-start gap-3">
                  <f.icon className="mt-0.5 h-5 w-5 shrink-0 text-cyan" aria-hidden />
                  <div className="min-w-0">
                    <p className="font-semibold text-white">{f.title}</p>
                    <p className="text-sm text-slate-300">{f.text}</p>
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        </div>
      </section>

      <MemberTypeStrip />

      {/* (3) Featured colleges */}
      <section className="container-x py-12" aria-labelledby="home-featured">
        <div id="home-featured">
          <SectionHeading
            eyebrow="Featured colleges"
            title="Colleges worth a closer look"
            subtitle="A starting point from the live catalogue — browse the full list to filter by what matters to you."
            action={<SectionLink to="/explore">View all colleges</SectionLink>}
          />
        </div>
        {popular.isPending ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <CollegeCardSkeleton key={i} />
            ))}
          </div>
        ) : popular.isError ? (
          <ErrorState error={popular.error} onRetry={() => popular.refetch()} title="Could not load colleges" />
        ) : popular.data.data.length === 0 ? (
          <EmptyState
            title="No colleges listed yet"
            description="The catalogue is empty. Check back once colleges have been added."
          />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {popular.data.data.map((c) => (
              <CollegeCard key={c.id} college={c} />
            ))}
          </div>
        )}
      </section>

      {/* (4) Popular courses / career paths */}
      <section className="bg-white py-12" aria-labelledby="home-courses">
        <div className="container-x" id="home-courses">
          <SectionHeading
            eyebrow="Courses & career paths"
            title="Popular fields of study"
            subtitle="Start from a field you care about, then see which colleges offer it."
            action={<SectionLink to="/courses">Browse all courses</SectionLink>}
          />
          {courses.isPending ? (
            <ListSkeleton rows={2} />
          ) : courses.isError ? (
            <ErrorState error={courses.error} onRetry={() => courses.refetch()} title="Could not load courses" />
          ) : courses.data.data.length === 0 ? (
            <EmptyState title="No courses listed yet" description="Course listings will appear here once they are added." />
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {['Engineering', 'Medical', 'Management', 'Computer Science', 'Commerce', 'Law', 'Design', 'Pharmacy'].map(
                  (c) => (
                    <Link
                      key={c}
                      to={`/courses?category=${encodeURIComponent(c)}`}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-900 transition hover:border-navy hover:text-navy focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                    >
                      <BookOpen className="h-3.5 w-3.5 text-royal" aria-hidden /> {c}
                    </Link>
                  ),
                )}
              </div>
              <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {courses.data.data.slice(0, 6).map((course) => (
                  <Link key={course.id} to={`/courses/${course.id}`} className="card-interactive block p-4 sm:p-5">
                    <div className="flex items-start gap-3">
                      <span className="icon-chip">
                        <BookOpen className="h-5 w-5" aria-hidden />
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900">{course.name}</p>
                        <p className="mt-0.5 text-sm text-slate-600">{course.degree ?? course.category}</p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Badge tone="violet">{course.category}</Badge>
                      {course.duration_years != null && (
                        <Badge tone="outline">{course.duration_years} years</Badge>
                      )}
                    </div>
                    {course.description && (
                      <p className="mt-3 line-clamp-2 text-sm text-slate-600">{course.description}</p>
                    )}
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      {/* (5) Comparison teaser */}
      <section className="bg-navy py-12 text-white">
        <div className="container-x flex flex-col items-start gap-6 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <p className="eyebrow !text-cyan">Compare</p>
            <h2 className="mt-1 flex items-center gap-2 break-words text-2xl font-bold tracking-tight">
              <Scale className="h-6 w-6 shrink-0 text-cyan" aria-hidden /> Compare colleges side by side
            </h2>
            <p className="mt-2 max-w-xl text-slate-300">
              Pick 2–5 colleges and see courses, fees and placements in one table,
              with differences highlighted.
            </p>
          </div>
          <Link to="/compare" className="btn-secondary w-full shrink-0 justify-center px-5 py-2.5 text-base sm:w-auto">
            Start comparing <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </div>
      </section>

      {/* (6) Networking intro — real public profiles only */}
      <section className="container-x py-12" aria-labelledby="home-network">
        <div id="home-network">
          <SectionHeading
            eyebrow="Networking"
            title="Meet students from the colleges you are considering"
            subtitle="Connect with current students and alumni, ask real questions, and learn what campus life is actually like."
            action={<SectionLink to="/network">Browse the student network</SectionLink>}
          />
        </div>
        {students.isPending ? (
          <ListSkeleton rows={3} />
        ) : students.isError ? (
          <ErrorState error={students.error} onRetry={() => students.refetch()} title="Could not load students" />
        ) : (students.data?.data ?? []).length === 0 ? (
          <EmptyState
            title="No student profiles yet"
            description="Student profiles will appear here once students create them. Be among the first to join the network."
            icon={<Users className="h-6 w-6" aria-hidden />}
            action={
              <Link to="/register" className="btn-primary">
                Create your profile
              </Link>
            }
          />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {(students.data?.data ?? []).map((s) => (
              <Link key={s.user_id} to={`/network/${s.user_id}`} className="card-interactive block p-4 sm:p-5">
                <div className="flex items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-navy text-base font-bold text-white" aria-hidden>
                    {(profileDisplayName(s)[0] ?? 'C').toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">{profileDisplayName(s)}</p>
                    <p className="mt-0.5 text-sm text-slate-600">{profileSummary(s) || 'College360 member'}</p>
                  </div>
                </div>
                {s.bio && <p className="mt-3 line-clamp-2 text-sm text-slate-600">{s.bio}</p>}
                <p className="mt-3 text-sm font-medium text-royal">View profile →</p>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* (7) Communities / discussions teaser — real recent posts only */}
      <section className="bg-white py-12" aria-labelledby="home-community">
        <div className="container-x" id="home-community">
          <SectionHeading
            eyebrow="Community"
            title="What students are discussing"
            subtitle="Recent posts from the community — questions, experiences and advice from real students."
            action={<SectionLink to="/community">Visit the community</SectionLink>}
          />
          {posts.isPending ? (
            <ListSkeleton rows={3} />
          ) : posts.isError ? (
            <ErrorState error={posts.error} onRetry={() => posts.refetch()} title="Could not load community posts" />
          ) : (posts.data?.data ?? []).length === 0 ? (
            <EmptyState
              title="No discussions yet"
              description="Nobody has posted in the community yet. Start the first conversation."
              icon={<MessageSquare className="h-6 w-6" aria-hidden />}
              action={
                <Link to="/community" className="btn-primary">
                  Go to the community
                </Link>
              }
            />
          ) : (
            <div className="grid gap-5 lg:grid-cols-3">
              {(posts.data?.data ?? []).map((p) => (
                <Link key={p.id} to="/community" className="card-interactive block p-4 sm:p-5">
                  <p className="line-clamp-3 text-sm leading-relaxed text-slate-900">
                    {p.body || (p.shared_post ? `Reposted: ${p.shared_post.body}` : 'Reposted a post')}
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-slate-100 pt-3 text-xs text-slate-600">
                    <span className="min-w-0 break-words font-medium">{profileDisplayName(p.author)}</span>
                    <span className="shrink-0">
                      {p.like_count} like{p.like_count === 1 ? '' : 's'} · {p.comment_count} comment
                      {p.comment_count === 1 ? '' : 's'}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* (8) Verified student reviews — real rows only */}
      <section className="container-x py-12" aria-labelledby="home-reviews">
        <div id="home-reviews">
          <SectionHeading
            eyebrow="Student reviews"
            title="Verified reviews from real students"
            subtitle="Only reviews students actually wrote — verified enrolment is badged, and we never publish invented testimonials."
            action={<SectionLink to="/explore">Read reviews on college pages</SectionLink>}
          />
        </div>
        {reviewsLoading ? (
          <ListSkeleton rows={3} />
        ) : reviewsError ? (
          <ErrorState
            error={new Error('Could not load reviews right now.')}
            title="Could not load reviews"
          />
        ) : homeReviews.length === 0 ? (
          <EmptyState
            title="No verified reviews yet"
            description="No verified or highly-rated student reviews have been published yet. Reviews appear here once students share them on college pages."
            icon={<Star className="h-6 w-6" aria-hidden />}
            action={
              <Link to="/explore" className="btn-primary">
                Explore colleges
              </Link>
            }
          />
        ) : (
          <div className="grid gap-5 lg:grid-cols-3">
            {homeReviews.map(({ review, collegeName, collegeSlug }) => (
              <article key={review.id} className="card flex flex-col p-4 sm:p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-0.5" aria-label={`${review.rating} out of 5 stars`}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Star
                        key={n}
                        className={`h-4 w-4 ${n <= review.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`}
                        aria-hidden
                      />
                    ))}
                  </span>
                  <span className="text-sm font-semibold text-slate-900">{review.rating}/5</span>
                  {review.verified_enrolment && (
                    <Badge tone="green">
                      <BadgeCheck className="h-3 w-3" aria-hidden /> Verified enrolment
                    </Badge>
                  )}
                </div>
                {review.title && <p className="mt-3 font-semibold text-slate-900">{review.title}</p>}
                {review.body && <p className="mt-1 line-clamp-3 text-sm leading-relaxed text-slate-600">{review.body}</p>}
                <p className="mt-4 border-t border-slate-100 pt-3 text-sm text-slate-600">
                  <Link to={`/colleges/${collegeSlug}`} className="font-medium text-royal hover:underline">
                    {collegeName}
                  </Link>
                  {review.academic_year ? ` · ${review.academic_year}` : ''}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* (9) Admission / exam updates — real exam_dates */}
      <section className="bg-white py-12" aria-labelledby="home-exams">
        <div className="container-x" id="home-exams">
          <SectionHeading
            eyebrow="Admissions & exams"
            title="Admission and exam updates"
            subtitle="Upcoming dates from the entrance exams we track. Always verify on the official exam website before planning around a date."
            action={<SectionLink to="/exams">All exams</SectionLink>}
          />
          {exams.isPending ? (
            <ListSkeleton rows={3} />
          ) : exams.isError ? (
            <ErrorState error={exams.error} onRetry={() => exams.refetch()} title="Could not load exam dates" />
          ) : upcomingDeadlines.length === 0 ? (
            <EmptyState
              title="No upcoming exam dates listed yet"
              description="No future exam dates are listed right now. Check the Exams page for the full calendar."
              icon={<CalendarDays className="h-6 w-6" aria-hidden />}
              action={
                <Link to="/exams" className="btn-primary">
                  View all exams
                </Link>
              }
            />
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {upcomingDeadlines.map(({ exam, date }) => (
                <Link key={date.id} to={`/exams/${exam.slug}`} className="card-interactive block p-4 sm:p-5">
                  <div className="flex items-start gap-3">
                    <span className="icon-chip">
                      <CalendarDays className="h-5 w-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">
                        {exam.name} — {date.event_name}
                      </p>
                      <p className="mt-0.5 text-sm text-slate-600">{fmtDate(date.event_date)}</p>
                    </div>
                  </div>
                  <DemoBadgeIf status={exam.verification_status} className="mt-3" />
                </Link>
              ))}
            </div>
          )}
          <p className="mt-6 text-sm text-slate-600">
            Applying this year?{' '}
            <Link to="/admissions" className="font-medium text-royal hover:underline">
              Open the Admissions centre →
            </Link>
          </p>
        </div>
      </section>

      {/* (10) Scholarships */}
      <section className="container-x py-12" aria-labelledby="home-scholarships">
        <div id="home-scholarships">
          <SectionHeading
            eyebrow="Scholarships"
            title="Funding worth checking"
            subtitle="Scholarships with upcoming deadlines first. Confirm eligibility and deadlines on the official provider page."
            action={<SectionLink to="/scholarships">All scholarships</SectionLink>}
          />
        </div>
        {scholarships.isPending ? (
          <ListSkeleton rows={3} />
        ) : scholarships.isError ? (
          <ErrorState error={scholarships.error} onRetry={() => scholarships.refetch()} title="Could not load scholarships" />
        ) : scholarshipList.length === 0 ? (
          <EmptyState
            title="No scholarships listed yet"
            description="Scholarships will appear here once they are added."
            icon={<Award className="h-6 w-6" aria-hidden />}
          />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {scholarshipList.map((s) => (
              <Link key={s.id} to={`/scholarships/${s.id}`} className="card-interactive block p-4 sm:p-5">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet">
                    <Award className="h-5 w-5" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">{s.name}</p>
                    <p className="mt-0.5 text-sm text-slate-600">{s.provider ?? 'Provider not listed'}</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {s.category && <Badge tone="violet">{s.category}</Badge>}
                  <DemoBadgeIf status={s.verification_status} />
                </div>
                {s.deadline && (
                  <p className="mt-3 flex items-center gap-1.5 text-sm text-slate-600">
                    <CalendarDays className="h-4 w-4 text-royal" aria-hidden />
                    Deadline: {fmtDate(s.deadline)}
                  </p>
                )}
              </Link>
            ))}
          </div>
        )}
        <p className="mt-6 text-sm text-slate-600">
          Not sure what you qualify for?{' '}
          <Link to="/scholarships/tools" className="font-medium text-royal hover:underline">
            Try the scholarship eligibility checker →
          </Link>
        </p>
      </section>

      {/* (11) Mentorship teaser — real mentors only */}
      <section className="bg-white py-12" aria-labelledby="home-mentors">
        <div className="container-x" id="home-mentors">
          <SectionHeading
            eyebrow="Mentorship"
            title="Learn from students who have been there"
            subtitle="Book a 1:1 session with a verified mentor from a college you are considering."
            action={<SectionLink to="/mentors">Find a mentor</SectionLink>}
          />
          {mentors.isPending ? (
            <ListSkeleton rows={3} />
          ) : mentors.isError ? (
            <ErrorState error={mentors.error} onRetry={() => mentors.refetch()} title="Could not load mentors" />
          ) : (mentors.data?.data ?? []).length === 0 ? (
            <EmptyState
              title="No mentors listed yet"
              description="Mentors will appear here once they create a mentor profile."
              icon={<GraduationCap className="h-6 w-6" aria-hidden />}
              action={
                <Link to="/mentors" className="btn-primary">
                  Browse mentors
                </Link>
              }
            />
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {(mentors.data?.data ?? []).map((m) => (
                <Link key={m.user_id} to={`/mentors/${m.user_id}`} className="card-interactive block p-4 sm:p-5">
                  <div className="flex items-start gap-3">
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-navy text-base font-bold text-white" aria-hidden>
                      {(profileDisplayName(m.profile)[0] ?? 'M').toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                        {profileDisplayName(m.profile)}
                        {m.verified && (
                          <Badge tone="green">
                            <BadgeCheck className="h-3 w-3" aria-hidden /> Verified
                          </Badge>
                        )}
                      </p>
                      <p className="mt-0.5 text-sm text-slate-600">
                        {m.college_name ?? 'College not listed'}
                        {m.course ? ` · ${m.course}` : ''}
                      </p>
                    </div>
                  </div>
                  {m.rating_avg != null && (
                    <p className="mt-3 flex items-center gap-1 text-sm text-slate-600">
                      <Star className="h-4 w-4 fill-amber-400 text-amber-400" aria-hidden />
                      {m.rating_avg.toFixed(1)} · {m.rating_count} review{m.rating_count === 1 ? '' : 's'}
                    </p>
                  )}
                  <p className="mt-2 text-sm font-medium text-slate-900">
                    {formatPrice(m.price_30)}
                    {m.price_30 != null ? ' / 30 min' : ''}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* (12) Events / internships / opportunities teaser */}
      <section className="container-x py-12" aria-labelledby="home-events">
        <div id="home-events">
          <SectionHeading
            eyebrow="Events & opportunities"
            title="Events, internships and opportunities"
            subtitle="College events, fests, workshops and internships shared by colleges and the community."
            action={<SectionLink to="/events">Browse all events</SectionLink>}
          />
        </div>
        <Card>
          <CardContent className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <span className="icon-chip-lg">
              <Briefcase className="h-6 w-6" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="section-title">Discover what is happening on campus</h3>
              <p className="section-subtitle">
                Event listings are published by colleges and organisers. Open the events page to see what is
                currently listed — if nothing is there yet, you will see an honest empty state, not made-up events.
              </p>
            </div>
            <Link to="/events" className="btn-primary w-full shrink-0 justify-center sm:w-auto">
              Browse events <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          </CardContent>
        </Card>
      </section>

      {/* (13) Browse by state */}
      <section className="bg-white py-12" aria-labelledby="home-states">
        <div className="container-x" id="home-states">
          <SectionHeading
            eyebrow="Browse by location"
            title="Find colleges where you want to study"
            subtitle="Pick a state to see every college we list there."
          />
          <div className="flex flex-wrap gap-2">
            {INDIAN_STATES.map((s) => (
              <Link
                key={s}
                to={`/explore?state=${encodeURIComponent(s)}`}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-900 transition hover:border-navy hover:text-navy focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <MapPin className="h-3.5 w-3.5 text-royal" aria-hidden /> {s}
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* (14) Trust / verification explainer */}
      <section className="container-x py-12" aria-labelledby="home-trust">
        <div id="home-trust">
          <SectionHeading
            eyebrow="Trust & verification"
            title="How to read the data on College360"
            subtitle="Every record carries a verification status. Here is what each one means — and why demo values are never presented as real."
          />
        </div>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {VERIFICATION_STATES.map((v) => (
            <Card key={v.status} className="p-4 sm:p-5">
              <CardContent className="px-0 py-0">
                <p className="flex items-center gap-2 font-semibold text-slate-900">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-royal" aria-hidden /> {v.status}
                </p>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{v.text}</p>
              </CardContent>
            </Card>
          ))}
        </div>
        <p className="mt-6 text-sm text-slate-600">
          Read the full explanation on the{' '}
          <Link to="/about#verification" className="font-medium text-royal hover:underline">
            About page →
          </Link>
        </p>
      </section>

      {/* (15) FAQ */}
      <section className="bg-white py-12" aria-labelledby="home-faq">
        <div className="container-x max-w-3xl" id="home-faq">
          <h2 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
            <HelpCircle className="h-6 w-6 shrink-0 text-royal" aria-hidden /> Frequently asked questions
          </h2>
          <div className="mt-4">
            {FAQS.map((f) => (
              <FaqItem key={f.q} q={f.q} a={f.a} />
            ))}
          </div>
          <p className="mt-6 text-sm text-slate-600">
            Still stuck? Visit the <Link to="/help" className="font-medium text-royal hover:underline">Help centre</Link> or{' '}
            <Link to="/contact" className="font-medium text-royal hover:underline">contact us</Link>.
          </p>
        </div>
      </section>
    </div>
  )
}
