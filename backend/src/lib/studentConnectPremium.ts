/**
 * Verified Student Connect Stage B (migration 018) — premium
 * consultations core: booking state machine helpers shared by
 * routes/studentConnect.ts and the Razorpay webhook/verify branches in
 * routes/payments.ts.
 *
 * Design decisions (documented for the frontend/admin stages):
 * - Money is integer paise, resolved server-side from 017 pricing and
 *   snapshotted on the consultation. A NULL price OR a NULL
 *   commission_percent means "not configured": booking refuses (503)
 *   rather than inventing a price or a commission (admins may set
 *   commission explicitly to 0).
 * - Confirmation is one conditional update payment_pending ->
 *   mentor_notified: payment verified (or subscription minutes
 *   deducted, or a configured zero price), sla_deadline_at =
 *   confirmation + settings.sla_hours (default 4h), conversation
 *   (kind='student_connect_premium') created, mentor notified with the
 *   full booking details. 'confirmed' exists in the DB CHECK for the
 *   brief's vocabulary but is not a resting state.
 * - Mentor accept stamps accepted_at and moves to 'contact_pending'
 *   (accepted, awaiting contact/start). The SLA is met only by
 *   STARTING by the deadline: mentor_notified / accepted /
 *   contact_pending past sla_deadline_at breach.
 * - Earnings are created on completion as 'pending', become 'payable'
 *   when the student confirms (or 72h after completion with no refund
 *   request, released by the SLA sweep), 'paid' when an admin records
 *   a manual payout, 'reversed' if refunded before payout. There is
 *   no money-transfer infrastructure — payouts are admin records of
 *   out-of-platform payment.
 * - Refunds: a refunds row is always created for paid bookings. Admin
 *   processing attempts a REAL Razorpay refund
 *   (lib/razorpay.refundRazorpayPayment); when Razorpay is
 *   unconfigured or errors, the row stays 'pending' and the API says
 *   so honestly. Subscription bookings are refunded by restoring
 *   minutes (at most once), never by inventing a cash refund.
 * - Overlap guard: a mentor may hold at most MAX_ACTIVE_PER_MENTOR
 *   uncompleted premium bookings (mentor_notified / accepted /
 *   contact_pending / consultation_started); additionally only one
 *   consultation may be in 'consultation_started' at a time (enforced
 *   at /start). Bookings are SLA-window bookings, not fixed-time
 *   appointments, so a queue cap + single live session is the
 *   defensible conflict rule.
 * - SLA/reminder/expiry/earning-release run lazily on consultation
 *   reads/lists and via POST /admin/sla-sweep. There is no scheduler
 *   in this codebase; a cron hitting the sweep endpoint is the
 *   production follow-up. All transitions are conditional updates, so
 *   lazy evaluation and the sweep are idempotent and race-safe.
 * - Admin notifications: SUPER_ADMIN_EMAILS carries no user ids, so
 *   admins cannot be in-app notified. Admin-attention states
 *   (refund_pending, sla_breached, declined) surface in
 *   GET /admin/analytics `alerts` and the admin consultation queue.
 */
import crypto from 'node:crypto';
import { notify } from './notifications';
import { refundRazorpayPayment } from './razorpay';
import { getCollegeNames } from './networking';
import {
  STUDENT_CONNECT_CATEGORY_LABELS,
  getSettings,
  publicMentor,
  type Row,
  type Sb,
  type StudentConnectCategory,
} from './studentConnect';

export type { Row, Sb };

export const CONSULTATION_STATUSES = [
  'payment_pending',
  'confirmed',
  'mentor_notified',
  'accepted',
  'contact_pending',
  'consultation_started',
  'completed',
  'cancelled',
  'expired',
  'refund_pending',
  'refunded',
  'sla_breached',
] as const;

/** Uncompleted bookings counting against the mentor queue cap. */
export const ACTIVE_CONSULTATION_STATUSES = [
  'mentor_notified',
  'confirmed',
  'accepted',
  'contact_pending',
  'consultation_started',
] as const;

/** Statuses that breach when the SLA deadline passes without a start. */
export const SLA_TRACKED_STATUSES = ['mentor_notified', 'confirmed', 'accepted', 'contact_pending'] as const;

export const TERMINAL_CONSULTATION_STATUSES = ['completed', 'cancelled', 'expired', 'refunded'] as const;

export const PER_MINUTE_MIN_MINUTES = 5;
export const PER_MINUTE_MAX_MINUTES = 120;
export const SUBSCRIPTION_MIN_MINUTES = 5;
export const SUBSCRIPTION_MAX_MINUTES = 120;
export const MAX_ACTIVE_PER_MENTOR = 5;
export const PAYMENT_PENDING_EXPIRY_HOURS = 24;
export const EARNING_RELEASE_HOURS = 72;
export const BOOKING_DEDUPE_WINDOW_MINUTES = 30;

/** Human booking id, e.g. SC-2026-K7QX2M (unambiguous alphabet). */
export function generateBookingCode(now = new Date()): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let suffix = '';
  const bytes = crypto.randomBytes(6);
  for (const byte of bytes) suffix += alphabet[byte % alphabet.length];
  return `SC-${now.getUTCFullYear()}-${suffix}`;
}

/** Commission split in paise; commission rounded, net is the remainder. */
export function commissionSplit(
  grossPaise: number,
  commissionPercent: number,
): { commission_paise: number; net_paise: number } {
  const commission = Math.round((grossPaise * commissionPercent) / 100);
  return { commission_paise: commission, net_paise: grossPaise - commission };
}

