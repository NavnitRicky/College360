# Verified Student Connect

College360 feature that lets a student talk to a **verified current student**
of a college — free, or as a paid premium consultation with a response-time
SLA. Backend: `backend/src/routes/studentConnect.ts` +
`backend/src/lib/studentConnect.ts` + `backend/src/lib/studentConnectPremium.ts`,
mounted at `/api/student-connect`. Frontend client:
`frontend/src/lib/apiStudentConnect.ts`. Database: migrations
`017_student_connect.sql` and `018_student_connect_premium.sql`.

Money is integer **paise** everywhere. Prices, commission and booking status
are always decided server-side; client-sent price/status/role fields are
ignored. A price or commission that an admin has not configured is `null`
and premium booking refuses with an honest 503 — no price is ever invented.

## Roles

| Role | Who | Can do |
|---|---|---|
| Public visitor | anyone, no login | See a published college's Student Connect summary, browse/search **approved** mentors of published colleges |
| Student | logged-in user | Send free-connect requests, book/pay premium consultations, buy subscription minute plans, confirm + review, request refunds |
| Mentor (applicant) | logged-in user with an application | Apply/edit application, upload verification documents, set availability (pending or approved only) |
| Verified mentor | application `approved` | Listed publicly with verified badge; free-connect inbox; accept/start/complete premium bookings; earnings/payouts/reviews dashboard |
| Super admin | email in `SUPER_ADMIN_EMAILS` | Verify/reject/request-info/suspend/reinstate mentors, settings, pricing, subscription plans, bookings queue (reassign/cancel/refund), payouts, analytics, SLA sweep |

Private mentor fields (email, phone, registration number, documents, review
fields) are only ever returned to the mentor themselves or a super admin.
Public payloads use a whitelist mapper (`publicMentor`). All Student Connect
tables are service-role only (RLS on, no policies, no anon/authenticated
grants); every read/write goes through the backend.

## Workflows

### Mentor verification

1. Student applies at `/student-connect/apply` (college must be published):
   name, photo, email, phone, registration number, course, branch,
   specialization, year, graduation year, expertise, languages, intro, and
   verification documents (PDF/JPG/PNG, ≤10 MB) uploaded via signed URL into
   the **private** `student-connect-documents` bucket.
2. Application is `pending` and **not** publicly listed or searchable, and
   cannot be targeted by free/premium requests (indistinguishable from
   absent, 404).
3. Super admin reviews in Admin → Student Connect Management (documents via
   short-lived signed URLs) and chooses:
   - **Approve** → `approved`, listed publicly with verified badge.
   - **Reject** (reason required) → `rejected`, unlisted; mentor can fix and
     resubmit (back to `pending`).
   - **Request info** (reason required) → `info_requested`, unlisted;
     resubmission returns to `pending`.
   - **Suspend** (reason required, approved only) → `suspended`, unlisted
     immediately; the mentor cannot self-reinstate by re-applying (403) and
     cannot accept/start premium bookings.
   - **Reinstate** → straight back to `approved`.
4. An approved mentor editing their profile stays approved, **unless** they
   change college or registration number — then they return to `pending`
   for re-verification and are unlisted until re-approved.
5. Every transition is recorded in `student_connect_mentor_events`, written
   to the admin audit log, and notified to the mentor in-app.
6. Mentors set weekly availability slots and an available/busy/offline
   status; both show on the public listing and drive search filters
   (branch/department, specialization, year, language, availability, text).

### Free connect

1. A logged-in student sends a request for a college, either targeted at a
   specific verified mentor or open to any verified mentor of that college.
   One open (pending) request per student per college (409 otherwise).
2. The targeted mentor — or up to 50 available, free-enabled mentors for an
   open request — gets an in-app notification linking to
   `/student-connect/inbox`.
3. A verified mentor of that college accepts (targeted requests only by
   that mentor). The first accept claims the request atomically; a second
   mentor cannot also claim it. Accepting creates a real conversation
   (`kind='student_connect_free'`) and messaging flows through the existing
   `/api/conversations` endpoints (including read-marking). No fake
   connection rows are created.
