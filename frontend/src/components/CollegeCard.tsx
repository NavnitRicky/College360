import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import {
  BadgeCheck,
  Bookmark,
  BookmarkCheck,
  Building2,
  CalendarDays,
  GraduationCap,
  MapPin,
  Scale,
  Trophy,
} from 'lucide-react'
import { streamLabel, streamList, type CollegeSummary } from '../lib/types'
import { api } from '../lib/api'
import { COMPARE_MAX, isInCompare, toggleCompareId } from '../lib/compare'
import { useAuth } from '../context/AuthContext'
import { Badge } from './ui/badge'
import { DemoBadgeIf } from './DemoBadge'

function typeLabel(type: CollegeSummary['type']) {
  return type === 'government' ? 'Government' : type.charAt(0).toUpperCase() + type.slice(1)
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || 'C'
}

const VERIFICATION_LABELS: Record<string, string> = {
  officially_verified: 'Officially verified',
  independently_corroborated: 'Independently corroborated',
  college_reported: 'College reported',
  student_reported: 'Student reported',
  pending_verification: 'Verification pending',
  outdated: 'Data may be outdated',
  rejected: 'Not verified',
}

/**
 * College card — shows only real fields from the API.
 * Cover: the college's real cover_url photo, or a branded navy/indigo
 * gradient with initials (clearly a graphic, never a stock "campus" photo).
 * Starting fee is shown ONLY when starting_fee_verified. Demo records
 * always carry the DemoBadge.
 *
 * Save/compare: parents may control them via props (Explore does, for its
 * saved list + compare bar). Without props the card wires itself to the
 * saved API / compare store; logged-out save links to /login.
 */