function num(value: unknown): number {
  return typeof value === 'number' ? value : Number(value ?? 0);
}

function timeMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

// ---------------------------------------------------------------------------
// Loaders + events
// ---------------------------------------------------------------------------

export async function loadConsultation(sb: Sb, consultationId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connect_consultations')
    .select('*')
    .eq('id', consultationId)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

export async function loadScMentor(sb: Sb, mentorId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connect_mentors')
    .select('*')
    .eq('id', mentorId)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

export interface ConsultationEventInput {
  consultationId: string;
  actorId: string | null;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason?: string | null;
  metadata?: Row;
}

/** Append-only history; best-effort like mentor events (never break the action). */
export async function writeConsultationEvent(sb: Sb, event: ConsultationEventInput): Promise<void> {
  try {
    const { error } = await sb.from('student_connect_consultation_events').insert({
      consultation_id: event.consultationId,
      actor_id: event.actorId,
      action: event.action,
      from_status: event.fromStatus,
      to_status: event.toStatus,
      reason: event.reason ?? null,
      metadata: event.metadata ?? {},
    });
    if (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to write student connect consultation event', {
        consultationId: event.consultationId,
        action: event.action,
        error: error.message,
      });
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Failed to write student connect consultation event', {
      consultationId: event.consultationId,
      action: event.action,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Conditional status transition: updates only while the row is still in
 * one of `fromStatuses`. Returns the updated row, or null when another
 * actor already moved it (callers answer 409 / treat as idempotent).
 */
export async function transitionConsultation(
  sb: Sb,
  consultationId: string,
  fromStatuses: readonly string[],
  updates: Row,
): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connect_consultations')
    .update(updates)
    .eq('id', consultationId)
    .in('status', [...fromStatuses])
    .select()
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

// ---------------------------------------------------------------------------
// Mapping (participant/admin views; mentor private fields never included)
// ---------------------------------------------------------------------------

export type ConsultationViewer = 'user' | 'mentor' | 'admin';

export function slaFields(row: Row, now = new Date()): Row {
  const deadlineMs = timeMs(row.sla_deadline_at);
  const status = String(row.status ?? '');
  let slaStatus: string;
  if (row.sla_breached_at || status === 'sla_breached') slaStatus = 'breached';
  else if (deadlineMs === null) slaStatus = 'not_started';
  else if (status === 'consultation_started' || status === 'completed') slaStatus = 'met';
  else if ((SLA_TRACKED_STATUSES as readonly string[]).includes(status)) {
    slaStatus = now.getTime() > deadlineMs ? 'breached' : 'awaiting_mentor';
  } else slaStatus = 'closed';
  const awaiting = slaStatus === 'awaiting_mentor' && deadlineMs !== null;
  return {
    sla_status: slaStatus,
    seconds_remaining: awaiting ? Math.max(0, Math.floor((deadlineMs - now.getTime()) / 1000)) : null,
    is_overdue: slaStatus === 'breached',
  };
}

/**
 * Batch-map consultations for a viewer. The mentor side is always the
 * public whitelist; the student side (mentor/admin viewers only) is a
 * participant summary from student_profiles (name/course/branch/year —
 * booking a mentor is the student's consent to share these with that
 * mentor; email/phone never included). Payment details go to the
 * paying user and admins, never to the mentor.
 */
export async function mapConsultations(
  sb: Sb,
  rows: Row[],
  viewer: ConsultationViewer,
): Promise<Row[]> {
  if (rows.length === 0) return [];
  const mentorIds = [...new Set(rows.map((r) => r.mentor_id as string).filter(Boolean))];
  const collegeIds = [...new Set(rows.map((r) => r.college_id as string).filter(Boolean))];
  const userIds = [...new Set(rows.map((r) => r.user_id as string).filter(Boolean))];
  const paymentIds = [...new Set(rows.map((r) => r.payment_id as string).filter(Boolean))];

  const [mentorsRes, collegeNames, profilesRes, paymentsRes] = await Promise.all([
    mentorIds.length
      ? sb.from('student_connect_mentors').select('*').in('id', mentorIds)
      : Promise.resolve({ data: [] as Row[], error: null }),
    getCollegeNames(sb, collegeIds),
    viewer === 'user'
      ? Promise.resolve({ data: [] as Row[], error: null })
      : sb.from('student_profiles').select('*').in('user_id', userIds),
    viewer === 'mentor' || paymentIds.length === 0
      ? Promise.resolve({ data: [] as Row[], error: null })
      : sb.from('payments').select('*').in('id', paymentIds),
  ]);
  if (mentorsRes.error) throw mentorsRes.error;
  if (profilesRes.error) throw profilesRes.error;
  if (paymentsRes.error) throw paymentsRes.error;

  const mentorsById = new Map<string, Row>();
  for (const m of (mentorsRes.data ?? []) as Row[]) mentorsById.set(m.id as string, m);
  const profilesByUser = new Map<string, Row>();
  for (const p of (profilesRes.data ?? []) as Row[]) profilesByUser.set(p.user_id as string, p);
  const paymentsById = new Map<string, Row>();
  for (const p of (paymentsRes.data ?? []) as Row[]) paymentsById.set(p.id as string, p);

  const now = new Date();
  return rows.map((r) => {
    const mentor = mentorsById.get(r.mentor_id as string);
    const out: Row = {
      id: r.id,
      booking_code: r.booking_code,
      user_id: r.user_id,
      mentor_id: r.mentor_id,
      mentor: mentor
        ? publicMentor(mentor, { collegeName: collegeNames.get(mentor.college_id as string) ?? null })
        : null,
      college_id: r.college_id,
      college_name: collegeNames.get(r.college_id as string) ?? null,
      category: r.category,
      category_label:
        STUDENT_CONNECT_CATEGORY_LABELS[r.category as StudentConnectCategory] ?? r.category,
      query: r.query,
      duration_model: r.duration_model,
      duration_minutes: r.duration_minutes,
      price_paise: r.price_paise,
      commission_percent: r.commission_percent,
      mentor_earning_paise: r.mentor_earning_paise,
      subscription_id: r.subscription_id ?? null,
      status: r.status,
      sla_deadline_at: r.sla_deadline_at ?? null,
      mentor_notified_at: r.mentor_notified_at ?? null,
      accepted_at: r.accepted_at ?? null,
      consultation_started_at: r.consultation_started_at ?? null,
      completed_at: r.completed_at ?? null,
      user_confirmed_at: r.user_confirmed_at ?? null,
      cancelled_at: r.cancelled_at ?? null,
      cancel_reason: r.cancel_reason ?? null,
      refund_id: r.refund_id ?? null,
      conversation_id: r.conversation_id ?? null,
      meeting_url: r.meeting_url ?? null,
      sla_breached_at: r.sla_breached_at ?? null,
      created_at: r.created_at ?? null,
      updated_at: r.updated_at ?? null,
      ...slaFields(r, now),
    };
    if (viewer !== 'user') {
      const profile = profilesByUser.get(r.user_id as string);
      out.student = {
        user_id: r.user_id,
        full_name: profile?.full_name ?? null,
        course: profile?.course ?? null,
        branch: profile?.branch ?? null,
        academic_year: profile?.academic_year ?? null,
      };
    }
    if (viewer !== 'mentor') {
      const payment = r.payment_id ? paymentsById.get(r.payment_id as string) : undefined;
      out.payment = payment
        ? {
            id: payment.id,
            status: payment.status,
            amount: payment.amount,
            currency: payment.currency,
            razorpay_order_id: payment.razorpay_order_id ?? null,
            razorpay_payment_id: payment.razorpay_payment_id ?? null,
            verified_at: payment.verified_at ?? null,
          }
        : null;
    }
    return out;
  });
}

export async function mapConsultation(
  sb: Sb,
  row: Row,
  viewer: ConsultationViewer,
): Promise<Row> {
  const [mapped] = await mapConsultations(sb, [row], viewer);
  return mapped;
}

// ---------------------------------------------------------------------------
// Conversation + confirmation (paid / subscription / zero-price)
// ---------------------------------------------------------------------------

/** Create the premium thread once; returns the conversation id. */
export async function ensurePremiumConversation(
  sb: Sb,
  consultation: Row,
  mentorUserId: string,
): Promise<string> {
  if (consultation.conversation_id) return consultation.conversation_id as string;
  const { data: conv, error: convError } = await sb
    .from('conversations')
    .insert({
      kind: 'student_connect_premium',
      student_connect_consultation_id: consultation.id,
    })
    .select()
    .single();
  if (convError) throw convError;
  const conversation = conv as Row;
  const { error: joinError } = await sb.from('conversation_participants').insert([
    { conversation_id: conversation.id, user_id: consultation.user_id },
    { conversation_id: conversation.id, user_id: mentorUserId },
  ]);
  if (joinError) throw joinError;
  const { error: updateError } = await sb
    .from('student_connect_consultations')
    .update({ conversation_id: conversation.id })
    .eq('id', consultation.id as string);
  if (updateError) throw updateError;
  consultation.conversation_id = conversation.id;
  return conversation.id as string;
}

async function notifyMentorOfBooking(sb: Sb, consultation: Row, mentor: Row): Promise<void> {
  const [collegeNames, profileRes] = await Promise.all([
    getCollegeNames(sb, [consultation.college_id as string]),
    sb
      .from('student_profiles')
      .select('*')
      .eq('user_id', consultation.user_id as string)
      .maybeSingle(),
  ]);
  const profile = (profileRes.data as Row | null) ?? null;
  const categoryLabel =
    STUDENT_CONNECT_CATEGORY_LABELS[consultation.category as StudentConnectCategory] ??
    String(consultation.category);
  const deadline = consultation.sla_deadline_at
    ? new Date(consultation.sla_deadline_at as string).toISOString()
    : null;
  await notify(sb, mentor.user_id as string, {
    type: 'student_connect',
    title: `New premium consultation ${String(consultation.booking_code)}`,
    body:
      `${String(profile?.full_name ?? 'A student')} booked a ${String(consultation.duration_minutes)}-minute ` +
      `consultation (${categoryLabel}) at ${collegeNames.get(consultation.college_id as string) ?? 'your college'}` +
      `${profile?.branch ? `, department ${String(profile.branch)}` : ''}. ` +
      `Question: ${String(consultation.query).slice(0, 300)} ` +
      `Please start by ${deadline ?? 'the SLA deadline'} (booking ${String(consultation.booking_code)}).`,
    link: '/student-connect/mentor/consultations',
    metadata: {
      consultation_id: consultation.id,
      booking_code: consultation.booking_code,
      category: consultation.category,
      duration_minutes: consultation.duration_minutes,
      sla_deadline_at: consultation.sla_deadline_at ?? null,
      conversation_id: consultation.conversation_id ?? null,
    },
  });
}

/**
 * Confirm a booking whose payment/subscription/zero-price is settled:
 * payment_pending -> mentor_notified with SLA deadline, conversation
 * and notifications. Idempotent — an already-confirmed (or further
 * advanced) consultation is returned unchanged, so verify + webhook
 * can race safely. `confirmedAt` anchors the SLA (payment verified_at
 * for paid bookings; booking time for subscription/zero-price).
 */
export async function confirmConsultation(
  sb: Sb,
  consultationId: string,
  opts: { paymentId?: string | null; confirmedAt?: Date; actorId?: string | null; via: string },
): Promise<Row | null> {
  const existing = await loadConsultation(sb, consultationId);
  if (!existing) return null;
  if (existing.status !== 'payment_pending') {
    // Paid after the booking expired/was cancelled (stale checkout):
    // never resurrect it — queue the money for refund instead.
    if (
      (existing.status === 'expired' || existing.status === 'cancelled') &&
      opts.paymentId &&
      !existing.refund_id
    ) {
      const withPayment = { ...existing, payment_id: opts.paymentId };
      const outcome = await ensureConsultationRefund(sb, withPayment, {
        reason: `Payment captured for ${String(existing.status)} booking ${String(existing.booking_code)}`,
        attemptRazorpay: false,
      });
      if (outcome.refund) {
        await transitionConsultation(sb, consultationId, ['expired', 'cancelled'], {
          status: 'refund_pending',
          payment_id: opts.paymentId,
          refund_id: outcome.refund.id,
          status_before_refund: String(existing.status),
        });
        await writeConsultationEvent(sb, {
          consultationId,
          actorId: opts.actorId ?? null,
          action: 'refund_requested',
          fromStatus: String(existing.status),
          toStatus: 'refund_pending',
          reason: 'Payment captured after booking closed',
          metadata: { via: opts.via },
        });
        return loadConsultation(sb, consultationId);
      }
    }
    // Already confirmed/advanced: make sure the thread exists, then no-op.
    if ((ACTIVE_CONSULTATION_STATUSES as readonly string[]).includes(String(existing.status))) {
      const mentor = await loadScMentor(sb, existing.mentor_id as string);
      if (mentor) await ensurePremiumConversation(sb, existing, mentor.user_id as string);
    }
    return existing;
  }
  const settings = await getSettings(sb);
  const confirmedAt = opts.confirmedAt ?? new Date();
  const deadline = new Date(confirmedAt.getTime() + settings.sla_hours * 60 * 60 * 1000);
  const updated = await transitionConsultation(sb, consultationId, ['payment_pending'], {
    status: 'mentor_notified',
    payment_id: opts.paymentId ?? existing.payment_id ?? null,
    sla_deadline_at: deadline.toISOString(),
    mentor_notified_at: new Date().toISOString(),
  });
  if (!updated) {
    // Lost the race to verify/webhook; return the winner's row.
    return loadConsultation(sb, consultationId);
  }
  const mentor = await loadScMentor(sb, updated.mentor_id as string);
  if (mentor) {
    await ensurePremiumConversation(sb, updated, mentor.user_id as string);
    await notifyMentorOfBooking(sb, updated, mentor);
  }
  await writeConsultationEvent(sb, {
    consultationId,
    actorId: opts.actorId ?? null,
    action: 'payment_confirmed',
    fromStatus: 'payment_pending',
    toStatus: 'mentor_notified',
    metadata: { via: opts.via, sla_deadline_at: deadline.toISOString(), sla_hours: settings.sla_hours },
  });
  await notify(sb, updated.user_id as string, {
    type: 'student_connect',
    title: `Consultation ${String(updated.booking_code)} confirmed`,
    body:
      `Your premium consultation is confirmed. The mentor must start within ` +
      `${settings.sla_hours} hour(s), by ${deadline.toISOString()}.`,
    link: '/student-connect/consultations',
    metadata: { consultation_id: consultationId, booking_code: updated.booking_code },
  });
  return updated;
}

/**
 * Activate a paid subscription (payment_pending -> active). Idempotent.
 * starts_at = activation, expires_at = + plan validity_days.
 */
export async function activateSubscription(
  sb: Sb,
  subscriptionId: string,
  opts: { paymentId?: string | null; actorId?: string | null; via: string },
): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connect_subscriptions')
    .select('*')
    .eq('id', subscriptionId)
    .maybeSingle();
  if (error) throw error;
  const sub = (data as Row | null) ?? null;
  if (!sub) return null;
  if (sub.status !== 'payment_pending') return sub;
  const { data: planData, error: planError } = await sb
    .from('student_connect_subscription_plans')
    .select('*')
    .eq('id', sub.plan_id as string)
    .maybeSingle();
  if (planError) throw planError;
  const plan = (planData as Row | null) ?? null;
  const validityDays = plan ? num(plan.validity_days) : 0;
  const startsAt = new Date();
  const expiresAt = new Date(startsAt.getTime() + validityDays * 24 * 60 * 60 * 1000);
  const { data: updated, error: updateError } = await sb
    .from('student_connect_subscriptions')
    .update({
      status: 'active',
      payment_id: opts.paymentId ?? sub.payment_id ?? null,
      starts_at: startsAt.toISOString(),
      expires_at: expiresAt.toISOString(),
    })
    .eq('id', subscriptionId)
    .eq('status', 'payment_pending')
    .select()
    .maybeSingle();
  if (updateError) throw updateError;
  if (!updated) {
    const { data: again } = await sb
      .from('student_connect_subscriptions')
      .select('*')
      .eq('id', subscriptionId)
      .maybeSingle();
    return (again as Row | null) ?? null;
  }
  await notify(sb, sub.user_id as string, {
    type: 'student_connect',
    title: 'Student Connect subscription active',
    body: `${String(sub.minutes_total)} consultation minutes are available until ${expiresAt.toISOString()}.`,
    link: '/student-connect/my?section=subscriptions',
    metadata: { subscription_id: subscriptionId, via: opts.via },
  });
  return updated as Row;
}

// ---------------------------------------------------------------------------
// Refunds + subscription-minute restoration
// ---------------------------------------------------------------------------

/**
 * Give subscription minutes back at most once per consultation
 * (guarded by subscription_minutes_restored_at). Returns minutes
 * restored (0 when not a subscription booking / already restored).
 * Minutes are restored even if the subscription has since expired —
 * the balance is honest; expiry still gates new bookings.
 */
export async function restoreSubscriptionMinutes(sb: Sb, consultation: Row): Promise<number> {
  if (!consultation.subscription_id || consultation.subscription_minutes_restored_at) return 0;
  const minutes = num(consultation.duration_minutes);
  const { data: claimed, error: claimError } = await sb
    .from('student_connect_consultations')
    .update({ subscription_minutes_restored_at: new Date().toISOString() })
    .eq('id', consultation.id as string)
    .is('subscription_minutes_restored_at', null)
    .select()
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return 0;
  const { data: subData, error: subError } = await sb
    .from('student_connect_subscriptions')
    .select('*')
    .eq('id', consultation.subscription_id as string)
    .maybeSingle();
  if (subError) throw subError;
  const sub = (subData as Row | null) ?? null;
  if (!sub) return 0;
  const newUsed = Math.max(0, num(sub.minutes_used) - minutes);
  const { error: updateError } = await sb
    .from('student_connect_subscriptions')
    .update({ minutes_used: newUsed })
    .eq('id', sub.id as string)
    .eq('minutes_used', sub.minutes_used as number);
  if (updateError) throw updateError;
  consultation.subscription_minutes_restored_at = new Date().toISOString();
  return minutes;
}

export interface RefundOutcome {
  refund: Row | null;
  minutes_restored: number;
  /** True when a real Razorpay refund was initiated by this call. */
  razorpay_initiated: boolean;
  razorpay_status: string | null;
  error: string | null;
}

/**
 * Ensure a pending refund exists for a paid consultation (or restore
 * subscription minutes). Does NOT change the consultation status —
 * callers transition to refund_pending/refunded/cancelled and stamp
 * refund_id / status_before_refund. With `attemptRazorpay`, a real
 * Razorpay refund is initiated: refunds.status becomes 'approved'
 * (settling) or 'processed' per Razorpay's answer, and
 * razorpay_refund_id is recorded. Unconfigured/failed Razorpay leaves
 * the row 'pending' with an honest error string.
 */
export async function ensureConsultationRefund(
  sb: Sb,
  consultation: Row,
  opts: { reason: string; attemptRazorpay: boolean },
): Promise<RefundOutcome> {
  if (consultation.subscription_id && !consultation.payment_id) {
    const minutes = await restoreSubscriptionMinutes(sb, consultation);
    return { refund: null, minutes_restored: minutes, razorpay_initiated: false, razorpay_status: null, error: null };
  }
  // Reuse an existing non-rejected refund row (idempotent retries).
  let refund: Row | null = null;
  if (consultation.refund_id) {
    const { data, error } = await sb
      .from('refunds')
      .select('*')
      .eq('id', consultation.refund_id as string)
      .maybeSingle();
    if (error) throw error;
    const existing = (data as Row | null) ?? null;
    if (existing && existing.status !== 'rejected') refund = existing;
  }
  let payment: Row | null = null;
  if (consultation.payment_id) {
    const { data, error } = await sb
      .from('payments')
      .select('*')
      .eq('id', consultation.payment_id as string)
      .maybeSingle();
    if (error) throw error;
    payment = (data as Row | null) ?? null;
  }
  const amount = payment ? num(payment.amount) : num(consultation.price_paise);
  if (!refund) {
    if (amount <= 0) {
      return { refund: null, minutes_restored: 0, razorpay_initiated: false, razorpay_status: null, error: null };
    }
    const { data, error } = await sb
      .from('refunds')
      .insert({
        payment_id: consultation.payment_id ?? null,
        user_id: consultation.user_id,
        amount,
        reason: opts.reason,
        status: 'pending',
      })
      .select()
      .single();
    if (error) throw error;
    refund = data as Row;
  }
  if (
    !opts.attemptRazorpay ||
    refund.status === 'processed' ||
    refund.status === 'approved' ||
    !payment?.razorpay_payment_id
  ) {
    return {
      refund,
      minutes_restored: 0,
      razorpay_initiated: false,
      razorpay_status: null,
      error:
        opts.attemptRazorpay && !payment?.razorpay_payment_id
          ? 'No Razorpay payment id on record; refund needs manual processing'
          : null,
    };
  }
  try {
    const result = await refundRazorpayPayment({
      paymentId: payment.razorpay_payment_id as string,
      amountPaise: num(refund.amount),
      notes: { consultation_id: String(consultation.id), booking_code: String(consultation.booking_code) },
    });
    if (!result) {
      return {
        refund,
        minutes_restored: 0,
        razorpay_initiated: false,
        razorpay_status: null,
        error: 'Razorpay is not configured; refund recorded for manual processing',
      };
    }
    const mappedStatus = result.status === 'processed' ? 'processed' : result.status === 'failed' ? 'pending' : 'approved';
    const { data: updated, error: updateError } = await sb
      .from('refunds')
      .update({ status: mappedStatus, razorpay_refund_id: result.id })
      .eq('id', refund.id as string)
      .select()
      .single();
    if (updateError) throw updateError;
    return {
      refund: updated as Row,
      minutes_restored: 0,
      razorpay_initiated: true,
      razorpay_status: result.status,
      error: result.status === 'failed' ? 'Razorpay reported the refund as failed; manual processing required' : null,
    };
  } catch (err) {
    return {
      refund,
      minutes_restored: 0,
      razorpay_initiated: false,
      razorpay_status: null,
      error: `Razorpay refund failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Reverse an unpaid earning (refund/cancel after completion). */
export async function reverseEarningIfUnpaid(sb: Sb, consultationId: string): Promise<boolean> {
  const { data, error } = await sb
    .from('student_connect_earnings')
    .select('*')
    .eq('consultation_id', consultationId)
    .maybeSingle();
  if (error) throw error;
  const earning = (data as Row | null) ?? null;
  // Reserved by a pending payout (payable + payout_id): leave it for
  // the admin to fail that payout first, so payout totals never drift.
  if (!earning || earning.status === 'paid' || earning.status === 'reversed' || earning.payout_id) return false;
  const { error: updateError } = await sb
    .from('student_connect_earnings')
    .update({ status: 'reversed' })
    .eq('id', earning.id as string)
    .in('status', ['pending', 'payable']);
  if (updateError) throw updateError;
  return true;
}

// ---------------------------------------------------------------------------
// Completion + earnings
// ---------------------------------------------------------------------------

/**
 * Create the earning row for a completed consultation (idempotent via
 * the UNIQUE consultation_id). 'payable' immediately when the student
 * has already confirmed, else 'pending' until confirm / 72h release.
 */
export async function ensureEarning(sb: Sb, consultation: Row): Promise<Row | null> {
  const { data: existingData, error: existingError } = await sb
    .from('student_connect_earnings')
    .select('*')
    .eq('consultation_id', consultation.id as string)
    .maybeSingle();
  if (existingError) throw existingError;
  const existing = (existingData as Row | null) ?? null;
  if (existing) {
    if (existing.status === 'pending' && consultation.user_confirmed_at) {
      const { data: updated, error } = await sb
        .from('student_connect_earnings')
        .update({ status: 'payable' })
        .eq('id', existing.id as string)
        .eq('status', 'pending')
        .select()
        .maybeSingle();
      if (error) throw error;
      return (updated as Row | null) ?? existing;
    }
    return existing;
  }
  const gross = num(consultation.price_paise);
  const { commission_paise, net_paise } = commissionSplit(gross, num(consultation.commission_percent));
  const { data, error } = await sb
    .from('student_connect_earnings')
    .insert({
      mentor_id: consultation.mentor_id,
      consultation_id: consultation.id,
      gross_paise: gross,
      commission_paise,
      net_paise,
      status: consultation.user_confirmed_at ? 'payable' : 'pending',
    })
    .select()
    .single();
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      const { data: again } = await sb
        .from('student_connect_earnings')
        .select('*')
        .eq('consultation_id', consultation.id as string)
        .maybeSingle();
      return (again as Row | null) ?? null;
    }
    throw error;
  }
  return data as Row;
}

/**
 * Move a consultation to completed (from accepted/contact_pending/
 * consultation_started, or mentor_notified when the mentor handled it
 * in chat without pressing start), stamp completion, create earnings,
 * notify the student to confirm + review. Conditional + idempotent:
 * returns null when the row is no longer completable.
 */
export async function completeConsultation(
  sb: Sb,
  consultation: Row,
  opts: { actorId: string; via: 'mentor' | 'user_confirm' | 'admin' },
): Promise<Row | null> {
  const nowIso = new Date().toISOString();
  const updates: Row = { status: 'completed', completed_at: consultation.completed_at ?? nowIso };
  if (opts.via === 'user_confirm') updates.user_confirmed_at = consultation.user_confirmed_at ?? nowIso;
  const updated = await transitionConsultation(
    sb,
    consultation.id as string,
    ['mentor_notified', 'confirmed', 'accepted', 'contact_pending', 'consultation_started'],
    updates,
  );
  if (!updated) return null;
  await ensureEarning(sb, updated);
  await writeConsultationEvent(sb, {
    consultationId: updated.id as string,
    actorId: opts.actorId,
    action: 'completed',
    fromStatus: String(consultation.status),
    toStatus: 'completed',
    metadata: { via: opts.via },
  });
  if (opts.via !== 'user_confirm') {
    await notify(sb, updated.user_id as string, {
      type: 'student_connect',
      title: `Consultation ${String(updated.booking_code)} completed`,
      body: 'Please confirm the consultation happened and leave a review for your mentor.',
      link: '/student-connect/consultations',
      metadata: { consultation_id: updated.id, booking_code: updated.booking_code },
    });
  }
  const mentor = await loadScMentor(sb, updated.mentor_id as string);
  if (mentor && opts.via === 'user_confirm') {
    await notify(sb, mentor.user_id as string, {
      type: 'student_connect',
      title: `Consultation ${String(updated.booking_code)} confirmed by student`,
      body: 'The student confirmed the consultation. Your earning is now payable.',
      link: '/student-connect/mentor/earnings',
      metadata: { consultation_id: updated.id, booking_code: updated.booking_code },
    });
  }
  return updated;
}

// ---------------------------------------------------------------------------
// SLA engine (lazy evaluation + admin sweep; all idempotent)
// ---------------------------------------------------------------------------

export interface SweepResult {
  reminders_sent: number;
  sla_breached: number;
  expired: number;
  earnings_released: number;
  subscriptions_expired: number;
}

async function evaluateConsultation(
  sb: Sb,
  row: Row,
  now: Date,
  settings: Awaited<ReturnType<typeof getSettings>>,
  result: SweepResult,
): Promise<Row> {
  const status = String(row.status);
  // Stale unpaid bookings expire; a paid-but-unverified row is left for
  // verify/webhook reconciliation rather than expired under the user.
  if (status === 'payment_pending') {
    const createdMs = timeMs(row.created_at);
    if (createdMs !== null && now.getTime() - createdMs > PAYMENT_PENDING_EXPIRY_HOURS * 3600_000) {
      let paid = false;
      if (row.payment_id) {
        const { data } = await sb.from('payments').select('status').eq('id', row.payment_id as string).maybeSingle();
        paid = (data as Row | null)?.status === 'paid';
      }
      if (!paid) {
        const updated = await transitionConsultation(sb, row.id as string, ['payment_pending'], {
          status: 'expired',
        });
        if (updated) {
          result.expired += 1;
          await writeConsultationEvent(sb, {
            consultationId: row.id as string,
            actorId: null,
            action: 'expired',
            fromStatus: 'payment_pending',
            toStatus: 'expired',
            reason: `Payment not completed within ${PAYMENT_PENDING_EXPIRY_HOURS} hours`,
          });
          await notify(sb, row.user_id as string, {
            type: 'student_connect',
            title: `Booking ${String(row.booking_code)} expired`,
            body: 'Payment was not completed in time, so the booking expired. You can book again.',
            link: '/student-connect',
            metadata: { consultation_id: row.id, booking_code: row.booking_code },
          });
          return updated;
        }
      }
    }
    return row;
  }

  if (!(SLA_TRACKED_STATUSES as readonly string[]).includes(status)) return row;
  const deadlineMs = timeMs(row.sla_deadline_at);
  if (deadlineMs === null) return row;

  if (now.getTime() > deadlineMs) {
    // Breach: refund_pending when auto-refund applies to a paid /
    // subscription booking, else sla_breached. sla_breached_at is
    // stamped either way; the refund row (or minute restoration) is
    // created before the transition so the queue is never empty.
    const hasValue = Boolean(row.payment_id || row.subscription_id) && num(row.price_paise) >= 0;
    let refundId: string | null = (row.refund_id as string | null) ?? null;
    let toStatus = 'sla_breached';
    if (settings.sla_breach_auto_refund && hasValue && (row.payment_id || row.subscription_id)) {
      const outcome = await ensureConsultationRefund(sb, row, {
        reason: `SLA breach: mentor did not start consultation ${String(row.booking_code)} within ${settings.sla_hours} hour(s)`,
        attemptRazorpay: false,
      });
      if (outcome.refund) refundId = outcome.refund.id as string;
      if (outcome.refund || outcome.minutes_restored > 0 || row.subscription_id) toStatus = 'refund_pending';
    }
    const updated = await transitionConsultation(sb, row.id as string, [...SLA_TRACKED_STATUSES], {
      status: toStatus,
      sla_breached_at: row.sla_breached_at ?? now.toISOString(),
      refund_id: refundId,
      status_before_refund: toStatus === 'refund_pending' ? status : row.status_before_refund ?? null,
    });
    if (!updated) return (await loadConsultation(sb, row.id as string)) ?? row;
    result.sla_breached += 1;
    await writeConsultationEvent(sb, {
      consultationId: row.id as string,
      actorId: null,
      action: 'sla_breached',
      fromStatus: status,
      toStatus,
      reason: `Mentor did not start within ${settings.sla_hours} hour(s)`,
      metadata: { sla_deadline_at: row.sla_deadline_at, auto_refund: settings.sla_breach_auto_refund },
    });
    await notify(sb, row.user_id as string, {
      type: 'student_connect',
      title: `Consultation ${String(row.booking_code)} missed its deadline`,
      body:
        toStatus === 'refund_pending'
          ? 'The mentor did not start in time. A refund has been queued for admin processing (subscription minutes, if used, were restored).'
          : 'The mentor did not start in time. Our team will reassign or refund your booking.',
      link: '/student-connect/consultations',
      metadata: { consultation_id: row.id, booking_code: row.booking_code },
    });
    const mentor = await loadScMentor(sb, row.mentor_id as string);
    if (mentor) {
      await notify(sb, mentor.user_id as string, {
        type: 'student_connect',
        title: `SLA breached for consultation ${String(row.booking_code)}`,
        body: 'The consultation was not started within the SLA window and has been escalated to admin.',
        link: '/student-connect/mentor/consultations',
        metadata: { consultation_id: row.id, booking_code: row.booking_code },
      });
    }
    return updated;
  }

  // Reminder window: once, guarded by reminder_sent_at.
  const reminderMs = settings.reminder_minutes_before_deadline * 60_000;
  if (
    reminderMs > 0 &&
    !row.reminder_sent_at &&
    deadlineMs - now.getTime() <= reminderMs
  ) {
    const { data: claimed, error } = await sb
      .from('student_connect_consultations')
      .update({ reminder_sent_at: now.toISOString() })
      .eq('id', row.id as string)
      .is('reminder_sent_at', null)
      .in('status', [...SLA_TRACKED_STATUSES])
      .select()
      .maybeSingle();
    if (error) throw error;
    if (claimed) {
      result.reminders_sent += 1;
      const mentor = await loadScMentor(sb, row.mentor_id as string);
      if (mentor) {
        await notify(sb, mentor.user_id as string, {
          type: 'student_connect',
          title: `Reminder: consultation ${String(row.booking_code)} deadline approaching`,
          body: `Please start the consultation by ${new Date(deadlineMs).toISOString()} to meet the SLA.`,
          link: '/student-connect/mentor/consultations',
          metadata: { consultation_id: row.id, booking_code: row.booking_code, sla_deadline_at: row.sla_deadline_at },
        });
      }
      await writeConsultationEvent(sb, {
        consultationId: row.id as string,
        actorId: null,
        action: 'sla_reminder',
        fromStatus: status,
        toStatus: status,
        metadata: { sla_deadline_at: row.sla_deadline_at },
      });
      return claimed as Row;
    }
  }
  return row;
}

/**
 * Evaluate a set of already-loaded consultations (lazy path on
 * reads/lists). Returns rows with any transitions applied.
 */
export async function evaluateConsultations(sb: Sb, rows: Row[], now = new Date()): Promise<Row[]> {
  if (rows.length === 0) return rows;
  const settings = await getSettings(sb);
  const result: SweepResult = {
    reminders_sent: 0,
    sla_breached: 0,
    expired: 0,
    earnings_released: 0,
    subscriptions_expired: 0,
  };
  const out: Row[] = [];
  for (const row of rows) out.push(await evaluateConsultation(sb, row, now, settings, result));
  return out;
}

/**
 * Full sweep (admin endpoint; cron should call this in production):
 * reminders, breaches, stale payment_pending expiry, earning release
 * after EARNING_RELEASE_HOURS, subscription expiry. Bounded scans.
 */
export async function sweepStudentConnect(sb: Sb, now = new Date()): Promise<SweepResult> {
  const settings = await getSettings(sb);
  const result: SweepResult = {
    reminders_sent: 0,
    sla_breached: 0,
    expired: 0,
    earnings_released: 0,
    subscriptions_expired: 0,
  };
  const { data, error } = await sb
    .from('student_connect_consultations')
    .select('*')
    .in('status', ['payment_pending', ...SLA_TRACKED_STATUSES])
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) throw error;
  for (const row of (data ?? []) as Row[]) {
    await evaluateConsultation(sb, row, now, settings, result);
  }

  // Release earnings pending >72h after completion (no refund request
  // moved the consultation out of completed in the meantime).
  const { data: pendingEarnings, error: earningsError } = await sb
    .from('student_connect_earnings')
    .select('*')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(500);
  if (earningsError) throw earningsError;
  for (const earning of (pendingEarnings ?? []) as Row[]) {
    const consultation = await loadConsultation(sb, earning.consultation_id as string);
    if (!consultation || consultation.status !== 'completed') continue;
    const completedMs = timeMs(consultation.completed_at) ?? timeMs(earning.created_at);
    if (completedMs === null || now.getTime() - completedMs < EARNING_RELEASE_HOURS * 3600_000) continue;
    const { data: updated, error: updateError } = await sb
      .from('student_connect_earnings')
      .update({ status: 'payable' })
      .eq('id', earning.id as string)
      .eq('status', 'pending')
      .select()
      .maybeSingle();
    if (updateError) throw updateError;
    if (updated) result.earnings_released += 1;
  }

  // Expire subscriptions past expires_at.
  const { data: activeSubs, error: subsError } = await sb
    .from('student_connect_subscriptions')
    .select('*')
    .eq('status', 'active')
    .limit(500);
  if (subsError) throw subsError;
  for (const sub of (activeSubs ?? []) as Row[]) {
    const expiresMs = timeMs(sub.expires_at);
    if (expiresMs === null || now.getTime() <= expiresMs) continue;
    const { data: updated, error: updateError } = await sb
      .from('student_connect_subscriptions')
      .update({ status: 'expired' })
      .eq('id', sub.id as string)
      .eq('status', 'active')
      .select()
      .maybeSingle();
    if (updateError) throw updateError;
    if (updated) result.subscriptions_expired += 1;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Subscriptions mapping / lazy expiry
// ---------------------------------------------------------------------------

export function mapSubscription(row: Row, plan?: Row | null): Row {
  const total = num(row.minutes_total);
  const used = num(row.minutes_used);
  return {
    id: row.id,
    user_id: row.user_id,
    plan_id: row.plan_id,
    plan: plan
      ? {
          id: plan.id,
          name: plan.name,
          college_id: plan.college_id ?? null,
          price_paise: plan.price_paise,
          validity_days: plan.validity_days,
          included_minutes: plan.included_minutes,
          is_active: plan.is_active,
        }
      : null,
    college_id: row.college_id ?? null,
    payment_id: row.payment_id ?? null,
    minutes_total: total,
    minutes_used: used,
    minutes_remaining: Math.max(0, total - used),
    starts_at: row.starts_at ?? null,
    expires_at: row.expires_at ?? null,
    status: row.status,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

/** Lazily flip an active-but-past-expiry subscription to expired. */
export async function expireSubscriptionIfDue(sb: Sb, sub: Row, now = new Date()): Promise<Row> {
  if (sub.status !== 'active') return sub;
  const expiresMs = timeMs(sub.expires_at);
  if (expiresMs === null || now.getTime() <= expiresMs) return sub;
  const { data, error } = await sb
    .from('student_connect_subscriptions')
    .update({ status: 'expired' })
    .eq('id', sub.id as string)
    .eq('status', 'active')
    .select()
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? { ...sub, status: 'expired' };
}