4. Only the targeted mentor can decline (open requests stay available to
   other mentors). The requester can cancel while pending. Decline/cancel
   frees the student to send a new request.
5. Admin can switch free connect off globally in settings; mentors can opt
   out individually (`free_connect_enabled`).

### Premium consultation

Categories (fixed list, mirrored in DB CHECKs): Admission Process, Course
and Branch Selection, Placements and Career Opportunities, Campus Life,
Hostel and Accommodation, Scholarships and Fees, Faculty and Academics,
Internships, Personal Experience, Other.

Duration models: `per_minute` (5–120 minutes × per-minute rate),
`thirty_min`, `hourly` (60 minutes), and `subscription` (5–120 minutes
deducted from a prepaid minute plan).

1. Student picks a verified, premium-enabled mentor, category, question and
   duration model. The server resolves the price (see Pricing precedence),
   snapshots price + commission + mentor earning on the booking, and either:
   - creates a Razorpay order at the server amount (`payment_pending`), or
   - deducts subscription minutes and confirms immediately, or
   - confirms immediately for a configured zero price.
   Booking is idempotent (`Idempotency-Key` header; identical unpaid
   bookings within 30 minutes are replayed, not duplicated). A mentor can
   hold at most 5 uncompleted premium bookings.
2. Payment is confirmed by `POST /consultations/:id/verify-payment`
   (HMAC signature + live Razorpay fetch requiring `captured`, matching
   order and exact amount) **or** by the Razorpay webhook
   (`payment.captured`), whichever lands first; both are idempotent.
   `payment.failed` leaves the booking `payment_pending` so the student can
   retry with a fresh order. Unpaid bookings expire after 24 hours.
3. On confirmation the booking becomes `mentor_notified`, a conversation
   (`kind='student_connect_premium'`) is created, the mentor is notified
   with student/college/category/question and the SLA deadline, and the
   student is notified. Booking codes look like `SC-2026-K7QX2M`.
4. Mentor accepts (optional meeting link) → `contact_pending`, then starts
   → `consultation_started` (only one live consultation per mentor), then
   completes → `completed`. The student confirms (confirming also completes
   a not-yet-completed accepted booking) and can leave one 1–5 star review;
   the mentor's rating average/count are recomputed.
5. Earnings: created on completion as `pending`
   (gross − commission = net, commission rounded), become `payable` when
   the student confirms or 72 hours after completion with no refund
   request, `paid` when an admin records a payout, `reversed` if refunded
   before payout.
6. Cancellation/refunds: unpaid → cancelled. Before mentor acceptance →
   full refund queued. After acceptance / started / completed → refund
   request queued for admin decision. Mentor decline → refund queued (or
   subscription minutes restored). Admin processing a refund attempts a
   **real Razorpay refund** and reports the outcome honestly
   (`refunded` / settling / still `refund_pending` with the error);
   subscription bookings are refunded by restoring minutes (at most once).
   Admin can reject a pending refund, restoring the booking.

### SLA

- Deadline = payment/subscription confirmation time + `sla_hours`
  (default 4, admin-configurable 1–168). The deadline is shown to both
  sides with a server-computed countdown (`sla_deadline_at`,
  `seconds_remaining`, `sla_status`).
- The SLA is met only by **starting** the consultation by the deadline;
  accepting alone does not stop the clock.
- One reminder notification is sent to the mentor
  `reminder_minutes_before_deadline` (default 60) before the deadline.
- Past the deadline without a start, the booking breaches:
  `sla_breached_at` is stamped and, when `sla_breach_auto_refund` is on
  (default), a pending refund is auto-created (subscription minutes
  restored) and the booking lands in `refund_pending`; otherwise it rests
  in `sla_breached` for manual admin handling. Student and mentor are
  notified either way.
