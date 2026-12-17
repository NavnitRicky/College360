/**
 * Mandatory-approval leak regressions (migration 016): unpublished
 * colleges must not surface through AI grounding, saved colleges,
 * reviews, public profiles, or college_id filters, and new references
 * to them (profile / post / roommate listing / verification / mentor)
 * are rejected 404 — indistinguishable from a missing college.
 * Keeping a reference that already exists (college suspended after the
 * fact) stays allowed, with name/id hidden on public surfaces.
 * USER_A super admin, USER_B attached to the pending college,
 * USER_C attached to the published college.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FakeSupabase } from './fake-supabase';
import { mapAlumniProfile, mapPublicProfile } from '../src/lib/mappers';
import {
  USER_A,
  USER_B,
  USER_C,
  bootTestApp,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  type TestServer,
} from './test-helpers';

const PUB_ID = 'bbbbbbbb-0000-4000-8000-000000000201';
const PENDING_ID = 'bbbbbbbb-0000-4000-8000-000000000202';
const SUSPENDED_ID = 'bbbbbbbb-0000-4000-8000-000000000203';
const POST_PENDING_ID = 'bbbbbbbb-0000-4000-8000-000000000204';
const LISTING_ID = 'bbbbbbbb-0000-4000-8000-000000000205';

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;
const originalFetch = globalThis.fetch;
let groqPrompts: string[] = [];

function installGroqMock(): void {
  groqPrompts = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.groq.com/')) {
      groqPrompts.push(String(init?.body ?? ''));
      return new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Mocked reply.' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return originalFetch(input as Parameters<typeof fetch>[0], init);
  }) as typeof fetch;
}

before(async () => {
  process.env.SUPER_ADMIN_EMAILS = `${USER_A}@example.com`;
  fake = newFake();
  fake.seed('colleges', [
    { id: PUB_ID, name: 'Zqxpublished College', slug: 'zqxpublished-college', type: 'private', state: 'S', city: 'Pub City', status: 'published', participating: true },
    { id: PENDING_ID, name: 'Zqxpending College', slug: 'zqxpending-college', type: 'private', state: 'S', city: 'Pending City', status: 'pending_review', intake_channel: 'owner_submission', submitted_by: USER_B },
    { id: SUSPENDED_ID, name: 'Zqxsuspended College', slug: 'zqxsuspended-college', type: 'private', state: 'S', city: 'Susp City', status: 'suspended' },
  ]);
  fake.seed('student_profiles', [
    { user_id: USER_B, full_name: 'Pending Student', college_id: PENDING_ID, course: 'BTech', is_public: true, verified: true, skills: [], interests: [] },
    { user_id: USER_C, full_name: 'Published Student', college_id: PUB_ID, course: 'BTech', is_public: true, verified: true, skills: [], interests: [] },
  ]);
  fake.seed('mentor_profiles', [
    { user_id: USER_B, college_id: PENDING_ID, is_mentor: true, verified: true, course: 'BTech', skills: [], rating_count: 0 },
  ]);
  fake.seed('community_posts', [
    { id: POST_PENDING_ID, author_id: USER_B, college_id: PENDING_ID, body: 'Post about my pending college', post_type: 'discussion', created_at: '2026-12-01T00:00:00.000Z' },
  ]);
  fake.seed('roommate_listings', [
    { id: LISTING_ID, user_id: USER_B, college_id: PENDING_ID, title: 'Room near pending college', status: 'open', budget_min: 5000, created_at: '2026-12-01T00:00:00.000Z' },
  ]);
  fake.seed('saved_colleges', [
    { user_id: USER_C, college_id: PENDING_ID },
    { user_id: USER_C, college_id: PUB_ID },
  ]);
  fake.seed('reviews', [
    { college_id: PENDING_ID, user_id: USER_B, rating: 5, body: 'Great', moderation_status: 'published' },
  ]);
  const booted = await bootTestApp(fake);
  baseUrl = booted.baseUrl;
  server = booted.server;
});

after(async () => {
  delete process.env.SUPER_ADMIN_EMAILS;
  delete process.env.GROQ_API_KEY;
  globalThis.fetch = originalFetch;
  if (server) await closeServer(server);
});

test('AI grounding excludes pending colleges from prompt and sources', async () => {
  process.env.GROQ_API_KEY = 'test-key-not-real';
  installGroqMock();
  try {
    let r = await call(baseUrl, '/api/ai/chat',
      reqJson('POST', { message: 'Tell me about Zqxpending College' }, USER_C));
    assert.equal(r.status, 200);
    const sourceNames = (r.body.sources as Array<{ name: string }>).map((s) => s.name);
    assert.ok(!sourceNames.some((n) => n.includes('Zqxpending')), sourceNames.join(','));
    assert.ok(!groqPrompts.join('\n').includes('- Zqxpending College —'), 'pending college not in grounding data (user message itself may name it)');

    r = await call(baseUrl, '/api/ai/chat',
      reqJson('POST', { message: 'Tell me about Zqxpublished College' }, USER_C));
    assert.equal(r.status, 200);
    assert.ok(
      (r.body.sources as Array<{ name: string }>).some((s) => s.name.includes('Zqxpublished')),
      'published college still grounds answers',
    );
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.GROQ_API_KEY;
  }
});

test('saved: POST unpublished 404s; GET omits since-unpublished entries', async () => {
  let r = await call(baseUrl, '/api/saved', reqJson('POST', { college_id: SUSPENDED_ID }, USER_C));
  assert.equal(r.status, 404);
  r = await call(baseUrl, '/api/saved', reqGet(USER_C));
  assert.equal(r.status, 200);
  const ids = (r.body.data as Array<{ id: string }>).map((c) => c.id);
  assert.deepEqual(ids, [PUB_ID], 'only the published saved college is returned');
});

test('reviews: unpublished slug 404s for read and create', async () => {
  let r = await call(baseUrl, '/api/colleges/zqxpending-college/reviews');
  assert.equal(r.status, 404);
  r = await call(baseUrl, '/api/colleges/zqxpending-college/reviews',
    reqJson('POST', { rating: 5, body: 'Nice' }, USER_C));
  assert.equal(r.status, 404);
  r = await call(baseUrl, '/api/colleges/zqxpublished-college/reviews');
  assert.equal(r.status, 200, 'published college reviews still readable');
});

test('profile PUT: new unpublished reference 404s; keeping existing is allowed', async () => {
  let r = await call(baseUrl, '/api/profile/me',
    reqJson('PUT', { full_name: 'Admin User', college_id: PENDING_ID }, USER_A));
  assert.equal(r.status, 404, 'cannot attach profile to a pending college');

  r = await call(baseUrl, '/api/profile/me',
    reqJson('PUT', { full_name: 'Admin User', college_id: PUB_ID }, USER_A));
  assert.equal(r.status, 200);

  // College suspended after the fact: editing while keeping it works,
  // switching to another unpublished college does not.
  const pub = (fake.store.colleges ?? []).find((c) => c.id === PUB_ID)!;
  pub.status = 'suspended';
  try {
    r = await call(baseUrl, '/api/profile/me',
      reqJson('PUT', { full_name: 'Admin User Renamed', college_id: PUB_ID }, USER_A));
    assert.equal(r.status, 200, 'grandfathered reference kept');
    r = await call(baseUrl, '/api/profile/me',
      reqJson('PUT', { full_name: 'Admin User', college_id: PENDING_ID }, USER_A));
    assert.equal(r.status, 404);
  } finally {
    pub.status = 'published';
  }
});

test('posts: create tagged to unpublished 404s; filter empty; feed hides reference', async () => {
  let r = await call(baseUrl, '/api/posts',
    reqJson('POST', { body: 'Hello pending', college_id: PENDING_ID }, USER_C));
  assert.equal(r.status, 404);
  r = await call(baseUrl, '/api/posts',
    reqJson('POST', { body: 'Hello published', college_id: PUB_ID }, USER_C));
  assert.equal(r.status, 201);

  r = await call(baseUrl, `/api/posts?college_id=${PENDING_ID}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 0, 'filtering by unpublished college returns empty');
  assert.deepEqual(r.body.data, []);

  r = await call(baseUrl, '/api/posts?limit=100');
  const pendingPost = (r.body.data as Array<Record<string, unknown>>).find((p) => p.id === POST_PENDING_ID);
  assert.ok(pendingPost, 'existing user post remains in the general feed');
  assert.equal(pendingPost.college_id, null, 'unpublished college reference hidden');
  const author = pendingPost.author as Record<string, unknown>;
  assert.equal(author.college_id, null, 'author public profile hides unpublished college id');
  assert.equal(author.college_name, null);
});

test('roommates: create/update references and filter respect approval', async () => {
  let r = await call(baseUrl, '/api/roommates',
    reqJson('POST', { title: 'Room', college_id: PENDING_ID }, USER_C));
  assert.equal(r.status, 404);

  // Owner editing their existing listing (college since pending) works;
  // retagging to another unpublished college does not.
  r = await call(baseUrl, `/api/roommates/${LISTING_ID}`,
    reqJson('PUT', { title: 'Room updated', college_id: PENDING_ID }, USER_B));
  assert.equal(r.status, 200);
  r = await call(baseUrl, `/api/roommates/${LISTING_ID}`,
    reqJson('PUT', { college_id: SUSPENDED_ID }, USER_B));
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/roommates?college_id=${PENDING_ID}`);
  assert.equal(r.body.total, 0, 'filtering by unpublished college returns empty');

  r = await call(baseUrl, '/api/roommates?limit=100');
  const listing = (r.body.data as Array<Record<string, unknown>>).find((l) => l.id === LISTING_ID);
  assert.ok(listing);
  assert.equal(listing.college_id, null);
  assert.equal(listing.college_name, null);
});

test('verification: unpublished college reference 404s, omitting it works', async () => {
  let r = await call(baseUrl, '/api/verification',
    reqJson('POST', { college_id: PENDING_ID }, USER_C));
  assert.equal(r.status, 404);
  r = await call(baseUrl, '/api/verification', reqJson('POST', {}, USER_C));
  assert.equal(r.status, 201);
});

test('students/mentors: unpublished filter empty; public shapes hide id+name', async () => {
  let r = await call(baseUrl, `/api/students?college_id=${PENDING_ID}`);
  assert.equal(r.body.total, 0);
  assert.deepEqual(r.body.data, []);

  r = await call(baseUrl, '/api/students?limit=100');
  const pendingStudent = (r.body.data as Array<Record<string, unknown>>)
    .find((s) => s.user_id === USER_B);
  assert.ok(pendingStudent);
  assert.equal(pendingStudent.college_id, null);
  assert.equal(pendingStudent.college_name, null);
  const publishedStudent = (r.body.data as Array<Record<string, unknown>>)
    .find((s) => s.user_id === USER_C);
  assert.equal(publishedStudent?.college_id, PUB_ID, 'published college id still shown');

  r = await call(baseUrl, `/api/mentors?college=${PENDING_ID}`);
  assert.equal(r.body.total, 0);
  assert.deepEqual(r.body.data, []);

  r = await call(baseUrl, '/api/mentors?limit=100');
  const mentor = (r.body.data as Array<Record<string, unknown>>).find((m) => m.user_id === USER_B);
  assert.ok(mentor);
  assert.equal(mentor.college_id, null);
  assert.equal(mentor.college_name, null);

  // Mentor keeping their existing (pending) college can still save;
  // switching to a suspended college is rejected.
  r = await call(baseUrl, '/api/mentors/me',
    reqJson('PUT', { college_id: PENDING_ID, bio: 'Mentor bio' }, USER_B));
  assert.equal(r.status, 200);
  r = await call(baseUrl, '/api/mentors/me',
    reqJson('PUT', { college_id: SUSPENDED_ID }, USER_B));
  assert.equal(r.status, 404);
});

test('mappers: college_id hidden when college name unresolved (unpublished)', () => {
  const row = { user_id: USER_B, full_name: 'X', college_id: PENDING_ID, is_public: true };
  assert.equal(mapPublicProfile(row, null)?.college_id, null);
  assert.equal(mapPublicProfile(row, undefined)?.college_id, null);
  assert.equal(mapPublicProfile(row, 'Zqxpending College')?.college_id, PENDING_ID);
  const alumni = { user_id: USER_B, college_id: PENDING_ID };
  assert.equal(mapAlumniProfile(alumni, null)?.college_id, null);
  assert.equal(mapAlumniProfile(alumni, 'Some College')?.college_id, PENDING_ID);
});
