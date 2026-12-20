// ProfileAvatar — profile photo with an initials fallback (audit/redesign
// programme). Used across the networking, mentoring and messaging pages
// so every avatar renders the same way. No emoji, Lucide-free: the
// fallback is the member's initials on the indigo token colour.
import type { PublicProfile } from '../lib/types'

export function avatarInitials(name: string | null | undefined): string {
  const clean = (name ?? '').trim()
  if (!clean) return '?'
  const parts = clean.split(/\s+/)
  const first = parts[0]?.charAt(0) ?? ''
  const last = parts.length > 1 ? parts[parts.length - 1]?.charAt(0) ?? '' : ''
  return (first + last).toUpperCase() || '?'
}

const SIZES = {
  xs: 'h-7 w-7 text-xs',
  sm: 'h-10 w-10 text-sm',
  md: 'h-12 w-12 text-lg',
  lg: 'h-14 w-14 text-xl sm:h-16 sm:w-16 sm:text-2xl',
  xl: 'h-16 w-16 text-2xl sm:h-20 sm:w-20 sm:text-3xl',
} as const

export type AvatarSize = keyof typeof SIZES

export function ProfileAvatar({
  profile,
  name,
  size = 'md',
  className = '',
}: {
  /** A public profile row (avatar_url + full_name). */
  profile?: { avatar_url: string | null; full_name: string | null } | null
  /** Override the display name (used when only a name is known). */
  name?: string
  size?: AvatarSize
  className?: string
}) {
  const displayName = (name ?? profile?.full_name ?? '').trim() || 'College360 member'
  const url = profile?.avatar_url?.trim() || null
  const sizeClass = SIZES[size]
  if (url) {
    return (
      <img
        src={url}
        alt={`${displayName}'s profile photo`}
        className={`${sizeClass} shrink-0 rounded-full object-cover ${className}`}
      />
    )
  }
  return (
    <span
      className={`flex ${sizeClass} shrink-0 items-center justify-center rounded-full bg-[#1E2A78] font-bold text-white ${className}`}
      aria-hidden
    >
      {avatarInitials(displayName)}
    </span>
  )
}

/** Display name for a public profile — alumni rows have no full_name. */
export function profileName(profile: PublicProfile | null | undefined): string {
  return profile?.full_name?.trim() ? profile.full_name : 'College360 member'
}
