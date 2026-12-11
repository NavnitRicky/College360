# College360 — Backend API (Phases 1–6 + Audit & Redesign)

Node.js + Express + TypeScript REST API for College360, a college discovery and
admission platform for India. Data lives in Supabase (Postgres); this service
only reads/writes through the Supabase service-role client. See
`../CONTRACT.md` for the shared table names and API contract.

## Requirements

- Node.js >= 20
- A Supabase project with the Phase 1 + Phase 2 migrations applied (see `../supabase/`),
  plus migrations `011_audit_redesign.sql` and `012_rls_audit_redesign.sql`
  (run in order after 001–010) and a **public** Storage bucket named
  `profile-photos` (see *Profile photos* below)

## Setup

```bash
npm install
cp .env.example .env   # then fill in your own values — never commit .env
```

`.env` variables:

| Variable | Description |
| --- | --- |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role key (server only, never expose to the frontend) |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Razorpay keys (Phase 3 payments) |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook secret (Phase 3; Dashboard → Settings → Webhooks) |
| `SUPER_ADMIN_EMAILS` | Comma-separated super-admin emails (Phases 4–5 cutoffs + /api/admin) |
| `GROQ_API_KEY` | Groq API key, free tier (Phase 6 AI; leave empty and AI reports not configured) |
| `DAILY_API_KEY` | Video provider key (Phase 3, future — no code reads it yet) |
| `PORT` | API port, default `8080` |
| `ALLOWED_ORIGINS` | Comma-separated CORS allowlist, default `http://localhost:5173` |

## Run

```bash
npm run dev    # tsx watch src/server.ts
npm run build  # tsc → dist/
npm start      # node dist/server.js
npm test       # node:test, boots the app with no Supabase env
```

Without `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`, the server still boots:
`GET /api/health` returns 200, data endpoints return
`503 { "error": "Service not configured" }`.

## API

Base: `http://localhost:8080/api`. Errors are always `{ "error": "message" }`.

### Public

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | `{ ok: true }` |
| `GET /api/colleges?q&state&city&type&course&min_fee&max_fee&nirf&naac&hostel&exam&sort&page&limit` | List colleges. `sort`: `relevance` \| `fees_asc` \| `fees_desc` \| `rank` \| `popularity` \| `recent`. Returns `{ data, total, page, totalPages }` |
| `GET /api/colleges/:slug` | Full college + `courses`, `fees`, `placements`, `recruiters`, `reviews` (each with `helpful_count`) + `averages` from real reviews only, null when no reviews (404 if missing) |
| `GET /api/colleges/:slug/reviews?page&limit` | Paginated reviews with author public profile, `helpful_count`, and `averages` (overall + 9 category ratings, null when unrated) |
| `GET /api/courses?q&category` | List courses → `{ data, total, page, totalPages }` |
| `GET /api/courses/:id` | Course detail incl. specializations |
| `GET /api/exams` | List entrance exams |
| `GET /api/exams/:slug` | Exam detail + `dates` (`exam_dates`) |
| `GET /api/scholarships?q&category` | List scholarships |
| `GET /api/scholarships/:id` | Scholarship detail |
| `GET /api/compare?ids=a,b,c` | Side-by-side data for 2–5 colleges (400 otherwise) |
| `GET /api/students?q&college_id&course&branch&year&graduation_year&page&limit` | Public student directory (public profiles only; public fields only, never email/phone) |
| `GET /api/students/:userId` | Public profile + `alumni` row if any (404 if neither exists; private student profiles hidden) |
| `GET /api/posts?college_id&course_tag&sort=latest\|trending&page&limit` | Public feed; each post has `author`, `like_count`, `comment_count`, plus `liked_by_me` / `bookmarked_by_me` when a valid Bearer token is supplied. Trending score = likes + comments |
| `GET /api/posts/:id/comments?page&limit` | Top-level comments with nested `replies`, each with `author` |

### Auth-required (Bearer Supabase JWT)

