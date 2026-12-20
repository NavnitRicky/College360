import { Link } from 'react-router-dom'
import { GraduationCap, Scale, ShieldCheck } from 'lucide-react'
import { Card, CardContent } from '../components/ui/card'

const VERIFICATION_STATES = [
  {
    status: 'Officially verified',
    text: 'Confirmed against an official college or exam source — the strongest signal on College360.',
  },
  {
    status: 'Independently corroborated',
    text: 'Matched across more than one reliable public source.',
  },
  {
    status: 'College reported',
    text: 'Published by the college itself; not yet independently checked.',
  },
  {
    status: 'Student reported',
    text: 'Shared by a student; treat it as a lead, not a fact.',
  },
  {
    status: 'Pending verification',
    text: 'Listed, but not yet checked against any source.',
  },
  {
    status: 'Demo data — not verified',
    text: 'Sample values from the seed data (for example fees, NIRF ranks and placement packages). Never treat these as real figures — always confirm on the college’s official website.',
  },
]

export function AboutPage() {
  return (
    <div className="container-x max-w-3xl py-8 sm:py-12">
      <p className="eyebrow">About</p>
      <h1 className="page-title mt-1">About College360</h1>
      <p className="mt-4 leading-relaxed text-slate-600">
        College360 is a college discovery and admission platform for India. It helps
        students explore colleges, compare courses, fees and placements, and keep
        track of entrance exams and scholarships — in one place.
      </p>

      <div className="mt-8 space-y-5">
        <Card className="p-4 sm:p-5">
          <CardContent className="flex gap-3 px-0 py-0 sm:gap-4">
            <ShieldCheck className="h-6 w-6 shrink-0 text-royal" aria-hidden />
            <div className="min-w-0">
              <h2 className="font-semibold text-slate-900">Honest data, clearly labelled</h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                Every record carries a verification status. Sample values from the seed
                data are marked “Demo data — not verified” and must never be mistaken
                for official figures. We would rather show an honest empty state than
                an invented number.
              </p>
            </div>
          </CardContent>
        </Card>
        <Card className="p-4 sm:p-5">
          <CardContent className="flex gap-3 px-0 py-0 sm:gap-4">
            <Scale className="h-6 w-6 shrink-0 text-royal" aria-hidden />
            <div className="min-w-0">
              <h2 className="font-semibold text-slate-900">Compare, don’t guess</h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                Side-by-side comparison of up to five colleges highlights where they
                differ, so a decision is based on facts rather than brochures.
              </p>
            </div>
          </CardContent>
        </Card>
        <Card className="p-4 sm:p-5">
          <CardContent className="flex gap-3 px-0 py-0 sm:gap-4">
            <GraduationCap className="h-6 w-6 shrink-0 text-royal" aria-hidden />
            <div className="min-w-0">
              <h2 className="font-semibold text-slate-900">Built for students, parents and alumni</h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                Accounts are free and optional for browsing. Logged-in users can save
                colleges and comparisons and manage their profile from the Dashboard.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      <section id="verification" className="mt-12 scroll-mt-24" aria-labelledby="verification-heading">
        <h2 id="verification-heading" className="section-title flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-royal" aria-hidden /> How verification works
        </h2>
        <p className="section-subtitle">
          Every college, course, fee, placement, exam and scholarship record on College360
          carries one of these verification statuses. The status tells you how much to
          trust a figure before you act on it.
        </p>
        <div className="mt-5 space-y-3">
          {VERIFICATION_STATES.map((v) => (
            <Card key={v.status} className="p-4">
              <CardContent className="px-0 py-0">
                <p className="font-semibold text-slate-900">{v.status}</p>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">{v.text}</p>
              </CardContent>
            </Card>
          ))}
        </div>
        <p className="mt-4 text-sm leading-relaxed text-slate-600">
          Spotted something wrong? <Link to="/contact" className="font-medium text-royal hover:underline">Contact us</Link> with
          the college name, the page link and what is wrong — corrections are reviewed
          before any data is changed.
        </p>
      </section>

      <p className="mt-10 text-sm text-slate-600">
        College360 is an independent platform and is not affiliated with any college,
        university or exam body. Always verify fees, dates and cutoffs on the
        official website of the college or exam before acting on them.
      </p>
    </div>
  )
}
