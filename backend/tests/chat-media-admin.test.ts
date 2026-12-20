/**
 * Chat media (021) + typing roles + admin RBAC/MFA.
 *
 * Media: signed upload-url is participant-only with server-side
 * mime/extension/size/duration validation; sending re-validates, pins
 * the object to the sender's own prefix in that conversation, and
 * requires the uploaded object to exist; signed download URLs go only
 * to participants (non-participant = 404 everywhere). Storage is a stub
 * attached to the fake: createSignedUploadUrl records the object,
 * list(folder, {search}) reports it, createSignedUrl signs known paths.
 *
 * Typing roles come from the Student Connect linkage (free request /
 * premium consultation), not profile member_type.
 *
 * Admin: representative super-admin endpoints across the three admin
 * surfaces (superAdmin, student-connect admin, discovery-admin
 * data-sources) reject non-admins (403) and anonymous callers (401);
 * with SUPER_ADMIN_REQUIRE_MFA=true an admin session without aal2 is
 * 403 code 'mfa_required' (fake tokens carry no aal claim).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLLEGE_ID,
  UNKNOWN_ID,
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
import type { FakeSupabase } from './fake-supabase';

const CONV_ID = '44444444-4444-4444-8444-444444444444';
const FREE_CONV_ID = '44444444-4444-4444-8444-444444444445';
const PREMIUM_CONV_ID = '44444444-4444-4444-8444-444444444446';
const MENTOR_ROW_ID = '55555555-5555-4555-8555-555555555555';
const REQUEST_ID = '66666666-6666-4666-8666-666666666666';
const CONSULTATION_ID = '77777777-7777-4777-8777-777777777777';

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;
/** Objects the stub storage knows about (path -> present). */
let objects = new Set<string>();

function attachStorageStub(): void {
  objects = new Set<string>();
  const stubStorage = {
    from: (bucket: string) => ({
      createSignedUploadUrl: async (path: string) => {
        objects.add(path);
        return {
          data: { signedUrl: `https://storage.example.com/${bucket}/${path}?upload=1`, token: 'tok', path },
          error: null,
        };
      },
      createSignedUrl: async (path: string) =>
        objects.has(path)
          ? { data: { signedUrl: `https://storage.example.com/${bucket}/${path}?signed=1` }, error: null }
          : { data: null, error: { message: 'Object not found' } },
      list: async (folder: string, options?: { search?: string }) => {
        const entries = [...objects]
          .filter((p) => p.startsWith(`${folder}/`))
          .map((p) => ({ name: p.slice(folder.length + 1), metadata: {} }))
          .filter((e) => !options?.search || e.name.includes(options.search));
        return { data: entries, error: null };
      },
    }),
  };
  (fake as unknown as Record<string, unknown>).storage = stubStorage;
}

test.before(async () => {
  fake = newFake();
  ({ baseUrl, server } = await bootTestApp(fake));
});

test.beforeEach(() => {
  fake.reset();
  seedBase(fake);
  attachStorageStub();
  delete process.env.SUPER_ADMIN_EMAILS;
  delete process.env.SUPER_ADMIN_REQUIRE_MFA;
});

test.after(async () => {
  delete process.env.SUPER_ADMIN_EMAILS;
  delete process.env.SUPER_ADMIN_REQUIRE_MFA;
  if (server) await closeServer(server);
});

/** Direct 1:1 conversation between A and B (C is not a participant). */
function seedDirectConversation(): void {
  fake.seed('conversations', [{ id: CONV_ID, kind: 'direct' }]);
  fake.seed('conversation_participants', [
    { conversation_id: CONV_ID, user_id: USER_A },
    { conversation_id: CONV_ID, user_id: USER_B },
  ]);
}

async function uploadUrl(userId: string, body: Record<string, unknown>, convId = CONV_ID) {
  return call(baseUrl, `/api/conversations/${convId}/media/upload-url`, reqJson('POST', body, userId));
}

// ===========================================================================
// Media upload-url
// ===========================================================================

