# College360 — College Discovery, Student Networking & Admission Platform

A full-stack platform for the Indian education ecosystem: discover colleges,
compare them honestly, explore courses, entrance exams and scholarships, and
track admissions — all in one place.

**Phase 1 status:** public discovery site + auth + student dashboard + backend
API are built and verified locally (see *Verification* below). **Phase 2
status:** student networking is built — student directory + public
student/alumni profiles, connection requests (accept / reject / block /
unblock), 1:1 messaging, community feed (posts, comments with replies,
likes, bookmarks, reports), enrolment verification requests, and real
college reviews with per-category ratings, helpful votes and reports
(`supabase/migrations/003_networking.sql` + `004_rls_networking.sql`,
backend routes `students`, `profile`, `verification`, `connections`,
`conversations`, `posts`, `reports`, `reviews`; frontend pages `/network`,
`/network/:userId`, `/connections`, `/messages`, `/community`,
`/profile/edit`, plus the rewired Reviews tab on college detail pages).
**Phases 3–6 status (built 2026-12-11, verified locally):** mentoring with
Razorpay payments (`005`+`006`), multi-college applications + counselling +
cutoffs + scholarship tools (`007`+`008`), college-admin and super-admin
dashboards (`009`+`010`), and a Groq-grounded AI assistant (no new SQL).
Run the migrations in order 001–010 in the Supabase SQL Editor (005 must run
before 007 and 009). The user must also create the private Storage bucket
`application-documents` and set `SUPER_ADMIN_EMAILS`, `RAZORPAY_WEBHOOK_SECRET`
and `GROQ_API_KEY` — see `backend/.env.example`.

## Architecture

```
College360/
├── frontend/    Vite + React 18 + TypeScript + Tailwind CSS + React Router
│                + TanStack Query + React Hook Form + Zod + Lucide + Framer Motion
├── backend/     Node.js + Express + TypeScript REST API (port 8080)
├── supabase/    PostgreSQL migrations + RLS policies + demo seed data
└── CONTRACT.md  Shared contract: schema, API shapes, design tokens
```

- **Database:** Supabase Postgres. 18 tables (colleges, universities, courses,
  course_fees, placement_reports, entrance_exams, scholarships, reviews,
  saved_colleges, saved_comparisons, …). Row Level Security: public read on
  published catalogue data, owner-only access to saved items, service-role
  only for writes.
- **Auth:** Supabase Auth (email/password) with role selection on register:
  student / current student / alumni / parent.
- **Payments:** Razorpay is implemented (Phase 3): server-side order creation
  from server-computed prices, HMAC-SHA256 verification + live payment fetch,
  webhook handling, duplicate prevention. Test keys in `backend/.env`
  (`RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET`);
  register `https://<backend>/api/payments/webhook` in the Razorpay dashboard.
  Video calling is NOT connected — mentoring sessions use the mentor's
  external meeting link; the AI assistant needs `GROQ_API_KEY` (free tier)
  or it reports "not configured" honestly.

## Honest data policy

**No fake college information is presented as real.** The seed data contains
8 well-known colleges with stable public facts only (name, city, state, type,
established year, affiliation). Every numeric value in the seed (fees,
packages, NIRF ranks) is a **sample** stored with
`verification_status = 'demo'`, and the UI shows a visible
**"Demo data — not verified"** badge wherever demo figures appear.
Verified data must come from official sources (UGC / AICTE / NAAC / NIRF /
official college sites) through the admin verification workflow (later phase)
before it is shown as verified.

## Setup

### 1. Create a Supabase project

1. Go to https://supabase.com/dashboard → **New project**.
2. Note the **Project URL** and the **service_role key**
   (Settings → API → *View legacy API keys* → `service_role`).
   The service_role key is server-only — never put it in the frontend.
3. In the Supabase dashboard → **SQL Editor**, run in this order:
   - `supabase/migrations/001_core.sql` (tables, indexes, triggers)
   - `supabase/migrations/002_rls.sql` (Row Level Security policies)
   - `supabase/migrations/003_networking.sql` (Phase 2 networking tables + review category ratings)
   - `supabase/migrations/004_rls_networking.sql` (Phase 2 RLS policies)
   - `supabase/seed.sql` (demo data — clearly labelled, see above)
4. Enable **Email** auth in Supabase → Authentication → Providers
   (email provider is on by default).

### 2. Backend

```bash
cd backend
cp .env.example .env   # then fill in your values — never commit .env
npm ci
npm run dev            # http://localhost:8080
```

`.env` values:

```
SUPABASE_URL=https://<your-project-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<your service_role key>
RAZORPAY_KEY_ID=<test key, Phase 2+>
RAZORPAY_KEY_SECRET=<test secret, Phase 2+>
PORT=8080
ALLOWED_ORIGINS=http://localhost:5173
```

### 3. Frontend

```bash
cd frontend
cp .env.example .env   # then fill in your values
npm ci
npm run dev            # http://localhost:5173
```

`.env` values:

```
VITE_API_URL=http://localhost:8080
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your anon/public key>
```

