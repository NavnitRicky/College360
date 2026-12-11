/**
 * Phase 4 admissions tests — applications, counselling, cutoffs.
 *
 * Runs against the in-memory fake Supabase (see fake-supabase.ts) with a
 * local Express app mounting only the Phase 4 routers (app.ts is owned
 * by the parent orchestrator and does not mount them yet). The fake has
 * no Storage client, so document request-upload is expected to answer
 * 503 "not configured" there; type/size validation is still exercised.
 *
 * Razorpay is faked through the lib's own test hook
 * (setRazorpayClientForTests) — no mock Razorpay in production code.
 * HMAC signatures are computed with node:crypto against the test secret
 * RAZORPAY_KEY_SECRET=test-secret, so valid/tampered cases exercise the
 * real verifyRazorpaySignature path.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express, { type Express } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type Razorpay from 'razorpay';
import { applicationsRouter } from '../src/routes/applications';
import { counsellingRouter } from '../src/routes/counselling';
import { cutoffsRouter } from '../src/routes/cutoffs';
import { resetSupabaseCache, setSupabaseClientForTests } from '../src/lib/supabase';
import { resetRazorpayCache, setRazorpayClientForTests } from '../src/lib/razorpay';
import {
  COLLEGE2_ID,
  COLLEGE_ID,
  UNKNOWN_ID,
  USER_A,
  USER_B,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  seedBase,
  type TestServer,
} from './test-helpers';
import { type FakeSupabase, type Row } from './fake-supabase';

const COURSE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ADMIN_EMAIL = `${USER_A}@example.com`;
const TEST_RAZORPAY_SECRET = 'test-secret';

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;
let feeInfo: Row;

function sign(orderId: string, paymentId: string, secret = TEST_RAZORPAY_SECRET): string {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

// --- Fake Razorpay client (orders.create + payments.fetch only) ---
let orderCounter = 0;
const fakePayments = new Map<string, { id: string; order_id: string; amount: number; status: string }>();

const fakeRazorpayClient = {
  orders: {
    create: async ({ amount, currency }: { amount: number; currency: string }) => {
      orderCounter += 1;
      return { id: `order_test_${orderCounter}`, amount, currency };
    },
  },
  payments: {
    fetch: async (id: string) => {
      const p = fakePayments.get(id);
      if (!p) throw new Error('Payment not found');
      return p;
    },
  },
} as unknown as Razorpay;

function installFakeRazorpay(): void {
  process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
  process.env.RAZORPAY_KEY_SECRET = TEST_RAZORPAY_SECRET;
  resetRazorpayCache();
  setRazorpayClientForTests(fakeRazorpayClient);
}

async function bootAdmissionsApp(f: FakeSupabase): Promise<{ baseUrl: string; server: TestServer }> {
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  resetSupabaseCache();
  setSupabaseClientForTests(f as unknown as SupabaseClient);
  const app: Express = express();
  app.use(express.json({ limit: '100kb' }));
  app.use('/api', applicationsRouter);
  app.use('/api', counsellingRouter);
  app.use('/api', cutoffsRouter);
  return new Promise((resolve) => {
    const s = app.listen(0, () => {
      const addr = s.address();
      if (typeof addr === 'object' && addr) resolve({ baseUrl: `http://127.0.0.1:${addr.port}`, server: s as TestServer });
    });
  });
}

test.before(async () => {
  fake = newFake();
  ({ baseUrl, server } = await bootAdmissionsApp(fake));
});

test.beforeEach(() => {
  fake.reset();
  seedBase(fake);
  fake.seed('courses', [
    { id: COURSE_ID, name: 'B.Tech Computer Science', category: 'Engineering', degree: 'B.Tech' },
  ]);
  [feeInfo] = fake.seed('admission_information', [
    {
      college_id: COLLEGE_ID,
      application_fee: 1500,
      admission_process: 'Apply online, then JEE Main counselling.',
      eligibility: '10+2 with 50% marks in Physics, Chemistry and Mathematics.',
      documents_required: ['10th marksheet', '12th marksheet'],
      application_deadline: '2026-06-30',
      academic_year: '2026-27',
      verification_status: 'officially_verified',
      source_url: 'https://example.com/admissions',
    },
    {
      college_id: COLLEGE2_ID,
      application_fee: 0,
      admission_process: 'Direct application.',
      documents_required: [],
      verification_status: 'pending_verification',
    },
  ]);
  orderCounter = 0;
  fakePayments.clear();
  resetRazorpayCache();
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.SUPER_ADMIN_EMAILS;
});

test.after(async () => {
  if (server) await closeServer(server);
  resetRazorpayCache();
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.SUPER_ADMIN_EMAILS;
});

// --- Helpers ---
async function createDraft(
  userId: string,
  collegeId: string = COLLEGE_ID,
  courseId: string | null = null,
): Promise<Row> {
  const r = await call(
    baseUrl,
    '/api/applications',
    reqJson(
      'POST',
      {
        college_id: collegeId,
        course_id: courseId,
        personal_details: { full_name: 'Test User', email: 'test@example.com' },
        academic_details: { tenth_pct: 92, twelfth_pct: 88 },
      },
      userId,
    ),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as Row;
}

async function submitApplication(userId: string, appId: string) {
  return call(baseUrl, `/api/applications/${appId}/submit`, reqJson('POST', {}, userId));
}

/** Draft → submit → payment_pending for the fee college. */
async function paymentPendingApp(userId: string = USER_A): Promise<Row> {
  const app = await createDraft(userId, COLLEGE_ID);
  const submitted = await submitApplication(userId, app.id as string);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal(submitted.body.status, 'payment_pending');
  return submitted.body as Row;
}

