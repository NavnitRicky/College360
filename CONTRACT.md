# College360 — Phase 1 Shared Contract

Working directory: `/home/hatch/workspace/College360`
Repo (EMPTY, do not push): `NavnitRicky/College360`

## Design tokens
- Primary: Deep Navy `#0B1F4B` / Indigo `#1E2A78`
- Secondary: Royal Blue `#2563EB`
- Accent: Violet `#7C3AED`, Cyan `#06B6D4`
- Background: white `#FFFFFF`, very light grey `#F8FAFC`
- Text: dark charcoal `#1E293B` / muted `#64748B`
- Success `#16A34A`, Warning `#D97706`, Error `#DC2626`
- Font: system stack (no Google Fonts runtime dependency). Lucide icons only, NO emoji icons.
- Rounded corners consistent (rounded-xl cards), soft shadows, clean spacing.

## Database schema (table names — all three builders must use these exactly)

All tables: `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`, `created_at timestamptz DEFAULT now()`,
`updated_at timestamptz DEFAULT now()` where relevant. College-data tables also carry:
`verification_status text NOT NULL DEFAULT 'pending_verification' CHECK (verification_status IN
('officially_verified','independently_corroborated','college_reported','student_reported',
'pending_verification','outdated','rejected','demo'))`, `source_url text`, `academic_year text`,
`last_updated timestamptz`.

- `universities` — name (unique), type, state, city, website
- `colleges` — name, slug (unique), university_id FK universities nullable, type
  ('government','private','deemed','autonomous'), state, city, district, address, website,
  email, phone, established_year int, affiliation, nirf_rank int nullable, naac_grade text,
  description text, logo_url, cover_url, hostel_available boolean DEFAULT false,
  + verification fields above
- `college_campuses` — college_id FK colleges, name, address, city, state
- `courses` — name, category ('Engineering','Medical','Management','Computer Science','Commerce',
  'Arts','Science','Law','Design','Agriculture','Pharmacy','Architecture','Education','Diploma',
  'Postgraduate','Doctoral'), degree, duration_years numeric, description, eligibility,
  entrance_exams text[]
- `specializations` — course_id FK courses, name, description
- `college_courses` — college_id FK colleges, course_id FK courses, specialization_id FK
  specializations nullable, fees_annual int nullable, intake int nullable, duration_years numeric,
  eligibility text, + verification fields. Unique(college_id, course_id, specialization_id)
- `course_fees` — college_id FK, course_id FK, tuition_annual int, hostel_annual int,
  mess_annual int, exam_fee int, transport_annual int, other_charges int, academic_year,
  + verification fields
- `placement_reports` — college_id FK, academic_year, placement_percentage numeric,
  highest_package_lpa numeric, average_package_lpa numeric, median_package_lpa numeric,
  + verification fields
- `recruiters` — college_id FK, name, sector
- `entrance_exams` — name, slug (unique), conducting_body, description, eligibility,
  exam_pattern, website, + verification fields
- `exam_dates` — exam_id FK entrance_exams, event_name, event_date date, description
- `scholarships` — name, provider, category, benefits text, eligibility text,
  deadline date nullable, official_link, + verification fields
- `reviews` — college_id FK, user_id uuid nullable, rating int CHECK 1..5, category text,
  title, body, academic_year, + verification fields
- `saved_colleges` — user_id uuid NOT NULL, college_id FK, created_at. Unique(user_id, college_id)
- `saved_comparisons` — user_id uuid NOT NULL, name text, college_ids uuid[] NOT NULL
- `data_sources` — name, url, type
- `data_verification_history` — entity_type, entity_id uuid, status text, verified_by text,
  verified_at timestamptz, notes text
- `audit_logs` — user_id uuid, action text, entity_type text, entity_id uuid, metadata jsonb

RLS: enable RLS on all tables. Public (anon + authenticated) SELECT on colleges, universities,
college_campuses, courses, specializations, college_courses, course_fees, placement_reports,
recruiters, entrance_exams, exam_dates, scholarships, reviews, data_sources.
saved_colleges / saved_comparisons: SELECT/INSERT/DELETE only where auth.uid() = user_id.
Writes to college-data tables: service_role only (no public INSERT/UPDATE/DELETE policies).
audit_logs / data_verification_history: no public access (service_role only).

## Seed data (supabase/seed.sql) — clearly labelled demo
8 colleges, real stable public facts only (name, city, state, type, established year, affiliation).
ALL numeric values (fees, packages, NIRF rank, cutoffs) are SAMPLE values with
verification_status='demo'. The UI MUST show a visible "Demo data — not verified" badge
wherever demo numerics appear. Never present invented numbers as real.

1. Indian Institute of Technology Bombay — Mumbai, Maharashtra — government — 1958 — Institute of National Importance
2. Indian Institute of Technology Delhi — New Delhi, Delhi — government — 1961 — Institute of National Importance
3. National Institute of Technology Tiruchirappalli — Tiruchirappalli, Tamil Nadu — government — 1964 — Institute of National Importance
4. Birla Institute of Technology and Science, Pilani — Pilani, Rajasthan — private — 1964 — Deemed University
5. All India Institute of Medical Sciences, New Delhi — New Delhi, Delhi — government — 1956 — Institute of National Importance
6. Shri Ram College of Commerce — New Delhi, Delhi — government — 1926 — University of Delhi
7. Vellore Institute of Technology — Vellore, Tamil Nadu — private — 1984 — Deemed University
8. Manipal Academy of Higher Education — Manipal, Karnataka — private — 1953 — Deemed University

