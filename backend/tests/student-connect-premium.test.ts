/**
 * Verified Student Connect Stage B tests (migration 018): premium
 * booking + Razorpay order/verify/webhook (mocked client, real HMAC),
 * price resolution + manipulation rejection, SLA reminder/breach/
 * expiry via sweep, accept/start/complete/confirm/review, decline ->
 * refund_pending -> reassign, cancel/refund rules, subscriptions +
 * minute deduction/restoration, earnings/commission math, manual
 * payouts, analytics, and cross-user/mentor privacy.
 *
 * ADMIN is super admin (SUPER_ADMIN_EMAILS). Tests are stateful and
 * run in order; HTTP call count stays under the app's 100/15min limit.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { FakeSupabase } from './fake-supabase';
import {
  authHeader,
  bootTestApp,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  type CallResult,
  type TestServer,
} from './test-helpers';
import {
  STUDENT_CONNECT_CATEGORIES,
  STUDENT_CONNECT_CATEGORY_LABELS,
} from '../src/lib/studentConnect';
import { commissionSplit, generateBookingCode } from '../src/lib/studentConnectPremium';
import { resetRazorpayCache, setRazorpayClientForTests } from '../src/lib/razorpay';

const ADMIN = 'b0000000-0000-4000-8000-0000000000a1';
const MENTOR1 = 'b0000000-0000-4000-8000-0000000000b1';
const MENTOR2 = 'b0000000-0000-4000-8000-0000000000b2';
const MENTOR3 = 'b0000000-0000-4000-8000-0000000000b3'; // pending
const MENTOR4 = 'b0000000-0000-4000-8000-0000000000b4'; // suspended
const MENTOR5 = 'b0000000-0000-4000-8000-0000000000b5'; // premium disabled
const MENTOR6 = 'b0000000-0000-4000-8000-0000000000b6'; // second college
const STUDENT1 = 'b0000000-0000-4000-8000-0000000000c1';
const STUDENT2 = 'b0000000-0000-4000-8000-0000000000c2';
const PUB = 'b0000000-0000-4000-8000-000000000101';
const PUB2 = 'b0000000-0000-4000-8000-000000000102';
const M1 = 'b0000000-0000-4000-8000-000000000201';
const M2 = 'b0000000-0000-4000-8000-000000000202';
const M3 = 'b0000000-0000-4000-8000-000000000203';
const M4 = 'b0000000-0000-4000-8000-000000000204';
const M5 = 'b0000000-0000-4000-8000-000000000205';
const M6 = 'b0000000-0000-4000-8000-000000000206';

const KEY_SECRET = 'test_key_secret_sc';
const WEBHOOK_SECRET = 'test_webhook_secret_sc';
const sc = (path: string): string => `/api/student-connect${path}`;

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;
let mainConsultationId = '';
let mainBookingCode = '';
let planId = '';
let subscriptionId = '';

/** Fake Razorpay: orders, captured payment fetch, processed refunds. */
function makeFakeRazorpay() {
  const state = {
    seq: 0,
    orders: new Map<string, { amount: number }>(),
    payments: new Map<string, { order_id: string; amount: number; status: string }>(),
    refunds: [] as Array<{ paymentId: string; amount: number }>,
  };
  const client = {
    orders: {
      create: async (args: { amount: number; currency: string; receipt: string }) => {
        state.seq += 1;
        const id = `order_sc_${state.seq}`;
        state.orders.set(id, { amount: args.amount });
        state.payments.set(`pay_${id}`, { order_id: id, amount: args.amount, status: 'captured' });
        return { id, amount: args.amount, currency: args.currency, receipt: args.receipt };
      },
    },
    payments: {
      fetch: async (paymentId: string) => {
        const payment = state.payments.get(paymentId);
        if (!payment) throw new Error('payment not found');
        return {
          id: paymentId,
          order_id: payment.order_id,
          amount: payment.amount,
          currency: 'INR',
          status: payment.status,
        };
      },
      refund: async (paymentId: string, params: { amount: number }) => {
        state.refunds.push({ paymentId, amount: params.amount });
        return {
          id: `rfnd_sc_${state.refunds.length}`,
          payment_id: paymentId,
          amount: params.amount,
          status: 'processed',
        };
      },
    },
  };
  return { state, client };
}
let razorpay: ReturnType<typeof makeFakeRazorpay>;

function signature(orderId: string, paymentId: string): string {
  return createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
}

async function verifyOrder(
  path: string,
  orderId: string,
  userId: string,
  paymentId = `pay_${orderId}`,
  sig?: string,
): Promise<CallResult> {
  return call(
    baseUrl,
    path,
    reqJson(
      'POST',
      {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: sig ?? signature(orderId, paymentId),
      },
      userId,
    ),
  );
}

async function book(
  studentId: string,
  body: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<CallResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...authHeader(studentId),
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return call(baseUrl, sc('/consultations'), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

async function webhook(event: string, orderId: string, amount: number, badSig = false): Promise<number> {
  const rawBody = JSON.stringify({
    event,
    payload: {
      payment: {
        entity: {
          id: `pay_${orderId}`,
          order_id: orderId,
          amount,
          status: event === 'payment.captured' ? 'captured' : 'failed',
        },
      },
    },
  });
  const sig = badSig
    ? 'bad-signature'
    : createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
  const res = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': sig },
    body: rawBody,
  });
  return res.status;
}