async function createPaidOrder(userId: string = USER_A): Promise<{ app: Row; orderId: string }> {
  installFakeRazorpay();
  const app = await paymentPendingApp(userId);
  const r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/create-payment-order`,
    reqJson('POST', {}, userId),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { app, orderId: r.body.order_id as string };
}

// ===========================================================================
// Auth + admission info
// ===========================================================================
test('protected admissions routes return 401 without a token', async () => {
  const checks: Array<[string, RequestInit?]> = [
    ['/api/applications'],
    ['/api/applications', reqJson('POST', { college_id: COLLEGE_ID })],
    ['/api/counselling'],
    ['/api/counselling', reqJson('POST', { exam: 'JEE Main', year: 2026 })],
    ['/api/cutoffs', reqJson('POST', { college_id: COLLEGE_ID, exam: 'JEE Main', year: 2026, cutoff_rank: 100 })],
  ];
  for (const [path, init] of checks) {
    const { status, body } = await call(baseUrl, path, init);
    assert.equal(status, 401, `${path} should be 401`);
    assert.ok(body.error);
  }
});

test('GET /api/admission-info is public and filters by college_id', async () => {
  let r = await call(baseUrl, '/api/admission-info');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);

  r = await call(baseUrl, `/api/admission-info?college_id=${COLLEGE_ID}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].application_fee, 1500);
  assert.equal(r.body.data[0].verification_status, 'officially_verified');
  assert.equal(r.body.data[0].source_url, 'https://example.com/admissions');

  r = await call(baseUrl, '/api/admission-info?college_id=not-a-uuid');
  assert.equal(r.status, 400);
});

// ===========================================================================
// Applications — create / duplicate / read / update / delete
// ===========================================================================
test('POST /api/applications creates a draft with a C360 application number', async () => {
  const r = await call(
    baseUrl,
    '/api/applications',
    reqJson(
      'POST',
      {
        college_id: COLLEGE_ID,
        course_id: COURSE_ID,
        personal_details: { full_name: 'Aarav' },
        academic_details: { tenth_pct: 90 },
      },
      USER_A,
    ),
  );
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'draft');
  assert.match(r.body.application_number as string, /^C360-\d{4}-[A-Z0-9]{6}$/);
  assert.equal(r.body.user_id, USER_A);
  assert.equal(r.body.course_id, COURSE_ID);
});

