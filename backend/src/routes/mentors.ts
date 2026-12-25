/**
 * Mentor directory + booking (Phase 3 — Mentoring).
 *   GET  /api/mentors?q&college&branch&year&sort — public directory of
 *        active mentors (is_mentor = true) with public student/alumni
 *        profile info joined for display; never exposes email / phone.
 *   GET  /api/mentors/me/availability — auth, mentor only.
 *   PUT  /api/mentors/me/availability — auth, mentor only; replaces the
 *        whole weekly slot set (end > start enforced).
 *   PUT  /api/mentors/me — auth; become a mentor / update my mentor
 *        profile (upsert, is_mentor = true).
 *   GET  /api/mentors/me/earnings — auth, mentor only; sums of PAID
 *        payments for completed sessions, from real rows only.
 *   GET  /api/mentors/:userId — public mentor profile + availability +
 *        session reviews + rating.
 *   POST /api/mentors/:userId/book — auth; creates a session booking
 *        (status 'pending'). Price comes from the mentor profile, never
 *        from the client. Overlapping bookings for the mentor are
 *        rejected; booking yourself is rejected.
 *
 * Mounted at /api/mentors (see app.ts). Route order matters: the /me/*
 * routes are defined before /:userId so "me" is never captured as a
 * user id.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { notify } from '../lib/notifications';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { getCollegeNames, getProfilesByUserIds, isPublicCollege, publicProfileFor } from '../lib/networking';
import {
  b,
  dbErrorStatus,
  paginatedResponse,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const mentorsRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const DURATIONS = [15, 30, 60] as const;
type DurationMin = (typeof DURATIONS)[number];

export function priceForDuration(row: Row, durationMin: DurationMin): number {
  const v = row[`price_${durationMin}`];
  return typeof v === 'number' && v > 0 ? v : 0;
}

/** mentor_profiles row + public profile + college name -> API shape. */
export function mapMentor(row: Row, profile: Row, collegeName: string | null): Row {
  return {
    id: row.id,
    user_id: row.user_id,
    // Unpublished college (name unresolved): hide the id too.
    college_id: collegeName ? (row.college_id ?? null) : null,
    college_name: collegeName,
    course: row.course ?? null,
    branch: row.branch ?? null,
    academic_year: row.academic_year ?? null,
    graduation_year: row.graduation_year ?? null,
    bio: row.bio ?? null,
    skills: Array.isArray(row.skills) ? row.skills : [],
    price_15: row.price_15 ?? null,
    price_30: row.price_30 ?? null,
    price_60: row.price_60 ?? null,
    is_mentor: row.is_mentor === true,
    verified: row.verified === true,
    rating_avg: typeof row.rating_avg === 'number' ? row.rating_avg : null,
    rating_count: typeof row.rating_count === 'number' ? row.rating_count : 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
    profile,
  };
}

