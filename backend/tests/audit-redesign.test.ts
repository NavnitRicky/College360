/**
 * Audit + Redesign backend tests — participating gate, notifications,
 * follows, public events, roommate discovery, post_type filter,
 * profile-photo upload validation.
 *
 * Runs against the in-memory fake Supabase with the full app
 * (bootTestApp, so the app.ts mounts are exercised too). The fake has
 * no Storage client: photo request-upload answers 503 there, and the
 * happy path attaches a stub `storage` object to the fake for one
 * test only (removed afterwards, so the 503 behaviour stays covered).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLLEGE2_ID,
  COLLEGE_ID,
  UNKNOWN_ID,
  UNKNOWN_USER,
  USER_A,
  USER_B,
  USER_C,
  bootTestApp,
  call,
  closeServer,
  newFake,
  reqGet,
  reqJson,
  seedBase,
  type TestServer,
} from './test-helpers';
import { type FakeSupabase, type Row } from './fake-supabase';

const NP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const EVENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const EVENT2_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const POST_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const POST2_ID = 'aaaaaaaa-0000-4000-8000-0000000000aa';
const APP_NP_ID = 'aaaaaaaa-0000-4000-8000-0000000000ab';
const APP_NP2_ID = 'aaaaaaaa-0000-4000-8000-0000000000ac';
const NOTIF1_ID = 'aaaaaaaa-0000-4000-8000-0000000000ad';
const NOTIF2_ID = 'aaaaaaaa-0000-4000-8000-0000000000ae';
const NOTIF_B_ID = 'aaaaaaaa-0000-4000-8000-0000000000af';
const ADMIN_EMAIL = `${USER_A}@example.com`;

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;

test.before(async () => {
  fake = newFake();
  ({ baseUrl, server } = await bootTestApp(fake));
  process.env.SUPER_ADMIN_EMAILS = ADMIN_EMAIL;
});

test.beforeEach(() => {
  fake.reset();
  seedBase(fake);
  fake.seed('colleges', [
    {
      id: NP_ID, name: 'Non Participating College', slug: 'np-college',
      type: 'private', state: 'Test State', city: 'NP City', participating: false,
    },
  ]);
  fake.seed('admission_information', [
    {
      college_id: NP_ID, application_fee: 500, application_url: 'https://np.example.com/apply',
      admission_process: 'Apply on the official portal.', verification_status: 'pending_verification',
    },
  ]);
  fake.seed('college_events', [
    {
      id: EVENT_ID, college_id: COLLEGE_ID, title: 'Tech Fest', event_type: 'fest',
      event_date: '2026-12-20T10:00:00.000Z', location: 'Main Campus', created_by: USER_A,
    },
    {
      id: EVENT2_ID, college_id: COLLEGE2_ID, title: 'Design Workshop', event_type: 'workshop',
      event_date: '2026-12-10T10:00:00.000Z', location: 'Hall B', created_by: USER_A,
    },
  ]);
  fake.seed('community_posts', [
    { id: POST_ID, author_id: USER_A, body: 'Looking for teammates', post_type: 'project', college_id: COLLEGE_ID },
    { id: POST2_ID, author_id: USER_B, body: 'General discussion', post_type: 'discussion' },
  ]);
});

test.after(async () => {
  if (server) await closeServer(server);
  delete process.env.SUPER_ADMIN_EMAILS;
});

// ===========================================================================
// Participating flag + admission portal link
// ===========================================================================
test('GET /api/admission-info returns application_url (portal link)', async () => {
  const r = await call(baseUrl, `/api/admission-info?college_id=${NP_ID}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].application_url, 'https://np.example.com/apply');
  assert.equal(r.body.data[0].application_fee, 500);
});

test('participating gate: create application is 400 for a non-participating college', async () => {
  let r = await call(
    baseUrl,
    '/api/applications',
    reqJson('POST', { college_id: NP_ID, personal_details: {}, academic_details: {} }, USER_A),
  );
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /not accepting direct applications/i);

  // A participating college still accepts applications.
  r = await call(
    baseUrl,
    '/api/applications',
    reqJson('POST', { college_id: COLLEGE_ID, personal_details: {}, academic_details: {} }, USER_A),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
});

test('participating gate: submit and create-payment-order are 400 for a non-participating college', async () => {
  fake.seed('applications', [
    {
      id: APP_NP_ID, user_id: USER_A, college_id: NP_ID, course_id: null, status: 'draft',
      application_number: 'C360-2026-TEST01', personal_details: {}, academic_details: {},
    },
    {
      id: APP_NP2_ID, user_id: USER_A, college_id: NP_ID, course_id: null, status: 'payment_pending',
      application_number: 'C360-2026-TEST02', personal_details: {}, academic_details: {},
    },
  ]);

  let r = await call(baseUrl, `/api/applications/${APP_NP_ID}/submit`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /not accepting direct applications/i);

  r = await call(baseUrl, `/api/applications/${APP_NP2_ID}/create-payment-order`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /not accepting direct applications/i);
});

test('PATCH /api/admin/colleges/:id flips participating; super admin only', async () => {
  // Non-admin → 403, unauthenticated → 401.
  let r = await call(baseUrl, `/api/admin/colleges/${NP_ID}`, reqJson('PATCH', { participating: true }, USER_B));
  assert.equal(r.status, 403);
  r = await call(baseUrl, `/api/admin/colleges/${NP_ID}`, reqJson('PATCH', { participating: true }));
  assert.equal(r.status, 401);

  // Unknown college → 404 even for the admin.
  r = await call(baseUrl, `/api/admin/colleges/${UNKNOWN_ID}`, reqJson('PATCH', { participating: true }, USER_A));
  assert.equal(r.status, 404);

  // Admin flips the flag; the apply flow opens up.
  r = await call(baseUrl, `/api/admin/colleges/${NP_ID}`, reqJson('PATCH', { participating: true }, USER_A));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.participating, true);

  r = await call(
    baseUrl,
    '/api/applications',
    reqJson('POST', { college_id: NP_ID, personal_details: {}, academic_details: {} }, USER_A),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));

  // Invalid body → 400.
  r = await call(baseUrl, `/api/admin/colleges/${NP_ID}`, reqJson('PATCH', { participating: 'yes' }, USER_A));
  assert.equal(r.status, 400);
});

// ===========================================================================
// Notifications
// ===========================================================================
test('notifications: list with unread_count, read one, read-all, owner-only', async () => {
  fake.seed('notifications', [
    { id: NOTIF1_ID, user_id: USER_A, type: 'connection', title: 't1', body: 'b1', link: '/connections', read_at: null },
    { id: NOTIF2_ID, user_id: USER_A, type: 'message', title: 't2', body: 'b2', link: '/messages/x', read_at: null },
    { id: NOTIF_B_ID, user_id: USER_B, type: 'message', title: 'tB', body: 'bB', link: null, read_at: null },
  ]);

  // Unauthenticated → 401.
  let r = await call(baseUrl, '/api/notifications');
  assert.equal(r.status, 401);

  r = await call(baseUrl, '/api/notifications', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  assert.equal(r.body.unread_count, 2);
  assert.equal(r.body.data[0].type, 'message'); // newest first (seed order)

  // Another user's notification cannot be read by me.
  r = await call(baseUrl, `/api/notifications/${NOTIF_B_ID}/read`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/notifications/${NOTIF1_ID}/read`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.ok(r.body.read_at);

  r = await call(baseUrl, '/api/notifications', reqGet(USER_A));
  assert.equal(r.body.unread_count, 1);

  r = await call(baseUrl, '/api/notifications/read-all', reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.marked, 1);

  r = await call(baseUrl, '/api/notifications?unread_only=true', reqGet(USER_A));
  assert.equal(r.body.total, 0);
  assert.equal(r.body.unread_count, 0);

  // B sees only their own.
  r = await call(baseUrl, '/api/notifications', reqGet(USER_B));
  assert.equal(r.body.total, 1);
  assert.equal(r.body.unread_count, 1);
});

test('notifications: connection accept notifies the requester; message notifies the other participant', async () => {
  // A requests, B accepts → A gets a connection notification.
  let r = await call(baseUrl, '/api/connections', reqJson('POST', { addressee_id: USER_B }, USER_A));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const connId = r.body.id as string;
  r = await call(baseUrl, `/api/connections/${connId}/accept`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 200);

  r = await call(baseUrl, '/api/notifications', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].type, 'connection_accepted'); // 026: distinct types
  assert.match(r.body.data[0].title as string, /accepted/i);

  // A starts a conversation and messages B → B gets a message notification.
  r = await call(baseUrl, '/api/conversations', reqJson('POST', { user_id: USER_B }, USER_A));
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const convId = r.body.id as string;
  r = await call(baseUrl, `/api/conversations/${convId}/messages`, reqJson('POST', { body: 'Hello B!' }, USER_A));
  assert.equal(r.status, 201);

  r = await call(baseUrl, '/api/notifications', reqGet(USER_B));
  // 026: B also has the earlier connection_request notification.
  assert.equal(r.body.total, 2);
  assert.equal(r.body.data[0].type, 'message');
  assert.equal(r.body.data[0].body, 'Hello B!');
});

// ===========================================================================
// Follows
// ===========================================================================
test('follows: follow, duplicate 409, self 400, unknown 404, status, lists, unfollow', async () => {
  // Self-follow and unknown target.
  let r = await call(baseUrl, `/api/students/${USER_A}/follow`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);
  r = await call(baseUrl, `/api/students/${UNKNOWN_USER}/follow`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 404);
  r = await call(baseUrl, `/api/students/${USER_B}/follow`, reqJson('POST', {}));
  assert.equal(r.status, 401);

  r = await call(baseUrl, `/api/students/${USER_B}/follow`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.follower_id, USER_A);
  assert.equal(r.body.following_id, USER_B);

  r = await call(baseUrl, `/api/students/${USER_B}/follow`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 409);

  // Status as the follower.
  r = await call(baseUrl, `/api/students/${USER_B}/follow-status`, reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.following, true);
  assert.equal(r.body.followers_count, 1);
  assert.equal(r.body.following_count, 0);

  // Status as seen from the other side: B does not follow A.
  r = await call(baseUrl, `/api/students/${USER_A}/follow-status`, reqGet(USER_B));
  assert.equal(r.body.following, false);
  assert.equal(r.body.followers_count, 0);
  assert.equal(r.body.following_count, 1);

  // Public lists.
  r = await call(baseUrl, `/api/students/${USER_B}/followers`);
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].user_id, USER_A);
  r = await call(baseUrl, `/api/students/${USER_A}/following`);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].user_id, USER_B);

  // Unfollow, then unfollow again → 404.
  r = await call(baseUrl, `/api/students/${USER_B}/follow`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  r = await call(baseUrl, `/api/students/${USER_B}/follow`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 404);

  r = await call(baseUrl, `/api/students/${USER_B}/follow-status`, reqGet(USER_A));
  assert.equal(r.body.following, false);
  assert.equal(r.body.followers_count, 0);
});

// ===========================================================================
// Public events
// ===========================================================================
test('events: public list with filters, detail, register / duplicate / unregister', async () => {
  let r = await call(baseUrl, '/api/events');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  assert.equal(r.body.data[0].registration_count, 0);

  r = await call(baseUrl, '/api/events?event_type=fest');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].title, 'Tech Fest');

  r = await call(baseUrl, `/api/events?college_id=${COLLEGE2_ID}`);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].title, 'Design Workshop');

  r = await call(baseUrl, '/api/events?from=2026-12-15');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].title, 'Tech Fest');

  // Detail: public, no registered_by_me without a token.
  r = await call(baseUrl, `/api/events/${EVENT_ID}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.title, 'Tech Fest');
  assert.equal(r.body.registered_by_me, undefined);

  r = await call(baseUrl, `/api/events/${UNKNOWN_ID}`);
  assert.equal(r.status, 404);

  // Register.
  r = await call(baseUrl, `/api/events/${UNKNOWN_ID}/register`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 404);
  r = await call(baseUrl, `/api/events/${EVENT_ID}/register`, reqJson('POST', {}));
  assert.equal(r.status, 401);
  r = await call(baseUrl, `/api/events/${EVENT_ID}/register`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 201, JSON.stringify(r.body));

  r = await call(baseUrl, `/api/events/${EVENT_ID}/register`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 409);

  r = await call(baseUrl, `/api/events/${EVENT_ID}`, reqGet(USER_A));
  assert.equal(r.body.registration_count, 1);
  assert.equal(r.body.registered_by_me, true);

  r = await call(baseUrl, '/api/events/me/registrations', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].event.title, 'Tech Fest');

  r = await call(baseUrl, '/api/events/me/registrations', reqGet(USER_B));
  assert.equal(r.body.data.length, 0);

  // Unregister, then unregister again → 404.
  r = await call(baseUrl, `/api/events/${EVENT_ID}/register`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 200);
  r = await call(baseUrl, `/api/events/${EVENT_ID}/register`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 404);
});

// ===========================================================================
// Roommate discovery
// ===========================================================================
async function createListing(userId: string, overrides: Record<string, unknown> = {}): Promise<Row> {
  const r = await call(
    baseUrl,
    '/api/roommates',
    reqJson('POST', {
      college_id: COLLEGE_ID, title: 'Room near campus', description: '2BHK, looking for one roommate',
      budget_min: 8000, budget_max: 15000, location: 'Near Test College', looking_for: 'Clean, quiet',
      move_in_date: '2027-01-01', ...overrides,
    }, userId),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as Row;
}

test('roommates: create, public list + filters, owner-only edit/close/delete', async () => {
  // Validation: bad budget order, unknown college.
  let r = await call(
    baseUrl, '/api/roommates',
    reqJson('POST', { title: 'Bad budget', budget_min: 9000, budget_max: 5000 }, USER_A),
  );
  assert.equal(r.status, 400);
  r = await call(
    baseUrl, '/api/roommates',
    reqJson('POST', { title: 'Bad college', college_id: UNKNOWN_ID }, USER_A),
  );
  assert.equal(r.status, 404);
  r = await call(baseUrl, '/api/roommates', reqJson('POST', { title: 'No auth' }));
  assert.equal(r.status, 401);

  const mine = await createListing(USER_A);
  const noBudget = await createListing(USER_B, { title: 'Budget not stated', budget_min: null, budget_max: null });

  // Public list: both open listings, enriched with college + lister.
  r = await call(baseUrl, '/api/roommates');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  const listed = (r.body.data as Row[]).find((d) => d.id === mine.id);
  assert.equal(listed?.college_name, 'Test College');
  assert.equal((listed?.lister as Row | undefined)?.full_name, 'Aarav Sharma');

  // max_budget: the 8000-floor listing is out at 5000, in at 8000;
  // the no-budget listing is always in.
  r = await call(baseUrl, '/api/roommates?max_budget=5000');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].id, noBudget.id);
  r = await call(baseUrl, '/api/roommates?max_budget=8000');
  assert.equal(r.body.total, 2);

  // College filter.
  r = await call(baseUrl, `/api/roommates?college_id=${COLLEGE2_ID}`);
  assert.equal(r.body.total, 0);

  // Detail.
  r = await call(baseUrl, `/api/roommates/${mine.id as string}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.title, 'Room near campus');
  assert.equal(r.body.college_name, 'Test College');
  assert.equal((r.body.lister as Row | undefined)?.full_name, 'Aarav Sharma');
  r = await call(baseUrl, `/api/roommates/${UNKNOWN_ID}`);
  assert.equal(r.status, 404);

  // Edit: non-owner → 403; owner → 200; partial budget check.
  r = await call(baseUrl, `/api/roommates/${mine.id as string}`, reqJson('PUT', { title: 'Hacked' }, USER_B));
  assert.equal(r.status, 403);
  r = await call(
    baseUrl, `/api/roommates/${mine.id as string}`,
    reqJson('PUT', { title: 'Room near campus (updated)', budget_max: 12000 }, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.title, 'Room near campus (updated)');
  assert.equal(r.body.budget_max, 12000);
  r = await call(
    baseUrl, `/api/roommates/${mine.id as string}`,
    reqJson('PUT', { budget_max: 100 }, USER_A),
  );
  assert.equal(r.status, 400);

  // Close: non-owner → 403; owner → 200; again → 400.
  r = await call(baseUrl, `/api/roommates/${mine.id as string}/close`, reqJson('POST', {}, USER_B));
  assert.equal(r.status, 403);
  r = await call(baseUrl, `/api/roommates/${mine.id as string}/close`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'closed');
  r = await call(baseUrl, `/api/roommates/${mine.id as string}/close`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400);

  // Default list hides closed listings; status=closed shows them.
  r = await call(baseUrl, '/api/roommates');
  assert.equal(r.body.total, 1);
  r = await call(baseUrl, '/api/roommates?status=closed');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].id, mine.id);

  // Delete: non-owner → 403; owner → 200.
  r = await call(baseUrl, `/api/roommates/${mine.id as string}`, reqJson('DELETE', undefined, USER_B));
  assert.equal(r.status, 403);
  r = await call(baseUrl, `/api/roommates/${mine.id as string}`, reqJson('DELETE', undefined, USER_A));
  assert.equal(r.status, 200);
  r = await call(baseUrl, `/api/roommates/${mine.id as string}`);
  assert.equal(r.status, 404);
});

// ===========================================================================
// Community posts — post_type filter (+ create with post_type)
// ===========================================================================
test('posts: post_type filter and create with post_type', async () => {
  let r = await call(baseUrl, '/api/posts?post_type=project');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].post_type, 'project');

  r = await call(baseUrl, '/api/posts?post_type=discussion');
  assert.equal(r.body.total, 1);
  assert.equal(r.body.data[0].post_type, 'discussion');

  r = await call(baseUrl, '/api/posts?post_type=announcement');
  assert.equal(r.body.total, 0);

  r = await call(baseUrl, '/api/posts?post_type=bogus');
  assert.equal(r.status, 400);

  // Creating a project post stores the type (default is discussion).
  r = await call(
    baseUrl, '/api/posts',
    reqJson('POST', { body: 'Built a study app', post_type: 'project' }, USER_A),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.post_type, 'project');

  r = await call(baseUrl, '/api/posts', reqJson('POST', { body: 'Just chatting' }, USER_A));
  assert.equal(r.status, 201);
  assert.equal(r.body.post_type, 'discussion');

  r = await call(baseUrl, '/api/posts?post_type=project');
  assert.equal(r.body.total, 2);
});

// ===========================================================================
// Profile photos
// ===========================================================================
test('profile photo: validation and 503 without storage', async () => {
  // Wrong mime type.
  let r = await call(
    baseUrl, '/api/profile/me/photo/request-upload',
    reqJson('POST', { fileName: 'x.pdf', mimeType: 'application/pdf', size: 1000 }, USER_A),
  );
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /JPEG, PNG and WebP/i);

  // Oversize.
  r = await call(
    baseUrl, '/api/profile/me/photo/request-upload',
    reqJson('POST', { fileName: 'big.png', mimeType: 'image/png', size: 6 * 1024 * 1024 }, USER_A),
  );
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /5 MB/i);

  // Unauthenticated.
  r = await call(
    baseUrl, '/api/profile/me/photo/request-upload',
    reqJson('POST', { fileName: 'a.png', mimeType: 'image/png', size: 1000 }),
  );
  assert.equal(r.status, 401);

  // Valid input, but the in-memory fake has no Storage client: honest 503.
  r = await call(
    baseUrl, '/api/profile/me/photo/request-upload',
    reqJson('POST', { fileName: 'a.png', mimeType: 'image/png', size: 1000 }, USER_A),
  );
  assert.equal(r.status, 503);
  assert.ok(r.body.error);

  // Confirm with another user's path is rejected before any write.
  r = await call(
    baseUrl, '/api/profile/me/photo/confirm',
    reqJson('POST', { path: `${USER_B}/some-photo.png` }, USER_A),
  );
  assert.equal(r.status, 400);

  // Confirm with no profile row at all → 404.
  r = await call(
    baseUrl, '/api/profile/me/photo/confirm',
    reqJson('POST', { path: `${UNKNOWN_USER}/x.png` }, UNKNOWN_USER),
  );
  assert.equal(r.status, 404);
});

test('profile photo: signed upload + confirm updates avatar_url (student and alumni)', async () => {
  // Attach a stub Storage client to the fake for this test only.
  const stubStorage = {
    from: (bucket: string) => ({
      createSignedUploadUrl: async (path: string) => ({
        data: { signedUrl: `https://storage.example.com/${bucket}/${path}`, token: 'tok', path },
        error: null,
      }),
    }),
  };
  (fake as unknown as Record<string, unknown>).storage = stubStorage;
  try {
    let r = await call(
      baseUrl, '/api/profile/me/photo/request-upload',
      reqJson('POST', { fileName: 'photo.png', mimeType: 'image/png', size: 12345 }, USER_A),
    );
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok((r.body.uploadUrl as string).includes('profile-photos'));
    const path = r.body.path as string;
    assert.ok(path.startsWith(`${USER_A}/`), path);
    assert.ok(path.endsWith('.png'), path);

    r = await call(baseUrl, '/api/profile/me/photo/confirm', reqJson('POST', { path }, USER_A));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.avatar_url, path);

    // The student profile now carries the photo.
    r = await call(baseUrl, '/api/profile/me', reqGet(USER_A));
    assert.equal(r.status, 200);
    assert.equal(r.body.avatar_url, path);

    // Alumni profile (USER_C) gets avatar_url too.
    const alumPath = `${USER_C}/alum-photo.jpg`;
    r = await call(baseUrl, '/api/profile/me/photo/confirm', reqJson('POST', { path: alumPath }, USER_C));
    assert.equal(r.status, 200);
    const alumniRow = (fake.store['alumni_profiles'] ?? []).find((row) => row.user_id === USER_C) as Row | undefined;
    assert.ok(alumniRow);
    assert.equal(alumniRow.avatar_url, alumPath);
  } finally {
    delete (fake as unknown as Record<string, unknown>).storage;
  }
});

// ===========================================================================
// Mentor verification gate (audit H3): only verified students/alumni may
// list as mentors. Existing mentors may keep updating their profile.
// ===========================================================================
test('mentors: first-time sign-up requires verification; verified users pass', async () => {
  // USER_A is unverified (seedBase: verified false, no approved verification).
  let r = await call(
    baseUrl,
    '/api/mentors/me',
    reqJson('POST', { college_id: COLLEGE_ID, bio: 'I mentor.' }, USER_A),
  );
  // PUT is the real verb; POST must not create a mentor either.
  assert.ok([403, 404, 405].includes(r.status), `unexpected status ${r.status}`);

  r = await call(
    baseUrl,
    '/api/mentors/me',
    reqJson('PUT', { college_id: COLLEGE_ID, bio: 'I mentor.' }, USER_A),
  );
  assert.equal(r.status, 403);
  assert.match(String(r.body.error), /verif/i);

  // USER_B is verified (seedBase: verified true) — sign-up succeeds.
  r = await call(
    baseUrl,
    '/api/mentors/me',
    reqJson('PUT', { college_id: COLLEGE_ID, bio: 'Med mentor.', price_30: 50000 }, USER_B),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.is_mentor, true);

  // An approved student_verification also unlocks sign-up: give USER_A one.
  fake.seed('student_verifications', [
    { id: 'aaaaaaaa-0000-4000-8000-0000000000b0', user_id: USER_A, college_id: COLLEGE_ID, status: 'approved' },
  ]);
  r = await call(
    baseUrl,
    '/api/mentors/me',
    reqJson('PUT', { college_id: COLLEGE_ID, bio: 'Now verified.' }, USER_A),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
});
