// College profile (Discovery module) — own types + fetch helpers for the
// extended GET /api/colleges/:slug contract. Kept separate from lib/api.ts
// and lib/types.ts (parallel workers own those). Same VITE_API_URL base and
// error shape as lib/api.ts. Defensive: every new key may be absent from
// the backend response, so normalizeCollegeProfile() coerces missing
// arrays to [] and missing objects to null. Never invents data.

import { API_URL, ApiClientError, authHeaders } from './api'
import type {
  CollegeCourse,
  CollegeDetail,
  CourseFee,
  PlacementReport,
  Recruiter,
  Review,
  Scholarship,
} from './types'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    })
  } catch {
    throw new ApiClientError(
      'Could not reach the College360 server. Check your connection and that the backend is running.',
      0,
    )
  }
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body &&
      typeof (body as { error: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Request failed (${res.status})`
    throw new ApiClientError(msg, res.status)
  }
  return body as T
}

// ---------------------------------------------------------------------------
// Extended profile types (all new fields optional / nullable)
// ---------------------------------------------------------------------------

export interface ProfileCourse extends CollegeCourse {
  admission_process?: string | null
  entrance_exam?: string | null
  entrance_exams?: string[] | string | null
  official_url?: string | null
  course_url?: string | null
  seats?: number | null
  description?: string | null
}

export interface CollegeImage {
  id: string
  category?: string | null
  caption?: string | null
  image_url?: string | null
  url?: string | null
  storage_path?: string | null
  uploaded_at?: string | null
  created_at?: string | null
}

export interface CollegeFacility {
  id?: string
  facility_type?: string | null
  name?: string | null
  description?: string | null
  image_url?: string | null
  is_available?: boolean | null
  capacity?: number | string | null
  details?: string | Record<string, unknown> | null
}

export interface CollegeFaculty {
  id?: string
  name: string
  photo_url?: string | null
  designation?: string | null
  department?: string | null
  qualification?: string | null
  specialization?: string | null
  experience_years?: number | null
  research_interests?: string | string[] | null
}

export interface CollegeRanking {
  id?: string
  ranking_body?: string | null
  rank?: number | string | null
  category?: string | null
  academic_year?: string | null
  source_url?: string | null
}

export interface CollegeAccreditation {
  id?: string
  body?: string | null
  grade?: string | null
  valid_until?: string | null
  source_url?: string | null
}

export interface CollegeLink {
  id?: string
  link_type?: string | null
  label?: string | null
  url: string
}

export interface NearbyPlace {
  id?: string
  place_type?: string | null
  name: string
  distance_km?: number | null
  address?: string | null
  map_url?: string | null
}

export interface CollegeFeeBreakdown {
  id?: string
  academic_year?: string | null
  tuition_fee?: number | null
  admission_fee?: number | null
  registration_fee?: number | null
  examination_fee?: number | null
  hostel_fee?: number | null
  mess_fee?: number | null
  transport_fee?: number | null
  other_fee?: number | null
  total_estimated?: number | null
  source_name?: string | null
  source_url?: string | null
  verification_status?: string | null
}

export interface PlacementRow {
  id?: string
  academic_year?: string | null
  department?: string | null
  placement_percentage?: number | null
  highest_package_lpa?: number | null
  average_package_lpa?: number | null
  median_package_lpa?: number | null
  lowest_package_lpa?: number | null
  internship_info?: string | null
  source_name?: string | null
  source_url?: string | null
  verification_status?: string | null
}

export interface CollegeDocument {
  id?: string
  title?: string | null
  document_type?: string | null
  url: string
}

export interface SectionVerification {
  section?: string | null
  status?: string | null
  source_name?: string | null
  source_url?: string | null
  verified_at?: string | null
  academic_year?: string | null
}

export interface AdmissionInfo {
  eligibility?: string | null
  admission_process?: string | null
  application_opening_date?: string | null
  opening_date?: string | null
  application_closing_date?: string | null
  closing_date?: string | null
  application_deadline?: string | null
  documents_required?: string[] | string | null
  counselling_info?: string | null
  application_url?: string | null
  application_fee?: number | null
  academic_year?: string | null
  admission_contact_name?: string | null
  admission_contact_email?: string | null
  admission_contact_phone?: string | null
  entrance_exams?: string[] | string | null
  verification_status?: string | null
  source_url?: string | null
}

export interface ProfileScholarship extends Scholarship {
  amount?: number | string | null
  description?: string | null
}

/** Review photos / extra category ratings, when the backend sends them. */
export interface ReviewPhoto {
  id?: string
  image_url?: string | null
  url?: string | null
  caption?: string | null
  created_at?: string | null
}

export type ProfileReview = Review & {
  rating_campus_life?: number | null
  rating_admission_experience?: number | null
  rating_admission?: number | null
  photos?: ReviewPhoto[] | null
}

export interface CollegeProfile extends Omit<CollegeDetail, 'courses' | 'reviews' | 'stream'> {
  // New scalar fields
  district?: string | null
  /** Backend may send a string or string[] — normalized to string[]. */
  stream?: string[]
  ugc_recognized?: boolean | null
  aicte_approved?: boolean | null
  verification_label?: string | null
  source_name?: string | null
  verified_at?: string | null
  about_history?: string | null
  about_vision?: string | null
  about_mission?: string | null
  about_philosophy?: string | null
  about_achievements?: string | null
  about_milestones?: string | null
  about_campus_overview?: string | null
  about_academic_environment?: string | null
  latitude?: number | null
  longitude?: number | null
  map_url?: string | null
  admission_email?: string | null
  admission_phone?: string | null
  // Collections (normalized to [] when absent)
  courses: ProfileCourse[]
  fees: CourseFee[]
  placements: PlacementReport[]
  recruiters: Recruiter[]
  reviews: ProfileReview[]
  images: CollegeImage[]
  facilities: CollegeFacility[]
  faculty: CollegeFaculty[]
  rankings: CollegeRanking[]
  accreditations: CollegeAccreditation[]
  links: CollegeLink[]
  nearby: NearbyPlace[]
  college_fees: CollegeFeeBreakdown[]
  placement_rows: PlacementRow[]
  documents: CollegeDocument[]
  verification: SectionVerification[]
  admission_info: AdmissionInfo | null
  scholarships: ProfileScholarship[]
}

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : []
}

/** Coerce a raw (possibly partial/legacy) payload into a safe profile. */
export function normalizeCollegeProfile(raw: unknown): CollegeProfile {
  const c = (raw ?? {}) as Record<string, unknown>
  const admission = c.admission_info
  return {
    ...(c as unknown as CollegeProfile),
    stream: Array.isArray(c.stream)
      ? (c.stream as string[])
      : typeof c.stream === 'string' && c.stream
        ? [c.stream]
        : undefined,
    courses: asArray<ProfileCourse>(c.courses),
    fees: asArray<CourseFee>(c.fees),
    placements: asArray<PlacementReport>(c.placements),
    recruiters: asArray<Recruiter>(c.recruiters),
    reviews: asArray<ProfileReview>(c.reviews),
    images: asArray<CollegeImage>(c.images).filter((i) => i && (i.image_url || i.url)),
    facilities: asArray<CollegeFacility>(c.facilities),
    faculty: asArray<CollegeFaculty>(c.faculty).filter((f) => f && f.name),
    rankings: asArray<CollegeRanking>(c.rankings),
    accreditations: asArray<CollegeAccreditation>(c.accreditations),
    links: asArray<CollegeLink>(c.links).filter((l) => l && l.url),
    nearby: asArray<NearbyPlace>(c.nearby).filter((n) => n && n.name),
    college_fees: asArray<CollegeFeeBreakdown>(c.college_fees),
    placement_rows: asArray<PlacementRow>(c.placement_rows),
    documents: asArray<CollegeDocument>(c.documents).filter((d) => d && d.url),
    verification: asArray<SectionVerification>(c.verification),
    scholarships: asArray<ProfileScholarship>(c.scholarships),
    admission_info:
      admission && typeof admission === 'object' ? (admission as AdmissionInfo) : null,
  }
}

export async function getCollegeProfile(slug: string): Promise<CollegeProfile> {
  const raw = await request<unknown>(`/api/colleges/${encodeURIComponent(slug)}`)
  return normalizeCollegeProfile(raw)
}

// ---------------------------------------------------------------------------
// Review photo upload (own review only, auth required)
// POST /api/reviews/:id/photos/request-upload -> PUT signed URL -> confirm.
// Response field names are tolerated in camelCase and snake_case because
// this endpoint is being built in parallel.
// ---------------------------------------------------------------------------

interface UploadTicket {
  uploadUrl?: string
  upload_url?: string
  signedUrl?: string
  signed_url?: string
  url?: string
  path?: string
  storage_path?: string
  token?: string
}

export async function uploadReviewPhoto(
  token: string,
  reviewId: string,
  file: File,
): Promise<void> {
  const ticket = await request<UploadTicket>(
    `/api/reviews/${encodeURIComponent(reviewId)}/photos/request-upload`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        file_name: file.name,
        fileName: file.name,
        mime_type: file.type,
        mimeType: file.type,
        file_size: file.size,
        size: file.size,
      }),
    },
  )
  const uploadUrl = ticket.uploadUrl ?? ticket.upload_url ?? ticket.signedUrl ?? ticket.signed_url ?? ticket.url
  const path = ticket.path ?? ticket.storage_path
  if (!uploadUrl) {
    throw new ApiClientError('Photo upload is not available right now. Please try again later.', 0)
  }
  const put = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  }).catch(() => null)
  if (!put || !put.ok) {
    throw new ApiClientError('The photo upload failed. Please try again.', put?.status ?? 0)
  }
  await request(`/api/reviews/${encodeURIComponent(reviewId)}/photos/confirm`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({
      path,
      storage_path: path,
      file_name: file.name,
      mime_type: file.type,
      file_size: file.size,
    }),
  })
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

/** Prefix bare domains with https://; return null for empty/unsafe values. */
export function safeExternalUrl(url?: string | null): string | null {
  if (!url || typeof url !== 'string') return null
  const trimmed = url.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(trimmed)) return `https://${trimmed}`
  return null
}

export function formatDate(value?: string | null): string | null {
  if (!value) return null
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function titleCase(value?: string | null): string {
  if (!value) return ''
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}