test('POST /api/applications returns 409 on a duplicate college + course', async () => {
  await createDraft(USER_A, COLLEGE_ID, COURSE_ID);
  let r = await call(
    baseUrl,
    '/api/applications',
    reqJson('POST', { college_id: COLLEGE_ID, course_id: COURSE_ID, personal_details: {}, academic_details: {} }, USER_A),
  );
  assert.equal(r.status, 409);
  assert.ok(r.body.error);

  // Same college, no course — the second one is also a duplicate.
  await createDraft(USER_A, COLLEGE2_ID, null);
  r = await call(
    baseUrl,
    '/api/applications',
    reqJson('POST', { college_id: COLLEGE2_ID, course_id: null, personal_details: {}, academic_details: {} }, USER_A),
  );
  assert.equal(r.status, 409);

  // A different user, or a different college, is fine.
  r = await call(
    baseUrl,
    '/api/applications',
    reqJson('POST', { college_id: COLLEGE_ID, course_id: COURSE_ID, personal_details: {}, academic_details: {} }, USER_B),
  );
  assert.equal(r.status, 201);
});

test('POST /api/applications 404s for an unknown college or course', async () => {
  let r = await call(
    baseUrl,
    '/api/applications',
    reqJson('POST', { college_id: UNKNOWN_ID, personal_details: {}, academic_details: {} }, USER_A),
  );
  assert.equal(r.status, 404);
  r = await call(
    baseUrl,
    '/api/applications',
    reqJson('POST', { college_id: COLLEGE_ID, course_id: UNKNOWN_ID, personal_details: {}, academic_details: {} }, USER_A),
  );
  assert.equal(r.status, 404);
});

test('GET /api/applications lists only mine; GET /:id is owner-only with documents + history', async () => {
  const mine = await createDraft(USER_A, COLLEGE_ID, COURSE_ID);
  await createDraft(USER_B, COLLEGE_ID, COURSE_ID);

  let r = await call(baseUrl, '/api/applications', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].id, mine.id);
  assert.equal(r.body.data[0].college_name, 'Test College');
  assert.equal(r.body.data[0].college_slug, 'test-college');
  assert.equal(r.body.data[0].course_name, 'B.Tech Computer Science');

  r = await call(baseUrl, `/api/applications/${mine.id as string}`, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.documents));
  assert.ok(Array.isArray(r.body.history));
  assert.equal(r.body.history.length, 1);
  assert.equal(r.body.history[0].from_status, null);
  assert.equal(r.body.history[0].to_status, 'draft');

  r = await call(baseUrl, `/api/applications/${mine.id as string}`, reqGet(USER_B));
  assert.equal(r.status, 403);

  r = await call(baseUrl, `/api/applications/${UNKNOWN_ID}`, reqGet(USER_A));
  assert.equal(r.status, 404);
});