function consultationRow(id: string): Record<string, unknown> {
  const row = (fake.store['student_connect_consultations'] ?? []).find((r) => r.id === id);
  assert.ok(row, `consultation ${id} in store`);
  return row;
}

function notificationsFor(userId: string): Array<Record<string, unknown>> {
  return (fake.store['notifications'] ?? []).filter((n) => n.user_id === userId);
}

function mentorRow(
  id: string,
  userId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    user_id: userId,
    college_id: PUB,
    full_name: `Mentor ${id.slice(-1)}`,
    email: `${userId}@example.com`,
    phone: '+919999999999',
    registration_number: `REG-${id.slice(-3)}`,
    course: 'B.Tech',
    branch: 'CSE',
    current_year: 3,
    graduation_year: 2027,
    expertise: ['Admissions'],
    languages: ['English'],
    availability_status: 'available',
    verification_status: 'approved',
    documents: [],
    rating_avg: 0,
    rating_count: 0,
    free_connect_enabled: true,
    premium_enabled: true,
    ...overrides,
  };
}

before(async () => {
  process.env.SUPER_ADMIN_EMAILS = `${ADMIN}@example.com`;
  process.env.RAZORPAY_KEY_ID = 'test_key_id';
  process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  fake = newFake();
  fake.seed('colleges', [
    { id: PUB, name: 'Published College', slug: 'published', type: 'private', state: 'S', city: 'C1', status: 'published', participating: true },
    { id: PUB2, name: 'Second Published', slug: 'second', type: 'private', state: 'S', city: 'C2', status: 'published', participating: true },
  ]);
  fake.seed('student_profiles', [
    { user_id: STUDENT1, full_name: 'Student One', college_id: PUB, course: 'B.Tech', branch: 'ECE', academic_year: 1, graduation_year: 2029, is_public: true },
    { user_id: STUDENT2, full_name: 'Student Two', college_id: PUB, course: 'B.Tech', branch: 'ME', academic_year: 1, graduation_year: 2029, is_public: false },
  ]);
  fake.seed('student_connect_mentors', [
    mentorRow(M1, MENTOR1, { full_name: 'Meera Mentor' }),
    mentorRow(M2, MENTOR2, { full_name: 'Arjun Mentor' }),
    mentorRow(M3, MENTOR3, { verification_status: 'pending' }),
    mentorRow(M4, MENTOR4, { verification_status: 'suspended' }),
    mentorRow(M5, MENTOR5, { premium_enabled: false }),
    mentorRow(M6, MENTOR6, { college_id: PUB2 }),
  ]);
  // Settings row with NOTHING configured: no prices, no commission.
  fake.seed('student_connect_settings', [
    {
      id: 1,
      free_connect_enabled: true,
      premium_enabled: true,
      sla_hours: 4,
      commission_percent: null,
      per_minute_enabled: true,
      thirty_min_enabled: true,
      hourly_enabled: true,
      subscription_enabled: false,
      per_minute_price_paise: null,
      thirty_min_price_paise: null,
      hourly_price_paise: null,
      reminder_minutes_before_deadline: 60,
      sla_breach_auto_refund: true,
    },
  ]);
  razorpay = makeFakeRazorpay();
  resetRazorpayCache();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setRazorpayClientForTests(razorpay.client as any);
  const booted = await bootTestApp(fake);
  baseUrl = booted.baseUrl;
  server = booted.server;
});

after(async () => {
  delete process.env.SUPER_ADMIN_EMAILS;
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
  resetRazorpayCache();
  if (server) await closeServer(server);
});

test('categories are exactly the brief ten with labels; commission/code units', async () => {
  assert.deepEqual([...STUDENT_CONNECT_CATEGORIES], [
    'admission_process',
    'course_branch_selection',
    'placements_careers',
    'campus_life',
    'hostel_accommodation',
    'scholarships_fees',
    'faculty_academics',
    'internships',
    'personal_experience',
    'other',
  ]);
  assert.equal(STUDENT_CONNECT_CATEGORY_LABELS.admission_process, 'Admission Process');
  assert.equal(STUDENT_CONNECT_CATEGORY_LABELS.placements_careers, 'Placements and Career Opportunities');
  assert.equal(STUDENT_CONNECT_CATEGORY_LABELS.other, 'Other');
  assert.deepEqual(commissionSplit(39900, 10), { commission_paise: 3990, net_paise: 35910 });
  assert.deepEqual(commissionSplit(9999, 12.5), { commission_paise: 1250, net_paise: 8749 });
  assert.match(generateBookingCode(new Date('2026-06-01T00:00:00Z')), /^SC-2026-[A-Z2-9]{6}$/);

  const oldCategory = await book(STUDENT1, {
    mentor_id: M1,
    category: 'admissions',
    query: 'How do admissions work?',
    duration_model: 'thirty_min',
  });
  assert.equal(oldCategory.status, 400, 'pre-brief category values are rejected');
});

