// Shared dropdown option lists so users select instead of typing
// (free text caused inconsistent values like "Btech" vs "B.Tech").
// Every list is paired with an "Other" free-text fallback in the UI,
// and the backend still accepts any string, so saved values survive.

export const COURSE_OPTIONS = [
  'B.Tech', 'B.E.', 'M.Tech', 'B.Sc', 'M.Sc', 'BCA', 'MCA', 'BBA', 'MBA',
  'B.Com', 'M.Com', 'MBBS', 'BDS', 'B.Pharm', 'BA', 'MA', 'B.Arch',
  'B.Des', 'PhD', 'Diploma',
]

export const BRANCH_OPTIONS = [
  'Computer Science & Engineering', 'Information Technology',
  'Electronics & Communication', 'Electrical & Electronics',
  'Mechanical Engineering', 'Civil Engineering', 'Chemical Engineering',
  'Biotechnology', 'Artificial Intelligence & ML', 'Data Science',
  'Aerospace Engineering', 'Automobile Engineering',
]

export const EXAM_OPTIONS = [
  'JEE Main', 'JEE Advanced', 'NEET', 'CUET', 'GATE', 'CAT', 'CLAT',
  'BITSAT', 'VITEEE', 'SRMJEEE', 'KCET', 'MHT CET', 'WBJEE', 'EAPCET',
  'NDA', 'UPSC', 'SSC', 'Board Exams',
]

export const CATEGORY_OPTIONS = ['General', 'OBC', 'SC', 'ST', 'EWS', 'PwD']

export const STATE_OPTIONS = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh',
  'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand',
  'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan',
  'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh',
  'Uttarakhand', 'West Bengal', 'Jammu & Kashmir', 'Puducherry',
]

export const LANGUAGE_OPTIONS = [
  'English', 'Hindi', 'Telugu', 'Tamil', 'Kannada', 'Malayalam',
  'Marathi', 'Bengali', 'Gujarati', 'Punjabi', 'Odia', 'Assamese',
]

export const SPECIALIZATION_OPTIONS = [
  'AI & ML', 'Data Science', 'Web Development', 'App Development',
  'Cybersecurity', 'Cloud / DevOps', 'Placements', 'Hostel Life',
  'Coding Clubs', 'Research', 'Entrepreneurship', 'Higher Studies',
]

export const ACADEMIC_YEAR_OPTIONS = ['1', '2', '3', '4', '5', '6']

export const graduationYearOptions = (): string[] => {
  const now = new Date().getFullYear()
  return Array.from({ length: 16 }, (_, i) => String(now - 10 + i))
}
