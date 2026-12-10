import { Link } from 'react-router-dom'
import { GraduationCap } from 'lucide-react'

const COLUMNS: { title: string; links: { to: string; label: string }[] }[] = [
  {
    title: 'Discover',
    links: [
      { to: '/explore', label: 'Explore colleges' },
      { to: '/courses', label: 'Courses' },
      { to: '/compare', label: 'Compare colleges' },
      { to: '/exams', label: 'Entrance exams' },
      { to: '/scholarships', label: 'Scholarships' },
    ],
  },
  {
    title: 'Company',
    links: [
      { to: '/about', label: 'About us' },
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
  return (
    <footer className="mt-16 bg-navy text-white">
      <div className="container-x grid gap-10 py-12 md:grid-cols-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-white">
              <GraduationCap className="h-5 w-5" aria-hidden />
            </span>
            <span className="text-lg font-extrabold">
              College<span className="text-cyan">360</span>
            </span>
          </div>
          <p className="mt-3 max-w-xs text-sm leading-relaxed text-slate-300">
            Discover colleges across India, compare courses, fees and placements,
            and track exams and scholarships — with data labelled honestly.
          </p>
        </div>
        {COLUMNS.map((col) => (
          <div key={col.title}>
            <h3 className="text-sm font-bold uppercase tracking-wide text-slate-300">{col.title}</h3>
            <ul className="mt-3 space-y-2">
              {col.links.map((l) => (
                <li key={l.to}>
                  <Link to={l.to} className="text-sm text-slate-200 hover:text-white hover:underline">
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-white/10">
        <div className="container-x flex flex-col gap-1 py-4 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between">
          <span>© {new Date().getFullYear()} College360. All rights reserved.</span>
          <span>Seed data is labelled demo and is not verified — see each listing.</span>
        </div>
      </div>
    </footer>
  )
}