test('PUT updates a draft only; DELETE deletes a draft only', async () => {
  const draft = await createDraft(USER_A, COLLEGE2_ID);
  let r = await call(
    baseUrl,
    `/api/applications/${draft.id as string}`,
    reqJson('PUT', { academic_details: { tenth_pct: 95 } }, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal((r.body.academic_details as Record<string, unknown>).tenth_pct, 95);

  // Submit the free-college application, then edits/deletes are refused.
  const submitted = await submitApplication(USER_A, draft.id as string);
  assert.equal(submitted.body.status, 'submitted');
  r = await call(
    baseUrl,
    `/api/applications/${draft.id as string}`,
    reqJson('PUT', { academic_details: { tenth_pct: 50 } }, USER_A),
  );
  assert.equal(r.status, 400);
  r = await call(baseUrl, `/api/applications/${draft.id as string}`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 400);

  const draft2 = await createDraft(USER_A, COLLEGE_ID);
  r = await call(baseUrl, `/api/applications/${draft2.id as string}`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  r = await call(baseUrl, `/api/applications/${draft2.id as string}`, reqGet(USER_A));
  assert.equal(r.status, 404);
});

// ===========================================================================
// Submit + status transitions
// ===========================================================================
test('submit: free college goes to submitted, fee college to payment_pending', async () => {
  const free = await createDraft(USER_A, COLLEGE2_ID);
  let r = await submitApplication(USER_A, free.id as string);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'submitted');

  const paid = await createDraft(USER_A, COLLEGE_ID);
  r = await submitApplication(USER_A, paid.id as string);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'payment_pending');

  // Submitting twice is an invalid transition.
  r = await submitApplication(USER_A, paid.id as string);
  assert.equal(r.status, 400);
});

test('withdraw works from live statuses and is refused from draft / withdrawn', async () => {
  const draft = await createDraft(USER_A, COLLEGE_ID);
  let r = await call(baseUrl, `/api/applications/${draft.id as string}/withdraw`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);

  const free = await createDraft(USER_A, COLLEGE2_ID);
  await submitApplication(USER_A, free.id as string);
  r = await call(baseUrl, `/api/applications/${free.id as string}/withdraw`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'withdrawn');

  const detail = await call(baseUrl, `/api/applications/${free.id as string}`, reqGet(USER_A));
  assert.equal(detail.body.history.length, 3); // draft → submitted → withdrawn
  assert.equal(detail.body.history[2].to_status, 'withdrawn');

  r = await call(baseUrl, `/api/applications/${free.id as string}/withdraw`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);
});

// ===========================================================================
// Payment orders
// ===========================================================================
test('create-payment-order returns 503 when Razorpay is unconfigured', async () => {
  const app = await paymentPendingApp(USER_A);
  const r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/create-payment-order`,
    reqJson('POST', {}, USER_A),
  );
  assert.equal(r.status, 503);
  assert.ok(r.body.error);
});

test('create-payment-order is 400 when the application is not awaiting payment', async () => {
  installFakeRazorpay();
  const free = await createDraft(USER_A, COLLEGE2_ID);
  await submitApplication(USER_A, free.id as string); // submitted, fee 0
  const r = await call(
    baseUrl,
    `/api/applications/${free.id as string}/create-payment-order`,
    reqJson('POST', {}, USER_A),
  );
  assert.equal(r.status, 400);
});

test('create-payment-order is 400 when no fee is due', async () => {
  installFakeRazorpay();
  const app = await paymentPendingApp(USER_A);
  feeInfo.application_fee = 0; // fee removed after submit
  const r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/create-payment-order`,
    reqJson('POST', {}, USER_A),
  );
  assert.equal(r.status, 400);
});

test('create-payment-order uses the server-side fee and reuses an unpaid order', async () => {
  installFakeRazorpay();
  const app = await paymentPendingApp(USER_A);
  let r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/create-payment-order`,
    reqJson('POST', {}, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.order_id, 'order_test_1');
  assert.equal(r.body.amount, 150000); // 1500 rupees → paise, server-side
  assert.equal(r.body.currency, 'INR');
  assert.equal(r.body.key_id, 'rzp_test_key');

  // Second call reuses the same order — no duplicate payments row.
  r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/create-payment-order`,
    reqJson('POST', {}, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.order_id, 'order_test_1');
  assert.equal(fake.store['payments'].length, 1);
  assert.equal(fake.store['payments'][0].purpose, 'application_fee');
  assert.equal(fake.store['payments'][0].status, 'created');
});

