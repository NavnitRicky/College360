/**
 * Verified Student Connect Stage D scenario tests — ONLY the gaps the
 * Stage A/B suites (student-connect.test.ts,
 * student-connect-premium.test.ts) do not already cover:
 *   S1 listing removal on reject/info-requested (not just suspend),
 *      signed document URLs for owner/admin only, never public.
 *   S2 open free request claimed by exactly one mentor, mentor
 *      notification, two-way messaging with read-marking, outsider 404.
 *   S3/S5 admin college-pricing change reflected in public summary AND
 *      the next booking (existing booking keeps its price), mentor
 *      notification carries the SLA deadline, review notification link.
 *   S4 lazy SLA breach on read (no sweep), admin analytics alerts,
 *      auto-refund-off breach stays sla_breached, reassign notifies
 *      student + both mentors, already-refunded response shape.
 *   S6 every admin route family 403 for a normal user; suspended
 *      mentor cannot accept/start premium; cross-mentor read 404;
 *      payment verify bypasses (wrong amount / uncaptured / wrong
 *      order) 402; webhook amount mismatch never advances a booking.
 *   Subscription-activation notification link resolves to a real route.
 * Mocked Razorpay (real HMAC) + fake-supabase, like the Stage B suite.
 * Stateful, run in order; HTTP calls kept under the 100/15min limit
 * (the webhook route sits before the rate limiter).
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { FakeSupabase } from './fake-supabase';
import {
  bootTestApp,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  type CallResult,
  type TestServer,
} from './test-helpers';
import { resetRazorpayCache, setRazorpayClientForTests } from '../src/lib/razorpay';

const ADMIN = 'c0000000-0000-4000-8000-0000000000a1';
const MENTOR1 = 'c0000000-0000-4000-8000-0000000000b1';
const MENTOR2 = 'c0000000-0000-4000-8000-0000000000b2';
const MENTOR_NEW = 'c0000000-0000-4000-8000-0000000000b3';
const STUDENT1 = 'c0000000-0000-4000-8000-0000000000c1';
const STUDENT2 = 'c0000000-0000-4000-8000-0000000000c2';
const PUB = 'c0000000-0000-4000-8000-000000000101';
const M1 = 'c0000000-0000-4000-8000-000000000201';
const M2 = 'c0000000-0000-4000-8000-000000000202';

const KEY_SECRET = 'test_key_secret_sc_d';
const WEBHOOK_SECRET = 'test_webhook_secret_sc_d';
const sc = (path: string): string => `/api/student-connect${path}`;

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;
let pricingRowId = '';
let lazyBreachId = '';

function makeFakeRazorpay() {
  const state = {
    seq: 0,
    payments: new Map<string, { order_id: string; amount: number; status: string }>(),
    refunds: [] as Array<{ paymentId: string; amount: number }>,
  };
  const client = {
    orders: {
      create: async (args: { amount: number; currency: string; receipt: string }) => {
        state.seq += 1;
        const id = `order_scd_${state.seq}`;
        state.payments.set(`pay_${id}`, { order_id: id, amount: args.amount, status: 'captured' });
        return { id, amount: args.amount, currency: args.currency, receipt: args.receipt };
      },
    },
    payments: {
      fetch: async (paymentId: string) => {
        const payment = state.payments.get(paymentId);
        if (!payment) throw new Error('payment not found');
        return { id: paymentId, order_id: payment.order_id, amount: payment.amount, currency: 'INR', status: payment.status };
      },
      refund: async (paymentId: string, params: { amount: number }) => {
        state.refunds.push({ paymentId, amount: params.amount });
        return { id: `rfnd_scd_${state.refunds.length}`, payment_id: paymentId, amount: params.amount, status: 'processed' };
      },
    },
  };
  return { state, client };
}
let razorpay: ReturnType<typeof makeFakeRazorpay>;

const signature = (orderId: string, paymentId: string): string =>
  createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');

async function verifyOrder(path: string, orderId: string, userId: string): Promise<CallResult> {
  const paymentId = `pay_${orderId}`;
  return call(baseUrl, path, reqJson('POST', {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature(orderId, paymentId),
  }, userId));
}

async function bookAndPay(studentId: string, mentorId: string, category: string): Promise<CallResult> {
  const booked = await call(baseUrl, sc('/consultations'), reqJson('POST', {
    mentor_id: mentorId, category, query: 'Scenario question', duration_model: 'thirty_min',
  }, studentId));
  assert.equal(booked.status, 201, JSON.stringify(booked.body));
  const verified = await verifyOrder(
    sc(`/consultations/${booked.body.consultation.id}/verify-payment`),
    booked.body.order.order_id,
    studentId,
  );
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return verified;
}

async function webhook(event: string, orderId: string, amount: number): Promise<number> {
  const rawBody = JSON.stringify({
    event,
    payload: { payment: { entity: { id: `pay_${orderId}`, order_id: orderId, amount, status: 'captured' } } },
  });
  const res = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-razorpay-signature': createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex'),
    },
    body: rawBody,
  });
  return res.status;
}

const notificationsFor = (userId: string): Array<Record<string, unknown>> =>
  (fake.store['notifications'] ?? []).filter((n) => n.user_id === userId);
const consultationRow = (id: string): Record<string, unknown> => {
  const row = (fake.store['student_connect_consultations'] ?? []).find((r) => r.id === id);
  assert.ok(row, `consultation ${id} in store`);
  return row;
};

function mentorRow(id: string, userId: string, name: string): Record<string, unknown> {
  return {
    id, user_id: userId, college_id: PUB, full_name: name,
    email: `${userId}@example.com`, phone: '+919999999999',
    registration_number: `REG-${id.slice(-3)}`, course: 'B.Tech', branch: 'CSE',
    current_year: 3, graduation_year: 2027, expertise: ['Placements'], languages: ['English'],
    availability_status: 'available', verification_status: 'approved',
    documents: [{ name: 'id.pdf', storage_path: `${userId}/id.pdf` }],
    rating_avg: 0, rating_count: 0, free_connect_enabled: true, premium_enabled: true,
  };
}

before(async () => {
  process.env.SUPER_ADMIN_EMAILS = `${ADMIN}@example.com`;
  process.env.RAZORPAY_KEY_ID = 'test_key_id';
  process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  fake = newFake();
  // Fake private storage bucket: signed upload/download URLs.
  (fake as unknown as Record<string, unknown>).storage = {
    from: (bucket: string) => ({
      createSignedUploadUrl: async (path: string) => ({
        data: { signedUrl: `https://storage.example/${bucket}/${path}?upload=1`, token: 'tok', path },
        error: null,
      }),
      createSignedUrl: async (path: string) => ({
        data: { signedUrl: `https://storage.example/${bucket}/${path}?download=1` },
        error: null,
      }),
    }),
  };
  fake.seed('colleges', [
    { id: PUB, name: 'Scenario College', slug: 'scenario', type: 'private', state: 'S', city: 'C1', status: 'published', participating: true },
  ]);
  fake.seed('student_profiles', [
    { user_id: STUDENT1, full_name: 'Student One', college_id: PUB, course: 'B.Tech', branch: 'CSE', academic_year: 1, graduation_year: 2029, is_public: true },
    { user_id: STUDENT2, full_name: 'Student Two', college_id: PUB, course: 'B.Tech', branch: 'ECE', academic_year: 1, graduation_year: 2029, is_public: true },
  ]);
  fake.seed('student_connect_mentors', [
    mentorRow(M1, MENTOR1, 'Meera CSE Mentor'),
    mentorRow(M2, MENTOR2, 'Arjun CSE Mentor'),
  ]);
  fake.seed('student_connect_settings', [{
    id: 1, free_connect_enabled: true, premium_enabled: true, sla_hours: 4,
    commission_percent: 10, per_minute_enabled: true, thirty_min_enabled: true,
    hourly_enabled: true, subscription_enabled: true,
    per_minute_price_paise: 1000, thirty_min_price_paise: 49900, hourly_price_paise: 89900,
    reminder_minutes_before_deadline: 60, sla_breach_auto_refund: true,
  }]);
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

test('S1/S6: reject + info-requested remove listing; documents signed for owner/admin only, never public', async () => {
  const upload = await call(baseUrl, sc('/documents/upload-url'),
    reqJson('POST', { file_name: 'id card.pdf', content_type: 'application/pdf', file_size: 2048 }, MENTOR_NEW));
  assert.equal(upload.status, 200);
  assert.equal(upload.body.bucket, 'student-connect-documents');
  assert.ok(String(upload.body.storage_path).startsWith(`${MENTOR_NEW}/`), 'upload path under own prefix');
  assert.ok(upload.body.upload_url);
  const unauthUpload = await call(baseUrl, sc('/documents/upload-url'),
    reqJson('POST', { file_name: 'id.pdf', content_type: 'application/pdf' }));
  assert.equal(unauthUpload.status, 401);

  const apply = (reg: string) => call(baseUrl, sc('/mentors/apply'), reqJson('POST', {
    college_id: PUB, full_name: 'New Mentor', email: 'new@example.com', phone: '+919888888888',
    registration_number: reg, course: 'B.Tech', branch: 'CSE', current_year: 2, graduation_year: 2028,
    expertise: [], languages: ['English'],
    documents: [{ name: 'id.pdf', storage_path: upload.body.storage_path }],
  }, MENTOR_NEW));
  const applied = await apply('REG-NEW-1');
  assert.equal(applied.status, 201);
  const newId = applied.body.id;
  assert.match(String(applied.body.documents[0].download_url), /download=1/, 'owner gets signed download URL');

  const listedIds = async (): Promise<string[]> => {
    const listed = await call(baseUrl, sc(`/colleges/${PUB}/mentors`));
    assert.equal(listed.status, 200);
    assert.ok(!JSON.stringify(listed.body).includes('storage.example'), 'no signed URLs in public payload');
    assert.ok(!JSON.stringify(listed.body).includes(String(upload.body.storage_path)), 'no document paths in public payload');
    return listed.body.data.map((m: { id: string }) => m.id);
  };
  assert.ok(!(await listedIds()).includes(newId), 'pending not listed');
  const searched = await call(baseUrl, sc('/mentors/search?q=New%20Mentor'));
  assert.equal(searched.body.total, 0, 'pending not searchable');

  const adminDetail = await call(baseUrl, sc(`/admin/mentors/${newId}`), reqGet(ADMIN));
  assert.match(String(adminDetail.body.documents[0].download_url), /download=1/, 'admin gets signed download URL');
  const otherMe = await call(baseUrl, sc('/mentors/me'), reqGet(STUDENT1));
  assert.equal(otherMe.status, 404, 'another user cannot read the application/documents');

  await call(baseUrl, sc(`/admin/mentors/${newId}/approve`), reqJson('POST', {}, ADMIN));
  assert.ok((await listedIds()).includes(newId), 'approved listed');

  // Identity change -> pending (unlisted) -> reject (still unlisted)
  // -> resubmit -> info-requested (still unlisted).
  const identity = await apply('REG-NEW-2');
  assert.equal(identity.body.verification_status, 'pending');
  assert.ok(!(await listedIds()).includes(newId), 're-verification unlists');
  const rejected = await call(baseUrl, sc(`/admin/mentors/${newId}/reject`),
    reqJson('POST', { reason: 'ID mismatch' }, ADMIN));
  assert.equal(rejected.body.verification_status, 'rejected');
  assert.ok(!(await listedIds()).includes(newId), 'rejected not listed');
  await apply('REG-NEW-2');
  const info = await call(baseUrl, sc(`/admin/mentors/${newId}/request-info`),
    reqJson('POST', { reason: 'Upload fee receipt' }, ADMIN));
  assert.equal(info.body.verification_status, 'info_requested');
  assert.ok(!(await listedIds()).includes(newId), 'info-requested not listed');
  const searchedAfter = await call(baseUrl, sc('/mentors/search?q=New%20Mentor'));
  assert.equal(searchedAfter.body.total, 0);
});

test('S2: open request claimed by one mentor only; notified; two-way messaging + read-marking; outsider 404', async () => {
  const created = await call(baseUrl, sc('/free-requests'),
    reqJson('POST', { college_id: PUB, message: 'Anyone from CSE?' }, STUDENT1));
  assert.equal(created.status, 201);
  const requestId = created.body.id;
  for (const mentorUser of [MENTOR1, MENTOR2]) {
    const notes = notificationsFor(mentorUser).filter(
      (n) => (n.metadata as Record<string, unknown>)?.request_id === requestId,
    );
    assert.equal(notes.length, 1, 'each eligible mentor notified once');
    assert.equal(notes[0].link, `/student-connect/inbox?request=${requestId}`);
  }

  const accepted = await call(baseUrl, sc(`/free-requests/${requestId}/accept`), reqJson('POST', {}, MENTOR1));
  assert.equal(accepted.status, 200);
  const conversationId = accepted.body.conversation_id;
  const secondClaim = await call(baseUrl, sc(`/free-requests/${requestId}/accept`), reqJson('POST', {}, MENTOR2));
  assert.notEqual(secondClaim.status, 200, 'second mentor cannot claim an accepted open request');
  const threads = (fake.store['conversations'] ?? []).filter(
    (c) => c.student_connect_request_id === requestId,
  );
  assert.equal(threads.length, 1, 'exactly one conversation created');

  const sent1 = await call(baseUrl, `/api/conversations/${conversationId}/messages`,
    reqJson('POST', { body: 'Hi mentor' }, STUDENT1));
  assert.equal(sent1.status, 201);
  const sent2 = await call(baseUrl, `/api/conversations/${conversationId}/messages`,
    reqJson('POST', { body: 'Hi student' }, MENTOR1));
  assert.equal(sent2.status, 201);

  const outsider = await call(baseUrl, `/api/conversations/${conversationId}/messages`, reqGet(STUDENT2));
  assert.equal(outsider.status, 404, 'non-participant cannot read the thread');

  const mentorRead = await call(baseUrl, `/api/conversations/${conversationId}/read`, reqJson('POST', {}, MENTOR1));
  assert.equal(mentorRead.body.marked, 1, 'mentor read-marks the student message');
  const studentRead = await call(baseUrl, `/api/conversations/${conversationId}/read`, reqJson('POST', {}, STUDENT1));
  assert.equal(studentRead.body.marked, 1, 'student read-marks the mentor message');
  const list = await call(baseUrl, '/api/conversations', reqGet(STUDENT1));
  const conv = list.body.data.find((c: { id: string }) => c.id === conversationId);
  assert.equal(conv.unread_count, 0);
});

test('S5/S3: admin college pricing -> summary + next booking; paid flow to review, earnings math, links', async () => {
  const pricing = await call(baseUrl, sc('/admin/pricing'),
    reqJson('POST', { college_id: PUB, duration_model: 'thirty_min', price_paise: 39900 }, ADMIN));
  assert.equal(pricing.status, 201);
  pricingRowId = pricing.body.id;

  const summary = await call(baseUrl, sc(`/colleges/${PUB}`));
  const thirty = summary.body.pricing.find((p: { duration_model: string }) => p.duration_model === 'thirty_min');
  assert.equal(thirty.price_paise, 39900);
  assert.equal(thirty.source, 'college');

  const booked = await call(baseUrl, sc('/consultations'), reqJson('POST', {
    mentor_id: M1, category: 'placements_careers', query: 'Placement prep?',
    duration_model: 'thirty_min', price_paise: 1,
  }, STUDENT1));
  assert.equal(booked.status, 201);
  assert.equal(booked.body.order.amount, 39900, 'manipulated client price ignored');
  const consultationId = booked.body.consultation.id;

  // Admin reprices AFTER booking: summary + future bookings move,
  // the existing booking keeps its snapshotted price.
  const repriced = await call(baseUrl, sc(`/admin/pricing/${pricingRowId}`),
    reqJson('PUT', { price_paise: 44900 }, ADMIN));
  assert.equal(repriced.body.price_paise, 44900);
  const summary2 = await call(baseUrl, sc(`/colleges/${PUB}`));
  assert.equal(
    summary2.body.pricing.find((p: { duration_model: string }) => p.duration_model === 'thirty_min').price_paise,
    44900,
  );

  const verified = await verifyOrder(
    sc(`/consultations/${consultationId}/verify-payment`), booked.body.order.order_id, STUDENT1);
  assert.equal(verified.status, 200);
  assert.equal(verified.body.consultation.price_paise, 39900, 'existing booking price unchanged');
  const deadline = verified.body.consultation.sla_deadline_at;
  const mentorNote = notificationsFor(MENTOR1).find(
    (n) => (n.metadata as Record<string, unknown>)?.consultation_id === consultationId
      && String(n.title).startsWith('New premium consultation'),
  );
  assert.ok(mentorNote, 'mentor notified on confirmation');
  assert.ok(String(mentorNote.body).includes(deadline), 'notification carries the SLA deadline');
  assert.equal(mentorNote.link, '/student-connect/mentor/consultations');

  assert.equal((await call(baseUrl, sc(`/consultations/${consultationId}/accept`), reqJson('POST', {}, MENTOR1))).status, 200);
  assert.equal((await call(baseUrl, sc(`/consultations/${consultationId}/start`), reqJson('POST', {}, MENTOR1))).status, 200);
  assert.equal((await call(baseUrl, sc(`/consultations/${consultationId}/complete`), reqJson('POST', undefined, MENTOR1))).status, 200);
  const confirmed = await call(baseUrl, sc(`/consultations/${consultationId}/confirm`), reqJson('POST', undefined, STUDENT1));
  assert.equal(confirmed.body.status, 'completed');
  const earning = (fake.store['student_connect_earnings'] ?? []).find((e) => e.consultation_id === consultationId);
  assert.equal(earning?.gross_paise, 39900);
  assert.equal(earning?.commission_paise, 3990);
  assert.equal(earning?.net_paise, 35910);
  assert.equal(earning?.status, 'payable');

  const review = await call(baseUrl, sc(`/consultations/${consultationId}/review`),
    reqJson('POST', { rating: 4, body: 'Helpful' }, STUDENT1));
  assert.equal(review.status, 201);
  assert.equal(review.body.review.reviewer_id, STUDENT1);
  assert.equal(review.body.mentor_rating_avg, 4);
  assert.equal(review.body.mentor_rating_count, 1);
  const reviewNote = notificationsFor(MENTOR1).find((n) => String(n.title).includes('review'));
  assert.equal(reviewNote?.link, '/student-connect/mentor?section=reviews', 'review link resolves to a real section');
});

test('S6: payment verify bypasses fail (wrong amount / uncaptured / wrong order); webhook amount guard', async () => {
  const booked = await call(baseUrl, sc('/consultations'), reqJson('POST', {
    mentor_id: M2, category: 'campus_life', query: 'Campus life?', duration_model: 'thirty_min',
  }, STUDENT2));
  assert.equal(booked.status, 201);
  assert.equal(booked.body.order.amount, 44900, 'new booking uses repriced college price');
  const id = booked.body.consultation.id;
  const orderId = booked.body.order.order_id;
  const live = razorpay.state.payments.get(`pay_${orderId}`);
  assert.ok(live);

  const crossUser = await verifyOrder(sc(`/consultations/${id}/verify-payment`), orderId, STUDENT1);
  assert.equal(crossUser.status, 404, 'another user cannot verify this booking');

  live.amount = 44900 - 100;
  assert.equal((await verifyOrder(sc(`/consultations/${id}/verify-payment`), orderId, STUDENT2)).status, 402,
    'wrong captured amount rejected');
  live.amount = 44900;
  live.status = 'authorized';
  assert.equal((await verifyOrder(sc(`/consultations/${id}/verify-payment`), orderId, STUDENT2)).status, 402,
    'uncaptured payment rejected');
  live.status = 'captured';
  live.order_id = 'order_someone_else';
  assert.equal((await verifyOrder(sc(`/consultations/${id}/verify-payment`), orderId, STUDENT2)).status, 402,
    'payment for a different order rejected');
  assert.equal(consultationRow(id).status, 'payment_pending', 'no bypass confirmed the booking');
  live.order_id = orderId;
  const ok = await verifyOrder(sc(`/consultations/${id}/verify-payment`), orderId, STUDENT2);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.consultation.status, 'mentor_notified');

  // Webhook with a mismatched captured amount must not advance anything.
  const booked2 = await call(baseUrl, sc('/consultations'), reqJson('POST', {
    mentor_id: M2, category: 'internships', query: 'Internships?', duration_model: 'thirty_min',
  }, STUDENT2));
  const id2 = booked2.body.consultation.id;
  const order2 = booked2.body.order.order_id;
  assert.equal(await webhook('payment.captured', order2, 100), 200);
  assert.equal(consultationRow(id2).status, 'payment_pending', 'amount-mismatch webhook does not confirm');
  const paymentRow = (fake.store['payments'] ?? []).find((p) => p.razorpay_order_id === order2);
  assert.notEqual(paymentRow?.status, 'paid');
  assert.equal(await webhook('payment.captured', order2, 44900), 200);
  assert.equal(consultationRow(id2).status, 'mentor_notified');
  lazyBreachId = id2;
});

test('S4: lazy breach on read + auto-refund; alerts; auto-refund-off breach; reassign notifies all; refund replay shape', async () => {
  // Lazy breach (no sweep): deadline passes, student's own read flips it.
  const row = consultationRow(lazyBreachId);
  row.sla_deadline_at = new Date(Date.now() - 60_000).toISOString();
  const read = await call(baseUrl, sc(`/consultations/${lazyBreachId}`), reqGet(STUDENT2));
  assert.equal(read.status, 200);
  assert.equal(read.body.status, 'refund_pending', 'lazy evaluation breaches + queues auto-refund');
  assert.ok(read.body.sla_breached_at);
  assert.ok(read.body.refund_id);
  assert.equal(read.body.sla_status, 'breached');

  const analytics = await call(baseUrl, sc('/admin/analytics'), reqGet(ADMIN));
  assert.ok(analytics.body.alerts.refund_pending >= 1, 'admin alert: refund pending');

  const refunded = await call(baseUrl, sc(`/admin/consultations/${lazyBreachId}/refund`),
    reqJson('POST', { reason: 'SLA breach refund' }, ADMIN));
  assert.equal(refunded.body.consultation.status, 'refunded');
  const replay = await call(baseUrl, sc(`/admin/consultations/${lazyBreachId}/refund`),
    reqJson('POST', { reason: 'again' }, ADMIN));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.already_refunded, true);
  for (const field of ['refund', 'minutes_restored', 'razorpay_initiated', 'razorpay_status', 'earning_reversed', 'error']) {
    assert.ok(field in replay.body, `already-refunded response carries ${field} (frontend contract)`);
  }

  // Auto-refund OFF: breach rests at sla_breached and alerts as such.
  const settingsRow = (fake.store['student_connect_settings'] ?? [])[0];
  settingsRow.sla_breach_auto_refund = false;
  const verified = await bookAndPay(STUDENT1, M2, 'hostel_accommodation');
  const breachId = verified.body.consultation.id;
  consultationRow(breachId).sla_deadline_at = new Date(Date.now() - 60_000).toISOString();
  const queue = await call(baseUrl, sc('/admin/consultations?status=sla_breached'), reqGet(ADMIN));
  assert.ok(queue.body.data.some((c: { id: string }) => c.id === breachId),
    'lazy breach surfaces in the admin queue without a sweep');
  const analytics2 = await call(baseUrl, sc('/admin/analytics'), reqGet(ADMIN));
  assert.ok(analytics2.body.alerts.sla_breached >= 1, 'admin alert: SLA breached');
  settingsRow.sla_breach_auto_refund = true;

  const before = {
    student: notificationsFor(STUDENT1).length,
    oldMentor: notificationsFor(MENTOR2).length,
    newMentor: notificationsFor(MENTOR1).length,
  };
  const reassigned = await call(baseUrl, sc(`/admin/consultations/${breachId}/reassign`),
    reqJson('POST', { mentor_id: M1, reason: 'SLA breach recovery' }, ADMIN));
  assert.equal(reassigned.status, 200);
  assert.equal(reassigned.body.status, 'mentor_notified');
  assert.ok(Date.parse(reassigned.body.sla_deadline_at) > Date.now() + 3.9 * 3600_000, 'deadline reset');
  assert.ok(notificationsFor(STUDENT1).length > before.student, 'student notified of reassign');
  assert.ok(notificationsFor(MENTOR2).length > before.oldMentor, 'old mentor notified of reassign');
  const newMentorNotes = notificationsFor(MENTOR1).slice(before.newMentor);
  assert.ok(newMentorNotes.some((n) => n.link === '/student-connect/mentor/consultations'),
    'new mentor notified with a resolvable link');
  const declined = await call(baseUrl, sc(`/consultations/${breachId}/decline`),
    reqJson('POST', { reason: 'Unavailable' }, MENTOR1));
  assert.equal(declined.body.status, 'refund_pending');
});

test('S6: normal user gets 403 on every admin route family; unauthenticated admin 401', async () => {
  const attempts: Array<[string, RequestInit]> = [
    [sc('/admin/mentors'), reqGet(STUDENT1)],
    [sc(`/admin/mentors/${M1}`), reqGet(STUDENT1)],
    [sc(`/admin/mentors/${M1}/approve`), reqJson('POST', {}, STUDENT1)],
    [sc('/admin/settings'), reqGet(STUDENT1)],
    [sc('/admin/settings'), reqJson('PUT', { sla_hours: 1 }, STUDENT1)],
    [sc('/admin/pricing'), reqGet(STUDENT1)],
    [sc('/admin/pricing'), reqJson('POST', { duration_model: 'thirty_min', price_paise: 1 }, STUDENT1)],
    [sc('/admin/consultations'), reqGet(STUDENT1)],
    [sc('/admin/subscription-plans'), reqGet(STUDENT1)],
    [sc('/admin/payouts'), reqGet(STUDENT1)],
    [sc('/admin/payouts'), reqJson('POST', { mentor_id: M1 }, STUDENT1)],
    [sc('/admin/analytics'), reqGet(STUDENT1)],
    [sc('/admin/sla-sweep'), reqJson('POST', undefined, STUDENT1)],
  ];
  for (const [path, init] of attempts) {
    const res = await call(baseUrl, path, init);
    assert.equal(res.status, 403, `${init.method ?? 'GET'} ${path} must be admin-only`);
    assert.equal(typeof res.body.error, 'string');
  }
  const unauth = await call(baseUrl, sc('/admin/analytics'));
  assert.equal(unauth.status, 401);
});

test('S6: suspended mentor cannot accept/start premium; cross-mentor + cross-user reads 404', async () => {
  const verified = await bookAndPay(STUDENT1, M2, 'faculty_academics');
  const id = verified.body.consultation.id;

  const crossMentorRead = await call(baseUrl, sc(`/consultations/${id}`), reqGet(MENTOR1));
  assert.equal(crossMentorRead.status, 404, 'mentor A cannot read mentor B booking');
  const crossUserRead = await call(baseUrl, sc(`/consultations/${id}`), reqGet(STUDENT2));
  assert.equal(crossUserRead.status, 404, 'another student cannot read the booking');
  const crossMentorDecline = await call(baseUrl, sc(`/consultations/${id}/decline`),
    reqJson('POST', { reason: 'not mine' }, MENTOR1));
  assert.equal(crossMentorDecline.status, 404, 'mentor A cannot act on mentor B booking');

  const mentor2Row = (fake.store['student_connect_mentors'] ?? []).find((m) => m.id === M2);
  assert.ok(mentor2Row);
  mentor2Row.verification_status = 'suspended';
  const accept = await call(baseUrl, sc(`/consultations/${id}/accept`), reqJson('POST', {}, MENTOR2));
  assert.equal(accept.status, 403, 'suspended mentor cannot accept premium');
  const start = await call(baseUrl, sc(`/consultations/${id}/start`), reqJson('POST', {}, MENTOR2));
  assert.equal(start.status, 403, 'suspended mentor cannot start premium');
  mentor2Row.verification_status = 'approved';
  const declined = await call(baseUrl, sc(`/consultations/${id}/decline`),
    reqJson('POST', { reason: 'cleanup' }, MENTOR2));
  assert.equal(declined.body.status, 'refund_pending');
});

test('subscription activation notification link resolves to the subscriptions section', async () => {
  const plan = await call(baseUrl, sc('/admin/subscription-plans'),
    reqJson('POST', { name: 'Scenario 60', price_paise: 29900, validity_days: 30, included_minutes: 60 }, ADMIN));
  assert.equal(plan.status, 201);
  const purchase = await call(baseUrl, sc('/subscriptions/purchase'),
    reqJson('POST', { plan_id: plan.body.id }, STUDENT1));
  assert.equal(purchase.status, 201);
  const verified = await verifyOrder(
    sc(`/subscriptions/${purchase.body.subscription.id}/verify-payment`),
    purchase.body.order.order_id,
    STUDENT1,
  );
  assert.equal(verified.status, 200);
  assert.equal(verified.body.subscription.status, 'active');
  const note = notificationsFor(STUDENT1).find((n) => String(n.title).includes('subscription active'));
  assert.equal(note?.link, '/student-connect/my?section=subscriptions');
});