test('unconfigured commission/price refuse honestly; admin configures both', async () => {
  const noCommission = await book(STUDENT1, {
    mentor_id: M1,
    category: 'admission_process',
    query: 'How do admissions work?',
    duration_model: 'thirty_min',
  });
  assert.equal(noCommission.status, 503);
  assert.match(noCommission.body.error, /commission not set/);

  const commission = await call(
    baseUrl,
    sc('/admin/settings'),
    reqJson('PUT', { commission_percent: 10 }, ADMIN),
  );
  assert.equal(commission.status, 200);

  const noPrice = await book(STUDENT1, {
    mentor_id: M1,
    category: 'admission_process',
    query: 'How do admissions work?',
    duration_model: 'hourly',
  });
  assert.equal(noPrice.status, 503);
  assert.match(noPrice.body.error, /no price set/);

  const configured = await call(
    baseUrl,
    sc('/admin/settings'),
    reqJson(
      'PUT',
      {
        thirty_min_price_paise: 49900,
        per_minute_price_paise: 1000,
        hourly_price_paise: 89900,
        subscription_enabled: true,
      },
      ADMIN,
    ),
  );
  assert.equal(configured.status, 200);
  assert.equal(configured.body.sla_breach_auto_refund, true);
});

test('booking guards: pending/suspended 404, premium-disabled 403, self 400', async () => {
  const base = { category: 'campus_life', query: 'Tell me about campus life', duration_model: 'thirty_min' };
  assert.equal((await book(STUDENT1, { ...base, mentor_id: M3 })).status, 404);
  assert.equal((await book(STUDENT1, { ...base, mentor_id: M4 })).status, 404);
  assert.equal((await book(STUDENT1, { ...base, mentor_id: M5 })).status, 403);
  assert.equal((await book(MENTOR1, { ...base, mentor_id: M1 })).status, 400);
});

