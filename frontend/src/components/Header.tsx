import { useState } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { GraduationCap, LogOut, Menu, Search, User, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { Button } from './ui/button'

const NAV_LINKS = [
  { to: '/explore', label: 'Explore Colleges' },
  { to: '/courses', label: 'Courses' },
  { to: '/compare', label: 'Compare' },
  { to: '/network', label: 'Network' },
  { to: '/community', label: 'Community' },
  { to: '/mentors', label: 'Mentors' },
  { to: '/admissions', label: 'Admissions' },
  { to: '/exams', label: 'Exams' },
  { to: '/scholarships', label: 'Scholarships' },
  { to: '/about', label: 'About' },
  { to: '/help', label: 'Help' },
]

export function Header() {
  const { user, signOut, loading } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const [mobileSearch, setMobileSearch] = useState(false)
  const navigate = useNavigate()

  const linkCls = ({ isActive }: { isActive: boolean }) =>
    `whitespace-nowrap rounded-lg px-2 py-2 text-sm font-medium transition ${
      isActive ? 'bg-navy-50 text-navy' : 'text-ink hover:bg-slate-100'
    }`

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="container-x flex h-16 items-center justify-between gap-3">
        <Link to="/" className="flex shrink-0 items-center gap-2" aria-label="College360 home">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy text-white">
            <GraduationCap className="h-5 w-5" aria-hidden />
          </span>
          <span className="text-lg font-extrabold tracking-tight text-navy">
            College<span className="text-royal">360</span>
          </span>
        </Link>

        <nav className="hidden items-center gap-1 xl:flex" aria-label="Primary">
          {NAV_LINKS.map((l) => (
            <NavLink key={l.to} to={l.to} className={linkCls}>
              {l.label}
            </NavLink>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="hidden whitespace-nowrap sm:inline-flex"
            onClick={() => navigate('/explore')}
            aria-label="Search colleges"
          >
            <Search className="h-4 w-4" aria-hidden /> Search
          </Button>
          {loading ? (
            <span className="h-8 w-20 animate-pulse rounded-lg bg-slate-200" />
          ) : user ? (
            <>
              <Button variant="outline" size="sm" onClick={() => navigate('/dashboard')}>
                <User className="h-4 w-4" aria-hidden />
                <span className="hidden max-w-24 truncate sm:inline">
                  {user.user_metadata?.full_name ?? user.email}
                </span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="whitespace-nowrap"
                onClick={async () => {
                  await signOut()
                  navigate('/')
                }}
                aria-label="Log out"
              >
                <LogOut className="h-4 w-4" aria-hidden />
                <span className="hidden sm:inline">Log out</span>
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" size="sm" className="whitespace-nowrap" onClick={() => navigate('/login')}>
                Log in
              </Button>
              <Button variant="primary" size="sm" className="whitespace-nowrap" onClick={() => navigate('/register')}>
                Sign up
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="xl:hidden"
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          >
            {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </div>

      {menuOpen && (
        <nav className="border-t border-slate-200 bg-white px-4 py-3 xl:hidden" aria-label="Mobile">
          <div className="flex flex-col gap-1">
            {NAV_LINKS.map((l) => (
              <NavLink
                key={l.to}
                to={l.to}
                className={linkCls}
                onClick={() => setMenuOpen(false)}
              >
                {l.label}
              </NavLink>
            ))}
            <button
              type="button"
              className="rounded-lg px-3 py-2 text-left text-sm font-medium text-ink hover:bg-slate-100"
              onClick={() => {
                setMenuOpen(false)
                setMobileSearch((v) => !v)
              }}
            >
              Search colleges
            </button>
            {mobileSearch && (
              <form
                className="mt-1 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  const q = new FormData(e.currentTarget).get('q')?.toString().trim()
                  setMenuOpen(false)
                  navigate(q ? `/explore?q=${encodeURIComponent(q)}` : '/explore')
                }}
              >
                <input name="q" className="input" placeholder="College, course or city…" aria-label="Search colleges" />
                <Button type="submit" size="sm">Go</Button>
              </form>
            )}
          </div>
        </nav>
      )}
    </header>
  )
}
