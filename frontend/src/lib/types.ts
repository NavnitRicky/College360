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
  nirf_rank?: number | null
  naac_grade?: string | null
  description?: string | null
  logo_url?: string | null
  cover_url?: string | null
  hostel_available?: boolean
  /** Audit/redesign: direct applications only for participating colleges (default false). */
  participating?: boolean
  verification_status: VerificationStatus
  source_url?: string | null
  academic_year?: string | null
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
export interface PublicProfile {
  user_id: string
  full_name: string | null
  college_id: string | null
  college_name: string | null
  course: string | null
  branch: string | null
  academic_year: number | null
  graduation_year: number | null
  bio: string | null
  skills: string[]
  interests: string[]
  achievements: string | null
  avatar_url: string | null
  verified: boolean
  current_position: string | null
  company: string | null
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
  skills?: string[]
  interests?: string[]
  achievements?: string | null
  avatar_url?: string | null
  is_public?: boolean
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

export type ConnectionStatus = 'pending' | 'accepted' | 'rejected' | 'blocked'

export interface Connection {
  id: string
  requester_id: string
  addressee_id: string
  status: ConnectionStatus
  created_at?: string
  updated_at?: string
  other_user_id: string
  other_profile: PublicProfile
}

/** GET /api/connections?status=pending — requests split by direction. */
export interface PendingConnections {
  incoming: Connection[]
  outgoing: Connection[]
}

export type ConnectionsResponse = PendingConnections | { data: Connection[] }

export interface Message {
  id: string
  conversation_id: string
  sender_id: string
  body: string
  read_at?: string | null
  created_at?: string
}

export interface Conversation {
  id: string
  created_at?: string
  updated_at?: string
  participant_ids: string[]
  other_participant: PublicProfile | null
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
  { value: 'student', label: 'Student (aspirant)' },
  { value: 'current_student', label: 'Current student' },
  { value: 'alumni', label: 'Alumni' },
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
