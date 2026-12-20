import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, ChevronDown, GraduationCap, LogOut, Menu, Search, User, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { notificationsApi } from '../lib/apiNotifications'
import { supabase } from '../lib/supabase'
import { markConversationDelivered, setRealtimeAuth } from '../lib/realtimeChat'
import type { Message } from '../lib/types'
import { Button } from './ui/button'

/** Primary nav — the sections most visitors need. Everything else lives
 *  under "More" so the header stays clean at every width. All links are
 *  real routes; nothing here is a placeholder. */
const PRIMARY_LINKS = [
  { to: '/explore', label: 'Explore Colleges' },
  { to: '/courses', label: 'Courses' },
  { to: '/compare', label: 'Compare' },
  { to: '/exams', label: 'Exams' },
  { to: '/scholarships', label: 'Scholarships' },
]

const MORE_LINKS = [
  { to: '/network', label: 'Network' },
  { to: '/community', label: 'Community' },
  { to: '/mentors', label: 'Mentors' },
  { to: '/student-connect', label: 'Student Connect' },
  { to: '/admissions', label: 'Admissions' },
  { to: '/events', label: 'Events' },
  { to: '/submit-college', label: 'Submit your college' },
  { to: '/claim-college', label: 'Claim a college' },
  { to: '/my-submissions', label: 'My submissions' },
  { to: '/roommates', label: 'Roommates' },
  { to: '/about', label: 'About' },
  { to: '/help', label: 'Help' },
]

const ALL_LINKS = [...PRIMARY_LINKS, ...MORE_LINKS]

export function Header() {
  const { user, signOut, loading, getToken } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [mobileSearch, setMobileSearch] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const moreRef = useRef<HTMLDivElement>(null)

  // Unread notification count for the bell badge (logged-in users only).
  // Updated instantly by the Realtime subscription below — no polling.
  const unreadQuery = useQuery({
    queryKey: ['notifications', 'unread-count'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { unread_count: 0 }
      return notificationsApi.list(token)
    },
    enabled: !!user,
    staleTime: 30_000,
    retry: false,
  })
  const unreadCount = unreadQuery.data?.unread_count ?? 0

  // Global real-time (migration 020): new notifications update the bell
  // instantly; new messages anywhere in the app refresh conversation
  // previews/unread counts and are marked delivered on this device, so
  // the sender's ticks move to delivered even outside the Messages page.
  // RLS scopes both streams to this user only.
  useEffect(() => {
    if (!supabase || !user) return
    const sb = supabase
    let cancelled = false
    let subscribedOnce = false
    const channel = sb
      .channel(`global:${user.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${user.id}`,
        },
        () => {
          void queryClient.invalidateQueries({ queryKey: ['notifications'] })
        },
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages' },
        (payload) => {
          const incoming = payload.new as Message
          void queryClient.invalidateQueries({ queryKey: ['conversations'] })
          if (incoming.sender_id !== user.id) {
            void markConversationDelivered(getToken, incoming.conversation_id)
          }
        },
      )
    void (async () => {
      const authed = await setRealtimeAuth()
      if (cancelled || !authed) return
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (subscribedOnce) {
            // Reconnected: refetch counts/previews to fill any gap.
            void queryClient.invalidateQueries({ queryKey: ['notifications'] })
            void queryClient.invalidateQueries({ queryKey: ['conversations'] })
          }
          subscribedOnce = true
        }
      })
    })()
    return () => {
      cancelled = true
      void sb.removeChannel(channel)
    }
  }, [user, getToken, queryClient])

  // Close menus on navigation and on Escape; close "More" on outside click.
  useEffect(() => {
    setMenuOpen(false)
    setMoreOpen(false)
    setMobileSearch(false)
  }, [location.pathname])
  useEffect(() => {
    if (!moreOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false)
    }
    const onClick = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onClick)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onClick)
    }
  }, [moreOpen])

  const linkCls = ({ isActive }: { isActive: boolean }) =>
    `flex min-h-11 items-center whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-medium lg:min-h-0 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
      isActive ? 'bg-navy-50 text-navy' : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
    }`
  const moreActive = MORE_LINKS.some((l) => location.pathname === l.to || location.pathname.startsWith(`${l.to}/`))

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="container-x flex h-16 items-center justify-between gap-1 sm:gap-3">
        <Link
          to="/"
          className="flex shrink-0 items-center gap-2 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          aria-label="College360 home"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-navy text-white sm:h-9 sm:w-9">
            <GraduationCap className="h-5 w-5" aria-hidden />
          </span>
          <span className="text-base font-extrabold tracking-tight text-navy sm:text-lg">
            College<span className="text-royal">360</span>
          </span>
        </Link>

        <nav className="hidden items-center gap-0.5 lg:flex" aria-label="Primary">
          {PRIMARY_LINKS.map((l) => (
            <NavLink key={l.to} to={l.to} className={linkCls}>
              {l.label}
            </NavLink>
          ))}
          <div className="relative" ref={moreRef}>
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              aria-haspopup="true"
              className={`flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                moreOpen || moreActive ? 'bg-navy-50 text-navy' : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              More
              <ChevronDown className={`h-4 w-4 transition ${moreOpen ? 'rotate-180' : ''}`} aria-hidden />
            </button>
            {moreOpen && (
              <div className="absolute right-0 top-full mt-2 w-56 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-lift">
                {MORE_LINKS.map((l) => (
                  <NavLink
                    key={l.to}
                    to={l.to}
                    className={({ isActive }) =>
                      `block rounded-lg px-3 py-2 text-sm font-medium transition ${
                        isActive ? 'bg-navy-50 text-navy' : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                      }`
                    }
                  >
                    {l.label}
                  </NavLink>
                ))}
              </div>
            )}
          </div>
        </nav>

        <div className="flex shrink-0 items-center gap-0.5 sm:gap-2">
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
            <span className="h-8 w-14 animate-pulse rounded-lg bg-slate-200 sm:w-20" aria-hidden />
          ) : user ? (
            <>
              <span className="relative">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => navigate('/notifications')}
                  aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
                >
                  <Bell className="h-4 w-4" aria-hidden />
                  <span className="sr-only">Notifications</span>
                </Button>
                {unreadCount > 0 && (
                  <span
                    className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-none text-white"
                    aria-hidden
                  >
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </span>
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
              <Button size="sm" className="whitespace-nowrap" onClick={() => navigate('/register')}>
                Sign up
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="lg:hidden"
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          >
            {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </div>

      {menuOpen && (
        <nav className="max-h-[calc(100dvh-4rem)] overflow-y-auto border-t border-slate-200 bg-white px-4 py-3 lg:hidden" aria-label="Mobile">
          <div className="flex flex-col gap-1">
            {ALL_LINKS.map((l) => (
              <NavLink key={l.to} to={l.to} className={linkCls} onClick={() => setMenuOpen(false)}>
                {l.label}
              </NavLink>
            ))}
            <button
              type="button"
              className="rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              onClick={() => setMobileSearch((v) => !v)}
              aria-expanded={mobileSearch}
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
                <input name="q" className="input min-w-0 flex-1" placeholder="College, course or city…" aria-label="Search colleges" />
                <Button type="submit" size="sm">
                  Go
                </Button>
              </form>
            )}
          </div>
        </nav>
      )}
    </header>
  )
}