async function loadMentorByUserId(sb: Sb, userId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('mentor_profiles')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

export async function loadMentorById(sb: Sb, mentorId: string): Promise<Row | null> {
  const { data, error } = await sb.from('mentor_profiles').select('*').eq('id', mentorId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** Enrich mentor rows with public profiles + college names. */
async function enrichMentors(sb: Sb, rows: Row[]): Promise<Row[]> {
  const userIds = [...new Set(rows.map((r) => r.user_id as string))];
  const profiles = await getProfilesByUserIds(sb, userIds);
  const collegeIds = [...profiles.values()].flatMap((p) => [
    p.student?.college_id as string,
    p.alumni?.college_id as string,
  ]);
  const collegeNames = await getCollegeNames(
    sb,
    [...collegeIds, ...rows.map((r) => r.college_id as string)],
  );
  return rows.map((row) =>
    mapMentor(
      row,
      publicProfileFor(row.user_id as string, profiles.get(row.user_id as string), collegeNames),
      collegeNames.get(row.college_id as string) ?? null,
    ),
  );
}

function parseUserIdParam(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.userId);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid mentor id' });
    return null;
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// GET /api/mentors — public directory
// ---------------------------------------------------------------------------

const mentorsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  college: uuidSchema.optional(),
  branch: z.string().trim().max(100).optional(),
  year: z.coerce.number().int().min(1).max(6).optional(),
  sort: z.enum(['rating', 'price_low', 'price_high', 'newest']).optional().default('rating'),
  ...paginationSchema,
});

type MentorsQuery = z.infer<typeof mentorsQuerySchema>;

mentorsRouter.get('/', validateQuery(mentorsQuerySchema), async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<MentorsQuery>(req);
  try {
    // Approval workflow: filtering by an unpublished college is empty.
    if (query.college && !(await isPublicCollege(sb, query.college))) {
      res.json(paginatedResponse([], 0, query.page, query.limit));
      return;
    }
    // Free or premium, a mentor's name is listed only when verified.
    let qb = sb.from('mentor_profiles').select('*').eq('is_mentor', true).eq('verified', true);
    if (query.college) qb = qb.eq('college_id', query.college);
    if (query.branch) qb = qb.ilike('branch', `%${query.branch}%`);
    if (query.year !== undefined) qb = qb.eq('academic_year', query.year);
    if (query.q) {
      const needle = query.q.replace(/,/g, ' ');
      qb = qb.or(`course.ilike.%${needle}%,branch.ilike.%${needle}%,bio.ilike.%${needle}%`);
    }
    const { data, error } = await qb;
    if (error) throw error;
    const rows = ((data ?? []) as Row[]).slice();
    // Sort in memory (rating / price / newest) then paginate.
    const priceKey = (r: Row): number => {
      for (const d of [30, 15, 60]) {
        const v = r[`price_${d}`];
        if (typeof v === 'number') return v;
      }
      return Number.POSITIVE_INFINITY;
    };
    rows.sort((a, b) => {
      switch (query.sort) {
        case 'price_low':
          return priceKey(a) - priceKey(b);
        case 'price_high':
          return priceKey(b) - priceKey(a);
        case 'newest':
          return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
        case 'rating':
        default: {
          const ra = typeof a.rating_avg === 'number' ? a.rating_avg : -1;
          const rb = typeof b.rating_avg === 'number' ? b.rating_avg : -1;
          if (rb !== ra) return rb - ra;
          return (b.rating_count as number) - (a.rating_count as number);
        }
      }
    });
    const total = rows.length;
    const from = (query.page - 1) * query.limit;
    const pageRows = rows.slice(from, from + query.limit);
    const enriched = await enrichMentors(sb, pageRows);
    res.json(paginatedResponse(enriched, total, query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch mentors' });
  }
});

// ---------------------------------------------------------------------------
// GET / PUT /api/mentors/me/availability — auth, mentor only
// ---------------------------------------------------------------------------

async function loadMyMentor(sb: Sb, req: AuthedRequest, res: Response): Promise<Row | null> {
  const mentor = await loadMentorByUserId(sb, req.user!.id);
  if (!mentor) {
    res.status(404).json({ error: 'You do not have a mentor profile yet' });
    return null;
  }
  if (mentor.is_mentor !== true) {
    res.status(403).json({ error: 'Your mentor profile is not active' });
    return null;
  }
  return mentor;
}

mentorsRouter.get('/me/availability', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const mentor = await loadMyMentor(sb, req, res);
    if (!mentor) return;
    const { data, error } = await sb
      .from('mentor_availability')
      .select('*')
      .eq('mentor_id', mentor.id as string)
      .order('day_of_week', { ascending: true })
      .order('start_time', { ascending: true });
    if (error) throw error;
    res.json({ data: (data ?? []) as Row[] });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch availability' });
  }
});

const timeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM (24-hour)');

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

mentorsRouter.put(
  '/me/availability',
  requireAuth,
  validateBody(availabilityBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<AvailabilityBody>(req);
    // end > start for every slot (HH:MM strings compare lexicographically).
    for (const slot of body.slots) {
      if (slot.end_time <= slot.start_time) {
        res.status(400).json({ error: 'Each slot must end after it starts' });
        return;
      }
    }
    const seen = new Set<string>();
    for (const slot of body.slots) {
      const key = `${slot.day_of_week}|${slot.start_time}`;
      if (seen.has(key)) {
        res.status(400).json({ error: 'Duplicate slot for the same day and start time' });
        return;
      }
      seen.add(key);
    }
    try {
      const mentor = await loadMyMentor(sb, req, res);
      if (!mentor) return;
      const mentorId = mentor.id as string;
      const { error: deleteError } = await sb.from('mentor_availability').delete().eq('mentor_id', mentorId);
      if (deleteError) throw deleteError;
      if (body.slots.length > 0) {
        const { data, error } = await sb
          .from('mentor_availability')
          .insert(body.slots.map((s) => ({ mentor_id: mentorId, ...s })))
          .select();
        if (error) throw error;
        res.json({ data: (data ?? []) as Row[] });
        return;
      }
      res.json({ data: [] });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to save availability' });
    }
  },
);

// ---------------------------------------------------------------------------
// PUT /api/mentors/me — become / update mentor
// ---------------------------------------------------------------------------

