/**
 * Phase 2 networking tests — students, own profile, verification,
 * connections. Runs against the in-memory fake Supabase (see
 * fake-supabase.ts): fake-token-<uuid> verifies as that user, so the
 * full auth + DB behaviour is exercised with no network and no secrets.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLLEGE2_ID,
  COLLEGE_ID,
  UNKNOWN_ID,
  UNKNOWN_USER,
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
});

test.after(async () => {
  if (server) await closeServer(server);
});

const PUBLIC_KEYS = new Set([
  'user_id', 'full_name', 'member_type', 'college_id', 'college_name',
  'target_college_id', 'target_college_name', 'target_exam', 'expected_admission_year', 'course', 'branch',
  'academic_year', 'graduation_year', 'bio', 'skills', 'interests',
  'achievements', 'avatar_url', 'verified', 'current_position', 'company',
  'headline', 'about', 'cover_url',
  'mutual_connections',
]);

test('protected networking routes return 401 without a token', async () => {
  const checks: Array<[string, RequestInit?]> = [
    ['/api/profile/me'],
    ['/api/verification/me'],
    ['/api/connections'],
    ['/api/conversations'],
    ['/api/connections', reqJson('POST', { addressee_id: USER_B })],
    ['/api/conversations', reqJson('POST', { user_id: USER_B })],
    ['/api/verification', reqJson('POST', {})],
    ['/api/profile/me', reqJson('PUT', { full_name: 'X' })],
  ];
  for (const [path, init] of checks) {
    const { status, body } = await call(baseUrl, path, init);
    assert.equal(status, 401, `${path} should be 401`);
    assert.ok(body.error);
  }
});

test('GET /api/students returns only public fields and hides private profiles', async () => {
  const { status, body } = await call(baseUrl, '/api/students', reqGet(USER_A));
  assert.equal(status, 200);
  assert.equal(body.total, 2);
  assert.equal(body.data.length, 2);
  for (const p of body.data as Record<string, unknown>[]) {
    for (const key of Object.keys(p)) assert.ok(PUBLIC_KEYS.has(key), `unexpected key ${key}`);
    assert.ok(!('email' in p) && !('phone' in p));
  }
  const names = (body.data as Array<{ full_name: string }>).map((p) => p.full_name).sort();
  assert.deepEqual(names, ['Aarav Sharma', 'Bina Patel']);
});

test('GET /api/students filters by q, college, year and graduation_year', async () => {
  let r = await call(baseUrl, '/api/students?q=aarav');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].full_name, 'Aarav Sharma');

  r = await call(baseUrl, '/api/students?q=MBBS');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].full_name, 'Bina Patel');

  r = await call(baseUrl, `/api/students?college_id=${COLLEGE2_ID}`);
  assert.equal(r.body.total, 0);

  r = await call(baseUrl, '/api/students?year=2');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].full_name, 'Aarav Sharma');

  r = await call(baseUrl, '/api/students?graduation_year=2026');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].full_name, 'Bina Patel');
});

test('GET /api/students/:userId returns profile + alumni, 404 when neither exists', async () => {
  let r = await call(baseUrl, `/api/students/${USER_A}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.profile.full_name, 'Aarav Sharma');
  assert.equal(r.body.profile.college_name, 'Test College');
  assert.equal(r.body.alumni, null);

  // C's student profile is private, but the alumni row is public.
  r = await call(baseUrl, `/api/students/${USER_C}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.profile, null);
  assert.equal(r.body.alumni.current_position, 'Engineer');
  assert.equal(r.body.alumni.company, 'Acme');

  r = await call(baseUrl, `/api/students/${UNKNOWN_USER}`);
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/students/not-a-uuid');
  assert.equal(r.status, 400);
});

test('GET /api/students rejects invalid query params with 400', async () => {
  for (const path of ['/api/students?year=99', '/api/students?page=0', '/api/students?college_id=nope']) {
    const { status } = await call(baseUrl, path);
    assert.equal(status, 400, path);
  }
});

test('PUT /api/profile/me upserts and GET /api/profile/me returns it', async () => {
  // The seed already has a profile for A; a user with none gets 404.
  let r = await call(baseUrl, '/api/profile/me', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.full_name, 'Aarav Sharma');

  r = await call(baseUrl, '/api/profile/me', reqGet(UNKNOWN_USER));
  assert.equal(r.status, 404);

  r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson('PUT', {
      full_name: 'Aarav Sharma', college_id: COLLEGE_ID, course: 'B.Tech Computer Science',
      branch: 'CSE', academic_year: 2, graduation_year: 2027, bio: 'Hello',
      skills: ['React'], interests: ['Music'], achievements: 'Topper',
      avatar_url: 'https://example.com/a.png', is_public: true,
    }, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.full_name, 'Aarav Sharma');
  assert.equal(r.body.course, 'B.Tech Computer Science');

  r = await call(baseUrl, '/api/profile/me', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.bio, 'Hello');

  // Partial update keeps unmentioned fields (skills survive).
  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', { full_name: 'Aarav S', bio: 'Updated' }, USER_A));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.skills, ['React']);
  assert.equal(r.body.bio, 'Updated');

  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', { full_name: 'A', college_id: UNKNOWN_ID }, USER_A));
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', { full_name: 'A', avatar_url: 'ftp://x/y' }, USER_A));
  assert.equal(r.status, 400);

  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', { full_name: '' }, USER_A));
  assert.equal(r.status, 400);

  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', { full_name: 'A', academic_year: 9 }, USER_A));
  assert.equal(r.status, 400);
});

test('member-type-first profile logic: aspiring has no enrolled college; current/passed_out require college', async () => {
  // Aspiring: enrolled college/academic fields are cleared server-side,
  // target college/exam/expected year are kept.
  let r = await call(baseUrl, '/api/profile/me', reqJson('PUT', {
    full_name: 'Aarav Sharma', member_type: 'aspiring_student',
    college_id: COLLEGE_ID, academic_year: 2, graduation_year: 2027,
    target_college_id: COLLEGE_ID, target_exam: 'JEE Main', expected_admission_year: 2026,
  }, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.college_id, null);
  assert.equal(r.body.academic_year, null);
  assert.equal(r.body.target_exam, 'JEE Main');
  assert.equal(r.body.expected_admission_year, 2026);

  // Current without a college is rejected with a clear message.
  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', {
    full_name: 'Aarav Sharma', member_type: 'current_student', college_id: null,
  }, USER_A));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Select your college/);

  // Switching to passed_out clears target fields, keeps position/company.
  r = await call(baseUrl, '/api/profile/me', reqJson('PUT', {
    full_name: 'Aarav Sharma', member_type: 'passed_out', college_id: COLLEGE_ID,
    graduation_year: 2024, current_position: 'SDE', company: 'Acme',
  }, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.target_college_id, null);
  assert.equal(r.body.target_exam, null);
  assert.equal(r.body.expected_admission_year, null);
  assert.equal(r.body.current_position, 'SDE');
});

test('verification: create, duplicate 409, latest status, none', async () => {
  let r = await call(baseUrl, '/api/verification/me', reqGet(USER_C));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: 'none' });

  r = await call(baseUrl, '/api/verification', reqJson('POST', { college_id: COLLEGE_ID }, USER_A));
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'pending');

  r = await call(baseUrl, '/api/verification', reqJson('POST', { college_id: COLLEGE_ID }, USER_A));
  assert.equal(r.status, 409);

  r = await call(baseUrl, '/api/verification/me', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'pending');
  assert.equal(r.body.college_id, COLLEGE_ID);

  r = await call(baseUrl, '/api/verification', reqJson('POST', { college_id: UNKNOWN_ID }, USER_B));
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/verification', reqJson('POST', { college_id: 'nope' }, USER_B));
  assert.equal(r.status, 400);
});

test('connections: create, self 400, unknown 404, duplicate 409', async () => {
  let r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'pending');
  assert.equal(r.body.requester_id, USER_A);
  assert.equal(r.body.addressee_id, USER_B);

  r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  assert.equal(r.status, 409);

  // Reverse direction is the same pair.
  r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_A }, USER_B));
  assert.equal(r.status, 409);

  r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_A }, USER_A));
  assert.equal(r.status, 400);

  r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: UNKNOWN_USER }, USER_A));
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: 'nope' }, USER_A));
  assert.equal(r.status, 400);
});

test('connections: pending split, accept only by addressee, accept 409', async () => {
  const created = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  const connId = created.body.id as string;

  let r = await call(baseUrl, '/api/connections?status=pending', reqGet(USER_B));
  assert.equal(r.status, 200);
  assert.equal(r.body.incoming.length, 1);
  assert.equal(r.body.outgoing.length, 0);
  assert.equal(r.body.incoming[0].other_profile.full_name, 'Aarav Sharma');

  r = await call(baseUrl, '/api/connections?status=pending', reqGet(USER_A));
  assert.equal(r.body.incoming.length, 0);
  assert.equal(r.body.outgoing.length, 1);
  assert.equal(r.body.outgoing[0].other_profile.full_name, 'Bina Patel');

  // Requester cannot accept their own request.
  r = await call(baseUrl, `/api/connections/${connId}/accept`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 403);

  // A stranger cannot see the row at all.
  r = await call(baseUrl, `/api/connections/${connId}/accept`, reqJson('POST', {}, USER_C));
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/connections/${connId}/accept`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'accepted');

  r = await call(baseUrl, `/api/connections/${connId}/accept`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 409);

  r = await call(baseUrl, '/api/connections?status=accepted', reqGet(USER_A));
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].other_user_id, USER_B);

  r = await call(baseUrl, '/api/connections?status=bogus', reqGet(USER_A));
  assert.equal(r.status, 400);
});

test('connections: reject, block and unblock', async () => {
  let created = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  const connId = created.body.id as string;

  let r = await call(baseUrl, `/api/connections/${connId}/reject`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'rejected');

  r = await call(baseUrl, `/api/connections/${connId}/reject`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 409);

  // 026: a fresh request after rejection revives the pair row to pending.
  r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'pending');
  // Withdraw it again so the block flow below starts clean.
  r = await call(baseUrl, `/api/connections/${connId}/withdraw`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'withdrawn');

  created = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_C }, USER_A));
  const conn2 = created.body.id as string;

  // Either participant can block; only the blocker can unblock, and
  // unblocking ends the connection (026) — it never re-accepts silently.
  r = await call(baseUrl, `/api/connections/${conn2}/block`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'blocked');

  r = await call(baseUrl, `/api/connections/${conn2}/block`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 409);

  r = await call(baseUrl, `/api/connections/${conn2}/unblock`, reqJson('POST', {}, USER_C));
  assert.equal(r.status, 403);

  r = await call(baseUrl, `/api/connections/${conn2}/unblock`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'removed');

  r = await call(baseUrl, `/api/connections/${conn2}/unblock`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 409);

  r = await call(baseUrl, '/api/connections?status=blocked', reqGet(USER_A));
  assert.equal(r.body.data.length, 0);
});