## API (backend)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/api/health` | — | `{ ok: true }` |
| GET | `/api/colleges?q&state&city&type&course&min_fee&max_fee&nirf&naac&hostel&exam&sort&page&limit` | — | Search / filter / sort / paginate colleges |
| GET | `/api/colleges/:slug` | — | Full college detail (courses, fees, placements, recruiters, reviews) |
| GET | `/api/courses?q&category` | — | Course catalogue |
| GET | `/api/courses/:id` | — | Course detail + specializations |
| GET | `/api/exams` · `/api/exams/:slug` | — | Entrance exams + dates |
| GET | `/api/scholarships?q&category` | — | Scholarships |
| GET | `/api/scholarships/:id` | — | Scholarship detail |
| GET | `/api/compare?ids=a,b` (2–5) | — | Side-by-side college data |
| GET/POST/DELETE | `/api/saved` | Bearer JWT | Saved colleges |
| GET/POST/DELETE | `/api/comparisons` | Bearer JWT | Saved comparisons |
| GET | `/api/students?q&college_id&course&branch&year&graduation_year&page&limit` | — | Public student directory |
| GET | `/api/students/:userId` | — | Public student (+ alumni) profile |
| GET/PUT | `/api/profile/me` | Bearer JWT | Own student profile |
| POST/GET | `/api/verification` · `/api/verification/me` | Bearer JWT | Enrolment verification request + status |
| GET/POST | `/api/connections?status=pending\|accepted\|blocked` | Bearer JWT | Connection requests |
| POST | `/api/connections/:id/accept\|reject\|block\|unblock` | Bearer JWT | Respond to a connection |
| GET/POST | `/api/conversations` | Bearer JWT | 1:1 conversations (accepted connection required) |
| GET/POST | `/api/conversations/:id/messages` | Bearer JWT | Messages in a conversation |
| GET/POST/DELETE | `/api/posts` (+ `/:id/like`, `/:id/bookmark`, `/:id/comments`, `/:id/report`) | optional / Bearer JWT | Community feed |
| POST | `/api/reports` | Bearer JWT | General moderation report (post / user / comment) |
| GET/POST | `/api/colleges/:slug/reviews` | — / Bearer JWT | College reviews + averages (real rows only) |
| POST/DELETE | `/api/reviews/:id/helpful` · `/api/reviews/:id/report` · `/api/reviews/:id` | Bearer JWT | Helpful toggle, report, delete own review |

Without Supabase env configured, data endpoints answer
`503 { "error": "Service not configured" }`; `/api/health` still answers 200.

## Verification (done in the VM, 2026-12-11)

- Backend: `npm run build` (tsc, zero errors); `npm test` **123/123 pass**
  (API behaviour, networking, mentoring + Razorpay, admissions, admin,
  AI, read-marking, and audit/redesign suites — all against an in-memory
  fake Supabase). Live boot: `/api/health` → 200, `/api/colleges` → 503
  (no env, expected), `/api/compare` with 1 id → 400, `/api/saved`
  without token → 401.
- Frontend: `npm run build` passes (one chunk-size warning: the main
  chunk is ~870 kB — the new pages are lazy-loaded, but the core bundle
  is still large; further code-splitting is a known optimisation).
  Served via `vite preview` against the real backend (no env) and checked
  with headless Chromium: **32 routes × 1440px and 390px = 64 checks,
  0 console errors, 0 horizontal overflow**, plus 22 interaction checks
  (validation states, menus, retry buttons, honest not-configured states)
  all passing. Migrations 001–012 and Razorpay/Groq/email flows are still
  **not proven live** — they need the user's Supabase project + keys.
- Audit + Redesign (2026-12-11): full codebase audit — see
  `~/workspace/College360-audit-report-2026-12-11.md` (33 findings: 0
  Critical, 4 High, 17 Medium, 12 Low). All 4 High findings are fixed in
  code: password reset flow, email-verification UX, mentor sign-up now
  requires verification, and the remaining "not proven live" risk is
  documented, not hidden. Premium redesign applied to every page; new
  features: notifications, follow/unfollow, public events, roommate
  discovery, profile-photo uploads, participating-college gating for
  direct applications. Migrations 011–012 run after 001–010.
- Integration fixes applied during verification: backend now flattens
  embedded Supabase relations into the frontend's flat shapes
  (`backend/src/lib/mappers.ts` — course names, fee course names, saved
  colleges); two invisible-on-dark buttons fixed with a `ghostLight`
  button variant; search button made royal blue for contrast on the hero.
- **Not yet proven live** (needs the user's Supabase project): real
  Supabase queries end-to-end, live auth login/register, live saved
  colleges/comparisons, and the SQL migrations run against a real project.

## Deployment notes

- **Frontend:** any static host (Vercel/Netlify). Set `VITE_API_URL` to the
  deployed backend URL and `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`.
- **Backend:** any Node host (Render/Railway/VPS). Set the env vars above;
  `npm ci && npm run build && npm start`. `PORT` comes from env.
- **Database:** the Supabase project from step 1. Run migrations before
  starting the backend. Replace demo seed rows with verified data before
  presenting any figure as real.

## What Phase 1 does NOT include (later phases)

Mentor profiles & session booking (incl. video calling), multi-college
applications & counselling tracker, college admin dashboard, super admin
dashboard, AI assistant / recommendations, Razorpay payments,
notifications, events, alumni/career network.

## College Discovery & Detailed Profile module

Migrations `013_discovery_profile.sql` → `014_rls_discovery_profile.sql`
(run after 012) add the full college profile system: gallery images,
fee breakdowns, placement rows, facilities, faculty, rankings,
accreditations, documents, verification, links, nearby places, import
sync logs, form drafts and review photos. Create a **public** Supabase
Storage bucket named `college-images` (Storage → New bucket → public),
then uncomment and run the guarded storage-policy block at the end of
migration 014. Until the bucket exists, image uploads return an honest
503. Admin: `/admin/colleges/new` (12-step form), `/admin/import`
(CSV/Excel bulk import — authorized AISHE/UGC/AICTE/NAAC/NIRF/Data.gov.in
exports only; these portals offer no assumed public API and are never
scraped). Imported colleges land as drafts pending verification.