// ===========================================================================
// Payment verification (HMAC + live fetch + idempotency)
// ===========================================================================
test('verify-payment: valid HMAC + captured payment marks the application submitted', async () => {
  const { app, orderId } = await createPaidOrder(USER_A);
  const paymentId = 'pay_test_1';
  fakePayments.set(paymentId, { id: paymentId, order_id: orderId, amount: 150000, status: 'captured' });

  const r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/verify-payment`,
    reqJson('POST', { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sign(orderId, paymentId) }, USER_A),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.verified, true);

  const detail = await call(baseUrl, `/api/applications/${app.id as string}`, reqGet(USER_A));
  assert.equal(detail.body.status, 'submitted');
  assert.ok(detail.body.payment_id);
  const paymentRow = fake.store['payments'][0];
  assert.equal(paymentRow.status, 'paid');
  assert.equal(paymentRow.razorpay_payment_id, paymentId);
  assert.ok(paymentRow.verified_at);
});

test('verify-payment: tampered signature is 400 and nothing is marked paid', async () => {
  const { app, orderId } = await createPaidOrder(USER_A);
  const paymentId = 'pay_test_2';
  fakePayments.set(paymentId, { id: paymentId, order_id: orderId, amount: 150000, status: 'captured' });

  const r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/verify-payment`,
    reqJson('POST', { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sign(orderId, paymentId, 'wrong-secret') }, USER_A),
  );
  assert.equal(r.status, 400);
  assert.equal(fake.store['payments'][0].status, 'created');
  const detail = await call(baseUrl, `/api/applications/${app.id as string}`, reqGet(USER_A));
  assert.equal(detail.body.status, 'payment_pending');
});

test('verify-payment is idempotent for the same payment and 409 for a different one', async () => {
  const { app, orderId } = await createPaidOrder(USER_A);
  const paymentId = 'pay_test_3';
  fakePayments.set(paymentId, { id: paymentId, order_id: orderId, amount: 150000, status: 'captured' });
  const body = { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sign(orderId, paymentId) };

  let r = await call(baseUrl, `/api/applications/${app.id as string}/verify-payment`, reqJson('POST', body, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.verified, true);

  // Same payment again → 200 immediately, no duplicate work.
  r = await call(baseUrl, `/api/applications/${app.id as string}/verify-payment`, reqJson('POST', body, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.verified, true);

  // A different payment id on the already-paid order → 409.
  const otherId = 'pay_test_other';
  fakePayments.set(otherId, { id: otherId, order_id: orderId, amount: 150000, status: 'captured' });
  r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/verify-payment`,
    reqJson('POST', { razorpay_order_id: orderId, razorpay_payment_id: otherId, razorpay_signature: sign(orderId, otherId) }, USER_A),
  );
  assert.equal(r.status, 409);
});

test('verify-payment: uncaptured, wrong-amount and unknown payments are 402; unknown order is 404', async () => {
  const { app, orderId } = await createPaidOrder(USER_A);

  // Not captured.
  fakePayments.set('pay_auth', { id: 'pay_auth', order_id: orderId, amount: 150000, status: 'authorized' });
  let r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/verify-payment`,
    reqJson('POST', { razorpay_order_id: orderId, razorpay_payment_id: 'pay_auth', razorpay_signature: sign(orderId, 'pay_auth') }, USER_A),
  );
  assert.equal(r.status, 402);

  // Wrong amount.
  fakePayments.set('pay_wrong_amt', { id: 'pay_wrong_amt', order_id: orderId, amount: 100, status: 'captured' });
  r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/verify-payment`,
    reqJson('POST', { razorpay_order_id: orderId, razorpay_payment_id: 'pay_wrong_amt', razorpay_signature: sign(orderId, 'pay_wrong_amt') }, USER_A),
  );
  assert.equal(r.status, 402);

  // Unknown payment id — live fetch fails.
  r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/verify-payment`,
    reqJson('POST', { razorpay_order_id: orderId, razorpay_payment_id: 'pay_missing', razorpay_signature: sign(orderId, 'pay_missing') }, USER_A),
  );
  assert.equal(r.status, 402);

  // Unknown order id.
  r = await call(
    baseUrl,
    `/api/applications/${app.id as string}/verify-payment`,
    reqJson('POST', { razorpay_order_id: 'order_nope', razorpay_payment_id: 'pay_auth', razorpay_signature: sign('order_nope', 'pay_auth') }, USER_A),
  );
  assert.equal(r.status, 404);
});

