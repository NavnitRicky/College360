// /network/:userId — public student / alumni profile (Phase 2 networking).
// Shows the student row when it exists and is public, the alumni row when
// present, or an honest empty state when neither exists (404).
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, Briefcase, GraduationCap, MapPin, User, Users } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { ConnectButton, profileDisplayName, profileSummary } from '../components/ConnectButton'
import { FollowButton } from '../components/FollowButton'
import { FollowListDialog, MemberTypeBadge, MutualConnectionsLine } from '../components/MemberSocial'
import { useAuth } from '../context/AuthContext'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Badge } from '../components/ui/badge'

export function StudentProfilePage() {
  const { userId = '' } = useParams()
  const { user, getToken } = useAuth()
  const [followList, setFollowList] = useState<'followers' | 'following' | null>(null)

  const student = useQuery({
    queryKey: ['student', userId, user?.id ?? 'anon'],
    queryFn: async () => api.getStudent(userId, await getToken()),
    enabled: !!userId,
    retry: false,
  })

  if (student.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }
  if (student.isError || !student.data) {
    // A 404 means the profile does not exist (or is private): an honest
    // empty state, not a generic error. Anything else is a real error.
    if (student.error instanceof ApiClientError && student.error.status === 404) {
      return (
        <div className="container-x py-8">
          <EmptyState
            title="Profile not found"
            description="This student has no public profile on College360, or the profile is set to private."
            icon={<User className="h-6 w-6" aria-hidden />}
            action={<Link to="/network"><Button>Browse the network</Button></Link>}
          />
        </div>
      )
    }
    return (
      <div className="container-x py-8">
        <ErrorState error={student.error} onRetry={() => student.refetch()} title="Could not load this profile" />
        <p className="mt-4 text-sm text-muted">
          <Link to="/network" className="font-semibold text-royal hover:underline">← Back to Network</Link>
        </p>
      </div>
    )
  }

  const { profile, alumni } = student.data
  if (!profile && !alumni) {
    return (
      <div className="container-x py-8">
        <EmptyState
          title="Profile not found"
          description="This student has no public profile on College360, or the profile is set to private."
          icon={<User className="h-6 w-6" aria-hidden />}
          action={<Link to="/network"><Button>Browse the network</Button></Link>}
        />
      </div>
    )
  }

  const main = profile ?? alumni
  const name = profileDisplayName(main)
  const verified = profile?.verified || alumni?.verified

  return (
    <div className="container-x py-8">
      <Link to="/network" className="text-sm font-semibold text-royal hover:underline">← Back to Network</Link>

      <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="bg-[#0B1F4B] px-4 py-6 text-white sm:px-6 sm:py-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex w-full min-w-0 items-start gap-3 sm:w-auto sm:flex-1 sm:gap-4">
              <ProfileAvatar profile={main} size="xl" className="ring-4 ring-white/20" />
              <div className="min-w-0 flex-1">
                <h1 className="flex flex-wrap items-center gap-2 break-words text-xl font-bold tracking-tight sm:text-2xl">
                  {name}
                  {verified && (
                    <Badge tone="green">
                      <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Verified
                    </Badge>
                  )}
                </h1>
                <p className="mt-2 break-words text-slate-300">{profileSummary(main!) || 'Profile details not listed'}</p>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <button
                    type="button"
                    onClick={() => setFollowList('followers')}
                    className="inline-flex min-h-10 items-center font-semibold text-white hover:underline sm:min-h-0"
                    aria-label="View followers"
                  >
                    {student.data.followers_count} follower{student.data.followers_count === 1 ? '' : 's'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFollowList('following')}
                    className="inline-flex min-h-10 items-center font-semibold text-white hover:underline sm:min-h-0"
                    aria-label="View following"
                  >
                    following {student.data.following_count}
                  </button>
                  {main && <MemberTypeBadge profile={main} />}
                </div>
                <MutualConnectionsLine mutuals={student.data.mutual_connections} className="mt-2 text-slate-300" />
                {alumni && !profile && (
                  <p className="mt-1 flex items-center gap-1 text-sm text-slate-300">
                    <GraduationCap className="h-4 w-4 shrink-0" aria-hidden /> Alumni
                  </p>
                )}
              </div>
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <FollowButton userId={userId} size="md" className="flex-1 sm:flex-none" />
              <ConnectButton userId={userId} size="md" className="flex-1 sm:flex-none" />
            </div>
          </div>
        </div>

        <div className="space-y-6 px-4 py-5 sm:px-6 sm:py-6">
          {main?.bio ? (
            <section>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">About</h2>
              <p className="mt-2 break-words leading-relaxed text-slate-600">{main.bio}</p>
            </section>
          ) : (
            <EmptyState title="No bio yet" description="This student has not written a bio." />
          )}

          <section>
            <h2 className="text-lg font-semibold tracking-tight text-slate-900">
              {main?.member_type === 'aspiring_student' ? 'Admission goal' : 'Education'}
            </h2>
            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
              {main?.member_type === 'aspiring_student' ? (
                <>
                  <div>
                    <dt className="text-slate-600">Target college</dt>
                    <dd className="break-words font-semibold text-slate-900">{main.target_college_name ?? 'Not listed'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Preparing for</dt>
                    <dd className="break-words font-semibold text-slate-900">{main.target_exam ?? 'Not listed'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Expected admission year</dt>
                    <dd className="break-words font-semibold text-slate-900">{main.expected_admission_year ?? 'Not listed'}</dd>
                  </div>
                </>
              ) : (
                <div>
                  <dt className="text-slate-600">College</dt>
                  <dd className="break-words font-semibold text-slate-900">{main?.college_name ?? 'Not listed'}</dd>
                </div>
              )}
              <div>
                <dt className="text-slate-600">{main?.member_type === 'aspiring_student' ? 'Course they want to join' : 'Course'}</dt>
                <dd className="break-words font-semibold text-slate-900">
                  {[main?.course, main?.branch].filter(Boolean).join(' — ') || 'Not listed'}
                </dd>
              </div>
              {main?.member_type !== 'aspiring_student' && (<>
              <div>
                <dt className="text-slate-600">Academic year</dt>
                <dd className="break-words font-semibold text-slate-900">
                  {main?.academic_year ? `Year ${main.academic_year}` : 'Not listed'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-600">Graduation year</dt>
                <dd className="break-words font-semibold text-slate-900">{main?.graduation_year ?? 'Not listed'}</dd>
              </div>
              </>)}
            </dl>
          </section>

          <div className="grid gap-6 sm:grid-cols-2">
            {main?.member_type !== 'aspiring_student' && (
            <section>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">Skills</h2>
              {(main?.skills ?? []).length === 0 ? (
                <p className="mt-2 text-sm text-muted">No skills listed.</p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {(main?.skills ?? []).map((s) => (
                    <Badge key={s} tone="outline">{s}</Badge>
                  ))}
                </div>
              )}
            </section>
            )}
            <section>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">Interests</h2>
              {(main?.interests ?? []).length === 0 ? (
                <p className="mt-2 text-sm text-muted">No interests listed.</p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {(main?.interests ?? []).map((s) => (
                    <Badge key={s} tone="outline">{s}</Badge>
                  ))}
                </div>
              )}
            </section>
          </div>

          {main?.achievements && (
            <section>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">Achievements</h2>
              <p className="mt-2 break-words leading-relaxed text-slate-600">{main.achievements}</p>
            </section>
          )}

          {alumni && (
            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
              <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-slate-900">
                <Briefcase className="h-5 w-5 text-royal" aria-hidden /> Alumni info
              </h2>
              <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted">College</dt>
                  <dd className="break-words font-semibold text-ink">{alumni.college_name ?? 'Not listed'}</dd>
                </div>
                <div>
                  <dt className="text-muted">Graduation year</dt>
                  <dd className="break-words font-semibold text-ink">{alumni.graduation_year ?? 'Not listed'}</dd>
                </div>
                <div>
                  <dt className="text-muted">Current role</dt>
                  <dd className="break-words font-semibold text-ink">{alumni.current_position ?? 'Not listed'}</dd>
                </div>
                <div>
                  <dt className="text-muted">Company</dt>
                  <dd className="break-words font-semibold text-ink">{alumni.company ?? 'Not listed'}</dd>
                </div>
              </dl>
              {alumni.bio && <p className="mt-3 break-words text-sm leading-relaxed text-muted">{alumni.bio}</p>}
            </section>
          )}

          {profile?.college_name && (
            <p className="flex items-center gap-1 text-sm text-muted">
              <MapPin className="h-4 w-4 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{profile.college_name}</span>
            </p>
          )}
          {profile && profile.member_type !== 'aspiring_student' && !profile.college_name && (
            <p className="flex items-center gap-1 text-sm text-muted">
              <Users className="h-4 w-4" aria-hidden /> College not listed
            </p>
          )}
        </div>
      </div>

      {followList && (
        <FollowListDialog
          userId={userId}
          direction={followList}
          open
          onClose={() => setFollowList(null)}
        />
      )}
    </div>
  )
}
