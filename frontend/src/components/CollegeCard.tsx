import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import { Bookmark, BookmarkCheck, Building2, CalendarDays, GraduationCap, MapPin, Trophy } from 'lucide-react'
import type { CollegeSummary } from '../lib/types'
import { Badge } from './ui/badge'
import { DemoBadgeIf } from './DemoBadge'

function typeLabel(type: CollegeSummary['type']) {
  return type.charAt(0).toUpperCase() + type.slice(1)
}

/** College card — shows only real fields from the API. Demo numerics
 *  (NIRF rank in seed data) always carry the DemoBadge. */
export function CollegeCard({
  college,
  saved,
  onToggleSave,
  saving,
}: {
  college: CollegeSummary
  saved?: boolean
  onToggleSave?: (college: CollegeSummary) => void
  saving?: boolean
}) {
  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="card-interactive flex flex-col p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {college.logo_url ? (
            <img
              src={college.logo_url}
              alt={`${college.name} logo`}
              className="h-11 w-11 shrink-0 rounded-xl border border-slate-200 bg-white object-contain p-1"
              loading="lazy"
              onError={(e) => {
                ;(e.currentTarget as HTMLImageElement).style.display = 'none'
              }}
            />
          ) : (
            <div className="icon-chip-lg h-11 w-11 rounded-xl">
              <GraduationCap className="h-5 w-5" aria-hidden />
            </div>
          )}
          <div>
            <Link
              to={`/colleges/${college.slug}`}
              className="text-base font-bold leading-snug text-navy hover:text-royal"
            >
              {college.name}
            </Link>
            <p className="mt-0.5 flex items-center gap-1 text-sm text-muted">
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              {college.city}, {college.state}
            </p>
          </div>
        </div>
        {onToggleSave && (
          <button
            type="button"
            onClick={() => onToggleSave(college)}
            disabled={saving}
            aria-label={saved ? `Remove ${college.name} from saved` : `Save ${college.name}`}
            aria-pressed={saved}
            className="shrink-0 rounded-lg p-2 text-muted transition hover:bg-slate-100 hover:text-navy focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {saved ? (
              <BookmarkCheck className="h-5 w-5 text-royal" aria-hidden />
            ) : (
              <Bookmark className="h-5 w-5" aria-hidden />
            )}
          </button>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <Badge tone="navy">{typeLabel(college.type)}</Badge>
        {college.established_year && (
          <Badge tone="outline">
            <CalendarDays className="h-3 w-3" aria-hidden /> Est. {college.established_year}
          </Badge>
        )}
        {college.nirf_rank != null && (
          <Badge tone="blue">
            <Trophy className="h-3 w-3" aria-hidden /> NIRF {college.nirf_rank}
          </Badge>
        )}
        {college.naac_grade && <Badge tone="violet">NAAC {college.naac_grade}</Badge>}
        {college.hostel_available && (
          <Badge tone="cyan">
            <Building2 className="h-3 w-3" aria-hidden /> Hostel
          </Badge>
        )}
      </div>

      <div className="mt-3">
        <DemoBadgeIf status={college.verification_status} />
      </div>

      {college.description && (
        <p className="mt-3 line-clamp-2 text-sm text-muted">{college.description}</p>
      )}

      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-4">
        <span className="text-xs text-muted">
          {college.affiliation ?? 'Affiliation not listed'}
        </span>
        <Link
          to={`/colleges/${college.slug}`}
          className="text-sm font-medium text-royal hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
          aria-label={`View details of ${college.name}`}
        >
          View details →
        </Link>
      </div>
    </motion.article>
  )
}
