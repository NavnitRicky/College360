# College360 — Backend API (Phase 1)

Node.js + Express + TypeScript REST API for College360, a college discovery and
admission platform for India. Data lives in Supabase (Postgres); this service
only reads/writes through the Supabase service-role client. See
`../CONTRACT.md` for the shared table names and API contract.

## Requirements

- Node.js >= 20
- A Supabase project with the Phase 1 migrations applied (see `../supabase/`)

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
| `GET /api/colleges/:slug` | Full college + `courses`, `fees`, `placements`, `recruiters`, `reviews` (404 if missing) |
| `GET /api/courses?q&category` | List courses → `{ data, total, page, totalPages }` |
| `GET /api/courses/:id` | Course detail incl. specializations |
| `GET /api/exams` | List entrance exams |
| `GET /api/exams/:slug` | Exam detail + `dates` (`exam_dates`) |
| `GET /api/scholarships?q&category` | List scholarships |
| `GET /api/scholarships/:id` | Scholarship detail |
| `GET /api/compare?ids=a,b,c` | Side-by-side data for 2–5 colleges (400 otherwise) |

### Auth-required (Bearer Supabase JWT)

| Endpoint | Description |
| --- | --- |
| `GET /api/saved` | The user's saved colleges |
| `POST /api/saved` `{ college_id }` | Save a college (201; 409 if already saved) |
| `DELETE /api/saved/:collegeId` | Remove a saved college |
| `GET /api/comparisons` | The user's saved comparisons |
| `POST /api/comparisons` `{ name, college_ids }` | Save a comparison (2–5 colleges) |
| `DELETE /api/comparisons/:id` | Delete a saved comparison |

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
