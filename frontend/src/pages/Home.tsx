import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import {
  ArrowRight,
  Award,
  BookOpen,
  CalendarDays,
  ChevronDown,
  MapPin,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { api } from '../lib/api'
import { INDIAN_STATES } from '../lib/types'
import { SearchBar } from '../components/SearchBar'
import { CollegeCard } from '../components/CollegeCard'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { CollegeCardSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Badge } from '../components/ui/badge'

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
        className="flex w-full items-center justify-between gap-4 text-left"
      >
        <span className="text-base font-semibold text-ink">{q}</span>
        <ChevronDown className={`h-5 w-5 shrink-0 text-muted transition ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && <p className="mt-2 text-sm leading-relaxed text-muted">{a}</p>}
    </div>
  )
}

export function HomePage() {
  const popular = useQuery({
    queryKey: ['colleges', 'home-popular'],
    queryFn: () => api.listColleges({ limit: 6, sort: 'nirf' }),
  })
  const exams = useQuery({ queryKey: ['exams', 'home'], queryFn: api.listExams })
  const scholarships = useQuery({
    queryKey: ['scholarships', 'home'],
    queryFn: () => api.listScholarships(),
  })

  const upcomingDeadlines = (exams.data?.data ?? [])
    .flatMap((e) => (e.dates ?? []).map((d) => ({ exam: e, date: d })))
    .filter((x) => new Date(x.date.event_date) >= new Date())
    .sort((a, b) => a.date.event_date.localeCompare(b.date.event_date))
    .slice(0, 4)

  return (
    <div>
      {/* Hero */}
      <section className="bg-navy text-white">
        <div className="container-x py-14 sm:py-20">
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
            <Badge tone="cyan" className="mb-4">
              <Sparkles className="h-3 w-3" aria-hidden /> Discover • Compare • Decide
            </Badge>
            <h1 className="max-w-3xl text-4xl font-extrabold leading-tight sm:text-5xl">
              Your College Journey Starts Here.
            </h1>
            <p className="mt-4 max-w-2xl text-lg text-slate-300">
              Explore colleges across India, compare courses, fees and placements,
              and track entrance exams and scholarships — with every figure
              labelled honestly.
            </p>
            <div className="mt-8 max-w-3xl">
              <SearchBar size="lg" />
            </div>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button variant="secondary" size="lg" onClick={() => (window.location.href = '/explore')}>
                Explore colleges <ArrowRight className="h-4 w-4" aria-hidden />
              </Button>
              <Button
                variant="ghostLight"
                size="lg"
                onClick={() => (window.location.href = '/compare')}
              >
                <Scale className="h-4 w-4" aria-hidden /> Compare colleges
              </Button>
            </div>
          </motion.div>
        </div>
      </section>

      {/* Trust strip */}
      <section className="border-b border-slate-200 bg-white">
        <div className="container-x grid gap-4 py-6 sm:grid-cols-3">
          {[
            { icon: ShieldCheck, title: 'Honest data', text: 'Demo figures are always labelled — never presented as real.' },
            { icon: Scale, title: 'Side-by-side compare', text: 'Compare up to 5 colleges on fees, courses and more.' },
            { icon: CalendarDays, title: 'Exams & deadlines', text: 'Track entrance exam dates and scholarship deadlines.' },
          ].map((f) => (
            <div key={f.title} className="flex items-start gap-3">
              <f.icon className="mt-0.5 h-5 w-5 shrink-0 text-royal" aria-hidden />
              <div>
                <p className="font-semibold text-ink">{f.title}</p>
                <p className="text-sm text-muted">{f.text}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Popular colleges */}
      <section className="container-x py-12">
        <div className="mb-6 flex items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-ink">Popular colleges</h2>
            <p className="mt-1 text-sm text-muted">A starting point — browse the full list to filter by your needs.</p>
          </div>
          <Link to="/explore" className="hidden shrink-0 text-sm font-semibold text-royal hover:underline sm:inline">
            View all →
          </Link>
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

      {/* Browse by state */}
      <section className="bg-white py-12">
        <div className="container-x">
          <h2 className="text-2xl font-bold text-ink">Browse by state</h2>
          <p className="mt-1 text-sm text-muted">Find colleges where you want to study.</p>
          <div className="mt-6 flex flex-wrap gap-2">
            {INDIAN_STATES.map((s) => (
              <Link
                key={s}
                to={`/explore?state=${encodeURIComponent(s)}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-ink transition hover:border-navy hover:text-navy"
              >
                <MapPin className="h-3.5 w-3.5 text-royal" aria-hidden /> {s}
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Courses + deadlines + scholarships */}
      <section className="container-x grid gap-5 py-12 lg:grid-cols-3">
        <Card>
          <CardHeader title="Explore courses" subtitle="Popular fields of study" />
          <CardContent>
            <div className="flex flex-wrap gap-2">
              {['Engineering', 'Medical', 'Management', 'Computer Science', 'Commerce', 'Law', 'Design', 'Pharmacy'].map(
                (c) => (
                  <Link
                    key={c}
                    to={`/courses?category=${encodeURIComponent(c)}`}
                    className="rounded-full bg-navy-50 px-3 py-1.5 text-sm font-medium text-navy hover:bg-navy hover:text-white"
                  >
                    {c}
                  </Link>
                ),
              )}
            </div>
            <Link to="/courses" className="mt-4 inline-block text-sm font-semibold text-royal hover:underline">
              Browse all courses →
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader title="Upcoming deadlines" subtitle="Entrance exam dates" />
          <CardContent>
            {exams.isPending ? (
              <p className="text-sm text-muted">Loading exam dates…</p>
            ) : exams.isError ? (
              <p className="text-sm text-danger">Could not load exam dates right now.</p>
            ) : upcomingDeadlines.length === 0 ? (
              <p className="text-sm text-muted">
                No upcoming exam dates are listed yet. Check the Exams page for the full calendar.
              </p>
            ) : (
              <ul className="space-y-3">
                {upcomingDeadlines.map(({ exam, date }) => (
                  <li key={date.id} className="flex items-start gap-3">
                    <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
                    <div>
                      <Link to={`/exams/${exam.slug}`} className="text-sm font-semibold text-ink hover:text-royal">
                        {exam.name} — {date.event_name}
                      </Link>
                      <p className="text-xs text-muted">
                        {new Date(date.event_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <Link to="/exams" className="mt-4 inline-block text-sm font-semibold text-royal hover:underline">
              All exams →
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader title="Scholarships" subtitle="Funding worth checking" />
          <CardContent>
            {scholarships.isPending ? (
              <p className="text-sm text-muted">Loading scholarships…</p>
            ) : scholarships.isError ? (
              <p className="text-sm text-danger">Could not load scholarships right now.</p>
            ) : (scholarships.data?.data ?? []).length === 0 ? (
              <p className="text-sm text-muted">No scholarships listed yet.</p>
            ) : (
              <ul className="space-y-3">
                {(scholarships.data?.data ?? []).slice(0, 4).map((s) => (
                  <li key={s.id} className="flex items-start gap-3">
                    <Award className="mt-0.5 h-4 w-4 shrink-0 text-violet" aria-hidden />
                    <div>
                      <Link to={`/scholarships/${s.id}`} className="text-sm font-semibold text-ink hover:text-royal">
                        {s.name}
                      </Link>
                      <p className="text-xs text-muted">{s.provider ?? 'Provider not listed'}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <Link to="/scholarships" className="mt-4 inline-block text-sm font-semibold text-royal hover:underline">
              All scholarships →
            </Link>
          </CardContent>
        </Card>
      </section>

      {/* Comparison teaser */}
      <section className="bg-navy py-12 text-white">
        <div className="container-x flex flex-col items-start gap-6 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-2xl font-bold">
              <Scale className="h-6 w-6 text-cyan" aria-hidden /> Compare colleges side by side
            </h2>
            <p className="mt-2 max-w-xl text-slate-300">
              Pick 2–5 colleges and see courses, fees and placements in one table,
              with differences highlighted.
            </p>
          </div>
          <Button variant="secondary" size="lg" onClick={() => (window.location.href = '/compare')}>
            Start comparing <ArrowRight className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </section>

      {/* Student stories — honest empty state, no invented testimonials */}
      <section className="container-x py-12">
        <h2 className="flex items-center gap-2 text-2xl font-bold text-ink">
          <BookOpen className="h-6 w-6 text-royal" aria-hidden /> Student stories
        </h2>
        <div className="mt-6">
          <EmptyState
            title="No student stories yet"
            description="Real stories from students will appear here once they are shared and verified. We never publish invented testimonials."
            action={
              <Button variant="outline" onClick={() => (window.location.href = '/register')}>
                Create an account to share yours later
              </Button>
            }
          />
        </div>
      </section>

      {/* FAQ */}
      <section className="bg-white py-12">
        <div className="container-x max-w-3xl">
          <h2 className="flex items-center gap-2 text-2xl font-bold text-ink">
            <Search className="h-6 w-6 text-royal" aria-hidden /> Frequently asked questions
          </h2>
          <div className="mt-4">
            {FAQS.map((f) => (
              <FaqItem key={f.q} q={f.q} a={f.a} />
            ))}
          </div>
          <p className="mt-6 text-sm text-muted">
            Still stuck? Visit the <Link to="/help" className="font-semibold text-royal hover:underline">Help centre</Link> or{' '}
            <Link to="/contact" className="font-semibold text-royal hover:underline">contact us</Link>.
          </p>
        </div>
      </section>
    </div>
  )
}
