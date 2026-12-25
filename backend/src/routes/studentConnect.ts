/**
 * Verified Student Connect (migration 017, Stage A) — mounted at
 * /api/student-connect. Backend core only; no frontend in this stage.
 *
 * Public (no auth):
 *   GET  /colleges/:collegeId           college summary + connect flags
 *                                       + mentor count + pricing summary
 *   GET  /colleges/:collegeId/mentors   approved mentors of a published
 *                                       college (filters, paginated)
 *   GET  /mentors/search                cross-college approved-mentor search
 * Mentor / student (auth):
 *   POST /documents/upload-url          signed upload into the private
 *                                       student-connect-documents bucket
 *   POST /mentors/apply                 create/update own application
 *   GET  /mentors/me                    own record + events + slots
 *   PUT  /mentors/me/availability       replace weekly slots
 *   PUT  /mentors/me/availability-status  available|busy|offline toggle
 *   POST /free-requests                 create free-connect request
 *   GET  /free-requests/mine            my requests
 *   GET  /free-requests/inbox           requests for me / my college (mentor)
 *   POST /free-requests/:id/accept|decline|cancel
 * Super admin (requireAuth + requireSuperAdmin):
 *   GET  /admin/mentors, GET /admin/mentors/:id
 *   POST /admin/mentors/:id/approve|reject|request-info|suspend|reinstate
 *   GET|PUT /admin/settings
 *   GET|POST /admin/pricing, PUT|DELETE /admin/pricing/:id
 *
 * Stage B premium (migration 018, appended at the end of this file;
 * core logic in lib/studentConnectPremium.ts):
 *   POST /consultations                     book (Razorpay order or
 *                                           subscription minutes)
 *   POST /consultations/:id/verify-payment  HMAC + live capture check
 *   GET  /consultations/mine, GET /consultations/:id (countdown/SLA)
 *   POST /consultations/:id/confirm|cancel|review|refund-request
 *   PUT|PATCH /consultations/:id/review  edit own review (7-day window)
 *   Admin reviews: GET /admin/reviews, POST /admin/reviews/:id/hide|unhide
 *   (migration 025; hidden reviews are excluded from rating_avg/count
 *   and from the mentor's review list). Ratings are premium-only:
 *   free connect has no rating. Mentor search/list accept
 *   sort=availability|rating|reviews and min_rating.
 *   GET  /mentor/consultations, POST /consultations/:id/accept|
 *        decline|start|complete (own bookings only)
 *   GET  /mentor/dashboard|earnings|payouts|reviews
 *   GET  /subscription-plans, POST /subscriptions/purchase,
 *        POST /subscriptions/:id/verify-payment, GET /subscriptions/mine
 *   Admin: GET /admin/consultations[/:id], POST .../reassign|cancel|
 *        refund|refund-reject, subscription-plans CRUD, payouts,
 *        GET /admin/analytics, POST /admin/sla-sweep
 * Prices/commission/status are ALWAYS server-side; client-sent price,
 * status or role fields are ignored by the schemas below.
 *
 * Rules enforced server-side (never trust frontend role/status/price):
 * a mentor is public only when approved AND their college is published;
 * private fields (email/phone/registration/documents) go only to the
 * owner/admin via fullMentor(); free-connect accept creates a real
 * conversation (kind='student_connect_free') — no fake connection rows;
 * messaging then flows through the existing /api/conversations routes.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { isSuperAdminEmail, requireSuperAdmin } from '../middleware/requireAdmin';
import { getEnv } from '../config/env';
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  getRazorpayClient,
  verifyRazorpaySignature,
} from '../lib/razorpay';
import { notify } from '../lib/notifications';
import { findConnectionBetween, getCollegeNames, getProfilesByUserIds, publicProfileFor } from '../lib/networking';
import {
  documentsBelongToUser,
  mergeDocuments,
  submissionDocumentsSchema,
  writeApprovalAudit,
} from '../lib/collegeApproval';
import {
  AVAILABILITY_STATUSES,
  CONSULTATION_DURATION_MODELS,
  DURATION_MODELS,
  MAX_STUDENT_CONNECT_DOCUMENT_BYTES,
  MENTOR_VERIFICATION_STATUSES,
  OPEN_REQUEST_NOTIFY_CAP,
  STUDENT_CONNECT_BUCKET_NOT_READY,
  STUDENT_CONNECT_CATEGORIES,
  STUDENT_CONNECT_CATEGORY_OPTIONS,
  STUDENT_CONNECT_DOCUMENTS_BUCKET,
  STUDENT_CONNECT_DOCUMENT_MIME_TYPES,
  fullMentor,
  getAvailabilityByMentorIds,
  getSettings,
  getStudentConnectBucket,
  isPublishedCollegeRow,
  loadCollege,
  loadPublishedCollege,
  mentorDocumentsWithDownloadUrls,
  premiumBookingAvailable,
  publicCollegeSummary,
  publicMentor,
  resolvePricing,
  writeMentorEvent,
  type Row,
  type Sb,
} from '../lib/studentConnect';
import {
  ACTIVE_CONSULTATION_STATUSES,
  BOOKING_DEDUPE_WINDOW_MINUTES,
  CONSULTATION_STATUSES,
  MAX_ACTIVE_PER_MENTOR,
  PER_MINUTE_MAX_MINUTES,
  PER_MINUTE_MIN_MINUTES,
  SUBSCRIPTION_MAX_MINUTES,
  SUBSCRIPTION_MIN_MINUTES,
  activateSubscription,
  commissionSplit,
  completeConsultation,
  confirmConsultation,
  ensureConsultationRefund,
  ensureEarning,
  ensurePremiumConversation,
  evaluateConsultations,
  expireSubscriptionIfDue,
  generateBookingCode,
  loadConsultation,
  mapConsultation,
  mapConsultations,
  mapSubscription,
  restoreSubscriptionMinutes,
  reverseEarningIfUnpaid,
  sweepStudentConnect,
  transitionConsultation,
  writeConsultationEvent,
} from '../lib/studentConnectPremium';
import {
  b,
  dbErrorStatus,
  httpUrlSchema,
  paginatedResponse,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const studentConnectRouter = Router();

function parseIdParam(req: AuthedRequest, res: Response, label: string): string | null {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: `Invalid ${label} id` });
    return null;
  }
  return parsed.data;
}

async function loadMentorByUserId(sb: Sb, userId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connect_mentors')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

async function loadMentorById(sb: Sb, mentorId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connect_mentors')
    .select('*')
    .eq('id', mentorId)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

async function loadMentorEvents(sb: Sb, mentorId: string): Promise<Row[]> {
  const { data, error } = await sb
    .from('student_connect_mentor_events')
    .select('*')
    .eq('mentor_id', mentorId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as Row[];
}

/** Own/admin mentor payload with signed document URLs + slots + college name. */
async function mentorDetail(sb: Sb, mentor: Row, withEvents: boolean): Promise<Row> {
  // Owner/admin view: show the college name even if the college was
  // later unpublished (public surfaces use getCollegeNames instead).
  const [documents, availability, college] = await Promise.all([
    mentorDocumentsWithDownloadUrls(sb, mentor.documents),
    getAvailabilityByMentorIds(sb, [mentor.id as string]),
    mentor.college_id ? loadCollege(sb, mentor.college_id as string) : Promise.resolve(null),
  ]);
  const detail = fullMentor(mentor, {
    collegeName: (college?.name as string | undefined) ?? null,
    availability: availability.get(mentor.id as string) ?? [],
    documents,
  });
  if (withEvents) detail.events = await loadMentorEvents(sb, mentor.id as string);
  return detail;
}

// ---------------------------------------------------------------------------
// POST /documents/upload-url — signed upload into the private bucket.
// Body: { file_name, content_type, file_size? } (mime_type alias accepted).
// Until the user creates the bucket this answers an honest 503.
// ---------------------------------------------------------------------------
const uploadUrlBodySchema = z
  .object({
    file_name: z.string().trim().min(1).max(255),
    content_type: z.string().trim().min(1).max(100).optional(),
    mime_type: z.string().trim().min(1).max(100).optional(),
    file_size: z.number().int().positive().optional(),
  })
  .transform((v) => ({
    file_name: v.file_name,
    content_type:
      (v.content_type ?? v.mime_type ?? '').toLowerCase() === 'image/jpg'
        ? 'image/jpeg'
        : (v.content_type ?? v.mime_type ?? '').toLowerCase(),
    file_size: v.file_size,
  }));

studentConnectRouter.post('/documents/upload-url', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const parsed = uploadUrlBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid request body' });
    return;
  }
  const body = parsed.data;
  if (!STUDENT_CONNECT_DOCUMENT_MIME_TYPES.has(body.content_type)) {
    res.status(400).json({ error: 'Only PDF, JPG and PNG documents are accepted' });
    return;
  }
  if (body.file_size !== undefined && body.file_size > MAX_STUDENT_CONNECT_DOCUMENT_BYTES) {
    res.status(400).json({ error: 'Documents must be 10 MB or smaller' });
    return;
  }
  try {
    const bucket = getStudentConnectBucket(sb);
    if (!bucket) {
      res.status(503).json({ error: STUDENT_CONNECT_BUCKET_NOT_READY });
      return;
    }
    const safeName = body.file_name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
    const path = `${req.user!.id}/${crypto.randomUUID()}-${safeName}`;
    let signed: { signedUrl: string; token: string; path: string };
    try {
      const { data, error } = await bucket.createSignedUploadUrl(path, 3600);
      if (error || !data) {
        res.status(503).json({ error: STUDENT_CONNECT_BUCKET_NOT_READY });
        return;
      }
      signed = data;
    } catch {
      res.status(503).json({ error: STUDENT_CONNECT_BUCKET_NOT_READY });
      return;
    }
    res.json({
      storage_path: signed.path,
      path: signed.path,
      upload_url: signed.signedUrl,
      uploadUrl: signed.signedUrl,
      token: signed.token,
      bucket: STUDENT_CONNECT_DOCUMENTS_BUCKET,
      max_bytes: MAX_STUDENT_CONNECT_DOCUMENT_BYTES,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to prepare document upload' });
  }
});

// ---------------------------------------------------------------------------
// Mentor application
// ---------------------------------------------------------------------------
const applyBodySchema = z.object({
  college_id: uuidSchema,
  full_name: z.string().trim().min(1).max(200),
  photo_url: httpUrlSchema.optional().nullable(),
  email: z.string().trim().email().max(320),
  phone: z.string().trim().min(5).max(30),
  registration_number: z.string().trim().min(1).max(100),
  course: z.string().trim().min(1).max(200),
  branch: z.string().trim().min(1).max(200),
  specialization: z.string().trim().max(200).optional().nullable(),
  current_year: z.number().int().min(1).max(6),
  graduation_year: z.number().int().min(2000).max(2100),
  expertise: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  languages: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  intro: z.string().trim().max(2000).optional().nullable(),
  documents: submissionDocumentsSchema.default([]),
  free_connect_enabled: z.boolean().optional(),
  premium_enabled: z.boolean().optional(),
});
type ApplyBody = z.infer<typeof applyBodySchema>;

/**
 * POST /mentors/apply — create or update the caller's one mentor record.
 * The college must be published (404 otherwise, so unpublished colleges
 * stay indistinguishable from absent). Status rules:
 *   new application                     -> pending  (submitted)
 *   rejected / info_requested resubmit  -> pending  (resubmitted)
 *   pending edit                        -> pending  (updated)
 *   approved edit, same college + same registration number
 *                                       -> approved (profile_updated)
 *   approved edit changing college or registration number
 *                                       -> pending  (resubmitted; the
 *     verified identity changed, so an admin must re-verify)
 *   suspended                           -> 403 (admin must reinstate;
 *     a suspended mentor cannot self-reinstate by re-applying)
 * Documents merge (dedupe by storage_path) and must sit under the
 * caller's own upload prefix.
 */
studentConnectRouter.post(
  '/mentors/apply',
  requireAuth,
  validateBody(applyBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const body = b<ApplyBody>(req);
    const me = req.user!.id;
    try {
      const college = await loadPublishedCollege(sb, body.college_id);
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      if (!documentsBelongToUser(body.documents, me)) {
        res.status(400).json({ error: 'Documents must be uploaded through your own upload URL' });
        return;
      }
      // 022: only currently enrolled students can be Verified Student
      // Connect mentors. A profile explicitly marked passed_out (or
      // aspiring) cannot apply; no profile row keeps the old flow
      // (admin document verification remains the enrolment gate).
      const { data: myProfile } = await sb
        .from('student_profiles')
        .select('member_type')
        .eq('user_id', me)
        .maybeSingle();
      const myMemberType = (myProfile as { member_type?: string } | null)?.member_type;
      if (myMemberType === 'passed_out' || myMemberType === 'aspiring_student') {
        res.status(403).json({
          error: 'Only currently enrolled students can apply as Verified Student Connect mentors.',
        });
        return;
      }
      const existing = await loadMentorByUserId(sb, me);
      if (existing && existing.verification_status === 'suspended') {
        res.status(403).json({ error: 'Your mentor account is suspended. Please contact support.' });
        return;
      }

      const fields: Row = {
        college_id: body.college_id,
        full_name: body.full_name,
        photo_url: body.photo_url ?? null,
        email: body.email,
        phone: body.phone,
        registration_number: body.registration_number,
        course: body.course,
        branch: body.branch,
        specialization: body.specialization ?? null,
        current_year: body.current_year,
        graduation_year: body.graduation_year,
        expertise: body.expertise,
        languages: body.languages,
        intro: body.intro ?? null,
        documents: mergeDocuments(existing?.documents, body.documents),
      };
      if (body.free_connect_enabled !== undefined) fields.free_connect_enabled = body.free_connect_enabled;
      if (body.premium_enabled !== undefined) fields.premium_enabled = body.premium_enabled;

      if (!existing) {
        const { data, error } = await sb
          .from('student_connect_mentors')
          .insert({ user_id: me, verification_status: 'pending', ...fields })
          .select()
          .single();
        if (error) throw error;
        const mentor = data as Row;
        await writeMentorEvent(sb, {
          mentorId: mentor.id as string,
          actorId: me,
          action: 'submitted',
          fromStatus: null,
          toStatus: 'pending',
        });
        res.status(201).json(await mentorDetail(sb, mentor, false));
        return;
      }

      const fromStatus = existing.verification_status as string;
      const identityChanged =
        existing.college_id !== body.college_id ||
        existing.registration_number !== body.registration_number;
      let toStatus = fromStatus;
      let action = 'updated';
      if (fromStatus === 'rejected' || fromStatus === 'info_requested') {
        toStatus = 'pending';
        action = 'resubmitted';
      } else if (fromStatus === 'approved' && identityChanged) {
        toStatus = 'pending';
        action = 'resubmitted';
      } else if (fromStatus === 'approved') {
        action = 'profile_updated';
      }
      const update: Row = { ...fields, verification_status: toStatus };
      if (toStatus === 'pending' && fromStatus !== 'pending') {
        // Fresh review: clear the previous decision so the queue and the
        // mentor both see a clean pending state (history keeps the old one).
        update.reviewed_by = null;
        update.reviewed_at = null;
        update.review_reason = null;
      }
      const { data, error } = await sb
        .from('student_connect_mentors')
        .update(update)
        .eq('id', existing.id)
        .select()
        .single();
      if (error) throw error;
      const mentor = data as Row;
      await writeMentorEvent(sb, {
        mentorId: mentor.id as string,
        actorId: me,
        action,
        fromStatus,
        toStatus,
        metadata: identityChanged && fromStatus === 'approved' ? { identity_changed: true } : {},
      });
      res.json(await mentorDetail(sb, mentor, false));
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '23505') {
        res.status(409).json({ error: 'A mentor application already exists for this account' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to save mentor application' });
    }
  },
);

/** GET /mentors/me — own record incl. private fields, status, events, slots. */
studentConnectRouter.get('/mentors/me', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const mentor = await loadMentorByUserId(sb, req.user!.id);
    if (!mentor) {
      res.status(404).json({ error: 'No mentor application found' });
      return;
    }
    res.json(await mentorDetail(sb, mentor, true));
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch mentor application' });
  }
});

// ---------------------------------------------------------------------------
// Availability (own slots + status toggle). Approved or pending mentors
// only — rejected / info-requested / suspended mentors fix their
// application or wait for reinstatement first.
// ---------------------------------------------------------------------------
const timeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Time must be HH:MM');

const availabilityBodySchema = z.object({
  slots: z
    .array(
      z.object({
        day_of_week: z.number().int().min(0).max(6),
        start_time: timeSchema,
        end_time: timeSchema,
      }),
    )
    .max(100),
});
type AvailabilityBody = z.infer<typeof availabilityBodySchema>;

async function requireOwnMentorForAvailability(
  sb: Sb,
  userId: string,
  res: Response,
): Promise<Row | null> {
  const mentor = await loadMentorByUserId(sb, userId);
  if (!mentor) {
    res.status(404).json({ error: 'No mentor application found' });
    return null;
  }
  if (mentor.verification_status !== 'approved' && mentor.verification_status !== 'pending') {
    res.status(403).json({
      error: 'Availability can be set while your application is pending or approved',
    });
    return null;
  }
  return mentor;
}

/** PUT /mentors/me/availability — replace the weekly slot set atomically-ish. */
studentConnectRouter.put(
  '/mentors/me/availability',
  requireAuth,
  validateBody(availabilityBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const { slots } = b<AvailabilityBody>(req);
    const seen = new Set<string>();
    for (const slot of slots) {
      if (slot.end_time <= slot.start_time) {
        res.status(400).json({ error: 'Each slot must end after it starts' });
        return;
      }
      const key = `${slot.day_of_week}|${slot.start_time}`;
      if (seen.has(key)) {
        res.status(400).json({ error: 'Duplicate availability slot' });
        return;
      }
      seen.add(key);
    }
    try {
      const mentor = await requireOwnMentorForAvailability(sb, req.user!.id, res);
      if (!mentor) return;
      const { error: deleteError } = await sb
        .from('student_connect_availability')
        .delete()
        .eq('mentor_id', mentor.id);
      if (deleteError) throw deleteError;
      if (slots.length > 0) {
        const { error: insertError } = await sb.from('student_connect_availability').insert(
          slots.map((s) => ({
            mentor_id: mentor.id,
            day_of_week: s.day_of_week,
            start_time: s.start_time,
            end_time: s.end_time,
          })),
        );
        if (insertError) throw insertError;
      }
      const availability = await getAvailabilityByMentorIds(sb, [mentor.id as string]);
      res.json({ availability: availability.get(mentor.id as string) ?? [] });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to save availability' });
    }
  },
);

const availabilityStatusBodySchema = z.object({
  availability_status: z.enum(AVAILABILITY_STATUSES),
});

/** PUT /mentors/me/availability-status — available|busy|offline toggle. */
studentConnectRouter.put(
  '/mentors/me/availability-status',
  requireAuth,
  validateBody(availabilityStatusBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const { availability_status } = b<{ availability_status: string }>(req);
    try {
      const mentor = await requireOwnMentorForAvailability(sb, req.user!.id, res);
      if (!mentor) return;
      const { data, error } = await sb
        .from('student_connect_mentors')
        .update({ availability_status })
        .eq('id', mentor.id)
        .select()
        .single();
      if (error) throw error;
      res.json({ availability_status: (data as Row).availability_status });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update availability status' });
    }
  },
);

// ---------------------------------------------------------------------------
// Public mentor listing / search
// ---------------------------------------------------------------------------
const mentorFilterQuerySchema = z.object({
  branch: z.string().trim().max(200).optional(),
  department: z.string().trim().max(200).optional(),
  specialization: z.string().trim().max(200).optional(),
  year: z.coerce.number().int().min(1).max(6).optional(),
  language: z.string().trim().max(50).optional(),
  availability: z.enum(AVAILABILITY_STATUSES).optional(),
  // Default keeps the historic availability -> rating order. `rating`
  // puts unrated (rating_count=0) mentors last; `reviews` is by count.
  sort: z.enum(['availability', 'rating', 'reviews']).default('availability'),
  // Only mentors with real reviews at/above this average pass (>0);
  // unrated mentors are never treated as 0-star or given a fake rating.
  min_rating: z.coerce.number().min(0).max(5).optional(),
  q: z.string().trim().max(200).optional(),
  ...paginationSchema,
});
type MentorFilterQuery = z.infer<typeof mentorFilterQuerySchema>;

const searchQuerySchema = mentorFilterQuerySchema.extend({
  college_id: uuidSchema.optional(),
});
type SearchQuery = z.infer<typeof searchQuerySchema>;

function containsCi(value: unknown, needle: string): boolean {
  return typeof value === 'string' && value.toLowerCase().includes(needle.toLowerCase());
}

