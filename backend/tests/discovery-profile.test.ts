/**
 * Discovery/Profile module tests (migration 013/014 surfaces):
 * public filters + verified-only starting_fee, detail sections, compare,
 * discovery-admin authorisation (super vs college admin), section CRUD
 * whitelist, drafts publish, dataset import preview/commit, review photos.
 * Runs against the in-memory fake Supabase (fake-token-<uuid> auth, email
 * <uuid>@example.com). USER_A is super admin, USER_B administers
 * COLLEGE_ID, USER_C is a plain user.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FakeSupabase } from './fake-supabase';
import {
  COLLEGE2_ID,
  COLLEGE_ID,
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
import { slugify, validateImportRows } from '../src/lib/collegeImport';

const DRAFT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ARCHIVED_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const COLLEGE5_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const COLLEGE6_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const COLLEGE7_ID = 'abababab-abab-4bab-8bab-abababababab';
const COURSE_BTECH = '11111111-2222-4333-8444-555555555551';
const COURSE_MBBS = '11111111-2222-4333-8444-555555555552';
const COURSE_BBA = '11111111-2222-4333-8444-555555555553';
const REVIEW_ID = '22222222-3333-4444-8555-666666666661';
const PENDING_REVIEW_ID = '22222222-3333-4444-8555-666666666662';

let baseUrl = '';
let server: TestServer | null = null;
let fake: FakeSupabase;

function seed(fakeDb: FakeSupabase): void {
  fakeDb.seed('colleges', [
    {
      id: COLLEGE_ID, name: 'Alpha Institute', slug: 'alpha-institute-test-city',
      type: 'government', state: 'Test State', city: 'Test City', district: 'North District',
      stream: ['Engineering', 'Management'], ugc_recognized: true, aicte_approved: true,
      affiliation: 'Test University', status: 'published', participating: true,
      verification_label: 'admin_verified', source_name: 'Official website',
    },
    {
      id: COLLEGE2_ID, name: 'Beta Medical College', slug: 'beta-medical-other-city',
      type: 'private', state: 'Test State', city: 'Other City', district: 'South District',
      stream: ['Medical'], ugc_recognized: false, aicte_approved: false,
      status: 'published', participating: false,
    },
    {
      id: DRAFT_ID, name: 'Draft College', slug: 'draft-college', type: 'private',
      state: 'Test State', city: 'Test City', stream: ['Engineering'], status: 'draft',
    },
    {
      id: ARCHIVED_ID, name: 'Archived College', slug: 'archived-college', type: 'private',
      state: 'Test State', city: 'Test City', status: 'archived',
    },
    {
      id: COLLEGE5_ID, name: 'Gamma Engineering', slug: 'gamma-engineering',
      type: 'private', state: 'Test State', city: 'Test City', district: 'North District',
      stream: ['Engineering'], ugc_recognized: true, aicte_approved: true, status: 'published',
    },
    { id: COLLEGE6_ID, name: 'Delta Arts', slug: 'delta-arts', type: 'private', state: 'Test State', city: 'Test City', status: 'published' },
    { id: COLLEGE7_ID, name: 'Epsilon Law', slug: 'epsilon-law', type: 'deemed', state: 'Test State', city: 'Test City', status: 'published' },
  ]);
  fakeDb.seed('courses', [
    { id: COURSE_BTECH, name: 'B.Tech Computer Science', category: 'Engineering' },
    { id: COURSE_MBBS, name: 'MBBS', category: 'Medical' },
    { id: COURSE_BBA, name: 'BBA', category: 'Management' },
  ]);
  fakeDb.seed('college_courses', [
    { college_id: COLLEGE_ID, course_id: COURSE_BTECH, fees_annual: 100000, verification_status: 'officially_verified', specialization: 'Artificial Intelligence' },
    // Demo fee must NOT become the starting fee even though it is lower.
    { college_id: COLLEGE_ID, course_id: COURSE_BBA, fees_annual: 50000, verification_status: 'demo' },
    // Pending fee must NOT surface as a starting fee at all.
    { college_id: COLLEGE2_ID, course_id: COURSE_MBBS, fees_annual: 200000, verification_status: 'pending_verification' },
  ]);
  fakeDb.seed('college_fees', [
    { college_id: COLLEGE5_ID, academic_year: '2026-27', tuition_fee: 70000, total_estimated: 80000, verification_status: 'college_reported' },
  ]);
  fakeDb.seed('placement_reports', [
    { college_id: COLLEGE_ID, academic_year: '2025-26', placement_percentage: 90, verification_status: 'college_reported' },
  ]);
  fakeDb.seed('college_placements', [
    { college_id: COLLEGE2_ID, academic_year: '2025-26', department: 'Medicine', placement_percentage: 95, verification_status: 'pending_verification' },
  ]);
  fakeDb.seed('college_facilities', [
    { college_id: COLLEGE_ID, facility_type: 'library', name: 'Central Library', is_available: true },
  ]);
  fakeDb.seed('college_images', [
    { college_id: COLLEGE_ID, category: 'main_campus', image_url: 'https://example.com/a.jpg', is_cover: true, sort_order: 0 },
  ]);
  fakeDb.seed('admission_information', [
    { college_id: COLLEGE_ID, application_fee: 500, admission_process: 'Online', documents_required: ['Marksheet'] },
  ]);
  fakeDb.seed('scholarships', [{ name: 'General Merit Scholarship', provider: 'State' }]);
  fakeDb.seed('reviews', [
    { id: REVIEW_ID, college_id: COLLEGE_ID, user_id: USER_B, rating: 5, title: 'Great', moderation_status: 'published' },
    { id: PENDING_REVIEW_ID, college_id: COLLEGE_ID, user_id: USER_C, rating: 1, title: 'Pending', moderation_status: 'pending' },
  ]);
  fakeDb.seed('review_photos', [
    { review_id: REVIEW_ID, user_id: USER_B, storage_path: `reviews/${USER_B}/${REVIEW_ID}/a.jpg`, image_url: 'https://example.com/p.jpg', moderation_status: 'published' },
    { review_id: REVIEW_ID, user_id: USER_B, storage_path: `reviews/${USER_B}/${REVIEW_ID}/b.jpg`, moderation_status: 'pending' },
  ]);
  fakeDb.seed('college_admins', [{ college_id: COLLEGE_ID, user_id: USER_B, role: 'admin' }]);
  fakeDb.seed('data_sources', [
    { name: 'AISHE', source_type: 'official_registry', import_method: 'dataset_import' },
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

// ---------------------------------------------------------------------------
// Public discovery
// ---------------------------------------------------------------------------

test('list filters: stream, district, ugc, aicte, placement, specialization, university', async () => {
  const ids = (body: { data: Array<{ id: string }> }) => body.data.map((c) => c.id);

  let r = await call(baseUrl, '/api/colleges?stream=Engineering');
  assert.equal(r.status, 200);
  assert.ok(ids(r.body).includes(COLLEGE_ID));
  assert.ok(ids(r.body).includes(COLLEGE5_ID));
  assert.ok(!ids(r.body).includes(COLLEGE2_ID));
  assert.ok(!ids(r.body).includes(DRAFT_ID), 'draft colleges are hidden');

  r = await call(baseUrl, '/api/colleges?district=North');
  assert.deepEqual(new Set(ids(r.body)), new Set([COLLEGE_ID, COLLEGE5_ID]));

  r = await call(baseUrl, '/api/colleges?ugc=true');
  assert.ok(ids(r.body).includes(COLLEGE_ID));
  assert.ok(!ids(r.body).includes(COLLEGE2_ID));

  r = await call(baseUrl, '/api/colleges?aicte=false');
  assert.deepEqual(ids(r.body), [COLLEGE2_ID]);

  r = await call(baseUrl, '/api/colleges?placement=true');
  assert.ok(ids(r.body).includes(COLLEGE_ID));
  assert.ok(ids(r.body).includes(COLLEGE2_ID), 'college_placements counts as placement data');
  assert.ok(!ids(r.body).includes(COLLEGE5_ID));

  r = await call(baseUrl, '/api/colleges?specialization=Artificial');
  assert.deepEqual(ids(r.body), [COLLEGE_ID]);

  r = await call(baseUrl, '/api/colleges?university=Test%20University');
  assert.deepEqual(ids(r.body), [COLLEGE_ID]);
});

test('starting_fee only from verified fee rows; popular_courses present', async () => {
  const r = await call(baseUrl, '/api/colleges?limit=50');
  assert.equal(r.status, 200);
  const byId = new Map(r.body.data.map((c: { id: string }) => [c.id, c]));
  const alpha = byId.get(COLLEGE_ID) as Record<string, unknown>;
  assert.equal(alpha.starting_fee, 100000, 'demo fee of 50000 must be ignored');
  assert.equal(alpha.starting_fee_verified, true);
  assert.ok((alpha.popular_courses as string[]).includes('B.Tech Computer Science'));
  assert.equal(alpha.district, 'North District');
  assert.deepEqual(alpha.stream, ['Engineering', 'Management']);
  assert.equal(alpha.ugc_recognized, true);
  assert.equal(alpha.verification_label, 'admin_verified');
  assert.equal(alpha.participating, true);

  const beta = byId.get(COLLEGE2_ID) as Record<string, unknown>;
  assert.equal(beta.starting_fee, null, 'pending fee must not surface');
  assert.equal(beta.starting_fee_verified, false);

  const gamma = byId.get(COLLEGE5_ID) as Record<string, unknown>;
  assert.equal(gamma.starting_fee, 80000, 'verified college_fees total counts');
  assert.equal(gamma.starting_fee_verified, true);
});

test('detail returns profile sections, admission_info, published reviews with photos', async () => {
  const r = await call(baseUrl, '/api/colleges/alpha-institute-test-city');
  assert.equal(r.status, 200);
  assert.equal(r.body.images.length, 1);
  assert.equal(r.body.facilities.length, 1);
  assert.deepEqual(r.body.faculty, [], 'empty sections are arrays, not errors');
  assert.deepEqual(r.body.rankings, []);
  assert.deepEqual(r.body.college_fees, []);
  assert.equal(r.body.admission_info.application_fee, 500);
  assert.equal(r.body.scholarships_scope, 'general');
  assert.equal(r.body.scholarships.length, 1);
  assert.equal(r.body.courses[0].specialization, 'Artificial Intelligence');
  assert.equal(r.body.reviews.length, 1, 'pending review hidden');
  assert.equal(r.body.reviews[0].photos.length, 1, 'only published photos');
});

test('unpublished college detail 404s and stays out of the list', async () => {
  let r = await call(baseUrl, '/api/colleges/draft-college');
  assert.equal(r.status, 404);
  r = await call(baseUrl, '/api/colleges/archived-college');
  assert.equal(r.status, 404);
  r = await call(baseUrl, '/api/colleges?limit=50');
  const listed = r.body.data.map((c: { id: string }) => c.id);
  assert.ok(!listed.includes(DRAFT_ID));
  assert.ok(!listed.includes(ARCHIVED_ID));
});

test('compare: 5 ok with sections, 6 rejected', async () => {
  const five = [COLLEGE_ID, COLLEGE2_ID, COLLEGE5_ID, COLLEGE6_ID, COLLEGE7_ID].join(',');
  let r = await call(baseUrl, `/api/compare?ids=${five}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 5);
  assert.equal(r.body.data[0].facilities_count, 1);
  assert.equal(r.body.data[0].admission_info.application_fee, 500);
  assert.equal(r.body.data[1].placement_rows.length, 1);
  assert.equal(r.body.data[0].scholarships_count, 1);

  r = await call(baseUrl, `/api/compare?ids=${five},${DRAFT_ID}`);
  assert.equal(r.status, 400);
});

// ---------------------------------------------------------------------------
// Discovery admin authorisation + college CRUD
// ---------------------------------------------------------------------------

test('discovery-admin /me scope and auth requirement', async () => {
  let r = await call(baseUrl, '/api/discovery-admin/me');
  assert.equal(r.status, 401);
  r = await call(baseUrl, '/api/discovery-admin/me', reqGet(USER_A));
  assert.equal(r.body.isSuperAdmin, true);
  r = await call(baseUrl, '/api/discovery-admin/me', reqGet(USER_B));
  assert.equal(r.body.isSuperAdmin, false);
  assert.deepEqual(r.body.collegeIds, [COLLEGE_ID]);
});

test('college admin: own college only, cannot flip participating or create', async () => {
  let r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE2_ID}`,
    reqJson('PATCH', { description: 'Hijack' }, USER_B),
  );
  assert.equal(r.status, 403, 'cross-college edit blocked');

  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}`,
    reqJson('PATCH', { about_history: 'Founded long ago', evil_field: 'x' }, USER_B),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.about_history, 'Founded long ago');
  assert.ok(!('evil_field' in r.body), 'unknown fields stripped');

  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE2_ID}`,
    reqJson('PATCH', { participating: true }, USER_B),
  );
  assert.equal(r.status, 403);

  r = await call(
    baseUrl,
    '/api/discovery-admin/colleges',
    reqJson('POST', { name: 'New College', type: 'private', state: 'S', city: 'C' }, USER_B),
  );
  assert.equal(r.status, 403, 'college admin cannot create colleges');
});

test('super admin create (draft default, slug), dedupe 409, publish cycle', async () => {
  let r = await call(
    baseUrl,
    '/api/discovery-admin/colleges',
    reqJson('POST', { name: 'Zeta Institute', type: 'private', state: 'Test State', city: 'Test City' }, USER_A),
  );
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'draft');
  assert.equal(r.body.slug, 'zeta-institute-test-city');
  assert.equal(r.body.verification_label, 'pending_verification');
  const zetaId = r.body.id as string;

  r = await call(
    baseUrl,
    '/api/discovery-admin/colleges',
    reqJson('POST', { name: 'zeta institute', type: 'private', state: 'Test State', city: 'test city' }, USER_A),
  );
  assert.equal(r.status, 409, 'name+city dedupe');

  r = await call(baseUrl, '/api/colleges/zeta-institute-test-city');
  assert.equal(r.status, 404, 'draft not public');
  r = await call(baseUrl, `/api/discovery-admin/colleges/${zetaId}/publish`, reqJson('POST', {}, USER_A));
  assert.equal(r.body.status, 'published');
  r = await call(baseUrl, '/api/colleges/zeta-institute-test-city');
  assert.equal(r.status, 200);
  r = await call(baseUrl, `/api/discovery-admin/colleges/${zetaId}/archive`, reqJson('POST', {}, USER_A));
  assert.equal(r.body.status, 'archived');
  r = await call(baseUrl, '/api/colleges/zeta-institute-test-city');
  assert.equal(r.status, 404);
});

// ---------------------------------------------------------------------------
// Section CRUD + uploads
// ---------------------------------------------------------------------------

test('section CRUD whitelist, ownership check, admissions upsert', async () => {
  let r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/facilities`,
    reqJson('POST', { name: 'Gym', facility_type: 'gym', is_available: true, hack: 'drop' }, USER_B),
  );
  assert.equal(r.status, 201);
  assert.ok(!('hack' in r.body));
  const gymId = r.body.id as string;

  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/facilities/${gymId}`,
    reqJson('PATCH', { capacity: '200' }, USER_B),
  );
  assert.equal(r.body.capacity, '200');

  // Item belongs to COLLEGE_ID, not COLLEGE2_ID — even super admin gets 404.
  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE2_ID}/facilities/${gymId}`,
    reqJson('PATCH', { capacity: '1' }, USER_A),
  );
  assert.equal(r.status, 404);

  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/images`,
    reqJson('POST', { category: 'not_a_category' }, USER_B),
  );
  assert.equal(r.status, 400, 'gallery category enum enforced');

  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/admissions`,
    reqJson('POST', { opening_date: '2026-05-01', required_documents: ['Photo'] }, USER_B),
  );
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.documents_required, ['Photo'], 'required_documents alias maps');
  const admissionId = r.body.id as string;
  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/admissions`,
    reqJson('POST', { closing_date: '2026-06-30' }, USER_B),
  );
  assert.equal(r.body.id, admissionId, 'admissions upserts one row per college');
  assert.equal(r.body.closing_date, '2026-06-30');

  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/facilities/${gymId}`,
    reqJson('DELETE', undefined, USER_B),
  );
  assert.equal(r.body.ok, true);
});

test('image upload: honest 503 without storage, mime/size validation', async () => {
  let r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/images/request-upload`,
    reqJson('POST', { file_name: 'a.gif', mime_type: 'image/gif', file_size: 100, category: 'library' }, USER_B),
  );
  assert.equal(r.status, 400);
  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/images/request-upload`,
    reqJson('POST', { file_name: 'a.jpg', mime_type: 'image/jpeg', file_size: 11 * 1024 * 1024, category: 'library' }, USER_B),
  );
  assert.equal(r.status, 400, 'over 10 MB rejected');
  // Fake has no storage: bucket missing must be an honest 503, never a fake URL.
  r = await call(
    baseUrl,
    `/api/discovery-admin/colleges/${COLLEGE_ID}/images/request-upload`,
    reqJson('POST', { file_name: 'a.jpg', mime_type: 'image/jpeg', file_size: 1000, category: 'library' }, USER_B),
  );
  assert.equal(r.status, 503);
  assert.match(r.body.error, /college-images/);
});

test('review photos: author-only upload, confirm creates pending photo', async () => {
  let r = await call(
    baseUrl,
    `/api/reviews/${REVIEW_ID}/photos/request-upload`,
    reqJson('POST', { file_name: 'a.jpg', mime_type: 'image/jpeg', file_size: 1000 }, USER_C),
  );
  assert.equal(r.status, 403, 'only the author');
  r = await call(
    baseUrl,
    `/api/reviews/${REVIEW_ID}/photos/request-upload`,
    reqJson('POST', { file_name: 'a.jpg', mime_type: 'image/jpeg', file_size: 1000 }, USER_B),
  );
  assert.equal(r.status, 503, 'no storage in fake -> honest 503');

  r = await call(
    baseUrl,
    `/api/reviews/${REVIEW_ID}/photos/confirm`,
    reqJson('POST', { storage_path: `reviews/${USER_C}/${REVIEW_ID}/x.jpg` }, USER_B),
  );
  assert.equal(r.status, 400, 'path must belong to caller + review');

  r = await call(
    baseUrl,
    `/api/reviews/${REVIEW_ID}/photos/confirm`,
    reqJson('POST', { storage_path: `reviews/${USER_B}/${REVIEW_ID}/x.jpg`, caption: 'Campus' }, USER_B),
  );
  assert.equal(r.status, 201);
  assert.equal(r.body.moderation_status, 'pending');
});

// ---------------------------------------------------------------------------
// Drafts, data sources, import
// ---------------------------------------------------------------------------

test('draft publish creates college + sections; other admins locked out', async () => {
  let r = await call(
    baseUrl,
    '/api/discovery-admin/drafts',
    reqJson('POST', {
      title: 'Eta draft',
      current_step: 3,
      form_data: {
        college: { name: 'Eta College', type: 'autonomous', state: 'Test State', city: 'Eta City' },
        sections: {
          fees: [{ academic_year: '2026-27', tuition_fee: 60000, verification_status: 'college_reported' }],
          facilities: [{ name: 'Pool', facility_type: 'swimming_pool' }],
        },
      },
    }, USER_A),
  );
  assert.equal(r.status, 201);
  const draftId = r.body.id as string;

  r = await call(baseUrl, `/api/discovery-admin/drafts/${draftId}`, reqGet(USER_B));
  assert.equal(r.status, 403, 'draft belongs to its creator');

  r = await call(baseUrl, `/api/discovery-admin/drafts/${draftId}/publish`, reqJson('POST', {}, USER_A));
  assert.equal(r.status, 200);
  assert.equal(r.body.college.name, 'Eta College');
  assert.equal(r.body.college.status, 'published');
  assert.equal(r.body.draft.status, 'published');
  assert.equal(r.body.sections.fees, 1);
  assert.equal(r.body.sections.facilities, 1);

  r = await call(baseUrl, '/api/colleges/eta-college-eta-city');
  assert.equal(r.status, 200);
  assert.equal(r.body.college_fees.length, 1);
});

test('data sources: read for admins, write super-only, duplicate 409', async () => {
  let r = await call(baseUrl, '/api/discovery-admin/data-sources', reqGet(USER_B));
  assert.equal(r.status, 200);
  assert.ok(r.body.data.some((s: { name: string }) => s.name === 'AISHE'));
  r = await call(
    baseUrl,
    '/api/discovery-admin/data-sources',
    reqJson('POST', { name: 'UGC', import_method: 'dataset_import' }, USER_B),
  );
  assert.equal(r.status, 403);
  r = await call(
    baseUrl,
    '/api/discovery-admin/data-sources',
    reqJson('POST', { name: 'aishe' }, USER_A),
  );
  assert.equal(r.status, 409);
});

test('import preview validates + dedupes; commit creates pending_review, never overwrites', async () => {
  const rows = [
    { name: 'Theta Institute', city: 'Theta City', state: 'Test State', type: 'Govt', stream: 'Engineering, Management', ugc: 'yes' },
    { name: 'Alpha Institute', city: 'Test City', state: 'Test State', type: 'government' }, // existing
    { name: 'Theta Institute', city: 'theta city', state: 'Test State', type: 'private' }, // in-file dup
    { name: 'No City College', state: 'Test State' }, // invalid
    { name: 'Bad Type College', city: 'X', state: 'Test State', type: ' Hogwarts ' }, // invalid type
  ];
  let r = await call(
    baseUrl,
    '/api/discovery-admin/import/preview',
    reqJson('POST', { source_name: 'AISHE', academic_year: '2026-27', rows }, USER_B),
  );
  assert.equal(r.status, 403, 'import is super-only');

  r = await call(
    baseUrl,
    '/api/discovery-admin/import/preview',
    reqJson('POST', { source_name: 'AISHE', academic_year: '2026-27', rows }, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 5);
  assert.equal(r.body.valid, 1);
  assert.equal(r.body.duplicates, 2);
  assert.equal(r.body.invalid, 2);
  assert.equal(r.body.rows[0].normalized.type, 'government', 'type alias mapped');
  assert.deepEqual(r.body.rows[0].normalized.stream, ['Engineering', 'Management']);
  assert.equal(r.body.rows[0].normalized.ugc_recognized, true);

  r = await call(
    baseUrl,
    '/api/discovery-admin/import/commit',
    reqJson('POST', { source_name: 'AISHE', academic_year: '2026-27', mode: 'create_only', rows }, USER_A),
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.imported, 1);
  assert.equal(r.body.duplicates, 2);
  assert.ok(r.body.log_id, 'sync log written');

  const theta = (fake.store.colleges ?? []).find((c) => c.name === 'Theta Institute');
  assert.ok(theta);
  // 016: imports enter the approval queue, never public directly.
  assert.equal(theta.status, 'pending_review', 'imports land pending_review');
  assert.equal(theta.intake_channel, 'admin_import');
  assert.equal(theta.submitted_by, USER_A);
  assert.equal(theta.verification_label, 'pending_verification');
  assert.equal(theta.source_name, 'AISHE');

  // Re-commit: everything is a duplicate now, nothing overwritten/duplicated.
  r = await call(
    baseUrl,
    '/api/discovery-admin/import/commit',
    reqJson('POST', { source_name: 'AISHE', rows }, USER_A),
  );
  assert.equal(r.body.imported, 0);
  assert.equal((fake.store.colleges ?? []).filter((c) => c.name === 'Theta Institute').length, 1);

  r = await call(baseUrl, '/api/discovery-admin/sync-logs', reqGet(USER_A));
  assert.equal(r.status, 200);
  assert.ok(r.body.total >= 2);
  assert.equal(r.body.data[0].source_name, 'AISHE');
});

test('pure import helpers: slugify + missing-type warning', () => {
  assert.equal(slugify('St. Xavier’s College, Mumbai!'), 'st-xavier-s-college-mumbai');
  const result = validateImportRows([{ name: 'A', city: 'B', state: 'C' }], []);
  assert.equal(result.valid, 1);
  assert.equal(result.rows[0].normalized?.type, 'private');
  assert.ok(result.rows[0].warnings.some((w) => w.includes('type missing')));
});
