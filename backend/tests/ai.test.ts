/**
 * Phase 6 AI assistant tests — status, unconfigured 503, validation,
 * grounded retrieval (mocked Groq fetch — the real API is never called),
 * no-invention system prompt, and Groq failure → 502.
 *
 * The AI router is NOT mounted in src/app.ts yet (integration is a
 * parent-owned step), so these tests boot a minimal Express app mounting
 * only aiRouter, against the in-memory fake Supabase (see fake-supabase.ts).
 * global fetch is wrapped — not replaced outright — so the test HTTP calls
 * to the local server still work; only api.groq.com requests are mocked.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { aiRouter, SYSTEM_PROMPT } from '../src/routes/ai';
import { resetSupabaseCache, setSupabaseClientForTests } from '../src/lib/supabase';
import { createFakeSupabase, type FakeSupabase } from './fake-supabase';
import { USER_A, call, reqGet, reqJson, type TestServer } from './test-helpers';

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;
const originalFetch = globalThis.fetch;

/** Parsed Groq request bodies captured by the mock. */
let groqCalls: Array<Record<string, unknown>> = [];

/** Mock only api.groq.com; delegate every other fetch to the real one. */
function installGroqMock(ok: boolean, replyText = 'Mocked assistant reply.'): void {
  groqCalls = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.groq.com/')) {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      groqCalls.push(body as Record<string, unknown>);
      if (!ok) {
        return new Response(JSON.stringify({ error: { message: 'provider-secret-detail' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: replyText } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return originalFetch(input as Parameters<typeof fetch>[0], init);
  }) as typeof fetch;
}

function bootAiApp(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use('/api/ai', aiRouter);
  return new Promise((resolve) => {
    const s = app.listen(0, () => {
      const addr = s.address();
      if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
      server = s as unknown as TestServer;
      resolve();
    });
  });
}

test.before(async () => {
  fake = createFakeSupabase();
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  resetSupabaseCache();
  setSupabaseClientForTests(fake as unknown as SupabaseClient);
  await bootAiApp();
});

test.beforeEach(() => {
  fake.reset();
  delete process.env.GROQ_API_KEY;
  globalThis.fetch = originalFetch;
  groqCalls = [];
  // Colleges: one officially verified, one demo (sample numerics).
  const [iitb] = fake.seed('colleges', [
    {
      name: 'Indian Institute of Technology Bombay', slug: 'iit-bombay', type: 'government',
      state: 'Maharashtra', city: 'Mumbai', nirf_rank: 3, naac_grade: 'A++',
      verification_status: 'officially_verified',
    },
  ]);
  const [bits] = fake.seed('colleges', [
    {
      name: 'Birla Institute of Technology and Science, Pilani', slug: 'bits-pilani', type: 'private',
      state: 'Rajasthan', city: 'Pilani', nirf_rank: 25, naac_grade: 'A',
      verification_status: 'demo',
    },
  ]);
  const [btech] = fake.seed('courses', [
    { name: 'B.Tech Computer Science', category: 'Engineering', degree: 'B.Tech', duration_years: 4 },
  ]);
  fake.seed('college_courses', [
    { college_id: iitb.id, course_id: btech.id, fees_annual: 250000, verification_status: 'officially_verified' },
    { college_id: bits.id, course_id: btech.id, fees_annual: 500000, verification_status: 'demo' },
  ]);
  fake.seed('placement_reports', [
    {
      college_id: iitb.id, academic_year: '2024', placement_percentage: 95,
      highest_package_lpa: 100, average_package_lpa: 25, verification_status: 'officially_verified',
    },
    {
      college_id: bits.id, academic_year: '2024', placement_percentage: 90,
      highest_package_lpa: 80, average_package_lpa: 20, verification_status: 'demo',
    },
  ]);
  fake.seed('entrance_exams', [
    { name: 'JEE Main', slug: 'jee-main', conducting_body: 'NTA', verification_status: 'demo' },
    { name: 'NEET', slug: 'neet', conducting_body: 'NTA', verification_status: 'demo' },
  ]);
  fake.seed('scholarships', [
    {
      name: 'National Scholarship', provider: 'Govt of India', category: 'Merit',
      eligibility: 'Merit-based', deadline: '2026-03-31', official_link: 'https://example.com/nsp',
      verification_status: 'demo',
    },
  ]);
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  if (server) {
    await new Promise<void>((resolve) => {
      (server as unknown as { close: (cb: () => void) => void }).close(() => resolve());
    });
    resetSupabaseCache();
  }
});

test('GET /api/ai/status reports configured only when GROQ_API_KEY is set', async () => {
  let r = await call(baseUrl, '/api/ai/status');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { configured: false });

  process.env.GROQ_API_KEY = 'test-key';
  r = await call(baseUrl, '/api/ai/status');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { configured: true });
});

test('POST /api/ai/chat returns 503 when Groq is not configured', async () => {
  const r = await call(baseUrl, '/api/ai/chat', reqJson('POST', { message: 'Hello' }, USER_A));
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'AI is not configured yet. Set GROQ_API_KEY to enable the assistant.');
});

test('POST /api/ai/chat requires auth', async () => {
  process.env.GROQ_API_KEY = 'test-key';
  const r = await call(baseUrl, '/api/ai/chat', reqJson('POST', { message: 'Hello' }));
  assert.equal(r.status, 401);
});

