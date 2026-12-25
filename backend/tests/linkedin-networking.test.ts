/**
 * LinkedIn-style networking (026) — connection notes, withdraw/remove,
 * People-you-may-know suggestions, headline/about/cover, skill
 * endorsements, user blocks, post visibility, network feed order,
 * reposts, and the new notifications. Fake Supabase, no network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLLEGE_ID,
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

const USER_D = '44444444-4444-4444-8444-444444444444';
const USER_E = '55555555-5555-4555-8555-555555555555';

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

function addProfile(userId: string, fullName: string, extra: Record<string, unknown> = {}): void {
  fake.seed('student_profiles', [
    {
      user_id: userId,
      full_name: fullName,
      college_id: COLLEGE_ID,
      course: 'B.Tech Computer Science',
      branch: 'CSE',
      academic_year: 2,
      graduation_year: 2027,
      bio: null,
      skills: ['React'],
      interests: ['Music'],
      achievements: null,
      avatar_url: null,
      is_public: true,
      verified: false,
      member_type: 'current_student',
      ...extra,
    },
  ]);
}

async function connectAndAccept(from: string, to: string): Promise<string> {
  const created = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: to }, from));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const accepted = await call(
    baseUrl,
    `/api/connections/${created.body.id}/accept`,
    reqJson('POST', {}, to),
  );
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  return created.body.id as string;
}

test('connection request carries a note, notifies, and counts are real', async () => {
  const created = await call(
    baseUrl,
    '/api/connections',
    reqJson('POST', { addressee_id: USER_B, note: 'Hi Bina, same college!' }, USER_A),
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.note, 'Hi Bina, same college!');

  let r = await call(baseUrl, '/api/connections?status=pending', reqGet(USER_B));
  assert.equal(r.body.incoming[0].note, 'Hi Bina, same college!');
  assert.equal(r.body.counts.incoming, 1);
  assert.equal(r.body.connection_count, 0);

  r = await call(baseUrl, '/api/notifications', reqGet(USER_B));
  assert.equal(r.body.data[0].type, 'connection_request');
  assert.match(r.body.data[0].body, /Aarav Sharma/);

  r = await call(baseUrl, `/api/connections/status/${USER_B}`, reqGet(USER_A));
  assert.equal(r.body.state, 'outgoing');
  r = await call(baseUrl, `/api/connections/status/${USER_A}`, reqGet(USER_B));
  assert.equal(r.body.state, 'incoming');
  assert.equal(r.body.note, 'Hi Bina, same college!');

  const connId = created.body.id as string;
  r = await call(baseUrl, `/api/connections/${connId}/accept`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 200);
  r = await call(baseUrl, '/api/notifications', reqGet(USER_A));
  assert.equal(r.body.data[0].type, 'connection_accepted');
  r = await call(baseUrl, `/api/students/${USER_B}`, reqGet(USER_A));
  assert.equal(r.body.connection_count, 1);
});

test('withdraw, remove and re-request lifecycle', async () => {
  let created = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  const connId = created.body.id as string;
  // Addressee cannot withdraw someone else's request.
  let r = await call(baseUrl, `/api/connections/${connId}/withdraw`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 403);
  r = await call(baseUrl, `/api/connections/${connId}/withdraw`, reqJson('POST', {}, USER_A));
  assert.equal(r.body.status, 'withdrawn');
  // Re-request after withdraw works, in either direction.
  created = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_A }, USER_B));
  assert.equal(created.status, 201);
  assert.equal(created.body.requester_id, USER_B);
  r = await call(baseUrl, `/api/connections/${connId}/accept`, reqJson('POST', {}, USER_A));
  assert.equal(r.body.status, 'accepted');
  // Either side can remove; then a fresh request is allowed again.
  r = await call(baseUrl, `/api/connections/${connId}/remove`, reqJson('POST', {}, USER_B));
  assert.equal(r.body.status, 'removed');
  r = await call(baseUrl, `/api/students/${USER_A}`, reqGet(USER_B));
  assert.equal(r.body.connection_count, 0);
  created = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'pending');
});

test('people you may know: relevance reasons and exclusions', async () => {
  addProfile(USER_D, 'Devika Same', {}); // same college/course/branch/interest as A
  addProfile(USER_E, 'Esha Exam', {
    college_id: null,
    course: 'MBBS',
    branch: 'Medicine',
    skills: [],
    interests: [],
    member_type: 'aspiring_student',
    target_college_id: COLLEGE_ID,
    target_exam: 'NEET',
  });
  // B is already connected to A -> excluded. C is private -> excluded.
  await connectAndAccept(USER_A, USER_B);
  let r = await call(baseUrl, '/api/connections/suggestions', reqGet(USER_A));
  assert.equal(r.status, 200);
  const ids = r.body.data.map((d: { user_id: string }) => d.user_id);
  assert.ok(ids.includes(USER_D), 'same-college member suggested');
  assert.ok(ids.includes(USER_E), 'target-college aspiring member suggested');
  assert.ok(!ids.includes(USER_B), 'connected member excluded');
  assert.ok(!ids.includes(USER_C), 'private profile excluded');
  assert.ok(!ids.includes(USER_A), 'self excluded');
  const devika = r.body.data.find((d: { user_id: string }) => d.user_id === USER_D);
  assert.ok(devika.suggestion_reasons.some((x: string) => /Same college/.test(x)));
  assert.ok(devika.suggestion_reasons.some((x: string) => /Same course/.test(x)));
  // Pending target disappears from suggestions.
  await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_D }, USER_A));
  r = await call(baseUrl, '/api/connections/suggestions', reqGet(USER_A));
  assert.ok(!r.body.data.some((d: { user_id: string }) => d.user_id === USER_D));
});

test('headline, about and cover save and show publicly; aspiring stays optional', async () => {
  let r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson(
      'PUT',
      {
        full_name: 'Aarav Sharma',
        college_id: COLLEGE_ID,
        headline: 'B.Tech CSE | React developer',
        about: 'I build student tools.',
        cover_url: 'https://example.com/cover.jpg',
      },
      USER_A,
    ),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.headline, 'B.Tech CSE | React developer');
  r = await call(baseUrl, `/api/students/${USER_A}`);
  assert.equal(r.body.profile.headline, 'B.Tech CSE | React developer');
  assert.equal(r.body.profile.about, 'I build student tools.');
  assert.equal(r.body.profile.cover_url, 'https://example.com/cover.jpg');

  // Aspiring profile: no headline/skills/photo/bio required.
  r = await call(
    baseUrl,
    '/api/profile/me',
    reqJson(
      'PUT',
      {
        full_name: 'New Aspirant',
        member_type: 'aspiring_student',
        target_exam: 'JEE Main',
        expected_admission_year: 2027,
        course: 'B.Tech Computer Science',
        interests: ['Coding'],
      },
      USER_D,
    ),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.skills, []);
  r = await call(baseUrl, `/api/students/${USER_D}`);
  assert.equal(r.body.profile.member_type, 'aspiring_student');
  assert.equal(r.body.profile.headline, null);
  assert.deepEqual(r.body.skill_endorsements, []);
});

test('skill endorsements: connections only, real counts, unendorse', async () => {
  // Not connected yet -> 403.
  let r = await call(
    baseUrl,
    `/api/students/${USER_A}/endorse`,
    reqJson('POST', { skill: 'React' }, USER_B),
  );
  assert.equal(r.status, 403);
  await connectAndAccept(USER_A, USER_B);
  // Skill not listed -> 400. Self-endorse -> 400.
  r = await call(baseUrl, `/api/students/${USER_A}/endorse`, reqJson('POST', { skill: 'Python' }, USER_B));
  assert.equal(r.status, 400);
  r = await call(baseUrl, `/api/students/${USER_A}/endorse`, reqJson('POST', { skill: 'React' }, USER_A));
  assert.equal(r.status, 400);
  r = await call(baseUrl, `/api/students/${USER_A}/endorse`, reqJson('POST', { skill: 'react' }, USER_B));
  assert.equal(r.status, 201);
  assert.equal(r.body.count, 1);
  assert.equal(r.body.skill, 'React');
  r = await call(baseUrl, `/api/students/${USER_A}/endorse`, reqJson('POST', { skill: 'React' }, USER_B));
  assert.equal(r.status, 409);
  r = await call(baseUrl, `/api/students/${USER_A}`, reqGet(USER_B));
  const react = r.body.skill_endorsements.find((e: { skill: string }) => e.skill === 'React');
  assert.equal(react.count, 1);
  assert.equal(react.endorsed_by_me, true);
  assert.equal(react.endorsers[0].full_name, 'Bina Patel');
  r = await call(baseUrl, '/api/notifications', reqGet(USER_A));
  assert.equal(r.body.data[0].type, 'skill_endorsement');
  r = await call(baseUrl, `/api/students/${USER_A}/unendorse`, reqJson('POST', { skill: 'React' }, USER_B));
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 0);
});

test('block: cannot connect, follow, view or message; unblock restores ability', async () => {
  await connectAndAccept(USER_A, USER_B);
  let r = await call(baseUrl, '/api/connections/block', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(r.status, 200);
  // Connection ended, profile hidden both ways, status does not leak.
  r = await call(baseUrl, `/api/students/${USER_B}`, reqGet(USER_A));
  assert.equal(r.status, 404);
  r = await call(baseUrl, `/api/students/${USER_A}`, reqGet(USER_B));
  assert.equal(r.status, 404);
  r = await call(baseUrl, `/api/connections/status/${USER_A}`, reqGet(USER_B));
  assert.equal(r.body.state, 'unavailable');
  r = await call(baseUrl, `/api/connections/status/${USER_B}`, reqGet(USER_A));
  assert.equal(r.body.state, 'blocked_by_me');
  r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_A }, USER_B));
  assert.equal(r.status, 403);
  r = await call(baseUrl, `/api/students/${USER_A}/follow`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 403);
  r = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(r.status, 403);
  r = await call(baseUrl, '/api/connections/blocked', reqGet(USER_A));
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].other_user_id, USER_B);
  // Discover hides the blocked member for the blocker.
  r = await call(baseUrl, '/api/students', reqGet(USER_A));
  assert.ok(!r.body.data.some((d: { user_id: string }) => d.user_id === USER_B));
  // Unblock: profile visible again, but connection is NOT restored.
  r = await call(baseUrl, '/api/connections/unblock', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(r.status, 200);
  r = await call(baseUrl, `/api/students/${USER_B}`, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.connection_count, 0);
  r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  assert.equal(r.status, 201);
});

test('post visibility, network order, repost and engagement notifications', async () => {
  addProfile(USER_D, 'Devika Same', {});
  await connectAndAccept(USER_A, USER_B);
  // B: connections-only post. D: public post (newer). A follows nobody.
  let r = await call(
    baseUrl,
    '/api/posts',
    reqJson('POST', { body: 'For my connections only', visibility: 'connections' }, USER_B),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const privatePostId = r.body.id as string;
  r = await call(baseUrl, '/api/posts', reqJson('POST', { body: 'Public hello from Devika' }, USER_D));
  const publicPostId = r.body.id as string;

  // A (connected to B) sees both; D (not connected) and anon see only public.
  r = await call(baseUrl, '/api/posts', reqGet(USER_A));
  assert.equal(r.body.total, 2);
  r = await call(baseUrl, '/api/posts', reqGet(USER_D));
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].id, publicPostId);
  r = await call(baseUrl, '/api/posts');
  assert.equal(r.body.total, 1);
  // D cannot like/comment the connections-only post (404, no leak).
  r = await call(baseUrl, `/api/posts/${privatePostId}/like`, reqJson('POST', {}, USER_D));
  assert.equal(r.status, 404);
  r = await call(baseUrl, `/api/posts/${privatePostId}/comments`, reqGet(USER_D));
  assert.equal(r.status, 404);

  // Network order: B's post (connection) before D's newer public post.
  r = await call(baseUrl, '/api/posts?sort=network', reqGet(USER_A));
  assert.equal(r.body.data[0].id, privatePostId);
  assert.equal(r.body.data[1].id, publicPostId);

  // Like + comment notify the author.
  r = await call(baseUrl, `/api/posts/${publicPostId}/like`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 201);
  r = await call(
    baseUrl,
    `/api/posts/${publicPostId}/comments`,
    reqJson('POST', { body: 'Nice post!' }, USER_A),
  );
  assert.equal(r.status, 201);
  r = await call(baseUrl, '/api/notifications', reqGet(USER_D));
  const types = r.body.data.map((n: { type: string }) => n.type);
  assert.ok(types.includes('post_like'));
  assert.ok(types.includes('post_comment'));

  // Repost with a comment; count is real; duplicate 409; undo works.
  r = await call(
    baseUrl,
    `/api/posts/${publicPostId}/share`,
    reqJson('POST', { body: 'Worth reading' }, USER_A),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.shared_post.id, publicPostId);
  assert.equal(r.body.share_count, 1);
  assert.equal(r.body.shared_by_me, true);
  r = await call(baseUrl, `/api/posts/${publicPostId}/share`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 409);
  r = await call(baseUrl, '/api/posts', reqGet(USER_A));
  const original = r.body.data.find((d: { id: string }) => d.id === publicPostId);
  assert.equal(original.share_count, 1);
  assert.equal(original.shared_by_me, true);
  r = await call(baseUrl, '/api/notifications', reqGet(USER_D));
  assert.ok(r.body.data.some((n: { type: string }) => n.type === 'post_share'));
  r = await call(baseUrl, `/api/posts/${publicPostId}/share`, { method: 'DELETE', headers: { Authorization: `Bearer fake-token-${USER_A}` } });
  assert.equal(r.status, 200);
  assert.equal(r.body.share_count, 0);

  // Author filter powers the profile Activity section.
  r = await call(baseUrl, `/api/posts?author_id=${USER_B}`, reqGet(USER_A));
  assert.equal(r.body.total, 1);
  r = await call(baseUrl, `/api/posts?author_id=${USER_B}`, reqGet(USER_D));
  assert.equal(r.body.total, 0);
});