Also seed: courses (B.Tech Computer Science, B.Tech Electronics, MBBS, BBA, B.Com (Hons), BA Economics,
B.Sc Physics, LLB, B.Pharm, B.Arch), a few college_courses links with demo fees, exams
(JEE Main, JEE Advanced, NEET, CUET, CLAT) as demo, 3–4 scholarships as demo, 2 placement_reports
as demo, a few recruiters.

## Backend API (Express + TypeScript, port 8080)
- GET /api/health → { ok: true }
- GET /api/colleges?q&state&city&type&course&min_fee&max_fee&nirf&naac&hostel&exam&sort&page&limit
  → { data: CollegeSummary[], total, page, totalPages }
- GET /api/colleges/:slug → full college + courses + fees + placements + recruiters + reviews
- GET /api/courses?q&category → { data }
- GET /api/courses/:id
- GET /api/exams → { data } ; GET /api/exams/:slug → exam + dates
- GET /api/scholarships?q&category → { data } ; GET /api/scholarships/:id
- GET /api/compare?ids=a,b,c (2–5) → side-by-side data
- Auth (Bearer Supabase JWT, verified via supabase auth.getUser):
  GET /api/saved, POST /api/saved { college_id }, DELETE /api/saved/:collegeId
  GET /api/comparisons, POST /api/comparisons { name, college_ids }, DELETE /api/comparisons/:id
- Errors: { error: "message" } with proper status codes. 503 with clear message when Supabase
  env is missing. Helmet, rate limiting, CORS allowlist (ALLOWED_ORIGINS, default localhost:5173).
- .env.example with placeholders only: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
  RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, PORT, ALLOWED_ORIGINS. No secrets anywhere.

## Frontend (Vite + React + TypeScript + Tailwind, React Router, TanStack Query,
React Hook Form + Zod, Lucide, Framer Motion)
- VITE_API_URL env, default http://localhost:8080
- Pages: Home, Explore, CollegeDetail (tabs: Overview, Courses, Admissions, Fees, Placements,
  Faculty, Infrastructure, Hostel, Student Life, Reviews, Connect — honest empty states where
  data is absent), Courses, CourseDetail, Compare, Exams, ExamDetail, Scholarships,
  ScholarshipDetail, About, Contact, Help, Privacy, Terms, Login, Register, Dashboard
  (protected), Profile edit, Saved.
- Shared: CollegeCard (with Demo badge when verification_status='demo'), SearchBar,
  FilterPanel, EmptyState, DemoBadge, Pagination, Header (desktop + mobile nav), Footer.
- Supabase Auth email/password (supabase-js client, anon key from VITE_SUPABASE_URL /
  VITE_SUPABASE_ANON_KEY). Role selection on register (student / current student / alumni / parent).
- A button either works or is not rendered. No dummy buttons, no dead forms, no mock AI.
- If the API is unreachable, show an honest error state, never fake data.

## Hard rules
- No fake college info presented as real. Demo data labelled demo everywhere.
- No invented rankings, placements, cutoffs, admission dates.
- No secrets in code or git. .env.example placeholders only.
- Clean, typed, modular, documented code.

## Phase 2 — Networking

Migrations: `supabase/migrations/003_networking.sql` (tables, run after 002) and
`supabase/migrations/004_rls_networking.sql` (RLS, run after 003). No seed data for
Phase 2: no fake reviews, posts, or students — all networking tables start empty.

### New tables (003_networking.sql)

All tables: `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`,
`created_at timestamptz NOT NULL DEFAULT now()`,
`updated_at timestamptz NOT NULL DEFAULT now()` where relevant. Every table with
`updated_at` has a `BEFORE UPDATE` trigger reusing `public.set_updated_at()` from
001. `user_id` / `author_id` / `requester_id` / `addressee_id` / `sender_id` /
`reporter_id` hold Supabase Auth user ids as plain uuid with NO FK to auth.users
(same decoupling as Phase 1). `college_id` references `public.colleges (id)`
`ON DELETE SET NULL` unless stated otherwise.

- `student_profiles` — user_id uuid NOT NULL UNIQUE, full_name text NOT NULL,
  college_id FK colleges, course text, branch text, academic_year int CHECK 1..6,
  graduation_year int, bio text, skills text[] DEFAULT '{}', interests text[]
  DEFAULT '{}', achievements text, avatar_url text, is_public boolean NOT NULL
  DEFAULT true, verified boolean NOT NULL DEFAULT false, created_at, updated_at.
  Indexes on college_id and (course, branch).
- `alumni_profiles` — user_id uuid NOT NULL UNIQUE, college_id FK colleges,
  graduation_year int, current_position text, company text, bio text,
  verified boolean NOT NULL DEFAULT false, created_at, updated_at. No is_public
  column — all alumni rows are publicly readable.