- There is no scheduler in this codebase: breach/reminder/expiry/earning
  release run **lazily** whenever consultations are read/listed, and via
  `POST /api/student-connect/admin/sla-sweep`. Production should call the
  sweep from a cron (e.g. every 5–15 minutes) with a super-admin token so
  breaches surface even when nobody is looking at the booking. All
  transitions are conditional updates, so lazy evaluation, the sweep and
  concurrent actors cannot double-apply them.
- Admin recovery: reassign a breached/declined/refund-pending booking to
  another verified, premium-enabled mentor **of the same college**. The
  deadline resets to now + `sla_hours`, a fresh conversation is created,
  any pending refund is superseded, and the student plus both mentors are
  notified.

## Admin configuration

All under Admin (`/admin`) → **Student Connect Management**, backed by
`/api/student-connect/admin/*` (super admin only).

- **Settings** (singleton): free/premium on-off, `sla_hours`, commission %,
  per-model enable flags + default prices, subscription enable,
  reminder minutes, SLA-breach auto-refund, cancellation/refund policy
  text shown to students. Premium booking stays unavailable until premium
  is on, a model is enabled, its price is configured **and** commission is
  set (commission may explicitly be 0). Blank price/commission = not
  configured.
- **Pricing precedence** (per duration model, active rows only):
  1. pricing row for college + category
  2. pricing row for college (all categories)
  3. pricing row for category (all colleges)
  4. global pricing row (no college, no category)
  5. settings default price
  One row per college/category/model combination (duplicate = 409).
  Changing pricing affects the public college summary and **new** bookings
  immediately; existing bookings keep their snapshotted price.
- **Commission**: percentage taken from the gross price; the mentor earning
  is the remainder. Snapshotted per booking, so later changes don't rewrite
  existing bookings/earnings.
- **Subscription plans**: name, optional college (blank = all colleges),
  price, validity days, included minutes, active flag. Students see/buy
  active plans only when subscriptions + premium are enabled. A plan with
  purchases cannot be deleted — deactivate it instead. Subscription
  bookings snapshot the pro-rata value of the minutes consumed for
  earnings/commission purposes; no per-booking cash charge is taken.
- **Payouts (manual process)**: payouts are **records only — no money
  moves through the platform**. Pay the mentor through your usual channel
  (e.g. UPI/bank), then record it: creating a payout pays out all of the
  mentor's currently payable earnings (server-computed total; a supplied
  amount must equal it), either directly as `processed` (earnings → paid)
  or as `pending` (earnings reserved) until you mark it processed/failed.
  The mentor is notified when a payout is processed.
- **Analytics/alerts**: mentor counts by status, free-connect volume,
  premium bookings by status/category/college, revenue from **paid**
  Student Connect payments, earnings/commission totals, SLA breach rate,
  refunds, subscriptions, and an alerts queue (refund pending, SLA
  breached, awaiting mentor, mentor applications pending). Aggregation is
  over bounded scans (5000 rows/table) and says so in the payload.
- **SLA sweep**: "Run SLA sweep" button / `POST /admin/sla-sweep`; wire a
  cron to it in production (see SLA above).

## Database changes

Migration **017** (`017_student_connect.sql`):
`student_connect_mentors`, `student_connect_mentor_events`,
`student_connect_availability`, `student_connect_settings` (singleton,
seeded with defaults only — no prices/commission), `student_connect_pricing`,
`student_connect_requests`; `conversations.kind` + Student Connect link
columns; `reports.target_type` gains `student_connect_mentor`, `message`,
`conversation`; `payments.purpose` gains `student_connect_consultation`,
`student_connect_subscription`.

Migration **018** (`018_student_connect_premium.sql`):
`student_connect_subscription_plans`, `student_connect_subscriptions`,
`student_connect_consultations`, `student_connect_consultation_events`,
`student_connect_earnings`, `student_connect_payouts`,
`student_connect_reviews`; `student_connect_settings.sla_breach_auto_refund`;
`refunds.razorpay_refund_id`; FK for
`conversations.student_connect_consultation_id`; pricing category CHECK
re-asserted to the ten categories.