test('booking resolves category price server-side; client price/status ignored; dedupe + idempotency', async () => {
  // College+category override beats the settings default (49900).
  fake.seed('student_connect_pricing', [
    { college_id: PUB, category: 'admission_process', duration_model: 'thirty_min', price_paise: 39900, is_active: true },
  ]);
  const booked = await book(STUDENT1, {
    mentor_id: M1,
    category: 'admission_process',
    query: 'How do admissions work?',
    duration_model: 'thirty_min',
    price_paise: 1,
    status: 'completed',
    role: 'admin',
  });
  assert.equal(booked.status, 201);
  assert.equal(booked.body.payment_required, true);
  assert.equal(booked.body.order.amount, 39900, 'order amount is the server price, not the client 1');
  assert.equal(booked.body.consultation.price_paise, 39900);
  assert.equal(booked.body.consultation.status, 'payment_pending');
  assert.equal(booked.body.consultation.duration_minutes, 30);
  assert.equal(booked.body.consultation.mentor_earning_paise, 35910);
  assert.match(booked.body.consultation.booking_code, /^SC-\d{4}-[A-Z2-9]{6}$/);
  mainConsultationId = booked.body.consultation.id;
  mainBookingCode = booked.body.consultation.booking_code;
  (globalThis as Record<string, unknown>).__mainOrder = booked.body.order.order_id;

  const duplicate = await book(STUDENT1, {
    mentor_id: M1,
    category: 'admission_process',
    query: 'How do admissions work?',
    duration_model: 'thirty_min',
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.deduplicated, true);
  assert.equal(duplicate.body.consultation.id, mainConsultationId);

  const keyed = await book(
    STUDENT2,
    { mentor_id: M1, category: 'campus_life', query: 'Campus life?', duration_model: 'thirty_min' },
    'key-1',
  );
  assert.equal(keyed.status, 201);
  const keyConflict = await book(
    STUDENT2,
    { mentor_id: M1, category: 'internships', query: 'Internships?', duration_model: 'thirty_min' },
    'key-1',
  );
  assert.equal(keyConflict.status, 409);
  const keyReplay = await book(
    STUDENT2,
    { mentor_id: M1, category: 'campus_life', query: 'Campus life?', duration_model: 'thirty_min' },
    'key-1',
  );
  assert.equal(keyReplay.status, 200);
  assert.equal(keyReplay.body.consultation.id, keyed.body.consultation.id);

  const cancelled = await call(
    baseUrl,
    sc(`/consultations/${keyed.body.consultation.id}/cancel`),
    reqJson('POST', { reason: 'Changed my mind' }, STUDENT2),
  );
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled', 'unpaid cancel needs no refund');
});

test('verify-payment: bad HMAC 400, success confirms + deadline + mentor notified, idempotent, cross-user 404', async () => {
  const orderId = (globalThis as Record<string, unknown>).__mainOrder as string;
  const bad = await verifyOrder(sc(`/consultations/${mainConsultationId}/verify-payment`), orderId, STUDENT1, `pay_${orderId}`, 'deadbeef');
  assert.equal(bad.status, 400);

  const verified = await verifyOrder(sc(`/consultations/${mainConsultationId}/verify-payment`), orderId, STUDENT1);
  assert.equal(verified.status, 200);
  assert.equal(verified.body.verified, true);
  const consultation = verified.body.consultation;
  assert.equal(consultation.status, 'mentor_notified');
  assert.ok(consultation.conversation_id, 'premium conversation created on confirmation');
  assert.equal(consultation.sla_status, 'awaiting_mentor');
  const deadlineMs = Date.parse(consultation.sla_deadline_at);
  assert.ok(deadlineMs - Date.now() > 3.9 * 3600_000 && deadlineMs - Date.now() < 4.1 * 3600_000, 'deadline = confirmation + 4h');
  assert.ok(consultation.seconds_remaining > 3.9 * 3600);

  const mentorNotes = notificationsFor(MENTOR1).filter(
    (n) => (n.metadata as Record<string, unknown>)?.booking_code === mainBookingCode,
  );
  assert.equal(mentorNotes.length, 1);
  assert.match(String(mentorNotes[0].body), /Student One/);
  assert.match(String(mentorNotes[0].body), /Admission Process/);
  assert.match(String(mentorNotes[0].body), /ECE/);

  const again = await verifyOrder(sc(`/consultations/${mainConsultationId}/verify-payment`), orderId, STUDENT1);
  assert.equal(again.status, 200, 'duplicate verify is idempotent');

  const different = await verifyOrder(
    sc(`/consultations/${mainConsultationId}/verify-payment`),
    orderId,
    STUDENT1,
    'pay_someone_else',
  );
  assert.equal(different.status, 409);

  const crossUser = await call(baseUrl, sc(`/consultations/${mainConsultationId}`), reqGet(STUDENT2));
  assert.equal(crossUser.status, 404);
  const own = await call(baseUrl, sc(`/consultations/${mainConsultationId}`), reqGet(STUDENT1));
  assert.equal(own.status, 200);
  assert.equal(own.body.payment.status, 'paid');
  assert.equal(own.body.mentor.full_name, 'Meera Mentor');
  assert.equal(own.body.mentor.email, undefined, 'mentor private fields never leak');
});

test('mentor lifecycle: cross-mentor 404, accept/start/complete, confirm releases earning, review recomputes rating', async () => {
  const crossMentor = await call(
    baseUrl,
    sc(`/consultations/${mainConsultationId}/accept`),
    reqJson('POST', {}, MENTOR2),
  );
  assert.equal(crossMentor.status, 404);

  const accepted = await call(
    baseUrl,
    sc(`/consultations/${mainConsultationId}/accept`),
    reqJson('POST', { meeting_url: 'https://meet.example.com/sc-main' }, MENTOR1),
  );
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.status, 'contact_pending');
  assert.ok(accepted.body.accepted_at);
  assert.equal(accepted.body.student.full_name, 'Student One');

  const started = await call(baseUrl, sc(`/consultations/${mainConsultationId}/start`), reqJson('POST', {}, MENTOR1));
  assert.equal(started.status, 200);
  assert.equal(started.body.status, 'consultation_started');
  assert.equal(started.body.sla_status, 'met');

  const completed = await call(baseUrl, sc(`/consultations/${mainConsultationId}/complete`), reqJson('POST', undefined, MENTOR1));
  assert.equal(completed.status, 200);
  assert.equal(completed.body.status, 'completed');
  const earning = (fake.store['student_connect_earnings'] ?? []).find(
    (e) => e.consultation_id === mainConsultationId,
  );
  assert.ok(earning);
  assert.equal(earning.gross_paise, 39900);
  assert.equal(earning.commission_paise, 3990);
  assert.equal(earning.net_paise, 35910);
  assert.equal(earning.status, 'pending', 'pending until student confirms');

  const confirmed = await call(baseUrl, sc(`/consultations/${mainConsultationId}/confirm`), reqJson('POST', undefined, STUDENT1));
  assert.equal(confirmed.status, 200);
  assert.ok(confirmed.body.user_confirmed_at);
  assert.equal(earning.status, 'payable');

  const review = await call(
    baseUrl,
    sc(`/consultations/${mainConsultationId}/review`),
    reqJson('POST', { rating: 5, body: 'Very helpful' }, STUDENT1),
  );
  assert.equal(review.status, 201);
  assert.equal(review.body.mentor_rating_avg, 5);
  assert.equal(review.body.mentor_rating_count, 1);

  const duplicateReview = await call(
    baseUrl,
    sc(`/consultations/${mainConsultationId}/review`),
    reqJson('POST', { rating: 4 }, STUDENT1),
  );
  assert.equal(duplicateReview.status, 409);

  const dashboard = await call(baseUrl, sc('/mentor/dashboard'), reqGet(MENTOR1));
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.body.verification_status, 'approved');
  assert.equal(dashboard.body.completed_consultations, 1);
  assert.equal(dashboard.body.earnings.payable_paise, 35910);
  assert.equal(dashboard.body.rating_avg, 5);

  const reviews = await call(baseUrl, sc('/mentor/reviews'), reqGet(MENTOR1));
  assert.equal(reviews.body.data.length, 1);
});

