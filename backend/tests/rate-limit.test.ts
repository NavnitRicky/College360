/**
 * Rate limiting behind Render/Vercel's proxy: each visitor IP must get its
 * own budget (trust proxy), and health checks must never be limited.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootTestApp, closeServer, newFake, type TestServer } from './test-helpers';

let baseUrl = '';
let server: TestServer;

before(async () => {
  ({ baseUrl, server } = await bootTestApp(newFake()));
});
after(async () => {
  await closeServer(server);
});

test('health checks are exempt from the API rate limit', async () => {
  for (let i = 0; i < 105; i++) {
    const res = await fetch(`${baseUrl}/api/health`, {
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    assert.equal(res.status, 200);
  }
});

test('one visitor exhausting their budget does not block another visitor', async () => {
  const hit = (ip: string) =>
    fetch(`${baseUrl}/api/no-such-route`, { headers: { 'x-forwarded-for': ip } });

  for (let i = 0; i < 100; i++) {
    const res = await hit('203.0.113.20');
    assert.equal(res.status, 404);
  }
  const blocked = await hit('203.0.113.20');
  assert.equal(blocked.status, 429);

  const otherVisitor = await hit('203.0.113.21');
  assert.equal(otherVisitor.status, 404);
});
