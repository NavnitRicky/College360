/**
 * Session bookings (Phase 3 — Mentoring).
 *   GET  /api/sessions — auth; my bookings as student AND as mentor, with
 *        the other party's public profile.
 *   GET  /api/sessions/:id — auth, participant only.
 *   POST /api/sessions/:id/accept — auth, mentor only; a paid session
 *        requires a verified paid payment first (402 otherwise). An
 *        optional meeting_url may be set with the accept.
 *   POST /api/sessions/:id/reject — auth, mentor only (pending only).
 *   POST /api/sessions/:id/cancel — auth, either participant
 *        (pending / accepted only).
 *   POST /api/sessions/:id/complete — auth, mentor only (accepted only,
 *        and only once scheduled_at is past).
 *   POST /api/sessions/:id/review — auth, student only, once per
 *        booking, completed only; recomputes the mentor's rating_avg /
 *        rating_count from real session_reviews rows only.
 *
 * Mounted at /api/sessions (see app.ts).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { notify } from '../lib/notifications';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { getCollegeNames, getProfilesByUserIds, publicProfileFor } from '../lib/networking';
import { loadMentorById } from './mentors';
import {
  b,
  dbErrorStatus,
  httpUrlSchema,
  serviceUnavailable,
  uuidSchema,
  validateBody,
} from '../middleware/validate';

export const sessionsRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

function parseBookingId(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid session id' });
    return null;
  }
  return parsed.data;
}

async function loadBooking(sb: Sb, bookingId: string): Promise<Row | null> {
  const { data, error } = await sb.from('session_bookings').select('*').eq('id', bookingId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** The booking plus its mentor row, or null when the booking is missing. */
async function loadBookingWithMentor(sb: Sb, bookingId: string): Promise<{ booking: Row; mentor: Row } | null> {
  const booking = await loadBooking(sb, bookingId);
  if (!booking) return null;
  const mentor = await loadMentorById(sb, booking.mentor_id as string);
  if (!mentor) return null;
  return { booking, mentor };
}

/** True when the caller is the student or the mentor of this booking. */
function isParticipant(booking: Row, mentor: Row, userId: string): boolean {
  return booking.student_id === userId || mentor.user_id === userId;
}

/**
 * Audit + Redesign: notify the party that did NOT perform the action
 * (accept / reject / cancel / complete). Never throws (notify swallows
 * its own errors), so the lifecycle update always wins.
 */
async function notifyOtherParty(
  sb: Sb,
  booking: Row,
  mentor: Row,
  actorId: string,
  verb: string,
): Promise<void> {
  const otherId =
    booking.student_id === actorId ? (mentor.user_id as string) : (booking.student_id as string);
  await notify(sb, otherId, {
    type: 'session',
    title: `Session ${verb}`,
    body: `Your mentoring session was ${verb}.`,
    link: '/sessions',
  });
}

/** Attach the other party's public profile + mentor info to bookings. */
async function enrichBookings(sb: Sb, bookings: Row[], me: string): Promise<Row[]> {
  if (bookings.length === 0) return [];
  const mentorIds = [...new Set(bookings.map((bk) => bk.mentor_id as string))];
  const mentorRows = await Promise.all(mentorIds.map((id) => loadMentorById(sb, id)));
  const mentorsById = new Map<string, Row>();
  for (const m of mentorRows) if (m) mentorsById.set(m.id as string, m);
  const otherUserIds = bookings.map((bk) => {
    const mentor = mentorsById.get(bk.mentor_id as string);
    const amMentor = mentor?.user_id === me;
    return amMentor ? (bk.student_id as string) : (mentor?.user_id as string);
  });
  const profiles = await getProfilesByUserIds(sb, [...new Set(otherUserIds.filter(Boolean))]);
  const collegeNames = await getCollegeNames(
    sb,
    [...profiles.values()].flatMap((p) => [
      p.student?.college_id as string,
      p.alumni?.college_id as string,
    ]),
  );
  return bookings.map((bk) => {
    const mentor = mentorsById.get(bk.mentor_id as string);
    const amMentor = mentor?.user_id === me;
    const otherUserId = amMentor ? (bk.student_id as string) : (mentor?.user_id as string);
    return {
      ...bk,
      role: amMentor ? 'mentor' : 'student',
      other_party: publicProfileFor(otherUserId, profiles.get(otherUserId), collegeNames),
      mentor: mentor
        ? {
            id: mentor.id,
            user_id: mentor.user_id,
            course: mentor.course ?? null,
            branch: mentor.branch ?? null,
            verified: mentor.verified === true,
          }
        : null,
    };
  });
}

