/**
 * Phase 3 — Mentoring tests (brief §13).
 *
 * Boots a small Express app mounting ONLY the Phase 3 routers (the
 * shared app.ts is owned by the parent integration), against the
 * in-memory fake Supabase (see fake-supabase.ts) and a fake Razorpay
 * client installed via setRazorpayClientForTests(). HMAC values are
 * computed with real node:crypto — no mock signatures.
 *
 * Covers: booking validation, overlap rejection, self-booking 400,
 * accept-without-payment 402, create-order / verify (HMAC valid and
 * tampered, idempotent verify, 409 on a different payment id),
 * webhook valid / bad signature, mentor directory + profile, earnings.
 */
import { createHmac } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resetSupabaseCache, setSupabaseClientForTests } from '../src/lib/supabase';
import { resetRazorpayCache, setRazorpayClientForTests } from '../src/lib/razorpay';
import { mentorsRouter } from '../src/routes/mentors';
import { sessionsRouter } from '../src/routes/sessions';
import { paymentsRouter, paymentsWebhookRouter } from '../src/routes/payments';
import { createFakeSupabase, type FakeSupabase } from './fake-supabase';
import {
  COLLEGE_ID,
  USER_A,
  USER_B,
  USER_C,
  authHeader,
  call,
  closeServer,
  reqJson,
  seedBase,
  type CallResult,
  type TestServer,
} from './test-helpers';

const KEY_SECRET = 'test_razorpay_secret';
const WEBHOOK_SECRET = 'test_webhook_secret';

const MENTOR_USER = USER_B; // Bina Patel is the mentor
const STUDENT_USER = USER_A; // Aarav books sessions
const OTHER_USER = USER_C;

const FUTURE = (offsetMs: number): string => new Date(Date.now() + offsetMs).toISOString();
const DAY = 24 * 60 * 60 * 1000;

/** Fake Razorpay client: orders + payment fetch, behaviour switchable per test. */
function makeFakeRazorpay() {
  return {
    orderSeq: 0,
    currentOrderId: '',
    fetchBehaviour: 'captured' as 'captured' | 'created' | 'failed' | 'not-found',
    fetchAmount: 0,
    orders: {
      create: async (args: { amount: number; currency: string; receipt: string }) => {
        fake.orderSeq += 1;
        const id = `order_fake_${fake.orderSeq}`;
        fake.currentOrderId = id;
        fake.fetchAmount = args.amount;
        return { id, amount: args.amount, currency: args.currency, receipt: args.receipt };
      },
    },
    payments: {
      fetch: async (paymentId: string) => {
        if (fake.fetchBehaviour === 'not-found') throw new Error('not found');
        return {
          id: paymentId,
          order_id: fake.currentOrderId,
          amount: fake.fetchAmount,
          currency: 'INR',
          status: fake.fetchBehaviour,
        };
      },
    },
  };
}
let fake: ReturnType<typeof makeFakeRazorpay>;
/** Order id + payment id of the booking paid in the verify test (reused by the idempotency test). */
let paidOrderId = '';
const paidPaymentId = 'pay_test_1';

function hmacSignature(orderId: string, paymentId: string): string {
  return createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
}

function webhookSignature(rawBody: string): string {
  return createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
}

let baseUrl: string;
let server: TestServer;
let db: FakeSupabase;

async function bookSession(
  studentId: string,
  mentorUserId: string,
  durationMin: number,
  scheduledAt: string,
): Promise<CallResult> {
  return call(
    baseUrl,
    `/api/mentors/${mentorUserId}/book`,
    reqJson('POST', { duration_min: durationMin, scheduled_at: scheduledAt }, studentId),
  );
}

async function seedMentor(): Promise<void> {
  db.seed('mentor_profiles', [
    {
      user_id: MENTOR_USER,
      college_id: COLLEGE_ID,
      course: 'MBBS',
      branch: 'Medicine',
      academic_year: 3,
      graduation_year: 2026,
      bio: 'Happy to mentor juniors in medicine.',
      skills: ['Biology', 'Anatomy'],
      price_15: 2500,
      price_30: 5000,
      price_60: 9000,
      is_mentor: true,
      verified: true,
      rating_avg: null,
      rating_count: 0,
    },
  ]);
  const mentor = db.store['mentor_profiles'][0];
  db.seed('mentor_availability', [
    { mentor_id: mentor.id, day_of_week: 1, start_time: '10:00', end_time: '12:00' },
    { mentor_id: mentor.id, day_of_week: 3, start_time: '15:00', end_time: '17:00' },
  ]);
}