- `student_connections` — requester_id uuid NOT NULL, addressee_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK IN
  ('pending','accepted','rejected','blocked'), created_at, updated_at.
  CHECK (requester_id <> addressee_id). Unique pair index on
  (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id)) so
  (A,B) and (B,A) are the same connection. Indexes on requester_id, addressee_id.
- `conversations` — id, created_at, updated_at.
- `conversation_participants` — conversation_id uuid NOT NULL FK conversations
  ON DELETE CASCADE, user_id uuid NOT NULL, joined_at timestamptz NOT NULL
  DEFAULT now(), UNIQUE (conversation_id, user_id). Index on user_id.
  No updated_at column.
- `messages` — conversation_id uuid NOT NULL FK conversations ON DELETE CASCADE,
  sender_id uuid NOT NULL, body text NOT NULL CHECK (char_length(body) BETWEEN 1
  AND 5000), read_at timestamptz, created_at timestamptz NOT NULL DEFAULT now().
  Index on (conversation_id, created_at DESC). No updated_at column — messages
  are immutable.
- `community_posts` — author_id uuid NOT NULL, college_id FK colleges,
  course_tag text, body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  media_url text, created_at, updated_at. Indexes on college_id, course_tag,
  created_at DESC.
- `comments` — post_id uuid NOT NULL FK community_posts ON DELETE CASCADE,
  author_id uuid NOT NULL, parent_comment_id uuid FK comments ON DELETE CASCADE
  (NULL = top-level, set = reply), body text NOT NULL CHECK (char_length(body)
  BETWEEN 1 AND 2000), created_at, updated_at. Index on (post_id, created_at).
- `likes` — post_id uuid NOT NULL FK community_posts ON DELETE CASCADE,
  user_id uuid NOT NULL, created_at, UNIQUE (post_id, user_id).
- `post_bookmarks` — post_id uuid NOT NULL FK community_posts ON DELETE CASCADE,
  user_id uuid NOT NULL, created_at, UNIQUE (post_id, user_id).
- `review_helpful_votes` — review_id uuid NOT NULL FK reviews ON DELETE CASCADE,
  user_id uuid NOT NULL, created_at, UNIQUE (review_id, user_id).
- `review_reports` — review_id uuid NOT NULL FK reviews ON DELETE CASCADE,
  reporter_id uuid NOT NULL, reason text NOT NULL, status text NOT NULL DEFAULT
  'pending' CHECK IN ('pending','reviewed','dismissed'), created_at.
- `reports` — reporter_id uuid NOT NULL, target_type text NOT NULL CHECK IN
  ('post','user','comment'), target_id uuid NOT NULL (polymorphic, no FK),
  reason text NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK IN
  ('pending','reviewed','dismissed'), created_at. Index on (target_type, target_id).
- `student_verifications` — user_id uuid NOT NULL, college_id FK colleges,
  document_url text, status text NOT NULL DEFAULT 'pending' CHECK IN
  ('pending','approved','rejected'), reviewed_by text, created_at, updated_at.
  Partial unique index on (user_id) WHERE status = 'pending' — one pending
  request per user.
- `reviews` (existing table, extended) — new columns: rating_academics int,
  rating_faculty int, rating_placements int, rating_hostel int, rating_mess int,
  rating_infrastructure int, rating_campus int, rating_student_life int,
  rating_administration int (each optional, CHECK BETWEEN 1 AND 5), and
  verified_enrolment boolean NOT NULL DEFAULT false. Existing `rating` stays the
  overall rating; `user_id` stays nullable per Phase 1.

### RLS summary (004_rls_networking.sql)

- `student_profiles` / `alumni_profiles`: public SELECT (anon + authenticated) —
  student_profiles only WHERE is_public = true, alumni_profiles all rows;
  INSERT / UPDATE / DELETE by owner only (authenticated, auth.uid() = user_id).
- `student_connections`: SELECT / INSERT / UPDATE for participants only
  (authenticated, auth.uid() = requester_id OR auth.uid() = addressee_id).
  No DELETE policy — block instead of delete.
- `conversations`: SELECT for participants only (authenticated, EXISTS participant
  row). `conversation_participants`: SELECT for participants (via the
  SECURITY DEFINER helper `public.is_conversation_participant(uuid)`, which
  avoids RLS recursion from a self-referencing policy); INSERT / DELETE: none
  public (backend service-role only).
- `messages`: SELECT / INSERT for conversation participants only (authenticated,
  EXISTS (SELECT 1 FROM conversation_participants WHERE conversation_id =
  messages.conversation_id AND user_id = auth.uid())). No UPDATE / DELETE.
- `community_posts` / `comments`: public SELECT (anon + authenticated);
  INSERT / UPDATE / DELETE by author only (authenticated, auth.uid() = author_id).
- `likes` / `post_bookmarks` / `review_helpful_votes`: SELECT / INSERT / DELETE by
  owner only (authenticated, auth.uid() = user_id).
- `review_reports` / `reports` / `student_verifications`: INSERT by authenticated
  reporter / requester (auth.uid() = reporter_id / user_id); SELECT own rows only;
  NO public read of others' rows; no UPDATE / DELETE.
- `reviews` (existing table): ADD author write policies — INSERT for authenticated
  (auth.uid() = user_id), UPDATE / DELETE for own rows only (authenticated,
  auth.uid() = user_id). Public SELECT already exists from 002 — NOT recreated.
