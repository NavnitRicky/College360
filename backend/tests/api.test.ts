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

test('unknown route returns 404 { error }', async () => {
  const res = await fetch(`${baseUrl}/api/nope`);
  assert.equal(res.status, 404);
  const body = (await res.json()) as { error?: string };
  assert.ok(body.error);
});