function filterMentors(rows: Row[], f: MentorFilterQuery): Row[] {
  const branchNeedle = f.branch ?? f.department;
  return rows.filter((r) => {
    if (branchNeedle && !containsCi(r.branch, branchNeedle) && !containsCi(r.course, branchNeedle)) {
      return false;
    }
    if (f.specialization && !containsCi(r.specialization, f.specialization)) return false;
    if (f.year !== undefined && r.current_year !== f.year) return false;
    if (f.availability && r.availability_status !== f.availability) return false;
    if (f.min_rating !== undefined && f.min_rating > 0) {
      const count = Number(r.rating_count ?? 0);
      const avg = Number(r.rating_avg ?? 0);
      if (!(count > 0) || avg < f.min_rating) return false;
    }
    if (f.language) {
      const langs = Array.isArray(r.languages) ? (r.languages as unknown[]) : [];
      if (!langs.some((l) => typeof l === 'string' && l.toLowerCase() === (f.language as string).toLowerCase())) {
        return false;
      }
    }
    if (f.q) {
      const needle = f.q;
      const expertise = Array.isArray(r.expertise) ? (r.expertise as unknown[]) : [];
      const hit =
        containsCi(r.full_name, needle) ||
        containsCi(r.branch, needle) ||
        containsCi(r.specialization, needle) ||
        expertise.some((e) => containsCi(e, needle));
      if (!hit) return false;
    }
    return true;
  });
}

export type MentorSort = 'availability' | 'rating' | 'reviews';

function sortMentors(rows: Row[], sort: MentorSort = 'availability'): Row[] {
  const rank: Record<string, number> = { available: 0, busy: 1, offline: 2 };
  const availRank = (r: Row): number => rank[String(r.availability_status ?? 'available')] ?? 3;
  const avg = (r: Row): number => Number(r.rating_avg ?? 0);
  const count = (r: Row): number => Number(r.rating_count ?? 0);
  const byName = (a: Row, b2: Row): number =>
    String(a.full_name ?? '').localeCompare(String(b2.full_name ?? ''));
  return [...rows].sort((a, b2) => {
    if (sort === 'rating') {
      // Rated mentors first (highest average, then most reviews);
      // mentors with no reviews yet always last, never as 0 stars.
      const ratedDiff = Number(count(b2) > 0) - Number(count(a) > 0);
      if (ratedDiff !== 0) return ratedDiff;
      if (count(a) > 0 && count(b2) > 0) {
        if (avg(b2) !== avg(a)) return avg(b2) - avg(a);
        if (count(b2) !== count(a)) return count(b2) - count(a);
      }
      if (availRank(a) !== availRank(b2)) return availRank(a) - availRank(b2);
      return byName(a, b2);
    }
    if (sort === 'reviews') {
      if (count(b2) !== count(a)) return count(b2) - count(a);
      if (avg(b2) !== avg(a)) return avg(b2) - avg(a);
      if (availRank(a) !== availRank(b2)) return availRank(a) - availRank(b2);
      return byName(a, b2);
    }
    // availability (default, unchanged): available -> busy -> offline,
    // then higher rating, then name.
    if (availRank(a) !== availRank(b2)) return availRank(a) - availRank(b2);
    const ratingDiff = avg(b2) - avg(a);
    if (ratingDiff !== 0) return ratingDiff;
    return byName(a, b2);
  });
}

/** Paginate filtered mentors and map to the public whitelist shape. */
async function mentorPage(
  sb: Sb,
  rows: Row[],
  query: MentorFilterQuery,
  collegeNames: Map<string, string>,
): Promise<Row> {
  const filtered = sortMentors(filterMentors(rows, query), query.sort);
  const total = filtered.length;
  const from = (query.page - 1) * query.limit;
  const pageRows = filtered.slice(from, from + query.limit);
  const availability = await getAvailabilityByMentorIds(
    sb,
    pageRows.map((r) => r.id as string),
  );
  const data = pageRows.map((r) =>
    publicMentor(r, {
      collegeName: collegeNames.get(r.college_id as string) ?? null,
      availability: availability.get(r.id as string) ?? [],
    }),
  );
  return paginatedResponse(data, total, query.page, query.limit) as unknown as Row;
}

/**
 * GET /mentors/search — cross-college search. Approved mentors of
 * published colleges only; an unpublished college's mentors never
 * appear, and filtering by an unpublished college_id yields an empty
 * page (not a leak that the college exists).
 */
studentConnectRouter.get(
  '/mentors/search',
  validateQuery(searchQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const query = q<SearchQuery>(req);
    try {
      let builder = sb
        .from('student_connect_mentors')
        .select('*')
        .eq('verification_status', 'approved');
      if (query.college_id) builder = builder.eq('college_id', query.college_id);
      const { data, error } = await builder;
      if (error) throw error;
      const rows = (data ?? []) as Row[];
      const collegeIds = [...new Set(rows.map((r) => r.college_id as string).filter(Boolean))];
      const publishedNames = new Map<string, string>();
      if (collegeIds.length > 0) {
        const { data: colleges, error: collegesError } = await sb
          .from('colleges')
          .select('id, name, status')
          .in('id', collegeIds);
        if (collegesError) throw collegesError;
        for (const c of (colleges ?? []) as Row[]) {
          if (isPublishedCollegeRow(c)) publishedNames.set(c.id as string, c.name as string);
        }
      }
      const visible = rows.filter((r) => publishedNames.has(r.college_id as string));
      res.json(await mentorPage(sb, visible, query, publishedNames));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to search mentors' });
    }
  },
);

/**
 * GET /colleges/:collegeId — public Student Connect summary for one
 * published college: connect flags, approved-mentor count, categories
 * and the resolved pricing summary. Unconfigured prices are null —
 * never invented — and premium_booking_available is false until an
 * admin configures at least one enabled model's price.
 */
studentConnectRouter.get('/colleges/:collegeId', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const parsed = uuidSchema.safeParse(req.params.collegeId);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid college id' });
    return;
  }
  try {
    const college = await loadPublishedCollege(sb, parsed.data);
    if (!college) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const settings = await getSettings(sb);
    const [mentorsRes, pricing] = await Promise.all([
      sb
        .from('student_connect_mentors')
        .select('id')
        .eq('college_id', parsed.data)
        .eq('verification_status', 'approved'),
      resolvePricing(sb, settings, parsed.data, null),
    ]);
    if (mentorsRes.error) throw mentorsRes.error;
    res.json({
      college: publicCollegeSummary(college),
      free_connect_enabled: settings.free_connect_enabled,
      premium_enabled: settings.premium_enabled,
      premium_booking_available: premiumBookingAvailable(settings, pricing),
      subscription_enabled: settings.subscription_enabled,
      sla_hours: settings.sla_hours,
      mentor_count: (mentorsRes.data ?? []).length,
      categories: [...STUDENT_CONNECT_CATEGORIES],
      category_options: STUDENT_CONNECT_CATEGORY_OPTIONS,
      pricing,
      cancellation_policy: settings.cancellation_policy,
      refund_policy: settings.refund_policy,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch college connect summary' });
  }
});

/** GET /colleges/:collegeId/mentors — approved mentors of a published college. */
studentConnectRouter.get(
  '/colleges/:collegeId/mentors',
  validateQuery(mentorFilterQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const parsed = uuidSchema.safeParse(req.params.collegeId);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid college id' });
      return;
    }
    const query = q<MentorFilterQuery>(req);
    try {
      const college = await loadPublishedCollege(sb, parsed.data);
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      const { data, error } = await sb
        .from('student_connect_mentors')
        .select('*')
        .eq('college_id', parsed.data)
        .eq('verification_status', 'approved');
      if (error) throw error;
      const names = new Map<string, string>([[parsed.data, college.name as string]]);
      res.json(await mentorPage(sb, (data ?? []) as Row[], query, names));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch mentors' });
    }
  },
);

// ---------------------------------------------------------------------------
// Free-connect requests
// ---------------------------------------------------------------------------
const freeRequestBodySchema = z.object({
  college_id: uuidSchema,
  mentor_id: uuidSchema.optional().nullable(),
  message: z.string().trim().min(1).max(2000),
});
type FreeRequestBody = z.infer<typeof freeRequestBodySchema>;

/**
 * Request payload for requester/mentor views. The mentor side is the
 * public whitelist shape; the requester side is the public profile
 * (never email/phone). `includeRequester` is for the mentor inbox.
 */
async function mapRequests(
  sb: Sb,
  rows: Row[],
  opts: { includeRequester?: boolean } = {},
): Promise<Row[]> {
  if (rows.length === 0) return [];
  const mentorIds = [...new Set(rows.map((r) => r.mentor_id as string).filter(Boolean))];
  const collegeIds = rows.map((r) => r.college_id as string);
  const [mentorsRes, collegeNames] = await Promise.all([
    mentorIds.length > 0
      ? sb.from('student_connect_mentors').select('*').in('id', mentorIds)
      : Promise.resolve({ data: [] as Row[], error: null }),
    getCollegeNames(sb, collegeIds),
  ]);
  if (mentorsRes.error) throw mentorsRes.error;
  const mentorsById = new Map<string, Row>();
  for (const m of (mentorsRes.data ?? []) as Row[]) mentorsById.set(m.id as string, m);

  let requesterProfiles: Map<string, Row> | null = null;
  if (opts.includeRequester) {
    const requesterIds = [...new Set(rows.map((r) => r.requester_id as string))];
    const profiles = await getProfilesByUserIds(sb, requesterIds);
    requesterProfiles = new Map(
      requesterIds.map((id) => [id, publicProfileFor(id, profiles.get(id), collegeNames)]),
    );
  }

  return rows.map((r) => {
    const mentor = r.mentor_id ? mentorsById.get(r.mentor_id as string) : undefined;
    const out: Row = {
      id: r.id,
      college_id: r.college_id,
      college_name: collegeNames.get(r.college_id as string) ?? null,
      requester_id: r.requester_id,
      mentor_id: r.mentor_id ?? null,
      mentor: mentor
        ? publicMentor(mentor, { collegeName: collegeNames.get(mentor.college_id as string) ?? null })
        : null,
      message: r.message,
      status: r.status,
      conversation_id: r.conversation_id ?? null,
      responded_by: r.responded_by ?? null,
      responded_at: r.responded_at ?? null,
      created_at: r.created_at ?? null,
      updated_at: r.updated_at ?? null,
    };
    if (requesterProfiles) {
      out.requester = requesterProfiles.get(r.requester_id as string) ?? null;
    }
    return out;
  });
}

/**
 * POST /free-requests — create a free-connect request. Targeted
 * (mentor_id set) or open to any approved mentor of the college.
 * One open (pending) request per requester per college (409). Notifies
 * the targeted mentor, or up to OPEN_REQUEST_NOTIFY_CAP approved,
 * available, free-enabled mentors of the college for open requests.
 */
studentConnectRouter.post(
  '/free-requests',
  requireAuth,
  validateBody(freeRequestBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const body = b<FreeRequestBody>(req);
    const me = req.user!.id;
    try {
      const settings = await getSettings(sb);
      if (!settings.free_connect_enabled) {
        res.status(403).json({ error: 'Free connect is currently disabled' });
        return;
      }
      const college = await loadPublishedCollege(sb, body.college_id);
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }

      let targeted: Row | null = null;
      if (body.mentor_id) {
        targeted = await loadMentorById(sb, body.mentor_id);
        // Unapproved / wrong-college mentors are indistinguishable from
        // absent, so pending applications never leak through this route.
        if (
          !targeted ||
          targeted.verification_status !== 'approved' ||
          targeted.college_id !== body.college_id
        ) {
          res.status(404).json({ error: 'Mentor not available' });
          return;
        }
        if (targeted.user_id === me) {
          res.status(400).json({ error: 'You cannot send a connect request to yourself' });
          return;
        }
        if (targeted.free_connect_enabled === false) {
          res.status(403).json({ error: 'This mentor is not accepting free connect requests' });
          return;
        }
      }

      const { data: open, error: openError } = await sb
        .from('student_connect_requests')
        .select('id')
        .eq('requester_id', me)
        .eq('college_id', body.college_id)
        .eq('status', 'pending')
        .maybeSingle();
      if (openError) throw openError;
      if (open) {
        res.status(409).json({
          error: 'You already have an open connect request for this college',
        });
        return;
      }

      const { data, error } = await sb
        .from('student_connect_requests')
        .insert({
          college_id: body.college_id,
          requester_id: me,
          mentor_id: targeted ? targeted.id : null,
          message: body.message,
          status: 'pending',
        })
        .select()
        .single();
      if (error) throw error;
      const request = data as Row;

      if (targeted) {
        await notify(sb, targeted.user_id as string, {
          type: 'student_connect',
          title: 'New free connect request',
          body: body.message.length > 200 ? `${body.message.slice(0, 200)}…` : body.message,
          link: `/student-connect/inbox?request=${String(request.id)}`,
          metadata: { request_id: request.id, college_id: body.college_id },
        });
      } else {
        const { data: mentors, error: mentorsError } = await sb
          .from('student_connect_mentors')
          .select('id, user_id, free_connect_enabled, created_at')
          .eq('college_id', body.college_id)
          .eq('verification_status', 'approved')
          .eq('availability_status', 'available')
          .order('created_at', { ascending: true });
        if (mentorsError) throw mentorsError;
        const recipients = ((mentors ?? []) as Row[])
          .filter((m) => m.free_connect_enabled !== false && m.user_id !== me)
          .slice(0, OPEN_REQUEST_NOTIFY_CAP);
        for (const m of recipients) {
          await notify(sb, m.user_id as string, {
            type: 'student_connect',
            title: 'New free connect request for your college',
            body: body.message.length > 200 ? `${body.message.slice(0, 200)}…` : body.message,
            link: `/student-connect/inbox?request=${String(request.id)}`,
            metadata: { request_id: request.id, college_id: body.college_id },
          });
        }
      }

      const [mapped] = await mapRequests(sb, [request]);
      res.status(201).json(mapped);
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '23505') {
        res.status(409).json({ error: 'You already have an open connect request for this college' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create connect request' });
    }
  },
);

/** GET /free-requests/mine — the caller's own requests, newest first. */
studentConnectRouter.get('/free-requests/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const { data, error } = await sb
      .from('student_connect_requests')
      .select('*')
      .eq('requester_id', req.user!.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ data: await mapRequests(sb, (data ?? []) as Row[]) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch your connect requests' });
  }
});

/**
 * GET /free-requests/inbox — approved mentors only. Pending requests
 * targeted at me plus open requests for my college, oldest first.
 */
studentConnectRouter.get('/free-requests/inbox', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const mentor = await loadMentorByUserId(sb, req.user!.id);
    if (!mentor || mentor.verification_status !== 'approved') {
      res.status(403).json({ error: 'Only approved mentors can view the connect inbox' });
      return;
    }
    const { data, error } = await sb
      .from('student_connect_requests')
      .select('*')
      .eq('college_id', mentor.college_id)
      .eq('status', 'pending')
      .order('created_at', { ascending: true });
    if (error) throw error;
    const rows = ((data ?? []) as Row[]).filter(
      (r) =>
        r.requester_id !== req.user!.id &&
        (r.mentor_id === null || r.mentor_id === undefined || r.mentor_id === mentor.id),
    );
    res.json({ data: await mapRequests(sb, rows, { includeRequester: true }) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch connect inbox' });
  }
});

async function loadRequest(sb: Sb, requestId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connect_requests')
    .select('*')
    .eq('id', requestId)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/**
 * POST /free-requests/:id/accept — approved mentor of the request's
 * college (and the targeted mentor, when targeted). Creates the
 * conversation server-side (kind='student_connect_free', both
 * participants) and links it; messaging then uses the existing
 * conversation endpoints. The status flip is conditional on the
 * request still being pending, so two mentors racing to accept an
 * open request cannot both win — the loser gets 409 and no second
 * conversation is created.
 */
studentConnectRouter.post('/free-requests/:id/accept', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const requestId = parseIdParam(req, res, 'request');
  if (!requestId) return;
  const me = req.user!.id;
  try {
    const mentor = await loadMentorByUserId(sb, me);
    if (!mentor || mentor.verification_status !== 'approved') {
      res.status(403).json({ error: 'Only approved mentors can accept connect requests' });
      return;
    }
    const request = await loadRequest(sb, requestId);
    if (!request) {
      res.status(404).json({ error: 'Connect request not found' });
      return;
    }
    if (request.requester_id === me) {
      res.status(400).json({ error: 'You cannot accept your own connect request' });
      return;
    }
    if (request.college_id !== mentor.college_id) {
      res.status(403).json({ error: 'This request is for a different college' });
      return;
    }
    if (request.mentor_id && request.mentor_id !== mentor.id) {
      res.status(403).json({ error: 'This request was sent to a different mentor' });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `Connect request is already ${String(request.status)}` });
      return;
    }
    const conn = await findConnectionBetween(sb, me, request.requester_id as string);
    if (conn && conn.status === 'blocked') {
      res.status(403).json({ error: 'Conversation blocked' });
      return;
    }

    // Claim the request first (conditional update), then create the
    // conversation. If conversation creation fails the request stays
    // accepted without a thread and the error surfaces as 500 — the
    // alternative order could open messaging without an accepted
    // request, which is worse.
    const { data: claimed, error: claimError } = await sb
      .from('student_connect_requests')
      .update({
        status: 'accepted',
        mentor_id: mentor.id,
        responded_by: me,
        responded_at: new Date().toISOString(),
      })
      .eq('id', requestId)
      .eq('status', 'pending')
      .select()
      .maybeSingle();
    if (claimError) throw claimError;
    if (!claimed) {
      res.status(409).json({ error: 'Connect request was already answered' });
      return;
    }

    const { data: conv, error: convError } = await sb
      .from('conversations')
      .insert({ kind: 'student_connect_free', student_connect_request_id: requestId })
      .select()
      .single();
    if (convError) throw convError;
    const conversation = conv as Row;
    const { error: joinError } = await sb.from('conversation_participants').insert([
      { conversation_id: conversation.id, user_id: request.requester_id },
      { conversation_id: conversation.id, user_id: me },
    ]);
    if (joinError) throw joinError;

    const { data: updated, error: updateError } = await sb
      .from('student_connect_requests')
      .update({ conversation_id: conversation.id })
      .eq('id', requestId)
      .select()
      .single();
    if (updateError) throw updateError;

    await notify(sb, request.requester_id as string, {
      type: 'student_connect',
      title: 'Your connect request was accepted',
      body: `${String(mentor.full_name ?? 'A verified student')} accepted your free connect request.`,
      link: `/messages/${String(conversation.id)}`,
      metadata: { request_id: requestId, conversation_id: conversation.id },
    });

    const [mapped] = await mapRequests(sb, [updated as Row]);
    res.json(mapped);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to accept connect request' });
  }
});

/**
 * POST /free-requests/:id/decline — only the targeted mentor can
 * decline. Open requests stay available to other mentors of the
 * college (one mentor passing must not kill the request for everyone);
 * declining an open request is a 400. There is no per-mentor dismissal
 * table in Stage A.
 */
studentConnectRouter.post('/free-requests/:id/decline', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const requestId = parseIdParam(req, res, 'request');
  if (!requestId) return;
  const me = req.user!.id;
  try {
    const mentor = await loadMentorByUserId(sb, me);
    if (!mentor || mentor.verification_status !== 'approved') {
      res.status(403).json({ error: 'Only approved mentors can decline connect requests' });
      return;
    }
    const request = await loadRequest(sb, requestId);
    if (!request) {
      res.status(404).json({ error: 'Connect request not found' });
      return;
    }
    if (!request.mentor_id) {
      res.status(400).json({
        error: 'Open requests cannot be declined; they remain available to other mentors of the college',
      });
      return;
    }
    if (request.mentor_id !== mentor.id) {
      res.status(403).json({ error: 'This request was sent to a different mentor' });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `Connect request is already ${String(request.status)}` });
      return;
    }
    const { data, error } = await sb
      .from('student_connect_requests')
      .update({ status: 'declined', responded_by: me, responded_at: new Date().toISOString() })
      .eq('id', requestId)
      .eq('status', 'pending')
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      res.status(409).json({ error: 'Connect request was already answered' });
      return;
    }
    await notify(sb, request.requester_id as string, {
      type: 'student_connect',
      title: 'Your connect request was declined',
      body: 'The mentor could not take your free connect request right now. You can try another mentor.',
      link: '/student-connect',
      metadata: { request_id: requestId },
    });
    const [mapped] = await mapRequests(sb, [data as Row]);
    res.json(mapped);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to decline connect request' });
  }
});

