/**
 * Counselling tracker (Phase 4, brief §17).
 *   GET    /api/counselling — auth; the caller's records, newest first.
 *   POST   /api/counselling — auth; upsert by unique user + exam + year.
 *   GET    /api/counselling/:id — auth; owner only.
 *   PUT    /api/counselling/:id — auth; owner; round / allotment /
 *          document-verified updates.
 *   GET    /api/counselling/:id/preferences — auth; owner, ordered.
 *   POST   /api/counselling/:id/preferences — auth; owner; appends at
 *          max(preference_order) + 1.
 *   PUT    /api/counselling/:id/preferences — auth; owner; reorder —
 *          the body must list exactly the current preference ids, then
 *          preference_order is rewritten in that order.
 *   DELETE /api/counselling/:id/preferences/:prefId — auth; owner;
 *          remaining preferences are renumbered 1..n.
 *
 * All rows are owner-only (see 008_rls_admissions.sql). No seed data:
 * records exist only when the user creates them.
 *
 * Mandatory approval workflow: only status='published' colleges are
 * public (NULL status = pre-013 row/fixture, treated as published, as
 * in colleges.ts). Adding a preference for an unpublished college
 * 404s like a missing college. A preference whose college has since
 * become unpublished stays in the owner's list (order preserved, can
 * still be reordered/deleted) but its college_name is null and it
 * carries college_published: false, so no unpublished college data is
 * surfaced.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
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

export const counsellingRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const ALLOTMENT_STATUSES = ['none', 'allotted', 'accepted', 'upgraded', 'withdrawn'] as const;

async function loadRecord(sb: Sb, id: string): Promise<Row | null> {
  const { data, error } = await sb.from('counselling_records').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** 404 when missing, 403 when the row belongs to someone else. */
function requireOwner(record: Row | null, userId: string, res: Response): record is Row {
  if (!record) {
    res.status(404).json({ error: 'Counselling record not found' });
    return false;
  }
  if (record.user_id !== userId) {
    res.status(403).json({ error: 'You can only access your own counselling records' });
    return false;
  }
  return true;
}

function parseRecordId(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid counselling record id' });
    return null;
  }
  return parsed.data;
}

async function loadPreferences(sb: Sb, recordId: string): Promise<Row[]> {
  const { data, error } = await sb
    .from('counselling_preferences')
    .select('*')
    .eq('record_id', recordId)
    .order('preference_order', { ascending: true });
  if (error) throw error;
  return (data ?? []) as Row[];
}