// ===========================================================================
// Documents
// ===========================================================================
test('document upload: type/size validated; confirm records the document', async () => {
  const app = await createDraft(USER_A, COLLEGE_ID);
  const base = `/api/applications/${app.id as string}/documents`;

  let r = await call(
    baseUrl,
    `${base}/request-upload`,
    reqJson('POST', { document_type: 'marksheet', file_name: 'x.exe', file_size: 1000, mime_type: 'application/x-msdownload' }, USER_A),
  );
  assert.equal(r.status, 400);

  r = await call(
    baseUrl,
    `${base}/request-upload`,
    reqJson('POST', { document_type: 'marksheet', file_name: 'big.pdf', file_size: 11 * 1024 * 1024, mime_type: 'application/pdf' }, USER_A),
  );
  assert.equal(r.status, 400);

  // Valid input reaches Storage, which the in-memory fake does not have:
  // an honest 503, never a crash.
  r = await call(
    baseUrl,
    `${base}/request-upload`,
    reqJson('POST', { document_type: 'marksheet', file_name: 'marksheet.pdf', file_size: 500000, mime_type: 'application/pdf' }, USER_A),
  );
  assert.equal(r.status, 503);

  // Confirm re-validates and records the row.
  r = await call(
    baseUrl,
    `${base}/confirm`,
    reqJson('POST', { document_type: 'marksheet', path: `${USER_A}/${app.id as string}/marksheet.pdf`, file_name: 'marksheet.pdf', file_size: 500000, mime_type: 'application/pdf' }, USER_A),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.document_type, 'marksheet');
  assert.equal(r.body.storage_path, `${USER_A}/${app.id as string}/marksheet.pdf`);

  // A path issued for another application/user is rejected.
  r = await call(
    baseUrl,
    `${base}/confirm`,
    reqJson('POST', { document_type: 'marksheet', path: `${USER_B}/${app.id as string}/other.pdf`, file_name: 'other.pdf', file_size: 100, mime_type: 'application/pdf' }, USER_A),
  );
  assert.equal(r.status, 400);

  r = await call(baseUrl, base, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].file_name, 'marksheet.pdf');

  // Another user cannot see the documents.
  r = await call(baseUrl, base, reqGet(USER_B));
  assert.equal(r.status, 403);
});