- Deliberately no policies = service-role only, as in 002.

### Backend API — Phase 2 endpoints (Express + TypeScript, port 8080)

GET /api/students, GET /api/students/:userId, GET /api/profile/me, PUT /api/profile/me, POST /api/verification, GET /api/verification/me, GET /api/connections?status=, POST /api/connections, POST /api/connections/:id/accept, POST /api/connections/:id/reject, POST /api/connections/:id/block, POST /api/connections/:id/unblock, GET /api/conversations, POST /api/conversations, GET /api/conversations/:id/messages, POST /api/conversations/:id/messages, GET /api/posts, POST /api/posts, DELETE /api/posts/:id, POST /api/posts/:id/like, DELETE /api/posts/:id/like, POST /api/posts/:id/bookmark, DELETE /api/posts/:id/bookmark, GET /api/posts/:id/comments, POST /api/posts/:id/comments, POST /api/posts/:id/report, POST /api/reports, GET /api/colleges/:slug/reviews, POST /api/colleges/:slug/reviews, POST /api/reviews/:id/helpful, POST /api/reviews/:id/report, DELETE /api/reviews/:id.

## Phases 3–6 (built 2026-12-11, one pass)

Migrations run in order after 001–004: `005_mentoring.sql` → `006_rls_mentoring.sql` →
`007_admissions.sql` → `008_rls_admissions.sql` → `009_admin.sql` → `010_rls_admin.sql`.
Note the order dependency: 007 references the `payments` table from 005, and 009
references `payments` (refunds) and `applications` (admin status changes) — run
005 before 007 and 009. All Phase 3–6 migrations are re-runnable
(`IF NOT EXISTS` / `DROP IF EXISTS`). No seed data in any of them.

### Phase 3 — Mentoring

Tables (005): `mentor_profiles` (user_id UNIQUE, college_id FK, course, branch,
academic_year 1..6, graduation_year, bio, skills text[], price_15/price_30/price_60
int in **paise**, nullable = free, is_mentor boolean, verified boolean,
rating_avg numeric, rating_count int), `mentor_availability` (mentor_id FK
mentor_profiles CASCADE, day_of_week 0..6, start_time/end_time time,
UNIQUE(mentor_id, day_of_week, start_time)), `payments` (user_id, purpose
CHECK IN ('mentoring_session','application_fee','counselling'), purpose_id uuid,
razorpay_order_id UNIQUE, razorpay_payment_id UNIQUE, amount int paise,
currency DEFAULT 'INR', status CHECK IN ('created','paid','failed') DEFAULT
'created', verified_at), `session_bookings` (mentor_id FK mentor_profiles CASCADE,
student_id, duration_min CHECK IN (15,30,60), scheduled_at, price_paise int,
payment_id FK payments, status CHECK IN
('pending','accepted','rejected','cancelled','completed','no_show') DEFAULT
'pending', meeting_url text), `session_reviews` (booking_id FK UNIQUE,
reviewer_id, rating 1..5, body). RLS (006): mentor_profiles public SELECT where
is_mentor=true, owner writes; availability public SELECT, mentor-owner writes;
bookings participants only; session_reviews public SELECT, reviewer INSERT;
payments owner SELECT only, service-role writes.

