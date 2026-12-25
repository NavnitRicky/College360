// /student-connect — Verified Student Connect landing.
// Explains free vs premium honestly, college search into each college's
// Student Connect page, verified mentors across colleges, and the
// become-a-mentor entry point. Real data only.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, Clock, MessageSquare, Search, Sparkles, Users } from 'lucide-react'
import { api } from '../lib/api'
import {
  MENTOR_SORT_OPTIONS,
  MIN_RATING_OPTIONS,
  studentConnectApi,
  type MentorSort,
} from '../lib/apiStudentConnect'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'
import { MentorCard } from '../components/StudentConnectWidgets'
import { MentorApplyCta } from '../components/MentorApplyCta'
import { useMyProfile } from '../lib/useMyProfile'

export function StudentConnectPage() {
  const { user } = useAuth()
  const { notEnrolled, memberType } = useMyProfile()
  const [q, setQ] = useState('')
  const [submittedQ, setSubmittedQ] = useState('')
  const [mentorSort, setMentorSort] = useState<MentorSort>('availability')
  const [minRating, setMinRating] = useState('')

  const colleges = useQuery({
    queryKey: ['sc-landing-colleges', submittedQ],
    queryFn: () => api.listColleges({ q: submittedQ || undefined, limit: 12 }),
    staleTime: 60_000,
  })
  const mentors = useQuery({
    queryKey: ['sc-landing-mentors', mentorSort, minRating],
    queryFn: () =>
      studentConnectApi.searchMentors({
        limit: 6,
        page: 1,
        sort: mentorSort !== 'availability' ? mentorSort : undefined,
        min_rating: minRating ? Number(minRating) : undefined,
      }),
    staleTime: 60_000,
  })

  return (
    <div className="container-x py-8">
      <p className="eyebrow">Verified Student Connect</p>
      <h1 className="page-title mt-1">Talk to a verified student of the college you are considering</h1>
      <p className="page-subtitle max-w-3xl">
        Every mentor here is a current student whose college ID was checked by our admin team before
        they could be listed. Ask about admissions, branches, placements, hostels and real campus
        life — from someone actually studying there.
      </p>

      <div className="mt-6 grid gap-5 md:grid-cols-2">
        <section className="card p-4 sm:p-5" aria-labelledby="sc-free-title">
          <div className="flex items-center gap-2">
            <span className="icon-chip">
              <MessageSquare className="h-5 w-5" aria-hidden />
            </span>
            <h2 id="sc-free-title" className="section-title">
              Free connect
            </h2>
          </div>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-slate-700">
            <li>Send a message request to a verified student, or open it to any mentor of the college.</li>
            <li>
              <strong className="font-medium">No guaranteed response.</strong> Mentors reply when they
              can, and some requests go unanswered.
            </li>
            <li>If a mentor accepts, you chat here on College360 messages.</li>
            <li>Ratings are only for completed premium consultations, not free connect.</li>
          </ul>
        </section>
        <section className="card border-royal/40 p-4 sm:p-5" aria-labelledby="sc-premium-title">
          <div className="flex items-center gap-2">
            <span className="icon-chip">
              <Sparkles className="h-5 w-5" aria-hidden />
            </span>
            <h2 id="sc-premium-title" className="section-title">
              Premium consultation
            </h2>
          </div>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-slate-700">
            <li>Book a specific verified student for a set duration, paid securely via Razorpay.</li>
            <li>
              <strong className="font-medium">Guaranteed response window:</strong> the mentor must
              start within the deadline shown before you pay (set by admin, per college page). If they
              miss it, admin can reassign your booking or refund you.
            </li>
            <li>Prices are set by admin and shown before payment — never after.</li>
            <li>After completion you can rate your mentor, and edit that rating for 7 days.</li>
          </ul>
        </section>
      </div>

      <section className="mt-10" aria-labelledby="sc-find-title">
        <h2 id="sc-find-title" className="section-title">
          Find your college
        </h2>
        <p className="section-subtitle">Open a college to see its verified students and connect options.</p>
        <form
          className="mt-4 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault()
            setSubmittedQ(q.trim())
          }}
        >
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
              aria-hidden
            />
            <Input
              className="pl-9"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search colleges by name, city or course…"
              aria-label="Search colleges"
            />
          </div>
          <Button type="submit">
            <Search className="h-4 w-4" aria-hidden /> Search
          </Button>
        </form>

        <div className="mt-5">
          {colleges.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : colleges.isError ? (
            <ErrorState error={colleges.error} onRetry={() => colleges.refetch()} title="Could not load colleges" />
          ) : colleges.data.data.length === 0 ? (
            <EmptyState
              title="No colleges found"
              description={
                submittedQ
                  ? `No published colleges match “${submittedQ}”. Try a different name or city.`
                  : 'No published colleges are listed yet.'
              }
              icon={<Search className="h-6 w-6" aria-hidden />}
            />
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {colleges.data.data.map((c) => (
                <li key={c.id}>
                  <Link
                    to={`/colleges/${encodeURIComponent(c.slug)}/student-connect`}
                    className="card-interactive block h-full p-4"
                  >
                    <span className="flex items-start gap-3">
                      {c.logo_url ? (
                        <img
                          src={c.logo_url}
                          alt=""
                          className="h-11 w-11 shrink-0 rounded-xl border border-slate-200 object-contain"
                          loading="lazy"
                          onError={(e) => {
                            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      ) : null}
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-semibold text-slate-900">{c.name}</span>
                        <span className="mt-0.5 block text-sm text-muted">
                          {[c.city, c.state].filter(Boolean).join(', ')}
                        </span>
                        <span className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-royal">
                          <Users className="h-4 w-4" aria-hidden /> Student Connect
                        </span>
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="mt-10" aria-labelledby="sc-mentors-title">
        <h2 id="sc-mentors-title" className="section-title flex items-center gap-2">
          <BadgeCheck className="h-5 w-5 text-green-600" aria-hidden /> Verified students across colleges
        </h2>
        <p className="section-subtitle">Approved mentors only — open their college to connect.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:max-w-xl">
          <div>
            <label htmlFor="sc-landing-sort" className="label">Sort by</label>
            <Select
              id="sc-landing-sort"
              value={mentorSort}
              onChange={(e) => setMentorSort(e.target.value as MentorSort)}
            >
              {MENTOR_SORT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="sc-landing-min-rating" className="label">Minimum rating</label>
            <Select id="sc-landing-min-rating" value={minRating} onChange={(e) => setMinRating(e.target.value)}>
              {MIN_RATING_OPTIONS.map((o) => (
                <option key={o.value || 'any'} value={o.value}>{o.label}</option>
              ))}
            </Select>
          </div>
        </div>
        <div className="mt-4">
          {mentors.isPending ? (
            <LoadingSkeleton lines={4} />
          ) : mentors.isError ? (
            <ErrorState error={mentors.error} onRetry={() => mentors.refetch()} title="Could not load mentors" />
          ) : mentors.data.data.length === 0 ? (
            <EmptyState
              title={minRating ? 'No mentors match that rating yet' : 'No verified mentors yet'}
              description={
                minRating
                  ? 'No verified mentor has a premium-consultation rating that high yet. Try a lower minimum rating — mentors with no reviews yet are never given a fake rating.'
                  : notEnrolled
                  ? 'Student Connect mentors are currently enrolled students whose college ID admin has verified. Check back soon, or open a college above to connect.'
                  : 'Student Connect mentors appear here once their college ID has been verified by admin. Check back soon, or apply to become one of the first.'
              }
              icon={<Users className="h-6 w-6" aria-hidden />}
              action={<MentorApplyCta className="btn-primary" showNote={false} />}
            />
          ) : (
            <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
              {mentors.data.data.map((m) => (
                <div key={m.id} className="flex flex-col gap-2">
                  <MentorCard mentor={m} showCollege />
                  {m.college_name && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full min-w-0 break-words"
                      onClick={() => {
                        setQ(m.college_name ?? '')
                        setSubmittedQ(m.college_name ?? '')
                        document.getElementById('sc-find-title')?.scrollIntoView({ behavior: 'smooth' })
                      }}
                    >
                      Open {m.college_name} Student Connect
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        <p className="mt-3 text-sm text-muted">
          To connect with a mentor, open their college above and use Free connect or Book premium on
          their card.
        </p>
      </section>

      <section className="card mt-10 flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5" aria-labelledby="sc-become-title">
        <div className="min-w-0">
          <h2 id="sc-become-title" className="section-title flex items-center gap-2">
            <Clock className="h-5 w-5 text-royal" aria-hidden />{' '}
            {notEnrolled
              ? memberType === 'aspiring_student'
                ? 'You are here to connect, not to verify'
                : 'Mentors are current students'
              : 'Are you a current student?'}
          </h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-600">
            {notEnrolled ? (
              <>
                Verified Student verification is only for students{' '}
                <strong className="font-medium">currently enrolled</strong> at a college — admin
                checks their college ID before listing them. As an{' '}
                {memberType === 'aspiring_student' ? 'aspiring' : 'passed-out'} student you do not
                need any verification: open your college above and connect with its verified
                students for free, or book a premium consultation.
              </>
            ) : (
              <>
                Your normal profile already works for community, networking and messaging — no
                verification needed for that. To earn, send a verification request with your college
                ID; admin reviews it, and only after approval does your name appear in your
                college&apos;s Verified Student list for premium consultations.
              </>
            )}
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
          <MentorApplyCta className="btn-primary" showNote={false} />
          {user && (
            <>
              <Link to="/student-connect/my" className="btn-secondary">
                My Student Connect
              </Link>
              <Link to="/student-connect/mentor" className="btn-secondary">
                Mentor dashboard
              </Link>
            </>
          )}
        </div>
      </section>
    </div>
  )
}
