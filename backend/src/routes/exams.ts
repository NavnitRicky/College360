/** GET /api/exams — list; GET /api/exams/:slug — detail with exam_dates. */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { dbErrorStatus, paginatedResponse, paginationRange, paginationSchema, q, serviceUnavailable, validateQuery } from '../middleware/validate';

export const examsRouter = Router();

const listQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

examsRouter.get('/', validateQuery(listQuerySchema), async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  try {
    let qb = sb.from('entrance_exams').select('*', { count: 'exact' });
    if (query.q) qb = qb.ilike('name', `%${query.q}%`);
    const { from, to } = paginationRange(query.page, query.limit);
    const { data, error, count } = await qb.order('name', { ascending: true }).range(from, to);
    if (error) throw error;
    res.json(paginatedResponse(data ?? [], count ?? 0, query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch exams' });
  }
});

examsRouter.get('/:slug', async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const { data: exam, error } = await sb
      .from('entrance_exams')
      .select('*')
      .eq('slug', req.params.slug)
      .maybeSingle();
    if (error) throw error;
    if (!exam) {
      res.status(404).json({ error: 'Exam not found' });
      return;
    }
    const { data: dates, error: datesError } = await sb
      .from('exam_dates')
      .select('*')
      .eq('exam_id', exam.id as string)
      .order('event_date', { ascending: true });
    if (datesError) throw datesError;
    res.json({ ...exam, dates: dates ?? [] });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch exam' });
  }
});
