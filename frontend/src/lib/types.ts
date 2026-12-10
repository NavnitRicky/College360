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
  rating: number
  category?: string | null
  title?: string | null
  body?: string | null
  academic_year?: string | null
  verification_status: VerificationStatus
  created_at?: string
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