test('per-minute bounds + price; cancel before acceptance queues refund; admin refund hits Razorpay', async () => {
  const tooShort = await book(STUDENT1, {
    mentor_id: M1,
    category: 'internships',
    query: 'Internship help',
    duration_model: 'per_minute',
    duration_minutes: 2,
  });
  assert.equal(tooShort.status, 400);

  const booked = await book(STUDENT1, {
    mentor_id: M1,
    category: 'internships',
    query: 'Internship help',
    duration_model: 'per_minute',
    duration_minutes: 10,
  });
  assert.equal(booked.status, 201);
  assert.equal(booked.body.order.amount, 10000, 'per-minute rate x minutes');
  const id = booked.body.consultation.id;
  const verified = await verifyOrder(sc(`/consultations/${id}/verify-payment`), booked.body.order.order_id, STUDENT1);
  assert.equal(verified.body.consultation.status, 'mentor_notified');

  const cancelled = await call(
    baseUrl,
    sc(`/consultations/${id}/cancel`),
    reqJson('POST', { reason: 'No longer needed' }, STUDENT1),
  );
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'refund_pending');

  const refunded = await call(
    baseUrl,
    sc(`/admin/consultations/${id}/refund`),
    reqJson('POST', { reason: 'Full refund, cancelled before acceptance' }, ADMIN),
  );
  assert.equal(refunded.status, 200);
  assert.equal(refunded.body.consultation.status, 'refunded');
  assert.equal(refunded.body.razorpay_initiated, true);
  assert.equal(refunded.body.refund.status, 'processed');
  assert.match(String(refunded.body.refund.razorpay_refund_id), /^rfnd_sc_/);
  assert.equal(razorpay.state.refunds.length, 1);
  assert.equal(razorpay.state.refunds[0].amount, 10000);

  const detail = await call(baseUrl, sc(`/admin/consultations/${id}`), reqGet(ADMIN));
  assert.equal(detail.status, 200);
  const actions = detail.body.events.map((e: Record<string, unknown>) => e.action);
  assert.ok(actions.includes('cancelled') && actions.includes('refunded'));
  assert.equal(detail.body.payment.status, 'paid');
});

test('decline queues refund; admin reassigns same-college only; new mentor completes', async () => {
  const booked = await book(STUDENT2, {
    mentor_id: M1,
    category: 'personal_experience',
    query: 'Your experience?',
    duration_model: 'thirty_min',
  });
  assert.equal(booked.status, 201);
  assert.equal(booked.body.order.amount, 49900, 'settings default price');
  const id = booked.body.consultation.id;
  await verifyOrder(sc(`/consultations/${id}/verify-payment`), booked.body.order.order_id, STUDENT2);

  const declined = await call(
    baseUrl,
    sc(`/consultations/${id}/decline`),
    reqJson('POST', { reason: 'Exams this week' }, MENTOR1),
  );
  assert.equal(declined.status, 200);
  assert.equal(declined.body.status, 'refund_pending');

  const wrongCollege = await call(
    baseUrl,
    sc(`/admin/consultations/${id}/reassign`),
    reqJson('POST', { mentor_id: M6 }, ADMIN),
  );
  assert.equal(wrongCollege.status, 400);

  const reassigned = await call(
    baseUrl,
    sc(`/admin/consultations/${id}/reassign`),
    reqJson('POST', { mentor_id: M2, reason: 'Mentor declined' }, ADMIN),
  );
  assert.equal(reassigned.status, 200);
  assert.equal(reassigned.body.status, 'mentor_notified');
  assert.equal(reassigned.body.mentor_id, M2);
  assert.equal(reassigned.body.refund_id, null);
  assert.ok(Date.parse(reassigned.body.sla_deadline_at) > Date.now() + 3.9 * 3600_000, 'deadline reset');
  const refundRow = (fake.store['refunds'] ?? []).find((r) => r.user_id === STUDENT2);
  assert.equal(refundRow?.status, 'rejected', 'pending refund superseded by reassignment');

  assert.equal((await call(baseUrl, sc(`/consultations/${id}/accept`), reqJson('POST', {}, MENTOR2))).status, 200);
  assert.equal((await call(baseUrl, sc(`/consultations/${id}/start`), reqJson('POST', {}, MENTOR2))).status, 200);
  assert.equal((await call(baseUrl, sc(`/consultations/${id}/complete`), reqJson('POST', undefined, MENTOR2))).status, 200);
  const confirmed = await call(baseUrl, sc(`/consultations/${id}/confirm`), reqJson('POST', undefined, STUDENT2));
  assert.equal(confirmed.body.status, 'completed');
  const earning = (fake.store['student_connect_earnings'] ?? []).find((e) => e.consultation_id === id);
  assert.equal(earning?.net_paise, 44910);
  assert.equal(earning?.status, 'payable');
});

