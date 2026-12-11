/**
 * In-app notifications (Audit + Redesign).
 *   GET  /api/notifications — auth; newest first, paginated,
 *        { data, total, page, totalPages, unread_count }.
 *   POST /api/notifications/:id/read — auth; marks one of MY
 *        notifications read (404 when missing or not mine).
 *   POST /api/notifications/read-all — auth; marks ALL my unread
 *        notifications read, returns { marked }.
 *
 * Rows are written by the backend only (see src/lib/notifications.ts);
 * there is no POST /api/notifications — users cannot notify themselves
 * or anyone else directly. RLS (012) is owner-only SELECT/UPDATE.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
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

export const notificationsRouter = Router();

type Row = Record<string, unknown>;

notificationsRouter.use(requireAuth);

const listQuerySchema = z.object({
  unread_only: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

notificationsRouter.get('/', validateQuery(listQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  const me = req.user!.id;
  try {
    const { count: unreadCount, error: unreadError } = await sb
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', me)
      .is('read_at', null);
    if (unreadError) throw unreadError;

    const { from, to } = paginationRange(query.page, query.limit);
    let qb = sb
      .from('notifications')
      .select('*', { count: 'exact' })
      .eq('user_id', me)
      .order('created_at', { ascending: false })
      .range(from, to);
    if (query.unread_only) qb = qb.is('read_at', null);
    const { data, error, count } = await qb;
    if (error) throw error;
    res.json({
      ...paginatedResponse((data ?? []) as Row[], count ?? 0, query.page, query.limit),
      unread_count: unreadCount ?? 0,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch notifications' });
  }
});

notificationsRouter.post('/read-all', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const me = req.user!.id;
  try {
    const { data, error } = await sb
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', me)
      .is('read_at', null)
      .select('id');
    if (error) throw error;
    res.json({ marked: (data ?? []).length });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to mark notifications as read' });
  }
});

notificationsRouter.post('/:id/read', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid notification id' });
    return;
  }
  const me = req.user!.id;
  try {
    const { data, error } = await sb
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', parsed.data)
      .eq('user_id', me)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      res.status(404).json({ error: 'Notification not found' });
      return;
    }
    res.json(data as Row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to mark notification as read' });
  }
});