test('media upload-url: participant gets a signed URL under their own prefix', async () => {
  seedDirectConversation();
  const r = await uploadUrl(USER_A, { file_name: 'photo.jpg', content_type: 'image/jpeg', file_size: 12345 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.bucket, 'chat-media');
  assert.equal(r.body.media_type, 'image');
  assert.equal(r.body.max_bytes, 10 * 1024 * 1024);
  assert.ok(r.body.upload_url.includes('chat-media'));
  assert.ok(r.body.token);
  assert.ok(
    (r.body.storage_path as string).startsWith(`${CONV_ID}/${USER_A}/`),
    r.body.storage_path,
  );
  assert.ok((r.body.storage_path as string).endsWith('-photo.jpg'));
});

test('media upload-url: non-participant is 404, anonymous is 401', async () => {
  seedDirectConversation();
  const body = { file_name: 'photo.jpg', content_type: 'image/jpeg', file_size: 12345 };
  const r = await uploadUrl(USER_C, body);
  assert.equal(r.status, 404);
  const anon = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/media/upload-url`,
    reqJson('POST', body),
  );
  assert.equal(anon.status, 401);
});

test('media upload-url: bad mime, extension mismatch, oversize and long video are 400', async () => {
  seedDirectConversation();
  let r = await uploadUrl(USER_A, { file_name: 'doc.pdf', content_type: 'application/pdf', file_size: 100 });
  assert.equal(r.status, 400, 'pdf mime rejected');

  r = await uploadUrl(USER_A, { file_name: 'photo.png', content_type: 'image/jpeg', file_size: 100 });
  assert.equal(r.status, 400, 'extension/mime mismatch rejected');

  r = await uploadUrl(USER_A, {
    file_name: 'big.jpg',
    content_type: 'image/jpeg',
    file_size: 10 * 1024 * 1024 + 1,
  });
  assert.equal(r.status, 400, 'oversize image rejected');

  r = await uploadUrl(USER_A, {
    file_name: 'clip.mp4',
    content_type: 'video/mp4',
    file_size: 1024,
    duration_seconds: 121,
  });
  assert.equal(r.status, 400, 'video over 120s rejected');

  r = await uploadUrl(USER_A, {
    file_name: 'clip.webm',
    content_type: 'video/webm',
    file_size: 60 * 1024 * 1024,
    duration_seconds: 30,
  });
  assert.equal(r.status, 400, 'oversize video rejected');

  // A valid short video passes and reports the video cap.
  r = await uploadUrl(USER_A, {
    file_name: 'clip.mp4',
    content_type: 'video/mp4',
    file_size: 1024,
    duration_seconds: 30,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.media_type, 'video');
  assert.equal(r.body.max_bytes, 50 * 1024 * 1024);
});

test('media upload-url: honest 503 when storage is unavailable', async () => {
  seedDirectConversation();
  delete (fake as unknown as Record<string, unknown>).storage;
  const r = await uploadUrl(USER_A, { file_name: 'photo.jpg', content_type: 'image/jpeg', file_size: 100 });
  assert.equal(r.status, 503);
});

// ===========================================================================
// Sending media messages
// ===========================================================================

test('send media message: media-only body is null, signed URL + Photo notification', async () => {
  seedDirectConversation();
  const up = await uploadUrl(USER_A, { file_name: 'photo.png', content_type: 'image/png', file_size: 2048 });
  assert.equal(up.status, 200);

  const sent = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson(
      'POST',
      {
        media: {
          storage_path: up.body.storage_path,
          media_type: 'image',
          mime_type: 'image/png',
          size_bytes: 2048,
        },
      },
      USER_A,
    ),
  );
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.body, null);
  assert.equal(sent.body.media_type, 'image');
  assert.equal(sent.body.media_path, up.body.storage_path);
  assert.equal(sent.body.media_mime, 'image/png');
  assert.equal(sent.body.media_size_bytes, 2048);
  assert.ok((sent.body.media_url as string).includes('signed=1'));

  // The other participant sees the media with a signed URL.
  const list = await call(baseUrl, `/api/conversations/${CONV_ID}/messages`, reqGet(USER_B));
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].body, null);
  assert.ok((list.body.data[0].media_url as string).includes('signed=1'));

  // Notification preview is the media label, not an empty caption.
  const notifications = fake.store['notifications'] ?? [];
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].user_id, USER_B);
  assert.equal(notifications[0].body, 'Photo');

  // Conversation list preview row carries media_type with body null.
  const convs = await call(baseUrl, '/api/conversations', reqGet(USER_B));
  const conv = (convs.body.data as Array<Record<string, any>>).find((c) => c.id === CONV_ID);
  assert.ok(conv);
  assert.equal(conv.last_message.body, null);
  assert.equal(conv.last_message.media_type, 'image');
  assert.equal(conv.my_role, null);
  assert.equal(conv.other_role, null);
});

test('send media with caption keeps the caption as body and notification preview', async () => {
  seedDirectConversation();
  const up = await uploadUrl(USER_B, {
    file_name: 'clip.mp4',
    content_type: 'video/mp4',
    file_size: 4096,
    duration_seconds: 12,
  });
  assert.equal(up.status, 200);
  const sent = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson(
      'POST',
      {
        body: 'Campus tour clip',
        media: {
          storage_path: up.body.storage_path,
          media_type: 'video',
          mime_type: 'video/mp4',
          size_bytes: 4096,
          duration_seconds: 12,
        },
      },
      USER_B,
    ),
  );
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.body, 'Campus tour clip');
  assert.equal(sent.body.media_type, 'video');
  assert.equal(sent.body.media_duration_seconds, 12);
  const notifications = fake.store['notifications'] ?? [];
  assert.equal(notifications[0].body, 'Campus tour clip');
});

test('send media: another user\'s path, missing object and bad descriptor are 400', async () => {
  seedDirectConversation();
  // B's prefix, sent by A — even though the object exists.
  const otherPath = `${CONV_ID}/${USER_B}/abc-photo.jpg`;
  objects.add(otherPath);
  let r = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson(
      'POST',
      { media: { storage_path: otherPath, media_type: 'image', mime_type: 'image/jpeg', size_bytes: 100 } },
      USER_A,
    ),
  );
  assert.equal(r.status, 400, 'other user path rejected');

  // Own prefix but never uploaded.
  r = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson(
      'POST',
      {
        media: {
          storage_path: `${CONV_ID}/${USER_A}/never-uploaded.jpg`,
          media_type: 'image',
          mime_type: 'image/jpeg',
          size_bytes: 100,
        },
      },
      USER_A,
    ),
  );
  assert.equal(r.status, 400, 'missing object rejected');

  // Oversize declared on send (object exists).
  const bigPath = `${CONV_ID}/${USER_A}/big.jpg`;
  objects.add(bigPath);
  r = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson(
      'POST',
      {
        media: {
          storage_path: bigPath,
          media_type: 'image',
          mime_type: 'image/jpeg',
          size_bytes: 11 * 1024 * 1024,
        },
      },
      USER_A,
    ),
  );
  assert.equal(r.status, 400, 'oversize on send rejected');

  // Non-participant cannot send media at all.
  r = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson(
      'POST',
      {
        media: {
          storage_path: `${CONV_ID}/${USER_C}/x.jpg`,
          media_type: 'image',
          mime_type: 'image/jpeg',
          size_bytes: 100,
        },
      },
      USER_C,
    ),
  );
  assert.equal(r.status, 404);
});

test('text-only messages still work; empty message is 400', async () => {
  seedDirectConversation();
  let r = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson('POST', { body: 'Hello there' }, USER_A),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.body, 'Hello there');
  assert.equal(r.body.media_type ?? null, null);

  r = await call(baseUrl, `/api/conversations/${CONV_ID}/messages`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 400, 'neither body nor media');

  r = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson('POST', { body: '   ' }, USER_A),
  );
  assert.equal(r.status, 400, 'blank body without media');
});

// ===========================================================================
// Media download URL endpoint
// ===========================================================================

test('media-url: participant ok, non-participant and text message are 404', async () => {
  seedDirectConversation();
  const up = await uploadUrl(USER_A, { file_name: 'photo.webp', content_type: 'image/webp', file_size: 512 });
  const sent = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson(
      'POST',
      { media: { storage_path: up.body.storage_path, mime_type: 'image/webp', size_bytes: 512 } },
      USER_A,
    ),
  );
  assert.equal(sent.status, 201);
  const messageId = sent.body.id as string;

  const ok = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages/${messageId}/media-url`,
    reqGet(USER_B),
  );
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok((ok.body.media_url as string).includes('signed=1'));
  assert.equal(ok.body.expires_in, 3600);

  // Unauthorized access must fail: C is not a participant.
  const denied = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages/${messageId}/media-url`,
    reqGet(USER_C),
  );
  assert.equal(denied.status, 404);
  assert.equal(denied.body.media_url, undefined);

  const anon = await call(baseUrl, `/api/conversations/${CONV_ID}/messages/${messageId}/media-url`);
  assert.equal(anon.status, 401);

  // Unknown message id, and a text message id, are both 404.
  const unknown = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages/${UNKNOWN_ID}/media-url`,
    reqGet(USER_A),
  );
  assert.equal(unknown.status, 404);

  const text = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages`,
    reqJson('POST', { body: 'plain text' }, USER_A),
  );
  const textMedia = await call(
    baseUrl,
    `/api/conversations/${CONV_ID}/messages/${text.body.id}/media-url`,
    reqGet(USER_A),
  );
  assert.equal(textMedia.status, 404);
});

// ===========================================================================
// Typing roles from Student Connect linkage
// ===========================================================================

test('typing roles: free + premium linkage labels mentor vs aspiring student', async () => {
  // B is the verified mentor, A the aspiring student, in both threads.
  fake.seed('student_connect_mentors', [
    { id: MENTOR_ROW_ID, user_id: USER_B, college_id: COLLEGE_ID, verification_status: 'approved' },
  ]);
  fake.seed('student_connect_requests', [
    {
      id: REQUEST_ID,
      college_id: COLLEGE_ID,
      requester_id: USER_A,
      mentor_id: MENTOR_ROW_ID,
      message: 'Please guide me',
      status: 'accepted',
      conversation_id: FREE_CONV_ID,
    },
  ]);
  fake.seed('student_connect_consultations', [
    {
      id: CONSULTATION_ID,
      booking_code: 'SC-TEST-1',
      user_id: USER_A,
      mentor_id: MENTOR_ROW_ID,
      college_id: COLLEGE_ID,
      conversation_id: PREMIUM_CONV_ID,
      status: 'confirmed',
    },
  ]);
  fake.seed('conversations', [
    { id: FREE_CONV_ID, kind: 'student_connect_free', student_connect_request_id: REQUEST_ID },
    { id: PREMIUM_CONV_ID, kind: 'student_connect_premium', student_connect_consultation_id: CONSULTATION_ID },
    { id: CONV_ID, kind: 'direct' },
  ]);
  fake.seed('conversation_participants', [
    { conversation_id: FREE_CONV_ID, user_id: USER_A },
    { conversation_id: FREE_CONV_ID, user_id: USER_B },
    { conversation_id: PREMIUM_CONV_ID, user_id: USER_A },
    { conversation_id: PREMIUM_CONV_ID, user_id: USER_B },
    { conversation_id: CONV_ID, user_id: USER_A },
    { conversation_id: CONV_ID, user_id: USER_B },
  ]);

  const asMentor = await call(baseUrl, '/api/conversations', reqGet(USER_B));
  assert.equal(asMentor.status, 200);
  const mentorView = new Map(
    (asMentor.body.data as Array<Record<string, any>>).map((c) => [c.id as string, c]),
  );
  for (const id of [FREE_CONV_ID, PREMIUM_CONV_ID]) {
    assert.equal(mentorView.get(id)?.my_role, 'mentor', id);
    assert.equal(mentorView.get(id)?.other_role, 'aspiring_student', id);
  }
  assert.equal(mentorView.get(CONV_ID)?.my_role, null);
  assert.equal(mentorView.get(CONV_ID)?.other_role, null);

  const asStudent = await call(baseUrl, '/api/conversations', reqGet(USER_A));
  const studentView = new Map(
    (asStudent.body.data as Array<Record<string, any>>).map((c) => [c.id as string, c]),
  );
  for (const id of [FREE_CONV_ID, PREMIUM_CONV_ID]) {
    assert.equal(studentView.get(id)?.my_role, 'aspiring_student', id);
    assert.equal(studentView.get(id)?.other_role, 'mentor', id);
  }
});

// ===========================================================================
// Free-request notification deep link
// ===========================================================================

test('free request notification links to the inbox with the request id', async () => {
  fake.seed('student_connect_mentors', [
    {
      id: MENTOR_ROW_ID,
      user_id: USER_B,
      college_id: COLLEGE_ID,
      full_name: 'Bina Patel',
      verification_status: 'approved',
      availability_status: 'available',
      free_connect_enabled: true,
    },
  ]);
  const r = await call(
    baseUrl,
    '/api/student-connect/free-requests',
    reqJson(
      'POST',
      { college_id: COLLEGE_ID, mentor_id: MENTOR_ROW_ID, message: 'I need admission guidance' },
      USER_A,
    ),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const notifications = fake.store['notifications'] ?? [];
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].user_id, USER_B);
  assert.equal(notifications[0].link, `/student-connect/inbox?request=${r.body.id}`);
});

// ===========================================================================
// Admin RBAC + MFA gate
// ===========================================================================

test('admin RBAC: non-admin 403 and anonymous 401 across admin surfaces', async () => {
  process.env.SUPER_ADMIN_EMAILS = `${USER_A}@example.com`;

  // Super-admin router.
  let r = await call(baseUrl, '/api/admin/overview');
  assert.equal(r.status, 401, 'overview anonymous');
  r = await call(baseUrl, '/api/admin/overview', reqGet(USER_B));
  assert.equal(r.status, 403, 'overview non-admin');
  r = await call(baseUrl, '/api/admin/overview', reqGet(USER_A));
  assert.equal(r.status, 200, `overview admin: ${JSON.stringify(r.body)}`);

  // Student Connect admin settings.
  r = await call(baseUrl, '/api/student-connect/admin/settings');
  assert.equal(r.status, 401, 'sc settings anonymous');
  r = await call(baseUrl, '/api/student-connect/admin/settings', reqGet(USER_B));
  assert.equal(r.status, 403, 'sc settings non-admin');
  r = await call(baseUrl, '/api/student-connect/admin/settings', reqGet(USER_A));
  assert.equal(r.status, 200, `sc settings admin: ${JSON.stringify(r.body)}`);

  // Discovery-admin data sources (write is super-admin only).
  r = await call(
    baseUrl,
    '/api/discovery-admin/data-sources',
    reqJson('POST', { name: 'Test Source' }),
  );
  assert.equal(r.status, 401, 'data-sources anonymous');
  r = await call(
    baseUrl,
    '/api/discovery-admin/data-sources',
    reqJson('POST', { name: 'Test Source' }, USER_B),
  );
  assert.equal(r.status, 403, 'data-sources non-admin');
  r = await call(
    baseUrl,
    '/api/discovery-admin/data-sources',
    reqJson('POST', { name: 'Test Source' }, USER_A),
  );
  assert.equal(r.status, 201, `data-sources admin: ${JSON.stringify(r.body)}`);
});

test('admin MFA gate: SUPER_ADMIN_REQUIRE_MFA=true blocks aal1 admin sessions', async () => {
  process.env.SUPER_ADMIN_EMAILS = `${USER_A}@example.com`;
  process.env.SUPER_ADMIN_REQUIRE_MFA = 'true';

  // Fake tokens carry no aal claim, so the admin is treated as aal1.
  let r = await call(baseUrl, '/api/admin/overview', reqGet(USER_A));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'mfa_required');

  r = await call(baseUrl, '/api/student-connect/admin/settings', reqGet(USER_A));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'mfa_required');

  // Non-admins still get the plain super-admin refusal, not MFA.
  r = await call(baseUrl, '/api/admin/overview', reqGet(USER_B));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, undefined);

  // Turning the env off restores plain email-based access.
  delete process.env.SUPER_ADMIN_REQUIRE_MFA;
  r = await call(baseUrl, '/api/admin/overview', reqGet(USER_A));
  assert.equal(r.status, 200);
});
