/**
 * Networking discovery tests (migration 019): aspiring students in
 * Discover, member-type filter, mutual connections (follows + accepted
 * connections, public-only, blocked-pair suppression), public follow
 * counts, and profile save validation for the new fields.
 * Runs against the in-memory fake Supabase — no network, no secrets.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLLEGE2_ID,
  COLLEGE_ID,
  UNKNOWN_ID,
  USER_A,
  USER_B,
  USER_C,
  bootTestApp,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  seedBase,
  type TestServer,
} from './test-helpers';
import type { FakeSupabase } from './fake-supabase';

const USER_D = '44444444-4444-4444-8444-444444444444'; // aspiring student
const USER_E = '55555555-5555-4555-8555-555555555555'; // mutual via follow
const USER_F = '66666666-6666-4666-8666-666666666666'; // mutual via connection
const USER_G = '77777777-7777-4777-8777-777777777777'; // private — never a mutual

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;

test.before(async () => {
  fake = newFake();
  ({ baseUrl, server } = await bootTestApp(fake));
});

test.beforeEach(() => {
  fake.reset();
  seedBase(fake);
  fake.seed('student_profiles', [
    {
      user_id: USER_D, full_name: 'Diya Aspirant', college_id: null,
      member_type: 'aspiring_student', target_college_id: COLLEGE2_ID, target_exam: 'JEE Main',
      course: null, branch: null, academic_year: null, graduation_year: null,
      bio: 'Preparing for JEE', skills: ['Physics'], interests: ['Coding'], achievements: null,
      avatar_url: null, is_public: true, verified: false,
    },
    {
      user_id: USER_E, full_name: 'Esha Mutual', college_id: COLLEGE_ID,
      course: 'B.Tech', branch: 'ECE', academic_year: 2, graduation_year: 2027,
      bio: null, skills: [], interests: [], achievements: null,
      avatar_url: null, is_public: true, verified: false,
    },
    {
      user_id: USER_F, full_name: 'Farhan Friend', college_id: COLLEGE_ID,
      course: 'B.Tech', branch: 'ME', academic_year: 3, graduation_year: 2026,
      bio: null, skills: [], interests: [], achievements: null,
      avatar_url: null, is_public: true, verified: false,
    },
    {
      user_id: USER_G, full_name: 'Gita Private', college_id: COLLEGE_ID,
      course: 'B.Tech', branch: 'CE', academic_year: 1, graduation_year: 2028,
      bio: null, skills: [], interests: [], achievements: null,
      avatar_url: null, is_public: false, verified: false,
    },
  ]);
});

test.after(async () => {
  if (server) await closeServer(server);
});

test('aspiring students appear in Discover with target college/exam, filterable by member_type', async () => {
  let r = await call(baseUrl, '/api/students?member_type=aspiring_student');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  const diya = r.body.data[0];
  assert.equal(diya.full_name, 'Diya Aspirant');
  assert.equal(diya.member_type, 'aspiring_student');
  assert.equal(diya.college_id, null);
  assert.equal(diya.target_college_id, COLLEGE2_ID);
  assert.equal(diya.target_college_name, 'Second College');
  assert.equal(diya.target_exam, 'JEE Main');

  // Existing rows (no member_type in the seed) read as current students.
  r = await call(baseUrl, '/api/students?member_type=current_student');
  const names = (r.body.data as Array<{ full_name: string }>).map((p) => p.full_name);
  assert.ok(names.includes('Aarav Sharma'));
  assert.ok(!names.includes('Diya Aspirant'));

  // Search matches the target exam too.
  r = await call(baseUrl, '/api/students?q=JEE');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].full_name, 'Diya Aspirant');

  r = await call(baseUrl, '/api/students?member_type=bogus');
  assert.equal(r.status, 400);
});

test('student detail carries public follow counts and aspiring fields', async () => {
  fake.seed('student_follows', [
    { id: 'f1', follower_id: USER_A, following_id: USER_D },
    { id: 'f2', follower_id: USER_B, following_id: USER_D },
    { id: 'f3', follower_id: USER_D, following_id: USER_A },
  ]);
  const r = await call(baseUrl, `/api/students/${USER_D}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.profile.member_type, 'aspiring_student');
  assert.equal(r.body.profile.target_exam, 'JEE Main');
  assert.equal(r.body.followers_count, 2);
  assert.equal(r.body.following_count, 1);
  // Logged out: no viewer-relative mutuals.
  assert.equal(r.body.mutual_connections, null);
});

test('mutual connections: follows + accepted connections union, private excluded', async () => {
  // Viewer A and target B both follow E; both accepted-connected to F;
  // both follow private G (must not count); A follows B directly.
  fake.seed('student_follows', [
    { id: 'f1', follower_id: USER_A, following_id: USER_E },
    { id: 'f2', follower_id: USER_B, following_id: USER_E },
    { id: 'f3', follower_id: USER_A, following_id: USER_G },
    { id: 'f4', follower_id: USER_B, following_id: USER_G },
    { id: 'f5', follower_id: USER_A, following_id: USER_B },
    // E is also an accepted connection of both — still counts once.
    { id: 'f6', follower_id: USER_E, following_id: USER_A },
  ]);
  fake.seed('student_connections', [
    { id: 'c1', requester_id: USER_A, addressee_id: USER_F, status: 'accepted' },
    { id: 'c2', requester_id: USER_F, addressee_id: USER_B, status: 'accepted' },
    { id: 'c3', requester_id: USER_A, addressee_id: USER_E, status: 'accepted' },
    { id: 'c4', requester_id: USER_E, addressee_id: USER_B, status: 'pending' },
  ]);

  const r = await call(baseUrl, `/api/students/${USER_B}`, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.mutual_connections.count, 2);
  const names = (r.body.mutual_connections.people as Array<{ full_name: string }>).map((p) => p.full_name);
  assert.deepEqual(names.sort(), ['Esha Mutual', 'Farhan Friend']);
  for (const p of r.body.mutual_connections.people as Record<string, unknown>[]) {
    assert.ok(!('email' in p) && !('phone' in p));
  }

  // Discover cards carry the same mutuals for the signed-in viewer,
  // and none for the viewer's own card.
  const list = await call(baseUrl, '/api/students?limit=50', reqGet(USER_A));
  const byName = new Map(
    (list.body.data as Array<Record<string, unknown>>).map((p) => [p.full_name as string, p]),
  );
  const bina = byName.get('Bina Patel') as { mutual_connections: { count: number } };
  assert.equal(bina.mutual_connections.count, 2);
  const aarav = byName.get('Aarav Sharma') as Record<string, unknown>;
  assert.ok(!('mutual_connections' in aarav));
});

test('mutual connections: blocked pair reports none', async () => {
  fake.seed('student_follows', [
    { id: 'f1', follower_id: USER_A, following_id: USER_E },
    { id: 'f2', follower_id: USER_B, following_id: USER_E },
  ]);
  fake.seed('student_connections', [
    { id: 'c1', requester_id: USER_A, addressee_id: USER_B, status: 'blocked' },
  ]);
  // 026: a blocked pair cannot view each other's profile at all (404),
  // which is stronger than the old "no mutuals" behaviour.
  const r = await call(baseUrl, `/api/students/${USER_B}`, reqGet(USER_A));
  assert.equal(r.status, 404);
});

test('followers/following lists carry mutuals for a signed-in viewer', async () => {
  fake.seed('student_follows', [
    { id: 'f1', follower_id: USER_B, following_id: USER_A },
    { id: 'f2', follower_id: USER_A, following_id: USER_E },
    { id: 'f3', follower_id: USER_B, following_id: USER_E },
  ]);
  const r = await call(baseUrl, `/api/students/${USER_A}/followers`, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].full_name, 'Bina Patel');
  assert.equal(r.body.data[0].mutual_connections.count, 1);
  assert.equal(r.body.data[0].mutual_connections.people[0].full_name, 'Esha Mutual');
});

test('PUT /api/profile/me saves aspiring fields, clears skills, validates targets', async () => {
  let r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson('PUT', {
      full_name: 'Diya Aspirant',
      member_type: 'aspiring_student',
      target_college_id: COLLEGE_ID,
      target_exam: 'NEET',
      skills: ['Physics', 'physics', ' Chemistry '],
      interests: ['Coding', 'coding'],
    }, USER_D),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.member_type, 'aspiring_student');
  assert.equal(r.body.target_exam, 'NEET');
  assert.deepEqual(r.body.skills, []); // aspiring: skills not asked, cleared server-side
  assert.deepEqual(r.body.interests, ['Coding']);

  r = await call(baseUrl, '/api/profile/me', reqGet(USER_D));
  assert.equal(r.body.target_college_name, 'Test College');

  // Unknown / unpublished target college: 404, same as college_id.
  r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson('PUT', { full_name: 'Diya Aspirant', target_college_id: UNKNOWN_ID }, USER_D),
  );
  assert.equal(r.status, 404);

  // Invalid member_type and over-long target_exam: 400.
  r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson('PUT', { full_name: 'Diya', member_type: 'admin' }, USER_D),
  );
  assert.equal(r.status, 400);
  r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson('PUT', { full_name: 'Diya', target_exam: 'x'.repeat(101) }, USER_D),
  );
  assert.equal(r.status, 400);
  // Skill limits still enforced (max 20).
  r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson('PUT', { full_name: 'Diya', skills: Array.from({ length: 21 }, (_, i) => `s${i}`) }, USER_D),
  );
  assert.equal(r.status, 400);
});

test('passed-out members appear in Discover with their college, filterable (022)', async () => {
  fake.seed('student_profiles', [
    {
      user_id: '88888888-8888-4888-8888-888888888888', full_name: 'Hari Graduate',
      college_id: COLLEGE_ID, member_type: 'passed_out',
      target_college_id: null, target_exam: null,
      course: 'B.Tech', branch: 'CSE', academic_year: null, graduation_year: 2022,
      bio: null, skills: [], interests: [], achievements: null,
      avatar_url: null, is_public: true, verified: false,
    },
  ]);
  let r = await call(baseUrl, '/api/students?member_type=passed_out');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].member_type, 'passed_out');
  assert.equal(r.body.data[0].college_id, COLLEGE_ID);
  assert.equal(r.body.data[0].target_college_id, null);

  // Not mixed into the current-student filter.
  r = await call(baseUrl, '/api/students?member_type=current_student');
  const names = (r.body.data as Array<{ full_name: string }>).map((p) => p.full_name);
  assert.ok(!names.includes('Hari Graduate'));

  // Profile save accepts passed_out.
  r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson('PUT', { full_name: 'Hari Graduate', member_type: 'passed_out', college_id: COLLEGE_ID }, '88888888-8888-4888-8888-888888888888'),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.member_type, 'passed_out');
});

const USER_H = '88888888-8888-4888-8888-888888888888'; // passed out

test('aspiring and passed-out users cannot request enrolment verification', async () => {
  fake.seed('student_profiles', [
    {
      user_id: USER_H, full_name: 'Hari Passedout', college_id: COLLEGE_ID,
      member_type: 'passed_out', course: 'B.Tech', branch: 'CSE',
      academic_year: null, graduation_year: 2024, bio: null, skills: [],
      interests: [], achievements: null, avatar_url: null, is_public: true, verified: false,
    },
  ]);
  // USER_D is aspiring (seeded in beforeEach).
  let r = await call(baseUrl, '/api/verification', reqJson('POST', { college_id: COLLEGE2_ID }, USER_D));
  assert.equal(r.status, 403);
  r = await call(baseUrl, '/api/verification', reqJson('POST', { college_id: COLLEGE_ID }, USER_H));
  assert.equal(r.status, 403);
  // Current student (USER_A, no explicit member_type) still can.
  r = await call(baseUrl, '/api/verification', reqJson('POST', { college_id: COLLEGE_ID }, USER_A));
  assert.equal(r.status, 201);
});

test('profile completion reuses registration name/type, no re-entry needed', async () => {
  const NEW_USER = '99999999-9999-4999-8999-999999999999';
  fake.userMetadata[NEW_USER] = { full_name: 'Naya Aspirant', role: 'student' };
  // No full_name / member_type in body — both came from registration.
  let r = await call(baseUrl, '/api/profile/me', reqJson('PUT', {
    target_college_id: COLLEGE_ID, target_exam: 'JEE Main', course: 'B.Tech',
  }, NEW_USER));
  assert.equal(r.status, 200);
  assert.equal(r.body.full_name, 'Naya Aspirant');
  assert.equal(r.body.member_type, 'aspiring_student');
  assert.equal(r.body.college_id, null);

  // Passed-out registration role maps the same way.
  const GRAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  fake.userMetadata[GRAD] = { full_name: 'Purana Graduate', role: 'alumni' };
  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', {
    college_id: COLLEGE_ID, graduation_year: 2023,
  }, GRAD));
  assert.equal(r.status, 200);
  assert.equal(r.body.full_name, 'Purana Graduate');
  assert.equal(r.body.member_type, 'passed_out');

  // No name anywhere: honest 400, nothing invented.
  const ANON = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', { bio: 'hi' }, ANON));
  assert.equal(r.status, 400);
});
