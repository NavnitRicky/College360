// First-visit chooser: before exploring, a new visitor chooses who they
// are — Aspiring / Current student / Passed out — and the experience
// adapts. Prominent modal on first visit, remembered in localStorage,
// skippable (never traps returning users), reopenable to change later.
// Logged-in users with a profile type never see it; their real type wins.
import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { GraduationCap, Rocket, Users, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useMyProfile, type ProfileMemberType } from '../lib/useMyProfile'
import {
  MEMBER_TYPE_REOPEN_EVENT,
  getChosenMemberType,
  hasSkippedMemberType,
  setChosenMemberType,
  skipMemberTypeChoice,
} from '../lib/memberTypeChoice'

const OPTIONS: {
  type: ProfileMemberType
  icon: typeof Rocket
  title: string
  text: string
}[] = [
  {
    type: 'aspiring_student',
    icon: Rocket,
    title: 'Aspiring student',
    text: 'Preparing for admission or exams. Explore colleges, admissions and talk to verified students.',
  },
  {
    type: 'current_student',
    icon: GraduationCap,
    title: 'Current student',
    text: 'Enrolled in a college. Network, join the community and earn as a Verified Student.',
  },
  {
    type: 'passed_out',
    icon: Users,
    title: 'Passed out',
    text: 'Graduated from a college. Connect with alumni and students of your college.',
  },
]

/** Routes where the chooser must never interrupt. */
const EXCLUDED_PREFIXES = ['/login', '/register', '/forgot-password', '/reset-password', '/verify-email', '/admin', '/super-admin']

export function MemberTypeChooser() {
  const { user, loading: authLoading } = useAuth()
  const { memberType: profileType, isLoading: profileLoading } = useMyProfile()
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const [forced, setForced] = useState(false)

  // Logged-in profile type wins and is remembered for next visits.
  useEffect(() => {
    if (user && profileType && getChosenMemberType() !== profileType) {
      setChosenMemberType(profileType)
    }
  }, [user, profileType])

  useEffect(() => {
    const onReopen = () => {
      setForced(true)
      setOpen(true)
    }
    window.addEventListener(MEMBER_TYPE_REOPEN_EVENT, onReopen)
    return () => window.removeEventListener(MEMBER_TYPE_REOPEN_EVENT, onReopen)
  }, [])

  useEffect(() => {
    if (forced) return
    if (authLoading || profileLoading) return
    if (EXCLUDED_PREFIXES.some((p) => pathname.startsWith(p))) return
    if (user && profileType) return // real profile type known — no chooser
    if (getChosenMemberType() || hasSkippedMemberType()) return
    setOpen(true)
  }, [forced, authLoading, profileLoading, pathname, user, profileType])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!open) return null

  function close() {
    setOpen(false)
    setForced(false)
    if (!getChosenMemberType()) skipMemberTypeChoice()
  }

  function choose(type: ProfileMemberType) {
    setChosenMemberType(type)
    setOpen(false)
    setForced(false)
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/60 p-3 backdrop-blur-sm sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="member-type-title"
    >
      <div className="w-full max-w-2xl rounded-3xl bg-white p-5 shadow-2xl sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="eyebrow">Welcome to College360</p>
            <h2 id="member-type-title" className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Pehle batao — aap kaun hain?
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-600">
              Choose who you are, and College360 will show what matters for you. You can change
              this later.
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="shrink-0 rounded-full border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-50 hover:text-slate-900"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          {OPTIONS.map((o) => (
            <button
              key={o.type}
              type="button"
              onClick={() => choose(o.type)}
              className="group rounded-2xl border-2 border-slate-200 bg-white p-4 text-left transition hover:border-royal hover:bg-blue-50/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <span className="icon-chip">
                <o.icon className="h-5 w-5" aria-hidden />
              </span>
              <span className="mt-3 block font-semibold text-slate-900">{o.title}</span>
              <span className="mt-1 block text-sm leading-relaxed text-slate-600">{o.text}</span>
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={close}
          className="mt-4 w-full py-1 text-center text-sm font-medium text-slate-500 hover:text-slate-900"
        >
          Just exploring — skip for now
        </button>
      </div>
    </div>
  )
}