/** POST /free-requests/:id/cancel — requester only, while still pending. */
studentConnectRouter.post('/free-requests/:id/cancel', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const requestId = parseIdParam(req, res, 'request');
  if (!requestId) return;
  try {
    const request = await loadRequest(sb, requestId);
    if (!request || request.requester_id !== req.user!.id) {
      // Same 404 for someone else's request: existence is not leaked.
      res.status(404).json({ error: 'Connect request not found' });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `Connect request is already ${String(request.status)}` });
      return;
    }
    const { data, error } = await sb
      .from('student_connect_requests')
      .update({ status: 'cancelled', responded_by: req.user!.id, responded_at: new Date().toISOString() })
      .eq('id', requestId)
      .eq('status', 'pending')
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      res.status(409).json({ error: 'Connect request was already answered' });
      return;
    }
    const [mapped] = await mapRequests(sb, [data as Row]);
    res.json(mapped);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to cancel connect request' });
  }
});

// ---------------------------------------------------------------------------
// Super admin: mentor verification queue + decisions
// ---------------------------------------------------------------------------
const adminMentorQuerySchema = z.object({
  status: z.enum(MENTOR_VERIFICATION_STATUSES).optional(),
  college_id: uuidSchema.optional(),
  q: z.string().trim().max(200).optional(),
  ...paginationSchema,
});
type AdminMentorQuery = z.infer<typeof adminMentorQuerySchema>;

/**
 * GET /admin/mentors?status&college_id&q — verification queue including
 * private fields and documents with signed download URLs.
 */
studentConnectRouter.get(
  '/admin/mentors',
  requireAuth,
  requireSuperAdmin,
  validateQuery(adminMentorQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const query = q<AdminMentorQuery>(req);
    try {
      let builder = sb
        .from('student_connect_mentors')
        .select('*')
        .order('created_at', { ascending: false });
      if (query.status) builder = builder.eq('verification_status', query.status);
      if (query.college_id) builder = builder.eq('college_id', query.college_id);
      const { data, error } = await builder;
      if (error) throw error;
      let rows = (data ?? []) as Row[];
      if (query.q) {
        const needle = query.q.toLowerCase();
        rows = rows.filter((r) =>
          [r.full_name, r.email, r.registration_number, r.branch, r.course].some(
            (v) => typeof v === 'string' && v.toLowerCase().includes(needle),
          ),
        );
      }
      const total = rows.length;
      const from = (query.page - 1) * query.limit;
      const pageRows = rows.slice(from, from + query.limit);
      const details = await Promise.all(pageRows.map((r) => mentorDetail(sb, r, false)));
      res.json(paginatedResponse(details, total, query.page, query.limit));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch mentors' });
    }
  },
);

/** GET /admin/mentors/:id — detail incl. documents (signed URLs) + events. */
studentConnectRouter.get(
  '/admin/mentors/:id',
  requireAuth,
  requireSuperAdmin,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const mentorId = parseIdParam(req, res, 'mentor');
    if (!mentorId) return;
    try {
      const mentor = await loadMentorById(sb, mentorId);
      if (!mentor) {
        res.status(404).json({ error: 'Mentor not found' });
        return;
      }
      res.json(await mentorDetail(sb, mentor, true));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch mentor' });
    }
  },
);

const adminDecisionBodySchema = z.object({
  reason: z.string().trim().min(1).max(2000).optional().nullable(),
});

interface AdminTransition {
  action: string;
  toStatus: string;
  fromStatuses: string[];
  reasonRequired: boolean;
  notifyTitle: string;
  notifyBody: (reason: string | null) => string;
}

/**
 * One verification decision: validate the from-status, update the
 * mentor, append the history event, write the audit row, notify the
 * mentor. Reason is required for reject / request-info / suspend
 * (the mentor must be told why); approve/reinstate clear review_reason.
 * Reinstate returns a suspended mentor straight to approved — it is an
 * explicit admin decision that trust is restored.
 */
function adminMentorTransition(t: AdminTransition) {
  return [
    requireAuth,
    requireSuperAdmin,
    validateBody(adminDecisionBodySchema),
    async (req: AuthedRequest, res: Response): Promise<void> => {
      const sb = getSupabase();
      if (!sb) return serviceUnavailable(res);
      const mentorId = parseIdParam(req, res, 'mentor');
      if (!mentorId) return;
      const { reason } = b<{ reason?: string | null }>(req);
      const cleanReason = reason?.trim() ? reason.trim() : null;
      if (t.reasonRequired && !cleanReason) {
        res.status(400).json({ error: `A reason is required to ${t.action.replace('_', ' ')} a mentor` });
        return;
      }
      try {
        const mentor = await loadMentorById(sb, mentorId);
        if (!mentor) {
          res.status(404).json({ error: 'Mentor not found' });
          return;
        }
        const fromStatus = mentor.verification_status as string;
        if (!t.fromStatuses.includes(fromStatus)) {
          res.status(409).json({
            error: `Cannot ${t.action.replace('_', ' ')} a mentor whose status is ${fromStatus}`,
          });
          return;
        }
        const { data, error } = await sb
          .from('student_connect_mentors')
          .update({
            verification_status: t.toStatus,
            reviewed_by: req.user!.id,
            reviewed_at: new Date().toISOString(),
            review_reason: t.reasonRequired ? cleanReason : null,
          })
          .eq('id', mentorId)
          .select()
          .single();
        if (error) throw error;
        const updated = data as Row;
        await writeMentorEvent(sb, {
          mentorId,
          actorId: req.user!.id,
          action: t.action,
          fromStatus,
          toStatus: t.toStatus,
          reason: cleanReason,
        });
        await writeApprovalAudit(
          sb,
          req.user!.id,
          `student_connect.mentor.${t.action}`,
          'student_connect_mentor',
          mentorId,
          { from_status: fromStatus, to_status: t.toStatus, reason: cleanReason },
        );
        await notify(sb, mentor.user_id as string, {
          type: 'student_connect',
          title: t.notifyTitle,
          body: t.notifyBody(cleanReason),
          link: '/student-connect/mentor',
          metadata: { mentor_id: mentorId, status: t.toStatus },
        });
        res.json(await mentorDetail(sb, updated, true));
      } catch (err) {
        res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update mentor' });
      }
    },
  ] as const;
}

studentConnectRouter.post(
  '/admin/mentors/:id/approve',
  ...adminMentorTransition({
    action: 'approved',
    toStatus: 'approved',
    fromStatuses: ['pending', 'info_requested'],
    reasonRequired: false,
    notifyTitle: 'You are now a verified student mentor',
    notifyBody: () =>
      'Your Student Connect mentor application was approved. Students can now find and connect with you.',
  }),
);
studentConnectRouter.post(
  '/admin/mentors/:id/reject',
  ...adminMentorTransition({
    action: 'rejected',
    toStatus: 'rejected',
    fromStatuses: ['pending', 'info_requested'],
    reasonRequired: true,
    notifyTitle: 'Your mentor application was not approved',
    notifyBody: (reason) => `Reason: ${reason ?? ''} You can update your application and resubmit.`,
  }),
);
studentConnectRouter.post(
  '/admin/mentors/:id/request-info',
  ...adminMentorTransition({
    action: 'info_requested',
    toStatus: 'info_requested',
    fromStatuses: ['pending'],
    reasonRequired: true,
    notifyTitle: 'More information needed for mentor verification',
    notifyBody: (reason) => `Please update your application: ${reason ?? ''}`,
  }),
);
studentConnectRouter.post(
  '/admin/mentors/:id/suspend',
  ...adminMentorTransition({
    action: 'suspended',
    toStatus: 'suspended',
    fromStatuses: ['approved'],
    reasonRequired: true,
    notifyTitle: 'Your mentor account was suspended',
    notifyBody: (reason) =>
      `Reason: ${reason ?? ''} You are no longer listed as a mentor. Contact support if you believe this is a mistake.`,
  }),
);
studentConnectRouter.post(
  '/admin/mentors/:id/reinstate',
  ...adminMentorTransition({
    action: 'reinstated',
    toStatus: 'approved',
    fromStatuses: ['suspended'],
    reasonRequired: false,
    notifyTitle: 'Your mentor account was reinstated',
    notifyBody: () => 'You are listed as a verified student mentor again.',
  }),
);

// ---------------------------------------------------------------------------
// Super admin: settings + pricing
// ---------------------------------------------------------------------------

/** GET /admin/settings — current singleton configuration (defaults if unset). */
studentConnectRouter.get(
  '/admin/settings',
  requireAuth,
  requireSuperAdmin,
  async (_req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    try {
      res.json(await getSettings(sb));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch settings' });
    }
  },
);

const settingsBodySchema = z.object({
  free_connect_enabled: z.boolean().optional(),
  premium_enabled: z.boolean().optional(),
  sla_hours: z.number().int().min(1).max(168).optional(),
  commission_percent: z.number().min(0).max(100).nullable().optional(),
  cancellation_policy: z.string().trim().max(5000).nullable().optional(),
  refund_policy: z.string().trim().max(5000).nullable().optional(),
  per_minute_enabled: z.boolean().optional(),
  thirty_min_enabled: z.boolean().optional(),
  hourly_enabled: z.boolean().optional(),
  subscription_enabled: z.boolean().optional(),
  per_minute_price_paise: z.number().int().min(0).nullable().optional(),
  thirty_min_price_paise: z.number().int().min(0).nullable().optional(),
  hourly_price_paise: z.number().int().min(0).nullable().optional(),
  reminder_minutes_before_deadline: z.number().int().min(0).max(10080).optional(),
  sla_breach_auto_refund: z.boolean().optional(),
});
type SettingsBody = z.infer<typeof settingsBodySchema>;

/**
 * PUT /admin/settings — partial update merged over the current row and
 * upserted as the singleton (id=1). Prices are integer paise; null
 * clears a price back to "not configured".
 */
studentConnectRouter.put(
  '/admin/settings',
  requireAuth,
  requireSuperAdmin,
  validateBody(settingsBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const body = b<SettingsBody>(req);
    try {
      const current = await getSettings(sb);
      const merged: Row = {
        id: 1,
        free_connect_enabled: current.free_connect_enabled,
        premium_enabled: current.premium_enabled,
        sla_hours: current.sla_hours,
        commission_percent: current.commission_percent,
        cancellation_policy: current.cancellation_policy,
        refund_policy: current.refund_policy,
        per_minute_enabled: current.per_minute_enabled,
        thirty_min_enabled: current.thirty_min_enabled,
        hourly_enabled: current.hourly_enabled,
        subscription_enabled: current.subscription_enabled,
        per_minute_price_paise: current.per_minute_price_paise,
        thirty_min_price_paise: current.thirty_min_price_paise,
        hourly_price_paise: current.hourly_price_paise,
        reminder_minutes_before_deadline: current.reminder_minutes_before_deadline,
        sla_breach_auto_refund: current.sla_breach_auto_refund,
        ...body,
      };
      const { error } = await sb
        .from('student_connect_settings')
        .upsert(merged, { onConflict: 'id' });
      if (error) throw error;
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.settings.updated', 'student_connect_settings', null, {
        changed: Object.keys(body),
      });
      res.json(await getSettings(sb));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update settings' });
    }
  },
);

const pricingQuerySchema = z.object({
  college_id: uuidSchema.optional(),
  category: z.enum(STUDENT_CONNECT_CATEGORIES).optional(),
  duration_model: z.enum(DURATION_MODELS).optional(),
  is_active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
type PricingQuery = z.infer<typeof pricingQuerySchema>;

const pricingBodySchema = z.object({
  college_id: uuidSchema.optional().nullable(),
  category: z.enum(STUDENT_CONNECT_CATEGORIES).optional().nullable(),
  duration_model: z.enum(DURATION_MODELS),
  price_paise: z.number().int().min(0),
  is_active: z.boolean().default(true),
});
type PricingBody = z.infer<typeof pricingBodySchema>;

const pricingUpdateBodySchema = z.object({
  college_id: uuidSchema.optional().nullable(),
  category: z.enum(STUDENT_CONNECT_CATEGORIES).optional().nullable(),
  duration_model: z.enum(DURATION_MODELS).optional(),
  price_paise: z.number().int().min(0).optional(),
  is_active: z.boolean().optional(),
});
type PricingUpdateBody = z.infer<typeof pricingUpdateBodySchema>;

/** Existing pricing row for the same (college, category, model), if any. */
async function findPricingCombo(
  sb: Sb,
  collegeId: string | null,
  category: string | null,
  durationModel: string,
  excludeId?: string,
): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connect_pricing')
    .select('*')
    .eq('duration_model', durationModel);
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  return (
    rows.find(
      (r) =>
        r.id !== excludeId &&
        (r.college_id ?? null) === collegeId &&
        (r.category ?? null) === category,
    ) ?? null
  );
}

/** GET /admin/pricing — all pricing rows, optionally filtered. */
studentConnectRouter.get(
  '/admin/pricing',
  requireAuth,
  requireSuperAdmin,
  validateQuery(pricingQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const query = q<PricingQuery>(req);
    try {
      let builder = sb.from('student_connect_pricing').select('*').order('created_at', { ascending: true });
      if (query.college_id) builder = builder.eq('college_id', query.college_id);
      if (query.category) builder = builder.eq('category', query.category);
      if (query.duration_model) builder = builder.eq('duration_model', query.duration_model);
      if (query.is_active !== undefined) builder = builder.eq('is_active', query.is_active);
      const { data, error } = await builder;
      if (error) throw error;
      res.json({ data: (data ?? []) as Row[] });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch pricing' });
    }
  },
);

/**
 * POST /admin/pricing — create a price override. college_id null =
 * global, category null = all categories. The college must exist (it
 * need not be published yet, so pricing can be prepared in advance);
 * a duplicate (college, category, model) combo is a 409.
 */
studentConnectRouter.post(
  '/admin/pricing',
  requireAuth,
  requireSuperAdmin,
  validateBody(pricingBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const body = b<PricingBody>(req);
    try {
      const collegeId = body.college_id ?? null;
      const category = body.category ?? null;
      if (collegeId) {
        const college = await loadCollege(sb, collegeId);
        if (!college) {
          res.status(404).json({ error: 'College not found' });
          return;
        }
      }
      const duplicate = await findPricingCombo(sb, collegeId, category, body.duration_model);
      if (duplicate) {
        res.status(409).json({
          error: 'A pricing row already exists for this college/category/duration combination',
        });
        return;
      }
      const { data, error } = await sb
        .from('student_connect_pricing')
        .insert({
          college_id: collegeId,
          category,
          duration_model: body.duration_model,
          price_paise: body.price_paise,
          is_active: body.is_active,
        })
        .select()
        .single();
      if (error) throw error;
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.pricing.created', 'student_connect_pricing', (data as Row).id as string, {
        college_id: collegeId,
        category,
        duration_model: body.duration_model,
        price_paise: body.price_paise,
      });
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '23505') {
        res.status(409).json({
          error: 'A pricing row already exists for this college/category/duration combination',
        });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create pricing' });
    }
  },
);

/** PUT /admin/pricing/:id — partial update; combo collisions are 409. */
studentConnectRouter.put(
  '/admin/pricing/:id',
  requireAuth,
  requireSuperAdmin,
  validateBody(pricingUpdateBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const pricingId = parseIdParam(req, res, 'pricing');
    if (!pricingId) return;
    const body = b<PricingUpdateBody>(req);
    try {
      const { data: existing, error: loadError } = await sb
        .from('student_connect_pricing')
        .select('*')
        .eq('id', pricingId)
        .maybeSingle();
      if (loadError) throw loadError;
      if (!existing) {
        res.status(404).json({ error: 'Pricing row not found' });
        return;
      }
      const current = existing as Row;
      const collegeId =
        body.college_id !== undefined ? body.college_id : ((current.college_id as string | null) ?? null);
      const category =
        body.category !== undefined ? body.category : ((current.category as string | null) ?? null);
      const durationModel = body.duration_model ?? (current.duration_model as string);
      if (collegeId) {
        const college = await loadCollege(sb, collegeId);
        if (!college) {
          res.status(404).json({ error: 'College not found' });
          return;
        }
      }
      const duplicate = await findPricingCombo(sb, collegeId, category, durationModel, pricingId);
      if (duplicate) {
        res.status(409).json({
          error: 'A pricing row already exists for this college/category/duration combination',
        });
        return;
      }
      const { data, error } = await sb
        .from('student_connect_pricing')
        .update({
          college_id: collegeId,
          category,
          duration_model: durationModel,
          price_paise: body.price_paise ?? current.price_paise,
          is_active: body.is_active ?? current.is_active,
        })
        .eq('id', pricingId)
        .select()
        .single();
      if (error) throw error;
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.pricing.updated', 'student_connect_pricing', pricingId, {
        changed: Object.keys(body),
      });
      res.json(data);
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '23505') {
        res.status(409).json({
          error: 'A pricing row already exists for this college/category/duration combination',
        });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to update pricing' });
    }
  },
);

/** DELETE /admin/pricing/:id — remove a price override. */
studentConnectRouter.delete(
  '/admin/pricing/:id',
  requireAuth,
  requireSuperAdmin,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const pricingId = parseIdParam(req, res, 'pricing');
    if (!pricingId) return;
    try {
      const { data, error } = await sb
        .from('student_connect_pricing')
        .delete()
        .eq('id', pricingId)
        .select('id');
      if (error) throw error;
      if (!data || data.length === 0) {
        res.status(404).json({ error: 'Pricing row not found' });
        return;
      }
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.pricing.deleted', 'student_connect_pricing', pricingId, {});
      res.json({ ok: true });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to delete pricing' });
    }
  },
);

// ===========================================================================
// Stage B — premium consultations (migration 018)
// ===========================================================================
// See lib/studentConnectPremium.ts for the state machine, SLA, refund,
// earnings and overlap-cap design decisions. RBAC: a student sees only
// their own bookings (cross-user = 404), a mentor only bookings
// assigned to them, super admins everything. Client-sent price /
// status / role fields are not in any schema below and are ignored.

const consultationBodySchema = z.object({
  mentor_id: uuidSchema,
  category: z.enum(STUDENT_CONNECT_CATEGORIES),
  query: z.string().trim().min(1).max(5000),
  duration_model: z.enum(CONSULTATION_DURATION_MODELS),
  duration_minutes: z.number().int().min(1).max(1440).optional(),
  subscription_id: uuidSchema.optional().nullable(),
});
type ConsultationBody = z.infer<typeof consultationBodySchema>;

const verifyPaymentBodySchema = z.object({
  razorpay_order_id: z.string().trim().min(1),
  razorpay_payment_id: z.string().trim().min(1),
  razorpay_signature: z.string().trim().min(1),
});
type VerifyPaymentBody = z.infer<typeof verifyPaymentBodySchema>;

const reasonBodySchema = z.object({
  reason: z.string().trim().min(1).max(2000).optional().nullable(),
});

