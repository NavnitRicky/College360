# College360 — Backend API (Phases 1–2)

Node.js + Express + TypeScript REST API for College360, a college discovery and
admission platform for India. Data lives in Supabase (Postgres); this service
only reads/writes through the Supabase service-role client. See
`../CONTRACT.md` for the shared table names and API contract.

## Requirements

- Node.js >= 20
- A Supabase project with the Phase 1 + Phase 2 migrations applied (see `../supabase/`)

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
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Razorpay keys (Phase 2 payments; unused in Phase 1) |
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
  Fetching messages does not mark them read (`read_at` is left for a later
  pass), so `unread_count` only drops when messages are read through a
  future read-marking endpoint.
- Phase 2 tests run against an in-memory fake Supabase
  (`tests/fake-supabase.ts`, installed via `setSupabaseClientForTests()`)
  because the VM has no real Supabase project: a token
  `fake-token-<userId>` verifies as that user, and the fake enforces the
  unique constraints the routes rely on for 409s. `tests/api.test.ts`
  still covers the no-Supabase behaviour (503s, 401s, 400s).
