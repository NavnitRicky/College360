/**
 * Public event discovery (Audit + Redesign).
 *   GET    /api/events — public; filters event_type, college_id,
 *          from (ISO date/datetime, event_date >= from); sorted by
 *          event_date ascending; paginated. Each event carries
 *          registration_count.
 *   GET    /api/events/me/registrations — auth; my registrations with
 *          the event attached, newest first.
 *   GET    /api/events/:id — public; event + registration_count and,
 *          when a valid Bearer token is supplied, registered_by_me.
 *   POST   /api/events/:id/register — auth; 404 unknown event,
 *          409 already registered.
 *   DELETE /api/events/:id/register — auth; 404 when not registered.
 *
 * Events themselves are created/deleted by college admins
 * (collegeAdmin.ts); this router is the public read + self-registration
 * surface. RLS (012): public SELECT on college_events; own-row
 * SELECT/INSERT/DELETE on event_registrations. Route order matters:
 * /me/registrations is defined before /:id so "me" is never captured
 * as an event id.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { optionalAuth, requireAuth, type AuthedRequest } from '../lib/auth';
import {
  dbErrorStatus,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateQuery,
} from '../middleware/validate';

export const eventsRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const listQuerySchema = z.object({
  event_type: z.string().trim().max(100).optional(),
  college_id: uuidSchema.optional(),
  from: z.string().trim().max(50).optional(),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

function parseEventId(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid event id' });
    return null;
  }
  return parsed.data;
}

async function loadEvent(sb: Sb, eventId: string): Promise<Row | null> {
  const { data, error } = await sb.from('college_events').select('*').eq('id', eventId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** registration_count per event id (in-memory count, like the feed's countsByKey). */
async function registrationCounts(sb: Sb, eventIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (eventIds.length === 0) return counts;
  const { data, error } = await sb.from('event_registrations').select('event_id').in('event_id', eventIds);
  if (error) throw error;
  for (const row of ((data ?? []) as unknown as Row[])) {
    const key = row.event_id as string;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

// ---------------------------------------------------------------------------
// GET /api/events — public list
// ---------------------------------------------------------------------------
eventsRouter.get('/', validateQuery(listQuerySchema), async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  try {
    let qb = sb.from('college_events').select('*');
    if (query.event_type) qb = qb.eq('event_type', query.event_type);
    if (query.college_id) qb = qb.eq('college_id', query.college_id);
    const { data, error } = await qb.order('event_date', { ascending: true });
    if (error) throw error;
    let rows = (data ?? []) as Row[];
    // `from` is an ISO date or datetime; compare as strings (ISO sorts
    // lexicographically) and keep rows with no date only when no `from`
    // filter is given. Filtering here (not via .gte) keeps the behaviour
    // identical for timestamptz values and date-only values.
    if (query.from) {
      rows = rows.filter((r) => {
        const d = r.event_date as string | null;
        return d !== null && d !== undefined && String(d) >= query.from!;
      });
    }
    const total = rows.length;
    const { from, to } = paginationRange(query.page, query.limit);
    const pageRows = rows.slice(from, to + 1);
    const counts = await registrationCounts(sb, pageRows.map((r) => r.id as string));
    res.json(
      paginatedResponse(
        pageRows.map((r) => ({ ...r, registration_count: counts.get(r.id as string) ?? 0 })),
        total,
        query.page,
        query.limit,
      ),
    );
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch events' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/events/me/registrations — auth (before /:id)
// ---------------------------------------------------------------------------
eventsRouter.get('/me/registrations', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const me = req.user!.id;
  try {
    const { data, error } = await sb
      .from('event_registrations')
      .select('*')
      .eq('user_id', me)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const regs = (data ?? []) as Row[];
    const eventIds = [...new Set(regs.map((r) => r.event_id as string))];
    const eventsById = new Map<string, Row>();
    if (eventIds.length > 0) {
      const { data: events, error: eventsError } = await sb.from('college_events').select('*').in('id', eventIds);
      if (eventsError) throw eventsError;
      for (const e of (events ?? []) as Row[]) eventsById.set(e.id as string, e);
    }
    res.json({ data: regs.map((r) => ({ ...r, event: eventsById.get(r.event_id as string) ?? null })) });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch my event registrations' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/events/:id — public detail
// ---------------------------------------------------------------------------
eventsRouter.get('/:id', optionalAuth, async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const eventId = parseEventId(req, res);
  if (!eventId) return;
  const me = (req as AuthedRequest).user?.id;
  try {
    const event = await loadEvent(sb, eventId);
    if (!event) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }
    const counts = await registrationCounts(sb, [eventId]);
    const out: Row = { ...event, registration_count: counts.get(eventId) ?? 0 };
    if (me) {
      const { data, error } = await sb
        .from('event_registrations')
        .select('id')
        .eq('event_id', eventId)
        .eq('user_id', me)
        .maybeSingle();
      if (error) throw error;
      out.registered_by_me = Boolean(data);
    }
    res.json(out);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch event' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/events/:id/register — auth
// ---------------------------------------------------------------------------
eventsRouter.post('/:id/register', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const eventId = parseEventId(req, res);
  if (!eventId) return;
  const me = req.user!.id;
  try {
    const event = await loadEvent(sb, eventId);
    if (!event) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }
    const { data: existing, error: existingError } = await sb
      .from('event_registrations')
      .select('id')
      .eq('event_id', eventId)
      .eq('user_id', me)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing) {
      res.status(409).json({ error: 'You are already registered for this event' });
      return;
    }
    const { data, error } = await sb
      .from('event_registrations')
      .insert({ event_id: eventId, user_id: me })
      .select()
      .single();
    if (error) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'You are already registered for this event' });
        return;
      }
      throw error;
    }
    res.status(201).json(data as Row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to register for event' });
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/events/:id/register — auth
// ---------------------------------------------------------------------------
eventsRouter.delete('/:id/register', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const eventId = parseEventId(req, res);
  if (!eventId) return;
  const me = req.user!.id;
  try {
    const { data, error } = await sb
      .from('event_registrations')
      .delete()
      .eq('event_id', eventId)
      .eq('user_id', me)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
      res.status(404).json({ error: 'You are not registered for this event' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to cancel event registration' });
  }
});
