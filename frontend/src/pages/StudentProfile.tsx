// /network/:userId — public student / alumni profile (Phase 2 networking).
// Shows the student row when it exists and is public, the alumni row when
// present, or an honest empty state when neither exists (404).
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgeCheck, Ban, Briefcase, Flag, GraduationCap, Link2, MapPin, ThumbsUp, User, Users } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { ConnectButton, profileDisplayName, profileSummary, useConnectionWith } from '../components/ConnectButton'
import { FollowButton } from '../components/FollowButton'
import { FollowListDialog, MemberTypeBadge, MutualConnectionsLine } from '../components/MemberSocial'
import { useAuth } from '../context/AuthContext'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Badge } from '../components/ui/badge'
import { Dialog } from '../components/ui/dialog'
import { Textarea } from '../components/ui/input'

export function StudentProfilePage() {
  const { userId = '' } = useParams()
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [followList, setFollowList] = useState<'followers' | 'following' | null>(null)
  const [copied, setCopied] = useState(false)
  const [blockOpen, setBlockOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportReason, setReportReason] = useState('')
  const [actionMsg, setActionMsg] = useState<string | null>(null)
  const [endorseBusy, setEndorseBusy] = useState<string | null>(null)
  const connection = useConnectionWith(userId || null)
  const activity = useQuery({
    queryKey: ['posts', 'author', userId, user?.id ?? 'anon'],
    queryFn: async () => api.listPosts({ author_id: userId, limit: 5, sort: 'latest' }, await getToken()),
    enabled: !!userId,
  })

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
  const isSelf = !!user && user.id === userId

  const copyProfileLink = async () => {
    const url = `${window.location.origin}/network/${userId}`
    try {
      if ('share' in navigator) {
        await navigator.share({ title: `${name} on College360`, url })
        return
      }
      throw new Error('no native share')
    } catch {
      try {
        await navigator.clipboard.writeText(url)
        setCopied(true)
        setActionMsg('Profile link copied.')
      } catch {
        setActionMsg(`Copy this link: ${url}`)
      }
    }
  }

  const toggleEndorse = async (skill: string, endorsed: boolean) => {
    const token = await getToken()
    if (!token) return
    setEndorseBusy(skill)
    setActionMsg(null)
    try {
      if (endorsed) await api.unendorseSkill(token, userId, skill)
      else await api.endorseSkill(token, userId, skill)
      await queryClient.invalidateQueries({ queryKey: ['student', userId] })
    } catch (e) {
      setActionMsg(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
    } finally {
      setEndorseBusy(null)
    }
  }

  const doBlock = async () => {
    const token = await getToken()
    if (!token) return
    try {
      await api.blockUser(token, userId)
      setBlockOpen(false)
      await queryClient.invalidateQueries({ queryKey: ['student', userId] })
      await queryClient.invalidateQueries({ queryKey: ['connection-status', userId] })
      await queryClient.invalidateQueries({ queryKey: ['connections'] })
      setActionMsg(`${name} has been blocked. They cannot connect, follow, message or view your profile.`)
    } catch (e) {
      setActionMsg(e instanceof ApiClientError ? e.message : 'Could not block. Please try again.')
      setBlockOpen(false)
    }
  }

  const doReport = async () => {
    const token = await getToken()
    if (!token || !reportReason.trim()) return
    try {
      await api.createReport(token, { target_type: 'user', target_id: userId, reason: reportReason.trim() })
      setReportOpen(false)
      setReportReason('')
      setActionMsg('Report sent to the College360 moderators. Thank you.')
    } catch (e) {
      setActionMsg(e instanceof ApiClientError ? e.message : 'Report could not be sent.')
      setReportOpen(false)
    }
  }

  return (
    <div className="container-x py-8">
      <Link to="/network" className="text-sm font-semibold text-royal hover:underline">← Back to Network</Link>

      <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {main?.cover_url && (
          <img src={main.cover_url} alt="" className="h-32 w-full object-cover sm:h-44" />
        )}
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
                {main?.headline && (
                  <p className="mt-1.5 break-words font-medium text-white">{main.headline}</p>
                )}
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
                  <span className="inline-flex min-h-10 items-center font-semibold text-white sm:min-h-0">
                    {student.data.connection_count ?? 0} connection{(student.data.connection_count ?? 0) === 1 ? '' : 's'}
                  </span>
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
              <ConnectButton userId={userId} size="md" displayName={name} className="flex-1 sm:flex-none" />
              <Button variant="outline" size="md" className="min-h-10 flex-1 sm:min-h-9 sm:flex-none" onClick={copyProfileLink}>
                <Link2 className="h-4 w-4" aria-hidden /> {copied ? 'Link copied' : 'Share profile'}
              </Button>
              {user && !isSelf && connection.state !== 'blocked_by_me' && (
                <>
                  <Button variant="ghost" size="md" className="min-h-10 flex-1 text-white hover:bg-white/10 sm:min-h-9 sm:flex-none" onClick={() => setBlockOpen(true)}>
                    <Ban className="h-4 w-4" aria-hidden /> Block
                  </Button>
                  <Button variant="ghost" size="md" className="min-h-10 flex-1 text-white hover:bg-white/10 sm:min-h-9 sm:flex-none" onClick={() => setReportOpen(true)}>
                    <Flag className="h-4 w-4" aria-hidden /> Report
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-6 px-4 py-5 sm:px-6 sm:py-6">
          {actionMsg && (
            <p className="break-words rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700" role="status">{actionMsg}</p>
          )}
          {main?.about || main?.bio ? (
            <section>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">About</h2>
              {main?.bio && main?.about && main.bio !== main.about && (
                <p className="mt-2 break-words font-medium leading-relaxed text-slate-700">{main.bio}</p>
              )}
              <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed text-slate-600">{main?.about ?? main?.bio}</p>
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
                <ul className="mt-2 space-y-2">
                  {(student.data.skill_endorsements?.length
                    ? student.data.skill_endorsements
                    : (main?.skills ?? []).map((skill) => ({ skill, count: 0, endorsed_by_me: false, endorsers: [] }))
                  ).map((e) => (
                    <li key={e.skill} className="flex flex-wrap items-center gap-2">
                      <Badge tone="outline">{e.skill}</Badge>
                      {e.count > 0 && (
                        <span className="text-xs text-muted">
                          {e.count} endorsement{e.count === 1 ? '' : 's'}
                          {e.endorsers.length > 0 && (
                            <> · {e.endorsers.map((x) => profileDisplayName(x)).join(', ')}</>
                          )}
                        </span>
                      )}
                      {user && !isSelf && connection.state === 'accepted' && (
                        <Button
                          size="sm"
                          variant={e.endorsed_by_me ? 'secondary' : 'outline'}
                          className="min-h-9 sm:min-h-8"
                          disabled={endorseBusy === e.skill}
                          aria-pressed={e.endorsed_by_me}
                          onClick={() => toggleEndorse(e.skill, e.endorsed_by_me)}
                        >
                          <ThumbsUp className="h-3.5 w-3.5" aria-hidden />
                          {endorseBusy === e.skill ? 'Working…' : e.endorsed_by_me ? 'Endorsed' : 'Endorse'}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {user && !isSelf && connection.state !== 'accepted' && (main?.skills ?? []).length > 0 && (
                <p className="mt-2 text-xs text-muted">Connect with {name} to endorse their skills.</p>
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

          {(activity.data?.data.length ?? 0) > 0 && (
            <section>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">Activity</h2>
              <ul className="mt-3 space-y-3">
                {activity.data!.data.map((post) => (
                  <li key={post.id} className="rounded-xl border border-slate-200 p-3">
                    <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-slate-700">
                      {post.body || (post.shared_post ? `Reposted: ${post.shared_post.body}` : 'Reposted a post')}
                    </p>
                    <p className="mt-1.5 text-xs text-muted">
                      {post.like_count} like{post.like_count === 1 ? '' : 's'} · {post.comment_count} comment{post.comment_count === 1 ? '' : 's'}
                      {' · '}
                      <Link to={`/community#post-${post.id}`} className="font-semibold text-royal hover:underline">View in Community</Link>
                    </p>
                  </li>
                ))}
              </ul>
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

      <Dialog open={blockOpen} onClose={() => setBlockOpen(false)} title={`Block ${name}?`}>
        <p className="text-sm text-muted">
          They will not be able to connect, follow, message or view your profile, and any existing
          connection and follows between you will be removed. They are not notified. You can unblock
          anytime from your Connections page.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="danger" className="min-h-11 flex-1 sm:min-h-9" onClick={doBlock}>Block</Button>
          <Button variant="outline" className="min-h-11 flex-1 sm:min-h-9" onClick={() => setBlockOpen(false)}>Cancel</Button>
        </div>
      </Dialog>

      <Dialog open={reportOpen} onClose={() => setReportOpen(false)} title={`Report ${name}`}>
        <p className="text-sm text-muted">Reports go to the College360 moderators.</p>
        <div className="mt-3">
          <label htmlFor="profile-report-reason" className="label">Reason</label>
          <Textarea
            id="profile-report-reason"
            value={reportReason}
            onChange={(e) => setReportReason(e.target.value)}
            placeholder="e.g. Spam, fake profile, abusive behaviour…"
            maxLength={1000}
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button className="min-h-11 flex-1 sm:min-h-9" disabled={!reportReason.trim()} onClick={doReport}>Send report</Button>
          <Button variant="outline" className="min-h-11 flex-1 sm:min-h-9" onClick={() => setReportOpen(false)}>Cancel</Button>
        </div>
      </Dialog>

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