/** Attach college_name / course_name to preference rows. */
async function enrichPreferences(sb: Sb, rows: Row[]): Promise<Row[]> {
  const collegeIds = [...new Set(rows.map((r) => r.college_id as string).filter(Boolean))];
  const courseIds = [...new Set(rows.map((r) => r.course_id as string).filter(Boolean))];
  const [collegesRes, coursesRes] = await Promise.all([
    collegeIds.length > 0
      ? sb.from('colleges').select('id, name, status').in('id', collegeIds)
      : Promise.resolve({ data: [], error: null }),
    courseIds.length > 0
      ? sb.from('courses').select('id, name').in('id', courseIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (collegesRes.error) throw collegesRes.error;
  if (coursesRes.error) throw coursesRes.error;
  const colleges = new Map(((collegesRes.data ?? []) as Row[]).map((c) => [c.id as string, c]));
  const courses = new Map(((coursesRes.data ?? []) as Row[]).map((c) => [c.id as string, c]));
  return rows.map((r) => {
    const college = colleges.get(r.college_id as string);
    const collegePublished = Boolean(college) && (!college!.status || college!.status === 'published');
    return {
      ...r,
      college_name: collegePublished ? ((college!.name as string) ?? null) : null,
      college_published: collegePublished,
      course_name: r.course_id ? ((courses.get(r.course_id as string)?.name as string) ?? null) : null,
    };
  });
}

// ---------------------------------------------------------------------------
// GET /api/counselling — mine
// ---------------------------------------------------------------------------
counsellingRouter.get(
  '/counselling',
  requireAuth,
  validateQuery(z.object({ ...paginationSchema })),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const query = q<{ page: number; limit: number }>(req);
    try {
      const { from, to } = paginationRange(query.page, query.limit);
      const { data, error, count } = await sb
        .from('counselling_records')
        .select('*', { count: 'exact' })
        .eq('user_id', req.user!.id)
        .order('created_at', { ascending: false })
        .range(from, to);
      if (error) throw error;
      res.json(paginatedResponse((data ?? []) as Row[], count ?? 0, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch counselling records' });
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/counselling — upsert by user + exam + year
// ---------------------------------------------------------------------------
const createRecordBodySchema = z.object({
  exam: z.string().trim().min(1).max(100),
  rank: z.number().int().positive().optional().nullable(),
  category: z.string().trim().max(100).optional().nullable(),
  year: z.number().int().min(2000).max(2100),
});

counsellingRouter.post(
  '/counselling',
  requireAuth,
  validateBody(createRecordBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<z.infer<typeof createRecordBodySchema>>(req);
    try {
      const { data: existing, error: existingError } = await sb
        .from('counselling_records')
        .select('*')
        .eq('user_id', req.user!.id)
        .eq('exam', body.exam)
        .eq('year', body.year)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing) {
        // Re-saving the same exam/year updates rank/category only — the
        // round and allotment progress are never reset by an upsert.
        const updates: Record<string, unknown> = {};
        if (body.rank !== undefined) updates.rank = body.rank;
        if (body.category !== undefined) updates.category = body.category;
        const { data, error } = await sb
          .from('counselling_records')
          .update(updates)
          .eq('id', (existing as Row).id as string)
          .select()
          .single();
        if (error) throw error;
        res.json(data);
        return;
      }
      const { data, error } = await sb
        .from('counselling_records')
        .insert({
          user_id: req.user!.id,
          exam: body.exam,
          rank: body.rank ?? null,
          category: body.category ?? null,
          year: body.year,
          // Stated explicitly (same values as the DB defaults) so the
          // returned row is complete even on clients that do not apply
          // column defaults to the returned row.
          current_round: 1,
          allotment_status: 'none',
          document_verified: false,
        })
        .select()
        .single();
      if (error) throw error;
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '23505') {
        res.status(409).json({ error: 'You already have a counselling record for this exam and year' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to save counselling record' });
    }
  },
);

// ---------------------------------------------------------------------------
// GET /api/counselling/:id — owner only
// ---------------------------------------------------------------------------
counsellingRouter.get('/counselling/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const id = parseRecordId(req, res);
  if (!id) return;
  try {
    const record = await loadRecord(sb, id);
    if (!requireOwner(record, req.user!.id, res)) return;
    res.json(record);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch counselling record' });
  }
});

// ---------------------------------------------------------------------------
// PUT /api/counselling/:id — owner; round / allotment / verification
// ---------------------------------------------------------------------------
const updateRecordBodySchema = z
  .object({
    current_round: z.number().int().min(1).optional(),
    allotment_status: z.enum(ALLOTMENT_STATUSES).optional(),
    document_verified: z.boolean().optional(),
    rank: z.number().int().positive().optional().nullable(),
    category: z.string().trim().max(100).optional().nullable(),
  })
  .refine(
    (v) =>
      v.current_round !== undefined ||
      v.allotment_status !== undefined ||
      v.document_verified !== undefined ||
      v.rank !== undefined ||
      v.category !== undefined,
    { message: 'Provide at least one field to update' },
  );

counsellingRouter.put(
  '/counselling/:id',
  requireAuth,
  validateBody(updateRecordBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseRecordId(req, res);
    if (!id) return;
    const body = b<z.infer<typeof updateRecordBodySchema>>(req);
    try {
      const record = await loadRecord(sb, id);
      if (!requireOwner(record, req.user!.id, res)) return;
      const updates: Record<string, unknown> = {};
      for (const key of ['current_round', 'allotment_status', 'document_verified', 'rank', 'category'] as const) {
        if (body[key] !== undefined) updates[key] = body[key];
      }
      const { data, error } = await sb
        .from('counselling_records')
        .update(updates)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      res.json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to update counselling record' });
    }
  },
);

// ---------------------------------------------------------------------------
// Preferences
// ---------------------------------------------------------------------------
counsellingRouter.get(
  '/counselling/:id/preferences',
  requireAuth,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseRecordId(req, res);
    if (!id) return;
    try {
      const record = await loadRecord(sb, id);
      if (!requireOwner(record, req.user!.id, res)) return;
      res.json({ data: await enrichPreferences(sb, await loadPreferences(sb, id)) });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch preferences' });
    }
  },
);

const addPreferenceBodySchema = z.object({
  college_id: uuidSchema,
  course_id: uuidSchema.optional().nullable(),
});

counsellingRouter.post(
  '/counselling/:id/preferences',
  requireAuth,
  validateBody(addPreferenceBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseRecordId(req, res);
    if (!id) return;
    const body = b<z.infer<typeof addPreferenceBodySchema>>(req);
    try {
      const record = await loadRecord(sb, id);
      if (!requireOwner(record, req.user!.id, res)) return;
      const { data: college, error: collegeError } = await sb
        .from('colleges')
        .select('id, status')
        .eq('id', body.college_id)
        .maybeSingle();
      if (collegeError) throw collegeError;
      // Unpublished colleges are indistinguishable from missing ones.
      if (!college || ((college as Row).status && (college as Row).status !== 'published')) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      if (body.course_id) {
        const { data: course, error: courseError } = await sb
          .from('courses')
          .select('id')
          .eq('id', body.course_id)
          .maybeSingle();
        if (courseError) throw courseError;
        if (!course) {
          res.status(404).json({ error: 'Course not found' });
          return;
        }
      }
      const current = await loadPreferences(sb, id);
      const nextOrder = current.reduce((max, r) => Math.max(max, (r.preference_order as number) ?? 0), 0) + 1;
      const { data, error } = await sb
        .from('counselling_preferences')
        .insert({
          record_id: id,
          college_id: body.college_id,
          course_id: body.course_id ?? null,
          preference_order: nextOrder,
          status: 'pending',
        })
        .select()
        .single();
      if (error) throw error;
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to add preference' });
    }
  },
);

const reorderPreferencesBodySchema = z.object({
  preference_ids: z.array(uuidSchema).min(1),
});

counsellingRouter.put(
  '/counselling/:id/preferences',
  requireAuth,
  validateBody(reorderPreferencesBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseRecordId(req, res);
    if (!id) return;
    const body = b<z.infer<typeof reorderPreferencesBodySchema>>(req);
    try {
      const record = await loadRecord(sb, id);
      if (!requireOwner(record, req.user!.id, res)) return;
      const current = await loadPreferences(sb, id);
      const currentIds = current.map((r) => r.id as string).sort();
      const givenIds = [...body.preference_ids].sort();
      const sameSet =
        currentIds.length === givenIds.length &&
        currentIds.every((v, i) => v === givenIds[i]) &&
        new Set(body.preference_ids).size === body.preference_ids.length;
      if (!sameSet) {
        res.status(400).json({
          error: 'preference_ids must list exactly the current preferences, each once',
        });
        return;
      }
      for (let i = 0; i < body.preference_ids.length; i++) {
        const { error } = await sb
          .from('counselling_preferences')
          .update({ preference_order: i + 1 })
          .eq('id', body.preference_ids[i]);
        if (error) throw error;
      }
      res.json({ data: await enrichPreferences(sb, await loadPreferences(sb, id)) });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to reorder preferences' });
    }
  },
);

counsellingRouter.delete(
  '/counselling/:id/preferences/:prefId',
  requireAuth,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const id = parseRecordId(req, res);
    if (!id) return;
    const prefParsed = uuidSchema.safeParse(req.params.prefId);
    if (!prefParsed.success) {
      res.status(400).json({ error: 'Invalid preference id' });
      return;
    }
    const prefId = prefParsed.data;
    try {
      const record = await loadRecord(sb, id);
      if (!requireOwner(record, req.user!.id, res)) return;
      const { data: pref, error: prefError } = await sb
        .from('counselling_preferences')
        .select('id')
        .eq('id', prefId)
        .eq('record_id', id)
        .maybeSingle();
      if (prefError) throw prefError;
      if (!pref) {
        res.status(404).json({ error: 'Preference not found' });
        return;
      }
      const { error: deleteError } = await sb.from('counselling_preferences').delete().eq('id', prefId);
      if (deleteError) throw deleteError;
      // Renumber the rest 1..n, keeping their relative order.
      const remaining = await loadPreferences(sb, id);
      for (let i = 0; i < remaining.length; i++) {
        if ((remaining[i].preference_order as number) !== i + 1) {
          const { error } = await sb
            .from('counselling_preferences')
            .update({ preference_order: i + 1 })
            .eq('id', remaining[i].id as string);
          if (error) throw error;
        }
      }
      res.json({ ok: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to delete preference' });
    }
  },
);
