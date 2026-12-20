/**
 * Delivered receipts (migration 020): POST /api/conversations/:id/delivered
 * marks the other participant's undelivered messages delivered_at = now,
 * so the sender's status can move sent -> delivered -> read. The read
 * endpoint also stamps delivered_at (read implies delivered).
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

async function seedConversation(): Promise<string> {
  fake.seed('student_connections', [{ requester_id: USER_A, addressee_id: USER_B, status: 'accepted' }]);
  const created = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.equal(created.status, 201, `conversation create failed: ${JSON.stringify(created.body)}`);
  const convId = created.body.id as string;
  let r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'Hi Bina' }, USER_A));
  assert.equal(r.status, 201);
  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'Hi Aarav' }, USER_B));
  assert.equal(r.status, 201);
  return convId;
}

async function messagesByBody(userId: string, convId: string): Promise<Map<string, Record<string, unknown>>> {
  const r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqGet(userId));
  assert.equal(r.status, 200);
  return new Map((r.body.data as Array<Record<string, unknown>>).map((m) => [m.body as string, m]));
}

test('delivered endpoint marks only the other participant\'s undelivered messages', async () => {
  const convId = await seedConversation();

  const r = await call(baseUrl, `/api/conversations/${convId}/delivered`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.marked, 1);

  const byBody = await messagesByBody(USER_A, convId);
  assert.ok(byBody.get('Hi Aarav')?.delivered_at, 'B message should be delivered');
  assert.equal(byBody.get('Hi Aarav')?.read_at ?? null, null, 'delivered is not read');
  assert.equal(byBody.get('Hi Bina')?.delivered_at ?? null, null, 'own message untouched');

  // Idempotent.
  const again = await call(baseUrl, `/api/conversations/${convId}/delivered`, reqJson('POST', {}, USER_A));
  assert.equal(again.status, 200);
  assert.equal(again.body.marked, 0);
});

test('read endpoint also stamps delivered_at (read implies delivered)', async () => {
  const convId = await seedConversation();

  const r = await call(baseUrl, `/api/conversations/${convId}/read`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 200);
  assert.equal(r.body.marked, 1);

  const byBody = await messagesByBody(USER_B, convId);
  assert.ok(byBody.get('Hi Bina')?.read_at, 'A message should be read');
  assert.ok(byBody.get('Hi Bina')?.delivered_at, 'A message should also be delivered');
  assert.equal(byBody.get('Hi Aarav')?.delivered_at ?? null, null, 'own message untouched');
});

test('delivered endpoint returns 404 for non-participants and unknown conversations, 400 for bad id', async () => {
  const convId = await seedConversation();

  let r = await call(baseUrl, `/api/conversations/${convId}/delivered`, reqJson('POST', {}, USER_C));
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/conversations/${UNKNOWN_ID}/delivered`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 404);

  r = await call(baseUrl, '/api/conversations/not-a-uuid/delivered', reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);
});

test('delivered endpoint requires auth', async () => {
  const convId = await seedConversation();
  const r = await call(baseUrl, `/api/conversations/${convId}/delivered`, reqJson('POST', {}));
  assert.equal(r.status, 401);
  assert.ok(r.body.error);
});
