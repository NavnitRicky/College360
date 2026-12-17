/**
 * Roommate discovery (Audit + Redesign).
 *   GET    /api/roommates — public; filters college_id, max_budget
 *          (monthly rent in rupees — a listing matches when its
 *          budget_min is null or <= max_budget), status (default
 *          'open'); paginated, newest first.
 *   GET    /api/roommates/:id — public detail.
 *   POST   /api/roommates — auth; create a listing (Zod).
 *   PUT    /api/roommates/:id — auth, owner only; update own listing.
 *   DELETE /api/roommates/:id — auth, owner only.
 *   POST   /api/roommates/:id/close — auth, owner only; open -> closed
 *          (400 when already closed).
 *
 * RLS (012): public SELECT where status='open' plus own rows;
 * INSERT/UPDATE/DELETE by the owner only. The backend additionally
 * enforces ownership on every write, so the routes are safe even
 * before 012 runs.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { getCollegeNames, getProfilesByUserIds, isPublicCollege, publicProfileFor } from '../lib/networking';
import {
  b,
  dbErrorStatus,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const roommatesRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const listQuerySchema = z.object({
  college_id: uuidSchema.optional(),
  max_budget: z.coerce.number().int().min(0).optional(),
  status: z.enum(['open', 'closed']).default('open'),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

function parseListingId(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid listing id' });
    return null;
  }
  return parsed.data;
}

async function loadListing(sb: Sb, id: string): Promise<Row | null> {
  const { data, error } = await sb.from('roommate_listings').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** 404 when missing, 403 when the row belongs to someone else. */
function requireOwner(listing: Row | null, userId: string, res: Response): listing is Row {
  if (!listing) {
    res.status(404).json({ error: 'Listing not found' });
    return false;
  }
  if (listing.user_id !== userId) {
    res.status(403).json({ error: 'You can only change your own listings' });
    return false;
  }
  return true;
}

const budgetFields = {
  budget_min: z.number().int().min(0).optional().nullable(),
  budget_max: z.number().int().min(0).optional().nullable(),
};

const listingBodySchema = z
  .object({
    college_id: uuidSchema.optional().nullable(),
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().max(5000).optional().nullable(),
    ...budgetFields,
    location: z.string().trim().max(500).optional().nullable(),
    looking_for: z.string().trim().max(1000).optional().nullable(),
    move_in_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'move_in_date must be YYYY-MM-DD').optional().nullable(),
  })
  .refine(
    (v) => v.budget_max === undefined || v.budget_max === null || v.budget_min === undefined || v.budget_min === null || v.budget_max >= v.budget_min,
    { message: 'budget_max must be >= budget_min' },
  );

type ListingBody = z.infer<typeof listingBodySchema>;

const listingUpdateSchema = z
  .object({
    college_id: uuidSchema.optional().nullable(),
    title: z.string().trim().min(1).max(300).optional(),
    description: z.string().trim().max(5000).optional().nullable(),
    ...budgetFields,
    location: z.string().trim().max(500).optional().nullable(),
    looking_for: z.string().trim().max(1000).optional().nullable(),
    move_in_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'move_in_date must be YYYY-MM-DD').optional().nullable(),
  })
  .refine(
    (v) => v.budget_max === undefined || v.budget_max === null || v.budget_min === undefined || v.budget_min === null || v.budget_max >= v.budget_min,
    { message: 'budget_max must be >= budget_min' },
  );

/** Attach college_name + lister (public profile, never email/phone) to rows. */
async function enrichListings(sb: Sb, rows: Row[]): Promise<Row[]> {
  const userIds = [...new Set(rows.map((r) => r.user_id as string))];
  const profiles = await getProfilesByUserIds(sb, userIds);
  const collegeNames = await getCollegeNames(sb, [
    ...rows.map((r) => r.college_id as string),
    ...[...profiles.values()].flatMap((p) => [p.student?.college_id as string, p.alumni?.college_id as string]),
  ]);
  return rows.map((row) => ({
    ...row,
    // Unpublished college: hide the reference, not just the name.
    college_id: row.college_id && collegeNames.has(row.college_id as string) ? row.college_id : null,
    college_name: collegeNames.get(row.college_id as string) ?? null,
    lister: publicProfileFor(row.user_id as string, profiles.get(row.user_id as string), collegeNames),
  }));
}

