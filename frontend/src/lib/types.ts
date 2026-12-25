// College360 shared types — mirror the Phase 1 contract (CONTRACT.md).
// Verification status drives the DemoBadge: any record with
// verification_status === 'demo' carries sample (not verified) numerics.

export type VerificationStatus =
  | 'officially_verified'
  | 'independently_corroborated'
  | 'college_reported'
  | 'student_reported'
  | 'pending_verification'
  | 'outdated'
  | 'rejected'
  | 'demo'

export type CollegeType = 'government' | 'private' | 'deemed' | 'autonomous'

export interface CollegeSummary {
  id: string
  name: string
  slug: string
  type: CollegeType
  state: string
  city: string
  district?: string | null
  website?: string | null
  established_year?: number | null
  affiliation?: string | null
  /** University the college is affiliated to / part of, when the API splits it out. */
  university?: string | null
  university_name?: string | null
  nirf_rank?: number | null
  naac_grade?: string | null
  description?: string | null
  logo_url?: string | null
  /** Real campus cover photo only — null means render the branded fallback, never stock. */
  cover_url?: string | null
  hostel_available?: boolean
  /** Audit/redesign: direct applications only for participating colleges (default false). */
  participating?: boolean
  verification_status: VerificationStatus
  source_url?: string | null
  academic_year?: string | null
  // --- Discovery module (GET /api/colleges summary extras) ---
  /** Streams offered, e.g. ['engineering', 'management'] (list payload);
   *  detail payloads may send a single string — normalize via streamList(). */
  stream?: string[] | string | null
  ugc_recognized?: boolean | null
  aicte_approved?: boolean | null
  /** Human-readable verification label from the API (falls back to status mapping). */
  verification_label?: string | null
  source_name?: string | null
  popular_courses?: string[]
  /** Lowest annual fee — only display when starting_fee_verified is true. */
  starting_fee?: number | null
  starting_fee_verified?: boolean
}

/** Streams used by the discovery filter + cards (values sent to the API). */
export const COLLEGE_STREAMS: { value: string; label: string }[] = [
  { value: 'engineering', label: 'Engineering' },
  { value: 'medical', label: 'Medical' },
  { value: 'management', label: 'Management' },
  { value: 'law', label: 'Law' },
  { value: 'arts', label: 'Arts' },
  { value: 'science', label: 'Science' },
  { value: 'commerce', label: 'Commerce' },
  { value: 'computer_science', label: 'Computer Science' },
  { value: 'pharmacy', label: 'Pharmacy' },
  { value: 'architecture', label: 'Architecture' },
  { value: 'design', label: 'Design' },
  { value: 'agriculture', label: 'Agriculture' },
  { value: 'education', label: 'Education' },
]

/** Normalize a summary/detail `stream` value to a string array. */
export function streamList(stream: string[] | string | null | undefined): string[] {
  if (!stream) return []
  return (Array.isArray(stream) ? stream : [stream]).filter(Boolean)
}

export function streamLabel(stream: string): string {
  const known = COLLEGE_STREAMS.find((s) => s.value === stream.toLowerCase())
  if (known) return known.label
  return stream.replace(/[_-]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())
}

export interface CollegeCourse {
  id: string
  course_id: string
  course_name: string
  category?: string | null
  degree?: string | null
  specialization_name?: string | null
  fees_annual?: number | null
  intake?: number | null
  duration_years?: number | null
  eligibility?: string | null
  verification_status: VerificationStatus
}

export interface CourseFee {
  id: string
  course_id: string
  course_name?: string | null
  tuition_annual?: number | null
  hostel_annual?: number | null
  mess_annual?: number | null
  exam_fee?: number | null
  transport_annual?: number | null
  other_charges?: number | null
  academic_year?: string | null
  verification_status: VerificationStatus
}

export interface PlacementReport {
  id: string
  academic_year?: string | null
  placement_percentage?: number | null
  highest_package_lpa?: number | null
  average_package_lpa?: number | null
  median_package_lpa?: number | null
  verification_status: VerificationStatus
}

