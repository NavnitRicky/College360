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
