import { Link } from 'react-router-dom'
import { GraduationCap, ShieldCheck } from 'lucide-react'
import { useAuth } from '../context/AuthContext'

const COLUMNS: { title: string; links: { to: string; label: string }[] }[] = [
  {
    title: 'Discover',
    links: [
      { to: '/explore', label: 'Explore colleges' },
      { to: '/courses', label: 'Courses' },
      { to: '/compare', label: 'Compare colleges' },
      { to: '/exams', label: 'Entrance exams' },
      { to: '/scholarships', label: 'Scholarships' },
      { to: '/scholarships/tools', label: 'Scholarship & cost tools' },
    ],
  },
  {
    title: 'Community',
    links: [
      { to: '/network', label: 'Student network' },
      { to: '/community', label: 'Community' },
      { to: '/mentors', label: 'Find a mentor' },
      { to: '/admissions', label: 'Admissions centre' },
      { to: '/events', label: 'Events' },
      { to: '/ai', label: 'AI assistant' },
    ],
  },
  {
    title: 'Company',
    links: [
      { to: '/about', label: 'About us' },
      { to: '/about#verification', label: 'How verification works' },
      { to: '/contact', label: 'Contact' },
      { to: '/help', label: 'Help centre' },
    ],
  },
  {
    title: 'Legal',
    links: [
      { to: '/privacy', label: 'Privacy policy' },
      { to: '/terms', label: 'Terms of use' },
    ],
  },
]

export function Footer() {
  const { user } = useAuth()
  const accountLinks = user
    ? [
        { to: '/dashboard', label: 'Dashboard' },
        { to: '/saved', label: 'Saved colleges' },
        { to: '/applications', label: 'My applications' },
        { to: '/messages', label: 'Messages' },
      ]
    : [
        { to: '/login', label: 'Log in' },
        { to: '/register', label: 'Create an account' },
      ]

  return (
    <footer className="mt-16 bg-navy text-white">
      <div className="container-x grid grid-cols-2 gap-x-6 gap-y-10 py-10 sm:py-12 lg:grid-cols-6">
        <div className="col-span-2 lg:col-span-2">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-white">
              <GraduationCap className="h-5 w-5" aria-hidden />
            </span>
            <span className="text-lg font-extrabold tracking-tight">
              College<span className="text-cyan">360</span>
            </span>
          </div>
          <p className="mt-3 max-w-xs text-sm leading-relaxed text-slate-300">
            Discover colleges across India, compare courses, fees and placements,
            and track exams and scholarships — with data labelled honestly.
          </p>
          <p className="mt-4 flex items-start gap-2 text-sm leading-relaxed text-slate-300">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-cyan" aria-hidden />
            Every figure carries a verification status. Demo values are always
            labelled — never presented as real.
          </p>
        </div>
        {COLUMNS.map((col) => (
          <div key={col.title}>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-300">{col.title}</h3>
            <ul className="mt-2 space-y-1">
              {col.links.map((l) => (
                <li key={l.to}>
                  <Link to={l.to} className="inline-block break-words py-1 text-sm text-slate-200 hover:text-white hover:underline">
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <div>
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-300">Your account</h3>
          <ul className="mt-2 space-y-1">
            {accountLinks.map((l) => (
              <li key={l.to}>
                <Link to={l.to} className="inline-block break-words py-1 text-sm text-slate-200 hover:text-white hover:underline">
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="border-t border-white/10">
        <div className="container-x flex flex-col gap-1 py-4 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between">
          <span>© {new Date().getFullYear()} College360. All rights reserved.</span>
          <span>College360 is independent — not affiliated with any college or exam body.</span>
        </div>
      </div>
    </footer>
  )
}