export interface Recruiter {
  id: string
  name: string
  sector?: string | null
}

export interface Review {
  id: string
  user_id?: string | null
  rating: number
  category?: string | null
  title?: string | null
  body?: string | null
  academic_year?: string | null
  verification_status: VerificationStatus
  created_at?: string
  // Phase 2 (supabase/migrations/003_networking.sql): per-category ratings
  // (null = not rated) + verified enrolment + helpful-vote count.
  rating_academics?: number | null
  rating_faculty?: number | null
  rating_placements?: number | null
  rating_hostel?: number | null
  rating_mess?: number | null
  rating_infrastructure?: number | null
  rating_campus?: number | null
  rating_student_life?: number | null
  rating_administration?: number | null
  verified_enrolment?: boolean
  helpful_count?: number
  helpful_by_me?: boolean
  author?: PublicProfile | null
}

export interface CollegeDetail extends CollegeSummary {
  address?: string | null
  email?: string | null
  phone?: string | null
  courses: CollegeCourse[]
  fees: CourseFee[]
  placements: PlacementReport[]
  recruiters: Recruiter[]
  reviews: Review[]
}

// --- Discovery module: GET /api/compare extras (all optional/defensive —
// older payloads without these fields still render the existing rows). ---

export interface CompareFacility {
  id?: string
  name?: string | null
  category?: string | null
  description?: string | null
  available?: boolean | null
  verification_status?: VerificationStatus
}

export interface CompareLink {
  id?: string
  label?: string | null
  title?: string | null
  url?: string | null
  link_type?: string | null
  type?: string | null
}

export interface CompareRanking {
  id?: string
  body?: string | null
  source?: string | null
  name?: string | null
  category?: string | null
  rank?: number | null
  year?: number | string | null
  academic_year?: string | null
  verification_status?: VerificationStatus
}

export interface CompareAccreditation {
  id?: string
  body?: string | null
  name?: string | null
  grade?: string | null
  status?: string | null
  valid_until?: string | null
  verification_status?: VerificationStatus
}

export interface CompareAdmissionInfo {
  id?: string
  course_name?: string | null
  eligibility?: string | null
  entrance_exam?: string | null
  exam_name?: string | null
  admission_process?: string | null
  process?: string | null
  application_deadline?: string | null
  deadline?: string | null
  scholarships?: string | null
  scholarship_info?: string | null
  verification_status?: VerificationStatus
}

export interface CompareScholarship {
  id?: string
  name?: string | null
  provider?: string | null
  benefits?: string | null
  eligibility?: string | null
  verification_status?: VerificationStatus
}

/** One college in GET /api/compare: detail fields + discovery extras. */
export interface CompareCollege extends CollegeDetail {
  facilities?: (CompareFacility | string)[]
  links?: CompareLink[] | Record<string, string | null | undefined>
  rankings?: CompareRanking[]
  accreditations?: CompareAccreditation[]
  college_fees?: CourseFee[]
  placement_rows?: PlacementReport[]
  admission_info?: CompareAdmissionInfo | CompareAdmissionInfo[] | null
  scholarships?: (CompareScholarship | string)[]
}

export interface Course {
  id: string
  name: string
  category: string
  degree?: string | null
  duration_years?: number | null
  description?: string | null
  eligibility?: string | null
  entrance_exams?: string[]
  specializations?: { id: string; name: string; description?: string | null }[]
}

export interface ExamDate {
  id: string
  event_name: string
  event_date: string
  description?: string | null
}

export interface Exam {
  id: string
  name: string
  slug: string
  conducting_body?: string | null
  description?: string | null
  eligibility?: string | null
  exam_pattern?: string | null
  website?: string | null
  verification_status: VerificationStatus
  dates?: ExamDate[]
}

export interface Scholarship {
  id: string
  name: string
  provider?: string | null
  category?: string | null
  benefits?: string | null
  eligibility?: string | null
  deadline?: string | null
  official_link?: string | null
  verification_status: VerificationStatus
}

export interface SavedComparison {
  id: string
  name: string
  college_ids: string[]
  created_at?: string
}

