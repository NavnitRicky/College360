export function TermsPage() {
  return (
    <div className="container-x max-w-3xl py-8 sm:py-12">
      <h1 className="page-title">Terms of use</h1>
      <p className="mt-2 text-sm text-slate-600">Last updated: December 2026</p>

      <div className="mt-6 space-y-6 break-words text-sm leading-relaxed text-slate-600">
        <section>
          <h2 className="text-base font-semibold text-slate-900">1. The service</h2>
          <p className="mt-1">
            College360 is a college discovery platform. It provides information about
            colleges, courses, fees, placements, entrance exams and scholarships for
            general guidance only.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">2. Accuracy of information</h2>
          <p className="mt-1">
            College data carries a verification status. Values labelled “Demo data —
            not verified” are sample values and must not be treated as official figures.
            Fees, cutoffs, dates and placement statistics can change; always confirm
            them on the college’s or exam body’s official website before applying or
            paying anything. College360 is not responsible for decisions made solely
            on the basis of information shown here.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">3. Accounts</h2>
          <p className="mt-1">
            You are responsible for keeping your account credentials safe and for
            activity under your account. Do not share your password. Accounts may be
            used only for lawful purposes.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">4. Acceptable use</h2>
          <p className="mt-1">
            Do not attempt to access other users’ saved data, scrape the service in a
            way that harms its availability, or submit false or misleading information.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">5. No affiliation</h2>
          <p className="mt-1">
            College360 is independent and is not affiliated with, endorsed by, or
            acting on behalf of any college, university or exam body. College and exam
            names are used for identification only.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">6. Changes</h2>
          <p className="mt-1">
            These terms may be updated from time to time. Continued use of the service
            after an update means you accept the updated terms.
          </p>
        </section>
      </div>
    </div>
  )
}