/** Latest payments row for a Student Connect purpose record, if any. */
async function latestScPayment(sb: Sb, purpose: string, purposeId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('payments')
    .select('*')
    .eq('purpose', purpose)
    .eq('purpose_id', purposeId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  return rows.find((r) => r.status === 'paid') ?? rows[0] ?? null;
}

interface OrderDetails {
  order_id: string;
  amount: number;
  currency: string;
  key_id: string;
}

/**
 * Return a live Razorpay order for a payment_pending record, creating
 * one (server-side amount) when none exists or the last attempt
 * failed. Throws 'Razorpay is not configured' when unconfigured.
 */
async function ensureScOrder(
  sb: Sb,
  args: { purpose: string; purposeId: string; userId: string; amountPaise: number; receipt: string },
): Promise<OrderDetails> {
  const existing = await latestScPayment(sb, args.purpose, args.purposeId);
  if (existing && existing.status === 'created' && existing.razorpay_order_id) {
    return {
      order_id: existing.razorpay_order_id as string,
      amount: existing.amount as number,
      currency: (existing.currency as string) ?? 'INR',
      key_id: getEnv().razorpayKeyId ?? '',
    };
  }
  if (!getRazorpayClient()) throw new Error('Razorpay is not configured');
  const order = await createRazorpayOrder({
    amountPaise: args.amountPaise,
    receipt: args.receipt.slice(0, 40),
  });
  const { data, error } = await sb
    .from('payments')
    .insert({
      user_id: args.userId,
      purpose: args.purpose,
      purpose_id: args.purposeId,
      razorpay_order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      status: 'created',
    })
    .select()
    .single();
  if (error) throw error;
  if (args.purpose === 'student_connect_consultation') {
    const { error: linkError } = await sb
      .from('student_connect_consultations')
      .update({ payment_id: (data as Row).id })
      .eq('id', args.purposeId)
      .eq('status', 'payment_pending');
    if (linkError) throw linkError;
  }
  return {
    order_id: order.id,
    amount: order.amount,
    currency: order.currency,
    key_id: getEnv().razorpayKeyId ?? '',
  };
}

async function bookingResponse(
  sb: Sb,
  consultation: Row,
  opts: { deduplicated?: boolean } = {},
): Promise<Row> {
  let order: OrderDetails | null = null;
  let paymentRequired = false;
  if (consultation.status === 'payment_pending' && !consultation.subscription_id) {
    const existingPayment = await latestScPayment(sb, 'student_connect_consultation', consultation.id as string);
    if (existingPayment && existingPayment.status === 'paid') {
      const confirmed = await confirmConsultation(sb, consultation.id as string, {
        paymentId: existingPayment.id as string,
        via: 'booking_replay',
      });
      if (confirmed) consultation = confirmed;
      return {
        consultation: await mapConsultation(sb, consultation, 'user'),
        payment_required: false,
        order: null,
        deduplicated: opts.deduplicated ?? false,
      };
    }
    paymentRequired = true;
    order = await ensureScOrder(sb, {
      purpose: 'student_connect_consultation',
      purposeId: consultation.id as string,
      userId: consultation.user_id as string,
      amountPaise: consultation.price_paise as number,
      receipt: `sc_${String(consultation.booking_code)}`,
    });
    const fresh = await loadConsultation(sb, consultation.id as string);
    if (fresh) consultation = fresh;
  }
  return {
    consultation: await mapConsultation(sb, consultation, 'user'),
    payment_required: paymentRequired,
    order,
    deduplicated: opts.deduplicated ?? false,
  };
}

/**
 * POST /consultations — book a premium consultation.
 * Price is resolved server-side (college+category > college > category
 * > global > settings default); per_minute = rate x minutes (5..120),
 * thirty_min = 30, hourly = 60, subscription = minutes deducted from
 * an active subscription (5..120, default 30; price_paise snapshots
 * the pro-rata value of those minutes). Unconfigured price/commission
 * -> 503, never invented. Idempotency: an Idempotency-Key header
 * replays the original booking (409 if reused with different
 * mentor/category/model); without a key, an identical payment_pending
 * booking from the last 30 minutes is returned instead of duplicated.
 */
studentConnectRouter.post(
  '/consultations',
  requireAuth,
  validateBody(consultationBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const body = b<ConsultationBody>(req);
    const me = req.user!.id;
    const idempotencyKeyHeader = req.headers['idempotency-key'];
    const idempotencyKey =
      typeof idempotencyKeyHeader === 'string' && idempotencyKeyHeader.trim()
        ? idempotencyKeyHeader.trim().slice(0, 200)
        : null;
    try {
      // Idempotent replay first: the original booking wins.
      if (idempotencyKey) {
        const { data, error } = await sb
          .from('student_connect_consultations')
          .select('*')
          .eq('user_id', me)
          .eq('idempotency_key', idempotencyKey)
          .maybeSingle();
        if (error) throw error;
        const existing = (data as Row | null) ?? null;
        if (existing) {
          if (
            existing.mentor_id !== body.mentor_id ||
            existing.category !== body.category ||
            existing.duration_model !== body.duration_model
          ) {
            res.status(409).json({ error: 'Idempotency-Key was already used for a different booking' });
            return;
          }
          const [evaluated] = await evaluateConsultations(sb, [existing]);
          res.json(await bookingResponse(sb, evaluated, { deduplicated: true }));
          return;
        }
      }

      const settings = await getSettings(sb);
      if (!settings.premium_enabled) {
        res.status(403).json({ error: 'Premium consultations are currently disabled' });
        return;
      }
      const mentor = await loadMentorById(sb, body.mentor_id);
      if (!mentor) {
        res.status(404).json({ error: 'Mentor not available' });
        return;
      }
      if (mentor.user_id === me) {
        res.status(400).json({ error: 'You cannot book a consultation with yourself' });
        return;
      }
      // Pending/rejected/suspended mentors are indistinguishable from absent.
      if (mentor.verification_status !== 'approved') {
        res.status(404).json({ error: 'Mentor not available' });
        return;
      }
      const college = mentor.college_id
        ? await loadPublishedCollege(sb, mentor.college_id as string)
        : null;
      if (!college) {
        res.status(404).json({ error: 'Mentor not available' });
        return;
      }
      if (mentor.premium_enabled === false) {
        res.status(403).json({ error: 'This mentor is not accepting premium consultations' });
        return;
      }
      const conn = await findConnectionBetween(sb, me, mentor.user_id as string);
      if (conn && conn.status === 'blocked') {
        res.status(403).json({ error: 'Conversation blocked' });
        return;
      }
      if (settings.commission_percent === null) {
        res.status(503).json({
          error: 'Premium booking is not configured yet (commission not set by admin)',
        });
        return;
      }

      // Duration + price, always server-side.
      let durationMinutes: number;
      let pricePaise: number;
      let subscription: Row | null = null;
      let plan: Row | null = null;
      if (body.duration_model === 'subscription') {
        if (!settings.subscription_enabled) {
          res.status(403).json({ error: 'Subscriptions are currently disabled' });
          return;
        }
        if (!body.subscription_id) {
          res.status(400).json({ error: 'subscription_id is required for subscription bookings' });
          return;
        }
        durationMinutes = body.duration_minutes ?? 30;
        if (durationMinutes < SUBSCRIPTION_MIN_MINUTES || durationMinutes > SUBSCRIPTION_MAX_MINUTES) {
          res.status(400).json({
            error: `Subscription consultations must be ${SUBSCRIPTION_MIN_MINUTES}-${SUBSCRIPTION_MAX_MINUTES} minutes`,
          });
          return;
        }
        const { data: subData, error: subError } = await sb
          .from('student_connect_subscriptions')
          .select('*')
          .eq('id', body.subscription_id)
          .maybeSingle();
        if (subError) throw subError;
        const subRow = (subData as Row | null) ?? null;
        if (!subRow || subRow.user_id !== me) {
          res.status(404).json({ error: 'Subscription not found' });
          return;
        }
        subscription = await expireSubscriptionIfDue(sb, subRow);
        if (subscription.status !== 'active') {
          res.status(400).json({ error: `Subscription is ${String(subscription.status)}` });
          return;
        }
        if (subscription.college_id && subscription.college_id !== mentor.college_id) {
          res.status(400).json({ error: 'Subscription is not valid for this mentor\'s college' });
          return;
        }
        const remaining =
          (subscription.minutes_total as number) - (subscription.minutes_used as number);
        if (remaining < durationMinutes) {
          res.status(400).json({
            error: `Insufficient subscription minutes: ${remaining} remaining, ${durationMinutes} required`,
          });
          return;
        }
        const { data: planData, error: planError } = await sb
          .from('student_connect_subscription_plans')
          .select('*')
          .eq('id', subscription.plan_id as string)
          .maybeSingle();
        if (planError) throw planError;
        plan = (planData as Row | null) ?? null;
        pricePaise = plan
          ? Math.round(((plan.price_paise as number) * durationMinutes) / (plan.included_minutes as number))
          : 0;
      } else {
        if (body.subscription_id) {
          res.status(400).json({ error: 'Use duration_model "subscription" to pay with subscription minutes' });
          return;
        }
        const pricing = await resolvePricing(sb, settings, mentor.college_id as string, body.category);
        const resolved = pricing.find((p) => p.duration_model === body.duration_model);
        if (!resolved || !resolved.enabled) {
          res.status(403).json({ error: `The ${body.duration_model} model is currently disabled` });
          return;
        }
        if (resolved.price_paise === null) {
          res.status(503).json({
            error: 'Premium booking is not configured yet (no price set by admin for this model)',
          });
          return;
        }
        if (body.duration_model === 'per_minute') {
          if (body.duration_minutes === undefined) {
            res.status(400).json({ error: 'duration_minutes is required for per_minute bookings' });
            return;
          }
          durationMinutes = body.duration_minutes;
          if (durationMinutes < PER_MINUTE_MIN_MINUTES || durationMinutes > PER_MINUTE_MAX_MINUTES) {
            res.status(400).json({
              error: `Per-minute consultations must be ${PER_MINUTE_MIN_MINUTES}-${PER_MINUTE_MAX_MINUTES} minutes`,
            });
            return;
          }
          pricePaise = resolved.price_paise * durationMinutes;
        } else {
          durationMinutes = body.duration_model === 'thirty_min' ? 30 : 60;
          pricePaise = resolved.price_paise;
        }
        if (pricePaise > 0 && !getRazorpayClient()) {
          res.status(503).json({ error: 'Payments are not configured yet' });
          return;
        }
      }

      // Dedupe an identical unpaid booking inside the window.
      const { data: pendingData, error: pendingError } = await sb
        .from('student_connect_consultations')
        .select('*')
        .eq('user_id', me)
        .eq('mentor_id', body.mentor_id)
        .eq('category', body.category)
        .eq('duration_model', body.duration_model)
        .eq('status', 'payment_pending')
        .order('created_at', { ascending: false });
      if (pendingError) throw pendingError;
      const dedupeCutoff = Date.now() - BOOKING_DEDUPE_WINDOW_MINUTES * 60_000;
      const duplicate = ((pendingData ?? []) as Row[]).find(
        (r) =>
          r.duration_minutes === durationMinutes &&
          (r.subscription_id ?? null) === (body.subscription_id ?? null) &&
          Date.parse(String(r.created_at)) >= dedupeCutoff,
      );
      if (duplicate) {
        res.json(await bookingResponse(sb, duplicate, { deduplicated: true }));
        return;
      }

      // Mentor queue cap (overlap guard; see lib design notes).
      const { data: activeData, error: activeError } = await sb
        .from('student_connect_consultations')
        .select('id')
        .eq('mentor_id', body.mentor_id)
        .in('status', [...ACTIVE_CONSULTATION_STATUSES]);
      if (activeError) throw activeError;
      if (((activeData ?? []) as Row[]).length >= MAX_ACTIVE_PER_MENTOR) {
        res.status(409).json({ error: 'This mentor is fully booked right now. Please try again later.' });
        return;
      }

      const { net_paise } = commissionSplit(pricePaise, settings.commission_percent);
      let consultation: Row | null = null;
      for (let attempt = 0; attempt < 3 && !consultation; attempt += 1) {
        const { data, error } = await sb
          .from('student_connect_consultations')
          .insert({
            booking_code: generateBookingCode(),
            user_id: me,
            mentor_id: body.mentor_id,
            college_id: mentor.college_id,
            category: body.category,
            query: body.query,
            duration_model: body.duration_model,
            duration_minutes: durationMinutes,
            price_paise: pricePaise,
            commission_percent: settings.commission_percent,
            mentor_earning_paise: net_paise,
            subscription_id: subscription ? subscription.id : null,
            status: 'payment_pending',
            idempotency_key: idempotencyKey,
          })
          .select()
          .single();
        if (!error) {
          consultation = data as Row;
        } else if ((error as { code?: string }).code !== '23505' || attempt === 2) {
          throw error;
        }
      }
      if (!consultation) throw new Error('Failed to create booking');
      await writeConsultationEvent(sb, {
        consultationId: consultation.id as string,
        actorId: me,
        action: 'created',
        fromStatus: null,
        toStatus: 'payment_pending',
        metadata: {
          duration_model: body.duration_model,
          duration_minutes: durationMinutes,
          price_paise: pricePaise,
          subscription_id: subscription ? subscription.id : null,
        },
      });

      if (subscription) {
        // Atomic-ish minute deduction: conditional on the balance we read.
        const { data: deducted, error: deductError } = await sb
          .from('student_connect_subscriptions')
          .update({ minutes_used: (subscription.minutes_used as number) + durationMinutes })
          .eq('id', subscription.id as string)
          .eq('minutes_used', subscription.minutes_used as number)
          .eq('status', 'active')
          .select()
          .maybeSingle();
        if (deductError) throw deductError;
        if (!deducted) {
          await transitionConsultation(sb, consultation.id as string, ['payment_pending'], {
            status: 'expired',
          });
          res.status(409).json({ error: 'Subscription minutes changed; please retry the booking' });
          return;
        }
        const confirmed = await confirmConsultation(sb, consultation.id as string, {
          actorId: me,
          via: 'subscription',
        });
        res.status(201).json({
          consultation: await mapConsultation(sb, confirmed ?? consultation, 'user'),
          payment_required: false,
          order: null,
          subscription: mapSubscription(deducted as Row, plan),
          deduplicated: false,
        });
        return;
      }

      if (pricePaise === 0) {
        const confirmed = await confirmConsultation(sb, consultation.id as string, {
          actorId: me,
          via: 'zero_price',
        });
        res.status(201).json({
          consultation: await mapConsultation(sb, confirmed ?? consultation, 'user'),
          payment_required: false,
          order: null,
          deduplicated: false,
        });
        return;
      }

      res.status(201).json(await bookingResponse(sb, consultation));
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e.message === 'Razorpay is not configured') {
        res.status(503).json({ error: 'Payments are not configured yet' });
        return;
      }
      if (e.code === '23505') {
        res.status(409).json({ error: 'A booking with this idempotency key already exists' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create consultation booking' });
    }
  },
);

/**
 * Shared Razorpay verification for Student Connect payments: HMAC,
 * ownership, idempotency (same payment 200 / different payment 409),
 * live capture + exact amount, then mark paid. Returns the payment
 * row, or null after answering the error.
 */
async function verifyScPayment(
  sb: Sb,
  req: AuthedRequest,
  res: Response,
  args: { purpose: string; purposeId: string },
): Promise<Row | null> {
  const body = b<VerifyPaymentBody>(req);
  if (
    !verifyRazorpaySignature({
      orderId: body.razorpay_order_id,
      paymentId: body.razorpay_payment_id,
      signature: body.razorpay_signature,
    })
  ) {
    res.status(400).json({ error: 'Invalid payment signature' });
    return null;
  }
  if (!getRazorpayClient()) {
    res.status(503).json({ error: 'Payments are not configured yet' });
    return null;
  }
  const { data, error } = await sb
    .from('payments')
    .select('*')
    .eq('razorpay_order_id', body.razorpay_order_id)
    .maybeSingle();
  if (error) throw error;
  const row = (data as Row | null) ?? null;
  if (!row || row.purpose !== args.purpose || row.purpose_id !== args.purposeId) {
    res.status(404).json({ error: 'Payment order not found' });
    return null;
  }
  if (row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'This payment order is not yours' });
    return null;
  }
  if (row.status === 'paid') {
    if (row.razorpay_payment_id === body.razorpay_payment_id) return row;
    res.status(409).json({ error: 'This order is already paid with a different payment' });
    return null;
  }
  const live = await fetchRazorpayPayment(body.razorpay_payment_id);
  if (
    !live ||
    live.status !== 'captured' ||
    live.order_id !== body.razorpay_order_id ||
    live.amount !== (row.amount as number)
  ) {
    res.status(402).json({ error: 'Payment not captured or amount does not match' });
    return null;
  }
  const verifiedAt = new Date().toISOString();
  const { data: updated, error: updateError } = await sb
    .from('payments')
    .update({ status: 'paid', razorpay_payment_id: body.razorpay_payment_id, verified_at: verifiedAt })
    .eq('id', row.id as string)
    .select()
    .single();
  if (updateError) throw updateError;
  return updated as Row;
}

/**
 * POST /consultations/:id/verify-payment — owner only. On success the
 * consultation is confirmed (mentor_notified + SLA deadline +
 * conversation + mentor notification). Idempotent.
 */
studentConnectRouter.post(
  '/consultations/:id/verify-payment',
  requireAuth,
  validateBody(verifyPaymentBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    try {
      const consultation = await loadConsultation(sb, consultationId);
      if (!consultation || consultation.user_id !== req.user!.id) {
        res.status(404).json({ error: 'Consultation not found' });
        return;
      }
      const payment = await verifyScPayment(sb, req, res, {
        purpose: 'student_connect_consultation',
        purposeId: consultationId,
      });
      if (!payment) return;
      const confirmed = await confirmConsultation(sb, consultationId, {
        paymentId: payment.id as string,
        confirmedAt: payment.verified_at ? new Date(payment.verified_at as string) : new Date(),
        actorId: req.user!.id,
        via: 'verify_payment',
      });
      res.json({
        verified: true,
        consultation: confirmed ? await mapConsultation(sb, confirmed, 'user') : null,
      });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to verify payment' });
    }
  },
);

/** GET /consultations/mine — own bookings, newest first (SLA-lazy). */
studentConnectRouter.get('/consultations/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const { data, error } = await sb
      .from('student_connect_consultations')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    const evaluated = await evaluateConsultations(sb, (data ?? []) as Row[]);
    const mapped = await mapConsultations(sb, evaluated, 'user');
    res.json({ data: await attachMyReviews(sb, mapped, req.user!.id) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch your consultations' });
  }
});

/**
 * GET /consultations/:id — participant (student or assigned mentor)
 * or super admin; anyone else gets 404. Includes sla_deadline_at,
 * seconds_remaining (server-computed) and sla_status for countdowns.
 */
studentConnectRouter.get('/consultations/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const consultationId = parseIdParam(req, res, 'consultation');
  if (!consultationId) return;
  try {
    const consultation = await loadConsultation(sb, consultationId);
    if (!consultation) {
      res.status(404).json({ error: 'Consultation not found' });
      return;
    }
    const isAdmin = isSuperAdminEmail(req.user!.email);
    let viewer: 'user' | 'mentor' | 'admin' | null = null;
    if (isAdmin) viewer = 'admin';
    else if (consultation.user_id === req.user!.id) viewer = 'user';
    else {
      const mentor = await loadMentorByUserId(sb, req.user!.id);
      if (mentor && mentor.id === consultation.mentor_id) viewer = 'mentor';
    }
    if (!viewer) {
      res.status(404).json({ error: 'Consultation not found' });
      return;
    }
    const [evaluated] = await evaluateConsultations(sb, [consultation]);
    const mapped = await mapConsultation(sb, evaluated, viewer);
    if (viewer === 'user') {
      const [withReview] = await attachMyReviews(sb, [mapped], req.user!.id);
      res.json(withReview);
      return;
    }
    res.json(mapped);
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch consultation' });
  }
});

/** Load a consultation owned by the caller as student, else 404. */
async function loadOwnConsultation(
  sb: Sb,
  consultationId: string,
  userId: string,
  res: Response,
): Promise<Row | null> {
  const consultation = await loadConsultation(sb, consultationId);
  if (!consultation || consultation.user_id !== userId) {
    res.status(404).json({ error: 'Consultation not found' });
    return null;
  }
  const [evaluated] = await evaluateConsultations(sb, [consultation]);
  return evaluated;
}

/**
 * POST /consultations/:id/confirm — student confirms it happened.
 * Stamps user_confirmed_at (releasing the earning to payable); when
 * the mentor has not completed yet, confirming completes it.
 */
studentConnectRouter.post('/consultations/:id/confirm', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const consultationId = parseIdParam(req, res, 'consultation');
  if (!consultationId) return;
  try {
    const consultation = await loadOwnConsultation(sb, consultationId, req.user!.id, res);
    if (!consultation) return;
    if (consultation.status === 'completed') {
      if (!consultation.user_confirmed_at) {
        const { data, error } = await sb
          .from('student_connect_consultations')
          .update({ user_confirmed_at: new Date().toISOString() })
          .eq('id', consultationId)
          .select()
          .single();
        if (error) throw error;
        const updated = data as Row;
        await ensureEarning(sb, updated);
        await writeConsultationEvent(sb, {
          consultationId,
          actorId: req.user!.id,
          action: 'user_confirmed',
          fromStatus: 'completed',
          toStatus: 'completed',
        });
        const mentor = await loadMentorById(sb, updated.mentor_id as string);
        if (mentor) {
          await notify(sb, mentor.user_id as string, {
            type: 'student_connect',
            title: `Consultation ${String(updated.booking_code)} confirmed by student`,
            body: 'The student confirmed the consultation. Your earning is now payable.',
            link: '/student-connect/mentor/earnings',
            metadata: { consultation_id: consultationId, booking_code: updated.booking_code },
          });
        }
        res.json(await mapConsultation(sb, updated, 'user'));
        return;
      }
      res.json(await mapConsultation(sb, consultation, 'user'));
      return;
    }
    if (!['accepted', 'contact_pending', 'consultation_started'].includes(String(consultation.status))) {
      res.status(409).json({
        error:
          consultation.status === 'mentor_notified' || consultation.status === 'confirmed'
            ? 'The mentor has not accepted this consultation yet'
            : `Cannot confirm a consultation that is ${String(consultation.status)}`,
      });
      return;
    }
    const completed = await completeConsultation(sb, consultation, {
      actorId: req.user!.id,
      via: 'user_confirm',
    });
    if (!completed) {
      res.status(409).json({ error: 'Consultation state changed; please refresh' });
      return;
    }
    res.json(await mapConsultation(sb, completed, 'user'));
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to confirm consultation' });
  }
});

