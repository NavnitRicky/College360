/**
 * Shared setup for the Phase 2 networking tests: fixed UUIDs, fake-token
 * auth headers, base seed data, and an app booted against the in-memory
 * fake Supabase (see fake-supabase.ts). Each test file boots its own app
 * so the 100 req / 15 min rate limit is per file.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { createApp } from '../src/app';
import { resetSupabaseCache, setSupabaseClientForTests } from '../src/lib/supabase';
import { createFakeSupabase, type FakeSupabase } from './fake-supabase';

export const USER_A = '11111111-1111-4111-8111-111111111111';
export const USER_B = '22222222-2222-4222-8222-222222222222';
export const USER_C = '33333333-3333-4333-8333-333333333333';
export const UNKNOWN_USER = '99999999-9999-4999-8999-999999999999';
export const UNKNOWN_ID = '99999999-9999-4999-8999-999999999998';
export const COLLEGE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const COLLEGE2_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

export const token = (userId: string): string => `fake-token-${userId}`;
export const authHeader = (userId: string): Record<string, string> => ({
  Authorization: `Bearer ${token(userId)}`,
});

/** Colleges + public profiles for A/B, a private profile + alumni row for C. */
export function seedBase(fake: FakeSupabase): void {
  fake.seed('colleges', [
    // Audit + Redesign: the shared fixture colleges are participating
    // (011 defaults new rows to false), so the existing admissions
    // tests that create applications keep working; tests for the
    // participating gate seed their own non-participating college.
    { id: COLLEGE_ID, name: 'Test College', slug: 'test-college', type: 'government', state: 'Test State', city: 'Test City', participating: true },
    { id: COLLEGE2_ID, name: 'Second College', slug: 'test-college-2', type: 'private', state: 'Test State', city: 'Other City', participating: true },
  ]);
  fake.seed('student_profiles', [
    {
      user_id: USER_A, full_name: 'Aarav Sharma', college_id: COLLEGE_ID,
      course: 'B.Tech Computer Science', branch: 'CSE', academic_year: 2, graduation_year: 2027,
      bio: 'Hello', skills: ['React'], interests: ['Music'], achievements: 'Topper',
      avatar_url: 'https://example.com/a.png', is_public: true, verified: false,
    },
    {
      user_id: USER_B, full_name: 'Bina Patel', college_id: COLLEGE_ID,
      course: 'MBBS', branch: 'Medicine', academic_year: 3, graduation_year: 2026,
      bio: 'Med student', skills: ['Biology'], interests: ['Reading'], achievements: null,
      avatar_url: null, is_public: true, verified: true,
    },
    {
      user_id: USER_C, full_name: 'Chetan Rao', college_id: COLLEGE_ID,
      course: 'BBA', branch: 'Management', academic_year: 1, graduation_year: 2028,
      bio: null, skills: [], interests: [], achievements: null,
      avatar_url: null, is_public: false, verified: false,
    },
  ]);
  fake.seed('alumni_profiles', [
    { user_id: USER_C, college_id: COLLEGE_ID, graduation_year: 2024, current_position: 'Engineer', company: 'Acme', bio: 'Alumnus', verified: true },
  ]);
}

export function newFake(): FakeSupabase {
  return createFakeSupabase();
}

export type TestServer = ReturnType<ReturnType<typeof createApp>['listen']>;

export async function bootTestApp(fake: FakeSupabase): Promise<{ baseUrl: string; server: TestServer }> {
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  resetSupabaseCache();
  setSupabaseClientForTests(fake as unknown as SupabaseClient);
  const app = createApp();
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address();
      if (typeof addr === 'object' && addr) resolve({ baseUrl: `http://127.0.0.1:${addr.port}`, server });
    });
  });
}

export async function closeServer(server: TestServer): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  resetSupabaseCache();
}

export interface CallResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export async function call(baseUrl: string, path: string, init?: RequestInit): Promise<CallResult> {
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

/** JSON request init, optionally authed as a test user. */
export function reqJson(method: string, data?: unknown, userId?: string): RequestInit {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (userId) Object.assign(headers, authHeader(userId));
  return { method, headers, body: data === undefined ? undefined : JSON.stringify(data) };
}

/** GET init, optionally authed as a test user. */
export function reqGet(userId?: string): RequestInit {
  return userId ? { headers: authHeader(userId) } : {};
}
