// Shared "who am I" profile lookup for member-type-aware UI.
// Verified Student (mentor) verification is only for currently enrolled
// students — aspiring and passed-out users must never be offered the
// apply/verify flow; their action is connecting with verified students.
import { useQuery } from '@tanstack/react-query'
import { api, ApiClientError } from './api'
import { useAuth } from '../context/AuthContext'
import type { MyProfile } from './types'

export type ProfileMemberType = 'current_student' | 'aspiring_student' | 'passed_out'

export function useMyProfile() {
  const { user, getToken } = useAuth()
  const query = useQuery({
    queryKey: ['my-profile'],
    queryFn: async (): Promise<MyProfile | null> => {
      const token = await getToken()
      if (!token) return null
      try {
        return await api.getMyProfile(token)
      } catch (e) {
        // 404 = no profile row yet (member_type unknown, defaults to
        // current student in the backend mapper).
        if (e instanceof ApiClientError && e.status === 404) return null
        throw e
      }
    },
    enabled: !!user,
    retry: false,
  })

  const profile = query.data ?? null
  const memberType: ProfileMemberType | null =
    profile?.member_type === 'aspiring_student' || profile?.member_type === 'passed_out'
      ? profile.member_type
      : profile
        ? 'current_student'
        : null
  /** Explicitly aspiring/passed-out: never offer mentor verification. */
  const notEnrolled = memberType === 'aspiring_student' || memberType === 'passed_out'
  return { profile, memberType, notEnrolled, isLoading: !!user && query.isPending }
}
