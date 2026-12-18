-- ============================================================================
-- College360 — Migration 018: Verified Student Connect (Stage B, premium)
-- ============================================================================
-- Run AFTER 017_student_connect.sql in the Supabase SQL Editor.
-- WARNING: do not re-run 015_grants.sql after 016/017/018 without
-- re-running 016, 017 and 018 afterwards — 015's blanket grants would
-- undo the privacy set up by those migrations.
--
-- What this adds (backend only; no frontend in this stage):
--   * student_connect_subscription_plans / _subscriptions — prepaid
--     minute plans. A subscription booking deducts minutes instead of
--     taking a Razorpay payment per consultation.
--   * student_connect_consultations — premium bookings. Money is
--     integer paise, always resolved server-side (017 pricing) and
--     snapshotted here (price_paise, commission_percent,
--     mentor_earning_paise) so later price/commission edits never
--     rewrite a booking. For subscription bookings price_paise is the
--     gross VALUE of the minutes consumed (plan price pro-rata), not a
--     fresh charge; payment_id is NULL for those.
--     Status machine (backend-enforced):
--       payment_pending -> mentor_notified (paid / subscription /
--         zero-price; sla_deadline_at = confirmation + settings
--         sla_hours, default 4h; conversation created)
--       mentor_notified -> contact_pending (mentor accepts;
--         accepted_at stamped) -> consultation_started -> completed
--       mentor_notified/confirmed/contact_pending past the deadline
--         without starting -> sla_breached (or refund_pending when a
--         refund is auto-created; sla_breached_at always stamped)
--       decline / pre-acceptance cancel / refund request ->
--         refund_pending -> refunded (admin processes; real Razorpay
--         refund attempted, bookkeeping stays honest when it cannot)
--       payment_pending older than 24h -> expired
--     'confirmed' is kept in the CHECK for the brief's vocabulary; the
--     backend moves payment_pending straight to mentor_notified in one
--     conditional update (confirmation + mentor notification are one
--     step, recorded as one event), so 'confirmed' rows should not
--     normally appear.
--   * student_connect_consultation_events — append-only history.
--   * student_connect_earnings — one row per completed consultation
--     (created on completion; 'pending' until the student confirms or
--     72h pass without a refund request, then 'payable').
--   * student_connect_payouts — admin-recorded MANUAL payout records.
--     There is no money-transfer infrastructure: a payout row records
--     that an admin paid the mentor outside the platform.
--   * student_connect_reviews — one review per completed consultation;
--     the backend recomputes the mentor's rating_avg/rating_count.
--   * student_connect_settings.sla_breach_auto_refund (default true):
--     on SLA breach a pending refund is auto-created for paid bookings
--     (subscription minutes are restored) unless an admin turns it off.
--   * refunds.razorpay_refund_id — the Razorpay refund id when a real
--     refund was initiated through the API.
--   * conversations.student_connect_consultation_id gains its FK
--     (guarded; skipped with a NOTICE if orphan values ever exist).
--   * student_connect_pricing.category CHECK is replaced with the
--     brief's ten categories (017 as edited already has them; this
--     makes 018 safe even if an earlier 017 draft was run — NOTE: if
--     pricing rows with pre-brief category values exist, update or
--     delete them first, this migration will fail on the CHECK).
--
-- Privacy model: every new table is SERVICE-ROLE ONLY — RLS enabled
-- with NO policies, ALL privileges revoked from anon/authenticated.
-- All reads/writes go through the backend with strict RBAC (student:
-- own bookings; mentor: own bookings; super admin: all).
--
-- RE-RUNNABLE: CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF NOT
-- EXISTS, DROP TRIGGER IF EXISTS, guarded DO blocks for CHECK/FK
-- replacement. No fake/demo data and no seeded prices or plans:
-- premium booking refuses honestly until an admin configures prices,
-- commission and (for subscriptions) plans.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- student_connect_settings — SLA-breach refund behaviour (018 addition)
-- ----------------------------------------------------------------------------
ALTER TABLE public.student_connect_settings
  ADD COLUMN IF NOT EXISTS sla_breach_auto_refund boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.student_connect_settings.sla_breach_auto_refund IS
  'When true (default), an SLA breach on a paid consultation auto-creates a pending refund (subscription minutes are restored) for admin processing. When false the consultation only lands in sla_breached for manual admin handling.';

-- ----------------------------------------------------------------------------
-- refunds — Razorpay refund id (018 addition)
-- ----------------------------------------------------------------------------
ALTER TABLE public.refunds
  ADD COLUMN IF NOT EXISTS razorpay_refund_id text;

