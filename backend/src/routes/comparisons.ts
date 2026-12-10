/**
 * GET /api/comparisons, POST /api/comparisons, DELETE /api/comparisons/:id
 * Auth-required (Bearer Supabase JWT). Rows scoped to req.user.id; RLS on
 * saved_comparisons enforces the same rule in the database.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { dbErrorStatus, serviceUnavailable, uuidSchema, validateBody } from '../middleware/validate';

export const comparisonsRouter = Router();

comparisonsRouter.use(requireAuth);

comparisonsRouter.get('/', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const { data, error } = await sb
      .from('saved_comparisons')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ data: data ?? [] });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch comparisons' });
  }
});

const createBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  college_ids: z.array(uuidSchema).min(2, 'A comparison requires at least 2 colleges').max(5, 'A comparison supports at most 5 colleges'),
});

comparisonsRouter.post('/', validateBody(createBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const body = (req as AuthedRequest & { validatedBody: z.infer<typeof createBodySchema> }).validatedBody;
  try {
    const { data, error } = await sb
      .from('saved_comparisons')
      .insert({ user_id: req.user!.id, name: body.name, college_ids: body.college_ids })
      .select('*')
      .single();
    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to save comparison' });
  }
});

comparisonsRouter.delete('/:id', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid comparison id' });
    return;
  }
  try {
    const { data, error } = await sb
      .from('saved_comparisons')
      .delete()
      .eq('user_id', req.user!.id)
      .eq('id', parsed.data)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
      res.status(404).json({ error: 'Comparison not found' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to delete comparison' });
  }
});
