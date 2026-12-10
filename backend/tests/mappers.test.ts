/** Unit tests for lib/mappers.ts — the flattening between Supabase's
 * nested embedded relations and the frontend's flat API shapes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapCollegeCourse, mapCourseFee, mapSavedCollege } from '../src/lib/mappers';

test('mapCollegeCourse flattens embedded courses + specializations', () => {
  const out = mapCollegeCourse({
    id: 'cc1',
    course_id: 'c1',
    courses: { name: 'B.Tech Computer Science', category: 'Engineering', degree: 'B.Tech' },
    specializations: { name: 'AI & ML' },
    fees_annual: 250000,
    intake: 120,
    duration_years: 4,
    eligibility: '10+2 with PCM',
    verification_status: 'demo',
  });
  assert.equal(out.course_name, 'B.Tech Computer Science');
  assert.equal(out.category, 'Engineering');
  assert.equal(out.degree, 'B.Tech');
  assert.equal(out.specialization_name, 'AI & ML');
  assert.equal(out.fees_annual, 250000);
  assert.equal(out.verification_status, 'demo');
});

test('mapCollegeCourse tolerates missing specialization and array embeds', () => {
  const out = mapCollegeCourse({
    id: 'cc2',
    course_id: 'c2',
    courses: [{ name: 'MBBS', category: 'Medical', degree: 'MBBS' }],
    specializations: null,
    fees_annual: null,
    intake: null,
    duration_years: null,
    eligibility: null,
    verification_status: 'pending_verification',
  });
  assert.equal(out.course_name, 'MBBS');
  assert.equal(out.specialization_name, null);
  assert.equal(out.fees_annual, null);
});

test('mapCourseFee flattens embedded course name', () => {
  const out = mapCourseFee({
    id: 'f1',
    course_id: 'c1',
    courses: { name: 'B.Tech Computer Science' },
    tuition_annual: 200000,
    hostel_annual: 50000,
    mess_annual: 30000,
    exam_fee: 2000,
    transport_annual: 10000,
    other_charges: 5000,
    academic_year: '2025-26',
    verification_status: 'demo',
  });
  assert.equal(out.course_name, 'B.Tech Computer Science');
  assert.equal(out.tuition_annual, 200000);
  assert.equal(out.academic_year, '2025-26');
});

test('mapSavedCollege flattens embedded college, drops rows without one', () => {
  const out = mapSavedCollege({
    user_id: 'u1',
    college_id: 'col1',
    colleges: {
      id: 'col1',
      name: 'Indian Institute of Technology Bombay',
      slug: 'iit-bombay',
      type: 'government',
      state: 'Maharashtra',
      city: 'Mumbai',
      established_year: 1958,
      nirf_rank: 3,
      hostel_available: true,
      verification_status: 'demo',
    },
  });
  assert.equal(out?.name, 'Indian Institute of Technology Bombay');
  assert.equal(out?.slug, 'iit-bombay');
  assert.equal(out?.nirf_rank, 3);
  assert.equal(mapSavedCollege({ user_id: 'u1', colleges: null }), null);
});
