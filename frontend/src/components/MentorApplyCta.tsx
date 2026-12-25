// "Become a Verified Student & earn" entry point, member-type AND
// application-state aware. Two levels: a normal current-student profile
// needs no verification for community / networking / messaging —
// verification is only for earning. Admin approval lists the student on
// their college's Student Connect page and enables premium bookings;
// until then they are not listed and cannot be booked. Aspiring /
// passed-out users never see the apply CTA; their action is connecting
// with verified students.
import { Link } from 'react-router-dom'
import { BadgeCheck, Clock, IndianRupee, Info, ShieldAlert } from 'lucide-react'
import { useMyMentor, useMyProfile } from '../lib/useMyProfile'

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
  const { mentor, mentorStatus, isLoading: mentorLoading } = useMyMentor()

  if (isLoading || mentorLoading) return null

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

  // Already applied: reflect the real state instead of "become a mentor".
  if (mentorStatus === 'approved') {
    return (
      <span className="flex max-w-xl flex-col items-start gap-2">
        <Link to="/student-connect/mentor" className={className}>
          <BadgeCheck className="h-4 w-4 shrink-0" aria-hidden /> You are a Verified Student —
          mentor dashboard
        </Link>
        {showNote && (
          <span className="text-sm leading-relaxed text-slate-600">
            You are listed{mentor?.college_name ? <> on <strong className="font-medium">{mentor.college_name}</strong>&apos;s</> : ' on your college&apos;s'}{' '}
            Student Connect page and can earn from premium consultations.
          </span>
        )}
      </span>
    )
  }
  if (mentorStatus === 'pending') {
    return (
      <span className="flex max-w-xl flex-col items-start gap-2">
        <Link to="/student-connect/apply" className={className}>
          <Clock className="h-4 w-4 shrink-0" aria-hidden /> Verification pending — view status
        </Link>
        {showNote && (
          <span className="text-sm leading-relaxed text-slate-600">
            Admin is checking your college ID. Until approved you are not listed on your
            college&apos;s Student Connect page and cannot receive free-connect requests or premium bookings — community,
            networking and messaging work normally meanwhile.
          </span>
        )}
      </span>
    )
  }
  if (mentorStatus === 'rejected' || mentorStatus === 'info_requested') {
    return (
      <span className="flex max-w-xl flex-col items-start gap-2">
        <Link to="/student-connect/apply" className={className}>
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden />{' '}
          {mentorStatus === 'rejected'
            ? 'Application not approved — see reason & resubmit'
            : 'Admin needs more information — update application'}
        </Link>
        {showNote && mentor?.review_reason && (
          <span className="text-sm leading-relaxed text-slate-600">
            Reason: <strong className="font-medium">{mentor.review_reason}</strong>
          </span>
        )}
      </span>
    )
  }
  if (mentorStatus === 'suspended') {
    if (!showNote) return null
    return (
      <p className="flex max-w-xl items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-relaxed text-amber-900">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>
          Your Verified Student account is suspended and you are no longer listed.
          {mentor?.review_reason ? <> Reason: <strong className="font-medium">{mentor.review_reason}</strong>.</> : null}{' '}
          Only an admin can reinstate you.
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
          <IndianRupee className="h-4 w-4 shrink-0" aria-hidden /> Become a Verified Student &amp;
          earn at your college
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
    <span className="flex max-w-xl flex-col items-start gap-2">
      <Link to={applyHref(college)} className={className}>
        <IndianRupee className="h-4 w-4 shrink-0" aria-hidden />{' '}
        {label ?? (college ? 'I study here — become a Verified Student & earn' : 'Become a Verified Student & earn')}
      </Link>
      {showNote && (
        <span className="text-sm leading-relaxed text-slate-600">
          Your normal profile already works for community, networking and messaging — no
          verification needed. Apply only if you want to earn: admin verifies your college ID,
          then your name appears{college ? <> on {college.name}&apos;s</> : ' on your college&apos;s'}{' '}
          Student Connect page — free connect and premium consultations both go only to verified students.
        </span>
      )}
    </span>
  )
}