test('webhook capture advances booking idempotently; failed payment keeps booking retryable', async () => {
  const booked = await book(STUDENT1, {
    mentor_id: M2,
    category: 'other',
    query: 'A question',
    duration_model: 'thirty_min',
  });
  const id = booked.body.consultation.id;
  (globalThis as Record<string, unknown>).__webhookConsultation = id;
  const orderId = booked.body.order.order_id;
  assert.equal(await webhook('payment.captured', orderId, 49900), 200);
  assert.equal(consultationRow(id).status, 'mentor_notified');
  assert.ok(consultationRow(id).sla_deadline_at);
  assert.ok(consultationRow(id).conversation_id);

  const code = consultationRow(id).booking_code;
  assert.equal(await webhook('payment.captured', orderId, 49900), 200, 'replay is a no-op');
  const notes = notificationsFor(MENTOR2).filter(
    (n) => (n.metadata as Record<string, unknown>)?.booking_code === code,
  );
  assert.equal(notes.length, 1, 'mentor notified once');

  assert.equal(await webhook('payment.captured', orderId, 49900, true), 400, 'bad signature rejected');

  const retry = await book(STUDENT2, {
    mentor_id: M2,
    category: 'other',
    query: 'Another question',
    duration_model: 'thirty_min',
  });
  const retryId = retry.body.consultation.id;
  const retryOrder = retry.body.order.order_id;
  assert.equal(await webhook('payment.failed', retryOrder, 49900), 200);
  assert.equal(consultationRow(retryId).status, 'payment_pending', 'failed payment does not cancel booking');
  const failedPayment = (fake.store['payments'] ?? []).find((p) => p.razorpay_order_id === retryOrder);
  assert.equal(failedPayment?.status, 'failed');

  const rebooked = await book(STUDENT2, {
    mentor_id: M2,
    category: 'other',
    query: 'Another question',
    duration_model: 'thirty_min',
  });
  assert.equal(rebooked.body.consultation.id, retryId, 'dedupe returns the same booking');
  assert.notEqual(rebooked.body.order.order_id, retryOrder, 'with a fresh order after failure');
  const cancelled = await call(baseUrl, sc(`/consultations/${retryId}/cancel`), reqJson('POST', {}, STUDENT2));
  assert.equal(cancelled.body.status, 'cancelled');
});

test('SLA sweep: reminder once, breach queues refund, stale unpaid expires; admin-only', async () => {
  const id = (globalThis as Record<string, unknown>).__webhookConsultation as string;
  const row = consultationRow(id);
  row.sla_deadline_at = new Date(Date.now() + 30 * 60_000).toISOString();
  row.reminder_sent_at = null;
  fake.seed('student_connect_consultations', [
    {
      booking_code: 'SC-2020-OLD001',
      user_id: STUDENT1,
      mentor_id: M1,
      college_id: PUB,
      category: 'other',
      query: 'Stale',
      duration_model: 'thirty_min',
      duration_minutes: 30,
      price_paise: 49900,
      commission_percent: 10,
      mentor_earning_paise: 44910,
      status: 'payment_pending',
      created_at: new Date(Date.now() - 25 * 3600_000).toISOString(),
    },
  ]);

  const forbidden = await call(baseUrl, sc('/admin/sla-sweep'), reqJson('POST', undefined, STUDENT1));
  assert.equal(forbidden.status, 403);

  const sweep1 = await call(baseUrl, sc('/admin/sla-sweep'), reqJson('POST', undefined, ADMIN));
  assert.equal(sweep1.status, 200);
  assert.equal(sweep1.body.reminders_sent, 1);
  assert.equal(sweep1.body.expired, 1);
  assert.ok(row.reminder_sent_at);
  const reminders = notificationsFor(MENTOR2).filter((n) => String(n.title).startsWith('Reminder:'));
  assert.equal(reminders.length, 1);

  const sweep2 = await call(baseUrl, sc('/admin/sla-sweep'), reqJson('POST', undefined, ADMIN));
  assert.equal(sweep2.body.reminders_sent, 0, 'reminder is sent once');

  row.sla_deadline_at = new Date(Date.now() - 60_000).toISOString();
  const sweep3 = await call(baseUrl, sc('/admin/sla-sweep'), reqJson('POST', undefined, ADMIN));
  assert.equal(sweep3.body.sla_breached, 1);
  assert.equal(row.status, 'refund_pending', 'auto-refund on breach');
  assert.ok(row.sla_breached_at);
  assert.ok(row.refund_id);
  const sweep4 = await call(baseUrl, sc('/admin/sla-sweep'), reqJson('POST', undefined, ADMIN));
  assert.equal(sweep4.body.sla_breached, 0, 'breach is idempotent');

  const reassigned = await call(
    baseUrl,
    sc(`/admin/consultations/${id}/reassign`),
    reqJson('POST', { mentor_id: M1, reason: 'SLA breach recovery' }, ADMIN),
  );
  assert.equal(reassigned.body.status, 'mentor_notified');
  const declined = await call(
    baseUrl,
    sc(`/consultations/${id}/decline`),
    reqJson('POST', { reason: 'Unavailable' }, MENTOR1),
  );
  assert.equal(declined.body.status, 'refund_pending');
  const refunded = await call(baseUrl, sc(`/admin/consultations/${id}/refund`), reqJson('POST', {}, ADMIN));
  assert.equal(refunded.body.consultation.status, 'refunded');
});