| Endpoint | Description |
| --- | --- |
| `GET /api/saved` | The user's saved colleges |
| `POST /api/saved` `{ college_id }` | Save a college (201; 409 if already saved) |
| `DELETE /api/saved/:collegeId` | Remove a saved college |
| `GET /api/comparisons` | The user's saved comparisons |
| `POST /api/comparisons` `{ name, college_ids }` | Save a comparison (2–5 colleges) |
| `DELETE /api/comparisons/:id` | Delete a saved comparison |
| `GET /api/profile/me` | The caller's student profile (404 if none) |
| `PUT /api/profile/me` | Create/update the caller's profile (`full_name` required; `college_id` must exist; unmentioned fields keep their value on update) |
| `POST /api/verification` `{ college_id?, document_url? }` | Request enrolment verification (201; 409 if one is already pending) |
| `GET /api/verification/me` | Latest verification request, or `{ status: 'none' }` |
| `GET /api/connections?status=pending\|accepted\|blocked` | Pending → `{ incoming, outgoing }`; accepted/blocked → `{ data }`, each with the other party's public profile |
| `POST /api/connections` `{ addressee_id }` | Request a connection (400 self, 404 unknown target, 409 if a row already exists either way) |
| `POST /api/connections/:id/accept` | Addressee only, pending → accepted |
| `POST /api/connections/:id/reject` | Addressee only, pending → rejected |
| `POST /api/connections/:id/block` | Either participant, any non-blocked status → blocked |
| `POST /api/connections/:id/unblock` | Either participant, blocked → accepted |
| `GET /api/conversations` | The caller's conversations with other participant profile, `last_message`, `unread_count` |
| `POST /api/conversations` `{ user_id }` | 1:1 conversation (400 self; 403 unless accepted connection / if blocked); returns the existing one if present |
| `GET /api/conversations/:id/messages?page&limit` | Messages oldest-first (404 if not a participant) |
| `POST /api/conversations/:id/messages` `{ body }` | Send a message (404 if not a participant; 403 if blocked) |
| `POST /api/posts` `{ body, college_id?, course_tag?, media_url? }` | Create a post (201) |
| `DELETE /api/posts/:id` | Delete own post (403 otherwise) |
| `POST /api/posts/:id/like` | Like (201; 409 if already liked) |
| `DELETE /api/posts/:id/like` | Unlike (404 if not liked) |
| `POST /api/posts/:id/bookmark` | Bookmark (201; 409 if already bookmarked) |
| `DELETE /api/posts/:id/bookmark` | Remove bookmark (404 if not bookmarked) |
| `POST /api/posts/:id/comments` `{ body, parent_comment_id? }` | Comment / reply (parent must belong to the same post) |
| `POST /api/posts/:id/report` `{ reason }` | Report a post |
| `POST /api/reports` `{ target_type: 'post'\|'user'\|'comment', target_id, reason }` | General moderation report (target must exist). Implemented in `src/routes/posts.ts` (`reportsRouter`), mounted at `/api/reports` |
| `POST /api/colleges/:slug/reviews` | Review a college (201; 409 if already reviewed; `rating` 1–5 + optional category ratings 1–5) |
| `POST /api/reviews/:id/helpful` | Toggle helpful vote → `{ helpful_count, voted }` |
| `POST /api/reviews/:id/report` `{ reason }` | Report a review |
| `DELETE /api/reviews/:id` | Delete own review (403 otherwise) |

## Notes

- Auth verifies the JWT server-side via `supabase.auth.getUser(token)`; a
  missing token is 401, an invalid/expired token is 401, and a token that
  cannot be verified because Supabase is unconfigured is 503.
- Rate limit: 100 requests / 15 min per IP on `/api/`.
- Security: helmet, CORS allowlist, 100kb JSON body limit, Zod validation of
  all query params and bodies, error handler that never leaks internals in
  production. Never log secrets; never trust client input.
- `popularity` sort has no metric in the Phase 1 schema, so it currently
  orders by most-recently-updated as an honest deterministic proxy.
- Demo/seed data: numeric values in the seed carry
  `verification_status='demo'`; the frontend must show a "Demo data — not
  verified" badge wherever they appear. This API never presents demo numbers
  as verified.
- Phase 2 notes: review `averages` are computed from real review rows only
  (overall + each category rating present; `null` when no rows rate it).
  The feed's trending sort scores a post as `like_count + comment_count`.
- Phase 6 fixed message read-marking: `POST /api/conversations/:id/read`
  sets `read_at` for the other participant's unread messages, and the
  Messages page calls it after loading/sending, so `unread_count` drops.

### Phases 3–6