describe('Phase 3 — Mentoring', () => {
  before(async () => {
    process.env.RAZORPAY_KEY_ID = 'test_key_id';
    process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    resetSupabaseCache();
    resetRazorpayCache();
    db = createFakeSupabase();
    seedBase(db);
    await seedMentor();
    setSupabaseClientForTests(db as unknown as SupabaseClient);
    fake = makeFakeRazorpay();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setRazorpayClientForTests(fake as any);

    // Webhook router mounts BEFORE express.json() so the raw body reaches
    // the HMAC check — the same order the production integration needs.
    const app = express();
    app.use('/api/payments/webhook', paymentsWebhookRouter);
    app.use(express.json({ limit: '100kb' }));
    app.use('/api/mentors', mentorsRouter);
    app.use('/api/sessions', sessionsRouter);
    app.use('/api/payments', paymentsRouter);
    server = await new Promise<TestServer>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const addr = server.address();
    if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await closeServer(server);
    resetRazorpayCache();
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
  });

  test('GET /api/mentors lists active mentors with public profile info', async () => {
    const res = await call(baseUrl, '/api/mentors');
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.data[0].user_id, MENTOR_USER);
    assert.equal(res.body.data[0].profile.full_name, 'Bina Patel');
    assert.equal(res.body.data[0].price_30, 5000);
    assert.equal(res.body.data[0].verified, true);
    assert.ok(!('email' in res.body.data[0].profile));
  });

  test('unverified mentor is never listed, shown or bookable — free or premium', async () => {
    db.seed('mentor_profiles', [
      {
        user_id: OTHER_USER,
        course: 'BBA',
        branch: 'Management',
        bio: 'Unverified mentor',
        skills: [],
        price_15: null,
        price_30: null,
        price_60: null,
        is_mentor: true,
        verified: false,
        rating_avg: null,
        rating_count: 0,
      },
    ]);
    const list = await call(baseUrl, '/api/mentors');
    assert.equal(list.status, 200);
    assert.ok(!list.body.data.some((m: { user_id: string }) => m.user_id === OTHER_USER));
    const detail = await call(baseUrl, `/api/mentors/${OTHER_USER}`);
    assert.equal(detail.status, 404);
    const book = await bookSession(STUDENT_USER, OTHER_USER, 30, FUTURE(3 * DAY));
    assert.equal(book.status, 404);
    // Clean up so later tests seed their own OTHER_USER mentor row.
    db.store['mentor_profiles'] = db.store['mentor_profiles'].filter(
      (m) => m.user_id !== OTHER_USER,
    );
  });

  test('GET /api/mentors filters by branch and year', async () => {
    const hit = await call(baseUrl, '/api/mentors?branch=Medicine&year=3');
    assert.equal(hit.status, 200);
    assert.equal(hit.body.total, 1);
    const miss = await call(baseUrl, '/api/mentors?branch=Law');
    assert.equal(miss.status, 200);
    assert.equal(miss.body.total, 0);
  });

  test('GET /api/mentors/:userId returns profile, availability and reviews', async () => {
    const res = await call(baseUrl, `/api/mentors/${MENTOR_USER}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.mentor.user_id, MENTOR_USER);
    assert.equal(res.body.availability.length, 2);
    assert.deepEqual(res.body.reviews, []);
    const missing = await call(baseUrl, `/api/mentors/${OTHER_USER}`);
    assert.equal(missing.status, 404);
  });

  test('booking validation: bad duration, past time, unknown mentor', async () => {
    const badDuration = await bookSession(STUDENT_USER, MENTOR_USER, 45, FUTURE(DAY));
    assert.equal(badDuration.status, 400);
    const past = await bookSession(STUDENT_USER, MENTOR_USER, 30, new Date(Date.now() - DAY).toISOString());
    assert.equal(past.status, 400);
    const unknown = await bookSession(STUDENT_USER, '99999999-9999-4999-8999-999999999999', 30, FUTURE(DAY));
    assert.equal(unknown.status, 404);
  });

  test('self-booking is rejected with 400', async () => {
    const res = await bookSession(MENTOR_USER, MENTOR_USER, 30, FUTURE(DAY));
    assert.equal(res.status, 400);
    assert.match(res.body.error, /yourself/);
  });

  test('booking a paid session returns payment_required and the mentor price', async () => {
    const res = await bookSession(STUDENT_USER, MENTOR_USER, 30, FUTURE(DAY));
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'pending');
    assert.equal(res.body.price_paise, 5000);
    assert.equal(res.body.payment_required, true);
  });

  test('overlapping bookings for the same mentor are rejected with 409', async () => {
    const slot = FUTURE(2 * DAY);
    const first = await bookSession(STUDENT_USER, MENTOR_USER, 30, slot);
    assert.equal(first.status, 201);
    // Same start, and 15 minutes into the first 30-minute booking.
    const sameStart = await bookSession(OTHER_USER, MENTOR_USER, 30, slot);
    assert.equal(sameStart.status, 409);
    const overlap = await bookSession(
      OTHER_USER,
      MENTOR_USER,
      30,
      new Date(new Date(slot).getTime() + 15 * 60_000).toISOString(),
    );
    assert.equal(overlap.status, 409);
    // Right after the first booking ends: no overlap.
    const after = await bookSession(
      OTHER_USER,
      MENTOR_USER,
      30,
      new Date(new Date(slot).getTime() + 30 * 60_000).toISOString(),
    );
    assert.equal(after.status, 201);
  });

  test('accepting a paid session without payment returns 402; a free session accepts', async () => {
    // Paid booking (price 5000) — mentor cannot accept before payment.
    const paid = await bookSession(STUDENT_USER, MENTOR_USER, 30, FUTURE(3 * DAY));
    assert.equal(paid.status, 201);
    const accept402 = await call(
      baseUrl,
      `/api/sessions/${paid.body.id}/accept`,
      reqJson('POST', {}, MENTOR_USER),
    );
    assert.equal(accept402.status, 402);

    // Free booking (mentor with NULL prices) accepts immediately.
    db.seed('mentor_profiles', [
      {
        user_id: OTHER_USER,
        course: 'BBA',
        branch: 'Management',
        bio: 'Free mentor',
        skills: [],
        price_15: null,
        price_30: null,
        price_60: null,
        is_mentor: true,
        verified: true,
        rating_avg: null,
        rating_count: 0,
      },
    ]);
    const free = await bookSession(STUDENT_USER, OTHER_USER, 30, FUTURE(3 * DAY));
    assert.equal(free.status, 201);
    assert.equal(free.body.price_paise, 0);
    assert.equal(free.body.payment_required, false);
    const acceptFree = await call(
      baseUrl,
      `/api/sessions/${free.body.id}/accept`,
      reqJson('POST', {}, OTHER_USER),
    );
    assert.equal(acceptFree.status, 200);
    assert.equal(acceptFree.body.status, 'accepted');
  });

  test('create-order uses the booking price (never the client amount) and 503s when unconfigured', async () => {
    const booking = await bookSession(STUDENT_USER, MENTOR_USER, 15, FUTURE(4 * DAY));
    assert.equal(booking.status, 201);
    assert.equal(booking.body.price_paise, 2500);

    const order = await call(
      baseUrl,
      '/api/payments/create-order',
      reqJson('POST', { purpose: 'mentoring_session', purpose_id: booking.body.id }, STUDENT_USER),
    );
    assert.equal(order.status, 200);
    assert.match(order.body.order_id, /^order_fake_\d+$/);
    assert.equal(order.body.amount, 2500);
    assert.equal(order.body.key_id, 'test_key_id');

    // A free booking needs no order.
    const freeBooking = db.store['session_bookings'].find(
      (r) => r.mentor_id === db.store['mentor_profiles'].find((m) => m.user_id === OTHER_USER)?.id,
    );
    const freeOrder = await call(
      baseUrl,
      '/api/payments/create-order',
      reqJson('POST', { purpose: 'mentoring_session', purpose_id: freeBooking.id }, STUDENT_USER),
    );
    assert.equal(freeOrder.status, 400);
    assert.match(freeOrder.body.error, /No payment required/);

    // Someone else's booking is not payable by me.
    const others = await call(
      baseUrl,
      '/api/payments/create-order',
      reqJson('POST', { purpose: 'mentoring_session', purpose_id: booking.body.id }, OTHER_USER),
    );
    assert.equal(others.status, 400);

    // Razorpay unconfigured -> 503.
    setRazorpayClientForTests(null);
    const unconfigured = await call(
      baseUrl,
      '/api/payments/create-order',
      reqJson('POST', { purpose: 'mentoring_session', purpose_id: booking.body.id }, STUDENT_USER),
    );
    assert.equal(unconfigured.status, 503);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setRazorpayClientForTests(fake as any);
  });

  test('verify: valid HMAC + captured payment marks paid; tampered signature is 400', async () => {
    const booking = await bookSession(STUDENT_USER, MENTOR_USER, 30, FUTURE(5 * DAY));
    assert.equal(booking.status, 201);
    const order = await call(
      baseUrl,
      '/api/payments/create-order',
      reqJson('POST', { purpose: 'mentoring_session', purpose_id: booking.body.id }, STUDENT_USER),
    );
    assert.equal(order.status, 200);
    paidOrderId = order.body.order_id;

    const tampered = await call(
      baseUrl,
      '/api/payments/verify',
      reqJson(
        'POST',
        {
          razorpay_order_id: paidOrderId,
          razorpay_payment_id: paidPaymentId,
          razorpay_signature: 'deadbeef',
        },
        STUDENT_USER,
      ),
    );
    assert.equal(tampered.status, 400);

    const ok = await call(
      baseUrl,
      '/api/payments/verify',
      reqJson(
        'POST',
        {
          razorpay_order_id: paidOrderId,
          razorpay_payment_id: paidPaymentId,
          razorpay_signature: hmacSignature(paidOrderId, paidPaymentId),
        },
        STUDENT_USER,
      ),
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.body.verified, true);

    // The booking is now linked to the paid payment, so the mentor can accept.
    const accept = await call(
      baseUrl,
      `/api/sessions/${booking.body.id}/accept`,
      reqJson('POST', {}, MENTOR_USER),
    );
    assert.equal(accept.status, 200);
    assert.equal(accept.body.status, 'accepted');
  });

  test('verify is idempotent, and a different payment id on a paid order is 409', async () => {
    const again = await call(
      baseUrl,
      '/api/payments/verify',
      reqJson(
        'POST',
        {
          razorpay_order_id: paidOrderId,
          razorpay_payment_id: paidPaymentId,
          razorpay_signature: hmacSignature(paidOrderId, paidPaymentId),
        },
        STUDENT_USER,
      ),
    );
    assert.equal(again.status, 200);
    assert.equal(again.body.verified, true);

    const conflict = await call(
      baseUrl,
      '/api/payments/verify',
      reqJson(
        'POST',
        {
          razorpay_order_id: paidOrderId,
          razorpay_payment_id: 'pay_other_9',
          razorpay_signature: hmacSignature(paidOrderId, 'pay_other_9'),
        },
        STUDENT_USER,
      ),
    );
    assert.equal(conflict.status, 409);
  });

  test('verify returns 402 when the live payment is not captured', async () => {
    const booking = await bookSession(STUDENT_USER, MENTOR_USER, 15, FUTURE(6 * DAY));
    assert.equal(booking.status, 201);
    // The fake returns 'created' (not captured) for this test.
    fake.fetchBehaviour = 'created';
    const order = await call(
      baseUrl,
      '/api/payments/create-order',
      reqJson('POST', { purpose: 'mentoring_session', purpose_id: booking.body.id }, STUDENT_USER),
    );
    assert.equal(order.status, 200);
    const res = await call(
      baseUrl,
      '/api/payments/verify',
      reqJson(
        'POST',
        {
          razorpay_order_id: order.body.order_id,
          razorpay_payment_id: 'pay_test_2',
          razorpay_signature: hmacSignature(order.body.order_id, 'pay_test_2'),
        },
        STUDENT_USER,
      ),
    );
    assert.equal(res.status, 402);
    fake.fetchBehaviour = 'captured';
  });

  test('webhook: valid signature marks the payment paid; bad signature is 400', async () => {
    const booking = await bookSession(STUDENT_USER, MENTOR_USER, 60, FUTURE(7 * DAY));
    assert.equal(booking.status, 201);
    const order = await call(
      baseUrl,
      '/api/payments/create-order',
      reqJson('POST', { purpose: 'mentoring_session', purpose_id: booking.body.id }, STUDENT_USER),
    );
    assert.equal(order.status, 200);

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_webhook_1', order_id: order.body.order_id, amount: 9000, status: 'captured' },
        },
      },
    };
    const rawBody = JSON.stringify(payload);
    const bad = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'bad-signature' },
      body: rawBody,
    });
    assert.equal(bad.status, 400);

    const good = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': webhookSignature(rawBody) },
      body: rawBody,
    });
    assert.equal(good.status, 200);

    // The payment row is now paid, and the booking is linked to it.
    const mine = await call(baseUrl, '/api/payments/me', { headers: authHeader(STUDENT_USER) });
    assert.equal(mine.status, 200);
    const paidRow = (mine.body.data as Array<Record<string, unknown>>).find(
      (p) => p.razorpay_order_id === order.body.order_id && p.razorpay_payment_id === 'pay_webhook_1',
    );
    assert.ok(paidRow, 'webhook should have marked the payment paid');
    assert.equal(paidRow.status, 'paid');

    // Replaying the same webhook is a no-op success (idempotent).
    const replay = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': webhookSignature(rawBody) },
      body: rawBody,
    });
    assert.equal(replay.status, 200);
  });

  test('session lifecycle: reject, cancel, complete, review recomputes the mentor rating', async () => {
    // Reject flow (free mentor, pending booking).
    const toReject = await bookSession(STUDENT_USER, OTHER_USER, 30, FUTURE(8 * DAY));
    assert.equal(toReject.status, 201);
    const rejected = await call(
      baseUrl,
      `/api/sessions/${toReject.body.id}/reject`,
      reqJson('POST', {}, OTHER_USER),
    );
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.status, 'rejected');
    const cancelRejected = await call(
      baseUrl,
      `/api/sessions/${toReject.body.id}/cancel`,
      reqJson('POST', {}, STUDENT_USER),
    );
    assert.equal(cancelRejected.status, 400);

    // Complete flow: seed an accepted booking in the past, complete it,
    // then review it — the mentor rating must come from the real review.
    const pastBooking = db.seed('session_bookings', [
      {
        mentor_id: db.store['mentor_profiles'].find((m) => m.user_id === MENTOR_USER)!.id,
        student_id: STUDENT_USER,
        duration_min: 30,
        scheduled_at: new Date(Date.now() - DAY).toISOString(),
        price_paise: 0,
        status: 'accepted',
      },
    ])[0];
    const complete = await call(
      baseUrl,
      `/api/sessions/${pastBooking.id}/complete`,
      reqJson('POST', {}, MENTOR_USER),
    );
    assert.equal(complete.status, 200);
    assert.equal(complete.body.status, 'completed');

    // Only the student can review; only once; only when completed.
    const wrongReviewer = await call(
      baseUrl,
      `/api/sessions/${pastBooking.id}/review`,
      reqJson('POST', { rating: 5, body: 'Great session' }, MENTOR_USER),
    );
    assert.equal(wrongReviewer.status, 403);
    const review = await call(
      baseUrl,
      `/api/sessions/${pastBooking.id}/review`,
      reqJson('POST', { rating: 5, body: 'Great session, very clear explanations.' }, STUDENT_USER),
    );
    assert.equal(review.status, 201);
    assert.equal(review.body.rating, 5);
    const duplicate = await call(
      baseUrl,
      `/api/sessions/${pastBooking.id}/review`,
      reqJson('POST', { rating: 4 }, STUDENT_USER),
    );
    assert.equal(duplicate.status, 409);

    const mentor = await call(baseUrl, `/api/mentors/${MENTOR_USER}`);
    assert.equal(mentor.body.mentor.rating_avg, 5);
    assert.equal(mentor.body.mentor.rating_count, 1);
    assert.equal(mentor.body.reviews.length, 1);
    assert.equal(mentor.body.reviews[0].reviewer.full_name, 'Aarav Sharma');
  });

  test('GET /api/sessions shows student and mentor views; non-participant gets 403', async () => {
    const mine = await call(baseUrl, '/api/sessions', { headers: authHeader(STUDENT_USER) });
    assert.equal(mine.status, 200);
    assert.ok((mine.body.data as unknown[]).length > 0);
    const asStudent = (mine.body.data as Array<Record<string, unknown>>).find((s) => s.role === 'student');
    assert.ok(asStudent);
    assert.equal((asStudent.other_party as Record<string, unknown>).full_name, 'Bina Patel');

    const mentorView = await call(baseUrl, '/api/sessions', { headers: authHeader(MENTOR_USER) });
    assert.equal(mentorView.status, 200);
    const asMentor = (mentorView.body.data as Array<Record<string, unknown>>).find((s) => s.role === 'mentor');
    assert.ok(asMentor);

    const anyBooking = (mine.body.data as Array<Record<string, unknown>>)[0];
    const stranger = await call(baseUrl, `/api/sessions/${anyBooking.id}`, {
      headers: authHeader(OTHER_USER),
    });
    // OTHER_USER is a mentor too but not a participant of this booking.
    const isParticipant = anyBooking.role === 'mentor';
    assert.equal(stranger.status, isParticipant ? 200 : 403);
  });

  test('PUT /api/mentors/me upserts the mentor profile; availability replace validates slots', async () => {
    const upsert = await call(
      baseUrl,
      '/api/mentors/me',
      reqJson('PUT', { bio: 'Updated bio', price_30: 4000, skills: ['Biology'] }, OTHER_USER),
    );
    assert.equal(upsert.status, 200);
    assert.equal(upsert.body.bio, 'Updated bio');
    assert.equal(upsert.body.price_30, 4000);
    assert.equal(upsert.body.is_mentor, true);

    const badSlots = await call(
      baseUrl,
      '/api/mentors/me/availability',
      reqJson(
        'PUT',
        { slots: [{ day_of_week: 1, start_time: '12:00', end_time: '10:00' }] },
        OTHER_USER,
      ),
    );
    assert.equal(badSlots.status, 400);

    const goodSlots = await call(
      baseUrl,
      '/api/mentors/me/availability',
      reqJson(
        'PUT',
        {
          slots: [
            { day_of_week: 2, start_time: '09:00', end_time: '11:00' },
            { day_of_week: 4, start_time: '14:00', end_time: '16:00' },
          ],
        },
        OTHER_USER,
      ),
    );
    assert.equal(goodSlots.status, 200);
    assert.equal(goodSlots.body.data.length, 2);

    const listed = await call(baseUrl, '/api/mentors/me/availability', {
      headers: authHeader(OTHER_USER),
    });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data.length, 2);

    // A non-mentor cannot manage availability.
    const noProfile = await call(baseUrl, '/api/mentors/me/availability', {
      headers: authHeader('99999999-9999-4999-8999-999999999999'),
    });
    assert.equal(noProfile.status, 404);
  });

  test('GET /api/mentors/me/earnings sums paid payments for completed sessions', async () => {
    const res = await call(baseUrl, '/api/mentors/me/earnings', { headers: authHeader(MENTOR_USER) });
    assert.equal(res.status, 200);
    // One completed session in this suite was free (price 0), so the total
    // is 0 paise — the point is the value comes from real rows, not a stub.
    assert.equal(res.body.completed_sessions, 1);
    assert.equal(res.body.total_paise, 0);
  });
});
