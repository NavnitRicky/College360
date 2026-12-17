/**
 * GET /api/saved, POST /api/saved, DELETE /api/saved/:collegeId
 * Auth-required (Bearer Supabase JWT). Rows are scoped to req.user.id;
 * RLS on saved_colleges enforces the same rule in the database.
 *
 * Mandatory approval workflow: only status='published' colleges are
 * public (NULL status = pre-013 row/fixture, treated as published, as
 * in colleges.ts). Saving an unpublished college 404s, and a saved
 * entry whose college has since become unpublished is omitted from
 * GET — the saved_colleges row itself is kept, so the entry reappears
 * if the college is published again. DELETE stays allowed either way
 * (removing your own row surfaces no college data).
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { mapSavedCollege } from '../lib/mappers';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { dbErrorStatus, serviceUnavailable, uuidSchema, validateBody } from '../middleware/validate';

export const savedRouter = Router();

savedRouter.use(requireAuth);

savedRouter.get('/', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const { data, error } = await sb
      .from('saved_colleges')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    // Join colleges in memory (same pattern as the networking routes)
    // instead of a PostgREST embed, then flatten to CollegeSummary
    // objects (see lib/mappers.ts), omitting entries whose college is
    // not published (see header note).
    const savedRows = (data ?? []) as Record<string, unknown>[];
    const collegeIds = [...new Set(savedRows.map((r) => r.college_id as string).filter(Boolean))];
    const collegeById = new Map<string, Record<string, unknown>>();
    if (collegeIds.length > 0) {
      const { data: collegeRows, error: collegesError } = await sb
        .from('colleges')
        .select('*')
        .in('id', collegeIds);
      if (collegesError) throw collegesError;
      for (const c of (collegeRows ?? []) as Record<string, unknown>[]) {
        collegeById.set(c.id as string, c);
      }
    }
    const colleges = savedRows
      .map((r) => collegeById.get(r.college_id as string) ?? null)
      .filter(
        (college): college is Record<string, unknown> =>
          Boolean(college) && (!college!.status || college!.status === 'published'),
      )
      .map((college) => mapSavedCollege({ colleges: college }))
      .filter((c): c is Record<string, unknown> => c !== null);
    res.json({ data: colleges });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch saved colleges' });
  }
});

const saveBodySchema = z.object({ college_id: uuidSchema });

savedRouter.post('/', validateBody(saveBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { college_id } = (req as AuthedRequest & { validatedBody: { college_id: string } }).validatedBody;
  try {
    const { data: college, error: collegeError } = await sb
      .from('colleges')
      .select('id, status')
      .eq('id', college_id)
      .maybeSingle();
    if (collegeError) throw collegeError;
    // Unpublished colleges are indistinguishable from missing ones.
    if (!college || ((college as Record<string, unknown>).status && (college as Record<string, unknown>).status !== 'published')) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const { data, error } = await sb
      .from('saved_colleges')
      .insert({ user_id: req.user!.id, college_id })
      .select('id')
      .single();
    if (error) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'College already saved' });
        return;
      }
      throw error;
    }
    void data;
    res.status(201).json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to save college' });
  }
});

savedRouter.delete('/:collegeId', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const parsed = uuidSchema.safeParse(req.params.collegeId);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid college id' });
    return;
  }
  try {
    const { data, error } = await sb
      .from('saved_colleges')
      .delete()
      .eq('user_id', req.user!.id)
      .eq('college_id', parsed.data)
      .select('college_id');
    if (error) throw error;
    if (!data || data.length === 0) {
      res.status(404).json({ error: 'Saved college not found' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to remove saved college' });
  }
});
