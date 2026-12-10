/**
 * Phase 2 networking tests — conversations, posts/feed, reviews, college
 * detail review fields. Runs against the in-memory fake Supabase (see
 * fake-supabase.ts): fake-token-<uuid> verifies as that user, so the
 * full auth + DB behaviour is exercised with no network and no secrets.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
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

function seedAcceptedConnection(a: string, b: string) {
  const [row] = fake.seed('student_connections', [
    { requester_id: a, addressee_id: b, status: 'accepted' },
  ]);
  return row.id as string;
}

async function createPostAs(author: string, body = 'Hello feed'): Promise<string> {
  const r = await call(baseUrl, '/api/posts', reqJson('POST', { body }, author));
  assert.equal(r.status, 201, `post create failed: ${JSON.stringify(r.body)}`);
  return r.body.id as string;
}

test('protected feed routes return 401 without a token', async () => {
  const checks: Array<[string, RequestInit?]> = [
    ['/api/conversations'],
    ['/api/conversations', reqJson('POST', { user_id: USER_B })],
    ['/api/posts', reqJson('POST', { body: 'hi' })],
    [`/api/posts/${UNKNOWN_ID}/like`, reqJson('POST', {})],
    ['/api/colleges/test-college/reviews', reqJson('POST', { rating: 5 })],
    ['/api/reports', reqJson('POST', { target_type: 'post', target_id: UNKNOWN_ID, reason: 'spam' })],
  ];
  for (const [path, init] of checks) {
    const { status, body } = await call(baseUrl, path, init);
    assert.equal(status, 401, `${path} should be 401`);
    assert.ok(body.error);
  }
});

test('invalid bodies and queries return 400 when authed', async () => {
  const checks: Array<[string, RequestInit?]> = [
    ['/api/posts', reqJson('POST', { body: '' }, USER_A)],
    ['/api/posts', reqJson('POST', { body: 'x'.repeat(5001) }, USER_A)],
    ['/api/reports', reqJson('POST', { target_type: 'bogus', target_id: UNKNOWN_ID, reason: 'r' }, USER_A)],
    ['/api/colleges/test-college/reviews', reqJson('POST', { rating: 6 }, USER_A)],
    ['/api/conversations', reqJson('POST', { user_id: 'nope' }, USER_A)],
    ['/api/posts?sort=bogus'],
  ];
  for (const [path, init] of checks) {
    const { status } = await call(baseUrl, path, init);
    assert.equal(status, 400, path);
  }
});

test('conversations: 403 without an accepted connection, create + reuse, messages', async () => {
  let r = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_C }, USER_A));
  assert.equal(r.status, 403);

  seedAcceptedConnection(USER_A, USER_B);

  r = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(r.status, 201);
  const convId = r.body.id as string;
  assert.deepEqual(r.body.participant_ids, [USER_A, USER_B]);

  r = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.id, convId);

  r = await call(baseUrl, '/api/conversations', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].other_participant.full_name, 'Bina Patel');
  assert.equal(r.body.data[0].unread_count, 0);
  assert.equal(r.body.data[0].last_message, null);

  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'Hi Bina' }, USER_A));
  assert.equal(r.status, 201);
  assert.equal(r.body.sender_id, USER_A);

  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'Hi Aarav' }, USER_B));
  assert.equal(r.status, 201);

  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  assert.equal(r.body.data[0].body, 'Hi Bina');
  assert.equal(r.body.data[1].body, 'Hi Aarav');

  r = await call(baseUrl, '/api/conversations', reqGet(USER_B));
  assert.equal(r.body.data[0].unread_count, 1);
  assert.equal(r.body.data[0].last_message.body, 'Hi Aarav');

  // A non-participant sees 404, not the conversation.
  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqGet(USER_C));
  assert.equal(r.status, 404);
  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'hello?' }, USER_C));
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_A }, USER_A));
  assert.equal(r.status, 400);

  r = await call(baseUrl, `/api/conversations/${UNKNOWN_ID}/messages`, reqGet(USER_A));
  assert.equal(r.status, 404);
});

test('conversations: blocked pair cannot message or start a conversation', async () => {
  const connId = seedAcceptedConnection(USER_A, USER_B);
  const created = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(created.status, 201);
  const convId = created.body.id as string;

  let r = await call(baseUrl, `/api/connections/${connId}/block`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);

  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'hi' }, USER_A));
  assert.equal(r.status, 403);

  r = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(r.status, 403);
});

test('posts: create, list with counts, like idempotency, bookmark', async () => {
  const postId = await createPostAs(USER_A, 'Hello feed');

  let r = await call(baseUrl, '/api/posts');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].author.full_name, 'Aarav Sharma');
  assert.equal(r.body.data[0].like_count, 0);
  assert.equal(r.body.data[0].comment_count, 0);
  assert.ok(!('liked_by_me' in r.body.data[0]));
  assert.ok(!('bookmarked_by_me' in r.body.data[0]));

  r = await call(baseUrl, '/api/posts', reqGet(USER_B));
  assert.equal(r.body.data[0].liked_by_me, false);
  assert.equal(r.body.data[0].bookmarked_by_me, false);

  r = await call(baseUrl, `/api/posts/${postId}/like`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 201);
  assert.equal(r.body.like_count, 1);

  r = await call(baseUrl, `/api/posts/${postId}/like`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 409);

  r = await call(baseUrl, '/api/posts', reqGet(USER_B));
  assert.equal(r.body.data[0].liked_by_me, true);
  assert.equal(r.body.data[0].like_count, 1);

  r = await call(baseUrl, `/api/posts/${postId}/like`, reqJson('DELETE', undefined, USER_B));
  assert.equal(r.status, 200);
  assert.equal(r.body.like_count, 0);

  r = await call(baseUrl, `/api/posts/${postId}/like`, reqJson('DELETE', undefined, USER_B));
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/posts/${postId}/bookmark`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 201);
  assert.equal(r.body.bookmarked, true);

  r = await call(baseUrl, `/api/posts/${postId}/bookmark`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 409);

  r = await call(baseUrl, `/api/posts/${postId}/bookmark`, reqJson('DELETE', undefined, USER_B));
  assert.equal(r.status, 200);
  assert.equal(r.body.bookmarked, false);

  r = await call(baseUrl, `/api/posts/${postId}/bookmark`, reqJson('DELETE', undefined, USER_B));
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/posts?sort=trending');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);

  r = await call(baseUrl, `/api/posts/${UNKNOWN_ID}/like`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 404);
});

test('posts: comments nest replies, parent must belong to the post, delete is author-only', async () => {
  const postId = await createPostAs(USER_A, 'Post one');
  const otherPostId = await createPostAs(USER_A, 'Post two');

  let r = await call(baseUrl, `/api/posts/${postId}/comments`, reqJson('POST', { body: 'Great post' }, USER_B));
  assert.equal(r.status, 201);
  const commentId = r.body.id as string;
  assert.equal(r.body.author.full_name, 'Bina Patel');

  r = await call(
    baseUrl,
    `/api/posts/${postId}/comments`,
    reqJson('POST', { body: 'Thanks!', parent_comment_id: commentId }, USER_A),
  );
  assert.equal(r.status, 201);

  r = await call(baseUrl, `/api/posts/${postId}/comments`);
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].body, 'Great post');
  assert.equal(r.body.data[0].replies.length, 1);
  assert.equal(r.body.data[0].replies[0].body, 'Thanks!');

  // A parent from another post is a 400; an unknown parent is a 404.
  r = await call(
    baseUrl,
    `/api/posts/${otherPostId}/comments`,
    reqJson('POST', { body: 'Wrong post', parent_comment_id: commentId }, USER_B),
  );
  assert.equal(r.status, 400);

  r = await call(
    baseUrl,
    `/api/posts/${postId}/comments`,
    reqJson('POST', { body: 'Nope', parent_comment_id: UNKNOWN_ID }, USER_B),
  );
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/posts/${postId}/comments`, reqJson('POST', { body: '' }, USER_B));
  assert.equal(r.status, 400);

  r = await call(baseUrl, `/api/posts/${postId}`, reqJson('DELETE', undefined, USER_B));
  assert.equal(r.status, 403);

  r = await call(baseUrl, `/api/posts/${postId}`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 200);

  r = await call(baseUrl, `/api/posts/${postId}/comments`);
  assert.equal(r.status, 404);
});

test('posts: report a post and general reports validate their target', async () => {
  const postId = await createPostAs(USER_A, 'Reportable');

  let r = await call(baseUrl, `/api/posts/${postId}/report`, reqJson('POST', { reason: 'spam' }, USER_B));
  assert.equal(r.status, 201);

  r = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'user', target_id: USER_B, reason: 'abusive' }, USER_A),
  );
  assert.equal(r.status, 201);

  r = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'comment', target_id: UNKNOWN_ID, reason: 'spam' }, USER_A),
  );
  assert.equal(r.status, 404);

  r = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'post', target_id: UNKNOWN_ID, reason: 'spam' }, USER_A),
  );
  assert.equal(r.status, 404);

  r = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'user', target_id: UNKNOWN_USER, reason: 'spam' }, USER_A),
  );
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/posts/${UNKNOWN_ID}/report`, reqJson('POST', { reason: 'spam' }, USER_B));
  assert.equal(r.status, 404);
});

test('reviews: create, duplicate 409, averages from real rows, helpful toggle, report, delete', async () => {
  let r = await call(
    baseUrl,
    '/api/colleges/test-college/reviews',
    reqJson('POST', { rating: 5, rating_academics: 4, rating_placements: 5, title: 'Great' }, USER_A),
  );
  assert.equal(r.status, 201);
  const reviewA = r.body.id as string;
  assert.equal(r.body.verified_enrolment, false);
  assert.equal(r.body.helpful_count, 0);
  assert.equal(r.body.author.full_name, 'Aarav Sharma');

  r = await call(baseUrl, '/api/colleges/test-college/reviews', reqJson('POST', { rating: 4 }, USER_A));
  assert.equal(r.status, 409);

  r = await call(
    baseUrl,
    '/api/colleges/test-college/reviews',
    reqJson('POST', { rating: 3, rating_academics: 2 }, USER_B),
  );
  assert.equal(r.status, 201);
  const reviewB = r.body.id as string;

  r = await call(baseUrl, '/api/colleges/test-college/reviews');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  assert.equal(r.body.averages.overall, 4);
  assert.equal(r.body.averages.academics, 3);
  assert.equal(r.body.averages.placements, 5);
  assert.equal(r.body.averages.faculty, null);
  assert.equal(r.body.data[0].helpful_count, 0);

  r = await call(baseUrl, `/api/reviews/${reviewA}/helpful`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { helpful_count: 1, voted: true });

  r = await call(baseUrl, `/api/reviews/${reviewA}/helpful`, reqJson('POST', {}, USER_B));
  assert.deepEqual(r.body, { helpful_count: 0, voted: false });

  r = await call(baseUrl, `/api/reviews/${reviewA}/report`, reqJson('POST', { reason: 'fake' }, USER_B));
  assert.equal(r.status, 201);

  r = await call(baseUrl, `/api/reviews/${reviewA}`, reqJson('DELETE', undefined, USER_B));
  assert.equal(r.status, 403);

  r = await call(baseUrl, `/api/reviews/${reviewA}`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 200);

  r = await call(baseUrl, '/api/colleges/test-college/reviews');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.averages.overall, 3);

  r = await call(baseUrl, `/api/reviews/${reviewB}/helpful`, reqJson('POST', {}, USER_A));
  assert.equal(r.body.helpful_count, 1);

  r = await call(baseUrl, `/api/reviews/${UNKNOWN_ID}/helpful`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/colleges/no-such-college/reviews', reqJson('POST', { rating: 5 }, USER_A));
  assert.equal(r.status, 404);
});

test('reviews: averages are null when a college has no reviews', async () => {
  const r = await call(baseUrl, '/api/colleges/test-college-2/reviews');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 0);
  assert.deepEqual(r.body.averages, {
    overall: null, academics: null, faculty: null, placements: null, hostel: null,
    mess: null, infrastructure: null, campus: null, student_life: null, administration: null,
  });
});

test('college detail includes review averages, category ratings and helpful_count', async () => {
  const [review] = fake.seed('reviews', [
    {
      college_id: COLLEGE_ID, user_id: USER_A, rating: 5, rating_academics: 4,
      rating_hostel: 3, title: 'Great', body: 'Loved it', verified_enrolment: true,
    },
  ]);
  fake.seed('review_helpful_votes', [{ review_id: review.id as string, user_id: USER_B }]);

  const r = await call(baseUrl, '/api/colleges/test-college');
  assert.equal(r.status, 200);
  assert.equal(r.body.reviews.length, 1);
  assert.equal(r.body.reviews[0].rating_academics, 4);
  assert.equal(r.body.reviews[0].verified_enrolment, true);
  assert.equal(r.body.reviews[0].helpful_count, 1);
  assert.equal(r.body.averages.overall, 5);
  assert.equal(r.body.averages.academics, 4);
  assert.equal(r.body.averages.hostel, 3);
  assert.equal(r.body.averages.faculty, null);
});