/**
 * POST /consultations/:id/cancel — student cancellation.
 * Policy (simple rule + admin override): unpaid -> cancelled;
 * before mentor acceptance -> full refund queued (subscription
 * minutes restored, booking cancelled); after acceptance but before
 * start -> refund queued for admin decision (settings
 * cancellation_policy text is shown to users; admin may reject the
 * refund, restoring the booking); started/completed -> 409 (use
 * refund-request).
 */
studentConnectRouter.post(
  '/consultations/:id/cancel',
  requireAuth,
  validateBody(reasonBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const { reason } = b<{ reason?: string | null }>(req);
    try {
      const consultation = await loadOwnConsultation(sb, consultationId, req.user!.id, res);
      if (!consultation) return;
      const status = String(consultation.status);
      if (['consultation_started', 'completed'].includes(status)) {
        res.status(409).json({ error: 'This consultation has started; request a refund instead' });
        return;
      }
      if (!['payment_pending', 'mentor_notified', 'confirmed', 'accepted', 'contact_pending'].includes(status)) {
        res.status(409).json({ error: `Cannot cancel a consultation that is ${status}` });
        return;
      }
      const nowIso = new Date().toISOString();
      if (status === 'payment_pending') {
        // A captured-but-unverified payment must not vanish: queue refund.
        const payment = await latestScPayment(sb, 'student_connect_consultation', consultationId);
        if (payment && payment.status === 'paid') {
          const outcome = await ensureConsultationRefund(
            sb,
            { ...consultation, payment_id: payment.id },
            { reason: reason?.trim() || 'Student cancelled after payment', attemptRazorpay: false },
          );
          const updated = await transitionConsultation(sb, consultationId, ['payment_pending'], {
            status: 'refund_pending',
            payment_id: payment.id,
            refund_id: outcome.refund ? outcome.refund.id : null,
            status_before_refund: status,
            cancelled_at: nowIso,
            cancel_reason: reason?.trim() || null,
          });
          if (!updated) {
            res.status(409).json({ error: 'Consultation state changed; please refresh' });
            return;
          }
          await writeConsultationEvent(sb, {
            consultationId,
            actorId: req.user!.id,
            action: 'cancelled',
            fromStatus: status,
            toStatus: 'refund_pending',
            reason: reason?.trim() || null,
          });
          res.json(await mapConsultation(sb, updated, 'user'));
          return;
        }
        const updated = await transitionConsultation(sb, consultationId, ['payment_pending'], {
          status: 'cancelled',
          cancelled_at: nowIso,
          cancel_reason: reason?.trim() || null,
        });
        if (!updated) {
          res.status(409).json({ error: 'Consultation state changed; please refresh' });
          return;
        }
        if (consultation.subscription_id) await restoreSubscriptionMinutes(sb, consultation);
        await writeConsultationEvent(sb, {
          consultationId,
          actorId: req.user!.id,
          action: 'cancelled',
          fromStatus: status,
          toStatus: 'cancelled',
          reason: reason?.trim() || null,
        });
        res.json(await mapConsultation(sb, updated, 'user'));
        return;
      }

      const beforeAcceptance = status === 'mentor_notified' || status === 'confirmed';
      const outcome = await ensureConsultationRefund(sb, consultation, {
        reason: reason?.trim() || (beforeAcceptance ? 'Student cancelled before mentor acceptance' : 'Student cancelled after mentor acceptance'),
        attemptRazorpay: false,
      });
      const toStatus = outcome.refund ? 'refund_pending' : 'cancelled';
      const updated = await transitionConsultation(
        sb,
        consultationId,
        ['mentor_notified', 'confirmed', 'accepted', 'contact_pending'],
        {
          status: toStatus,
          refund_id: outcome.refund ? outcome.refund.id : consultation.refund_id ?? null,
          status_before_refund: toStatus === 'refund_pending' ? status : null,
          cancelled_at: nowIso,
          cancel_reason: reason?.trim() || null,
        },
      );
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'cancelled',
        fromStatus: status,
        toStatus,
        reason: reason?.trim() || null,
        metadata: {
          before_acceptance: beforeAcceptance,
          minutes_restored: outcome.minutes_restored,
          admin_decision_required: !beforeAcceptance && Boolean(outcome.refund),
        },
      });
      const mentor = await loadMentorById(sb, consultation.mentor_id as string);
      if (mentor) {
        await notify(sb, mentor.user_id as string, {
          type: 'student_connect',
          title: `Consultation ${String(consultation.booking_code)} cancelled by student`,
          body: beforeAcceptance
            ? 'The student cancelled before acceptance.'
            : 'The student cancelled after acceptance; admin will decide on the refund.',
          link: '/student-connect/mentor/consultations',
          metadata: { consultation_id: consultationId, booking_code: consultation.booking_code },
        });
      }
      res.json(await mapConsultation(sb, updated, 'user'));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to cancel consultation' });
    }
  },
);

/**
 * POST /consultations/:id/refund-request — student asks for a refund
 * (started/completed/breached/accepted bookings). Queues a pending
 * refund for admin decision; no Razorpay call is made here.
 */
studentConnectRouter.post(
  '/consultations/:id/refund-request',
  requireAuth,
  validateBody(reasonBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const { reason } = b<{ reason?: string | null }>(req);
    try {
      const consultation = await loadOwnConsultation(sb, consultationId, req.user!.id, res);
      if (!consultation) return;
      const status = String(consultation.status);
      if (status === 'refund_pending') {
        res.status(409).json({ error: 'A refund is already pending for this consultation' });
        return;
      }
      if (!['accepted', 'contact_pending', 'consultation_started', 'completed', 'sla_breached', 'mentor_notified', 'confirmed'].includes(status)) {
        res.status(409).json({ error: `Cannot request a refund for a consultation that is ${status}` });
        return;
      }
      if (!consultation.payment_id && !consultation.subscription_id) {
        res.status(400).json({ error: 'This consultation has no payment to refund' });
        return;
      }
      const outcome = await ensureConsultationRefund(sb, consultation, {
        reason: reason?.trim() || 'Student refund request',
        attemptRazorpay: false,
      });
      // Subscription minutes are only restored once admin approves via
      // /admin/consultations/:id/refund when a cash refund row exists;
      // ensureConsultationRefund already restored minutes for pure
      // subscription bookings, so those close as refunded directly.
      const toStatus = outcome.refund ? 'refund_pending' : 'refunded';
      const updated = await transitionConsultation(sb, consultationId, [status], {
        status: toStatus,
        refund_id: outcome.refund ? outcome.refund.id : consultation.refund_id ?? null,
        status_before_refund: toStatus === 'refund_pending' ? status : null,
      });
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      if (toStatus === 'refunded') await reverseEarningIfUnpaid(sb, consultationId);
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'refund_requested',
        fromStatus: status,
        toStatus,
        reason: reason?.trim() || null,
        metadata: { minutes_restored: outcome.minutes_restored },
      });
      res.json(await mapConsultation(sb, updated, 'user'));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to request refund' });
    }
  },
);


// ---------------------------------------------------------------------------
// Premium reviews (migration 018) + moderation / editing (migration 025)
// Ratings exist ONLY for completed premium consultations — free connect
// has no rating anywhere. Hidden reviews (admin moderation) are excluded
// from the mentor's rating_avg/rating_count and from the mentor's list.
// ---------------------------------------------------------------------------

/** Students may edit their own review for 7 days after submitting it. */
export const REVIEW_EDIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function reviewEditableUntil(row: Row): string | null {
  const created = row.created_at ? Date.parse(String(row.created_at)) : NaN;
  if (Number.isNaN(created)) return null;
  return new Date(created + REVIEW_EDIT_WINDOW_MS).toISOString();
}

/** Whitelist review shape; moderation fields only for super admin. */
function mapScReview(row: Row, opts: { admin?: boolean; own?: boolean } = {}): Row {
  const out: Row = {
    id: row.id,
    consultation_id: row.consultation_id,
    mentor_id: row.mentor_id,
    reviewer_id: row.reviewer_id,
    rating: row.rating,
    body: row.body ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
    editable_until: reviewEditableUntil(row),
  };
  if (opts.admin || opts.own) out.is_hidden = Boolean(row.is_hidden);
  if (opts.admin) {
    out.hidden_reason = row.hidden_reason ?? null;
    out.hidden_by = row.hidden_by ?? null;
    out.hidden_at = row.hidden_at ?? null;
  }
  return out;
}

function isMissingColumnError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return (
    e?.code === '42703' ||
    e?.code === 'PGRST204' ||
    /is_hidden|hidden_reason|hidden_by|hidden_at|updated_at/.test(String(e?.message ?? ''))
  );
}

/**
 * Recompute a mentor's rating_avg / rating_count from VISIBLE reviews
 * only (hidden reviews never count). Falls back to the pre-025 column
 * set so review submission keeps working until migration 025 is run.
 */
async function recomputeMentorRating(
  sb: Sb,
  mentorId: string,
): Promise<{ ratingAvg: number; ratingCount: number }> {
  let res = await sb
    .from('student_connect_reviews')
    .select('rating, is_hidden')
    .eq('mentor_id', mentorId);
  if (res.error && isMissingColumnError(res.error)) {
    res = (await sb
      .from('student_connect_reviews')
      .select('rating')
      .eq('mentor_id', mentorId)) as typeof res;
  }
  const { data, error } = res;
  if (error) throw error;
  const ratings = ((data ?? []) as Row[])
    .filter((r) => !r.is_hidden)
    .map((r) => Number(r.rating))
    .filter((n) => Number.isFinite(n));
  const ratingAvg = ratings.length
    ? Math.round((ratings.reduce((a, b2) => a + b2, 0) / ratings.length) * 100) / 100
    : 0;
  const { error: mentorError } = await sb
    .from('student_connect_mentors')
    .update({ rating_avg: ratingAvg, rating_count: ratings.length })
    .eq('id', mentorId);
  if (mentorError) throw mentorError;
  return { ratingAvg, ratingCount: ratings.length };
}

/**
 * Attach the caller's own review (my_review, or null) to mapped
 * consultations so the student UI can show their existing rating and
 * offer Edit inside the 7-day window after a reload.
 */
async function attachMyReviews(sb: Sb, mapped: Row[], userId: string): Promise<Row[]> {
  if (mapped.length === 0) return mapped;
  const ids = mapped.map((c) => c.id as string).filter(Boolean);
  const { data, error } = await sb
    .from('student_connect_reviews')
    .select('*')
    .in('consultation_id', ids)
    .eq('reviewer_id', userId);
  if (error) throw error;
  const byConsultation = new Map<string, Row>();
  for (const r of (data ?? []) as Row[]) {
    byConsultation.set(r.consultation_id as string, mapScReview(r, { own: true }));
  }
  return mapped.map((c) => ({ ...c, my_review: byConsultation.get(c.id as string) ?? null }));
}

const reviewBodySchema = z.object({
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().max(2000).optional().nullable(),
});

/**
 * POST /consultations/:id/review — completed premium consultations
 * only, once per booking. Recomputes rating_avg / rating_count from
 * visible reviews. Edit afterwards via PUT|PATCH (7-day window).
 */
studentConnectRouter.post(
  '/consultations/:id/review',
  requireAuth,
  validateBody(reviewBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const body = b<{ rating: number; body?: string | null }>(req);
    try {
      const consultation = await loadOwnConsultation(sb, consultationId, req.user!.id, res);
      if (!consultation) return;
      if (consultation.status !== 'completed') {
        res.status(409).json({ error: 'Only completed consultations can be reviewed' });
        return;
      }
      const { data: existingData, error: existingError } = await sb
        .from('student_connect_reviews')
        .select('id')
        .eq('consultation_id', consultationId)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existingData) {
        res.status(409).json({ error: 'You have already reviewed this consultation' });
        return;
      }
      const { data, error } = await sb
        .from('student_connect_reviews')
        .insert({
          consultation_id: consultationId,
          mentor_id: consultation.mentor_id,
          reviewer_id: req.user!.id,
          rating: body.rating,
          body: body.body?.trim() ? body.body.trim() : null,
        })
        .select()
        .single();
      if (error) throw error;
      const review = data as Row;
      const { ratingAvg, ratingCount } = await recomputeMentorRating(
        sb,
        consultation.mentor_id as string,
      );
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'reviewed',
        fromStatus: 'completed',
        toStatus: 'completed',
        metadata: { rating: body.rating },
      });
      const mentor = await loadMentorById(sb, consultation.mentor_id as string);
      if (mentor) {
        await notify(sb, mentor.user_id as string, {
          type: 'student_connect',
          title: `New ${body.rating}-star review`,
          body: body.body?.trim() ? body.body.trim().slice(0, 200) : 'A student reviewed your consultation.',
          link: '/student-connect/mentor?section=reviews',
          metadata: { consultation_id: consultationId, rating: body.rating },
        });
      }
      res.status(201).json({
        review: mapScReview(review, { own: true }),
        mentor_rating_avg: ratingAvg,
        mentor_rating_count: ratingCount,
      });
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '23505') {
        res.status(409).json({ error: 'You have already reviewed this consultation' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to submit review' });
    }
  },
);


/**
 * PUT|PATCH /consultations/:id/review — edit OWN review within 7 days
 * of submission. One review per booking still holds (this updates the
 * existing row, never inserts). Someone else's booking is a 404, a
 * missing review is a 404, and after the window it is a 409. A hidden
 * (moderated) review stays hidden after an edit and still does not
 * count toward the mentor's rating.
 */
async function editReviewHandler(req: AuthedRequest, res: Response): Promise<void> {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const consultationId = parseIdParam(req, res, 'consultation');
  if (!consultationId) return;
  const body = b<{ rating: number; body?: string | null }>(req);
  try {
    const consultation = await loadOwnConsultation(sb, consultationId, req.user!.id, res);
    if (!consultation) return;
    if (consultation.status !== 'completed') {
      res.status(409).json({ error: 'Only completed consultations can be reviewed' });
      return;
    }
    const { data: existingData, error: existingError } = await sb
      .from('student_connect_reviews')
      .select('*')
      .eq('consultation_id', consultationId)
      .maybeSingle();
    if (existingError) throw existingError;
    const existing = existingData as Row | null;
    if (!existing || existing.reviewer_id !== req.user!.id) {
      res.status(404).json({ error: 'No review found for this consultation' });
      return;
    }
    const createdMs = existing.created_at ? Date.parse(String(existing.created_at)) : NaN;
    if (!Number.isNaN(createdMs) && Date.now() - createdMs > REVIEW_EDIT_WINDOW_MS) {
      res.status(409).json({
        error: 'Reviews can only be edited within 7 days of submission',
        editable_until: reviewEditableUntil(existing),
      });
      return;
    }
    const patch: Row = {
      rating: body.rating,
      body: body.body?.trim() ? body.body.trim() : null,
      updated_at: new Date().toISOString(),
    };
    let { data, error } = await sb
      .from('student_connect_reviews')
      .update(patch)
      .eq('id', existing.id as string)
      .eq('reviewer_id', req.user!.id)
      .select()
      .single();
    if (error && isMissingColumnError(error)) {
      // Pre-025 database (no updated_at yet): edit still works.
      delete patch.updated_at;
      ({ data, error } = await sb
        .from('student_connect_reviews')
        .update(patch)
        .eq('id', existing.id as string)
        .eq('reviewer_id', req.user!.id)
        .select()
        .single());
    }
    if (error) throw error;
    const review = data as Row;
    const { ratingAvg, ratingCount } = await recomputeMentorRating(
      sb,
      consultation.mentor_id as string,
    );
    await writeConsultationEvent(sb, {
      consultationId,
      actorId: req.user!.id,
      action: 'review_edited',
      fromStatus: 'completed',
      toStatus: 'completed',
      metadata: { rating: body.rating, previous_rating: existing.rating },
    });
    res.json({
      review: mapScReview(review, { own: true }),
      mentor_rating_avg: ratingAvg,
      mentor_rating_count: ratingCount,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update review' });
  }
}
studentConnectRouter.put(
  '/consultations/:id/review',
  requireAuth,
  validateBody(reviewBodySchema),
  editReviewHandler,
);
studentConnectRouter.patch(
  '/consultations/:id/review',
  requireAuth,
  validateBody(reviewBodySchema),
  editReviewHandler,
);

// ---------------------------------------------------------------------------
// Super admin: review moderation (migration 025)
// ---------------------------------------------------------------------------

const adminReviewQuerySchema = z.object({
  hidden: z.enum(['all', 'visible', 'hidden']).default('all'),
  mentor_id: uuidSchema.optional(),
  ...paginationSchema,
});
type AdminReviewQuery = z.infer<typeof adminReviewQuerySchema>;

/**
 * GET /admin/reviews?hidden=all|visible|hidden&mentor_id — every
 * premium review incl. hidden ones, with mentor/reviewer/booking
 * labels for the moderation UI.
 */
studentConnectRouter.get(
  '/admin/reviews',
  requireAuth,
  requireSuperAdmin,
  validateQuery(adminReviewQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const query = q<AdminReviewQuery>(req);
    try {
      let builder = sb
        .from('student_connect_reviews')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(1000);
      if (query.mentor_id) builder = builder.eq('mentor_id', query.mentor_id);
      const { data, error } = await builder;
      if (error) throw error;
      let rows = (data ?? []) as Row[];
      if (query.hidden === 'hidden') rows = rows.filter((r) => Boolean(r.is_hidden));
      if (query.hidden === 'visible') rows = rows.filter((r) => !r.is_hidden);
      const total = rows.length;
      const from = (query.page - 1) * query.limit;
      const pageRows = rows.slice(from, from + query.limit);
      const mentorIds = [...new Set(pageRows.map((r) => r.mentor_id as string).filter(Boolean))];
      const consultationIds = [
        ...new Set(pageRows.map((r) => r.consultation_id as string).filter(Boolean)),
      ];
      const [mentorsRes, consultationsRes, profiles] = await Promise.all([
        mentorIds.length
          ? sb.from('student_connect_mentors').select('id, full_name, college_id').in('id', mentorIds)
          : Promise.resolve({ data: [] as Row[], error: null }),
        consultationIds.length
          ? sb.from('student_connect_consultations').select('id, booking_code').in('id', consultationIds)
          : Promise.resolve({ data: [] as Row[], error: null }),
        getProfilesByUserIds(sb, [...new Set(pageRows.map((r) => r.reviewer_id as string))]),
      ]);
      if (mentorsRes.error) throw mentorsRes.error;
      if (consultationsRes.error) throw consultationsRes.error;
      const mentorsById = new Map(((mentorsRes.data ?? []) as Row[]).map((m) => [m.id as string, m]));
      const bookingById = new Map(
        ((consultationsRes.data ?? []) as Row[]).map((c) => [c.id as string, c.booking_code]),
      );
      const details = pageRows.map((r) => ({
        ...mapScReview(r, { admin: true }),
        mentor_name: mentorsById.get(r.mentor_id as string)?.full_name ?? null,
        reviewer_name:
          profiles.get(r.reviewer_id as string)?.student?.full_name ??
          profiles.get(r.reviewer_id as string)?.alumni?.full_name ??
          null,
        booking_code: bookingById.get(r.consultation_id as string) ?? null,
      }));
      res.json(paginatedResponse(details, total, query.page, query.limit));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch reviews' });
    }
  },
);

const adminReviewModerationBodySchema = z.object({
  reason: z.string().trim().min(1).max(2000).optional().nullable(),
});

/**
 * POST /admin/reviews/:id/hide|unhide — hide requires a reason.
 * Recomputes the mentor rating excluding hidden reviews and writes an
 * audit row. Needs migration 025; before it runs this answers an
 * honest 503 instead of pretending to moderate.
 */
function adminReviewModerationHandler(hide: boolean) {
  return async (req: AuthedRequest, res: Response): Promise<void> => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const reviewId = parseIdParam(req, res, 'review');
    if (!reviewId) return;
    const { reason } = b<{ reason?: string | null }>(req);
    const cleanReason = reason?.trim() ? reason.trim() : null;
    if (hide && !cleanReason) {
      res.status(400).json({ error: 'A reason is required to hide a review' });
      return;
    }
    try {
      const { data: existingData, error: existingError } = await sb
        .from('student_connect_reviews')
        .select('*')
        .eq('id', reviewId)
        .maybeSingle();
      if (existingError) throw existingError;
      const existing = existingData as Row | null;
      if (!existing) {
        res.status(404).json({ error: 'Review not found' });
        return;
      }
      const patch: Row = hide
        ? {
            is_hidden: true,
            hidden_reason: cleanReason,
            hidden_by: req.user!.id,
            hidden_at: new Date().toISOString(),
          }
        : { is_hidden: false, hidden_reason: null, hidden_by: null, hidden_at: null };
      const { data, error } = await sb
        .from('student_connect_reviews')
        .update(patch)
        .eq('id', reviewId)
        .select()
        .single();
      if (error) throw error;
      const review = data as Row;
      const { ratingAvg, ratingCount } = await recomputeMentorRating(
        sb,
        existing.mentor_id as string,
      );
      await writeApprovalAudit(
        sb,
        req.user!.id,
        hide ? 'student_connect.review.hidden' : 'student_connect.review.unhidden',
        'student_connect_review',
        reviewId,
        {
          mentor_id: existing.mentor_id,
          consultation_id: existing.consultation_id,
          reason: cleanReason,
          mentor_rating_avg: ratingAvg,
          mentor_rating_count: ratingCount,
        },
      );
      res.json({
        review: mapScReview(review, { admin: true }),
        mentor_rating_avg: ratingAvg,
        mentor_rating_count: ratingCount,
      });
    } catch (err) {
      if (isMissingColumnError(err)) {
        res.status(503).json({
          error: 'Review moderation is not available yet — run migration 025 in Supabase first',
        });
        return;
      }
      res
        .status(dbErrorStatus(err as { code?: string }))
        .json({ error: hide ? 'Failed to hide review' : 'Failed to unhide review' });
    }
  };
}
studentConnectRouter.post(
  '/admin/reviews/:id/hide',
  requireAuth,
  requireSuperAdmin,
  validateBody(adminReviewModerationBodySchema),
  adminReviewModerationHandler(true),
);
studentConnectRouter.post(
  '/admin/reviews/:id/unhide',
  requireAuth,
  requireSuperAdmin,
  validateBody(adminReviewModerationBodySchema),
  adminReviewModerationHandler(false),
);

// ---------------------------------------------------------------------------
// Mentor premium actions + dashboard
// ---------------------------------------------------------------------------

/**
 * Load the caller's mentor record + a consultation assigned to them.
 * Not-a-mentor -> 403; someone else's booking -> 404 (no leak).
 */
async function loadMentorConsultation(
  sb: Sb,
  req: AuthedRequest,
  consultationId: string,
  res: Response,
  opts: { requireApproved?: boolean } = {},
): Promise<{ mentor: Row; consultation: Row } | null> {
  const mentor = await loadMentorByUserId(sb, req.user!.id);
  if (!mentor) {
    res.status(403).json({ error: 'Only Student Connect mentors can do this' });
    return null;
  }
  if (opts.requireApproved && mentor.verification_status !== 'approved') {
    res.status(403).json({ error: 'Only approved mentors can do this' });
    return null;
  }
  const consultation = await loadConsultation(sb, consultationId);
  if (!consultation || consultation.mentor_id !== mentor.id) {
    res.status(404).json({ error: 'Consultation not found' });
    return null;
  }
  const [evaluated] = await evaluateConsultations(sb, [consultation]);
  return { mentor, consultation: evaluated };
}

const mentorConsultationsQuerySchema = z.object({
  status: z.enum(CONSULTATION_STATUSES).optional(),
  ...paginationSchema,
});

/** GET /mentor/consultations?status — own bookings only (SLA-lazy). */
studentConnectRouter.get(
  '/mentor/consultations',
  requireAuth,
  validateQuery(mentorConsultationsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const query = q<{ status?: string; page: number; limit: number }>(req);
    try {
      const mentor = await loadMentorByUserId(sb, req.user!.id);
      if (!mentor) {
        res.status(403).json({ error: 'Only Student Connect mentors can view mentor consultations' });
        return;
      }
      const { data, error } = await sb
        .from('student_connect_consultations')
        .select('*')
        .eq('mentor_id', mentor.id)
        .order('created_at', { ascending: false })
        .limit(500);
      if (error) throw error;
      // Filter after lazy SLA evaluation so breached rows do not
      // appear under their pre-breach status.
      let evaluated = await evaluateConsultations(sb, (data ?? []) as Row[]);
      if (query.status) evaluated = evaluated.filter((r) => r.status === query.status);
      const total = evaluated.length;
      const from = (query.page - 1) * query.limit;
      const pageRows = evaluated.slice(from, from + query.limit);
      res.json(paginatedResponse(await mapConsultations(sb, pageRows, 'mentor'), total, query.page, query.limit));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch mentor consultations' });
    }
  },
);

const acceptBodySchema = z.object({
  meeting_url: httpUrlSchema.optional().nullable(),
});

/**
 * POST /consultations/:id/accept — mentor commits: stamps accepted_at
 * and moves mentor_notified/confirmed -> contact_pending (accepted,
 * awaiting contact/start; the SLA still requires starting by the
 * deadline). Optional meeting_url for the call.
 */
studentConnectRouter.post(
  '/consultations/:id/accept',
  requireAuth,
  validateBody(acceptBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const body = b<{ meeting_url?: string | null }>(req);
    try {
      const loaded = await loadMentorConsultation(sb, req, consultationId, res, { requireApproved: true });
      if (!loaded) return;
      const { consultation } = loaded;
      if (!['mentor_notified', 'confirmed'].includes(String(consultation.status))) {
        res.status(409).json({ error: `Cannot accept a consultation that is ${String(consultation.status)}` });
        return;
      }
      const updated = await transitionConsultation(sb, consultationId, ['mentor_notified', 'confirmed'], {
        status: 'contact_pending',
        accepted_at: consultation.accepted_at ?? new Date().toISOString(),
        meeting_url: body.meeting_url ?? consultation.meeting_url ?? null,
      });
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'accepted',
        fromStatus: String(consultation.status),
        toStatus: 'contact_pending',
      });
      await notify(sb, consultation.user_id as string, {
        type: 'student_connect',
        title: `Mentor accepted consultation ${String(consultation.booking_code)}`,
        body: 'Your mentor accepted and will contact you through the consultation thread.',
        link: '/student-connect/consultations',
        metadata: { consultation_id: consultationId, booking_code: consultation.booking_code, conversation_id: consultation.conversation_id ?? null },
      });
      res.json(await mapConsultation(sb, updated, 'mentor'));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to accept consultation' });
    }
  },
);