export interface Paginated<T> {
  data: T[]
  total: number
  page: number
  totalPages: number
}

export interface ApiError {
  error: string
}

// ---------------------------------------------------------------------------
// Phase 2 — student networking (see supabase/migrations/003_networking.sql
// and backend/src/routes/{students,profile,verification,connections,
// conversations,posts,reviews}.ts). Public profiles never carry email/phone.
// ---------------------------------------------------------------------------

/**
 * The single public profile shape every Phase 2 endpoint returns
 * (backend lib/mappers.ts: mapPublicProfile / mapAlumniProfile).
 * Alumni rows have no full_name / course / branch / avatar, so those are
 * null for alumni; current_position / company are null for students.
 */
export type MemberType = 'current_student' | 'aspiring_student' | 'passed_out' | 'alumni'

/** Viewer-relative mutual connections (signed-in viewers only). */
export interface MutualConnections {
  count: number
  people: PublicProfile[]
}

export interface PublicProfile {
  user_id: string
  full_name: string | null
  member_type: MemberType
  college_id: string | null
  college_name: string | null
  target_college_id: string | null
  target_college_name: string | null
  target_exam: string | null
  expected_admission_year?: number | null
  course: string | null
  branch: string | null
  academic_year: number | null
  graduation_year: number | null
  bio: string | null
  /** 026 LinkedIn-style rich profile (all optional). */
  headline?: string | null
  about?: string | null
  cover_url?: string | null
  skills: string[]
  interests: string[]
  achievements: string | null
  avatar_url: string | null
  verified: boolean
  current_position: string | null
  company: string | null
  /** Present on Discover / follow-list rows for signed-in viewers. */
  mutual_connections?: MutualConnections
}

export type StudentProfile = PublicProfile
export type AlumniProfile = PublicProfile

/** The caller's own profile row (GET /api/profile/me): public fields plus owner-only fields. */
export interface MyProfile extends PublicProfile {
  id: string
  is_public: boolean
  created_at?: string
  updated_at?: string
}

export interface ProfileUpdateInput {
  full_name: string
  college_id?: string | null
  course?: string | null
  branch?: string | null
  academic_year?: number | null
  graduation_year?: number | null
  bio?: string | null
  headline?: string | null
  about?: string | null
  cover_url?: string | null
  skills?: string[]
  interests?: string[]
  achievements?: string | null
  avatar_url?: string | null
  is_public?: boolean
  member_type?: 'current_student' | 'aspiring_student' | 'passed_out'
  target_college_id?: string | null
  target_exam?: string | null
  expected_admission_year?: number | null
  current_position?: string | null
  company?: string | null
}

export type StudentVerificationStatus = 'pending' | 'approved' | 'rejected' | 'none'

export interface StudentVerification {
  id?: string
  user_id?: string
  college_id?: string | null
  document_url?: string | null
  status: StudentVerificationStatus
  reviewed_by?: string | null
  created_at?: string
  updated_at?: string
}

export type ConnectionStatus = 'pending' | 'accepted' | 'rejected' | 'blocked' | 'withdrawn' | 'removed'

/** 026: real endorsement rows grouped by skill (connections only). */
export interface SkillEndorsement {
  skill: string
  count: number
  endorsed_by_me: boolean
  endorsers: PublicProfile[]
}

/** 026: People-you-may-know card with real, computed reasons. */
export interface SuggestedMember extends PublicProfile {
  suggestion_reasons: string[]
}

export type ConnectionPairState =
  | 'none'
  | 'outgoing'
  | 'incoming'
  | 'accepted'
  | 'blocked_by_me'
  | 'unavailable'
  | 'self'

export interface Connection {
  id: string
  requester_id: string
  addressee_id: string
  status: ConnectionStatus
  /** Optional personal note sent with the request (026). */
  note?: string | null
  created_at?: string
  updated_at?: string
  other_user_id: string
  other_profile: PublicProfile
  mutual_connections?: MutualConnections
}

export interface ConnectionCounts {
  incoming: number
  outgoing: number
  accepted: number
}

