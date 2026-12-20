import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, HelpCircle } from 'lucide-react'

const SECTIONS: { title: string; items: { q: string; a: ReactNode }[] }[] = [
  {
    title: 'Getting started',
    items: [
      {
        q: 'Do I need an account to use College360?',
        a: 'No. Browsing, searching, filtering and comparing colleges works without an account. An account is only needed to save colleges and comparisons.',
      },
      {
        q: 'How do I compare colleges?',
        a: 'On Explore, tick “Add to compare” on up to 5 college cards, or use “Add to compare” on a college page, then open the Compare page for a side-by-side table.',
      },
      {
        q: 'How do I save a college?',
        a: 'Log in, then tap the bookmark icon on a college card or the “Save college” button on a college page. Saved colleges appear on your Dashboard and on the Saved page.',
      },
    ],
  },
  {
    title: 'Data & accuracy',
    items: [
      {
        q: 'What does “Demo data — not verified” mean?',
        a: 'It marks sample values from the seed data (for example fees, NIRF ranks and placement packages) that have not been verified against an official source. Treat them as placeholders and confirm the real figures on the college’s official website.',
      },
      {
        q: 'Why does a college page say “No placement data available yet”?',
        a: 'Because no placement report has been published for that college on College360. We show an honest empty state rather than inventing figures.',
      },
      {
        q: 'How do I report wrong information?',
        a: 'Use the Contact page and include the college name, the page link and what is wrong. Corrections are reviewed before any data is changed.',
      },
    ],
  },
  {
    title: 'Account & privacy',
    items: [
      {
        q: 'How do I change my name or role?',
        a: 'Go to Dashboard → Edit profile. Changes are saved to your account and take effect immediately.',
      },
      {
        q: 'I forgot my password. What do I do?',
        a: (
          <>
            Use the <Link to="/forgot-password" className="font-medium text-royal hover:underline">Forgot password</Link> link
            on the login page. We will email you a reset link — follow it to choose a new password.
          </>
        ),
      },
      {
        q: 'What data does College360 store about me?',
        a: 'Your email, name and role (from registration), plus the colleges and comparisons you save. See the Privacy policy for details. Saved items are only visible to you.',
      },
    ],
  },
]

export function HelpPage() {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <div className="container-x max-w-3xl py-8 sm:py-12">
      <h1 className="page-title flex items-center gap-2">
        <HelpCircle className="h-7 w-7 shrink-0 text-royal" aria-hidden /> Help centre
      </h1>
      <p className="page-subtitle">Answers to the most common questions about using College360.</p>

      {SECTIONS.map((section) => (
        <section key={section.title} className="mt-10">
          <h2 className="section-title">{section.title}</h2>
          <div className="mt-2">
            {section.items.map((item) => {
              const key = `${section.title}:${item.q}`
              const isOpen = open === key
              return (
                <div key={key} className="border-b border-slate-200 py-4">
                  <button
                    type="button"
                    onClick={() => setOpen(isOpen ? null : key)}
                    aria-expanded={isOpen}
                    className="flex min-h-10 w-full items-center justify-between gap-4 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <span className="min-w-0 break-words font-semibold text-slate-900">{item.q}</span>
                    <ChevronDown className={`h-5 w-5 shrink-0 text-muted transition ${isOpen ? 'rotate-180' : ''}`} aria-hidden />
                  </button>
                  {isOpen && <p className="mt-2 text-sm leading-relaxed text-muted">{item.a}</p>}
                </div>
              )
            })}
          </div>
        </section>
      ))}

      <p className="mt-10 text-sm text-muted">
        Still stuck? <Link to="/contact" className="font-semibold text-royal hover:underline">Contact us</Link> and we’ll help.
      </p>
    </div>
  )
}