test('POST /api/ai/chat validates the body', async () => {
  process.env.GROQ_API_KEY = 'test-key';
  const checks: Array<Record<string, unknown>> = [
    { message: '' },
    { message: '   ' },
    { message: 'x'.repeat(2001) },
    { message: 'hi', history: Array.from({ length: 11 }, () => ({ role: 'user', content: 'hi' })) },
    { message: 'hi', history: [{ role: 'system', content: 'hi' }] },
  ];
  for (const body of checks) {
    const r = await call(baseUrl, '/api/ai/chat', reqJson('POST', body, USER_A));
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok(r.body.error);
  }
});

test('chat grounds the prompt in retrieved rows and returns sources', async () => {
  process.env.GROQ_API_KEY = 'test-key';
  installGroqMock(true, 'IIT Bombay offers B.Tech Computer Science.');

  const r = await call(
    baseUrl,
    '/api/ai/chat',
    reqJson('POST', { message: 'Tell me about IIT Bombay B.Tech Computer Science fees and placements' }, USER_A),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.reply, 'IIT Bombay offers B.Tech Computer Science.');
  assert.ok(Array.isArray(r.body.sources), 'sources must be an array');

  const sourceNames = (r.body.sources as Array<{ type: string; name: string }>).map((s) => `${s.type}:${s.name}`);
  assert.ok(sourceNames.some((s) => s.startsWith('college:Indian Institute of Technology Bombay')), sourceNames.join(', '));
  assert.ok(sourceNames.some((s) => s.startsWith('placement:')), sourceNames.join(', '));
  assert.ok(sourceNames.some((s) => s.startsWith('course:')), sourceNames.join(', '));

  // The system prompt sent to Groq must contain the retrieved rows.
  assert.equal(groqCalls.length, 1);
  const sent = groqCalls[0].messages as Array<{ role: string; content: string }>;
  assert.equal(sent[0].role, 'system');
  assert.ok(sent[0].content.includes('Indian Institute of Technology Bombay'), 'grounding must name the college');
  assert.ok(sent[0].content.includes('2,50,000'), 'grounding must include the retrieved fee (₹2,50,000)');
  assert.ok(sent[0].content.includes('95'), 'grounding must include the retrieved placement %');
  assert.equal(sent[sent.length - 1].role, 'user');
  assert.ok(sent[sent.length - 1].content.includes('IIT Bombay'));
  // Model + grounding knobs from the brief.
  assert.equal(groqCalls[0].model, 'openai/gpt-oss-120b');
  assert.equal(groqCalls[0].temperature, 0.2);

  // Demo rows are labelled NOT verified in the grounding text.
  installGroqMock(true, 'Demo note.');
  const r2 = await call(
    baseUrl,
    '/api/ai/chat',
    reqJson('POST', { message: 'What are the placements at BITS Pilani?' }, USER_A),
  );
  assert.equal(r2.status, 200);
  const sent2 = (groqCalls[groqCalls.length - 1].messages as Array<{ role: string; content: string }>)[0].content;
  assert.ok(sent2.includes('Birla Institute of Technology and Science, Pilani'));
  assert.ok(sent2.includes('NOT verified'), 'demo placement rows must be labelled NOT verified');
});

test('chat passes history through to Groq (max 10 turns)', async () => {
  process.env.GROQ_API_KEY = 'test-key';
  installGroqMock(true, 'Follow-up answer.');
  const history = [
    { role: 'user', content: 'Which colleges offer B.Tech?' },
    { role: 'assistant', content: 'IIT Bombay does.' },
  ];
  const r = await call(baseUrl, '/api/ai/chat', reqJson('POST', { message: 'What are its fees?', history }, USER_A));
  assert.equal(r.status, 200);
  const sent = groqCalls[0].messages as Array<{ role: string; content: string }>;
  assert.deepEqual(
    sent.slice(1, 3),
    [
      { role: 'user', content: 'Which colleges offer B.Tech?' },
      { role: 'assistant', content: 'IIT Bombay does.' },
    ],
  );
  assert.equal(sent[3].content, 'What are its fees?');
});

test('system prompt carries the no-invention / grounded-only rules', () => {
  assert.ok(SYSTEM_PROMPT.includes('Answer ONLY using the verified platform data'), SYSTEM_PROMPT);
  assert.ok(/never invent/i.test(SYSTEM_PROMPT), SYSTEM_PROMPT);
  assert.ok(SYSTEM_PROMPT.includes('Sources'), SYSTEM_PROMPT);
  assert.ok(/demo\/sample data as verified/i.test(SYSTEM_PROMPT), SYSTEM_PROMPT);
  assert.ok(/explicitly/i.test(SYSTEM_PROMPT), SYSTEM_PROMPT);
});

test('Groq non-200 returns a generic 502 and never leaks the provider error', async () => {
  process.env.GROQ_API_KEY = 'test-key';
  installGroqMock(false);
  const r = await call(baseUrl, '/api/ai/chat', reqJson('POST', { message: 'Hello' }, USER_A));
  assert.equal(r.status, 502);
  assert.equal(r.body.error, 'AI service is unavailable right now, please try again');
  assert.ok(!JSON.stringify(r.body).includes('provider-secret-detail'), 'provider error body must not leak');
});

test('chat returns 503 when Supabase is not configured', async () => {
  process.env.GROQ_API_KEY = 'test-key';
  // Drop the fake client: getSupabase() now returns null (no env vars).
  resetSupabaseCache();
  const r = await call(baseUrl, '/api/ai/chat', reqJson('POST', { message: 'Hello' }, USER_A));
  assert.equal(r.status, 503);
  assert.ok(r.body.error);
  // Restore the fake for any later test.
  setSupabaseClientForTests(fake as unknown as SupabaseClient);
});
