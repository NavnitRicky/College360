/**
 * Verified Student Connect Stage A tests (migration 017): mentor
 * application/verification lifecycle, public listing privacy (private
 * fields never leak), filters, availability, free-connect request
 * lifecycle incl. server-created conversation + messaging through the
 * existing conversation endpoints, admin settings/pricing + resolution
 * order, document-upload 503 without a bucket, cross-user privacy, and
 * the new report target types.
 *
 * ADMIN is super admin (SUPER_ADMIN_EMAILS). Tests are stateful and run
 * in order; HTTP call count is kept under the app's 100/15min rate limit.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FakeSupabase } from './fake-supabase';
import {
  bootTestApp,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  type TestServer,
} from './test-helpers';
import {
  defaultSettings,
  publicMentor,
  resolvePricing,
  type Sb,
} from '../src/lib/studentConnect';

const ADMIN = 'a0000000-0000-4000-8000-0000000000a1';
const MENTOR1 = 'a0000000-0000-4000-8000-0000000000b1';
const MENTOR2 = 'a0000000-0000-4000-8000-0000000000b2';
const MENTOR3 = 'a0000000-0000-4000-8000-0000000000b3';
const MENTOR4 = 'a0000000-0000-4000-8000-0000000000b4';
const STUDENT1 = 'a0000000-0000-4000-8000-0000000000c1';
const STUDENT2 = 'a0000000-0000-4000-8000-0000000000c2';
const PUB = 'a0000000-0000-4000-8000-000000000101';
const PUB2 = 'a0000000-0000-4000-8000-000000000102';
const PENDING_COLLEGE = 'a0000000-0000-4000-8000-000000000103';
const UNKNOWN_ID = 'a0000000-0000-4000-8000-000000000199';

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;
let mentor1Id = '';
let mentor2Id = '';
let mentor3Id = '';
let mentor4Id = '';
let connectConversationId = '';
let connectMessageId = '';

const sc = (path: string): string => `/api/student-connect${path}`;

function applyBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    college_id: PUB,
    full_name: 'Meera Mentor',
    email: 'meera@example.com',
    phone: '+919999999999',
    registration_number: 'REG-001',
    course: 'B.Tech',
    branch: 'CSE',
    specialization: 'AI',
    current_year: 2,
    graduation_year: 2027,
    expertise: ['DSA', 'Placements'],
    languages: ['English', 'Telugu'],
    intro: 'Happy to help juniors.',
    documents: [{ name: 'id-card.pdf', storage_path: `${MENTOR1}/id-card.pdf` }],
    ...overrides,
  };
}

before(async () => {
  process.env.SUPER_ADMIN_EMAILS = `${ADMIN}@example.com`;
  fake = newFake();
  fake.seed('colleges', [
    { id: PUB, name: 'Published College', slug: 'published', type: 'private', state: 'S', city: 'C1', status: 'published', participating: true },
    { id: PUB2, name: 'Second Published', slug: 'second', type: 'private', state: 'S', city: 'C2', status: 'published', participating: true },
    { id: PENDING_COLLEGE, name: 'Pending College', slug: 'pending', type: 'private', state: 'S', city: 'C3', status: 'pending_review', participating: false },
  ]);
  fake.seed('student_profiles', [
    {
      user_id: STUDENT1, full_name: 'Student One', college_id: PUB,
      course: 'B.Tech', branch: 'CSE', academic_year: 1, graduation_year: 2029,
      bio: null, skills: [], interests: [], achievements: null,
      avatar_url: null, is_public: true, verified: false,
    },
  ]);
  const booted = await bootTestApp(fake);
  baseUrl = booted.baseUrl;
  server = booted.server;
});

after(async () => {
  delete process.env.SUPER_ADMIN_EMAILS;
  if (server) await closeServer(server);
});

test('apply creates a pending mentor who is not publicly listed; owner sees private fields', async () => {
  const applied = await call(baseUrl, sc('/mentors/apply'), reqJson('POST', applyBody(), MENTOR1));
  assert.equal(applied.status, 201);
  assert.equal(applied.body.verification_status, 'pending');
  assert.equal(applied.body.email, 'meera@example.com');
  assert.equal(applied.body.documents[0].download_url, null, 'no bucket in fake -> null signed URL');
  mentor1Id = applied.body.id;

  const listed = await call(baseUrl, sc(`/colleges/${PUB}/mentors`));
  assert.equal(listed.status, 200);
  assert.equal(listed.body.total, 0, 'pending mentor must not be listed');

  const searched = await call(baseUrl, sc('/mentors/search'));
  assert.equal(searched.body.total, 0);

  const me = await call(baseUrl, sc('/mentors/me'), reqGet(MENTOR1));
  assert.equal(me.status, 200);
  assert.equal(me.body.registration_number, 'REG-001');
  assert.equal(me.body.events[0].action, 'submitted');

  const other = await call(baseUrl, sc('/mentors/me'), reqGet(STUDENT1));
  assert.equal(other.status, 404, 'another user has no application to read');
});

test('apply guards: unpublished college 404, foreign document path 400, upload-url 503 without bucket', async () => {
  const unpublished = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({ college_id: PENDING_COLLEGE }), MENTOR2),
  );
  assert.equal(unpublished.status, 404);

  const foreignDoc = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({ documents: [{ name: 'x.pdf', storage_path: `${STUDENT1}/x.pdf` }] }), MENTOR2),
  );
  assert.equal(foreignDoc.status, 400);

  const upload = await call(
    baseUrl,
    sc('/documents/upload-url'),
    reqJson('POST', { file_name: 'id.pdf', content_type: 'application/pdf', file_size: 1024 }, MENTOR2),
  );
  assert.equal(upload.status, 503);
  assert.match(upload.body.error, /student-connect-documents/);
});

test('admin queue is super-admin only and includes private fields + documents', async () => {
  const forbidden = await call(baseUrl, sc('/admin/mentors'), reqGet(MENTOR1));
  assert.equal(forbidden.status, 403);

  const queue = await call(baseUrl, sc('/admin/mentors?status=pending'), reqGet(ADMIN));
  assert.equal(queue.status, 200);
  assert.equal(queue.body.total, 1);
  assert.equal(queue.body.data[0].id, mentor1Id);
  assert.equal(queue.body.data[0].phone, '+919999999999');
  assert.equal(queue.body.data[0].documents[0].storage_path, `${MENTOR1}/id-card.pdf`);

  const detail = await call(baseUrl, sc(`/admin/mentors/${mentor1Id}`), reqGet(ADMIN));
  assert.equal(detail.status, 200);
  assert.equal(detail.body.events[0].action, 'submitted');
});

test('admin approve lists the mentor publicly with badge and no private fields', async () => {
  const approved = await call(baseUrl, sc(`/admin/mentors/${mentor1Id}/approve`), reqJson('POST', {}, ADMIN));
  assert.equal(approved.status, 200);
  assert.equal(approved.body.verification_status, 'approved');

  const listed = await call(baseUrl, sc(`/colleges/${PUB}/mentors`));
  assert.equal(listed.body.total, 1);
  const pub = listed.body.data[0];
  assert.equal(pub.id, mentor1Id);
  assert.equal(pub.verified, true);
  assert.equal(pub.college_name, 'Published College');
  for (const field of ['email', 'phone', 'registration_number', 'documents', 'user_id', 'review_reason']) {
    assert.equal(field in pub, false, `public mentor must not expose ${field}`);
  }

  const summary = await call(baseUrl, sc(`/colleges/${PUB}`));
  assert.equal(summary.status, 200);
  assert.equal(summary.body.mentor_count, 1);
  assert.equal(summary.body.free_connect_enabled, true);
  assert.equal(summary.body.premium_booking_available, false, 'no prices configured yet');
  assert.ok(summary.body.pricing.every((p: { price_paise: number | null }) => p.price_paise === null));
  assert.equal(summary.body.categories.length, 10);
});

test('cross-college search filters: branch, year, language, availability', async () => {
  const applied = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({
      college_id: PUB2,
      full_name: 'Arjun Mentor',
      email: 'arjun@example.com',
      registration_number: 'REG-002',
      branch: 'ECE',
      specialization: 'VLSI',
      current_year: 3,
      languages: ['English', 'Hindi'],
      documents: [{ name: 'id.pdf', storage_path: `${MENTOR2}/id.pdf` }],
    }), MENTOR2),
  );
  assert.equal(applied.status, 201);
  mentor2Id = applied.body.id;
  const approved = await call(baseUrl, sc(`/admin/mentors/${mentor2Id}/approve`), reqJson('POST', {}, ADMIN));
  assert.equal(approved.status, 200);
  const busy = await call(
    baseUrl,
    sc('/mentors/me/availability-status'),
    reqJson('PUT', { availability_status: 'busy' }, MENTOR2),
  );
  assert.equal(busy.body.availability_status, 'busy');

  const byBranch = await call(baseUrl, sc('/mentors/search?branch=ece'));
  assert.deepEqual(byBranch.body.data.map((m: { id: string }) => m.id), [mentor2Id]);
  const byYear = await call(baseUrl, sc('/mentors/search?year=2'));
  assert.deepEqual(byYear.body.data.map((m: { id: string }) => m.id), [mentor1Id]);
  const byLanguage = await call(baseUrl, sc('/mentors/search?language=telugu'));
  assert.deepEqual(byLanguage.body.data.map((m: { id: string }) => m.id), [mentor1Id]);
  const byAvailability = await call(baseUrl, sc('/mentors/search?availability=busy'));
  assert.deepEqual(byAvailability.body.data.map((m: { id: string }) => m.id), [mentor2Id]);
  const byDepartment = await call(baseUrl, sc('/mentors/search?department=cse'));
  assert.deepEqual(byDepartment.body.data.map((m: { id: string }) => m.id), [mentor1Id]);
});

test('availability slots save, appear publicly, and invalid slots are rejected', async () => {
  const saved = await call(
    baseUrl,
    sc('/mentors/me/availability'),
    reqJson('PUT', {
      slots: [
        { day_of_week: 1, start_time: '17:00', end_time: '19:00' },
        { day_of_week: 3, start_time: '10:00', end_time: '12:00' },
      ],
    }, MENTOR1),
  );
  assert.equal(saved.status, 200);
  assert.equal(saved.body.availability.length, 2);

  const listed = await call(baseUrl, sc(`/colleges/${PUB}/mentors`));
  assert.equal(listed.body.data[0].availability.length, 2);
  assert.equal(listed.body.data[0].availability[0].start_time, '17:00');

  const invalid = await call(
    baseUrl,
    sc('/mentors/me/availability'),
    reqJson('PUT', { slots: [{ day_of_week: 1, start_time: '19:00', end_time: '17:00' }] }, MENTOR1),
  );
  assert.equal(invalid.status, 400);
});

test('approved profile edit keeps approval; registration change sends back to pending', async () => {
  const edited = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({ intro: 'Updated intro', documents: [] }), MENTOR1),
  );
  assert.equal(edited.status, 200);
  assert.equal(edited.body.verification_status, 'approved');
  assert.equal(edited.body.intro, 'Updated intro');

  const identity = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({ registration_number: 'REG-001-NEW', documents: [] }), MENTOR1),
  );
  assert.equal(identity.body.verification_status, 'pending');

  const listed = await call(baseUrl, sc(`/colleges/${PUB}/mentors`));
  assert.equal(listed.body.total, 0, 're-verification removes the public listing');

  const reapproved = await call(baseUrl, sc(`/admin/mentors/${mentor1Id}/approve`), reqJson('POST', {}, ADMIN));
  assert.equal(reapproved.body.verification_status, 'approved');
});

test('reject / request-info need reasons; resubmission returns to pending', async () => {
  const applied = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({
      full_name: 'Third Mentor',
      email: 'third@example.com',
      registration_number: 'REG-003',
      documents: [{ name: 'id.pdf', storage_path: `${MENTOR3}/id.pdf` }],
    }), MENTOR3),
  );
  mentor3Id = applied.body.id;

  const noReason = await call(baseUrl, sc(`/admin/mentors/${mentor3Id}/reject`), reqJson('POST', {}, ADMIN));
  assert.equal(noReason.status, 400);
  const rejected = await call(
    baseUrl,
    sc(`/admin/mentors/${mentor3Id}/reject`),
    reqJson('POST', { reason: 'ID card unreadable' }, ADMIN),
  );
  assert.equal(rejected.body.verification_status, 'rejected');
  assert.equal(rejected.body.review_reason, 'ID card unreadable');

  const resubmitted = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({
      full_name: 'Third Mentor',
      email: 'third@example.com',
      registration_number: 'REG-003',
      documents: [{ name: 'id2.pdf', storage_path: `${MENTOR3}/id2.pdf` }],
    }), MENTOR3),
  );
  assert.equal(resubmitted.body.verification_status, 'pending');
  assert.equal(resubmitted.body.review_reason, null);

  const info = await call(
    baseUrl,
    sc(`/admin/mentors/${mentor3Id}/request-info`),
    reqJson('POST', { reason: 'Upload fee receipt too' }, ADMIN),
  );
  assert.equal(info.body.verification_status, 'info_requested');

  const slots = await call(
    baseUrl,
    sc('/mentors/me/availability'),
    reqJson('PUT', { slots: [] }, MENTOR3),
  );
  assert.equal(slots.status, 403, 'info-requested mentors cannot set availability yet');

  const again = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({
      full_name: 'Third Mentor',
      email: 'third@example.com',
      registration_number: 'REG-003',
      documents: [{ name: 'fee.pdf', storage_path: `${MENTOR3}/fee.pdf` }],
    }), MENTOR3),
  );
  assert.equal(again.body.verification_status, 'pending');
  const approved = await call(baseUrl, sc(`/admin/mentors/${mentor3Id}/approve`), reqJson('POST', {}, ADMIN));
  assert.equal(approved.body.verification_status, 'approved');
  assert.ok(approved.body.events.some((e: { action: string }) => e.action === 'info_requested'));
});

test('suspend hides the mentor and blocks re-apply; reinstate restores approval', async () => {
  const noReason = await call(baseUrl, sc(`/admin/mentors/${mentor3Id}/suspend`), reqJson('POST', {}, ADMIN));
  assert.equal(noReason.status, 400);
  const suspended = await call(
    baseUrl,
    sc(`/admin/mentors/${mentor3Id}/suspend`),
    reqJson('POST', { reason: 'Abuse reports under review' }, ADMIN),
  );
  assert.equal(suspended.body.verification_status, 'suspended');

  const searched = await call(baseUrl, sc('/mentors/search?q=Third'));
  assert.equal(searched.body.total, 0);

  const reapply = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({ registration_number: 'REG-003', documents: [] }), MENTOR3),
  );
  assert.equal(reapply.status, 403);

  const reinstated = await call(baseUrl, sc(`/admin/mentors/${mentor3Id}/reinstate`), reqJson('POST', {}, ADMIN));
  assert.equal(reinstated.body.verification_status, 'approved');
});

test('free-connect lifecycle: targeted request, inbox, accept creates conversation, messaging works', async () => {
  const created = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, mentor_id: mentor1Id, message: 'Hi, need placement guidance' }, STUDENT1),
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'pending');
  assert.equal(created.body.mentor.id, mentor1Id);
  const requestId = created.body.id;

  const duplicate = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, message: 'again' }, STUDENT1),
  );
  assert.equal(duplicate.status, 409);

  const self = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, mentor_id: mentor1Id, message: 'self' }, MENTOR1),
  );
  assert.equal(self.status, 400);

  const inbox = await call(baseUrl, sc('/free-requests/inbox'), reqGet(MENTOR1));
  assert.equal(inbox.status, 200);
  assert.ok(inbox.body.data.some((r: { id: string }) => r.id === requestId));
  assert.equal(inbox.body.data[0].requester.full_name, 'Student One');

  const studentInbox = await call(baseUrl, sc('/free-requests/inbox'), reqGet(STUDENT2));
  assert.equal(studentInbox.status, 403);

  const wrongMentor = await call(baseUrl, sc(`/free-requests/${requestId}/accept`), reqJson('POST', {}, MENTOR2));
  assert.equal(wrongMentor.status, 403);

  const accepted = await call(baseUrl, sc(`/free-requests/${requestId}/accept`), reqJson('POST', {}, MENTOR1));
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.status, 'accepted');
  assert.ok(accepted.body.conversation_id);
  connectConversationId = accepted.body.conversation_id;

  const sent = await call(
    baseUrl,
    `/api/conversations/${connectConversationId}/messages`,
    reqJson('POST', { body: 'Hello mentor!' }, STUDENT1),
  );
  assert.equal(sent.status, 201);
  connectMessageId = sent.body.id;

  const messages = await call(baseUrl, `/api/conversations/${connectConversationId}/messages`, reqGet(MENTOR1));
  assert.equal(messages.status, 200);
  assert.equal(messages.body.data[0].body, 'Hello mentor!');

  const mine = await call(baseUrl, sc('/free-requests/mine'), reqGet(STUDENT1));
  assert.equal(mine.body.data[0].status, 'accepted');
  assert.equal(mine.body.data[0].conversation_id, connectConversationId);
});

test('open requests: cannot decline, owner-only cancel, targeted decline frees a new request', async () => {
  const open = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, message: 'Anyone from CSE?' }, STUDENT2),
  );
  assert.equal(open.status, 201);
  assert.equal(open.body.mentor_id, null);

  const declineOpen = await call(baseUrl, sc(`/free-requests/${open.body.id}/decline`), reqJson('POST', {}, MENTOR1));
  assert.equal(declineOpen.status, 400);

  const cancelOther = await call(baseUrl, sc(`/free-requests/${open.body.id}/cancel`), reqJson('POST', {}, STUDENT1));
  assert.equal(cancelOther.status, 404, "someone else's request is indistinguishable from absent");

  const cancelled = await call(baseUrl, sc(`/free-requests/${open.body.id}/cancel`), reqJson('POST', {}, STUDENT2));
  assert.equal(cancelled.body.status, 'cancelled');

  const targeted = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, mentor_id: mentor1Id, message: 'Please help' }, STUDENT2),
  );
  assert.equal(targeted.status, 201);
  const declined = await call(baseUrl, sc(`/free-requests/${targeted.body.id}/decline`), reqJson('POST', {}, MENTOR1));
  assert.equal(declined.body.status, 'declined');

  const again = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, message: 'Trying again' }, STUDENT2),
  );
  assert.equal(again.status, 201, 'declined request no longer blocks a new open request');
  const cleanup = await call(baseUrl, sc(`/free-requests/${again.body.id}/cancel`), reqJson('POST', {}, STUDENT2));
  assert.equal(cleanup.body.status, 'cancelled');
});

test('unverified mentor: not targetable, no inbox, cannot accept', async () => {
  const applied = await call(
    baseUrl,
    sc('/mentors/apply'),
    reqJson('POST', applyBody({
      full_name: 'Pending Mentor',
      email: 'pending@example.com',
      registration_number: 'REG-004',
      documents: [{ name: 'id.pdf', storage_path: `${MENTOR4}/id.pdf` }],
    }), MENTOR4),
  );
  mentor4Id = applied.body.id;

  const targeted = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, mentor_id: mentor4Id, message: 'hi' }, STUDENT1),
  );
  assert.equal(targeted.status, 404, 'pending mentor is indistinguishable from absent');

  const inbox = await call(baseUrl, sc('/free-requests/inbox'), reqGet(MENTOR4));
  assert.equal(inbox.status, 403);

  const open = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, message: 'open request' }, STUDENT1),
  );
  assert.equal(open.status, 201);
  const accept = await call(baseUrl, sc(`/free-requests/${open.body.id}/accept`), reqJson('POST', {}, MENTOR4));
  assert.equal(accept.status, 403);
  const cleanup = await call(baseUrl, sc(`/free-requests/${open.body.id}/cancel`), reqJson('POST', {}, STUDENT1));
  assert.equal(cleanup.body.status, 'cancelled');
});

test('admin settings + pricing: defaults, update, college override, duplicate 409, delete', async () => {
  const forbidden = await call(baseUrl, sc('/admin/settings'), reqGet(STUDENT1));
  assert.equal(forbidden.status, 403);

  const defaults = await call(baseUrl, sc('/admin/settings'), reqGet(ADMIN));
  assert.equal(defaults.body.sla_hours, 4);
  assert.equal(defaults.body.thirty_min_price_paise, null);

  const updated = await call(
    baseUrl,
    sc('/admin/settings'),
    reqJson('PUT', { thirty_min_price_paise: 49900, commission_percent: 10 }, ADMIN),
  );
  assert.equal(updated.body.thirty_min_price_paise, 49900);
  assert.equal(updated.body.commission_percent, 10);

  const summary1 = await call(baseUrl, sc(`/colleges/${PUB}`));
  const thirty1 = summary1.body.pricing.find((p: { duration_model: string }) => p.duration_model === 'thirty_min');
  assert.equal(thirty1.price_paise, 49900);
  assert.equal(thirty1.source, 'settings_default');
  assert.equal(summary1.body.premium_booking_available, true);

  const pricing = await call(
    baseUrl,
    sc('/admin/pricing'),
    reqJson('POST', { college_id: PUB, duration_model: 'thirty_min', price_paise: 39900 }, ADMIN),
  );
  assert.equal(pricing.status, 201);

  const summary2 = await call(baseUrl, sc(`/colleges/${PUB}`));
  const thirty2 = summary2.body.pricing.find((p: { duration_model: string }) => p.duration_model === 'thirty_min');
  assert.equal(thirty2.price_paise, 39900);
  assert.equal(thirty2.source, 'college');

  const duplicate = await call(
    baseUrl,
    sc('/admin/pricing'),
    reqJson('POST', { college_id: PUB, duration_model: 'thirty_min', price_paise: 1 }, ADMIN),
  );
  assert.equal(duplicate.status, 409);

  const repriced = await call(
    baseUrl,
    sc(`/admin/pricing/${pricing.body.id}`),
    reqJson('PUT', { price_paise: 34900 }, ADMIN),
  );
  assert.equal(repriced.body.price_paise, 34900);

  const deleted = await call(baseUrl, sc(`/admin/pricing/${pricing.body.id}`), reqJson('DELETE', undefined, ADMIN));
  assert.equal(deleted.body.ok, true);
});

test('pricing resolution order: college+category > college > category > global > settings', async () => {
  fake.seed('student_connect_pricing', [
    { college_id: null, category: null, duration_model: 'per_minute', price_paise: 100, is_active: true },
    { college_id: null, category: 'admission_process', duration_model: 'per_minute', price_paise: 200, is_active: true },
    { college_id: PUB2, category: null, duration_model: 'per_minute', price_paise: 300, is_active: true },
    { college_id: PUB2, category: 'admission_process', duration_model: 'per_minute', price_paise: 400, is_active: true },
    // Inactive rows never resolve, even at the highest priority.
    { college_id: PUB2, category: 'admission_process', duration_model: 'hourly', price_paise: 999, is_active: false },
  ]);
  const sb = fake as unknown as Sb;
  const settings = { ...defaultSettings(), per_minute_price_paise: 50 };
  const perMinute = async (collegeId: string | null, category: string | null) =>
    (await resolvePricing(sb, settings, collegeId, category)).find((p) => p.duration_model === 'per_minute');

  assert.deepEqual(await perMinute(PUB2, 'admission_process'), {
    duration_model: 'per_minute', enabled: true, price_paise: 400, source: 'college_category',
  });
  assert.equal((await perMinute(PUB2, null))?.price_paise, 300);
  assert.equal((await perMinute(PUB, 'admission_process'))?.price_paise, 200);
  assert.equal((await perMinute(PUB, null))?.price_paise, 100);

  const hourly = (await resolvePricing(sb, settings, PUB2, 'admission_process'))
    .find((p) => p.duration_model === 'hourly');
  assert.equal(hourly?.price_paise, null, 'inactive pricing + no settings price = unconfigured');
});

test('free connect can be disabled by admin settings', async () => {
  const off = await call(baseUrl, sc('/admin/settings'), reqJson('PUT', { free_connect_enabled: false }, ADMIN));
  assert.equal(off.body.free_connect_enabled, false);
  const blocked = await call(
    baseUrl,
    sc('/free-requests'),
    reqJson('POST', { college_id: PUB, message: 'hi' }, STUDENT2),
  );
  assert.equal(blocked.status, 403);
  const on = await call(baseUrl, sc('/admin/settings'), reqJson('PUT', { free_connect_enabled: true }, ADMIN));
  assert.equal(on.body.free_connect_enabled, true);
});

test('reports accept student_connect_mentor / message / conversation with existence + participation checks', async () => {
  const mentorReport = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'student_connect_mentor', target_id: mentor1Id, reason: 'Spam' }, STUDENT2),
  );
  assert.equal(mentorReport.status, 201);

  const unknownMentor = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'student_connect_mentor', target_id: UNKNOWN_ID, reason: 'Spam' }, STUDENT2),
  );
  assert.equal(unknownMentor.status, 404);

  const selfReport = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'student_connect_mentor', target_id: mentor1Id, reason: 'self' }, MENTOR1),
  );
  assert.equal(selfReport.status, 400);

  const messageReport = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'message', target_id: connectMessageId, reason: 'Abuse' }, MENTOR1),
  );
  assert.equal(messageReport.status, 201);

  const outsiderMessage = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'message', target_id: connectMessageId, reason: 'Abuse' }, STUDENT2),
  );
  assert.equal(outsiderMessage.status, 404, 'non-participant cannot report (or probe) a message');

  const conversationReport = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'conversation', target_id: connectConversationId, reason: 'Abuse' }, STUDENT1),
  );
  assert.equal(conversationReport.status, 201);

  const outsiderConversation = await call(
    baseUrl,
    '/api/reports',
    reqJson('POST', { target_type: 'conversation', target_id: connectConversationId, reason: 'Abuse' }, STUDENT2),
  );
  assert.equal(outsiderConversation.status, 404);
});

test('direct conversation dedupe ignores the student-connect thread with the same pair', async () => {
  fake.seed('student_connections', [
    { requester_id: STUDENT1, addressee_id: MENTOR1, status: 'accepted' },
  ]);
  const direct = await call(
    baseUrl,
    '/api/conversations',
    reqJson('POST', { user_id: MENTOR1 }, STUDENT1),
  );
  assert.equal(direct.status, 201, 'a new direct thread is created, not the connect thread');
  assert.notEqual(direct.body.id, connectConversationId);

  const again = await call(
    baseUrl,
    '/api/conversations',
    reqJson('POST', { user_id: MENTOR1 }, STUDENT1),
  );
  assert.equal(again.status, 200);
  assert.equal(again.body.id, direct.body.id, 'direct dedupe still returns the direct thread');
});

test('unpublished college: summary/mentors 404, search by it is empty', async () => {
  const summary = await call(baseUrl, sc(`/colleges/${PENDING_COLLEGE}`));
  assert.equal(summary.status, 404);
  const mentors = await call(baseUrl, sc(`/colleges/${PENDING_COLLEGE}/mentors`));
  assert.equal(mentors.status, 404);
  const searched = await call(baseUrl, sc(`/mentors/search?college_id=${PENDING_COLLEGE}`));
  assert.equal(searched.status, 200);
  assert.equal(searched.body.total, 0);
});

test('admin mentor search by q matches registration number', async () => {
  const found = await call(baseUrl, sc('/admin/mentors?q=REG-002'), reqGet(ADMIN));
  assert.equal(found.body.total, 1);
  assert.equal(found.body.data[0].id, mentor2Id);
});

test('publicMentor whitelist never includes private fields (unit)', () => {
  const pub = publicMentor({
    id: mentor1Id,
    user_id: MENTOR1,
    college_id: PUB,
    full_name: 'Meera Mentor',
    email: 'meera@example.com',
    phone: '+919999999999',
    registration_number: 'REG-001',
    documents: [{ name: 'id.pdf', storage_path: `${MENTOR1}/id.pdf` }],
    verification_status: 'approved',
    review_reason: 'secret',
  });
  for (const field of ['email', 'phone', 'registration_number', 'documents', 'user_id', 'review_reason']) {
    assert.equal(field in pub, false, field);
  }
  assert.equal(pub.verified, true);
});
