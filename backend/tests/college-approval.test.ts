/**
 * Mandatory college approval workflow tests (migration 016):
 * owner submissions land pending_review and stay non-public until a
 * super admin approves; duplicate submissions are accepted but flagged;
 * bulk approve skips flagged records; reject/request-info/suspend
 * require reasons; reinstate goes back to pending_review; claims grant
 * college-admin access without touching listing status; PATCH and
 * college-admin draft publish can never force publication; data
 * verification rejection suspends a published listing while approval
 * never publishes; private intake fields never appear publicly.
 * USER_A is super admin, USER_B an owner/submitter, USER_C a claimant.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FakeSupabase } from './fake-supabase';
import {
  USER_A,
  USER_B,
  USER_C,
  bootTestApp,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  type TestServer,
} from './test-helpers';

const PUB_ID = 'aaaaaaaa-0000-4000-8000-000000000101';
const PUB2_ID = 'aaaaaaaa-0000-4000-8000-000000000102';
const CLEAN1_ID = 'aaaaaaaa-0000-4000-8000-000000000103';
const CLEAN2_ID = 'aaaaaaaa-0000-4000-8000-000000000104';
const DUP1_ID = 'aaaaaaaa-0000-4000-8000-000000000105';
const DUP2_ID = 'aaaaaaaa-0000-4000-8000-000000000106';
const MISSING_ID = 'aaaaaaaa-0000-4000-8000-000000000107';
const PENDING_CLAIM_ID = 'aaaaaaaa-0000-4000-8000-000000000108';
const INST_VER_ID = 'aaaaaaaa-0000-4000-8000-000000000109';
const UNKNOWN_ID = 'aaaaaaaa-0000-4000-8000-000000000199';

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;

function seed(fakeDb: FakeSupabase): void {
  fakeDb.seed('colleges', [
    {
      id: PUB_ID, name: 'Published College', slug: 'published-college', type: 'private',
      state: 'Test State', city: 'Test City', status: 'published', participating: true,
      intake_channel: 'owner_submission', submitted_by: USER_B,
      review_reason: 'old reason',
      submission_documents: [{ name: 'proof.pdf', storage_path: `${USER_B}/proof.pdf` }],
    },
    {
      id: PUB2_ID, name: 'Second Published', slug: 'second-published', type: 'private',
      state: 'Test State', city: 'Other City', status: 'published', participating: false,
    },
    { id: CLEAN1_ID, name: 'Clean One', slug: 'clean-one', type: 'private', state: 'S', city: 'C1', status: 'pending_review', intake_channel: 'admin_import', submitted_by: USER_A, source_name: 'AISHE' },
    { id: CLEAN2_ID, name: 'Clean Two', slug: 'clean-two', type: 'private', state: 'S', city: 'C2', status: 'pending_review', intake_channel: 'admin_import', submitted_by: USER_A },
    { id: DUP1_ID, name: 'Twin College', slug: 'twin-college', type: 'private', state: 'S', city: 'Twin City', status: 'pending_review', intake_channel: 'owner_submission', submitted_by: USER_B },
    { id: DUP2_ID, name: 'twin college', slug: 'twin-college-2', type: 'private', state: 'S', city: 'twin city', status: 'pending_review', intake_channel: 'owner_submission', submitted_by: USER_C },
    { id: MISSING_ID, name: 'No State College', slug: 'no-state-college', type: 'private', state: null, city: 'C3', status: 'pending_review', intake_channel: 'government_import' },
    { id: PENDING_CLAIM_ID, name: 'Pending Claim College', slug: 'pending-claim-college', type: 'private', state: 'S', city: 'C4', status: 'pending_review', intake_channel: 'owner_submission', submitted_by: USER_B },
  ]);
  fakeDb.seed('institution_verifications', [
    { id: INST_VER_ID, college_id: PUB2_ID, requested_by: USER_B, status: 'pending', documents: [] },
  ]);
}

before(async () => {
  process.env.SUPER_ADMIN_EMAILS = `${USER_A}@example.com`;
  fake = newFake();
  seed(fake);
  const booted = await bootTestApp(fake);
  baseUrl = booted.baseUrl;
  server = booted.server;
});

after(async () => {
  delete process.env.SUPER_ADMIN_EMAILS;
  if (server) await closeServer(server);
});

function college(id: string) {
  return (fake.store.colleges ?? []).find((c) => c.id === id);
}
function eventsFor(id: string) {
  return (fake.store.college_approval_events ?? []).filter((e) => e.college_id === id);
}
function notificationsFor(userId: string) {
  return (fake.store.notifications ?? []).filter((n) => n.user_id === userId);
}

let submittedId = '';

test('owner submission lands pending_review, is not public, duplicate accepted', async () => {
  let r = await call(baseUrl, '/api/college-submissions', reqJson('POST', {
    name: 'Owner College', city: 'Owner City', state: 'Test State',
    documents: [{ name: 'proof.pdf', storage_path: `${USER_B}/abc-proof.pdf` }],
    message: 'Please review',
  }, USER_B));
  assert.equal(r.status, 201);
  assert.equal(r.body.college.status, 'pending_review');
  submittedId = r.body.college.id;

  r = await call(baseUrl, '/api/colleges/owner-college-owner-city');
  assert.equal(r.status, 404, 'pending college is not public');

  // Duplicate name+city: still accepted (flagged in review, not rejected).
  r = await call(baseUrl, '/api/college-submissions', reqJson('POST', {
    name: 'owner college', city: 'owner city', state: 'Test State',
  }, USER_B));
  assert.equal(r.status, 201);
  assert.equal(r.body.college.status, 'pending_review');

  // Documents not issued to the caller are refused.
  r = await call(baseUrl, '/api/college-submissions', reqJson('POST', {
    name: 'Sneaky College', city: 'X', state: 'S',
    documents: [{ name: 'x.pdf', storage_path: `${USER_C}/x.pdf` }],
  }, USER_B));
  assert.equal(r.status, 400);

  r = await call(baseUrl, '/api/college-submissions/mine', reqGet(USER_B));
  assert.equal(r.status, 200);
  assert.ok(r.body.submissions.some((s: { id: string }) => s.id === submittedId));
  assert.ok(eventsFor(submittedId).some((e) => e.action === 'submitted'));

  r = await call(baseUrl, '/api/college-submissions/mine');
  assert.equal(r.status, 401, 'auth required');
});

test('document upload-url validates type/size and 503s without the bucket', async () => {
  let r = await call(baseUrl, '/api/college-submissions/documents/upload-url',
    reqJson('POST', { file_name: 'proof.pdf', content_type: 'application/pdf' }, USER_B));
  assert.equal(r.status, 503, 'no storage in fake -> honest 503');
  assert.match(r.body.error, /college-submission-documents/);

  r = await call(baseUrl, '/api/college-submissions/documents/upload-url',
    reqJson('POST', { file_name: 'x.exe', content_type: 'application/octet-stream' }, USER_B));
  assert.equal(r.status, 400);

  r = await call(baseUrl, '/api/college-submissions/documents/upload-url',
    reqJson('POST', { file_name: 'big.pdf', content_type: 'application/pdf', file_size: 11 * 1024 * 1024 }, USER_B));
  assert.equal(r.status, 400, 'over 10 MB rejected');
});

test('review queue flags duplicates; detail carries duplicates, history, documents', async () => {
  let r = await call(baseUrl, '/api/admin/review-queue', reqGet(USER_B));
  assert.equal(r.status, 403, 'super admin only');

  r = await call(baseUrl, '/api/admin/review-queue?q=Twin', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  assert.ok(r.body.colleges.every((c: { flagged: boolean }) => c.flagged));
  assert.ok(r.body.colleges[0].flags.some((f: string) => f.includes('duplicate')));

  r = await call(baseUrl, `/api/admin/review-queue/${DUP1_ID}`, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicates.length, 1);
  assert.equal(r.body.duplicates[0].id, DUP2_ID);

  r = await call(baseUrl, `/api/admin/review-queue/${submittedId}`, reqGet(USER_A));
  assert.equal(r.body.college.submission_documents.length, 1);
  assert.equal(r.body.college.submission_documents[0].download_url, null, 'no bucket -> null, not a fake URL');
  assert.ok(r.body.history.some((e: { action: string }) => e.action === 'submitted'));
});

test('bulk approve approves only unflagged records', async () => {
  const r = await call(baseUrl, '/api/admin/review-queue/bulk-approve',
    reqJson('POST', { ids: [CLEAN1_ID, CLEAN2_ID, DUP1_ID, MISSING_ID, PUB_ID, UNKNOWN_ID] }, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.approved_count, 2);
  assert.equal(r.body.skipped_count, 2);
  const byId = new Map(r.body.results.map((x: { id: string; outcome: string }) => [x.id, x.outcome]));
  assert.equal(byId.get(CLEAN1_ID), 'approved');
  assert.equal(byId.get(DUP1_ID), 'skipped_flagged');
  assert.equal(byId.get(MISSING_ID), 'skipped_flagged');
  assert.equal(byId.get(PUB_ID), 'error', 'already published cannot be bulk-approved');
  assert.equal(byId.get(UNKNOWN_ID), 'error');
  assert.equal(college(CLEAN1_ID)?.status, 'published');
  assert.equal(college(DUP1_ID)?.status, 'pending_review', 'flagged stays pending');
  assert.ok(eventsFor(CLEAN1_ID).some((e) => e.action === 'approved'));
});

test('approve publishes + notifies; request-info/respond and reject flows', async () => {
  // request-info requires a message
  let r = await call(baseUrl, `/api/admin/review-queue/${submittedId}/request-info`,
    reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);

  r = await call(baseUrl, `/api/admin/review-queue/${submittedId}/request-info`,
    reqJson('POST', { message: 'Upload affiliation letter' }, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.college.status, 'info_requested');
  assert.equal(r.body.college.review_reason, 'Upload affiliation letter');
  assert.ok(notificationsFor(USER_B).some((n) => String(n.body).includes('affiliation letter')));

  // Another user cannot respond; the owner can.
  r = await call(baseUrl, `/api/college-submissions/${submittedId}/respond`,
    reqJson('POST', { message: 'here' }, USER_C));
  assert.equal(r.status, 404);
  r = await call(baseUrl, `/api/college-submissions/${submittedId}/respond`,
    reqJson('POST', { message: 'Attached', documents: [{ name: 'aff.pdf', storage_path: `${USER_B}/aff.pdf` }] }, USER_B));
  assert.equal(r.status, 200);
  assert.equal(r.body.college.status, 'pending_review');
  assert.equal(r.body.college.documents.length, 2, 'documents appended');

  r = await call(baseUrl, `/api/admin/review-queue/${submittedId}/approve`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.college.status, 'published');
  assert.equal(r.body.college.approved_by, USER_A);
  assert.equal(r.body.college.review_reason, null);
  r = await call(baseUrl, '/api/colleges/owner-college-owner-city');
  assert.equal(r.status, 200, 'approved college is public');
  assert.ok(notificationsFor(USER_B).some((n) => n.type === 'college_submission' && String(n.title).includes('approved')));

  // Reject requires a reason.
  r = await call(baseUrl, `/api/admin/review-queue/${DUP2_ID}/reject`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);
  r = await call(baseUrl, `/api/admin/review-queue/${DUP2_ID}/reject`,
    reqJson('POST', { reason: 'Duplicate of Twin College' }, USER_A));
  assert.equal(r.body.college.status, 'rejected');
  assert.equal(r.body.college.review_reason, 'Duplicate of Twin College');
});

test('suspend hides a published college; reinstate returns to pending_review', async () => {
  let r = await call(baseUrl, `/api/admin/review-queue/${submittedId}/suspend`,
    reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400, 'reason required');
  r = await call(baseUrl, `/api/admin/review-queue/${submittedId}/suspend`,
    reqJson('POST', { reason: 'Complaint under investigation' }, USER_A));
  assert.equal(r.body.college.status, 'suspended');
  r = await call(baseUrl, '/api/colleges/owner-college-owner-city');
  assert.equal(r.status, 404, 'suspended is not public');

  r = await call(baseUrl, `/api/admin/review-queue/${submittedId}/reinstate`, reqJson('POST', {}, USER_A));
  assert.equal(r.body.college.status, 'pending_review', 'reinstate is not straight to published');
  r = await call(baseUrl, '/api/colleges/owner-college-owner-city');
  assert.equal(r.status, 404);
  r = await call(baseUrl, `/api/admin/review-queue/${submittedId}/approve`, reqJson('POST', {}, USER_A));
  assert.equal(r.body.college.status, 'published');
});

test('claims grant admin access without changing listing status', async () => {
  let r = await call(baseUrl, '/api/college-claims', reqJson('POST', {
    college_id: PENDING_CLAIM_ID, message: 'I run this college',
    documents: [{ name: 'id.pdf', storage_path: `${USER_C}/id.pdf` }],
  }, USER_C));
  assert.equal(r.status, 201);
  const claimId = r.body.claim.id;

  r = await call(baseUrl, '/api/college-claims', reqJson('POST', { college_id: PENDING_CLAIM_ID }, USER_C));
  assert.equal(r.status, 409, 'one open claim per user per college');

  r = await call(baseUrl, '/api/admin/claims?status=pending', reqGet(USER_A));
  assert.ok(r.body.claims.some((c: { id: string }) => c.id === claimId));

  r = await call(baseUrl, `/api/admin/claims/${claimId}/request-info`,
    reqJson('POST', { message: 'Need trust deed' }, USER_A));
  assert.equal(r.body.claim.status, 'info_requested');
  r = await call(baseUrl, `/api/college-claims/${claimId}/respond`,
    reqJson('POST', { message: 'Attached deed' }, USER_C));
  assert.equal(r.body.claim.status, 'pending');

  r = await call(baseUrl, `/api/admin/claims/${claimId}/approve`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.claim.status, 'approved');
  assert.ok((fake.store.college_admins ?? []).some(
    (a) => a.college_id === PENDING_CLAIM_ID && a.user_id === USER_C && a.role === 'admin',
  ));
  assert.equal(college(PENDING_CLAIM_ID)?.status, 'pending_review', 'claim approval never publishes');
  assert.ok(notificationsFor(USER_C).some((n) => n.type === 'college_claim'));

  // Reject requires a reason.
  r = await call(baseUrl, '/api/college-claims', reqJson('POST', { college_id: PUB_ID }, USER_C));
  assert.equal(r.status, 201);
  const claim2 = r.body.claim.id;
  r = await call(baseUrl, `/api/admin/claims/${claim2}/reject`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);
  r = await call(baseUrl, `/api/admin/claims/${claim2}/reject`,
    reqJson('POST', { reason: 'Documents do not match' }, USER_A));
  assert.equal(r.body.claim.status, 'rejected');
  assert.equal(college(PUB_ID)?.status, 'published', 'claim rejection does not unpublish');
});

test('PATCH and college-admin actions can never force publication', async () => {
  // USER_C administers PENDING_CLAIM_ID (claim approved above).
  let r = await call(baseUrl, `/api/discovery-admin/colleges/${PENDING_CLAIM_ID}`,
    reqJson('PATCH', { status: 'published' }, USER_C));
  assert.equal(r.status, 400, 'college admin cannot PATCH status');
  r = await call(baseUrl, `/api/discovery-admin/colleges/${PENDING_CLAIM_ID}`,
    reqJson('PATCH', { verification_status: 'officially_verified' }, USER_C));
  assert.equal(r.status, 403);
  r = await call(baseUrl, `/api/discovery-admin/colleges/${PENDING_CLAIM_ID}`,
    reqJson('PATCH', { participating: true }, USER_C));
  assert.equal(r.status, 403);
  r = await call(baseUrl, `/api/discovery-admin/colleges/${PENDING_CLAIM_ID}`,
    reqJson('PATCH', { description: 'Updated by college admin' }, USER_C));
  assert.equal(r.status, 200);
  assert.ok(!('submission_documents' in r.body), 'intake fields hidden from college admin');

  // Super admin also cannot PATCH status.
  r = await call(baseUrl, `/api/discovery-admin/colleges/${PENDING_CLAIM_ID}`,
    reqJson('PATCH', { status: 'published' }, USER_A));
  assert.equal(r.status, 400);

  // Publish endpoint is super-admin only.
  r = await call(baseUrl, `/api/discovery-admin/colleges/${PENDING_CLAIM_ID}/publish`,
    reqJson('POST', {}, USER_C));
  assert.equal(r.status, 403);
  assert.equal(college(PENDING_CLAIM_ID)?.status, 'pending_review');

  // College-admin draft publish submits for review instead of publishing.
  r = await call(baseUrl, '/api/discovery-admin/drafts', reqJson('POST', {
    title: 'Pending claim draft', college_id: PENDING_CLAIM_ID,
    form_data: { college: { name: 'Pending Claim College', type: 'private', state: 'S', city: 'C4', status: 'published' } },
  }, USER_C));
  assert.equal(r.status, 201);
  const draftId = r.body.id;
  r = await call(baseUrl, `/api/discovery-admin/drafts/${draftId}/publish`, reqJson('POST', {}, USER_C));
  assert.equal(r.status, 200);
  assert.equal(r.body.college.status, 'pending_review');
  assert.equal(r.body.submitted_for_review, true);
});

test('admin manual create: draft by default, approve_and_publish recorded', async () => {
  let r = await call(baseUrl, '/api/discovery-admin/colleges', reqJson('POST', {
    name: 'Manual Draft', type: 'private', state: 'S', city: 'Manual City',
  }, USER_A));
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'draft');
  assert.equal(r.body.intake_channel, 'admin_manual');
  assert.equal(r.body.submitted_by, USER_A);

  r = await call(baseUrl, '/api/discovery-admin/colleges', reqJson('POST', {
    name: 'Manual Sneaky', type: 'private', state: 'S', city: 'Manual City', status: 'published',
  }, USER_A));
  assert.equal(r.status, 400, 'bare status=published rejected');

  r = await call(baseUrl, '/api/discovery-admin/colleges', reqJson('POST', {
    name: 'Manual Published', type: 'private', state: 'S', city: 'Manual City', approve_and_publish: true,
  }, USER_A));
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'published');
  assert.equal(r.body.approved_by, USER_A);
  const event = eventsFor(r.body.id).find((e) => e.action === 'approved');
  assert.ok(event, 'approve-and-publish recorded in history');
  assert.equal((event.metadata as { via: string }).via, 'admin_create');
});

test('data verification is separate: approval never publishes, rejection suspends', async () => {
  // Approving verification of a pending college does not publish it.
  let r = await call(baseUrl, `/api/admin/colleges/${PENDING_CLAIM_ID}/verify`,
    reqJson('POST', { status: 'approved' }, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.verification_status, 'officially_verified');
  assert.equal(r.body.status, 'pending_review');

  // Rejecting verification of a published college suspends it.
  r = await call(baseUrl, `/api/admin/colleges/${PUB_ID}/verify`,
    reqJson('POST', { status: 'rejected', reason: 'Fake affiliation claim' }, USER_A));
  assert.equal(r.body.verification_status, 'rejected');
  assert.equal(r.body.status, 'suspended');
  assert.equal(r.body.review_reason, 'Fake affiliation claim');
  assert.ok(eventsFor(PUB_ID).some((e) => e.action === 'suspended'));
  r = await call(baseUrl, '/api/colleges/published-college');
  assert.equal(r.status, 404, 'rejected college does not stay public');

  // Institution-verification rejection also suspends a published listing.
  r = await call(baseUrl, `/api/admin/institution-verifications/${INST_VER_ID}/review`,
    reqJson('POST', { status: 'rejected', reason: 'Documents forged' }, USER_A));
  assert.equal(r.status, 200);
  assert.equal(college(PUB2_ID)?.status, 'suspended');
  assert.equal(college(PUB2_ID)?.verification_status, 'rejected');
});

test('private intake fields never appear in public payloads', async () => {
  // CLEAN1 was bulk-approved; give it private fields and check surfaces.
  const row = college(CLEAN1_ID);
  assert.ok(row);
  row.submission_documents = [{ name: 'secret.pdf', storage_path: `${USER_B}/secret.pdf` }];
  row.review_reason = 'secret reason';

  let r = await call(baseUrl, '/api/colleges/clean-one');
  assert.equal(r.status, 200);
  assert.ok(!('submission_documents' in r.body));
  assert.ok(!('submitted_by' in r.body));
  assert.ok(!('review_reason' in r.body));
  assert.ok(!('intake_channel' in r.body));

  r = await call(baseUrl, '/api/colleges?q=Clean%20One');
  assert.equal(r.status, 200);
  assert.ok(r.body.data.length >= 1);
  assert.ok(!('submission_documents' in r.body.data[0]));

  r = await call(baseUrl, `/api/compare?ids=${CLEAN1_ID},${CLEAN2_ID}`);
  assert.equal(r.status, 200);
  assert.ok(!('submission_documents' in r.body.data[0]));
  assert.ok(!('review_reason' in r.body.data[0]));
});

test('authority: college admin cannot use review queue, bulk-approve, claims or import', async () => {
  // USER_C is a college admin (approved claim above), not a super admin.
  let r = await call(baseUrl, '/api/admin/review-queue/bulk-approve',
    reqJson('POST', { ids: [DUP1_ID] }, USER_C));
  assert.equal(r.status, 403, 'college admin cannot bulk-approve');
  r = await call(baseUrl, `/api/admin/review-queue/${DUP1_ID}/approve`, reqJson('POST', {}, USER_C));
  assert.equal(r.status, 403, 'college admin cannot approve');
  r = await call(baseUrl, `/api/admin/review-queue/${DUP1_ID}/reject`,
    reqJson('POST', { reason: 'nope' }, USER_C));
  assert.equal(r.status, 403, 'college admin cannot reject');
  r = await call(baseUrl, '/api/admin/claims', reqGet(USER_C));
  assert.equal(r.status, 403, 'college admin cannot read the claims queue');
  r = await call(baseUrl, '/api/discovery-admin/import/commit',
    reqJson('POST', { source_name: 'AISHE', rows: [{ name: 'Sneaky Import', city: 'X', state: 'S' }] }, USER_C));
  assert.equal(r.status, 403, 'college admin cannot import');
  assert.equal(college(DUP1_ID)?.status, 'pending_review', 'nothing changed');
  assert.ok(!(fake.store.colleges ?? []).some((c) => c.name === 'Sneaky Import'));

  // Verification label is also super-admin-only for college admins.
  r = await call(baseUrl, `/api/discovery-admin/colleges/${PENDING_CLAIM_ID}`,
    reqJson('PATCH', { verification_label: 'admin_verified' }, USER_C));
  assert.equal(r.status, 403);
});

test('auth + submitter recording; claim decisions notify with specific titles', async () => {
  let r = await call(baseUrl, '/api/college-submissions',
    reqJson('POST', { name: 'Anon College', city: 'X', state: 'S' }));
  assert.equal(r.status, 401, 'owner submission requires auth');
  r = await call(baseUrl, '/api/college-claims', reqJson('POST', { college_id: PUB_ID }));
  assert.equal(r.status, 401, 'claim requires auth');

  const submitted = college(submittedId);
  assert.equal(submitted?.submitted_by, USER_B, 'submitter recorded');
  assert.equal(submitted?.intake_channel, 'owner_submission');

  const claimTitles = notificationsFor(USER_C)
    .filter((n) => n.type === 'college_claim')
    .map((n) => String(n.title));
  assert.ok(claimTitles.includes('College claim approved'), claimTitles.join(','));
  assert.ok(claimTitles.includes('College claim rejected'), claimTitles.join(','));
  assert.ok(
    claimTitles.includes('More information needed for your college claim'),
    claimTitles.join(','),
  );
  // Claim approval left verification fields alone too (only the later
  // super-admin data-verification approval changed them).
  assert.equal(college(PENDING_CLAIM_ID)?.status, 'pending_review');
});

test('reject notifies; rejected cannot be approved directly; reinstate -> pending', async () => {
  let r = await call(baseUrl, `/api/admin/review-queue/${DUP1_ID}/reject`,
    reqJson('POST', { reason: 'Duplicate listing' }, USER_A));
  assert.equal(r.body.college.status, 'rejected');
  assert.ok(
    notificationsFor(USER_B).some(
      (n) => n.type === 'college_submission' && String(n.title).includes('rejected'),
    ),
    'reject notification fired',
  );

  r = await call(baseUrl, `/api/admin/review-queue/${DUP1_ID}/approve`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 409, 'rejected college cannot skip reinstate + fresh approval');
  assert.equal(college(DUP1_ID)?.status, 'rejected');

  r = await call(baseUrl, `/api/admin/review-queue/${DUP1_ID}/reinstate`, reqJson('POST', {}, USER_A));
  assert.equal(r.body.college.status, 'pending_review', 'rejected reinstate goes to pending, not published');
});

test('queue/claims status=all and review detail submission_message contract', async () => {
  let r = await call(baseUrl, '/api/admin/review-queue?status=all&limit=100', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.ok(r.body.total >= 8, 'all statuses returned');
  assert.ok(r.body.colleges.some((c: { status: string }) => c.status === 'published'));
  assert.ok(r.body.colleges.some((c: { status: string }) => c.status === 'pending_review'));

  r = await call(baseUrl, '/api/admin/claims?status=all', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.ok(r.body.claims.length >= 2);
  assert.ok(r.body.claims[0].documents !== undefined, 'claim documents present');
  assert.ok('claimant_id' in r.body.claims[0]);

  // Latest owner message (the info_provided response) is surfaced.
  r = await call(baseUrl, `/api/admin/review-queue/${submittedId}`, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.college.submission_message, 'Attached');
  assert.equal(typeof r.body.college.flagged, 'boolean');
  assert.ok(Array.isArray(r.body.college.flags));
});

test('import commit reports pending_review_created and stays non-public', async () => {
  const r = await call(baseUrl, '/api/discovery-admin/import/commit',
    reqJson('POST', {
      source_name: 'AISHE',
      rows: [{ name: 'Imported Pending College', city: 'Import City', state: 'S', type: 'private' }],
    }, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.pending_review_created, 1);
  assert.equal(r.body.status, 'pending_review');
  const row = (fake.store.colleges ?? []).find((c) => c.name === 'Imported Pending College');
  assert.ok(row);
  assert.equal(row.status, 'pending_review');
  assert.equal(row.intake_channel, 'admin_import');
  assert.equal(row.submitted_by, USER_A);
  const pub = await call(baseUrl, `/api/colleges/${row.slug}`);
  assert.equal(pub.status, 404, 'imported college is not public before approval');
});