/**
 * POST /consultations/:id/decline — mentor cannot take it. Paid
 * bookings go to refund_pending (admin queue; admin may reassign
 * instead of refunding), subscription minutes are restored and the
 * booking closes cancelled. Allowed even if the mentor was suspended
 * after booking, so the student is never trapped.
 */
studentConnectRouter.post(
  '/consultations/:id/decline',
  requireAuth,
  validateBody(reasonBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const { reason } = b<{ reason?: string | null }>(req);
    try {
      const loaded = await loadMentorConsultation(sb, req, consultationId, res);
      if (!loaded) return;
      const { consultation } = loaded;
      const status = String(consultation.status);
      if (!['mentor_notified', 'confirmed', 'accepted', 'contact_pending'].includes(status)) {
        res.status(409).json({ error: `Cannot decline a consultation that is ${status}` });
        return;
      }
      const outcome = await ensureConsultationRefund(sb, consultation, {
        reason: reason?.trim() || 'Mentor declined the consultation',
        attemptRazorpay: false,
      });
      const toStatus = outcome.refund ? 'refund_pending' : 'cancelled';
      const updated = await transitionConsultation(
        sb,
        consultationId,
        ['mentor_notified', 'confirmed', 'accepted', 'contact_pending'],
        {
          status: toStatus,
          refund_id: outcome.refund ? outcome.refund.id : consultation.refund_id ?? null,
          status_before_refund: toStatus === 'refund_pending' ? status : null,
          cancelled_at: new Date().toISOString(),
          cancel_reason: reason?.trim() || 'Mentor declined',
        },
      );
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'declined',
        fromStatus: status,
        toStatus,
        reason: reason?.trim() || null,
        metadata: { minutes_restored: outcome.minutes_restored, admin_action_needed: toStatus === 'refund_pending' },
      });
      await notify(sb, consultation.user_id as string, {
        type: 'student_connect',
        title: `Mentor declined consultation ${String(consultation.booking_code)}`,
        body:
          toStatus === 'refund_pending'
            ? 'The mentor could not take your consultation. Admin will reassign you or process a refund.'
            : 'The mentor could not take your consultation. Your subscription minutes were restored.',
        link: '/student-connect/consultations',
        metadata: { consultation_id: consultationId, booking_code: consultation.booking_code },
      });
      res.json(await mapConsultation(sb, updated, 'mentor'));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to decline consultation' });
    }
  },
);

/**
 * POST /consultations/:id/start — "Call / Start Consultation": stamps
 * consultation_started_at (this is what meets the SLA), keeps the
 * messaging thread, optional meeting_url. Only one live consultation
 * per mentor at a time.
 */
studentConnectRouter.post(
  '/consultations/:id/start',
  requireAuth,
  validateBody(acceptBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const body = b<{ meeting_url?: string | null }>(req);
    try {
      const loaded = await loadMentorConsultation(sb, req, consultationId, res, { requireApproved: true });
      if (!loaded) return;
      const { mentor, consultation } = loaded;
      const status = String(consultation.status);
      if (!['mentor_notified', 'confirmed', 'accepted', 'contact_pending'].includes(status)) {
        res.status(409).json({ error: `Cannot start a consultation that is ${status}` });
        return;
      }
      const { data: liveData, error: liveError } = await sb
        .from('student_connect_consultations')
        .select('id')
        .eq('mentor_id', mentor.id)
        .eq('status', 'consultation_started');
      if (liveError) throw liveError;
      if (((liveData ?? []) as Row[]).some((r) => r.id !== consultationId)) {
        res.status(409).json({ error: 'Another consultation is already in progress' });
        return;
      }
      const nowIso = new Date().toISOString();
      const updated = await transitionConsultation(
        sb,
        consultationId,
        ['mentor_notified', 'confirmed', 'accepted', 'contact_pending'],
        {
          status: 'consultation_started',
          accepted_at: consultation.accepted_at ?? nowIso,
          consultation_started_at: nowIso,
          meeting_url: body.meeting_url ?? consultation.meeting_url ?? null,
        },
      );
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'started',
        fromStatus: status,
        toStatus: 'consultation_started',
        metadata: { meeting_url: updated.meeting_url ?? null },
      });
      await notify(sb, consultation.user_id as string, {
        type: 'student_connect',
        title: `Consultation ${String(consultation.booking_code)} started`,
        body: updated.meeting_url
          ? `Your mentor started the consultation. Join: ${String(updated.meeting_url)}`
          : 'Your mentor started the consultation. Open the consultation thread to chat.',
        link: consultation.conversation_id ? `/messages/${String(consultation.conversation_id)}` : '/student-connect/consultations',
        metadata: { consultation_id: consultationId, booking_code: consultation.booking_code, meeting_url: updated.meeting_url ?? null },
      });
      res.json(await mapConsultation(sb, updated, 'mentor'));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to start consultation' });
    }
  },
);

/**
 * POST /consultations/:id/complete — mentor marks done; earnings row
 * is created (pending until student confirms / 72h), student is
 * notified to confirm + review.
 */
studentConnectRouter.post('/consultations/:id/complete', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  const consultationId = parseIdParam(req, res, 'consultation');
  if (!consultationId) return;
  try {
    const loaded = await loadMentorConsultation(sb, req, consultationId, res, { requireApproved: true });
    if (!loaded) return;
    const { consultation } = loaded;
    if (!['accepted', 'contact_pending', 'consultation_started'].includes(String(consultation.status))) {
      res.status(409).json({ error: `Cannot complete a consultation that is ${String(consultation.status)}` });
      return;
    }
    const completed = await completeConsultation(sb, consultation, {
      actorId: req.user!.id,
      via: 'mentor',
    });
    if (!completed) {
      res.status(409).json({ error: 'Consultation state changed; please refresh' });
      return;
    }
    res.json(await mapConsultation(sb, completed, 'mentor'));
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to complete consultation' });
  }
});

async function requireOwnMentorRecord(sb: Sb, req: AuthedRequest, res: Response): Promise<Row | null> {
  const mentor = await loadMentorByUserId(sb, req.user!.id);
  if (!mentor) {
    res.status(404).json({ error: 'No mentor application found' });
    return null;
  }
  return mentor;
}

function sumPaise(rows: Row[], field: string): number {
  return rows.reduce((acc, r) => acc + (typeof r[field] === 'number' ? (r[field] as number) : 0), 0);
}

/**
 * GET /mentor/dashboard — verification status, new/active/completed
 * consultation counts, free inbox count, earnings summary, rating.
 */
studentConnectRouter.get('/mentor/dashboard', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const mentor = await requireOwnMentorRecord(sb, req, res);
    if (!mentor) return;
    const [consultationsRes, earningsRes, freeRes] = await Promise.all([
      sb
        .from('student_connect_consultations')
        .select('*')
        .eq('mentor_id', mentor.id)
        .order('created_at', { ascending: false })
        .limit(500),
      sb.from('student_connect_earnings').select('*').eq('mentor_id', mentor.id).limit(1000),
      mentor.college_id
        ? sb
            .from('student_connect_requests')
            .select('id, mentor_id, requester_id')
            .eq('college_id', mentor.college_id)
            .eq('status', 'pending')
            .limit(500)
        : Promise.resolve({ data: [] as Row[], error: null }),
    ]);
    if (consultationsRes.error) throw consultationsRes.error;
    if (earningsRes.error) throw earningsRes.error;
    if (freeRes.error) throw freeRes.error;
    const consultations = await evaluateConsultations(sb, (consultationsRes.data ?? []) as Row[]);
    const earnings = (earningsRes.data ?? []) as Row[];
    const byStatus = (statuses: string[]): number =>
      consultations.filter((c) => statuses.includes(String(c.status))).length;
    const freeInbox = ((freeRes.data ?? []) as Row[]).filter(
      (r) => r.requester_id !== req.user!.id && (!r.mentor_id || r.mentor_id === mentor.id),
    ).length;
    res.json({
      mentor_id: mentor.id,
      verification_status: mentor.verification_status,
      availability_status: mentor.availability_status,
      rating_avg: typeof mentor.rating_avg === 'number' ? mentor.rating_avg : Number(mentor.rating_avg ?? 0),
      rating_count: mentor.rating_count ?? 0,
      new_requests: byStatus(['mentor_notified', 'confirmed']),
      active_consultations: byStatus(['accepted', 'contact_pending', 'consultation_started']),
      completed_consultations: byStatus(['completed']),
      sla_breached: consultations.filter((c) => c.sla_breached_at).length,
      free_inbox_count: freeInbox,
      earnings: {
        pending_paise: sumPaise(earnings.filter((e) => e.status === 'pending'), 'net_paise'),
        payable_paise: sumPaise(earnings.filter((e) => e.status === 'payable'), 'net_paise'),
        paid_paise: sumPaise(earnings.filter((e) => e.status === 'paid'), 'net_paise'),
      },
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch mentor dashboard' });
  }
});

/** GET /mentor/earnings — own earning rows + summary. */
studentConnectRouter.get('/mentor/earnings', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const mentor = await requireOwnMentorRecord(sb, req, res);
    if (!mentor) return;
    const { data, error } = await sb
      .from('student_connect_earnings')
      .select('*')
      .eq('mentor_id', mentor.id)
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    res.json({
      data: rows,
      summary: {
        pending_paise: sumPaise(rows.filter((e) => e.status === 'pending'), 'net_paise'),
        payable_paise: sumPaise(rows.filter((e) => e.status === 'payable'), 'net_paise'),
        paid_paise: sumPaise(rows.filter((e) => e.status === 'paid'), 'net_paise'),
        reversed_paise: sumPaise(rows.filter((e) => e.status === 'reversed'), 'net_paise'),
      },
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch earnings' });
  }
});

/** GET /mentor/payouts — own manual payout records. */
studentConnectRouter.get('/mentor/payouts', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const mentor = await requireOwnMentorRecord(sb, req, res);
    if (!mentor) return;
    const { data, error } = await sb
      .from('student_connect_payouts')
      .select('*')
      .eq('mentor_id', mentor.id)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    res.json({ data: (data ?? []) as Row[] });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch payouts' });
  }
});

/** GET /mentor/reviews — visible reviews of own consultations (hidden excluded). */
studentConnectRouter.get('/mentor/reviews', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const mentor = await requireOwnMentorRecord(sb, req, res);
    if (!mentor) return;
    const { data, error } = await sb
      .from('student_connect_reviews')
      .select('*')
      .eq('mentor_id', mentor.id)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    // Admin-hidden reviews never reach the mentor (migration 025).
    const visible = ((data ?? []) as Row[]).filter((r) => !r.is_hidden);
    res.json({
      data: visible.map((r) => mapScReview(r)),
      rating_avg: typeof mentor.rating_avg === 'number' ? mentor.rating_avg : Number(mentor.rating_avg ?? 0),
      rating_count: mentor.rating_count ?? 0,
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch reviews' });
  }
});

// ---------------------------------------------------------------------------
// Subscriptions (student side)
// ---------------------------------------------------------------------------

/** GET /subscription-plans — active plans (auth), for purchase UI. */
studentConnectRouter.get('/subscription-plans', requireAuth, async (_req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const settings = await getSettings(sb);
    const { data, error } = await sb
      .from('student_connect_subscription_plans')
      .select('*')
      .eq('is_active', true)
      .order('created_at', { ascending: true });
    if (error) throw error;
    res.json({
      subscription_enabled: settings.subscription_enabled && settings.premium_enabled,
      data: (data ?? []) as Row[],
    });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch subscription plans' });
  }
});

const purchaseBodySchema = z.object({ plan_id: uuidSchema });

/**
 * POST /subscriptions/purchase — create a payment_pending subscription
 * + Razorpay order at the plan's server-side price. An identical
 * unpaid purchase inside 30 minutes is replayed, not duplicated.
 */
