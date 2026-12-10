/** Unit tests for lib/mappers.ts — the flattening between Supabase's
 * nested embedded relations and the frontend's flat API shapes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeReviewAverages,
  mapAlumniProfile,
  mapCollegeCourse,
  mapCourseFee,
  mapPublicProfile,
  mapSavedCollege,
} from '../src/lib/mappers';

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

test('mapPublicProfile returns only public fields and hides private profiles', () => {
  const row = {
    user_id: 'u1',
    full_name: 'Aarav Sharma',
    college_id: 'c1',
    course: 'B.Tech Computer Science',
    branch: 'CSE',
    academic_year: 2,
    graduation_year: 2027,
    bio: 'Hi',
    skills: ['React'],
    interests: ['Music'],
    achievements: 'Topper',
    avatar_url: 'https://example.com/a.png',
    verified: true,
    is_public: true,
  };
  const out = mapPublicProfile(row, 'Test College');
  assert.equal(out?.full_name, 'Aarav Sharma');
  assert.equal(out?.college_name, 'Test College');
  assert.equal(out?.verified, true);
  assert.ok(!('email' in (out ?? {})));
  assert.equal(mapPublicProfile({ ...row, is_public: false }), null);
  assert.equal(mapPublicProfile(null), null);
});

test('mapAlumniProfile maps alumni rows into the same public shape', () => {
  const out = mapAlumniProfile(
    {
      user_id: 'u2',
      college_id: 'c1',
      graduation_year: 2024,
      current_position: 'Engineer',
      company: 'Acme',
      bio: 'Alumnus',
      verified: true,
    },
    'Test College',
  );
  assert.equal(out?.full_name, null);
  assert.equal(out?.current_position, 'Engineer');
  assert.equal(out?.company, 'Acme');
  assert.equal(out?.graduation_year, 2024);
  assert.equal(mapAlumniProfile(null), null);
});

test('computeReviewAverages uses real rows only and nulls unrated categories', () => {
  assert.deepEqual(computeReviewAverages([]), {
    overall: null, academics: null, faculty: null, placements: null, hostel: null,
    mess: null, infrastructure: null, campus: null, student_life: null, administration: null,
  });
  const out = computeReviewAverages([
    { rating: 5, rating_academics: 4, rating_placements: 5 },
    { rating: 3, rating_academics: 2, rating_placements: null },
    { rating: 4, rating_academics: null, rating_placements: null },
  ]);
  assert.equal(out.overall, 4);
  assert.equal(out.academics, 3);
  assert.equal(out.placements, 5);
  assert.equal(out.faculty, null);
});
