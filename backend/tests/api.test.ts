/**
 * API smoke tests — run with `npm test`.
 * Boots the real app with NO Supabase env configured and verifies the
 * contract's error behaviour using the global fetch API (Node >= 18).
 * No network, no database, no secrets involved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app';
import { resetSupabaseCache } from '../src/lib/supabase';

// Guarantee the "not configured" path regardless of the shell env.
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
resetSupabaseCache();

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']> | null = null;

test.before(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server!.address();
      if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => {
    if (server) server.close(() => resolve());
    else resolve();
  });
});

test('GET /api/health returns 200 { ok: true }', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test('GET /api/colleges without Supabase env returns 503', async () => {
  const res = await fetch(`${baseUrl}/api/colleges`);
  assert.equal(res.status, 503);
  const body = (await res.json()) as { error?: string };
  assert.equal(body.error, 'Service not configured');
});

test('GET /api/courses without Supabase env returns 503', async () => {
  const res = await fetch(`${baseUrl}/api/courses`);
  assert.equal(res.status, 503);
});

test('GET /api/compare with 1 id returns 400', async () => {
  const res = await fetch(`${baseUrl}/api/compare?ids=550e8400-e29b-41d4-a716-446655440000`);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: string };
  assert.ok(body.error);
});

test('GET /api/compare with no ids returns 400', async () => {
  const res = await fetch(`${baseUrl}/api/compare`);
  assert.equal(res.status, 400);
});

test('GET /api/compare with 6 ids returns 400', async () => {
  const ids = Array.from({ length: 6 }, (_, i) => `550e8400-e29b-41d4-a716-44665544000${i}`).join(',');
  const res = await fetch(`${baseUrl}/api/compare?ids=${ids}`);
  assert.equal(res.status, 400);
});

test('GET /api/colleges with invalid sort returns 400', async () => {
  const res = await fetch(`${baseUrl}/api/colleges?sort=bogus`);
  assert.equal(res.status, 400);
});

test('GET /api/saved without token returns 401 (auth runs before the 503)', async () => {
  const res = await fetch(`${baseUrl}/api/saved`);
  assert.equal(res.status, 401);
});

test('GET /api/comparisons without token returns 401', async () => {
  const res = await fetch(`${baseUrl}/api/comparisons`);
  assert.equal(res.status, 401);
});

// Phase 2 — networking routes (no Supabase env here, so protected routes
// 401 before the 503 and public routes 503 / 400 on bad query params).
test('Phase 2 protected routes return 401 without a token', async () => {
  const checks: Array<[string, RequestInit?]> = [
    ['/api/profile/me', { method: 'GET' }],
    ['/api/verification/me', { method: 'GET' }],
    ['/api/connections', { method: 'GET' }],
    ['/api/conversations', { method: 'GET' }],
    ['/api/connections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ addressee_id: '11111111-1111-4111-8111-111111111111' }) }],
    ['/api/conversations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: '11111111-1111-4111-8111-111111111111' }) }],
    ['/api/posts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'hi' }) }],
    ['/api/verification', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }],
    ['/api/reports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target_type: 'post', target_id: '11111111-1111-4111-8111-111111111111', reason: 'spam' }) }],
    ['/api/colleges/test-college/reviews', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rating: 5 }) }],
  ];
  for (const [path, init] of checks) {
    const res = await fetch(`${baseUrl}${path}`, init);
    assert.equal(res.status, 401, `${path} should be 401`);
  }
});

test('GET /api/students without Supabase env returns 503', async () => {
  const res = await fetch(`${baseUrl}/api/students`);
  assert.equal(res.status, 503);
});

test('GET /api/posts without Supabase env returns 503', async () => {
  const res = await fetch(`${baseUrl}/api/posts`);
  assert.equal(res.status, 503);
});

test('Phase 2 public routes reject invalid query params with 400', async () => {
  const paths = [
    '/api/students?year=99',
    '/api/students?college_id=nope',
    '/api/posts?sort=bogus',
    '/api/colleges/x/reviews?page=0',
    '/api/colleges/x/reviews?limit=101',
  ];
  for (const path of paths) {
    const res = await fetch(`${baseUrl}${path}`);
    assert.equal(res.status, 400, path);
  }
});

test('unknown route returns 404 { error }', async () => {
  const res = await fetch(`${baseUrl}/api/nope`);
  assert.equal(res.status, 404);
  const body = (await res.json()) as { error?: string };
  assert.ok(body.error);
});