const mentorProfileBodySchema = z.object({
  college_id: uuidSchema.nullable().optional(),
  course: z.string().trim().max(200).nullable().optional(),
  branch: z.string().trim().max(200).nullable().optional(),
  academic_year: z.number().int().min(1).max(6).nullable().optional(),
  graduation_year: z.number().int().min(1900).max(2100).nullable().optional(),
  bio: z.string().trim().max(1000).nullable().optional(),
  skills: z.array(z.string().trim().max(100)).max(30).optional(),
  price_15: z.number().int().min(0).nullable().optional(),
  price_30: z.number().int().min(0).nullable().optional(),
  price_60: z.number().int().min(0).nullable().optional(),
});

type MentorProfileBody = z.infer<typeof mentorProfileBodySchema>;

mentorsRouter.put('/me', requireAuth, validateBody(mentorProfileBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const body = b<MentorProfileBody>(req);
  try {
    // Only verified students/alumni may list as mentors — free or
    // premium. The gate applies on every save, so a revoked verification
    // cannot keep a listing alive by editing the profile.
    const existing = await loadMentorByUserId(sb, req.user!.id);
    {
      const [studentRes, alumniRes, verificationRes] = await Promise.all([
        sb.from('student_profiles').select('verified').eq('user_id', req.user!.id).maybeSingle(),
        sb.from('alumni_profiles').select('verified').eq('user_id', req.user!.id).maybeSingle(),
        sb
          .from('student_verifications')
          .select('id')
          .eq('user_id', req.user!.id)
          .eq('status', 'approved')
          .maybeSingle(),
      ]);
      if (studentRes.error) throw studentRes.error;
      if (alumniRes.error) throw alumniRes.error;
      if (verificationRes.error) throw verificationRes.error;
      const verified =
        (studentRes.data as Row | null)?.verified === true ||
        (alumniRes.data as Row | null)?.verified === true ||
        verificationRes.data !== null;
      if (!verified) {
        res.status(403).json({
          error:
            'Only verified students or alumni can list as mentors. Please complete student verification from your profile first.',
        });
        return;
      }
    }
    // Approval workflow: a NEW college reference must be published
    // (keeping the existing one is allowed if since suspended).
    if (
      body.college_id &&
      body.college_id !== (existing?.college_id as string | undefined) &&
      !(await isPublicCollege(sb, body.college_id))
    ) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const row: Record<string, unknown> = { user_id: req.user!.id, is_mentor: true, verified: true };
    for (const key of [
      'college_id',
      'course',
      'branch',
      'academic_year',
      'graduation_year',
      'bio',
      'skills',
      'price_15',
      'price_30',
      'price_60',
    ] as const) {
      if (body[key] !== undefined) row[key] = body[key];
    }
    const { data, error } = await sb
      .from('mentor_profiles')
      .upsert(row, { onConflict: 'user_id' })
      .select()
      .single();
    if (error) throw error;
    const enriched = await enrichMentors(sb, [data as Row]);
    res.json(enriched[0]);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to save mentor profile' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/mentors/me/earnings — auth, mentor only
// ---------------------------------------------------------------------------

mentorsRouter.get('/me/earnings', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const mentor = await loadMyMentor(sb, req, res);
    if (!mentor) return;
    const mentorId = mentor.id as string;
    const { data: bookings, error: bookingsError } = await sb
      .from('session_bookings')
      .select('id, payment_id')
      .eq('mentor_id', mentorId)
      .eq('status', 'completed');
    if (bookingsError) throw bookingsError;
    const completed = (bookings ?? []) as Row[];
    const paymentIds = [...new Set(completed.map((bk) => bk.payment_id as string).filter(Boolean))];
    let totalPaise = 0;
    let paidSessions = 0;
    if (paymentIds.length > 0) {
      const { data: payments, error: paymentsError } = await sb
        .from('payments')
        .select('id, amount')
        .in('id', paymentIds)
        .eq('status', 'paid');
      if (paymentsError) throw paymentsError;
      for (const p of (payments ?? []) as Row[]) {
        totalPaise += typeof p.amount === 'number' ? p.amount : 0;
        paidSessions += 1;
      }
    }
    res.json({
      total_paise: totalPaise,
      total_rupees: Math.round(totalPaise) / 100,
      completed_sessions: completed.length,
      paid_sessions: paidSessions,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch earnings' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/mentors/:userId — public profile + availability + reviews
// ---------------------------------------------------------------------------

mentorsRouter.get('/:userId', async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const userId = parseUserIdParam(req, res);
  if (!userId) return;
  try {
    const mentor = await loadMentorByUserId(sb, userId);
    if (!mentor || mentor.is_mentor !== true || mentor.verified !== true) {
      res.status(404).json({ error: 'Mentor not found' });
      return;
    }
    const mentorId = mentor.id as string;
    const [availabilityRes, bookingsRes] = await Promise.all([
      sb
        .from('mentor_availability')
        .select('*')
        .eq('mentor_id', mentorId)
        .order('day_of_week', { ascending: true })
        .order('start_time', { ascending: true }),
      sb.from('session_bookings').select('id').eq('mentor_id', mentorId),
    ]);
    if (availabilityRes.error) throw availabilityRes.error;
    if (bookingsRes.error) throw bookingsRes.error;
    const bookingIds = ((bookingsRes.data ?? []) as Row[]).map((r) => r.id as string);
    let reviews: Row[] = [];
    if (bookingIds.length > 0) {
      const { data: reviewRows, error: reviewError } = await sb
        .from('session_reviews')
        .select('*')
        .in('booking_id', bookingIds)
        .order('created_at', { ascending: false });
      if (reviewError) throw reviewError;
      const reviewerIds = [...new Set(((reviewRows ?? []) as Row[]).map((r) => r.reviewer_id as string))];
      const profiles = await getProfilesByUserIds(sb, reviewerIds);
      const collegeNames = await getCollegeNames(
        sb,
        [...profiles.values()].flatMap((p) => [
          p.student?.college_id as string,
          p.alumni?.college_id as string,
        ]),
      );
      reviews = ((reviewRows ?? []) as Row[]).map((r) => ({
        ...r,
        reviewer: publicProfileFor(r.reviewer_id as string, profiles.get(r.reviewer_id as string), collegeNames),
      }));
    }
    const enriched = await enrichMentors(sb, [mentor]);
    res.json({ mentor: enriched[0], availability: (availabilityRes.data ?? []) as Row[], reviews });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch mentor' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/mentors/:userId/book — auth; create a session booking
// ---------------------------------------------------------------------------

const bookBodySchema = z.object({
  duration_min: z.union([z.literal(15), z.literal(30), z.literal(60)]),
  scheduled_at: z.string().datetime({ offset: true }),
});

type BookBody = z.infer<typeof bookBodySchema>;

mentorsRouter.post(
  '/:userId/book',
  requireAuth,
  validateBody(bookBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const userId = parseUserIdParam(req, res);
    if (!userId) return;
    const body = b<BookBody>(req);
    const start = new Date(body.scheduled_at);
    if (Number.isNaN(start.getTime()) || start.getTime() <= Date.now()) {
      res.status(400).json({ error: 'scheduled_at must be a future date and time' });
      return;
    }
    try {
      const mentor = await loadMentorByUserId(sb, userId);
      if (!mentor || mentor.is_mentor !== true || mentor.verified !== true) {
        res.status(404).json({ error: 'Mentor not found' });
        return;
      }
      if (mentor.user_id === req.user!.id) {
        res.status(400).json({ error: 'You cannot book a session with yourself' });
        return;
      }
      const pricePaise = priceForDuration(mentor, body.duration_min);
      // Overlap check: any pending / accepted booking for this mentor whose
      // [start, start + duration) window intersects the requested window.
      const newStart = start.getTime();
      const newEnd = newStart + body.duration_min * 60_000;
      const { data: existing, error: existingError } = await sb
        .from('session_bookings')
        .select('scheduled_at, duration_min, status')
        .eq('mentor_id', mentor.id as string)
        .in('status', ['pending', 'accepted']);
      if (existingError) throw existingError;
      for (const row of (existing ?? []) as Row[]) {
        const exStart = new Date(row.scheduled_at as string).getTime();
        const exEnd = exStart + (row.duration_min as number) * 60_000;
        if (newStart < exEnd && exStart < newEnd) {
          res.status(409).json({ error: 'That time overlaps an existing booking for this mentor' });
          return;
        }
      }
      const { data, error } = await sb
        .from('session_bookings')
        .insert({
          mentor_id: mentor.id,
          student_id: req.user!.id,
          duration_min: body.duration_min,
          scheduled_at: body.scheduled_at,
          price_paise: pricePaise,
          status: 'pending',
        })
        .select()
        .single();
      if (error) throw error;
      const booking = data as Row;
      // Audit + Redesign: tell the mentor a session was requested.
      await notify(sb, mentor.user_id as string, {
        type: 'session',
        title: 'New session request',
        body: `A student requested a ${body.duration_min}-minute mentoring session.`,
        link: '/sessions',
      });
      res.status(201).json({ ...booking, payment_required: pricePaise > 0, price_paise: pricePaise });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create booking' });
    }
  },
);
