/**
 * GET /api/connections, POST /api/connections,
 * POST /api/connections/:id/accept|reject|block|unblock.
 * Auth-required (Bearer Supabase JWT). At most one connection row exists
 * per unordered pair of users (unique pair index); a connection is never
 * deleted — it is blocked instead.
 *
 * GET ?status=pending returns { incoming, outgoing } (requests involving
 * the caller, split by direction); ?status=accepted|blocked returns
 * { data } with the other party's public profile summary on each item.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { notify } from '../lib/notifications';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { findConnectionBetween, getCollegeNames, getProfilesByUserIds, publicProfileFor } from '../lib/networking';
import {
  b,
  dbErrorStatus,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const connectionsRouter = Router();

connectionsRouter.use(requireAuth);

type Row = Record<string, unknown>;

const listQuerySchema = z.object({
  status: z.enum(['pending', 'accepted', 'blocked']).default('pending'),
});

type ListQuery = z.infer<typeof listQuerySchema>;

connectionsRouter.get('/', validateQuery(listQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  const me = req.user!.id;
  try {
    const [asRequester, asAddressee] = await Promise.all([
      sb.from('student_connections').select('*').eq('requester_id', me),
      sb.from('student_connections').select('*').eq('addressee_id', me),
    ]);
    if (asRequester.error) throw asRequester.error;
    if (asAddressee.error) throw asAddressee.error;
    const rows = [...((asRequester.data ?? []) as Row[]), ...((asAddressee.data ?? []) as Row[])].filter(
      (r) => r.status === query.status,
    );
    const otherIds = rows.map((r) => (r.requester_id === me ? (r.addressee_id as string) : (r.requester_id as string)));
    const profiles = await getProfilesByUserIds(sb, otherIds);
    const collegeNames = await getCollegeNames(
      sb,
      [...profiles.values()].flatMap((p) => [p.student?.college_id as string, p.alumni?.college_id as string]),
    );
    const items = rows.map((r) => {
      const otherId = r.requester_id === me ? (r.addressee_id as string) : (r.requester_id as string);
      return {
        id: r.id,
        requester_id: r.requester_id,
        addressee_id: r.addressee_id,
        status: r.status,
        created_at: r.created_at,
        updated_at: r.updated_at,
        other_user_id: otherId,
        other_profile: publicProfileFor(otherId, profiles.get(otherId), collegeNames),
      };
    });
    if (query.status === 'pending') {
      res.json({
        incoming: items.filter((i) => i.addressee_id === me),
        outgoing: items.filter((i) => i.requester_id === me),
      });
      return;
    }
    res.json({ data: items });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch connections' });
  }
});

const createBodySchema = z.object({ addressee_id: uuidSchema });

connectionsRouter.post('/', validateBody(createBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { addressee_id } = b<{ addressee_id: string }>(req);
  const me = req.user!.id;
  if (addressee_id === me) {
    res.status(400).json({ error: 'Cannot connect to yourself' });
    return;
  }
  try {
    const [studentRes, alumniRes] = await Promise.all([
      sb.from('student_profiles').select('user_id').eq('user_id', addressee_id).maybeSingle(),
      sb.from('alumni_profiles').select('user_id').eq('user_id', addressee_id).maybeSingle(),
    ]);
    if (studentRes.error) throw studentRes.error;
    if (alumniRes.error) throw alumniRes.error;
    if (!studentRes.data && !alumniRes.data) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    const existing = await findConnectionBetween(sb, me, addressee_id);
    if (existing) {
      res.status(409).json({ error: 'Connection already exists' });
      return;
    }
    const { data, error } = await sb
      .from('student_connections')
      .insert({ requester_id: me, addressee_id, status: 'pending' })
      .select()
      .single();
    if (error) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'Connection already exists' });
        return;
      }
      throw error;
    }
    res.status(201).json(data);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to create connection' });
  }
});

type ConnectionAction = 'accept' | 'reject' | 'block' | 'unblock';

function connectionActionHandler(action: ConnectionAction) {
  return async (req: AuthedRequest, res: Response): Promise<void> => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const parsed = uuidSchema.safeParse(req.params.id);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid connection id' });
      return;
    }
    const me = req.user!.id;
    try {
      const { data, error } = await sb
        .from('student_connections')
        .select('*')
        .eq('id', parsed.data)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        res.status(404).json({ error: 'Connection not found' });
        return;
      }
      const row = data as Row;
      const isRequester = row.requester_id === me;
      const isAddressee = row.addressee_id === me;
      if (!isRequester && !isAddressee) {
        // Not a participant: do not leak the row's existence.
        res.status(404).json({ error: 'Connection not found' });
        return;
      }
      if ((action === 'accept' || action === 'reject') && !isAddressee) {
        res.status(403).json({ error: 'Only the addressee can respond to this request' });
        return;
      }
      const status = row.status as string;
      let next: string | null = null;
      if (action === 'accept' && status === 'pending') next = 'accepted';
      else if (action === 'reject' && status === 'pending') next = 'rejected';
      else if (action === 'block' && status !== 'blocked') next = 'blocked';
      else if (action === 'unblock' && status === 'blocked') next = 'accepted';
      if (!next) {
        res.status(409).json({ error: `Cannot ${action} a connection with status '${status}'` });
        return;
      }
      const { data: updated, error: updateError } = await sb
        .from('student_connections')
        .update({ status: next })
        .eq('id', parsed.data)
        .select()
        .single();
      if (updateError) throw updateError;
      // Audit + Redesign: tell the requester their request was accepted.
      if (action === 'accept') {
        await notify(sb, row.requester_id as string, {
          type: 'connection',
          title: 'Connection accepted',
          body: 'Your connection request was accepted.',
          link: '/connections',
        });
      }
      res.json(updated);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: `Failed to ${action} connection` });
    }
  };
}

connectionsRouter.post('/:id/accept', connectionActionHandler('accept'));
connectionsRouter.post('/:id/reject', connectionActionHandler('reject'));
connectionsRouter.post('/:id/block', connectionActionHandler('block'));
connectionsRouter.post('/:id/unblock', connectionActionHandler('unblock'));