test('subscription: plan CRUD, purchase+verify, minute deduction, insufficient, restoration', async () => {
  const plan = await call(
    baseUrl,
    sc('/admin/subscription-plans'),
    reqJson('POST', { name: 'Starter 300', college_id: PUB, price_paise: 99900, validity_days: 30, included_minutes: 300 }, ADMIN),
  );
  assert.equal(plan.status, 201);
  planId = plan.body.id;

  const plans = await call(baseUrl, sc('/subscription-plans'), reqGet(STUDENT1));
  assert.equal(plans.body.subscription_enabled, true);
  assert.equal(plans.body.data.length, 1);

  const purchase = await call(baseUrl, sc('/subscriptions/purchase'), reqJson('POST', { plan_id: planId }, STUDENT1));
  assert.equal(purchase.status, 201);
  assert.equal(purchase.body.order.amount, 99900);
  subscriptionId = purchase.body.subscription.id;

  const verified = await call(
    baseUrl,
    sc(`/subscriptions/${subscriptionId}/verify-payment`),
    reqJson(
      'POST',
      {
        razorpay_order_id: purchase.body.order.order_id,
        razorpay_payment_id: `pay_${purchase.body.order.order_id}`,
        razorpay_signature: signature(purchase.body.order.order_id, `pay_${purchase.body.order.order_id}`),
      },
      STUDENT1,
    ),
  );
  assert.equal(verified.status, 200);
  assert.equal(verified.body.subscription.status, 'active');
  assert.equal(verified.body.subscription.minutes_remaining, 300);
  assert.ok(verified.body.subscription.expires_at);

  const booked = await book(STUDENT1, {
    mentor_id: M1,
    category: 'scholarships_fees',
    query: 'Scholarship help',
    duration_model: 'subscription',
    duration_minutes: 30,
    subscription_id: subscriptionId,
  });
  assert.equal(booked.status, 201);
  assert.equal(booked.body.payment_required, false);
  assert.equal(booked.body.consultation.status, 'mentor_notified');
  assert.equal(booked.body.consultation.price_paise, 9990, 'pro-rata value of 30 of 300 minutes');
  assert.equal(booked.body.subscription.minutes_remaining, 270);
  const subConsultationId = booked.body.consultation.id;

  const mine = await call(baseUrl, sc('/subscriptions/mine'), reqGet(STUDENT1));
  assert.equal(mine.body.data[0].minutes_remaining, 270);

  const big1 = await book(STUDENT1, {
    mentor_id: M2, category: 'other', query: 'Long session', duration_model: 'subscription',
    duration_minutes: 120, subscription_id: subscriptionId,
  });
  assert.equal(big1.status, 201);
  const big2 = await book(STUDENT1, {
    mentor_id: M1, category: 'other', query: 'Long session 2', duration_model: 'subscription',
    duration_minutes: 120, subscription_id: subscriptionId,
  });
  assert.equal(big2.status, 201);
  const insufficient = await book(STUDENT1, {
    mentor_id: M2, category: 'campus_life', query: 'Too long', duration_model: 'subscription',
    duration_minutes: 60, subscription_id: subscriptionId,
  });
  assert.equal(insufficient.status, 400);
  assert.match(insufficient.body.error, /Insufficient subscription minutes/);

  const cancelled = await call(baseUrl, sc(`/consultations/${subConsultationId}/cancel`), reqJson('POST', {}, STUDENT1));
  assert.equal(cancelled.body.status, 'cancelled', 'subscription cancel restores minutes, no cash refund');
  const mineAfter = await call(baseUrl, sc('/subscriptions/mine'), reqGet(STUDENT1));
  assert.equal(mineAfter.body.data[0].minutes_remaining, 60, '30 minutes restored');

  await call(baseUrl, sc(`/consultations/${big1.body.consultation.id}/cancel`), reqJson('POST', {}, STUDENT1));
  await call(baseUrl, sc(`/consultations/${big2.body.consultation.id}/cancel`), reqJson('POST', {}, STUDENT1));

  const renamed = await call(
    baseUrl,
    sc(`/admin/subscription-plans/${planId}`),
    reqJson('PUT', { name: 'Starter 300 (2026)' }, ADMIN),
  );
  assert.equal(renamed.body.name, 'Starter 300 (2026)');
  const deletePurchased = await call(baseUrl, sc(`/admin/subscription-plans/${planId}`), reqJson('DELETE', undefined, ADMIN));
  assert.equal(deletePurchased.status, 409);
});