| Endpoint | Description |
| --- | --- |
| `GET /api/mentors?q&college&branch&year&sort` | Public mentor directory (public fields only) |
| `GET /api/mentors/:userId` | Mentor profile + availability + reviews |
| `PUT /api/mentors/me` | Become/update mentor (auth) |
| `GET /api/mentors/me/availability`, `PUT /api/mentors/me/availability` | Weekly slots (auth, mentor only) |
| `POST /api/mentors/:userId/book` | Book a session (overlap → 409, self-book 400) |
| `GET /api/mentors/me/earnings` | Paid earnings for completed sessions (auth, mentor only) |
| `GET /api/sessions`, `GET /api/sessions/:id` | My bookings (student + mentor views) |
| `POST /api/sessions/:id/accept` | Mentor accepts (402 if a paid session is unpaid) |
| `POST /api/sessions/:id/reject` / `cancel` / `complete` / `review` | Session lifecycle + rating |
| `POST /api/payments/create-order` `{ purpose, purpose_id }` | Server-priced Razorpay order (mentoring_session; free → 400) |
| `POST /api/payments/verify` | HMAC + live captured check, idempotent |
| `POST /api/payments/webhook` | Razorpay webhook (signature-protected, raw body) |
| `GET /api/payments/me` | Own payments |
| `GET /api/admission-info?college_id` | Public admission info for a college |
| `GET /api/applications`, `POST /api/applications` | My applications / create draft |
| `GET /api/applications/:id`, `PUT /api/applications/:id`, `DELETE /api/applications/:id` | Detail / edit / delete (draft only) |
| `POST /api/applications/:id/submit` | Submit (fee > 0 → payment_pending) |
| `POST /api/applications/:id/create-payment-order`, `POST /api/applications/:id/verify-payment` | Application-fee Razorpay flow |
| `POST /api/applications/:id/withdraw` | Withdraw an application |
| `GET /api/applications/:id/documents`, `POST .../documents/request-upload`, `POST .../documents/confirm` | Document upload via signed Storage URLs (bucket `application-documents`, pdf/jpg/png ≤ 10 MB) |
| `GET /api/applications/:id/history` | Status timeline |
| `GET /api/counselling`, `POST /api/counselling` | Counselling records (upsert by user+exam+year) |
| `GET /api/counselling/:id`, `PUT /api/counselling/:id` | Record detail / round + allotment updates |
| `GET /api/counselling/:id/preferences`, `POST ...`, `PUT ...` (reorder), `DELETE .../preferences/:prefId` | Preference list management |
| `GET /api/cutoffs?college_id&course_id&exam&year` | Public cutoffs (with verification status + source) |
| `POST /api/cutoffs`, `DELETE /api/cutoffs/:id` | Super admin only (SUPER_ADMIN_EMAILS) |
| `GET /api/college-admin/:collegeId/overview` | College-admin overview (own college only) |
| `PUT /api/college-admin/:collegeId/profile` | Update own college profile (whitelisted fields) |
| `GET /api/college-admin/:collegeId/courses`, `POST ...`, `PUT .../courses/:id`, `DELETE ...` | Own courses + fees |
| `GET /api/college-admin/:collegeId/applications`, `POST .../applications/:applicationId/status` | Applications + status changes (enforced transitions) |
| `GET /api/college-admin/:collegeId/reviews`, `POST .../reviews/:reviewId/respond` | Own reviews + responses |
| `GET /api/college-admin/:collegeId/events`, `POST ...`, `DELETE .../events/:eventId` | Own events |
| `GET /api/college-admin/:collegeId/analytics` | Real aggregates only |
| `POST /api/college-admin/:collegeId/verify-request` | Request institution verification (409 if pending) |
| `GET /api/admin/overview` | Platform counts (super admin only) |
| `GET /api/admin/users`, `GET /api/admin/colleges` | User + college tables |
| `POST /api/admin/colleges/:collegeId/verify` | Approve/reject institution |
| `GET /api/admin/verifications`, `POST /api/admin/verifications/:id/review` | Student verification queue |
| `GET /api/admin/institution-verifications`, `POST .../:id/review` | Institution verification queue |
| `GET /api/admin/reports`, `POST /api/admin/reports/:id/review` | Reports queue (review/dismiss/delete_content) |
| `GET /api/admin/reviews`, `DELETE /api/admin/reviews/:id` | Review moderation |
| `GET /api/admin/payments`, `POST /api/admin/refunds`, `POST /api/admin/refunds/:id/review` | Payments + refund management |
| `GET /api/admin/audit-logs` | Audit log |
| `GET /api/admin/settings` | `{ superAdminConfigured: boolean }` only |
| `GET /api/ai/status` | `{ configured: boolean }` |
| `POST /api/ai/chat` `{ message, history? }` | Groq-grounded assistant (503 unconfigured, 502 on provider failure) |
| `POST /api/conversations/:id/read` | Mark the other participant's messages read (returns `{ marked }`) |

### Audit + Redesign

