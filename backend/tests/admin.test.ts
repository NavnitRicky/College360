/**
 * Phase 5 admin tests — college admin + super admin dashboards.
 * Runs against the in-memory fake Supabase (see fake-supabase.ts):
 * fake-token-<uuid> verifies as that user, with email <uuid>@example.com.
 *
 * NOTE: app.ts is owned by the integration step and does NOT mount the
 * admin routers yet, so these tests mount collegeAdminRouter /
 * superAdminRouter on a test-only Express app at the same paths
 * (/api/college-admin, /api/admin) instead of using bootTestApp().
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resetSupabaseCache, setSupabaseClientForTests } from '../src/lib/supabase';
import { createFakeSupabase, type FakeSupabase } from './fake-supabase';
import { isSuperAdminEmail } from '../src/middleware/requireAdmin';
import { collegeAdminRouter } from '../src/routes/collegeAdmin';
import { superAdminRouter } from '../src/routes/superAdmin';
import {
  COLLEGE2_ID,
  COLLEGE_ID,
  USER_A,
  USER_B,
  USER_C,
  call,
  closeServer,
  reqGet,
  reqJson,
  seedBase,
  type TestServer,
} from './test-helpers';

const APP_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const APP2_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const REVIEW_ID = 'aaaaaaaa-0000-4000-8000-000000000003';
const POST_ID = 'aaaaaaaa-0000-4000-8000-000000000004';
const REPORT_ID = 'aaaaaaaa-0000-4000-8000-000000000005';
const REVIEW_REPORT_ID = 'aaaaaaaa-0000-4000-8000-000000000006';
const VER_ID = 'aaaaaaaa-0000-4000-8000-000000000007';
const VER2_ID = 'aaaaaaaa-0000-4000-8000-000000000008';
const INST_VER_ID = 'aaaaaaaa-0000-4000-8000-000000000009';
const PAYMENT_ID = 'aaaaaaaa-0000-4000-8000-00000000000a';
const COURSE_ID = 'aaaaaaaa-0000-4000-8000-00000000000b';

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;

async function bootAdminApp(f: FakeSupabase): Promise<void> {
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPER_ADMIN_EMAILS = `${USER_A}@example.com`;
  resetSupabaseCache();
  setSupabaseClientForTests(f as unknown as SupabaseClient);
  const app = express();
  app.use(express.json());
  app.use('/api/college-admin', collegeAdminRouter);
  app.use('/api/admin', superAdminRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = (server as unknown as ReturnType<typeof app.listen>).address();
      if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

function seedAdmin(): void {
  seedBase(fake);
  fake.seed('college_admins', [{ college_id: COLLEGE_ID, user_id: USER_B, role: 'admin' }]);
  fake.seed('courses', [{ id: COURSE_ID, name: 'B.Tech Computer Science', category: 'Engineering', degree: 'B.Tech' }]);
  fake.seed('college_courses', [{ college_id: COLLEGE_ID, course_id: COURSE_ID, fees_annual: 100000 }]);
  fake.seed('reviews', [
    { id: REVIEW_ID, college_id: COLLEGE_ID, user_id: USER_A, rating: 4, title: 'Good', body: 'Nice college' },
  ]);
  fake.seed('community_posts', [{ id: POST_ID, author_id: USER_C, body: 'Reported post' }]);
  fake.seed('reports', [
    { id: REPORT_ID, reporter_id: USER_A, target_type: 'post', target_id: POST_ID, reason: 'spam', status: 'pending' },
  ]);
  fake.seed('review_reports', [
    { id: REVIEW_REPORT_ID, review_id: REVIEW_ID, reporter_id: USER_A, reason: 'rude', status: 'pending' },
  ]);
  fake.seed('student_verifications', [
    { id: VER_ID, user_id: USER_A, college_id: COLLEGE_ID, status: 'pending' },
    { id: VER2_ID, user_id: USER_B, college_id: COLLEGE_ID, status: 'pending' },
  ]);
  fake.seed('institution_verifications', [
    { id: INST_VER_ID, college_id: COLLEGE_ID, requested_by: USER_B, status: 'pending', documents: [] },
  ]);
  fake.seed('applications', [
    { id: APP_ID, college_id: COLLEGE_ID, user_id: USER_A, status: 'submitted' },
    { id: APP2_ID, college_id: COLLEGE_ID, user_id: USER_B, status: 'under_review' },
  ]);
  fake.seed('payments', [{ id: PAYMENT_ID, user_id: USER_A, amount: 50000, status: 'paid', purpose: 'mentoring' }]);
}

test.before(async () => {
  fake = createFakeSupabase();
  await bootAdminApp(fake);
});

test.beforeEach(() => {
  fake.reset();
  seedAdmin();
});

test.after(async () => {
  if (server) await closeServer(server);
  delete process.env.SUPER_ADMIN_EMAILS;
});

function auditActions(): string[] {
  return (fake.store['audit_logs'] ?? []).map((r) => String(r.action));
}

// --- isSuperAdminEmail -------------------------------------------------------
test('isSuperAdminEmail matches case-insensitively and trims whitespace', () => {
  assert.equal(isSuperAdminEmail(`${USER_A}@example.com`), true);
  assert.equal(isSuperAdminEmail(`  ${USER_A}@EXAMPLE.COM  `), true);
  assert.equal(isSuperAdminEmail(`${USER_B}@example.com`), false);
  assert.equal(isSuperAdminEmail(null), false);
  assert.equal(isSuperAdminEmail(undefined), false);
  assert.equal(isSuperAdminEmail(''), false);
});

// --- Super admin gate -------------------------------------------------------
test('super admin routes return 401 without a token and 403 for normal users', async () => {
  const { status, body } = await call(baseUrl, '/api/admin/overview');
  assert.equal(status, 401);
  assert.ok(body.error);

  const forbidden = await call(baseUrl, '/api/admin/overview', reqGet(USER_C));
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'Super admin access required');

  const ok = await call(baseUrl, '/api/admin/overview', reqGet(USER_A));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.colleges, 2);
  assert.equal(ok.body.users, 4); // 3 student_profiles + 1 alumni_profile
  assert.equal(ok.body.pending_student_verifications, 2);
  assert.equal(ok.body.open_reports, 2);
  assert.equal(ok.body.applications, 2);
  assert.equal(ok.body.payments_by_status.paid.count, 1);
  assert.equal(ok.body.payments_by_status.paid.total_amount, 50000);
});

test('GET /api/admin/settings never leaks env values', async () => {
  const { status, body } = await call(baseUrl, '/api/admin/settings', reqGet(USER_A));
  assert.equal(status, 200);
  assert.equal(body.superAdminConfigured, true);
  assert.ok(!('SUPER_ADMIN_EMAILS' in body));
  assert.ok(!JSON.stringify(body).includes('example.com'));
});

// --- College admin gate -----------------------------------------------------
test('college admin can access their own college but not another college', async () => {
  const own = await call(baseUrl, `/api/college-admin/${COLLEGE_ID}/overview`, reqGet(USER_B));
  assert.equal(own.status, 200);
  assert.equal(own.body.counts.courses, 1);
  assert.equal(own.body.counts.reviews, 1);
  assert.equal(own.body.counts.applications, 2);
  assert.equal(own.body.latest_applications.length, 2);

  const other = await call(baseUrl, `/api/college-admin/${COLLEGE2_ID}/overview`, reqGet(USER_B));
  assert.equal(other.status, 403);

  const stranger = await call(baseUrl, `/api/college-admin/${COLLEGE_ID}/overview`, reqGet(USER_C));
  assert.equal(stranger.status, 403);

  const anon = await call(baseUrl, `/api/college-admin/${COLLEGE_ID}/overview`);
  assert.equal(anon.status, 401);
});

// --- Verification flows -----------------------------------------------------
test('student verification approve sets verified, reject clears it', async () => {
  const approve = await call(
    baseUrl,
    `/api/admin/verifications/${VER_ID}/review`,
    reqJson('POST', { status: 'approved' }, USER_A),
  );
  assert.equal(approve.status, 200);
  assert.equal(approve.body.status, 'approved');
  const profileA = fake.store['student_profiles']?.find((r) => r.user_id === USER_A);
  assert.equal(profileA?.verified, true);

  const reject = await call(
    baseUrl,
    `/api/admin/verifications/${VER2_ID}/review`,
    reqJson('POST', { status: 'rejected', reason: 'Unclear document' }, USER_A),
  );
  assert.equal(reject.status, 200);
  const profileB = fake.store['student_profiles']?.find((r) => r.user_id === USER_B);
  assert.equal(profileB?.verified, false);
  assert.ok(auditActions().includes('student.verification.approved'));
  assert.ok(auditActions().includes('student.verification.rejected'));
});

test('college verify approve sets officially_verified, reject sets rejected', async () => {
  const approve = await call(
    baseUrl,
    `/api/admin/colleges/${COLLEGE_ID}/verify`,
    reqJson('POST', { status: 'approved' }, USER_A),
  );
  assert.equal(approve.status, 200);
  assert.equal(approve.body.verification_status, 'officially_verified');
  // Public card reads verification_label — approve must sync it too.
  assert.equal(approve.body.verification_label, 'verified_official');
  assert.ok(approve.body.verified_at);

  const bad = await call(
    baseUrl,
    `/api/admin/colleges/${COLLEGE_ID}/verify`,
    reqJson('POST', { status: 'maybe' }, USER_A),
  );
  assert.equal(bad.status, 400);

  const reject = await call(
    baseUrl,
    `/api/admin/colleges/${COLLEGE2_ID}/verify`,
    reqJson('POST', { status: 'rejected', reason: 'Unverifiable claims' }, USER_A),
  );
  assert.equal(reject.status, 200);
  assert.equal(reject.body.verification_status, 'rejected');
  assert.equal(reject.body.verification_label, null);
});

test('institution verification review updates the college status', async () => {
  const { status, body } = await call(
    baseUrl,
    `/api/admin/institution-verifications/${INST_VER_ID}/review`,
    reqJson('POST', { status: 'approved' }, USER_A),
  );
  assert.equal(status, 200);
  assert.equal(body.status, 'approved');
  const college = fake.store['colleges']?.find((r) => r.id === COLLEGE_ID);
  assert.equal(college?.verification_status, 'officially_verified');
  assert.ok(auditActions().includes('institution.verification.approved'));
});

// --- Report review + delete-content ------------------------------------------
test('report review with delete_content deletes the post and marks it reviewed', async () => {
  const { status, body } = await call(
    baseUrl,
    `/api/admin/reports/${REPORT_ID}/review`,
    reqJson('POST', { status: 'reviewed', action: 'delete_content' }, USER_A),
  );
  assert.equal(status, 200);
  assert.equal(body.status, 'reviewed');
  assert.equal(fake.store['community_posts']?.find((r) => r.id === POST_ID), undefined);
  assert.ok(auditActions().includes('report.reviewed'));
});

test('review report review with delete_content deletes the review', async () => {
  const { status } = await call(
    baseUrl,
    `/api/admin/reports/${REVIEW_REPORT_ID}/review`,
    reqJson('POST', { status: 'dismissed', action: 'delete_content', kind: 'review' }, USER_A),
  );
  assert.equal(status, 200);
  assert.equal(fake.store['reviews']?.find((r) => r.id === REVIEW_ID), undefined);
});

test('super admin can delete any review (moderation) with an audit row', async () => {
  const { status } = await call(baseUrl, `/api/admin/reviews/${REVIEW_ID}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer fake-token-${USER_A}` },
  });
  assert.equal(status, 200);
  assert.equal(fake.store['reviews']?.length, 0);
  assert.ok(auditActions().includes('review.deleted'));
});

// --- Application status transitions ------------------------------------------
test('application status: valid transition succeeds, invalid transition is 400', async () => {
  const ok = await call(
    baseUrl,
    `/api/college-admin/${COLLEGE_ID}/applications/${APP_ID}/status`,
    reqJson('POST', { to_status: 'under_review', note: 'Documents look good' }, USER_B),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'under_review');
  const history = fake.store['application_status_history'] ?? [];
  assert.equal(history.length, 1);
  assert.equal(history[0].from_status, 'submitted');
  assert.equal(history[0].to_status, 'under_review');
  assert.equal(history[0].note, 'Documents look good');
  assert.ok(auditActions().includes('application.status.changed'));

  // under_review -> accepted is not an allowed transition.
  const bad = await call(
    baseUrl,
    `/api/college-admin/${COLLEGE_ID}/applications/${APP2_ID}/status`,
    reqJson('POST', { to_status: 'accepted' }, USER_B),
  );
  assert.equal(bad.status, 400);

  // Never back to draft / submitted.
  const back = await call(
    baseUrl,
    `/api/college-admin/${COLLEGE_ID}/applications/${APP2_ID}/status`,
    reqJson('POST', { to_status: 'submitted' }, USER_B),
  );
  assert.equal(back.status, 400);
});

test('college admin cannot change an application of another college', async () => {
  const { status } = await call(
    baseUrl,
    `/api/college-admin/${COLLEGE2_ID}/applications/${APP_ID}/status`,
    reqJson('POST', { to_status: 'under_review' }, USER_B),
  );
  assert.equal(status, 403);
});

// --- College admin profile / courses / events / reviews -----------------------
test('college admin profile update writes only whitelisted fields + audit row', async () => {
  const { status, body } = await call(
    baseUrl,
    `/api/college-admin/${COLLEGE_ID}/profile`,
    reqJson('PUT', { description: 'Updated description', website: 'https://example.edu', slug: 'hacked' }, USER_B),
  );
  assert.equal(status, 200);
  assert.equal(body.description, 'Updated description');
  assert.equal(body.slug, 'test-college'); // slug is not whitelisted
  assert.ok(auditActions().includes('college.profile.updated'));
});

test('college admin verify-request conflicts when one is already pending', async () => {
  const { status } = await call(
    baseUrl,
    `/api/college-admin/${COLLEGE_ID}/verify-request`,
    reqJson('POST', { documents: [] }, USER_B),
  );
  assert.equal(status, 409);
});

test('college admin can create + delete an event, and respond to a review', async () => {
  const created = await call(
    baseUrl,
    `/api/college-admin/${COLLEGE_ID}/events`,
    reqJson('POST', { title: 'Open Day', event_type: 'open_day', location: 'Main campus' }, USER_B),
  );
  assert.equal(created.status, 201);
  const eventId = created.body.id as string;

  const listed = await call(baseUrl, `/api/college-admin/${COLLEGE_ID}/events`, reqGet(USER_B));
  assert.equal(listed.status, 200);
  assert.equal(listed.body.total, 1);

  const deleted = await call(baseUrl, `/api/college-admin/${COLLEGE_ID}/events/${eventId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer fake-token-${USER_B}` },
  });
  assert.equal(deleted.status, 200);

  const responded = await call(
    baseUrl,
    `/api/college-admin/${COLLEGE_ID}/reviews/${REVIEW_ID}/respond`,
    reqJson('POST', { body: 'Thank you for the review.' }, USER_B),
  );
  assert.equal(responded.status, 201);
  const responses = fake.store['college_review_responses'] ?? [];
  assert.equal(responses.length, 1);
  assert.equal(responses[0].body, 'Thank you for the review.');
});

// --- Refunds ------------------------------------------------------------------
test('super admin creates and reviews a refund', async () => {
  const created = await call(
    baseUrl,
    '/api/admin/refunds',
    reqJson('POST', { payment_id: PAYMENT_ID, amount: 25000, reason: 'Session cancelled' }, USER_A),
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'pending');
  assert.equal(created.body.user_id, USER_A);

  const reviewed = await call(
    baseUrl,
    `/api/admin/refunds/${created.body.id as string}/review`,
    reqJson('POST', { status: 'approved' }, USER_A),
  );
  assert.equal(reviewed.status, 200);
  assert.equal(reviewed.body.status, 'approved');
  assert.ok(auditActions().includes('refund.created'));
  assert.ok(auditActions().includes('refund.approved'));
});

test('audit log list is super-admin only and filterable', async () => {
  await call(
    baseUrl,
    `/api/college-admin/${COLLEGE_ID}/profile`,
    reqJson('PUT', { description: 'Audit me' }, USER_B),
  );
  const forbidden = await call(baseUrl, '/api/admin/audit-logs', reqGet(USER_B));
  assert.equal(forbidden.status, 403);

  const { status, body } = await call(
    baseUrl,
    '/api/admin/audit-logs?action=college.profile.updated',
    reqGet(USER_A),
  );
  assert.equal(status, 200);
  assert.equal(body.total, 1);
  assert.equal(body.data[0].entity_type, 'college');
});
