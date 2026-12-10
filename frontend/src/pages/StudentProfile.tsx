// /network/:userId — public student / alumni profile (Phase 2 networking).
// Shows the student row when it exists and is public, the alumni row when
// present, or an honest empty state when neither exists (404).
import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, Briefcase, GraduationCap, MapPin, User, Users } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { ConnectButton, profileDisplayName, profileSummary } from '../components/ConnectButton'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Badge } from '../components/ui/badge'

export function StudentProfilePage() {
  const { userId = '' } = useParams()

  const student = useQuery({
    queryKey: ['student', userId],
    queryFn: () => api.getStudent(userId),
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

      <div className="card mt-4 overflow-hidden">
        <div className="bg-navy px-6 py-8 text-white">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-4">
              <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-white/15 text-2xl font-bold" aria-hidden>
                {name.trim().charAt(0).toUpperCase() || '?'}
              </span>
              <div>
                <h1 className="flex flex-wrap items-center gap-2 text-3xl font-extrabold leading-tight">
                  {name}
                  {verified && (
                    <Badge tone="green">
                      <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Verified
                    </Badge>
                  )}
                </h1>
                <p className="mt-2 text-slate-300">{profileSummary(main!) || 'Profile details not listed'}</p>
                {alumni && !profile && (
                  <p className="mt-1 flex items-center gap-1 text-sm text-slate-300">
                    <GraduationCap className="h-4 w-4" aria-hidden /> Alumni
                  </p>
                )}
              </div>
            </div>
            <ConnectButton userId={userId} size="md" />
          </div>
        </div>

        <div className="space-y-6 px-6 py-6">
          {main?.bio ? (
            <section>
              <h2 className="text-lg font-bold text-ink">About</h2>
              <p className="mt-2 leading-relaxed text-ink">{main.bio}</p>
            </section>
          ) : (
            <EmptyState title="No bio yet" description="This student has not written a bio." />
          )}

          <div className="grid gap-6 sm:grid-cols-2">
            <section>
              <h2 className="text-lg font-bold text-ink">Skills</h2>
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
            <section>
              <h2 className="text-lg font-bold text-ink">Interests</h2>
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
              <h2 className="text-lg font-bold text-ink">Achievements</h2>
              <p className="mt-2 leading-relaxed text-ink">{main.achievements}</p>
            </section>
          )}

          {alumni && (
            <section className="card border-slate-200 bg-slate-50 p-5">
              <h2 className="flex items-center gap-2 text-lg font-bold text-ink">
                <Briefcase className="h-5 w-5 text-royal" aria-hidden /> Alumni info
              </h2>
              <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted">College</dt>
                  <dd className="font-semibold text-ink">{alumni.college_name ?? 'Not listed'}</dd>
                </div>
                <div>
                  <dt className="text-muted">Graduation year</dt>
                  <dd className="font-semibold text-ink">{alumni.graduation_year ?? 'Not listed'}</dd>
                </div>
                <div>
                  <dt className="text-muted">Current role</dt>
                  <dd className="font-semibold text-ink">{alumni.current_position ?? 'Not listed'}</dd>
                </div>
                <div>
                  <dt className="text-muted">Company</dt>
                  <dd className="font-semibold text-ink">{alumni.company ?? 'Not listed'}</dd>
                </div>
              </dl>
              {alumni.bio && <p className="mt-3 text-sm leading-relaxed text-muted">{alumni.bio}</p>}
            </section>
          )}

          {profile?.college_name && (
            <p className="flex items-center gap-1 text-sm text-muted">
              <MapPin className="h-4 w-4" aria-hidden /> {profile.college_name}
            </p>
          )}
          {profile && !profile.college_name && (
            <p className="flex items-center gap-1 text-sm text-muted">
              <Users className="h-4 w-4" aria-hidden /> College not listed
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
