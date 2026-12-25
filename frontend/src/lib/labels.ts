// Human-readable display labels. Raw snake_case enums must never reach users.

const STATUS_LABELS: Record<string, string> = {
  officially_verified: 'Officially verified',
  independently_corroborated: 'Independently corroborated',
  college_reported: 'College reported',
  student_reported: 'Student reported',
  pending_verification: 'Verification pending',
  pending_review: 'Pending review',
  info_requested: 'Info requested',
  verified_official: 'Officially verified',
  admin_verified: 'Admin verified',
  college_submitted: 'College submitted',
  not_available: 'Information not available',
  outdated: 'Data may be outdated',
  rejected: 'Not verified',
  demo: 'Demo data — not verified',
  passed_out: 'Passed out',
  current_student: 'Current student',
  aspiring_student: 'Aspiring student',
  sla_breached: 'Response time missed',
  refund_requested: 'Refund requested',
  refunded: 'Refunded',
  in_progress: 'In progress',
  under_review: 'Under review',
}

export function humanizeStatus(value?: string | null): string {
  if (!value) return ''
  const key = value.trim().toLowerCase()
  if (STATUS_LABELS[key]) return STATUS_LABELS[key]
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

/**
 * verification_status is the authoritative field (admin Approve/Reject sets
 * it). verification_label is a secondary provenance tag that can go stale
 * (e.g. 'pending_verification' left behind after approval) — it must never
 * override the status on public display.
 */
export function verificationDisplayLabel(
  status?: string | null,
  label?: string | null,
): string | null {
  if (status) return humanizeStatus(status)
  if (label) return humanizeStatus(label)
  return null
}

export function isVerifiedStatus(status?: string | null): boolean {
  return status === 'officially_verified' || status === 'independently_corroborated'
}

const COURSE_LABELS: Record<string, string> = {
  btech: 'B.Tech', 'b.tech': 'B.Tech', be: 'B.E.', mtech: 'M.Tech', 'm.tech': 'M.Tech',
  bsc: 'B.Sc', 'b.sc': 'B.Sc', msc: 'M.Sc', 'm.sc': 'M.Sc', bca: 'BCA', mca: 'MCA',
  bba: 'BBA', mba: 'MBA', bcom: 'B.Com', mcom: 'M.Com', mbbs: 'MBBS', bds: 'BDS',
  bpharm: 'B.Pharm', mpharm: 'M.Pharm', ba: 'B.A.', ma: 'M.A.', barch: 'B.Arch',
  bdes: 'B.Des', phd: 'PhD', bams: 'BAMS', bhms: 'BHMS', bpt: 'BPT', llb: 'LLB',
  bhm: 'BHM', bscnursing: 'B.Sc Nursing',
}

export function courseLabel(value?: string | null): string {
  if (!value) return ''
  const raw = value.trim()
  const key = raw.toLowerCase().replace(/[\s_-]+/g, '')
  if (COURSE_LABELS[key]) return COURSE_LABELS[key]
  if (COURSE_LABELS[raw.toLowerCase()]) return COURSE_LABELS[raw.toLowerCase()]
  // "btech computer science" -> "B.Tech Computer Science"
  const [first, ...rest] = raw.split(/\s+/)
  const firstKey = first.toLowerCase().replace(/[\s_-]+/g, '')
  if (rest.length && COURSE_LABELS[firstKey]) {
    return `${COURSE_LABELS[firstKey]} ${rest.map((w) => humanizeStatus(w)).join(' ')}`
  }
  return raw
}

function titlePlace(value: string): string {
  const v = value.trim()
  // Only fix all-lowercase/all-uppercase entries ("guntur" -> "Guntur");
  // leave properly cased names untouched.
  if (v === v.toLowerCase() || v === v.toUpperCase()) return humanizeStatus(v)
  return v
}

/** "Vijayawada, Guntur, Andhra Pradesh" — deduped case-insensitively. */
export function locationLabel(
  city?: string | null,
  district?: string | null,
  state?: string | null,
): string {
  const seen = new Set<string>()
  const parts: string[] = []
  for (const p of [city, district, state]) {
    if (!p || !p.trim()) continue
    const key = p.trim().toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    parts.push(titlePlace(p))
  }
  return parts.join(', ')
}