COMMENT ON COLUMN public.refunds.razorpay_refund_id IS
  'Razorpay refund id (rfnd_...) when a real refund was initiated via the API; NULL for bookkeeping-only/manual refunds. refunds.status: pending = awaiting admin, approved = refund initiated at Razorpay (settling), processed = Razorpay reports processed or admin recorded manual completion, rejected = admin declined / superseded.';

-- ----------------------------------------------------------------------------
-- student_connect_pricing — brief category CHECK (safe re-assert)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.student_connect_pricing'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%category%'
  LOOP
    EXECUTE format('ALTER TABLE public.student_connect_pricing DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE public.student_connect_pricing
  ADD CONSTRAINT student_connect_pricing_category_check
    CHECK (category IS NULL OR category IN (
      'admission_process', 'course_branch_selection', 'placements_careers',
      'campus_life', 'hostel_accommodation', 'scholarships_fees',
      'faculty_academics', 'internships', 'personal_experience', 'other'
    ));

-- ----------------------------------------------------------------------------
-- student_connect_subscription_plans — admin-defined minute plans
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_subscription_plans (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  -- NULL = valid for mentors of every college.
  college_id       uuid REFERENCES public.colleges (id) ON DELETE CASCADE,
  price_paise      int NOT NULL CHECK (price_paise > 0),
  validity_days    int NOT NULL CHECK (validity_days BETWEEN 1 AND 3650),
  included_minutes int NOT NULL CHECK (included_minutes BETWEEN 1 AND 100000),
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_subscription_plans IS
  'Admin-defined prepaid-minute plans (018). No plan is seeded; subscription purchase refuses until an admin creates an active plan and enables subscriptions in settings. Service-role only.';

CREATE INDEX IF NOT EXISTS idx_sc_sub_plans_college_active
  ON public.student_connect_subscription_plans (college_id, is_active);

DROP TRIGGER IF EXISTS trg_sc_sub_plans_set_updated_at ON public.student_connect_subscription_plans;
CREATE TRIGGER trg_sc_sub_plans_set_updated_at
  BEFORE UPDATE ON public.student_connect_subscription_plans
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_subscription_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_subscription_plans FROM anon, authenticated;
GRANT ALL ON public.student_connect_subscription_plans TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_subscriptions — a student's purchased minutes
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL,
  plan_id       uuid NOT NULL REFERENCES public.student_connect_subscription_plans (id) ON DELETE RESTRICT,
  -- Copied from the plan at purchase; NULL = all colleges.
  college_id    uuid REFERENCES public.colleges (id) ON DELETE SET NULL,
  payment_id    uuid REFERENCES public.payments (id) ON DELETE SET NULL,
  minutes_total int NOT NULL CHECK (minutes_total > 0),
  minutes_used  int NOT NULL DEFAULT 0
    CHECK (minutes_used >= 0 AND minutes_used <= minutes_total),
  -- NULL until payment is verified; then starts_at = activation time,
  -- expires_at = starts_at + plan validity_days.
  starts_at     timestamptz,
  expires_at    timestamptz,
  status        text NOT NULL DEFAULT 'payment_pending'
    CHECK (status IN ('payment_pending', 'active', 'expired', 'cancelled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_subscriptions IS
  'Purchased subscription minutes (018). Activated only after server-side Razorpay verification (or webhook capture); minutes are deducted with a conditional update so concurrent bookings cannot overspend. Expiry is evaluated lazily by the backend (no scheduler). Service-role only.';

CREATE INDEX IF NOT EXISTS idx_sc_subscriptions_user_status
  ON public.student_connect_subscriptions (user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_subscriptions_status_expires
  ON public.student_connect_subscriptions (status, expires_at);

DROP TRIGGER IF EXISTS trg_sc_subscriptions_set_updated_at ON public.student_connect_subscriptions;
CREATE TRIGGER trg_sc_subscriptions_set_updated_at
  BEFORE UPDATE ON public.student_connect_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_subscriptions FROM anon, authenticated;
GRANT ALL ON public.student_connect_subscriptions TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_consultations — premium bookings
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_consultations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Human booking id, e.g. SC-2026-K7QX2M (backend-generated, unique).
  booking_code      text NOT NULL UNIQUE,
  user_id           uuid NOT NULL,
  mentor_id         uuid NOT NULL REFERENCES public.student_connect_mentors (id) ON DELETE RESTRICT,
  college_id        uuid NOT NULL REFERENCES public.colleges (id) ON DELETE RESTRICT,
  category          text NOT NULL CHECK (category IN (
    'admission_process', 'course_branch_selection', 'placements_careers',
    'campus_life', 'hostel_accommodation', 'scholarships_fees',
    'faculty_academics', 'internships', 'personal_experience', 'other'
  )),
  query             text NOT NULL CHECK (char_length(query) BETWEEN 1 AND 5000),
  duration_model    text NOT NULL
    CHECK (duration_model IN ('per_minute', 'thirty_min', 'hourly', 'subscription')),
  duration_minutes  int NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
  -- Server-side snapshot, integer paise. Paid bookings: amount charged.
  -- Subscription bookings: gross value of minutes consumed (pro-rata).
  price_paise       int NOT NULL CHECK (price_paise >= 0),
  commission_percent numeric(5, 2) NOT NULL
    CHECK (commission_percent >= 0 AND commission_percent <= 100),
  mentor_earning_paise int NOT NULL CHECK (mentor_earning_paise >= 0),
  payment_id        uuid REFERENCES public.payments (id) ON DELETE SET NULL,
  subscription_id   uuid REFERENCES public.student_connect_subscriptions (id) ON DELETE SET NULL,
  status            text NOT NULL DEFAULT 'payment_pending' CHECK (status IN (
    'payment_pending', 'confirmed', 'mentor_notified', 'accepted',
    'contact_pending', 'consultation_started', 'completed', 'cancelled',
    'expired', 'refund_pending', 'refunded', 'sla_breached'
  )),
  -- Status to restore if an admin rejects a pending refund.
  status_before_refund text,
  sla_deadline_at   timestamptz,
  mentor_notified_at timestamptz,
  accepted_at       timestamptz,
  consultation_started_at timestamptz,
  completed_at      timestamptz,
  user_confirmed_at timestamptz,
  cancelled_at      timestamptz,
  cancel_reason     text,
  refund_id         uuid REFERENCES public.refunds (id) ON DELETE SET NULL,
  conversation_id   uuid REFERENCES public.conversations (id) ON DELETE SET NULL,
  reassigned_from_mentor_id uuid REFERENCES public.student_connect_mentors (id) ON DELETE SET NULL,
  meeting_url       text,
  reminder_sent_at  timestamptz,
  sla_breached_at   timestamptz,
  -- Subscription minutes given back at most once (decline/cancel/breach/refund).
  subscription_minutes_restored_at timestamptz,
  -- Client Idempotency-Key for booking creation (unique per user).
  idempotency_key   text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_consultations IS
  'Premium Student Connect bookings (018). Price/commission/earning are server-side snapshots in integer paise; the frontend never supplies them. SLA: mentor must start the consultation by sla_deadline_at (confirmation + settings.sla_hours, default 4h) or the booking breaches. Service-role only; strict backend RBAC.';

CREATE UNIQUE INDEX IF NOT EXISTS sc_consultations_idempotency_unique
  ON public.student_connect_consultations (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sc_consultations_mentor_status
  ON public.student_connect_consultations (mentor_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_consultations_user_status
  ON public.student_connect_consultations (user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_consultations_status_deadline
  ON public.student_connect_consultations (status, sla_deadline_at);
CREATE INDEX IF NOT EXISTS idx_sc_consultations_college
  ON public.student_connect_consultations (college_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_consultations_payment
  ON public.student_connect_consultations (payment_id);

DROP TRIGGER IF EXISTS trg_sc_consultations_set_updated_at ON public.student_connect_consultations;
CREATE TRIGGER trg_sc_consultations_set_updated_at
  BEFORE UPDATE ON public.student_connect_consultations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_consultations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_consultations FROM anon, authenticated;
GRANT ALL ON public.student_connect_consultations TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_consultation_events — append-only booking history
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_consultation_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id uuid NOT NULL REFERENCES public.student_connect_consultations (id) ON DELETE CASCADE,
  actor_id        uuid,
  action          text NOT NULL,
  from_status     text,
  to_status       text,
  reason          text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_consultation_events IS
  'Append-only history of premium consultation transitions (created, payment_confirmed, accepted, started, completed, declined, cancelled, sla_reminder, sla_breached, reassigned, refund_requested, refunded, expired, reviewed, ...). Service-role only.';

CREATE INDEX IF NOT EXISTS idx_sc_consultation_events_consultation
  ON public.student_connect_consultation_events (consultation_id, created_at DESC);

ALTER TABLE public.student_connect_consultation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_consultation_events FROM anon, authenticated;
GRANT ALL ON public.student_connect_consultation_events TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_payouts — manual payout records (no transfer infra)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_payouts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mentor_id    uuid NOT NULL REFERENCES public.student_connect_mentors (id) ON DELETE RESTRICT,
  amount_paise int NOT NULL CHECK (amount_paise > 0),
  status       text NOT NULL DEFAULT 'processed'
    CHECK (status IN ('pending', 'processed', 'failed')),
  method_note  text,
  processed_by uuid,
  processed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_payouts IS
  'Admin-recorded MANUAL mentor payouts (018). The platform does not transfer money: an admin pays the mentor outside the platform (UPI/bank) and records it here; linked earnings flip to paid. Service-role only.';

CREATE INDEX IF NOT EXISTS idx_sc_payouts_mentor
  ON public.student_connect_payouts (mentor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_payouts_status
  ON public.student_connect_payouts (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_sc_payouts_set_updated_at ON public.student_connect_payouts;
CREATE TRIGGER trg_sc_payouts_set_updated_at
  BEFORE UPDATE ON public.student_connect_payouts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_payouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_payouts FROM anon, authenticated;
GRANT ALL ON public.student_connect_payouts TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_earnings — one row per completed consultation
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_earnings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mentor_id       uuid NOT NULL REFERENCES public.student_connect_mentors (id) ON DELETE RESTRICT,
  consultation_id uuid NOT NULL UNIQUE
    REFERENCES public.student_connect_consultations (id) ON DELETE CASCADE,
  gross_paise     int NOT NULL CHECK (gross_paise >= 0),
  commission_paise int NOT NULL CHECK (commission_paise >= 0),
  net_paise       int NOT NULL CHECK (net_paise >= 0),
  status          text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'payable', 'paid', 'reversed')),
  payout_id       uuid REFERENCES public.student_connect_payouts (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (gross_paise = commission_paise + net_paise)
);

COMMENT ON TABLE public.student_connect_earnings IS
  'Mentor earnings per completed consultation (018), created on completion from the booking snapshots. pending until the student confirms (or 72h pass with no refund request), then payable; paid when an admin records a manual payout; reversed if the consultation is refunded before payout. Service-role only.';

CREATE INDEX IF NOT EXISTS idx_sc_earnings_mentor_status
  ON public.student_connect_earnings (mentor_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_earnings_status
  ON public.student_connect_earnings (status, created_at);

DROP TRIGGER IF EXISTS trg_sc_earnings_set_updated_at ON public.student_connect_earnings;
CREATE TRIGGER trg_sc_earnings_set_updated_at
  BEFORE UPDATE ON public.student_connect_earnings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.student_connect_earnings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_earnings FROM anon, authenticated;
GRANT ALL ON public.student_connect_earnings TO service_role;

-- ----------------------------------------------------------------------------
-- student_connect_reviews — one review per completed consultation
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_connect_reviews (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id uuid NOT NULL UNIQUE
    REFERENCES public.student_connect_consultations (id) ON DELETE CASCADE,
  mentor_id       uuid NOT NULL REFERENCES public.student_connect_mentors (id) ON DELETE CASCADE,
  reviewer_id     uuid NOT NULL,
  rating          int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body            text CHECK (body IS NULL OR char_length(body) <= 2000),
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.student_connect_reviews IS
  'Student reviews of completed premium consultations (018), one per consultation. Backend recomputes student_connect_mentors.rating_avg/rating_count on insert. Service-role only.';

CREATE INDEX IF NOT EXISTS idx_sc_reviews_mentor
  ON public.student_connect_reviews (mentor_id, created_at DESC);

ALTER TABLE public.student_connect_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_connect_reviews FROM anon, authenticated;
GRANT ALL ON public.student_connect_reviews TO service_role;

-- ----------------------------------------------------------------------------
-- conversations.student_connect_consultation_id — add the FK (guarded)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.conversations'::regclass
      AND conname = 'conversations_sc_consultation_fk'
  ) THEN
    BEGIN
      ALTER TABLE public.conversations
        ADD CONSTRAINT conversations_sc_consultation_fk
          FOREIGN KEY (student_connect_consultation_id)
          REFERENCES public.student_connect_consultations (id) ON DELETE SET NULL;
    EXCEPTION WHEN foreign_key_violation THEN
      RAISE NOTICE 'conversations.student_connect_consultation_id has orphan values; FK not added. Clean them up and re-run 018.';
    END;
  END IF;
END $$;

COMMENT ON COLUMN public.conversations.student_connect_consultation_id IS
  'Premium consultation this thread belongs to (kind=student_connect_premium), created server-side on booking confirmation. FK to student_connect_consultations added by 018 (guarded).';

CREATE INDEX IF NOT EXISTS idx_conversations_sc_consultation
  ON public.conversations (student_connect_consultation_id);