studentConnectRouter.post(
  '/subscriptions/purchase',
  requireAuth,
  validateBody(purchaseBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const { plan_id } = b<{ plan_id: string }>(req);
    const me = req.user!.id;
    try {
      const settings = await getSettings(sb);
      if (!settings.premium_enabled || !settings.subscription_enabled) {
        res.status(403).json({ error: 'Subscriptions are currently disabled' });
        return;
      }
      const { data: planData, error: planError } = await sb
        .from('student_connect_subscription_plans')
        .select('*')
        .eq('id', plan_id)
        .maybeSingle();
      if (planError) throw planError;
      const plan = (planData as Row | null) ?? null;
      if (!plan || plan.is_active !== true) {
        res.status(404).json({ error: 'Subscription plan not found' });
        return;
      }
      if (plan.college_id) {
        const college = await loadPublishedCollege(sb, plan.college_id as string);
        if (!college) {
          res.status(404).json({ error: 'Subscription plan not found' });
          return;
        }
      }
      if (!getRazorpayClient()) {
        res.status(503).json({ error: 'Payments are not configured yet' });
        return;
      }
      const { data: pendingData, error: pendingError } = await sb
        .from('student_connect_subscriptions')
        .select('*')
        .eq('user_id', me)
        .eq('plan_id', plan_id)
        .eq('status', 'payment_pending')
        .order('created_at', { ascending: false });
      if (pendingError) throw pendingError;
      const cutoff = Date.now() - BOOKING_DEDUPE_WINDOW_MINUTES * 60_000;
      const duplicate = ((pendingData ?? []) as Row[]).find(
        (r) => Date.parse(String(r.created_at)) >= cutoff,
      );
      if (duplicate) {
        const existingPayment = await latestScPayment(sb, 'student_connect_subscription', duplicate.id as string);
        if (existingPayment && existingPayment.status === 'paid') {
          const activated = await activateSubscription(sb, duplicate.id as string, {
            paymentId: existingPayment.id as string,
            actorId: me,
            via: 'purchase_replay',
          });
          res.json({
            subscription: mapSubscription(activated ?? duplicate, plan),
            order: null,
            deduplicated: true,
          });
          return;
        }
        const order = await ensureScOrder(sb, {
          purpose: 'student_connect_subscription',
          purposeId: duplicate.id as string,
          userId: me,
          amountPaise: plan.price_paise as number,
          receipt: `scsub_${String(duplicate.id).slice(0, 18)}`,
        });
        res.json({ subscription: mapSubscription(duplicate, plan), order, deduplicated: true });
        return;
      }
      const { data, error } = await sb
        .from('student_connect_subscriptions')
        .insert({
          user_id: me,
          plan_id,
          college_id: plan.college_id ?? null,
          minutes_total: plan.included_minutes,
          minutes_used: 0,
          status: 'payment_pending',
        })
        .select()
        .single();
      if (error) throw error;
      const subscription = data as Row;
      const order = await ensureScOrder(sb, {
        purpose: 'student_connect_subscription',
        purposeId: subscription.id as string,
        userId: me,
        amountPaise: plan.price_paise as number,
        receipt: `scsub_${String(subscription.id).slice(0, 18)}`,
      });
      res.status(201).json({ subscription: mapSubscription(subscription, plan), order, deduplicated: false });
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e.message === 'Razorpay is not configured') {
        res.status(503).json({ error: 'Payments are not configured yet' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to purchase subscription' });
    }
  },
);

/** POST /subscriptions/:id/verify-payment — owner only, idempotent. */
studentConnectRouter.post(
  '/subscriptions/:id/verify-payment',
  requireAuth,
  validateBody(verifyPaymentBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const subscriptionId = parseIdParam(req, res, 'subscription');
    if (!subscriptionId) return;
    try {
      const { data, error } = await sb
        .from('student_connect_subscriptions')
        .select('*')
        .eq('id', subscriptionId)
        .maybeSingle();
      if (error) throw error;
      const sub = (data as Row | null) ?? null;
      if (!sub || sub.user_id !== req.user!.id) {
        res.status(404).json({ error: 'Subscription not found' });
        return;
      }
      const payment = await verifyScPayment(sb, req, res, {
        purpose: 'student_connect_subscription',
        purposeId: subscriptionId,
      });
      if (!payment) return;
      const activated = await activateSubscription(sb, subscriptionId, {
        paymentId: payment.id as string,
        actorId: req.user!.id,
        via: 'verify_payment',
      });
      const { data: planData } = await sb
        .from('student_connect_subscription_plans')
        .select('*')
        .eq('id', sub.plan_id as string)
        .maybeSingle();
      res.json({
        verified: true,
        subscription: activated ? mapSubscription(activated, (planData as Row | null) ?? null) : null,
      });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to verify subscription payment' });
    }
  },
);

/** GET /subscriptions/mine — own subscriptions + remaining minutes. */
studentConnectRouter.get('/subscriptions/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) return serviceUnavailable(res);
  try {
    const { data, error } = await sb
      .from('student_connect_subscriptions')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    const rows: Row[] = [];
    for (const row of (data ?? []) as Row[]) rows.push(await expireSubscriptionIfDue(sb, row));
    const planIds = [...new Set(rows.map((r) => r.plan_id as string))];
    const plansById = new Map<string, Row>();
    if (planIds.length) {
      const { data: plansData, error: plansError } = await sb
        .from('student_connect_subscription_plans')
        .select('*')
        .in('id', planIds);
      if (plansError) throw plansError;
      for (const p of (plansData ?? []) as Row[]) plansById.set(p.id as string, p);
    }
    res.json({ data: rows.map((r) => mapSubscription(r, plansById.get(r.plan_id as string) ?? null)) });
  } catch (err) {
    res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch subscriptions' });
  }
});

// ---------------------------------------------------------------------------
// Super admin: premium bookings, plans, payouts, analytics, SLA sweep
// ---------------------------------------------------------------------------

const adminConsultationsQuerySchema = z.object({
  status: z.enum(CONSULTATION_STATUSES).optional(),
  college_id: uuidSchema.optional(),
  mentor_id: uuidSchema.optional(),
  q: z.string().trim().max(200).optional(),
  ...paginationSchema,
});

/**
 * GET /admin/consultations?status&college_id&mentor_id&q — booking
 * queue with payment details (SLA-lazy, so breaches surface here even
 * without a scheduler).
 */
studentConnectRouter.get(
  '/admin/consultations',
  requireAuth,
  requireSuperAdmin,
  validateQuery(adminConsultationsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const query = q<{ status?: string; college_id?: string; mentor_id?: string; q?: string; page: number; limit: number }>(req);
    try {
      let builder = sb
        .from('student_connect_consultations')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(1000);
      if (query.college_id) builder = builder.eq('college_id', query.college_id);
      if (query.mentor_id) builder = builder.eq('mentor_id', query.mentor_id);
      const { data, error } = await builder;
      if (error) throw error;
      let rows = await evaluateConsultations(sb, (data ?? []) as Row[]);
      if (query.status) rows = rows.filter((r) => r.status === query.status);
      if (query.q) {
        const needle = query.q.toLowerCase();
        rows = rows.filter((r) =>
          [r.booking_code, r.query, r.category, r.user_id, r.id].some(
            (v) => typeof v === 'string' && v.toLowerCase().includes(needle),
          ),
        );
      }
      const total = rows.length;
      const from = (query.page - 1) * query.limit;
      const pageRows = rows.slice(from, from + query.limit);
      res.json(paginatedResponse(await mapConsultations(sb, pageRows, 'admin'), total, query.page, query.limit));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch consultations' });
    }
  },
);

/** GET /admin/consultations/:id — detail + events + refund record. */
studentConnectRouter.get(
  '/admin/consultations/:id',
  requireAuth,
  requireSuperAdmin,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    try {
      const consultation = await loadConsultation(sb, consultationId);
      if (!consultation) {
        res.status(404).json({ error: 'Consultation not found' });
        return;
      }
      const [evaluated] = await evaluateConsultations(sb, [consultation]);
      const [eventsRes, refundRes, earningRes] = await Promise.all([
        sb
          .from('student_connect_consultation_events')
          .select('*')
          .eq('consultation_id', consultationId)
          .order('created_at', { ascending: false })
          .limit(100),
        evaluated.refund_id
          ? sb.from('refunds').select('*').eq('id', evaluated.refund_id as string).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        sb
          .from('student_connect_earnings')
          .select('*')
          .eq('consultation_id', consultationId)
          .maybeSingle(),
      ]);
      if (eventsRes.error) throw eventsRes.error;
      const detail = await mapConsultation(sb, evaluated, 'admin');
      detail.events = (eventsRes.data ?? []) as Row[];
      detail.refund = (refundRes.data as Row | null) ?? null;
      detail.earning = (earningRes.data as Row | null) ?? null;
      detail.reassigned_from_mentor_id = evaluated.reassigned_from_mentor_id ?? null;
      res.json(detail);
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch consultation' });
    }
  },
);

const reassignBodySchema = z.object({
  mentor_id: uuidSchema,
  reason: z.string().trim().max(2000).optional().nullable(),
});

/**
 * POST /admin/consultations/:id/reassign — move a booking to another
 * approved, premium-enabled mentor OF THE SAME COLLEGE (the student
 * booked that college's verified student). Deadline resets to
 * now + sla_hours, acceptance/start/reminder state resets, a fresh
 * conversation is created with the new mentor (the old thread stays
 * readable by its participants but is unlinked), any pending refund
 * created by a decline/breach is superseded (rejected), and the
 * student + both mentors are notified.
 */
studentConnectRouter.post(
  '/admin/consultations/:id/reassign',
  requireAuth,
  requireSuperAdmin,
  validateBody(reassignBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const body = b<{ mentor_id: string; reason?: string | null }>(req);
    try {
      const consultation = await loadConsultation(sb, consultationId);
      if (!consultation) {
        res.status(404).json({ error: 'Consultation not found' });
        return;
      }
      const [evaluated] = await evaluateConsultations(sb, [consultation]);
      const status = String(evaluated.status);
      if (!['mentor_notified', 'confirmed', 'accepted', 'contact_pending', 'sla_breached', 'refund_pending'].includes(status)) {
        res.status(409).json({ error: `Cannot reassign a consultation that is ${status}` });
        return;
      }
      if (body.mentor_id === evaluated.mentor_id) {
        res.status(400).json({ error: 'Booking is already assigned to this mentor' });
        return;
      }
      const newMentor = await loadMentorById(sb, body.mentor_id);
      if (!newMentor || newMentor.verification_status !== 'approved') {
        res.status(404).json({ error: 'New mentor not available' });
        return;
      }
      if (newMentor.college_id !== evaluated.college_id) {
        res.status(400).json({ error: 'New mentor must be from the same college as the booking' });
        return;
      }
      if (newMentor.premium_enabled === false) {
        res.status(403).json({ error: 'New mentor is not accepting premium consultations' });
        return;
      }
      if (newMentor.user_id === evaluated.user_id) {
        res.status(400).json({ error: 'Cannot reassign a booking to the student themselves' });
        return;
      }
      const { data: activeData, error: activeError } = await sb
        .from('student_connect_consultations')
        .select('id')
        .eq('mentor_id', body.mentor_id)
        .in('status', [...ACTIVE_CONSULTATION_STATUSES]);
      if (activeError) throw activeError;
      if (((activeData ?? []) as Row[]).length >= MAX_ACTIVE_PER_MENTOR) {
        res.status(409).json({ error: 'New mentor is fully booked right now' });
        return;
      }
      // A pending refund (decline/breach) is superseded by reassignment;
      // a processed/approved refund means money already moved — refuse.
      if (evaluated.refund_id) {
        const { data: refundData, error: refundError } = await sb
          .from('refunds')
          .select('*')
          .eq('id', evaluated.refund_id as string)
          .maybeSingle();
        if (refundError) throw refundError;
        const refund = (refundData as Row | null) ?? null;
        if (refund && (refund.status === 'processed' || refund.status === 'approved')) {
          res.status(409).json({ error: 'Refund already initiated; this booking cannot be reassigned' });
          return;
        }
        if (refund && refund.status === 'pending') {
          const { error: rejectError } = await sb
            .from('refunds')
            .update({ status: 'rejected' })
            .eq('id', refund.id as string);
          if (rejectError) throw rejectError;
        }
      }
      const settings = await getSettings(sb);
      const now = new Date();
      const deadline = new Date(now.getTime() + settings.sla_hours * 3600_000);
      const oldMentor = await loadMentorById(sb, evaluated.mentor_id as string);
      const updated = await transitionConsultation(sb, consultationId, [status], {
        mentor_id: body.mentor_id,
        reassigned_from_mentor_id: evaluated.mentor_id,
        status: 'mentor_notified',
        sla_deadline_at: deadline.toISOString(),
        mentor_notified_at: now.toISOString(),
        accepted_at: null,
        consultation_started_at: null,
        reminder_sent_at: null,
        refund_id: null,
        status_before_refund: null,
        cancelled_at: null,
        cancel_reason: null,
        conversation_id: null,
        meeting_url: null,
      });
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      await ensurePremiumConversation(sb, updated, newMentor.user_id as string);
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'reassigned',
        fromStatus: status,
        toStatus: 'mentor_notified',
        reason: body.reason?.trim() || null,
        metadata: {
          from_mentor_id: evaluated.mentor_id,
          to_mentor_id: body.mentor_id,
          sla_deadline_at: deadline.toISOString(),
        },
      });
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.consultation.reassigned', 'student_connect_consultation', consultationId, {
        from_mentor_id: evaluated.mentor_id,
        to_mentor_id: body.mentor_id,
      });
      await notify(sb, evaluated.user_id as string, {
        type: 'student_connect',
        title: `Consultation ${String(evaluated.booking_code)} reassigned`,
        body: `${String(newMentor.full_name ?? 'Another verified student')} will now take your consultation and must start by ${deadline.toISOString()}.`,
        link: '/student-connect/consultations',
        metadata: { consultation_id: consultationId, booking_code: evaluated.booking_code },
      });
      await notify(sb, newMentor.user_id as string, {
        type: 'student_connect',
        title: `Reassigned premium consultation ${String(evaluated.booking_code)}`,
        body: `A consultation was reassigned to you. Question: ${String(evaluated.query).slice(0, 300)} Please start by ${deadline.toISOString()}.`,
        link: '/student-connect/mentor/consultations',
        metadata: { consultation_id: consultationId, booking_code: evaluated.booking_code, conversation_id: updated.conversation_id ?? null },
      });
      if (oldMentor) {
        await notify(sb, oldMentor.user_id as string, {
          type: 'student_connect',
          title: `Consultation ${String(evaluated.booking_code)} reassigned`,
          body: 'Admin reassigned this consultation to another mentor.',
          link: '/student-connect/mentor/consultations',
          metadata: { consultation_id: consultationId, booking_code: evaluated.booking_code },
        });
      }
      res.json(await mapConsultation(sb, updated, 'admin'));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to reassign consultation' });
    }
  },
);

const adminCancelBodySchema = z.object({
  reason: z.string().trim().min(1).max(2000).optional().nullable(),
  refund: z.boolean().optional(),
});

/**
 * POST /admin/consultations/:id/cancel — admin cancellation. Paid /
 * subscription bookings queue a refund (or restore minutes) unless
 * refund:false is passed explicitly.
 */
studentConnectRouter.post(
  '/admin/consultations/:id/cancel',
  requireAuth,
  requireSuperAdmin,
  validateBody(adminCancelBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const body = b<{ reason?: string | null; refund?: boolean }>(req);
    try {
      const consultation = await loadConsultation(sb, consultationId);
      if (!consultation) {
        res.status(404).json({ error: 'Consultation not found' });
        return;
      }
      const [evaluated] = await evaluateConsultations(sb, [consultation]);
      const status = String(evaluated.status);
      if (!['payment_pending', 'mentor_notified', 'confirmed', 'accepted', 'contact_pending', 'consultation_started', 'sla_breached'].includes(status)) {
        res.status(409).json({ error: `Cannot cancel a consultation that is ${status}` });
        return;
      }
      let refundId: string | null = (evaluated.refund_id as string | null) ?? null;
      let toStatus = 'cancelled';
      if (body.refund !== false && (evaluated.payment_id || evaluated.subscription_id)) {
        const outcome = await ensureConsultationRefund(sb, evaluated, {
          reason: body.reason?.trim() || 'Cancelled by admin',
          attemptRazorpay: false,
        });
        if (outcome.refund) {
          refundId = outcome.refund.id as string;
          toStatus = 'refund_pending';
        }
      }
      const updated = await transitionConsultation(sb, consultationId, [status], {
        status: toStatus,
        refund_id: refundId,
        status_before_refund: toStatus === 'refund_pending' ? status : null,
        cancelled_at: new Date().toISOString(),
        cancel_reason: body.reason?.trim() || 'Cancelled by admin',
      });
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'admin_cancelled',
        fromStatus: status,
        toStatus,
        reason: body.reason?.trim() || null,
      });
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.consultation.cancelled', 'student_connect_consultation', consultationId, { to_status: toStatus });
      await notify(sb, evaluated.user_id as string, {
        type: 'student_connect',
        title: `Consultation ${String(evaluated.booking_code)} cancelled by admin`,
        body: toStatus === 'refund_pending' ? 'A refund has been queued for processing.' : 'The booking was cancelled.',
        link: '/student-connect/consultations',
        metadata: { consultation_id: consultationId, booking_code: evaluated.booking_code },
      });
      res.json(await mapConsultation(sb, updated, 'admin'));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to cancel consultation' });
    }
  },
);

const adminRefundBodySchema = z.object({
  reason: z.string().trim().min(1).max(2000).optional().nullable(),
});

/**
 * POST /admin/consultations/:id/refund — process the refund: creates
 * the refunds row if needed and attempts a REAL Razorpay refund.
 * Outcomes are reported honestly: refunded (Razorpay processed /
 * subscription minutes restored), refund_pending with
 * razorpay_status 'pending' (initiated, settling), or refund_pending
 * with an error (Razorpay unconfigured/failed — manual processing).
 */
studentConnectRouter.post(
  '/admin/consultations/:id/refund',
  requireAuth,
  requireSuperAdmin,
  validateBody(adminRefundBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const body = b<{ reason?: string | null }>(req);
    try {
      const consultation = await loadConsultation(sb, consultationId);
      if (!consultation) {
        res.status(404).json({ error: 'Consultation not found' });
        return;
      }
      const [evaluated] = await evaluateConsultations(sb, [consultation]);
      const status = String(evaluated.status);
      if (status === 'refunded') {
        // Same shape as the processed-refund response below, so the
        // frontend type holds on the idempotent replay path too.
        res.json({
          consultation: await mapConsultation(sb, evaluated, 'admin'),
          refund: null,
          minutes_restored: 0,
          razorpay_initiated: false,
          razorpay_status: null,
          earning_reversed: false,
          error: null,
          already_refunded: true,
        });
        return;
      }
      if (!['refund_pending', 'sla_breached', 'cancelled', 'mentor_notified', 'confirmed', 'accepted', 'contact_pending', 'consultation_started', 'completed'].includes(status)) {
        res.status(409).json({ error: `Cannot refund a consultation that is ${status}` });
        return;
      }
      if (!evaluated.payment_id && !evaluated.subscription_id) {
        res.status(400).json({ error: 'This consultation has no payment to refund' });
        return;
      }
      const outcome = await ensureConsultationRefund(sb, evaluated, {
        reason: body.reason?.trim() || 'Refund processed by admin',
        attemptRazorpay: true,
      });
      const refundStatus = outcome.refund ? String(outcome.refund.status) : null;
      const toStatus =
        !outcome.refund || refundStatus === 'processed' ? 'refunded' : 'refund_pending';
      const updated = await transitionConsultation(sb, consultationId, [status], {
        status: toStatus,
        refund_id: outcome.refund ? outcome.refund.id : evaluated.refund_id ?? null,
        status_before_refund: toStatus === 'refund_pending' ? (evaluated.status_before_refund ?? status) : null,
      });
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      const earningReversed = toStatus === 'refunded' || refundStatus === 'approved'
        ? await reverseEarningIfUnpaid(sb, consultationId)
        : false;
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: toStatus === 'refunded' ? 'refunded' : 'refund_initiated',
        fromStatus: status,
        toStatus,
        reason: body.reason?.trim() || null,
        metadata: {
          razorpay_initiated: outcome.razorpay_initiated,
          razorpay_status: outcome.razorpay_status,
          minutes_restored: outcome.minutes_restored,
          error: outcome.error,
        },
      });
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.consultation.refund', 'student_connect_consultation', consultationId, {
        to_status: toStatus,
        razorpay_initiated: outcome.razorpay_initiated,
        razorpay_status: outcome.razorpay_status,
      });
      await notify(sb, evaluated.user_id as string, {
        type: 'student_connect',
        title:
          toStatus === 'refunded'
            ? `Refund completed for consultation ${String(evaluated.booking_code)}`
            : `Refund in progress for consultation ${String(evaluated.booking_code)}`,
        body:
          outcome.minutes_restored > 0
            ? `${outcome.minutes_restored} subscription minutes were restored to your account.`
            : toStatus === 'refunded'
              ? 'Your refund has been processed. Bank credit timelines depend on your bank.'
              : 'Your refund has been initiated and is settling with the payment provider.',
        link: '/student-connect/consultations',
        metadata: { consultation_id: consultationId, booking_code: evaluated.booking_code },
      });
      res.json({
        consultation: await mapConsultation(sb, updated, 'admin'),
        refund: outcome.refund,
        minutes_restored: outcome.minutes_restored,
        razorpay_initiated: outcome.razorpay_initiated,
        razorpay_status: outcome.razorpay_status,
        earning_reversed: earningReversed,
        error: outcome.error,
      });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to process refund' });
    }
  },
);

const refundRejectBodySchema = z.object({
  reason: z.string().trim().min(1).max(2000).optional().nullable(),
  restore_status: z
    .enum(['cancelled', 'mentor_notified', 'contact_pending', 'consultation_started', 'completed'])
    .optional(),
});

/**
 * POST /admin/consultations/:id/refund-reject — admin declines a
 * pending refund. The booking returns to restore_status (default:
 * cancelled when it was cancelled, else its pre-refund status);
 * restoring to an SLA-tracked status resets the deadline fairly.
 */
