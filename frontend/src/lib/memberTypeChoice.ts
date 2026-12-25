// First-visit member-type choice. A new visitor first chooses who they
// are — Aspiring / Current student / Passed out — and the explore
// experience adapts to that. The choice is remembered in localStorage,
// pre-fills registration, and can be changed later. A logged-in user's
// real profile member_type always wins over the stored choice.
import { useEffect, useState } from 'react'
import type { ProfileMemberType } from './useMyProfile'

export type { ProfileMemberType }

const STORAGE_KEY = 'c360-member-type'
const SKIPPED_KEY = 'c360-member-type-skipped'
export const MEMBER_TYPE_EVENT = 'c360-member-type-changed'
export const MEMBER_TYPE_REOPEN_EVENT = 'c360-member-type-reopen'

const VALID: ProfileMemberType[] = ['aspiring_student', 'current_student', 'passed_out']

export function getChosenMemberType(): ProfileMemberType | null {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY)
    return VALID.includes(v as ProfileMemberType) ? (v as ProfileMemberType) : null
  } catch {
    return null
  }
}

export function hasSkippedMemberType(): boolean {
  try {
    return window.localStorage.getItem(SKIPPED_KEY) === '1'
  } catch {
    return false
  }
}

export function setChosenMemberType(type: ProfileMemberType) {
  try {
    window.localStorage.setItem(STORAGE_KEY, type)
    window.localStorage.removeItem(SKIPPED_KEY)
  } catch {
    /* storage unavailable — choice still applies for this session via event */
  }
  window.dispatchEvent(new CustomEvent(MEMBER_TYPE_EVENT, { detail: type }))
}

export function skipMemberTypeChoice() {
  try {
    window.localStorage.setItem(SKIPPED_KEY, '1')
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent(MEMBER_TYPE_EVENT, { detail: null }))
}

/** Ask the chooser modal to open again (change-my-type buttons). */
export function reopenMemberTypeChooser() {
  window.dispatchEvent(new CustomEvent(MEMBER_TYPE_REOPEN_EVENT))
}

/** Stored choice, live-updated when it changes anywhere on the page. */
export function useChosenMemberType(): ProfileMemberType | null {
  const [type, setType] = useState<ProfileMemberType | null>(() => getChosenMemberType())
  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<ProfileMemberType | null>).detail
      setType(detail ?? getChosenMemberType())
    }
    window.addEventListener(MEMBER_TYPE_EVENT, onChange)
    return () => window.removeEventListener(MEMBER_TYPE_EVENT, onChange)
  }, [])
  return type
}

export const MEMBER_TYPE_LABELS: Record<ProfileMemberType, string> = {
  aspiring_student: 'Aspiring student',
  current_student: 'Current student',
  passed_out: 'Passed out',
}