| Endpoint | Description |
| --- | --- |
| `PATCH /api/admin/colleges/:id` `{ participating: boolean }` | Super admin only; opts a college in/out of direct applications. All 8 demo colleges start non-participating (`colleges.participating`, migration 011, default `false`) |
| `POST /api/applications` · `POST /api/applications/:id/submit` · `POST /api/applications/:id/create-payment-order` | Now return **400** when the college is not participating: "This college is not accepting direct applications through College360 yet. Please apply through the college's official admission portal instead." Non-participating colleges link out via `admission_information.application_url` (returned by `GET /api/admission-info`) |
| `GET /api/notifications?page&limit&unread_only` | Own notifications, newest first → `{ data, total, page, totalPages, unread_count }` |
| `POST /api/notifications/:id/read` | Mark one of my notifications read (404 when not mine) |
| `POST /api/notifications/read-all` | Mark all my unread notifications read → `{ marked }` |
| `POST /api/students/:userId/follow` | Follow (201; 400 self-follow, 404 unknown target, 409 already following) |
| `DELETE /api/students/:userId/follow` | Unfollow (404 when not following) |
| `GET /api/students/:userId/followers` · `GET /api/students/:userId/following` | Public paginated public profiles |
| `GET /api/students/:userId/follow-status` | Auth → `{ following, followers_count, following_count }` |
| `GET /api/events?event_type&college_id&from&page&limit` | Public events, sorted by `event_date` ascending, each with `registration_count` |
| `GET /api/events/:id` | Public event detail + `registration_count` (+ `registered_by_me` with a valid token) |
| `POST /api/events/:id/register` | Register (201; 404 unknown event, 409 already registered) |
| `DELETE /api/events/:id/register` | Cancel registration (404 when not registered) |
| `GET /api/events/me/registrations` | My registrations with the event attached |
| `GET /api/roommates?college_id&max_budget&status&page&limit` | Public listings; `status` defaults to `open`; `max_budget` keeps listings whose `budget_min` is null or ≤ the budget |
| `GET /api/roommates/:id` | Public listing detail |
| `POST /api/roommates` | Create (auth; Zod; `budget_max >= budget_min`) |
| `PUT /api/roommates/:id` · `DELETE /api/roommates/:id` | Owner only (403 otherwise) |
| `POST /api/roommates/:id/close` | Owner only; open → closed (400 when already closed) |
| `GET /api/posts?post_type=discussion\|project\|question\|announcement` | Feed filter (existing `college_id` / `course_tag` filters preserved; college/course communities are served by these filters — no new tables) |
| `POST /api/posts` | Now accepts optional `post_type` (default `discussion`) |
| `POST /api/profile/me/photo/request-upload` `{ fileName, mimeType, size }` | Signed upload URL for the public `profile-photos` bucket, path `<userId>/<uuid>.<ext>`, 1-hour expiry; JPEG/PNG/WebP only, ≤ 5 MB; 503 with a clear message when the bucket is missing |
| `POST /api/profile/me/photo/confirm` `{ path }` | Validates the path starts with the caller's userId; updates `avatar_url` on `student_profiles` AND `alumni_profiles` when present (404 when the caller has no profile) |

Notifications are written by the backend only (`src/lib/notifications.ts`
`notify()` — service-role insert, never throws); they fire on connection
accept, new messages, session booking create/accept/reject/cancel/complete,
application status changes (applicant + college-admin changes), student and
institution verification decisions, refund decisions, and report reviews.
There is no client-facing create endpoint — users cannot notify anyone
directly.

### Profile photos — Storage bucket setup

Profile photos live in a **public** Supabase Storage bucket named
`profile-photos` (public because profile photos are meant to be visible).
The user creates it in the dashboard — the backend cannot create buckets:

1. Supabase dashboard → **Storage → New bucket**
2. Name: `profile-photos`
3. Toggle **Public bucket** ON → Create bucket
4. After creating it, uncomment and run the conditional `DO` block at the
   end of `supabase/migrations/012_rls_audit_redesign.sql` — it creates
   the `storage.objects` policies (public read; upload/update/delete only
   of your own `<userId>/...` files) only if the bucket exists, so it
   never fails. Without the bucket, photo upload endpoints answer 503
   honestly; without the policies, direct Storage access is locked down
   while the backend-issued signed URLs still work.

No new environment variables were needed for the Audit + Redesign work
(the bucket name is a constant, not a secret); `.env.example` is unchanged.
- Phase 2 tests run against an in-memory fake Supabase
  (`tests/fake-supabase.ts`, installed via `setSupabaseClientForTests()`)
  because the VM has no real Supabase project: a token
  `fake-token-<userId>` verifies as that user, and the fake enforces the
  unique constraints the routes rely on for 409s. `tests/api.test.ts`
  still covers the no-Supabase behaviour (503s, 401s, 400s).
