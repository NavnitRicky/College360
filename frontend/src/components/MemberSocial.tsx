// MemberSocial — mutual-connections line + followers/following list
// modal (019 networking discovery). All data comes from the real
// follows/students API; mutuals are viewer-relative and only ever
// public profiles (backend enforces this).
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Users } from 'lucide-react'
import { followsApi } from '../lib/apiFollows'
import type { MutualConnections, PublicProfile } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { profileDisplayName, profileSummary } from './ConnectButton'
import { FollowButton } from './FollowButton'
import { ProfileAvatar } from './ProfileAvatar'
import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingSkeleton } from './LoadingSkeleton'
import { Dialog } from './ui/dialog'
import { Button } from './ui/button'
import { Badge } from './ui/badge'

/**
 * "3 mutual connections · Esha Mutual, Farhan Friend and 1 more" with
 * avatar initials. Renders nothing when there are no mutuals (or the
 * viewer is logged out, in which case the API sends none).
 */
export function MutualConnectionsLine({
  mutuals,
  className = '',
}: {
  mutuals?: MutualConnections | null
  className?: string
}) {
  if (!mutuals || mutuals.count === 0) return null
  const names = mutuals.people.map((p) => profileDisplayName(p))
  const extra = mutuals.count - names.length
  return (
    <p className={`flex flex-wrap items-center gap-2 text-xs text-muted ${className}`}>
      <span className="flex -space-x-1.5" aria-hidden>
        {mutuals.people.map((p) => (
          <ProfileAvatar key={p.user_id} profile={p} size="xs" className="ring-2 ring-white" />
        ))}
      </span>
      <span className="min-w-0 break-words">
        <Users className="mr-1 inline h-3.5 w-3.5 shrink-0" aria-hidden />
        {mutuals.count} mutual connection{mutuals.count === 1 ? '' : 's'}
        {names.length > 0 && (
          <>
            {' · '}
            {names.join(', ')}
            {extra > 0 ? ` and ${extra} more` : ''}
          </>
        )}
      </span>
    </p>
  )
}

/** Aspiring-student badge shown on Discover cards and profiles. */
export function MemberTypeBadge({ profile }: { profile: PublicProfile }) {
  if (profile.member_type === 'aspiring_student') return <Badge tone="outline">Aspiring student</Badge>
  if (profile.member_type === 'passed_out') return <Badge tone="outline">Passed out</Badge>
  if (profile.member_type === 'alumni') return <Badge tone="outline">Alumni</Badge>
  return null
}

const PAGE_SIZE = 20

/**
 * Followers / Following member list in a modal. Each row links to the
 * member's profile and carries its own Follow/Unfollow button (hidden
 * for yourself / sends logged-out users to login, via FollowButton).
 */
export function FollowListDialog({
  userId,
  direction,
  open,
  onClose,
}: {
  userId: string
  direction: 'followers' | 'following'
  open: boolean
  onClose: () => void
}) {
  const { getToken } = useAuth()
  const [page, setPage] = useState(1)

  const list = useQuery({
    queryKey: [direction, userId, page],
    queryFn: async () => {
      const token = await getToken()
      return direction === 'followers'
        ? followsApi.listFollowers(userId, page, PAGE_SIZE, token)
        : followsApi.listFollowing(userId, page, PAGE_SIZE, token)
    },
    enabled: open && !!userId,
  })

  const title = direction === 'followers' ? 'Followers' : 'Following'
  const rows = list.data?.data ?? []

  return (
    <Dialog open={open} onClose={onClose} title={title}>
      {list.isPending ? (
        <LoadingSkeleton lines={4} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} title={`Could not load ${title.toLowerCase()}`} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={direction === 'followers' ? 'No followers yet' : 'Not following anyone yet'}
          description={
            direction === 'followers'
              ? 'When members follow this profile, they will appear here.'
              : 'Members this profile follows will appear here.'
          }
          icon={<Users className="h-6 w-6" aria-hidden />}
        />
      ) : (
        <>
          <ul className="max-h-[55dvh] divide-y divide-slate-100 overflow-y-auto">
            {rows.map((p) => (
              <li key={p.user_id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
                <ProfileAvatar profile={p} size="sm" />
                <div className="min-w-0 flex-1 basis-40">
                  <Link
                    to={`/network/${p.user_id}`}
                    onClick={onClose}
                    className="block truncate font-semibold text-ink hover:underline"
                  >
                    {profileDisplayName(p)}
                  </Link>
                  <p className="truncate text-xs text-muted">{profileSummary(p) || 'Profile details not listed'}</p>
                  <MutualConnectionsLine mutuals={p.mutual_connections} className="mt-1" />
                </div>
                <FollowButton userId={p.user_id} className="shrink-0" />
              </li>
            ))}
          </ul>
          {(list.data?.totalPages ?? 1) > 1 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
              <Button variant="outline" size="sm" className="min-h-10 sm:min-h-8" disabled={page <= 1} onClick={() => setPage((v) => v - 1)}>
                Previous
              </Button>
              <span>
                Page {page} of {list.data?.totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="min-h-10 sm:min-h-8"
                disabled={page >= (list.data?.totalPages ?? 1)}
                onClick={() => setPage((v) => v + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </Dialog>
  )
}
