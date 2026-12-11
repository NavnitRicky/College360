// FollowButton — follow / unfollow a student (audit/redesign programme).
// Follows are separate from connections: following someone shows their
// public activity; connecting is what unlocks messaging. The button
// calls the real follows API and shows the real follower counts —
// never a fake "followed" state. Logged-out users are sent to /login.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, UserPlus } from 'lucide-react'
import { followsApi } from '../lib/apiFollows'
import { ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { Button } from './ui/button'

export function FollowButton({
  userId,
  size = 'sm',
  showCounts = false,
  className = '',
}: {
  userId: string
  size?: 'sm' | 'md'
  /** Show "N followers · following M" next to the button. */
  showCounts?: boolean
  className?: string
}) {
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isSelf = !!user && user.id === userId

  const status = useQuery({
    queryKey: ['follow-status', userId],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return null
      return followsApi.getFollowStatus(token, userId)
    },
    enabled: !!user && !isSelf,
    staleTime: 30_000,
  })

  if (isSelf) return null

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['follow-status', userId] })
    void queryClient.invalidateQueries({ queryKey: ['followers', userId] })
    void queryClient.invalidateQueries({ queryKey: ['following', userId] })
  }

  const toggle = async () => {
    setError(null)
    const token = await getToken()
    if (!token) {
      navigate('/login', { state: { from: window.location.pathname } })
      return
    }
    setBusy(true)
    try {
      const following = status.data?.following ?? false
      if (following) await followsApi.unfollow(token, userId)
      else await followsApi.follow(token, userId)
      refresh()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!user) {
    return (
      <Button
        size={size}
        variant="outline"
        className={className}
        onClick={() => navigate('/login', { state: { from: window.location.pathname } })}
      >
        <UserPlus className="h-4 w-4" aria-hidden /> Follow
      </Button>
    )
  }

  const following = status.data?.following ?? false

  return (
    <span className={`inline-flex flex-wrap items-center gap-2 ${className}`}>
      <Button
        size={size}
        variant={following ? 'outline' : 'secondary'}
        disabled={busy || status.isPending}
        onClick={toggle}
        aria-pressed={following}
        aria-label={following ? 'Unfollow this student' : 'Follow this student'}
      >
        {following ? (
          <>
            <Check className="h-4 w-4" aria-hidden /> {busy ? 'Working…' : 'Following'}
          </>
        ) : (
          <>
            <UserPlus className="h-4 w-4" aria-hidden /> {busy ? 'Working…' : 'Follow'}
          </>
        )}
      </Button>
      {showCounts && status.data && (
        <span className="text-xs text-muted">
          {status.data.followers_count} follower{status.data.followers_count === 1 ? '' : 's'}
          {' · '}
          following {status.data.following_count}
        </span>
      )}
      {error && (
        <span className="text-xs text-danger" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}