Both migrations are re-runnable and seed no fake/demo data, prices or plans.

## API summary

Base: `/api/student-connect`. Errors are `{ error: string }` with honest
status codes (400 validation, 401 unauthenticated, 402 payment not
captured/amount mismatch, 403 forbidden/disabled, 404 not found or not
yours, 409 state conflict, 503 not configured). Cross-user/cross-mentor
access to a booking is 404, not 403, so existence is not leaked.

- Public: `GET /colleges/:collegeId` (summary + pricing),
  `GET /colleges/:collegeId/mentors`, `GET /mentors/search`
- Mentor: `POST /documents/upload-url`, `POST /mentors/apply`,
  `GET /mentors/me`, `PUT /mentors/me/availability`,
  `PUT /mentors/me/availability-status`
- Free connect: `POST /free-requests`, `GET /free-requests/mine`,
  `GET /free-requests/inbox`, `POST /free-requests/:id/accept|decline|cancel`
- Premium (student): `POST /consultations`,
  `POST /consultations/:id/verify-payment`, `GET /consultations/mine`,
  `GET /consultations/:id`, `POST /consultations/:id/confirm|cancel|refund-request|review`
- Premium (mentor): `GET /mentor/consultations`,
  `POST /consultations/:id/accept|decline|start|complete`,
  `GET /mentor/dashboard|earnings|payouts|reviews`
- Subscriptions: `GET /subscription-plans`, `POST /subscriptions/purchase`,
  `POST /subscriptions/:id/verify-payment`, `GET /subscriptions/mine`
- Admin: `GET /admin/mentors[/:id]`,
  `POST /admin/mentors/:id/approve|reject|request-info|suspend|reinstate`,
  `GET|PUT /admin/settings`, `GET|POST /admin/pricing`,
  `PUT|DELETE /admin/pricing/:id`, `GET /admin/consultations[/:id]`,
  `POST /admin/consultations/:id/reassign|cancel|refund|refund-reject`,
  `GET|POST /admin/subscription-plans`, `PUT|DELETE /admin/subscription-plans/:id`,
  `GET|POST /admin/payouts`, `POST /admin/payouts/:id/mark-processed|mark-failed`,
  `GET /admin/analytics`, `POST /admin/sla-sweep`
- Payments webhook (existing route, Student Connect aware):
  `POST /api/payments/webhook` — events `payment.captured`,
  `payment.failed`; signature-verified, amount-guarded, idempotent.

Frontend routes: `/student-connect`, `/colleges/:slug/student-connect`,
`/student-connect/apply`, `/student-connect/my` (`?section=bookings|conversations|free|subscriptions|payments`),
`/student-connect/consultations`, `/student-connect/mentor`
(`?section=requests|active|inbox|history|earnings|reviews|availability`),
`/student-connect/inbox`, `/student-connect/mentor/consultations`,
`/student-connect/mentor/earnings`, `/student-connect/mentor/payouts`,
plus the Student Connect tab on college pages, dashboard cards, and the
admin tab. Notification links generated by the backend resolve to these
routes/sections (or `/messages/:conversationId`).

## Environment variables

No new env vars. Reuses the existing backend configuration:

- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` — database/storage access.
- `SUPER_ADMIN_EMAILS` — comma-separated super-admin emails.
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` — order creation, payment
  verification HMAC, refunds. Without them, paid booking/purchase/refund
  paths answer an honest 503 / stay pending for manual processing.
- `RAZORPAY_WEBHOOK_SECRET` — webhook signature verification. In the
  Razorpay dashboard, point the webhook at
  `https://<backend-host>/api/payments/webhook` and enable
  `payment.captured` and `payment.failed`.
- Frontend: `VITE_API_URL` (backend base URL) as usual.

## Deployment / setup order

