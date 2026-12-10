/** GET /api/scholarships — list; GET /api/scholarships/:id — detail. */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { dbErrorStatus, paginatedResponse, paginationRange, paginationSchema, q, serviceUnavailable, validateQuery } from '../middleware/validate';

export const scholarshipsRouter = Router();

const listQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  category: z.string().trim().max(100).optional(),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

scholarshipsRouter.get('/', validateQuery(listQuerySchema), async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  try {
    let qb = sb.from('scholarships').select('*', { count: 'exact' });
    if (query.q) qb = qb.or(`name.ilike.%${query.q}%,provider.ilike.%${query.q}%`);
    if (query.category) qb = qb.eq('category', query.category);
    const { from, to } = paginationRange(query.page, query.limit);
    const { data, error, count } = await qb.order('deadline', { ascending: true, nullsFirst: false }).range(from, to);
    if (error) throw error;
    res.json(paginatedResponse(data ?? [], count ?? 0, query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch scholarships' });
  }
});

scholarshipsRouter.get('/:id', async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const { data, error } = await sb.from('scholarships').select('*').eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) {
      res.status(404).json({ error: 'Scholarship not found' });
      return;
    }
    res.json(data);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch scholarship' });
  }
});