studentConnectRouter.post(
  '/admin/consultations/:id/refund-reject',
  requireAuth,
  requireSuperAdmin,
  validateBody(refundRejectBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const consultationId = parseIdParam(req, res, 'consultation');
    if (!consultationId) return;
    const body = b<{ reason?: string | null; restore_status?: string }>(req);
    try {
      const consultation = await loadConsultation(sb, consultationId);
      if (!consultation) {
        res.status(404).json({ error: 'Consultation not found' });
        return;
      }
      if (consultation.status !== 'refund_pending') {
        res.status(409).json({ error: 'No pending refund for this consultation' });
        return;
      }
      if (consultation.refund_id) {
        const { data: refundData, error: refundError } = await sb
          .from('refunds')
          .select('*')
          .eq('id', consultation.refund_id as string)
          .maybeSingle();
        if (refundError) throw refundError;
        const refund = (refundData as Row | null) ?? null;
        if (refund && refund.status !== 'pending') {
          res.status(409).json({ error: `Refund is already ${String(refund.status)} and cannot be rejected` });
          return;
        }
        if (refund) {
          const { error: rejectError } = await sb
            .from('refunds')
            .update({ status: 'rejected' })
            .eq('id', refund.id as string);
          if (rejectError) throw rejectError;
        }
      }
      const preRefund = String(consultation.status_before_refund ?? '');
      const restoreStatus =
        body.restore_status ??
        (consultation.cancelled_at
          ? 'cancelled'
          : ['mentor_notified', 'contact_pending', 'consultation_started', 'completed'].includes(preRefund)
            ? preRefund
            : 'cancelled');
      const settings = await getSettings(sb);
      const updates: Row = {
        status: restoreStatus,
        refund_id: null,
        status_before_refund: null,
      };
      if (['mentor_notified', 'contact_pending'].includes(restoreStatus)) {
        updates.sla_deadline_at = new Date(Date.now() + settings.sla_hours * 3600_000).toISOString();
        updates.reminder_sent_at = null;
        updates.cancelled_at = null;
        updates.cancel_reason = null;
      }
      const updated = await transitionConsultation(sb, consultationId, ['refund_pending'], updates);
      if (!updated) {
        res.status(409).json({ error: 'Consultation state changed; please refresh' });
        return;
      }
      await writeConsultationEvent(sb, {
        consultationId,
        actorId: req.user!.id,
        action: 'refund_rejected',
        fromStatus: 'refund_pending',
        toStatus: restoreStatus,
        reason: body.reason?.trim() || null,
      });
      await notify(sb, consultation.user_id as string, {
        type: 'student_connect',
        title: `Refund update for consultation ${String(consultation.booking_code)}`,
        body: body.reason?.trim()
          ? `Your refund request was not approved: ${body.reason.trim()}`
          : 'Your refund request was reviewed and not approved.',
        link: '/student-connect/consultations',
        metadata: { consultation_id: consultationId, booking_code: consultation.booking_code },
      });
      res.json(await mapConsultation(sb, updated, 'admin'));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to reject refund' });
    }
  },
);

// --- Admin subscription plans CRUD -------------------------------------------

const planBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  college_id: uuidSchema.optional().nullable(),
  price_paise: z.number().int().positive(),
  validity_days: z.number().int().min(1).max(3650),
  included_minutes: z.number().int().min(1).max(100000),
  is_active: z.boolean().default(true),
});
const planUpdateBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  college_id: uuidSchema.optional().nullable(),
  price_paise: z.number().int().positive().optional(),
  validity_days: z.number().int().min(1).max(3650).optional(),
  included_minutes: z.number().int().min(1).max(100000).optional(),
  is_active: z.boolean().optional(),
});

/** GET /admin/subscription-plans — all plans incl. inactive. */
studentConnectRouter.get(
  '/admin/subscription-plans',
  requireAuth,
  requireSuperAdmin,
  async (_req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    try {
      const { data, error } = await sb
        .from('student_connect_subscription_plans')
        .select('*')
        .order('created_at', { ascending: true });
      if (error) throw error;
      res.json({ data: (data ?? []) as Row[] });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch subscription plans' });
    }
  },
);

/** POST /admin/subscription-plans — create a plan (college null = all). */
studentConnectRouter.post(
  '/admin/subscription-plans',
  requireAuth,
  requireSuperAdmin,
  validateBody(planBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const body = b<z.infer<typeof planBodySchema>>(req);
    try {
      if (body.college_id) {
        const college = await loadCollege(sb, body.college_id);
        if (!college) {
          res.status(404).json({ error: 'College not found' });
          return;
        }
      }
      const { data, error } = await sb
        .from('student_connect_subscription_plans')
        .insert({
          name: body.name,
          college_id: body.college_id ?? null,
          price_paise: body.price_paise,
          validity_days: body.validity_days,
          included_minutes: body.included_minutes,
          is_active: body.is_active,
        })
        .select()
        .single();
      if (error) throw error;
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.subscription_plan.created', 'student_connect_subscription_plan', (data as Row).id as string, { name: body.name });
      res.status(201).json(data);
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to create subscription plan' });
    }
  },
);

/** PUT /admin/subscription-plans/:id — partial update. */
studentConnectRouter.put(
  '/admin/subscription-plans/:id',
  requireAuth,
  requireSuperAdmin,
  validateBody(planUpdateBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const planId = parseIdParam(req, res, 'subscription plan');
    if (!planId) return;
    const body = b<z.infer<typeof planUpdateBodySchema>>(req);
    try {
      const { data: existing, error: loadError } = await sb
        .from('student_connect_subscription_plans')
        .select('*')
        .eq('id', planId)
        .maybeSingle();
      if (loadError) throw loadError;
      if (!existing) {
        res.status(404).json({ error: 'Subscription plan not found' });
        return;
      }
      if (body.college_id) {
        const college = await loadCollege(sb, body.college_id);
        if (!college) {
          res.status(404).json({ error: 'College not found' });
          return;
        }
      }
      const { data, error } = await sb
        .from('student_connect_subscription_plans')
        .update({ ...body })
        .eq('id', planId)
        .select()
        .single();
      if (error) throw error;
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.subscription_plan.updated', 'student_connect_subscription_plan', planId, { changed: Object.keys(body) });
      res.json(data);
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update subscription plan' });
    }
  },
);

/** DELETE /admin/subscription-plans/:id — refused once purchased. */
studentConnectRouter.delete(
  '/admin/subscription-plans/:id',
  requireAuth,
  requireSuperAdmin,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const planId = parseIdParam(req, res, 'subscription plan');
    if (!planId) return;
    try {
      const { data: subs, error: subsError } = await sb
        .from('student_connect_subscriptions')
        .select('id')
        .eq('plan_id', planId)
        .limit(1);
      if (subsError) throw subsError;
      if (((subs ?? []) as Row[]).length > 0) {
        res.status(409).json({ error: 'Plan has purchases; deactivate it instead of deleting' });
        return;
      }
      const { data, error } = await sb
        .from('student_connect_subscription_plans')
        .delete()
        .eq('id', planId)
        .select('id');
      if (error) throw error;
      if (!data || data.length === 0) {
        res.status(404).json({ error: 'Subscription plan not found' });
        return;
      }
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.subscription_plan.deleted', 'student_connect_subscription_plan', planId, {});
      res.json({ ok: true });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to delete subscription plan' });
    }
  },
);

// --- Admin payouts (manual records; no transfer infrastructure) ------------

const payoutsQuerySchema = z.object({
  mentor_id: uuidSchema.optional(),
  status: z.enum(['pending', 'processed', 'failed']).optional(),
  ...paginationSchema,
});

/** GET /admin/payouts?mentor_id&status — payout records. */
studentConnectRouter.get(
  '/admin/payouts',
  requireAuth,
  requireSuperAdmin,
  validateQuery(payoutsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const query = q<{ mentor_id?: string; status?: string; page: number; limit: number }>(req);
    try {
      let builder = sb
        .from('student_connect_payouts')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(1000);
      if (query.mentor_id) builder = builder.eq('mentor_id', query.mentor_id);
      if (query.status) builder = builder.eq('status', query.status);
      const { data, error } = await builder;
      if (error) throw error;
      const rows = (data ?? []) as Row[];
      const total = rows.length;
      const from = (query.page - 1) * query.limit;
      res.json(paginatedResponse(rows.slice(from, from + query.limit), total, query.page, query.limit));
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch payouts' });
    }
  },
);

const payoutBodySchema = z.object({
  mentor_id: uuidSchema,
  earning_ids: z.array(uuidSchema).min(1).max(500).optional(),
  amount_paise: z.number().int().positive().optional(),
  method_note: z.string().trim().max(500).optional().nullable(),
  status: z.enum(['pending', 'processed']).default('processed'),
});

/**
 * POST /admin/payouts — record a manual payout. Select earnings by
 * earning_ids, or omit them to pay ALL payable earnings (amount_paise,
 * when given, must then equal that total — partial-earning splits are
 * not supported). 'processed' (default) flips earnings to paid;
 * 'pending' reserves them (payout_id set) until mark-processed/failed.
 * No money moves through the platform.
 */
studentConnectRouter.post(
  '/admin/payouts',
  requireAuth,
  requireSuperAdmin,
  validateBody(payoutBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const body = b<z.infer<typeof payoutBodySchema>>(req);
    try {
      const mentor = await loadMentorById(sb, body.mentor_id);
      if (!mentor) {
        res.status(404).json({ error: 'Mentor not found' });
        return;
      }
      const { data: earningsData, error: earningsError } = await sb
        .from('student_connect_earnings')
        .select('*')
        .eq('mentor_id', body.mentor_id)
        .eq('status', 'payable')
        .order('created_at', { ascending: true })
        .limit(1000);
      if (earningsError) throw earningsError;
      const payable = ((earningsData ?? []) as Row[]).filter((e) => !e.payout_id);
      let selected: Row[];
      if (body.earning_ids) {
        const wanted = new Set(body.earning_ids);
        selected = payable.filter((e) => wanted.has(e.id as string));
        if (selected.length !== wanted.size) {
          res.status(400).json({ error: 'Some earnings are not payable for this mentor' });
          return;
        }
      } else {
        selected = payable;
      }
      if (selected.length === 0) {
        res.status(400).json({ error: 'No payable earnings for this mentor' });
        return;
      }
      const total = sumPaise(selected, 'net_paise');
      if (body.amount_paise !== undefined && body.amount_paise !== total) {
        res.status(400).json({
          error: `amount_paise must equal the selected payable total (${total})`,
          payable_total_paise: total,
        });
        return;
      }
      if (total <= 0) {
        res.status(400).json({ error: 'Selected earnings total zero; nothing to pay out' });
        return;
      }
      const nowIso = new Date().toISOString();
      const { data: payoutData, error: payoutError } = await sb
        .from('student_connect_payouts')
        .insert({
          mentor_id: body.mentor_id,
          amount_paise: total,
          status: body.status,
          method_note: body.method_note?.trim() || null,
          processed_by: body.status === 'processed' ? req.user!.id : null,
          processed_at: body.status === 'processed' ? nowIso : null,
        })
        .select()
        .single();
      if (payoutError) throw payoutError;
      const payout = payoutData as Row;
      for (const earning of selected) {
        const { error: linkError } = await sb
          .from('student_connect_earnings')
          .update({
            payout_id: payout.id,
            status: body.status === 'processed' ? 'paid' : 'payable',
          })
          .eq('id', earning.id as string)
          .eq('status', 'payable');
        if (linkError) throw linkError;
      }
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.payout.created', 'student_connect_payout', payout.id as string, {
        mentor_id: body.mentor_id,
        amount_paise: total,
        earnings: selected.length,
        status: body.status,
      });
      if (body.status === 'processed') {
        await notify(sb, mentor.user_id as string, {
          type: 'student_connect',
          title: 'Mentor payout processed',
          body: `A payout of ₹${(total / 100).toFixed(2)} was recorded by admin${body.method_note ? ` (${body.method_note.trim()})` : ''}.`,
          link: '/student-connect/mentor/payouts',
          metadata: { payout_id: payout.id, amount_paise: total },
        });
      }
      res.status(201).json({ payout, earnings_paid: body.status === 'processed' ? selected.length : 0, earnings_reserved: body.status === 'pending' ? selected.length : 0 });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to create payout' });
    }
  },
);

/** POST /admin/payouts/:id/mark-processed|mark-failed — settle a pending payout. */
function payoutSettleHandler(toStatus: 'processed' | 'failed') {
  return async (req: AuthedRequest, res: Response): Promise<void> => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    const payoutId = parseIdParam(req, res, 'payout');
    if (!payoutId) return;
    try {
      const { data: existing, error: loadError } = await sb
        .from('student_connect_payouts')
        .select('*')
        .eq('id', payoutId)
        .maybeSingle();
      if (loadError) throw loadError;
      const payout = (existing as Row | null) ?? null;
      if (!payout) {
        res.status(404).json({ error: 'Payout not found' });
        return;
      }
      if (payout.status !== 'pending') {
        res.status(409).json({ error: `Payout is already ${String(payout.status)}` });
        return;
      }
      const { data: updated, error: updateError } = await sb
        .from('student_connect_payouts')
        .update({
          status: toStatus,
          processed_by: req.user!.id,
          processed_at: new Date().toISOString(),
        })
        .eq('id', payoutId)
        .eq('status', 'pending')
        .select()
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated) {
        res.status(409).json({ error: 'Payout state changed; please refresh' });
        return;
      }
      const { data: linked, error: linkedError } = await sb
        .from('student_connect_earnings')
        .select('id')
        .eq('payout_id', payoutId);
      if (linkedError) throw linkedError;
      for (const earning of (linked ?? []) as Row[]) {
        const { error: earningError } = await sb
          .from('student_connect_earnings')
          .update(
            toStatus === 'processed'
              ? { status: 'paid' }
              : { status: 'payable', payout_id: null },
          )
          .eq('id', earning.id as string);
        if (earningError) throw earningError;
      }
      await writeApprovalAudit(sb, req.user!.id, `student_connect.payout.${toStatus}`, 'student_connect_payout', payoutId, {});
      if (toStatus === 'processed') {
        const mentor = await loadMentorById(sb, payout.mentor_id as string);
        if (mentor) {
          await notify(sb, mentor.user_id as string, {
            type: 'student_connect',
            title: 'Mentor payout processed',
            body: `A payout of ₹${((payout.amount_paise as number) / 100).toFixed(2)} was recorded by admin.`,
            link: '/student-connect/mentor/payouts',
            metadata: { payout_id: payoutId, amount_paise: payout.amount_paise },
          });
        }
      }
      res.json(updated);
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to update payout' });
    }
  };
}
studentConnectRouter.post('/admin/payouts/:id/mark-processed', requireAuth, requireSuperAdmin, payoutSettleHandler('processed'));
studentConnectRouter.post('/admin/payouts/:id/mark-failed', requireAuth, requireSuperAdmin, payoutSettleHandler('failed'));

/**
 * GET /admin/analytics — real aggregation over bounded scans
 * (5000 rows/table; `bounded` says so honestly). Revenue counts paid
 * Student Connect payments (consultations + subscriptions), never
 * consultation price snapshots, so subscription value is not
 * double-counted. `alerts` is the admin-attention queue (admins have
 * no user ids for in-app notifications — see lib design notes).
 */
studentConnectRouter.get(
  '/admin/analytics',
  requireAuth,
  requireSuperAdmin,
  async (_req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    try {
      const LIMIT = 5000;
      const [mentorsRes, consultationsRes, requestsRes, paymentsRes, earningsRes, refundsRes, subsRes] =
        await Promise.all([
          sb.from('student_connect_mentors').select('id, verification_status, college_id').limit(LIMIT),
          sb.from('student_connect_consultations').select('*').order('created_at', { ascending: false }).limit(LIMIT),
          sb.from('student_connect_requests').select('id, status, conversation_id').limit(LIMIT),
          sb
            .from('payments')
            .select('id, purpose, amount, status')
            .in('purpose', ['student_connect_consultation', 'student_connect_subscription'])
            .limit(LIMIT),
          sb.from('student_connect_earnings').select('id, status, net_paise, gross_paise, commission_paise').limit(LIMIT),
          sb.from('refunds').select('id, status, amount').limit(LIMIT),
          sb.from('student_connect_subscriptions').select('id, status').limit(LIMIT),
        ]);
      for (const r of [mentorsRes, consultationsRes, requestsRes, paymentsRes, earningsRes, refundsRes, subsRes]) {
        if (r.error) throw r.error;
      }
      const mentors = (mentorsRes.data ?? []) as Row[];
      const consultations = await evaluateConsultations(sb, (consultationsRes.data ?? []) as Row[]);
      const requests = (requestsRes.data ?? []) as Row[];
      const payments = (paymentsRes.data ?? []) as Row[];
      const earnings = (earningsRes.data ?? []) as Row[];
      const consultationRefundIds = new Set(
        consultations.map((c) => c.refund_id as string).filter(Boolean),
      );
      const refunds = ((refundsRes.data ?? []) as Row[]).filter((r) =>
        consultationRefundIds.has(r.id as string),
      );
      const subs = (subsRes.data ?? []) as Row[];

      const countBy = (rows: Row[], field: string): Record<string, number> => {
        const out: Record<string, number> = {};
        for (const r of rows) {
          const key = String(r[field] ?? 'unknown');
          out[key] = (out[key] ?? 0) + 1;
        }
        return out;
      };
      const collegeIds = [...new Set(consultations.map((c) => c.college_id as string).filter(Boolean))];
      const collegeNames = await getCollegeNames(sb, collegeIds);
      const byCollege = countBy(consultations, 'college_id');
      const breached = consultations.filter((c) => c.sla_breached_at).length;
      const slaSettled = consultations.filter(
        (c) =>
          c.sla_breached_at ||
          (c.consultation_started_at &&
            c.sla_deadline_at &&
            Date.parse(String(c.consultation_started_at)) <= Date.parse(String(c.sla_deadline_at))),
      ).length;
      const paidPayments = payments.filter((p) => p.status === 'paid');
      res.json({
        mentors: {
          total: mentors.length,
          verified: mentors.filter((m) => m.verification_status === 'approved').length,
          pending: mentors.filter((m) => m.verification_status === 'pending').length,
          by_status: countBy(mentors, 'verification_status'),
        },
        free_connect: {
          requests: requests.length,
          conversations: requests.filter((r) => r.conversation_id).length,
          by_status: countBy(requests, 'status'),
        },
        premium: {
          bookings_total: consultations.length,
          by_status: countBy(consultations, 'status'),
          pending: consultations.filter((c) =>
            ['payment_pending', 'mentor_notified', 'confirmed', 'accepted', 'contact_pending'].includes(String(c.status)),
          ).length,
          completed: consultations.filter((c) => c.status === 'completed').length,
          by_category: countBy(consultations, 'category'),
          popular_categories: Object.entries(countBy(consultations, 'category'))
            .sort((a, b2) => b2[1] - a[1])
            .map(([category, count]) => ({ category, count })),
          by_college: Object.entries(byCollege)
            .sort((a, b2) => b2[1] - a[1])
            .map(([collegeId, count]) => ({
              college_id: collegeId,
              college_name: collegeNames.get(collegeId) ?? null,
              bookings: count,
            })),
        },
        revenue: {
          paid_paise: sumPaise(paidPayments, 'amount'),
          consultation_paise: sumPaise(paidPayments.filter((p) => p.purpose === 'student_connect_consultation'), 'amount'),
          subscription_paise: sumPaise(paidPayments.filter((p) => p.purpose === 'student_connect_subscription'), 'amount'),
          paid_payments: paidPayments.length,
        },
        earnings: {
          pending_paise: sumPaise(earnings.filter((e) => e.status === 'pending'), 'net_paise'),
          payable_paise: sumPaise(earnings.filter((e) => e.status === 'payable'), 'net_paise'),
          paid_paise: sumPaise(earnings.filter((e) => e.status === 'paid'), 'net_paise'),
          commission_paise: sumPaise(earnings.filter((e) => e.status !== 'reversed'), 'commission_paise'),
        },
        sla: {
          breached,
          settled: slaSettled,
          breach_rate: slaSettled > 0 ? Math.round((breached / slaSettled) * 10000) / 10000 : 0,
        },
        refunds: {
          pending: refunds.filter((r) => r.status === 'pending').length,
          pending_paise: sumPaise(refunds.filter((r) => r.status === 'pending'), 'amount'),
          processed: refunds.filter((r) => r.status === 'processed').length,
        },
        subscriptions: { total: subs.length, by_status: countBy(subs, 'status') },
        alerts: {
          refund_pending: consultations.filter((c) => c.status === 'refund_pending').length,
          sla_breached: consultations.filter((c) => c.status === 'sla_breached').length,
          awaiting_mentor: consultations.filter((c) => ['mentor_notified', 'confirmed'].includes(String(c.status))).length,
          mentor_applications_pending: mentors.filter((m) => m.verification_status === 'pending').length,
        },
        bounded: { rows_per_table_limit: LIMIT },
      });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to fetch analytics' });
    }
  },
);

/**
 * POST /admin/sla-sweep — run reminders/breaches/expiry/earning
 * release/subscription expiry now (audit-logged). Production should
 * call this from a scheduler; lazy evaluation on reads covers the
 * gaps meanwhile.
 */
studentConnectRouter.post(
  '/admin/sla-sweep',
  requireAuth,
  requireSuperAdmin,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) return serviceUnavailable(res);
    try {
      const result = await sweepStudentConnect(sb);
      await writeApprovalAudit(sb, req.user!.id, 'student_connect.sla_sweep', 'student_connect', null, {
        ...result,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(dbErrorStatus(err as { code?: string })).json({ error: 'Failed to run SLA sweep' });
    }
  },
);
