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