export function CollegeCard({
  college,
  saved,
  onToggleSave,
  saving,
  inCompare,
  onToggleCompare,
}: {
  college: CollegeSummary
  saved?: boolean
  onToggleSave?: (college: CollegeSummary) => void
  saving?: boolean
  inCompare?: boolean
  onToggleCompare?: (college: CollegeSummary) => void
}) {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [coverOk, setCoverOk] = useState(true)
  const [logoOk, setLogoOk] = useState(true)
  const [localSaved, setLocalSaved] = useState<boolean | null>(null)
  const [localSaving, setLocalSaving] = useState(false)
  const [localCompare, setLocalCompare] = useState(() => isInCompare(college.id))
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    setCoverOk(true)
    setLogoOk(true)
    setLocalSaved(null)
    setLocalCompare(isInCompare(college.id))
    setNote(null)
  }, [college.id])

  const isSaved = saved ?? localSaved ?? false
  const isSaving = saving ?? localSaving
  const compared = inCompare ?? localCompare

  const handleSave = async () => {
    if (onToggleSave) {
      onToggleSave(college)
      return
    }
    const token = await getToken()
    if (!token) return // logged-out state renders a /login link instead
    setLocalSaving(true)
    setNote(null)
    try {
      if (isSaved) await api.unsaveCollege(token, college.id)
      else await api.saveCollege(token, college.id)
      setLocalSaved(!isSaved)
      await queryClient.invalidateQueries({ queryKey: ['saved'] })
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Could not update your saved list.')
    } finally {
      setLocalSaving(false)
    }
  }

  const handleCompare = () => {
    if (onToggleCompare) {
      onToggleCompare(college)
      return
    }
    const next = toggleCompareId(college.id)
    if (next === null) {
      setNote(`You can compare up to ${COMPARE_MAX} colleges. Remove one to add another.`)
    } else {
      setLocalCompare(next.includes(college.id))
      setNote(null)
    }
  }

  const location = [...new Set([college.city, college.district, college.state].filter(Boolean))].join(', ')
  const streams = streamList(college.stream)
  const courses = (college.popular_courses ?? []).filter(Boolean)
  const showFee = college.starting_fee_verified === true && college.starting_fee != null
  const verificationLabel =
    college.verification_status === 'demo'
      ? null
      : college.verification_label || VERIFICATION_LABELS[college.verification_status] || null

  const saveButtonClass =
    'flex h-10 w-10 items-center justify-center rounded-full bg-white/95 shadow-sm transition hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-60'

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="card-interactive flex h-full flex-col overflow-hidden"
    >
      {/* Cover: real photo only, else branded gradient + initials */}
      <div className="relative h-36 shrink-0 overflow-hidden bg-gradient-to-br from-navy via-indigo to-violet">
        <div
          aria-hidden
          className="absolute -right-8 -top-10 h-36 w-36 rounded-full bg-white/10"
        />
        <div
          aria-hidden
          className="absolute -bottom-14 right-16 h-32 w-32 rounded-full bg-cyan/20"
        />
        <div className="absolute inset-0 flex flex-col items-center justify-center text-white">
          <span className="text-4xl font-extrabold tracking-tight" aria-hidden>
            {initials(college.name)}
          </span>
          <span className="mt-1 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-widest text-white/70">
            <GraduationCap className="h-3.5 w-3.5" aria-hidden /> College360
          </span>
        </div>
        {college.cover_url && coverOk && (
          <img
            src={college.cover_url}
            alt={`${college.name} campus`}
            className="absolute inset-0 h-full w-full object-cover"
            loading="lazy"
            onError={() => setCoverOk(false)}
          />
        )}
        <div className="absolute left-3 top-3 max-w-[calc(100%-4.5rem)]">
          <DemoBadgeIf status={college.verification_status} className="shadow-sm" />
        </div>
        <div className="absolute right-3 top-3">
          {!onToggleSave && !user ? (
            <Link
              to="/login"
              aria-label={`Log in to save ${college.name}`}
              title="Log in to save"
              className={`${saveButtonClass} text-muted hover:text-navy`}
            >
              <Bookmark className="h-5 w-5" aria-hidden />
            </Link>
          ) : (
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              aria-label={isSaved ? `Remove ${college.name} from saved` : `Save ${college.name}`}
              aria-pressed={isSaved}
              title={isSaved ? 'Saved — click to remove' : 'Save college'}
              className={`${saveButtonClass} ${isSaved ? 'text-royal' : 'text-muted hover:text-navy'}`}
            >
              {isSaved ? (
                <BookmarkCheck className="h-5 w-5" aria-hidden />
              ) : (
                <Bookmark className="h-5 w-5" aria-hidden />
              )}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col p-4 pt-0 sm:p-5 sm:pt-0">
        <div className="-mt-6 flex items-end gap-3">
          {college.logo_url && logoOk ? (
            <img
              src={college.logo_url}
              alt={`${college.name} logo`}
              className="relative z-10 h-12 w-12 shrink-0 rounded-xl border border-slate-200 bg-white object-contain p-1 shadow-sm"
              loading="lazy"
              onError={() => setLogoOk(false)}
            />
          ) : (
            <div className="icon-chip-lg relative z-10 h-12 w-12 shrink-0 rounded-xl shadow-sm" aria-hidden>
              <span className="text-sm font-extrabold">{initials(college.name)}</span>
            </div>
          )}
          {verificationLabel && (
            <span className="mb-1 inline-flex min-w-0 flex-wrap items-center gap-1 break-words text-xs font-medium text-muted">
              <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden />
              {verificationLabel}
              {college.source_name ? ` · ${college.source_name}` : ''}
            </span>
          )}
        </div>

        <Link
          to={`/colleges/${college.slug}`}
          className="mt-3 break-words text-base font-bold leading-snug text-navy hover:text-royal"
        >
          {college.name}
        </Link>
        <p className="mt-1 flex items-start gap-1 break-words text-sm text-muted">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {location}
        </p>
        {(college.university_name || college.university || college.affiliation) && (
          <p className="mt-0.5 break-words text-xs text-muted">
            {college.university_name || college.university || college.affiliation}
          </p>
        )}

        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge tone="navy">{typeLabel(college.type)}</Badge>
          {streams.slice(0, 2).map((s) => (
            <Badge key={s} tone="blue">{streamLabel(s)}</Badge>
          ))}
          {college.nirf_rank != null && (
            <Badge tone="blue">
              <Trophy className="h-3 w-3" aria-hidden /> NIRF {college.nirf_rank}
            </Badge>
          )}
          {college.naac_grade && <Badge tone="violet">NAAC {college.naac_grade}</Badge>}
          {college.ugc_recognized && <Badge tone="green">UGC recognized</Badge>}
          {college.aicte_approved && <Badge tone="green">AICTE approved</Badge>}
          {college.hostel_available && (
            <Badge tone="cyan">
              <Building2 className="h-3 w-3" aria-hidden /> Hostel
            </Badge>
          )}
          {college.established_year && (
            <Badge tone="outline">
              <CalendarDays className="h-3 w-3" aria-hidden /> Est. {college.established_year}
            </Badge>
          )}
          {college.participating && <Badge tone="green">Direct application open</Badge>}
        </div>

        {courses.length > 0 && (
          <div className="mt-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">Popular courses</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {courses.slice(0, 3).map((c) => (
                <span
                  key={c}
                  className="max-w-full break-words rounded-full bg-navy-50 px-2.5 py-1 text-xs font-medium text-navy"
                >
                  {c}
                </span>
              ))}
              {courses.length > 3 && (
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-muted">
                  +{courses.length - 3} more
                </span>
              )}
            </div>
          </div>
        )}

        {college.description && (
          <p className="mt-3 line-clamp-2 text-sm text-muted">{college.description}</p>
        )}

        <div className="mt-4 border-t border-slate-100 pt-3">
          {showFee ? (
            <p className="text-sm text-ink">
              Fees from{' '}
              <span className="text-base font-extrabold text-navy">
                ₹{college.starting_fee!.toLocaleString('en-IN')}
              </span>{' '}
              <span className="text-muted">/ year</span>
              <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-xs font-medium text-success">
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> verified
              </span>
            </p>
          ) : (
            <p className="text-xs text-muted">Starting fee not verified yet — see college page for listed fees.</p>
          )}
        </div>

        {note && (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
            {note}
          </p>
        )}

        <div className="mt-auto flex flex-wrap gap-2 pt-4">
          <Link
            to={`/colleges/${college.slug}`}
            className="btn-primary min-w-0 flex-1 justify-center text-center"
            aria-label={`View details of ${college.name}`}
          >
            View details
          </Link>
          <button
            type="button"
            onClick={handleCompare}
            aria-pressed={compared}
            aria-label={compared ? `Remove ${college.name} from compare` : `Add ${college.name} to compare`}
            className={`inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 ${
              compared
                ? 'border-navy bg-navy-50 text-navy'
                : 'border-slate-300 bg-white text-ink hover:border-navy hover:text-navy'
            }`}
          >
            <Scale className="h-4 w-4" aria-hidden />
            {compared ? 'Comparing' : 'Compare'}
          </button>
        </div>
      </div>
    </motion.article>
  )
}
