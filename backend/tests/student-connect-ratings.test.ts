/**
 * Premium rating gaps (migration 025): mentor sort/min_rating,
 * admin review hide/unhide with rating recompute, and the student's
 * 7-day review edit window + ownership. Ratings are premium-only;
 * unrated mentors are never given a fake rating and sort last by rating.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FakeSupabase } from './fake-supabase';
import {
  bootTestApp,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  type TestServer,
} from './test-helpers';

const ADMIN = 'c0000000-0000-4000-8000-0000000000a1';
const STUDENT1 = 'c0000000-0000-4000-8000-0000000000c1';
const STUDENT2 = 'c0000000-0000-4000-8000-0000000000c2';
const PUB = 'c0000000-0000-4000-8000-000000000101';
// Mentors: A 4.5x10 available, B 5x1 busy, C unrated available,
// D 4.9x2 offline, F dedicated edit/moderation mentor (avg 3, 2 reviews).
const MA = 'c0000000-0000-4000-8000-000000000201';
const MB = 'c0000000-0000-4000-8000-000000000202';
const MC = 'c0000000-0000-4000-8000-000000000203';
const MD = 'c0000000-0000-4000-8000-000000000204';
const MF = 'c0000000-0000-4000-8000-000000000206';
const MENTOR_F_USER = 'c0000000-0000-4000-8000-0000000000b6';
const CONS1 = 'c0000000-0000-4000-8000-000000000301';
const CONS2 = 'c0000000-0000-4000-8000-000000000302';
const CONS3 = 'c0000000-0000-4000-8000-000000000303'; // completed, no review
const REV1 = 'c0000000-0000-4000-8000-000000000401';
const REV2 = 'c0000000-0000-4000-8000-000000000402';

const sc = (path: string): string => `/api/student-connect${path}`;
let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;

function mentorRow(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    user_id: `c0000000-0000-4000-8000-0000000000b${id.slice(-1)}`,
    college_id: PUB,
    full_name: `Mentor ${id.slice(-1)}`,
    email: 'mentor@example.com',
    course: 'B.Tech',
    branch: 'CSE',
    current_year: 3,
    graduation_year: 2027,
    expertise: ['Admissions'],
    languages: ['English'],
    availability_status: 'available',
    verification_status: 'approved',
    documents: [],
    rating_avg: 0,
    rating_count: 0,
    free_connect_enabled: true,
    premium_enabled: true,
    ...overrides,
  };
}

function consultationRow(id: string, userId: string): Record<string, unknown> {
  return {
    id,
    booking_code: `SC-TEST-${id.slice(-3)}`,
    user_id: userId,
    mentor_id: MF,
    college_id: PUB,
    category: 'campus_life',
    query: 'Campus life?',
    duration_model: 'thirty_min',
    duration_minutes: 30,
    price_paise: 49900,
    status: 'completed',
    completed_at: new Date().toISOString(),
    user_confirmed_at: new Date().toISOString(),
  };
}

before(async () => {
  process.env.SUPER_ADMIN_EMAILS = `${ADMIN}@example.com`;
  fake = newFake();
  fake.seed('colleges', [
    { id: PUB, name: 'Published College', slug: 'published', type: 'private', state: 'S', city: 'C1', status: 'published', participating: true },
  ]);
  fake.seed('student_profiles', [
    { user_id: STUDENT1, full_name: 'Student One', college_id: PUB, course: 'B.Tech', branch: 'ECE', academic_year: 1, is_public: true },
    { user_id: STUDENT2, full_name: 'Student Two', college_id: PUB, course: 'B.Tech', branch: 'ME', academic_year: 1, is_public: true },
  ]);
  fake.seed('student_connect_mentors', [
    mentorRow(MA, { full_name: 'Asha Rated', rating_avg: 4.5, rating_count: 10 }),
    mentorRow(MB, { full_name: 'Bina Top', rating_avg: 5, rating_count: 1, availability_status: 'busy' }),
    mentorRow(MC, { full_name: 'Charu New', rating_avg: 0, rating_count: 0 }),
    mentorRow(MD, { full_name: 'Dev High', rating_avg: 4.9, rating_count: 2, availability_status: 'offline' }),
    mentorRow(MF, { full_name: 'Farah Edit', user_id: MENTOR_F_USER, rating_avg: 3, rating_count: 2, availability_status: 'offline' }),
  ]);
  fake.seed('student_connect_consultations', [
    consultationRow(CONS1, STUDENT1),
    consultationRow(CONS2, STUDENT2),
    consultationRow(CONS3, STUDENT1),
  ]);
  const now = new Date().toISOString();
  fake.seed('student_connect_reviews', [
    { id: REV1, consultation_id: CONS1, mentor_id: MF, reviewer_id: STUDENT1, rating: 2, body: 'Okay', is_hidden: false, created_at: now },
    { id: REV2, consultation_id: CONS2, mentor_id: MF, reviewer_id: STUDENT2, rating: 4, body: 'Good', is_hidden: false, created_at: now },
  ]);
  const booted = await bootTestApp(fake);
  baseUrl = booted.baseUrl;
  server = booted.server;
});

after(async () => {
  delete process.env.SUPER_ADMIN_EMAILS;
  if (server) await closeServer(server);
});

const ids = (body: { data: Array<{ id: string }> }): string[] => body.data.map((m) => m.id);

test('sort=rating puts highest first and unrated last; sort=reviews by count; default availability', async () => {
  const byRating = await call(baseUrl, sc('/mentors/search?sort=rating&limit=50'));
  assert.equal(byRating.status, 200);
  assert.deepEqual(ids(byRating.body).slice(0, 4), [MB, MD, MA, MF]);
  assert.equal(ids(byRating.body).at(-1), MC, 'zero-review mentor last in rating sort');

  const byReviews = await call(baseUrl, sc('/mentors/search?sort=reviews&limit=50'));
  // Counts 10, then 2/2 tie broken by average (D 4.9 before F 3), then 1.
  assert.deepEqual(ids(byReviews.body).slice(0, 4), [MA, MD, MF, MB]);
  assert.equal(ids(byReviews.body).at(-1), MC);

  const byDefault = await call(baseUrl, sc('/mentors/search?limit=50'));
  // available (A 4.5 before C unrated) -> busy B -> offline (D 4.9 before F 3)
  assert.deepEqual(ids(byDefault.body), [MA, MC, MB, MD, MF]);

  const collegeList = await call(baseUrl, sc(`/colleges/${PUB}/mentors?sort=rating&limit=50`));
  assert.equal(collegeList.status, 200);
  assert.deepEqual(ids(collegeList.body).slice(0, 2), [MB, MD]);
  assert.equal(ids(collegeList.body).at(-1), MC);
});

test('min_rating filters to real ratings at/above it; invalid sort/min_rating rejected', async () => {
  const filtered = await call(baseUrl, sc('/mentors/search?min_rating=4.6&limit=50'));
  assert.equal(filtered.status, 200);
  assert.deepEqual(new Set(ids(filtered.body)), new Set([MB, MD]));

  const collegeFiltered = await call(baseUrl, sc(`/colleges/${PUB}/mentors?min_rating=4.5&limit=50`));
  assert.deepEqual(new Set(ids(collegeFiltered.body)), new Set([MA, MB, MD]));

  assert.equal((await call(baseUrl, sc('/mentors/search?min_rating=6'))).status, 400);
  assert.equal((await call(baseUrl, sc('/mentors/search?sort=newest'))).status, 400);
});

test('my consultations carry my_review with editable_until', async () => {
  const mine = await call(baseUrl, sc('/consultations/mine'), reqGet(STUDENT1));
  assert.equal(mine.status, 200);
  const withReview = mine.body.data.find((c: { id: string }) => c.id === CONS1);
  assert.equal(withReview.my_review.rating, 2);
  assert.ok(withReview.my_review.editable_until);
  const without = mine.body.data.find((c: { id: string }) => c.id === CONS3);
  assert.equal(without.my_review, null);
});

test('edit own review within 7 days recomputes average; ownership and missing review guarded', async () => {
  const edited = await call(
    baseUrl,
    sc(`/consultations/${CONS1}/review`),
    reqJson('PUT', { rating: 5, body: 'Actually great' }, STUDENT1),
  );
  assert.equal(edited.status, 200);
  assert.equal(edited.body.review.rating, 5);
  assert.equal(edited.body.mentor_rating_avg, 4.5, '(5+4)/2');
  assert.equal(edited.body.mentor_rating_count, 2, 'edit never creates a second review');

  // Someone else's booking: 404, no leak.
  const cross = await call(
    baseUrl,
    sc(`/consultations/${CONS1}/review`),
    reqJson('PATCH', { rating: 1 }, STUDENT2),
  );
  assert.equal(cross.status, 404);

  // Completed booking with no review yet: nothing to edit.
  const missing = await call(
    baseUrl,
    sc(`/consultations/${CONS3}/review`),
    reqJson('PUT', { rating: 5 }, STUDENT1),
  );
  assert.equal(missing.status, 404);
});

test('edit after the 7-day window is refused', async () => {
  const row = (fake.store['student_connect_reviews'] ?? []).find((r) => r.id === REV1);
  assert.ok(row);
  row.created_at = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
  const late = await call(
    baseUrl,
    sc(`/consultations/${CONS1}/review`),
    reqJson('PUT', { rating: 3 }, STUDENT1),
  );
  assert.equal(late.status, 409);
  assert.match(late.body.error, /7 days/);
  assert.equal(row.rating, 5, 'late edit did not change the review');
});

test('admin hide excludes review from rating + mentor list; unhide restores; non-admin blocked', async () => {
  assert.equal((await call(baseUrl, sc('/admin/reviews'), reqGet(STUDENT1))).status, 403);
  assert.equal(
    (await call(baseUrl, sc(`/admin/reviews/${REV2}/hide`), reqJson('POST', { reason: 'x' }, STUDENT1))).status,
    403,
  );

  const list = await call(baseUrl, sc('/admin/reviews?limit=50'), reqGet(ADMIN));
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 2);
  assert.equal(list.body.data[0].mentor_name, 'Farah Edit');

  const noReason = await call(baseUrl, sc(`/admin/reviews/${REV2}/hide`), reqJson('POST', {}, ADMIN));
  assert.equal(noReason.status, 400);

  const hidden = await call(
    baseUrl,
    sc(`/admin/reviews/${REV2}/hide`),
    reqJson('POST', { reason: 'Abusive language' }, ADMIN),
  );
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.review.is_hidden, true);
  assert.equal(hidden.body.review.hidden_reason, 'Abusive language');
  assert.equal(hidden.body.review.hidden_by, ADMIN);
  assert.ok(hidden.body.review.hidden_at);
  assert.equal(hidden.body.mentor_rating_avg, 5, 'only the visible 5-star review counts');
  assert.equal(hidden.body.mentor_rating_count, 1);

  const mentorReviews = await call(baseUrl, sc('/mentor/reviews'), reqGet(MENTOR_F_USER));
  assert.equal(mentorReviews.status, 200);
  assert.deepEqual(mentorReviews.body.data.map((r: { id: string }) => r.id), [REV1]);
  assert.equal(mentorReviews.body.rating_avg, 5);
  assert.equal(mentorReviews.body.rating_count, 1);

  const hiddenOnly = await call(baseUrl, sc('/admin/reviews?hidden=hidden'), reqGet(ADMIN));
  assert.deepEqual(hiddenOnly.body.data.map((r: { id: string }) => r.id), [REV2]);

  const unhidden = await call(
    baseUrl,
    sc(`/admin/reviews/${REV2}/unhide`),
    reqJson('POST', {}, ADMIN),
  );
  assert.equal(unhidden.status, 200);
  assert.equal(unhidden.body.review.is_hidden, false);
  assert.equal(unhidden.body.review.hidden_reason, null);
  assert.equal(unhidden.body.mentor_rating_avg, 4.5);
  assert.equal(unhidden.body.mentor_rating_count, 2);
});
