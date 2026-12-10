import { GraduationCap, Scale, ShieldCheck } from 'lucide-react'

export function AboutPage() {
  return (
    <div className="container-x max-w-3xl py-12">
      <h1 className="text-3xl font-extrabold text-ink">About College360</h1>
      <p className="mt-4 leading-relaxed text-muted">
        College360 is a college discovery and admission platform for India. It helps
        students explore colleges, compare courses, fees and placements, and keep
        track of entrance exams and scholarships — in one place.
      </p>
      <div className="mt-8 space-y-6">
        <div className="flex gap-4">
          <ShieldCheck className="h-6 w-6 shrink-0 text-royal" aria-hidden />
          <div>
            <h2 className="font-bold text-ink">Honest data, clearly labelled</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Every record carries a verification status. Sample values from the seed
              data are marked “Demo data — not verified” and must never be mistaken
              for official figures. We would rather show an honest empty state than
              an invented number.
            </p>
          </div>
        </div>
        <div className="flex gap-4">
          <Scale className="h-6 w-6 shrink-0 text-royal" aria-hidden />
          <div>
            <h2 className="font-bold text-ink">Compare, don’t guess</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Side-by-side comparison of up to five colleges highlights where they
              differ, so a decision is based on facts rather than brochures.
            </p>
          </div>
        </div>
        <div className="flex gap-4">
          <GraduationCap className="h-6 w-6 shrink-0 text-royal" aria-hidden />
          <div>
            <h2 className="font-bold text-ink">Built for students, parents and alumni</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Accounts are free and optional for browsing. Logged-in users can save
              colleges and comparisons and manage their profile from the Dashboard.
            </p>
          </div>
        </div>
      </div>
      <p className="mt-8 text-sm text-muted">
        College360 is an independent platform and is not affiliated with any college,
        university or exam body. Always verify fees, dates and cutoffs on the
        official website of the college or exam before acting on them.
      </p>
    </div>
  )
}