// ---------------------------------------------------------------------------
// GET /api/roommates — public list
// ---------------------------------------------------------------------------
roommatesRouter.get('/', validateQuery(listQuerySchema), async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  try {
    // Approval workflow: filtering by an unpublished college is empty.
    if (query.college_id && !(await isPublicCollege(sb, query.college_id))) {
      res.json(paginatedResponse([], 0, query.page, query.limit));
      return;
    }
    let qb = sb.from('roommate_listings').select('*').eq('status', query.status);
    if (query.college_id) qb = qb.eq('college_id', query.college_id);
    const { data, error } = await qb.order('created_at', { ascending: false });
    if (error) throw error;
    let rows = (data ?? []) as Row[];
    if (query.max_budget !== undefined) {
      // A listing is within budget when its floor is unknown (no budget
      // stated) or at/below the budget. budget_max is the ceiling, not
      // the entry price, so it does not exclude a listing here.
      rows = rows.filter((r) => {
        const min = r.budget_min as number | null;
        return min === null || min === undefined || min <= query.max_budget!;
      });
    }
    const total = rows.length;
    const { from, to } = paginationRange(query.page, query.limit);
    const enriched = await enrichListings(sb, rows.slice(from, to + 1));
    res.json(paginatedResponse(enriched, total, query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch roommate listings' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/roommates/:id — public detail
// ---------------------------------------------------------------------------
roommatesRouter.get('/:id', async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseListingId(req, res);
  if (!id) return;
  try {
    const listing = await loadListing(sb, id);
    if (!listing) {
      res.status(404).json({ error: 'Listing not found' });
      return;
    }
    res.json((await enrichListings(sb, [listing]))[0]);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch listing' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/roommates — auth
// ---------------------------------------------------------------------------
roommatesRouter.post('/', requireAuth, validateBody(listingBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const body = b<ListingBody>(req);
  try {
    // Approval workflow: listings can only reference a published college.
    if (body.college_id && !(await isPublicCollege(sb, body.college_id))) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const { data, error } = await sb
      .from('roommate_listings')
      .insert({
        user_id: req.user!.id,
        college_id: body.college_id ?? null,
        title: body.title,
        description: body.description ?? null,
        budget_min: body.budget_min ?? null,
        budget_max: body.budget_max ?? null,
        location: body.location ?? null,
        looking_for: body.looking_for ?? null,
        move_in_date: body.move_in_date ?? null,
        status: 'open',
      })
      .select()
      .single();
    if (error) throw error;
    res.status(201).json(data as Row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to create listing' });
  }
});

// ---------------------------------------------------------------------------
// PUT /api/roommates/:id — auth, owner only
// ---------------------------------------------------------------------------
roommatesRouter.put(
  '/:id',
  requireAuth,
  validateBody(listingUpdateSchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseListingId(req, res);
    if (!id) return;
    const body = b<z.infer<typeof listingUpdateSchema>>(req);
    try {
      const listing = await loadListing(sb, id);
      if (!requireOwner(listing, req.user!.id, res)) return;
      // A partial budget update must still satisfy budget_max >= budget_min
      // against the stored row.
      const nextMin = body.budget_min !== undefined ? body.budget_min : (listing.budget_min as number | null);
      const nextMax = body.budget_max !== undefined ? body.budget_max : (listing.budget_max as number | null);
      if (nextMin !== null && nextMin !== undefined && nextMax !== null && nextMax !== undefined && nextMax < nextMin) {
        res.status(400).json({ error: 'budget_max must be >= budget_min' });
        return;
      }
      // New reference must be published; keeping the listing's
      // existing college is allowed even if since suspended.
      if (
        body.college_id &&
        body.college_id !== listing.college_id &&
        !(await isPublicCollege(sb, body.college_id))
      ) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      const updates: Record<string, unknown> = {};
      for (const key of [
        'college_id',
        'title',
        'description',
        'budget_min',
        'budget_max',
        'location',
        'looking_for',
        'move_in_date',
      ] as const) {
        if (body[key] !== undefined) updates[key] = body[key];
      }
      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: 'No fields to update' });
        return;
      }
      const { data, error } = await sb
        .from('roommate_listings')
        .update(updates)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      res.json(data as Row);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to update listing' });
    }
  },
);

// ---------------------------------------------------------------------------
// DELETE /api/roommates/:id — auth, owner only
// ---------------------------------------------------------------------------
roommatesRouter.delete('/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseListingId(req, res);
  if (!id) return;
  try {
    const listing = await loadListing(sb, id);
    if (!requireOwner(listing, req.user!.id, res)) return;
    const { error } = await sb.from('roommate_listings').delete().eq('id', id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to delete listing' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/roommates/:id/close — auth, owner only
// ---------------------------------------------------------------------------
roommatesRouter.post('/:id/close', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseListingId(req, res);
  if (!id) return;
  try {
    const listing = await loadListing(sb, id);
    if (!requireOwner(listing, req.user!.id, res)) return;
    if (listing.status === 'closed') {
      res.status(400).json({ error: 'Listing is already closed' });
      return;
    }
    const { data, error } = await sb
      .from('roommate_listings')
      .update({ status: 'closed' })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    res.json(data as Row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to close listing' });
  }
});