Backend: `backend/src/lib/razorpay.ts` — `getRazorpayClient()` (lazy, null when
unconfigured), `createRazorpayOrder({amountPaise, receipt})`,
`verifyRazorpaySignature({orderId, paymentId, signature})` (HMAC-SHA256 +
timingSafeEqual), `verifyWebhookSignature(rawBody, signature)`,
`fetchRazorpayPayment()`. `backend/src/routes/payments.ts` — POST
/api/payments/create-order (auth; amount taken from the booking only, never the
client; free → 400; 503 unconfigured), POST /api/payments/verify (HMAC → live
fetch requiring captured + matching order + exact amount; idempotent),
POST /api/payments/webhook (route-level express.raw; signature-protected;
payment.captured idempotent, payment.failed; always 200 on valid signature),
GET /api/payments/me. The webhook router is mounted in app.ts BEFORE
express.json() — the raw body is required for the HMAC.
`backend/src/routes/mentors.ts` — GET /api/mentors (search/filter/sort),
GET /api/mentors/:userId, PUT /api/mentors/me, GET/PUT /api/mentors/me/availability,
POST /api/mentors/:userId/book (overlap → 409, self-book 400),
GET /api/mentors/me/earnings. `backend/src/routes/sessions.ts` — GET /api/sessions,
GET /api/sessions/:id, POST /api/sessions/:id/accept (402 if a paid session is
unpaid), reject, cancel, complete, review (recomputes mentor rating from real rows).
Frontend: /mentors, /mentors/:userId (booking + Razorpay Checkout flow),
/sessions, /sessions/:id/room (mentor meeting_url join link; honest "no meeting
link yet" state; video provider needs DAILY_API_KEY — not connected),
/mentor/availability. Video calling is NOT connected — sessions use the mentor's
external meeting link.

### Phase 4 — Admissions

Tables (007): `admission_information` (college_id UNIQUE FK, application_fee int
rupees DEFAULT 0, admission_process, eligibility, documents_required text[],
counselling_info, application_deadline date, application_url, academic_year,
verification fields), `applications` (user_id, college_id FK, course_id FK,
status CHECK IN ('draft','submitted','payment_pending','under_review',
'documents_required','shortlisted','interview_scheduled','offer_received',
'accepted','rejected','withdrawn') DEFAULT 'draft', payment_id FK payments,
application_number UNIQUE, personal_details jsonb, academic_details jsonb;
UNIQUE(user_id, college_id, course_id) — one application per user per
college+course, withdrawn blocks re-application by design),
`application_documents` (application_id FK CASCADE, document_type, storage_path,
file_name, file_size, mime_type, uploaded_by), `application_status_history`
(application_id FK CASCADE, from_status, to_status, changed_by, note),
`counselling_records` (user_id, exam, rank, category, year,
UNIQUE(user_id, exam, year), current_round, allotment_status CHECK IN
('none','allotted','accepted','upgraded','withdrawn'), document_verified),
`counselling_preferences` (record_id FK CASCADE, college_id FK, course_id FK,
preference_order, status CHECK IN ('pending','allotted','accepted','rejected'),
UNIQUE(record_id, preference_order)), `cutoffs` (college_id FK, course_id FK,
exam, category, year, round, cutoff_rank, source_url, verification_status).
RLS (008): admission_information + cutoffs public SELECT; applications/documents/
history/counselling owner-only; owner DELETE on applications only while draft.
No seed data — cutoffs start empty; only officially published values with
source_url + academic year may be added (super admin only).

Backend: `backend/src/routes/applications.ts` — GET /api/applications,
POST /api/applications (draft + generated application_number 'C360-YYYY-XXXXXX'),
GET/PUT/DELETE /api/applications/:id (edit/delete only while draft),
POST /api/applications/:id/submit (fee > 0 → payment_pending, else submitted),
POST /api/applications/:id/create-payment-order (amount from
admission_information.application_fee server-side, paise; uses lib/razorpay.ts),
POST /api/applications/:id/verify-payment (HMAC + live captured check,
idempotent; marks paid + moves to submitted), POST /api/applications/:id/withdraw,
GET /api/applications/:id/documents, POST /api/applications/:id/documents/request-upload
(signed URL via service-role storage bucket 'application-documents'; pdf/jpg/png
≤ 10 MB) + /confirm, GET /api/applications/:id/history,
GET /api/admission-info?college_id. Status transitions enforced server-side;
admin status changes live in Phase 5, not here.
`backend/src/routes/counselling.ts` — GET/POST /api/counselling, GET/PUT
/api/counselling/:id, GET/POST /api/counselling/:id/preferences,
PUT /api/counselling/:id/preferences (reorder — ids must match the current set
exactly), DELETE /api/counselling/:id/preferences/:prefId (renumbers).
`backend/src/routes/cutoffs.ts` — GET /api/cutoffs (public, filters), POST/DELETE
/api/cutoffs (super admin only, via requireSuperAdmin / SUPER_ADMIN_EMAILS).
Frontend: /admissions (centre + eligibility checker + cutoffs browser),
/applications/new (multi-step apply + Razorpay Checkout when a fee is due),
/applications, /applications/:id (documents + status timeline),
/counselling (record + reorderable preferences + round tracker),
/scholarships/tools (eligibility checker + total-cost / EMI / ROI calculators
in frontend/src/lib/calculators.ts, computed live from real college fee data).
Document upload needs the private Supabase Storage bucket
'application-documents' created in the dashboard first; without it the upload
endpoint answers 503 honestly.

### Phase 5 — Admin dashboards

Tables (009): `college_admins` (college_id FK CASCADE, user_id, role CHECK IN
('admin','editor'), UNIQUE(college_id, user_id)), `institution_verifications`
(college_id FK CASCADE, requested_by, status CHECK IN
('pending','approved','rejected'), documents jsonb, reviewed_by, reason),
`refunds` (payment_id FK payments SET NULL, user_id, amount paise, reason,
status CHECK IN ('pending','approved','rejected','processed')),
`college_events` (college_id FK CASCADE, title, description, event_type,
event_date, location, registration_url, created_by),
`event_registrations` (event_id FK CASCADE, user_id, UNIQUE(event_id, user_id)),
`college_review_responses` (review_id FK reviews CASCADE UNIQUE, college_id FK,
body, created_by). `audit_logs` already exists in 001 — not recreated.
RLS (010): all six tables service-role only, NO public policies; the backend
enforces access.

Backend: `backend/src/middleware/requireAdmin.ts` — `isSuperAdminEmail()`
(email in SUPER_ADMIN_EMAILS env list), `requireSuperAdmin` (403 otherwise),
`requireCollegeAdmin(getCollegeId)` (403 unless a college_admins row exists).
`backend/src/routes/collegeAdmin.ts` (mounted /api/college-admin; every route
scoped to the admin's own college): overview, profile (whitelisted fields +
audit row), courses + course_fees upsert, applications + status changes
(enforced transition map, never back to draft/submitted; writes
application_status_history + audit_logs), reviews + respond, events, analytics
(real rows only), verify-request (409 if one pending).
`backend/src/routes/superAdmin.ts` (mounted /api/admin; requireSuperAdmin):
overview, users (merged student+alumni profiles), colleges + verify
(approved → officially_verified), student + institution verification queues,
reports queue (review/dismiss/delete_content), review moderation delete,
payments, refund create/review, audit-log list, settings (only
{ superAdminConfigured: boolean } — never env values).
Frontend: /college-admin/:collegeId, /admin (both with honest 403 states for
non-admins). Public event discovery is NOT built (tables + admin CRUD only).

### Phase 6 — AI assistant + read-marking fix

No new migrations. Backend: `backend/src/routes/ai.ts` — GET /api/ai/status
{ configured }, POST /api/ai/chat (auth; { message 1..2000, history max 10 }):
keyword retrieval over colleges / courses+fees / placements / exams /
scholarships (+ defensive cutoffs — skipped if the table is absent), grounded
system prompt (answer ONLY from provided data; say so when unavailable; cite
sources; never present demo numbers as verified), Groq via plain fetch
(POST https://api.groq.com/openai/v1/chat/completions, model
openai/gpt-oss-120b, temperature 0.2, max 1200 tokens, 30s timeout), 20 req/min
router rate limit, 503 when GROQ_API_KEY unset, 502 (generic) on Groq failure.
Returns { reply, sources: [{ type, id, name }] }. Frontend: /ai chat UI with
sources under replies, suggestion chips, honest not-configured state.
Read-marking fix: POST /api/conversations/:id/read (participant only; sets
read_at = now() where sender != me AND read_at IS NULL; returns { marked });
the Messages page calls it after loading messages and after sending, then
invalidates the conversations query so unread_count drops.

### Env vars added in Phases 3–6 (backend/.env.example)
RAZORPAY_WEBHOOK_SECRET (Phase 3 webhook), SUPER_ADMIN_EMAILS (Phases 4–5,
comma-separated), GROQ_API_KEY (Phase 6), DAILY_API_KEY (Phase 3 video, future —
no code reads it yet).

## Audit + Redesign (built 2026-12-11, backend + database only)

Migrations run in order after 001–010: `011_audit_redesign.sql` (tables +
columns) → `012_rls_audit_redesign.sql` (RLS policies). Both are
re-runnable (`IF NOT EXISTS` / `DROP POLICY IF EXISTS` / `ADD COLUMN IF
NOT EXISTS`). No seed data in either. All FK targets already exist:
`roommate_listings.college_id` → `colleges (id)` (001); `notifications`,
`student_follows` user ids are plain uuid with NO FK to auth.users (same
decoupling as Phases 1–2); `community_posts.post_type` is a column only.

### 1. Participating flag — direct applications only for opt-in colleges

- `colleges.participating boolean NOT NULL DEFAULT false` (011). All 8
  demo colleges stay non-participating until a super admin opts one in.
- Gate (400 with a clear message pointing at the college's official
  admission portal): POST /api/applications, POST
  /api/applications/:id/submit, POST
  /api/applications/:id/create-payment-order. A missing / false value is
  treated as not participating.
- PATCH /api/admin/colleges/:id `{ participating: boolean }` (super admin
  only, via requireSuperAdmin; audit-logged). `GET /api/colleges` and
  `GET /api/colleges/:slug` already select `*`, so `participating`
  surfaces there with no code change.
- Admission portal link: GET /api/admission-info already returns
  `application_url` (it selects `*` from `admission_information`, which
  has had `application_url` since 007). Non-participating colleges link
  out to that URL instead of the in-app apply flow. No code change needed.

### 2. Notifications (in-app, DB-backed)

Tables (011): `notifications` (id, user_id uuid NOT NULL, type text NOT
NULL, title text NOT NULL, body text, link text, read_at timestamptz,
metadata jsonb NOT NULL DEFAULT '{}', created_at; index on (user_id,
created_at DESC) + partial index on unread). RLS (012): owner-only
SELECT / UPDATE (read_at); NO public INSERT / DELETE — rows are written
by the backend (service role) only.
Backend: `backend/src/lib/notifications.ts` — `notify(supabase, userId,
{ type, title, body, link })` (service-role insert, never throws — catch
and log). Routes (`backend/src/routes/notifications.ts`, mounted
/api/notifications): GET /api/notifications (auth, paginated, returns
{ data, total, page, totalPages, unread_count }, optional
unread_only=true), POST /api/notifications/:id/read, POST
/api/notifications/read-all → { marked }. There is deliberately NO
client-facing create endpoint.
Notify call sites (each small and guarded): connections accept (notify
requester), messages create (notify the other participant), session
booking create (notify mentor) + accept/reject/cancel/complete (notify
the other party), application status changes — applicant submit/withdraw/
verify-payment via transitionApplication + college-admin status changes
(notify applicant), student + institution verification approve/reject
(notify requester), refund status change (notify user), report reviewed
(notify reporter).

### 3. Follow / unfollow

Table (011): `student_follows` (follower_id uuid NOT NULL, following_id
uuid NOT NULL, created_at; UNIQUE(follower_id, following_id); CHECK
(follower_id <> following_id); indexes on both columns). RLS (012):
public SELECT; INSERT / DELETE by the follower only
(auth.uid() = follower_id); no UPDATE policy. Routes
(`backend/src/routes/follows.ts`, mounted at /api/students): POST
/api/students/:userId/follow (409 already following, 400 self-follow, 404
unknown target — target must have a student or alumni profile), DELETE
/api/students/:userId/follow (404 when not following), GET
/api/students/:userId/followers, GET /api/students/:userId/following
(public, paginated public profiles), GET
/api/students/:userId/follow-status (auth; { following, followers_count,
following_count }).

### 4. Public events API

Tables `college_events` / `event_registrations` already exist (009) but
had NO public policies (service-role only). RLS (012): public SELECT on
college_events (all rows); event_registrations SELECT of own rows only,
INSERT / DELETE by the owner only (auth.uid() = user_id). Routes
(`backend/src/routes/events.ts`, mounted /api/events): GET /api/events
(public; filters event_type, college_id, from (ISO date/datetime,
event_date >= from); sorted by event_date ascending; each event carries
registration_count), GET /api/events/:id (public; + registration_count
and registered_by_me with a valid token), POST /api/events/:id/register
(auth; 409 if already registered), DELETE /api/events/:id/register
(auth; 404 when not registered), GET /api/events/me/registrations
(auth; registrations with the event attached). Event creation/deletion
stays with college admins (collegeAdmin.ts).

### 5. Roommate discovery

Table (011): `roommate_listings` (user_id uuid NOT NULL, college_id FK
colleges ON DELETE SET NULL, title text NOT NULL, description text,
budget_min int, budget_max int (both >= 0, budget_max >= budget_min),
location text, looking_for text, move_in_date date, status CHECK IN
('open','closed') DEFAULT 'open', created_at, updated_at; index on
(college_id, status)). RLS (012): public SELECT where status='open' plus
own rows; INSERT / UPDATE / DELETE by the owner only. Routes
(`backend/src/routes/roommates.ts`, mounted /api/roommates): GET
/api/roommates (public; filters college_id, max_budget — a listing
matches when budget_min is null or <= max_budget — status=open default;
pagination), GET /api/roommates/:id, POST /api/roommates (auth, Zod),
PUT /api/roommates/:id (owner only; a partial budget update is checked
against the stored row), DELETE /api/roommates/:id (owner only), POST
/api/roommates/:id/close (owner only; 400 when already closed).

### 6. Communities + project posts

Column (011): `community_posts.post_type text NOT NULL DEFAULT
'discussion' CHECK IN ('discussion','project','question','announcement')`.
GET /api/posts gains a `post_type` filter (existing `college_id` /
`course_tag` / `sort` filters preserved, applied to the count query and
both sort paths); POST /api/posts accepts an optional `post_type`
(default 'discussion'). College / course communities are served by these
filters — no new tables. No new RLS policy: the public SELECT from 004
already covers the new column.

### 7. Profile photos

New PUBLIC Supabase Storage bucket named `profile-photos` (the user
creates it in the dashboard: Storage → New bucket → name
`profile-photos` → PUBLIC bucket, because profile photos are meant to be
visible). Routes in `backend/src/routes/profile.ts`: POST
/api/profile/me/photo/request-upload (auth; body { fileName, mimeType,
size } — image/jpeg, image/png, image/webp only, ≤ 5 MB; returns a signed
upload URL via service-role storage from bucket `profile-photos`, path
`<userId>/<uuid>.<ext>`, 1-hour expiry; 503 with a clear message if the
bucket is missing) and POST /api/profile/me/photo/confirm (auth; body
{ path }; validates the path starts with the caller's own userId; updates
avatar_url on student_profiles AND alumni_profiles when present, and
returns the public URL). Migration 012 ends with a COMMENTED conditional
DO block creating the storage.objects policies (public read; own-file
upload/update/delete) — uncomment and run it AFTER creating the bucket;
it guards on the bucket existing, so it never fails when the bucket is
absent. Note: `alumni_profiles` had no `avatar_url` column before this
change — 011 adds it (ADD COLUMN IF NOT EXISTS), and
`mapAlumniProfile` now surfaces it.

### Env vars (Audit + Redesign)
None added. The bucket name is a constant, not a secret; no new keys or
configuration are needed. `backend/.env.example` is unchanged.

### Integration notes (coordinator, 2026-12-11)

Cross-worker contracts reconciled after the four parallel builds:

- **Roommate contract fixed (real bug found in integration):** the
  social-side frontend originally sent `room_type` / `monthly_budget` /
  `available_from`, which the backend Zod schemas silently strip — budgets
  would always have been null and the filter/display dead. Frontend
  (`lib/apiRoommates.ts`, `pages/Roommates.tsx`) now uses the backend
  contract exactly: `budget_min` / `budget_max` (rupees/month),
  `looking_for`, `move_in_date`; display via `formatBudgetRange()`.
  Backend `routes/roommates.ts` now enriches list + detail with
  `college_name` + `lister` (public profile) via `lib/networking.ts`
  helpers — the frontend previously read both from raw rows that never
  carried them. Tests added for the enrichment.
- **Mentor verification gate (audit H3 fixed):** `PUT /api/mentors/me`
  now returns 403 for first-time mentor sign-ups unless the caller has a
  verified student/alumni profile or an approved `student_verifications`
  row. Existing mentors may keep updating their profile. The directory
  already shows a verified badge (`mentor.verified`). Test in
  `backend/tests/audit-redesign.test.ts`.
- **Shared API clients (no more local fetch helpers):** `post_type` is
  now a first-class field — `lib/api.ts` `listPosts`/`createPost`,
  `types.ts` `CommunityPost.post_type`, and `Community.tsx` uses them
  (local helpers deleted). `participating` is typed on `CollegeSummary`
  (so `CollegeDetail` inherits it) and `AdminCollegeRow`; the toggle
  lives in `lib/apiAdmin.ts` `setCollegeParticipating` and `SuperAdmin`
  uses it. Admissions/ApplyPage narrow casts removed.
- **Header:** Roommates added to the "More" menu; the notifications bell
  carries a live unread-count badge (refetch every 60s, logged-in only).
- **ErrorBoundary:** `frontend/src/components/ErrorBoundary.tsx` wraps
  `<App />` in `main.tsx` — render crashes show a recovery screen
  instead of a blank page.
- **Logos/covers rendered (audit: zero `<img>` tags before):**
  `CollegeCard` shows `logo_url` (fallback: graduation-cap chip);
  `CollegeDetail` shows `cover_url` as a banner and `logo_url` in the
  header (both hidden on load error). Demo seed sets no URLs, so nothing
  renders until a college admin adds them.
- **Forgot-password not-configured notice:** the submit button is
  disabled when Supabase is unconfigured; the page now also shows the
  reason inline (previously the reason only appeared after a submit
  that could never happen). Login/Register already showed this notice.

### Still open after the audit + redesign (not fixed here)

- **Main bundle ~870 kB** (audit Medium): new pages are lazy-loaded, but
  the core bundle is still large. Further code-splitting (lazy-loading
  the big static pages) is a follow-up, not a functional gap.
- **Recruiter role** (audit Medium): exists only as a `recruiters`
  company table, not a user role. No recruiter module was built — it was
  not in the original six-role brief; needs a product decision.
- **Message polling:** Messages refetch on navigation/send but do not
  poll or use realtime; new messages from the other side appear on
  refetch. Supabase Realtime is a follow-up.
- **Live proof (audit H4):** migrations 001–012, Razorpay, Groq, email
  verification/reset, Storage buckets, and auth flows have never run
  against real services. Nothing in this programme changes that — it
  must be proven on the user's machine with real keys (see README).

## College Discovery & Detailed Profile module (built 2026-12-11)

Stack: Supabase Postgres/Auth/Storage only (brief's MongoDB/Cloudinary/JWT
explicitly NOT used). Migrations `013_discovery_profile.sql` →
`014_rls_discovery_profile.sql` (re-runnable, run after 012). New tables:
college_images (18 categories), college_fees (breakdown), college_placements
(year/department rows), college_facilities, college_faculty,
college_rankings, college_accreditations, college_documents,
college_verification, college_links, college_nearby, api_sync_logs,
college_drafts, review_photos. Colleges extended: stream[], ugc_recognized,
aicte_approved, status draft/published/archived, verification_label
(verified_official/admin_verified/college_submitted/pending_verification/
not_available/outdated) + source/verified fields, about_* + campus_overview
+ academic_environment, latitude/longitude/map_url, admission contacts.
data_sources is the official-source registry (AISHE/UGC/AICTE/NAAC/NIRF/
Data.gov.in seeded as dataset_import — no public API assumed, authorized
exports only, never scrape).

API: GET /api/colleges (filters q/state/city/district/university/affiliation/
course/specialization/type/exam/stream/naac/nirf/ugc/aicte/fee range/hostel/
placement; sorts incl. name/established/nirf; published only; summaries add
popular_courses + verified-only starting_fee), GET /api/colleges/:slug (full
profile sections, defensive empty arrays pre-013, unpublished 404),
GET /api/compare 2–5 (extended sections), review photo upload
(POST /api/reviews/:id/photos/request-upload|confirm, pending moderation),
/api/discovery-admin/* (super admin = all/create/import/sources; college
admin = own college only; college CRUD + publish/unpublish/archive, generic
whitelisted section CRUD for 13 sections, signed image uploads to public
bucket `college-images`, drafts CRUD + publish, data-sources, import
preview/commit with validation + name/city dedupe + api_sync_logs; imports
land as drafts pending verification, never overwrite).

Frontend: Explore (URL-param search/filters, sidebar + mobile drawer, cards
with real cover photo or branded fallback, verified-only fee), CollegeDetail
(12 tabs incl. 18-category gallery + lightbox, about, courses, admissions with
participating rule, fee breakdown, placements SVG charts from real rows,
facilities, faculty, reviews + photos, keyless map + nearby, links/documents;
sticky mobile actions), Compare (19 rows, verified-only best highlights),
AdminCollegeForm (12 steps, draft save/resume, section sync, image uploads),
AdminBulkImport (CSV + dependency-free XLSX parser, column mapping, preview,
per-row errors, commit, sync logs, source registry).

User setup: run 013 then 014; create PUBLIC Storage bucket `college-images`
(then uncomment/run the guarded storage-policy block at the end of 014);
optional COLLEGE_IMAGES_BUCKET env (default college-images). Gallery starts
empty — no stock/generated campus photos. Review photos stay pending until
moderated (no admin moderation endpoint yet).
