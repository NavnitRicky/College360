/**
 * Read-marking fix (Phase 2 gap): fetching messages does not mark them
 * read, so POST /api/conversations/:id/read marks the other participant's
 * unread messages and unread_count drops on the next GET /api/conversations.
 * Runs against the in-memory fake Supabase (see fake-supabase.ts).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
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
  fake.seed('student_connections', [{ requester_id: a, addressee_id: b, status: 'accepted' }]);
}

/** A conversation between A and B with one message each way. */
async function seedConversation(): Promise<string> {
  seedAcceptedConnection(USER_A, USER_B);
  const created = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(created.status, 201, `conversation create failed: ${JSON.stringify(created.body)}`);
  const convId = created.body.id as string;
  let r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'Hi Bina' }, USER_A));
  assert.equal(r.status, 201);
  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'Hi Aarav' }, USER_B));
  assert.equal(r.status, 201);
  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'How are you?' }, USER_B));
  assert.equal(r.status, 201);
  return convId;
}

async function unreadCount(userId: string, convId: string): Promise<number> {
  const r = await call(baseUrl, '/api/conversations', reqGet(userId));
  assert.equal(r.status, 200);
  const conv = (r.body.data as Array<{ id: string; unread_count: number }>).find((c) => c.id === convId);
  assert.ok(conv, 'conversation missing from list');
  return conv.unread_count;
}

test('read endpoint marks only the other participant\'s unread messages', async () => {
  const convId = await seedConversation();

  // A has 2 unread (B's two messages); B has 1 unread (A's message).
  assert.equal(await unreadCount(USER_A, convId), 2);
  assert.equal(await unreadCount(USER_B, convId), 1);

  const r = await call(baseUrl, `/api/conversations/${convId}/read`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.marked, 2);

  // A's own message is untouched (read_at stays null/absent); B's messages now carry read_at.
  const msgs = await call(baseUrl, `/api/conversations/${convId}/messages`, reqGet(USER_A));
  assert.equal(msgs.status, 200);
  const byBody = new Map((msgs.body.data as Array<Record<string, unknown>>).map((m) => [m.body as string, m]));
  assert.equal(byBody.get('Hi Bina')?.read_at ?? null, null);
  assert.ok(byBody.get('Hi Aarav')?.read_at, 'B message should be marked read');
  assert.ok(byBody.get('How are you?')?.read_at, 'B message should be marked read');

  // Second read marks nothing — idempotent.
  const again = await call(baseUrl, `/api/conversations/${convId}/read`, reqJson('POST', {}, USER_A));
  assert.equal(again.status, 200);
  assert.equal(again.body.marked, 0);

  // B's unread count is unchanged (A's message is still unread by B).
  assert.equal(await unreadCount(USER_B, convId), 1);
});

test('unread_count drops on subsequent GET /api/conversations after marking read', async () => {
  const convId = await seedConversation();
  assert.equal(await unreadCount(USER_A, convId), 2);

  const r = await call(baseUrl, `/api/conversations/${convId}/read`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.marked, 2);

  assert.equal(await unreadCount(USER_A, convId), 0);
});

test('read endpoint returns 404 for non-participants and unknown conversations', async () => {
  const convId = await seedConversation();

  let r = await call(baseUrl, `/api/conversations/${convId}/read`, reqJson('POST', {}, USER_C));
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/conversations/${UNKNOWN_ID}/read`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/conversations/not-a-uuid/read', reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);
});

test('read endpoint requires auth', async () => {
  const convId = await seedConversation();
  const r = await call(baseUrl, `/api/conversations/${convId}/read`, reqJson('POST', {}));
  assert.equal(r.status, 401);
  assert.ok(r.body.error);
});

test('read on an empty conversation marks zero', async () => {
  seedAcceptedConnection(USER_A, USER_B);
  const created = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(created.status, 201);
  const r = await call(baseUrl, `/api/conversations/${created.body.id}/read`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.marked, 0);
});