/** Has this booking been paid? Checks the linked payment, then any paid payment for the booking. */
async function hasPaidPayment(sb: Sb, booking: Row): Promise<boolean> {
  if (booking.payment_id) {
    const { data, error } = await sb
      .from('payments')
      .select('id, status')
      .eq('id', booking.payment_id as string)
      .maybeSingle();
    if (error) throw error;
    if (data && (data as Row).status === 'paid') return true;
  }
  const { data, error } = await sb
    .from('payments')
    .select('id')
    .eq('purpose_id', booking.id as string)
    .eq('purpose', 'mentoring_session')
    .eq('status', 'paid')
    .limit(1);
  if (error) throw error;
  return ((data ?? []) as Row[]).length > 0;
}

/** Recompute a mentor's rating_avg / rating_count from real session_reviews rows only. */
async function recomputeMentorRating(sb: Sb, mentorId: string): Promise<void> {
  const { data: bookings, error: bookingsError } = await sb
    .from('session_bookings')
    .select('id')
    .eq('mentor_id', mentorId);
  if (bookingsError) throw bookingsError;
  const bookingIds = ((bookings ?? []) as Row[]).map((r) => r.id as string);
  if (bookingIds.length === 0) {
    await sb.from('mentor_profiles').update({ rating_avg: null, rating_count: 0 }).eq('id', mentorId);
    return;
  }
  const { data: reviews, error: reviewsError } = await sb
    .from('session_reviews')
    .select('rating')
    .in('booking_id', bookingIds);
  if (reviewsError) throw reviewsError;
  const ratings = ((reviews ?? []) as Row[])
    .map((r) => r.rating as number)
    .filter((v) => typeof v === 'number');
  const avg =
    ratings.length > 0 ? Math.round((ratings.reduce((a, v) => a + v, 0) / ratings.length) * 10) / 10 : null;
  const { error } = await sb
    .from('mentor_profiles')
    .update({ rating_avg: avg, rating_count: ratings.length })
    .eq('id', mentorId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// GET /api/sessions — my bookings (student + mentor)
// ---------------------------------------------------------------------------

sessionsRouter.get('/', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const me = req.user!.id;
    const [asStudentRes, mentorRes] = await Promise.all([
      sb
        .from('session_bookings')
        .select('*')
        .eq('student_id', me)
        .order('scheduled_at', { ascending: true }),
      sb.from('mentor_profiles').select('id').eq('user_id', me).maybeSingle(),
    ]);
    if (asStudentRes.error) throw asStudentRes.error;
    if (mentorRes.error) throw mentorRes.error;
    const bookings = ((asStudentRes.data ?? []) as Row[]).slice();
    const mentorRow = mentorRes.data as Row | null;
    if (mentorRow) {
      const { data: asMentor, error: asMentorError } = await sb
        .from('session_bookings')
        .select('*')
        .eq('mentor_id', mentorRow.id as string)
        .order('scheduled_at', { ascending: true });
      if (asMentorError) throw asMentorError;
      bookings.push(...((asMentor ?? []) as Row[]));
    }
    bookings.sort((a, b) => String(a.scheduled_at ?? '').localeCompare(String(b.scheduled_at ?? '')));
    res.json({ data: await enrichBookings(sb, bookings, me) });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch sessions' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/sessions/:id — participant only
// ---------------------------------------------------------------------------

sessionsRouter.get('/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const bookingId = parseBookingId(req, res);
  if (!bookingId) return;
  try {
    const found = await loadBookingWithMentor(sb, bookingId);
    if (!found) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (!isParticipant(found.booking, found.mentor, req.user!.id)) {
      res.status(403).json({ error: 'Only the student or mentor of this session can view it' });
      return;
    }
    const enriched = await enrichBookings(sb, [found.booking], req.user!.id);
    res.json(enriched[0]);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch session' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/sessions/:id/accept — mentor only
// ---------------------------------------------------------------------------

const acceptBodySchema = z.object({ meeting_url: httpUrlSchema.optional() });

sessionsRouter.post(
  '/:id/accept',
  requireAuth,
  validateBody(acceptBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const bookingId = parseBookingId(req, res);
    if (!bookingId) return;
    const body = b<{ meeting_url?: string }>(req);
    try {
      const found = await loadBookingWithMentor(sb, bookingId);
      if (!found) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }
      if (found.mentor.user_id !== req.user!.id) {
        res.status(403).json({ error: 'Only the mentor can accept this session' });
        return;
      }
      if (found.booking.status !== 'pending') {
        res.status(400).json({ error: `Only a pending session can be accepted (current: ${found.booking.status})` });
        return;
      }
      if ((found.booking.price_paise as number) > 0 && !(await hasPaidPayment(sb, found.booking))) {
        res.status(402).json({ error: 'Payment has not been completed for this session yet' });
        return;
      }
      const updates: Record<string, unknown> = { status: 'accepted' };
      if (body.meeting_url) updates.meeting_url = body.meeting_url;
      const { data, error } = await sb
        .from('session_bookings')
        .update(updates)
        .eq('id', bookingId)
        .select()
        .single();
      if (error) throw error;
      await notifyOtherParty(sb, found.booking, found.mentor, req.user!.id, 'accepted');
      res.json(data as Row);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to accept session' });
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/sessions/:id/reject — mentor only (pending only)
// ---------------------------------------------------------------------------

sessionsRouter.post('/:id/reject', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const bookingId = parseBookingId(req, res);
  if (!bookingId) return;
  try {
    const found = await loadBookingWithMentor(sb, bookingId);
    if (!found) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (found.mentor.user_id !== req.user!.id) {
      res.status(403).json({ error: 'Only the mentor can reject this session' });
      return;
    }
    if (found.booking.status !== 'pending') {
      res.status(400).json({ error: `Only a pending session can be rejected (current: ${found.booking.status})` });
      return;
    }
    const { data, error } = await sb
      .from('session_bookings')
      .update({ status: 'rejected' })
      .eq('id', bookingId)
      .select()
      .single();
    if (error) throw error;
    await notifyOtherParty(sb, found.booking, found.mentor, req.user!.id, 'rejected');
    res.json(data as Row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to reject session' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/sessions/:id/cancel — either participant (pending / accepted)
// ---------------------------------------------------------------------------

sessionsRouter.post('/:id/cancel', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const bookingId = parseBookingId(req, res);
  if (!bookingId) return;
  try {
    const found = await loadBookingWithMentor(sb, bookingId);
    if (!found) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (!isParticipant(found.booking, found.mentor, req.user!.id)) {
      res.status(403).json({ error: 'Only the student or mentor of this session can cancel it' });
      return;
    }
    if (found.booking.status !== 'pending' && found.booking.status !== 'accepted') {
      res.status(400).json({ error: `Only a pending or accepted session can be cancelled (current: ${found.booking.status})` });
      return;
    }
    const { data, error } = await sb
      .from('session_bookings')
      .update({ status: 'cancelled' })
      .eq('id', bookingId)
      .select()
      .single();
    if (error) throw error;
    await notifyOtherParty(sb, found.booking, found.mentor, req.user!.id, 'cancelled');
    res.json(data as Row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to cancel session' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/sessions/:id/complete — mentor only (accepted + time past)
// ---------------------------------------------------------------------------

sessionsRouter.post('/:id/complete', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const bookingId = parseBookingId(req, res);
  if (!bookingId) return;
  try {
    const found = await loadBookingWithMentor(sb, bookingId);
    if (!found) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (found.mentor.user_id !== req.user!.id) {
      res.status(403).json({ error: 'Only the mentor can mark this session complete' });
      return;
    }
    if (found.booking.status !== 'accepted') {
      res.status(400).json({ error: `Only an accepted session can be completed (current: ${found.booking.status})` });
      return;
    }
    if (new Date(found.booking.scheduled_at as string).getTime() > Date.now()) {
      res.status(400).json({ error: 'A session can only be completed after its scheduled time' });
      return;
    }
    const { data, error } = await sb
      .from('session_bookings')
      .update({ status: 'completed' })
      .eq('id', bookingId)
      .select()
      .single();
    if (error) throw error;
    await notifyOtherParty(sb, found.booking, found.mentor, req.user!.id, 'completed');
    res.json(data as Row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to complete session' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/sessions/:id/review — student only, once, completed only
// ---------------------------------------------------------------------------

const reviewBodySchema = z.object({
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().max(2000).optional().nullable(),
});

type ReviewBody = z.infer<typeof reviewBodySchema>;

sessionsRouter.post(
  '/:id/review',
  requireAuth,
  validateBody(reviewBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const bookingId = parseBookingId(req, res);
    if (!bookingId) return;
    const body = b<ReviewBody>(req);
    try {
      const found = await loadBookingWithMentor(sb, bookingId);
      if (!found) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }
      if (found.booking.student_id !== req.user!.id) {
        res.status(403).json({ error: 'Only the student can review this session' });
        return;
      }
      if (found.booking.status !== 'completed') {
        res.status(400).json({ error: 'Only a completed session can be reviewed' });
        return;
      }
      const { data: existing, error: existingError } = await sb
        .from('session_reviews')
        .select('id')
        .eq('booking_id', bookingId)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing) {
        res.status(409).json({ error: 'This session already has a review' });
        return;
      }
      const { data, error } = await sb
        .from('session_reviews')
        .insert({
          booking_id: bookingId,
          reviewer_id: req.user!.id,
          rating: body.rating,
          body: body.body ?? null,
        })
        .select()
        .single();
      if (error) throw error;
      await recomputeMentorRating(sb, found.booking.mentor_id as string);
      res.status(201).json(data as Row);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to submit review' });
    }
  },
);