// ===========================================================================
// Counselling
// ===========================================================================
test('counselling: create, upsert by exam+year, read mine, update', async () => {
  let r = await call(
    baseUrl,
    '/api/counselling',
    reqJson('POST', { exam: 'JEE Main', rank: 1234, category: 'General', year: 2026 }, USER_A),
  );
  assert.equal(r.status, 201);
  const id = r.body.id as string;
  assert.equal(r.body.current_round, 1);
  assert.equal(r.body.allotment_status, 'none');
  assert.equal(r.body.document_verified, false);

  // Same exam+year upserts: rank updated, same row, round untouched.
  r = await call(
    baseUrl,
    '/api/counselling',
    reqJson('POST', { exam: 'JEE Main', rank: 1100, year: 2026 }, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.id, id);
  assert.equal(r.body.rank, 1100);
  assert.equal(r.body.current_round, 1);

  r = await call(baseUrl, '/api/counselling', reqGet(USER_A));
  assert.equal(r.body.total, 1);
  r = await call(baseUrl, '/api/counselling', reqGet(USER_B));
  assert.equal(r.body.total, 0);

  r = await call(baseUrl, `/api/counselling/${id}`, reqGet(USER_B));
  assert.equal(r.status, 403);

  r = await call(
    baseUrl,
    `/api/counselling/${id}`,
    reqJson('PUT', { current_round: 2, allotment_status: 'allotted', document_verified: true }, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.current_round, 2);
  assert.equal(r.body.allotment_status, 'allotted');
  assert.equal(r.body.document_verified, true);

  r = await call(
    baseUrl,
    `/api/counselling/${id}`,
    reqJson('PUT', { allotment_status: 'bogus' }, USER_A),
  );
  assert.equal(r.status, 400);
});

test('counselling preferences: append, reorder validation, delete renumbers', async () => {
  const rec = await call(
    baseUrl,
    '/api/counselling',
    reqJson('POST', { exam: 'NEET', year: 2026 }, USER_A),
  );
  const id = rec.body.id as string;
  const prefBase = `/api/counselling/${id}/preferences`;

  const p1 = await call(baseUrl, prefBase, reqJson('POST', { college_id: COLLEGE_ID, course_id: COURSE_ID }, USER_A));
  assert.equal(p1.status, 201);
  assert.equal(p1.body.preference_order, 1);
  const p2 = await call(baseUrl, prefBase, reqJson('POST', { college_id: COLLEGE2_ID }, USER_A));
  assert.equal(p2.status, 201);
  assert.equal(p2.body.preference_order, 2);

  // Reorder: swap the two.
  let r = await call(
    baseUrl,
    prefBase,
    reqJson('PUT', { preference_ids: [p2.body.id, p1.body.id] }, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.data[0].id, p2.body.id);
  assert.equal(r.body.data[0].preference_order, 1);
  assert.equal(r.body.data[0].college_name, 'Second College');
  assert.equal(r.body.data[1].preference_order, 2);

  // Reorder must list exactly the current set.
  r = await call(baseUrl, prefBase, reqJson('PUT', { preference_ids: [p1.body.id] }, USER_A));
  assert.equal(r.status, 400);
  r = await call(
    baseUrl,
    prefBase,
    reqJson('PUT', { preference_ids: [p1.body.id, p2.body.id, UNKNOWN_ID] }, USER_A),
  );
  assert.equal(r.status, 400);
  r = await call(
    baseUrl,
    prefBase,
    reqJson('PUT', { preference_ids: [p1.body.id, p1.body.id] }, USER_A),
  );
  assert.equal(r.status, 400);

  // Delete the first; the remaining one renumbers to 1.
  r = await call(baseUrl, `${prefBase}/${p2.body.id as string}`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 200);
  r = await call(baseUrl, prefBase, reqGet(USER_A));
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].id, p1.body.id);
  assert.equal(r.body.data[0].preference_order, 1);

  // Another user cannot touch the record's preferences.
  r = await call(baseUrl, prefBase, reqJson('POST', { college_id: COLLEGE_ID }, USER_B));
  assert.equal(r.status, 403);
});

// ===========================================================================
// Cutoffs — public read, super-admin writes
// ===========================================================================
test('cutoffs: public read (empty), 403 for non-admins, admin create/delete', async () => {
  let r = await call(baseUrl, '/api/cutoffs');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 0);

  const body = {
    college_id: COLLEGE_ID,
    course_id: COURSE_ID,
    exam: 'JEE Main',
    category: 'General',
    year: 2025,
    round: 'Round 1',
    cutoff_rank: 1500,
    source_url: 'https://example.com/cutoffs',
    academic_year: '2025-26',
    verification_status: 'officially_verified',
  };

  // Not an admin → 403 (and unauthenticated → 401).
  r = await call(baseUrl, '/api/cutoffs', reqJson('POST', body, USER_B));
  assert.equal(r.status, 403);
  r = await call(baseUrl, '/api/cutoffs', reqJson('POST', body));
  assert.equal(r.status, 401);

  // Admin (email in SUPER_ADMIN_EMAILS) can create.
  process.env.SUPER_ADMIN_EMAILS = ADMIN_EMAIL;
  r = await call(baseUrl, '/api/cutoffs', reqJson('POST', body, USER_A));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.cutoff_rank, 1500);
  assert.equal(r.body.verification_status, 'officially_verified');
  assert.equal(r.body.source_url, 'https://example.com/cutoffs');
  const cutoffId = r.body.id as string;

  // Unknown college → 404 even for the admin.
  r = await call(
    baseUrl,
    '/api/cutoffs',
    reqJson('POST', { ...body, college_id: UNKNOWN_ID }, USER_A),
  );
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/cutoffs?college_id=${COLLEGE_ID}&exam=JEE Main&year=2025`);
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].academic_year, '2025-26');

  // Delete is admin-only too.
  r = await call(baseUrl, `/api/cutoffs/${cutoffId}`, reqJson('DELETE', undefined, USER_B));
  assert.equal(r.status, 403);
  r = await call(baseUrl, `/api/cutoffs/${cutoffId}`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);

  r = await call(baseUrl, '/api/cutoffs');
  assert.equal(r.body.total, 0);
});