/** GET /api/connections?status=pending — requests split by direction. */
export interface PendingConnections {
  incoming: Connection[]
  outgoing: Connection[]
  counts?: ConnectionCounts
  connection_count?: number
}

export type ConnectionsResponse =
  | PendingConnections
  | { data: Connection[]; counts?: ConnectionCounts; connection_count?: number }

export type MessageMediaType = 'image' | 'video'

/**
 * A participant's role inside one conversation, derived by the backend
 * from the actual Student Connect request/consultation (never from the
 * profile member_type, which defaults to 'current_student'). Null for
 * direct chats with no mentor/aspiring-student relationship.
 */
export type ConversationRole = 'mentor' | 'aspiring_student' | null

export interface Message {
  id: string
  conversation_id: string
  sender_id: string
  /** Caption/text; null for a media-only message. */
  body: string | null
  media_type?: MessageMediaType | null
  media_path?: string | null
  media_mime?: string | null
  media_size_bytes?: number | null
  media_duration_seconds?: number | null
  /**
   * Short-lived signed URL (1h) enriched by the backend on GET.
   * Absent on Realtime INSERT/UPDATE payloads (only media_path is in
   * the row) — fetch it via GET .../messages/:id/media-url then.
   */
  media_url?: string | null
  /** Set when the receiver's client received the message (020). */
  delivered_at?: string | null
  read_at?: string | null
  created_at?: string
}

export interface Conversation {
  id: string
  created_at?: string
  updated_at?: string
  /** direct | student_connect_free | student_connect_premium (017). */
  kind?: string
  participant_ids: string[]
  other_participant: PublicProfile | null
  /** Role of the other participant in THIS conversation (see above). */
  other_role?: ConversationRole
  /** Role of the caller in THIS conversation. */
  my_role?: ConversationRole
  last_message: Message | null
  unread_count: number
}

export interface CommunityPost {
  id: string
  author_id: string
  college_id: string | null
  course_tag: string | null
  /** Audit/redesign: discussion | project | question | announcement (default discussion). */
  post_type?: 'discussion' | 'project' | 'question' | 'announcement'
  body: string
  media_url: string | null
  created_at?: string
  updated_at?: string
  author: PublicProfile
  like_count: number
  comment_count: number
  liked_by_me?: boolean
  bookmarked_by_me?: boolean
  /** 026: public | connections-only visibility. */
  visibility?: 'public' | 'connections'
  /** 026 repost: root original id + embedded original + real counts. */
  shared_post_id?: string | null
  shared_post?: CommunityPost | null
  share_count?: number
  shared_by_me?: boolean
}

export interface Comment {
  id: string
  post_id: string
  author_id: string
  parent_comment_id: string | null
  body: string
  created_at?: string
  updated_at?: string
  author: PublicProfile
  replies: Comment[]
}

export interface ReviewAverages {
  overall: number | null
  academics: number | null
  faculty: number | null
  placements: number | null
  hostel: number | null
  mess: number | null
  infrastructure: number | null
  campus: number | null
  student_life: number | null
  administration: number | null
}

export interface CollegeReviewsResponse {
  data: Review[]
  averages: ReviewAverages
  total: number
  page: number
  totalPages: number
}

export type UserRole = 'student' | 'current_student' | 'alumni' | 'parent'

export const USER_ROLES: { value: UserRole; label: string }[] = [
  { value: 'student', label: 'Aspiring student' },
  { value: 'current_student', label: 'Current student' },
  { value: 'alumni', label: 'Passed out' },
  { value: 'parent', label: 'Parent' },
]

/** Indian states used by the Explore filter + Home browse-by-state. */
export const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh',
  'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand',
  'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan',
  'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh',
  'Uttarakhand', 'West Bengal',
]

export const COURSE_CATEGORIES = [
  'Engineering', 'Medical', 'Management', 'Computer Science', 'Commerce',
  'Arts', 'Science', 'Law', 'Design', 'Agriculture', 'Pharmacy',
  'Architecture', 'Education', 'Diploma', 'Postgraduate', 'Doctoral',
]