1. Run migrations in order in the Supabase SQL Editor: … → **016**
   (college approval) → **017** → **018**. Never re-run `015_grants.sql`
   after 016–018 without re-running 016, 017 and 018 afterwards — 015's
   blanket grants would undo the table/column privacy those migrations set
   up.
2. Create the **private** Supabase Storage bucket
   `student-connect-documents` (Storage → New bucket, do **not** make it
   public). Until it exists, document upload-url answers an honest 503 and
   document download URLs are `null`; everything else works.
3. Set the env vars above on the backend; deploy backend, then frontend.
4. As super admin, configure settings (commission, model prices or pricing
   rows, SLA) and, if wanted, subscription plans. Premium booking is
   unavailable to students until this is done — by design.
5. Configure the Razorpay webhook (events above) and schedule a cron
   hitting `POST /api/student-connect/admin/sla-sweep` with a super-admin
   token every 5–15 minutes.
6. Smoke-check: college Student Connect page loads, a mentor application
   can be approved and appears listed, a free request can be accepted into
   a conversation, and (test mode) a premium booking can be paid, verified
   and completed.

## Testing summary

Backend tests use an in-memory fake Supabase and a mocked Razorpay client
with real HMAC signing (`backend/tests/`):

- `student-connect.test.ts` (20 tests) — application/verification
  lifecycle, public-listing privacy, search filters, availability,
  free-connect lifecycle incl. conversation + messaging, settings/pricing
  and resolution order, report targets, unpublished-college hiding.
- `student-connect-premium.test.ts` (14 tests) — categories/commission,
  unconfigured-price refusal, booking guards, server-side pricing +
  manipulation rejection, dedupe/idempotency, verify-payment, mentor
  lifecycle to review, per-minute, cancel/refund via Razorpay, decline →
  reassign, webhook capture/failure, SLA sweep reminder/breach/expiry,
  subscriptions, payouts, analytics/privacy, queue cap.
- `student-connect-scenarios.test.ts` (8 tests, Stage D) — reject/
  info-requested unlisting, signed document URLs owner/admin only, open
  request single-claim + two-way messaging/read-marking, pricing change →
  summary + next booking, payment-verify bypasses (wrong amount /
  uncaptured / wrong order) and webhook amount guard, lazy SLA breach +
  admin alerts + reassign notifications, 403 on every admin route family,
  suspended-mentor premium blocks, notification-link resolution.

Full suite at Stage D verification: **205/205 backend tests pass**
(197 pre-existing + 8 new), backend `tsc` build passes, frontend
`tsc -b --noEmit` zero errors and `npm run build` passes.

## Honest limitations

- **Live Razorpay is unproven.** Orders, verification, webhook and refunds
  are tested against a mocked Razorpay client with real HMAC; no real
  Razorpay account, live keys, webhook delivery or bank settlement has
  been exercised yet.
- **Payouts are manual records.** No money is transferred by the platform;
  an admin pays the mentor out-of-band and records it.
- **In-app notifications only.** There is no email/WhatsApp/push
  infrastructure, so a mentor who never opens the app will not see a
  booking or reminder. Super admins have no user ids, so admins cannot be
  in-app notified — admin-attention states surface in analytics `alerts`
  and the admin queues instead.
- **No realtime messaging.** Conversations use the existing message
  endpoints; there is no websocket/polling push, so new messages appear on
  reload/refetch.
- **No built-in scheduler.** SLA reminders/breaches rely on lazy
  evaluation on reads plus the admin sweep; without the recommended cron,
  a breach is only applied when someone reads the booking or an admin runs
  the sweep.
- **Meeting link only.** Consultations happen over the in-app thread plus
  an optional external meeting URL the mentor supplies; there is no
  built-in video calling, and duration is not enforced in real time.
- **Analytics are bounded** to 5000 rows per table scan; counts are exact
  only below that scale.
- Bookings are SLA-window bookings, not fixed-time appointments: overlap
  protection is a per-mentor queue cap (5) plus one live consultation at a
  time, not calendar scheduling.
