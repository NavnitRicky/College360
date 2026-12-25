// "Become a verified student mentor" entry point, member-type aware.
// Aspiring / passed-out users never see the apply CTA — verification is
// only for currently enrolled students; their action is connecting with
// verified students. A current student of a different college is pointed
// at applying for their own college only.
import { Link } from 'react-router-dom'
import { BadgeCheck, Info } from 'lucide-react'
import { useMyProfile } from '../lib/useMyProfile'

export interface MentorApplyCollege {
  id: string
  name: string
  slug?: string
  city?: string | null
  state?: string | null
}

function applyHref(college?: MentorApplyCollege) {
  if (!college) return '/student-connect/apply'
  return `/student-connect/apply?collegeId=${encodeURIComponent(college.id)}&name=${encodeURIComponent(college.name)}&slug=${encodeURIComponent(college.slug ?? '')}&city=${encodeURIComponent(college.city ?? '')}&state=${encodeURIComponent(college.state ?? '')}`
}

export function MentorApplyCta({
  college,
  className = 'btn-secondary',
  label,
  showNote = true,
}: {
  /** The college whose page this CTA sits on, if any. */
  college?: MentorApplyCollege
  className?: string
  label?: string
  /** Show the explanatory note instead of the button for ineligible users. */
  showNote?: boolean
}) {
  const { profile, memberType, notEnrolled, isLoading } = useMyProfile()

  if (isLoading) return null

  if (notEnrolled) {
    if (!showNote) return null
    return (
      <p className="flex max-w-xl items-start gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm leading-relaxed text-slate-700">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
        <span>
          {memberType === 'aspiring_student' ? (
            <>
              You are an aspiring student, so there is nothing for you to verify here — Verified
              Student mentors are <strong className="font-medium">currently enrolled students</strong>{' '}
              {college ? `of ${college.name}` : 'of their college'} whose college ID admin has
              checked. Your option is to connect with them: use Free connect or book a premium
              consultation above.
            </>
          ) : (
            <>
              Verified Student mentors are <strong className="font-medium">currently enrolled
              students</strong> {college ? `of ${college.name}` : 'of their college'}, so passed-out
              students cannot apply for verification. You can still connect with verified students
              here.
            </>
          )}
        </span>
      </p>
    )
  }

  // Current student of a different college: mentor verification is only
  // for the college you are enrolled in.
  const ownCollegeId = profile?.college_id ?? null
  if (college && ownCollegeId && ownCollegeId !== college.id) {
    return (
      <span className="flex max-w-xl flex-col items-start gap-2">
        <Link to="/student-connect/apply" className={className}>
          <BadgeCheck className="h-4 w-4 shrink-0" aria-hidden /> Become a mentor at your college
        </Link>
        {showNote && (
          <span className="text-sm leading-relaxed text-slate-600">
            Mentor verification is only for the college you study at
            {profile?.college_name ? <> (<strong className="font-medium">{profile.college_name}</strong>)</> : null},
            not for {college.name}. Here you can connect with {college.name}&apos;s verified students.
          </span>
        )}
      </span>
    )
  }

  return (
    <Link to={applyHref(college)} className={className}>
      <BadgeCheck className="h-4 w-4 shrink-0" aria-hidden />{' '}
      {label ?? (college ? 'I study here — become a mentor' : 'Become a mentor')}
    </Link>
  )
}
