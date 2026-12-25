/**
 * Row mappers: Supabase returns embedded relations as nested objects
 * (e.g. college_courses rows carry `courses` and `specializations`);
 * the frontend types (CollegeCourse / CourseFee / CollegeSummary) expect
 * flat shapes. These mappers are the single place that flattens them,
 * so the API contract stays stable for every consumer.
 */

type Row = Record<string, unknown>;

function asObject(v: unknown): Row | null {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Row;
  if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'object') return v[0] as Row;
  return null;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function asNumber(v: unknown): number | null {
  return typeof v === 'number' ? v : null;
}

function asBoolean(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

/** college_courses row (+ embedded courses / specializations) -> flat CollegeCourse. */
export function mapCollegeCourse(row: Row): Row {
  const course = asObject(row.courses);
  const spec = asObject(row.specializations);
  return {
    id: row.id,
    course_id: row.course_id,
    course_name: course ? asString(course.name) : null,
    category: course ? asString(course.category) : null,
    degree: course ? asString(course.degree) : null,
    specialization_name: spec ? asString(spec.name) : null,
    fees_annual: asNumber(row.fees_annual),
    intake: asNumber(row.intake),
    duration_years: asNumber(row.duration_years),
    eligibility: asString(row.eligibility),
    verification_status: row.verification_status ?? 'pending_verification',
  };
}

/** course_fees row (+ embedded courses) -> flat CourseFee. */
export function mapCourseFee(row: Row): Row {
  const course = asObject(row.courses);
  return {
    id: row.id,
    course_id: row.course_id,
    course_name: course ? asString(course.name) : null,
    tuition_annual: asNumber(row.tuition_annual),
    hostel_annual: asNumber(row.hostel_annual),
    mess_annual: asNumber(row.mess_annual),
    exam_fee: asNumber(row.exam_fee),
    transport_annual: asNumber(row.transport_annual),
    other_charges: asNumber(row.other_charges),
    academic_year: asString(row.academic_year),
    verification_status: row.verification_status ?? 'pending_verification',
  };
}

/** saved_colleges row (+ embedded colleges) -> flat CollegeSummary. */
export function mapSavedCollege(row: Row): Row | null {
  const college = asObject(row.colleges);
  if (!college) return null;
  return {
    id: college.id,
    name: college.name,
    slug: college.slug,
    type: college.type,
    state: college.state,
    city: college.city,
    district: asString(college.district),
    website: asString(college.website),
    established_year: asNumber(college.established_year),
    affiliation: asString(college.affiliation),
    nirf_rank: asNumber(college.nirf_rank),
    naac_grade: asString(college.naac_grade),
    description: asString(college.description),
    logo_url: asString(college.logo_url),
    cover_url: asString(college.cover_url),
    hostel_available: asBoolean(college.hostel_available) ?? false,
    verification_status: college.verification_status ?? 'pending_verification',
    source_url: asString(college.source_url),
    academic_year: asString(college.academic_year),
  };
}

// ---------------------------------------------------------------------------
// Phase 2 — networking mappers
// ---------------------------------------------------------------------------

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * The single public profile shape every Phase 2 endpoint returns: only
 * public fields, never email / phone (those columns do not even exist on
 * the profile tables). Alumni rows have no full_name / course / branch,
 * so those fields are null for alumni; avatar_url exists on alumni rows
 * since 011_audit_redesign.sql.
 */
function emptyPublicProfile(userId: string): Row {
  return {
    user_id: userId,
    full_name: null,
    // 019/022: 'current_student' | 'aspiring_student' | 'passed_out' on student rows,
    // 'alumni' for alumni rows. Default keeps pre-019 rows meaning
    // what they always meant.
    member_type: 'current_student',
    college_id: null,
    college_name: null,
    target_college_id: null,
    target_college_name: null,
    target_exam: null,
    expected_admission_year: null,
    course: null,
    branch: null,
    academic_year: null,
    graduation_year: null,
    bio: null,
    headline: null,
    about: null,
    cover_url: null,
    skills: [],
    interests: [],
    achievements: null,
    avatar_url: null,
    verified: false,
    current_position: null,
    company: null,
  };
}

/** student_profiles row -> public profile, or null when absent / not public. */
export function mapPublicProfile(
  row: Row | null | undefined,
  collegeName?: string | null,
  targetCollegeName?: string | null,
): Row | null {
  if (!row || row.is_public === false) return null;
  return {
    ...emptyPublicProfile(asString(row.user_id) ?? ''),
    user_id: row.user_id,
    full_name: asString(row.full_name),
    member_type:
      row.member_type === 'aspiring_student' || row.member_type === 'passed_out'
        ? row.member_type
        : 'current_student',
    // Approval workflow: callers resolve collegeName through
    // getCollegeNames (published-only), so a missing name means the
    // college is unpublished (or gone) — hide its id too, not just
    // its name, so public profiles cannot be used to probe for
    // pending/rejected/suspended colleges.
    college_id: collegeName ? asString(row.college_id) : null,
    college_name: collegeName ?? null,
    // Same published-only rule for an aspiring student's target college.
    target_college_id: targetCollegeName ? asString(row.target_college_id) : null,
    target_college_name: targetCollegeName ?? null,
    target_exam: asString(row.target_exam),
    expected_admission_year: asNumber(row.expected_admission_year),
    course: asString(row.course),
    branch: asString(row.branch),
    academic_year: asNumber(row.academic_year),
    graduation_year: asNumber(row.graduation_year),
    bio: asString(row.bio),
    headline: asString(row.headline),
    about: asString(row.about),
    cover_url: asString(row.cover_url),
    skills: row.member_type === 'aspiring_student' ? [] : asStringArray(row.skills),
    interests: asStringArray(row.interests),
    achievements: row.member_type === 'aspiring_student' ? null : asString(row.achievements),
    avatar_url: asString(row.avatar_url),
    verified: row.verified === true,
    current_position: asString(row.current_position),
    company: asString(row.company),
  };
}

/** alumni_profiles row -> the same public profile shape. */
export function mapAlumniProfile(row: Row | null | undefined, collegeName?: string | null): Row | null {
  if (!row) return null;
  return {
    ...emptyPublicProfile(asString(row.user_id) ?? ''),
    user_id: row.user_id,
    member_type: 'alumni',
    // See mapPublicProfile: unpublished college -> no id either.
    college_id: collegeName ? asString(row.college_id) : null,
    college_name: collegeName ?? null,
    graduation_year: asNumber(row.graduation_year),
    bio: asString(row.bio),
    headline: asString(row.headline),
    about: asString(row.about),
    cover_url: asString(row.cover_url),
    avatar_url: asString(row.avatar_url),
    verified: row.verified === true,
    current_position: asString(row.current_position),
    company: asString(row.company),
  };
}

/** Public profile stub for a user with no profile row at all. */
export function mapUnknownProfile(userId: string): Row {
  return emptyPublicProfile(userId);
}

const REVIEW_CATEGORY_COLUMNS: Array<[string, string]> = [
  ['academics', 'rating_academics'],
  ['faculty', 'rating_faculty'],
  ['placements', 'rating_placements'],
  ['hostel', 'rating_hostel'],
  ['mess', 'rating_mess'],
  ['infrastructure', 'rating_infrastructure'],
  ['campus', 'rating_campus'],
  ['student_life', 'rating_student_life'],
  ['administration', 'rating_administration'],
];

function average(values: unknown[]): number | null {
  const nums = values.filter((v): v is number => typeof v === 'number');
  if (nums.length === 0) return null;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10;
}

/**
 * Review averages computed from REAL rows only. `overall` averages
 * `rating`; each category averages its `rating_*` column over rows that
 * rated it. Every field is null when no rows rate it (including when
 * there are no reviews at all). Rounded to 1 decimal.
 */
export function computeReviewAverages(rows: Row[]): Row {
  const out: Row = { overall: average(rows.map((r) => r.rating)) };
  for (const [key, col] of REVIEW_CATEGORY_COLUMNS) {
    out[key] = average(rows.map((r) => r[col]));
  }
  return out;
}

/** community_posts row + author profile + counts -> feed post. */
export function mapPostWithMeta(
  row: Row,
  author: Row,
  likeCount: number,
  commentCount: number,
  likedByMe?: boolean,
  bookmarkedByMe?: boolean,
  share?: { share_count: number; shared_by_me?: boolean; shared_post?: Row | null },
): Row {
  const out: Row = {
    ...row,
    // Pre-026 rows have no visibility/shared_post_id: default them so the
    // client contract is stable before and after the migration.
    visibility: row.visibility === 'connections' ? 'connections' : 'public',
    shared_post_id: asString(row.shared_post_id),
    author,
    like_count: likeCount,
    comment_count: commentCount,
    share_count: share?.share_count ?? 0,
    shared_post: share?.shared_post ?? null,
  };
  if (likedByMe !== undefined) out.liked_by_me = likedByMe;
  if (bookmarkedByMe !== undefined) out.bookmarked_by_me = bookmarkedByMe;
  if (share?.shared_by_me !== undefined) out.shared_by_me = share.shared_by_me;
  return out;
}

/** comments row + author profile + nested replies -> comment. */
export function mapCommentWithAuthor(row: Row, author: Row, replies: Row[]): Row {
  return { ...row, author, replies };
}

/** reviews row + author profile + helpful count -> review. */
export function mapReviewWithMeta(row: Row, author: Row, helpfulCount: number): Row {
  return { ...row, author, helpful_count: helpfulCount };
}