test('payouts: amount must match payable total; processed payout pays earnings', async () => {
  const earnings = await call(baseUrl, sc('/mentor/earnings'), reqGet(MENTOR1));
  assert.equal(earnings.body.summary.payable_paise, 35910);
  const mainEarning = earnings.body.data.find(
    (e: Record<string, unknown>) => e.consultation_id === mainConsultationId,
  );

  const mismatch = await call(
    baseUrl,
    sc('/admin/payouts'),
    reqJson('POST', { mentor_id: M1, amount_paise: 1 }, ADMIN),
  );
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.payable_total_paise, 35910);

  const payout = await call(
    baseUrl,
    sc('/admin/payouts'),
    reqJson('POST', { mentor_id: M1, earning_ids: [mainEarning.id], method_note: 'UPI manual' }, ADMIN),
  );
  assert.equal(payout.status, 201);
  assert.equal(payout.body.payout.amount_paise, 35910);
  assert.equal(payout.body.payout.status, 'processed');
  assert.equal(payout.body.earnings_paid, 1);
  const earningRow = (fake.store['student_connect_earnings'] ?? []).find((e) => e.id === mainEarning.id);
  assert.equal(earningRow?.status, 'paid');
  assert.equal(earningRow?.payout_id, payout.body.payout.id);

  const mentorPayouts = await call(baseUrl, sc('/mentor/payouts'), reqGet(MENTOR1));
  assert.equal(mentorPayouts.body.data.length, 1);
  const adminPayouts = await call(baseUrl, sc(`/admin/payouts?mentor_id=${M1}`), reqGet(ADMIN));
  assert.equal(adminPayouts.body.total, 1);
});

test('analytics + admin queue + privacy; refund-request then admin reject restores completed', async () => {
  const forbidden = await call(baseUrl, sc('/admin/analytics'), reqGet(STUDENT1));
  assert.equal(forbidden.status, 403);

  const analytics = await call(baseUrl, sc('/admin/analytics'), reqGet(ADMIN));
  assert.equal(analytics.status, 200);
  assert.equal(analytics.body.mentors.total, 6);
  assert.equal(analytics.body.mentors.verified, 4);
  assert.equal(analytics.body.mentors.pending, 1);
  assert.ok(analytics.body.premium.completed >= 2);
  assert.ok(analytics.body.premium.popular_categories.length > 0);
  assert.ok(analytics.body.premium.by_college.length > 0);
  // Paid: main 39900 + per-minute 10000 + decline/reassign 49900 +
  // webhook 49900 + subscription 99900 (+ failed/cancelled unpaid excluded)
  assert.equal(analytics.body.revenue.paid_paise, 39900 + 10000 + 49900 + 49900 + 99900);
  assert.equal(analytics.body.revenue.subscription_paise, 99900);
  assert.ok(analytics.body.sla.breached >= 1);
  assert.ok(analytics.body.sla.breach_rate > 0);
  assert.equal(analytics.body.earnings.paid_paise, 35910);
  assert.ok('alerts' in analytics.body);

  const queue = await call(baseUrl, sc(`/admin/consultations?status=completed&q=${mainBookingCode}`), reqGet(ADMIN));
  assert.equal(queue.body.total, 1);
  assert.equal(queue.body.data[0].id, mainConsultationId);

  const mentorList = await call(baseUrl, sc('/mentor/consultations?status=completed'), reqGet(MENTOR2));
  assert.ok(mentorList.body.data.every((c: Record<string, unknown>) => c.mentor_id === M2));

  const mine = await call(baseUrl, sc('/consultations/mine'), reqGet(STUDENT1));
  assert.ok(mine.body.data.length >= 3);
  assert.ok(mine.body.data.every((c: Record<string, unknown>) => c.user_id === STUDENT1));

  const refundRequest = await call(
    baseUrl,
    sc(`/consultations/${mainConsultationId}/refund-request`),
    reqJson('POST', { reason: 'Not satisfied' }, STUDENT1),
  );
  assert.equal(refundRequest.body.status, 'refund_pending');
  const rejected = await call(
    baseUrl,
    sc(`/admin/consultations/${mainConsultationId}/refund-reject`),
    reqJson('POST', { reason: 'Consultation was delivered and confirmed' }, ADMIN),
  );
  assert.equal(rejected.body.status, 'completed');
});

test('mentor queue cap blocks booking; subscription webhook activates', async () => {
  const seeded = fake.seed(
    'student_connect_consultations',
    Array.from({ length: 5 }, (_, i) => ({
      booking_code: `SC-2026-CAP00${i}`,
      user_id: STUDENT2,
      mentor_id: M6,
      college_id: PUB2,
      category: 'other',
      query: 'Queued',
      duration_model: 'thirty_min',
      duration_minutes: 30,
      price_paise: 49900,
      commission_percent: 10,
      mentor_earning_paise: 44910,
      status: 'mentor_notified',
      sla_deadline_at: new Date(Date.now() + 3600_000).toISOString(),
    })),
  );
  const blocked = await book(STUDENT1, {
    mentor_id: M6,
    category: 'other',
    query: 'Please help',
    duration_model: 'thirty_min',
  });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /fully booked/);
  fake.store['student_connect_consultations'] = (fake.store['student_connect_consultations'] ?? []).filter(
    (r) => !seeded.some((s) => s.id === r.id),
  );

  const purchase = await call(baseUrl, sc('/subscriptions/purchase'), reqJson('POST', { plan_id: planId }, STUDENT2));
  assert.equal(purchase.status, 201);
  assert.equal(await webhook('payment.captured', purchase.body.order.order_id, 99900), 200);
  const sub = (fake.store['student_connect_subscriptions'] ?? []).find(
    (s) => s.id === purchase.body.subscription.id,
  );
  assert.equal(sub?.status, 'active');
  assert.ok(sub?.expires_at);
});
