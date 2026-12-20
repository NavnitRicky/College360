/**
 * GET /api/conversations, POST /api/conversations,
 * GET /api/conversations/:id/messages, POST /api/conversations/:id/messages,
 * POST /api/conversations/:id/read.
 * Auth-required (Bearer Supabase JWT). Conversations are 1:1: creating one
 * requires an accepted connection, and a blocked pair cannot start or
 * continue a conversation. Messages are immutable once sent.
 * POST /:id/read marks the other participant's unread messages as read
 * (read_at = now) and returns { marked }; fetching messages alone does not
 * mark them read — the client calls the read endpoint after loading a
 * thread (and after sending), so unread_count drops on the next list call.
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
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const conversationsRouter = Router();

conversationsRouter.use(requireAuth);

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

conversationsRouter.get('/', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const me = req.user!.id;
  try {
    const { data: myParts, error: partsError } = await sb
      .from('conversation_participants')
      .select('conversation_id')
      .eq('user_id', me);
    if (partsError) throw partsError;
    const convIds = [...new Set(((myParts ?? []) as Row[]).map((r) => r.conversation_id as string))];
    if (convIds.length === 0) {
      res.json({ data: [] });
      return;
    }
    const [convsRes, allPartsRes, messagesRes] = await Promise.all([
      sb.from('conversations').select('*').in('id', convIds).order('updated_at', { ascending: false }),
      sb.from('conversation_participants').select('*').in('conversation_id', convIds),
      sb
        .from('messages')
        .select('*')
        .in('conversation_id', convIds)
        .order('created_at', { ascending: false })
        .limit(500),
    ]);
    if (convsRes.error) throw convsRes.error;
    if (allPartsRes.error) throw allPartsRes.error;
    if (messagesRes.error) throw messagesRes.error;

    const partsByConv = new Map<string, string[]>();
    for (const p of (allPartsRes.data ?? []) as Row[]) {
      const list = partsByConv.get(p.conversation_id as string) ?? [];
      list.push(p.user_id as string);
      partsByConv.set(p.conversation_id as string, list);
    }
    const lastByConv = new Map<string, Row>();
    const unreadByConv = new Map<string, number>();
    for (const m of (messagesRes.data ?? []) as Row[]) {
      const cid = m.conversation_id as string;
      if (!lastByConv.has(cid)) lastByConv.set(cid, m);
      if (m.sender_id !== me && !m.read_at) {
        unreadByConv.set(cid, (unreadByConv.get(cid) ?? 0) + 1);
      }
    }
    const otherIds = [...new Set([...partsByConv.values()].flat().filter((id) => id !== me))];
    const profiles = await getProfilesByUserIds(sb, otherIds);
    const collegeNames = await getCollegeNames(
      sb,
      [...profiles.values()].flatMap((p) => [p.student?.college_id as string, p.alumni?.college_id as string]),
    );
    const data = ((convsRes.data ?? []) as Row[]).map((conv) => {
      const participantIds = partsByConv.get(conv.id as string) ?? [];
      const otherId = participantIds.find((id) => id !== me) ?? null;
      return {
        ...conv,
        participant_ids: participantIds,
        other_participant: otherId ? publicProfileFor(otherId, profiles.get(otherId), collegeNames) : null,
        last_message: lastByConv.get(conv.id as string) ?? null,
        unread_count: unreadByConv.get(conv.id as string) ?? 0,
      };
    });
    res.json({ data });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch conversations' });
  }
});

const createBodySchema = z.object({ user_id: uuidSchema });

conversationsRouter.post('/', validateBody(createBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { user_id } = b<{ user_id: string }>(req);
  const me = req.user!.id;
  if (user_id === me) {
    res.status(400).json({ error: 'Cannot start a conversation with yourself' });
    return;
  }
  try {
    const conn = await findConnectionBetween(sb, me, user_id);
    if (conn && conn.status === 'blocked') {
      res.status(403).json({ error: 'Conversation blocked' });
      return;
    }
    if (!conn || conn.status !== 'accepted') {
      res.status(403).json({ error: 'An accepted connection is required to message this user' });
      return;
    }
    // Return the existing 1:1 conversation when one already exists.
    const { data: myParts, error: partsError } = await sb
      .from('conversation_participants')
      .select('conversation_id')
      .eq('user_id', me);
    if (partsError) throw partsError;
    const myConvIds = [...new Set(((myParts ?? []) as Row[]).map((r) => r.conversation_id as string))];
    if (myConvIds.length > 0) {
      const { data: candParts, error: candError } = await sb
        .from('conversation_participants')
        .select('*')
        .in('conversation_id', myConvIds);
      if (candError) throw candError;
      const byConv = new Map<string, string[]>();
      for (const p of (candParts ?? []) as Row[]) {
        const list = byConv.get(p.conversation_id as string) ?? [];
        list.push(p.user_id as string);
        byConv.set(p.conversation_id as string, list);
      }
      for (const [convId, ids] of byConv) {
        if (ids.length === 2 && ids.includes(me) && ids.includes(user_id)) {
          const { data: conv, error: convError } = await sb
            .from('conversations')
            .select('*')
            .eq('id', convId)
            .maybeSingle();
          if (convError) throw convError;
          // Student Connect threads (017) share the participants table
          // but are not direct chats: only reuse kind='direct' (NULL /
          // absent kind = pre-017 row, treated as direct). A connect
          // thread with the same pair must never be handed back here.
          const kind = (conv as Row | null)?.kind;
          if (conv && (!kind || kind === 'direct')) {
            res.json({ ...(conv as Row), participant_ids: ids });
            return;
          }
        }
      }
    }
    const { data: conv, error: convError } = await sb.from('conversations').insert({}).select().single();
    if (convError) throw convError;
    const convRow = conv as Row;
    const { error: joinError } = await sb.from('conversation_participants').insert([
      { conversation_id: convRow.id, user_id: me },
      { conversation_id: convRow.id, user_id },
    ]);
    if (joinError) throw joinError;
    res.status(201).json({ ...convRow, participant_ids: [me, user_id] });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to create conversation' });
  }
});

const messagesQuerySchema = z.object({ ...paginationSchema });

type MessagesQuery = z.infer<typeof messagesQuerySchema>;

/** 404 when the caller is not a participant (also covers unknown ids). */
async function requireParticipant(sb: Sb, conversationId: string, userId: string): Promise<Row[] | null> {
  const { data, error } = await sb
    .from('conversation_participants')
    .select('*')
    .eq('conversation_id', conversationId);
  if (error) throw error;
  const parts = (data ?? []) as Row[];
  if (!parts.some((p) => p.user_id === userId)) return null;
  return parts;
}

conversationsRouter.get(
  '/:id/messages',
  validateQuery(messagesQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const parsed = uuidSchema.safeParse(req.params.id);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conversation id' });
      return;
    }
    const query = q<MessagesQuery>(req);
    try {
      const parts = await requireParticipant(sb, parsed.data, req.user!.id);
      if (!parts) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }
      const { from, to } = paginationRange(query.page, query.limit);
      const { data, error, count } = await sb
        .from('messages')
        .select('*', { count: 'exact' })
        .eq('conversation_id', parsed.data)
        .order('created_at', { ascending: true })
        .range(from, to);
      if (error) throw error;
      res.json(paginatedResponse((data ?? []) as Row[], count ?? 0, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch messages' });
    }
  },
);

const messageBodySchema = z.object({ body: z.string().trim().min(1).max(5000) });

conversationsRouter.post(
  '/:id/messages',
  validateBody(messageBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const parsed = uuidSchema.safeParse(req.params.id);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conversation id' });
      return;
    }
    const { body } = b<{ body: string }>(req);
    const me = req.user!.id;
    try {
      const parts = await requireParticipant(sb, parsed.data, me);
      if (!parts) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }
      for (const p of parts) {
        const otherId = p.user_id as string;
        if (otherId === me) continue;
        const conn = await findConnectionBetween(sb, me, otherId);
        if (conn && conn.status === 'blocked') {
          res.status(403).json({ error: 'You are blocked from messaging this user' });
          return;
        }
      }
      const { data, error } = await sb
        .from('messages')
        .insert({ conversation_id: parsed.data, sender_id: me, body })
        .select()
        .single();
      if (error) throw error;
      // Audit + Redesign: notify the other participant(s).
      for (const p of parts) {
        const otherId = p.user_id as string;
        if (otherId === me) continue;
        await notify(sb, otherId, {
          type: 'message',
          title: 'New message',
          body: body.length > 200 ? `${body.slice(0, 200)}…` : body,
          link: `/messages/${parsed.data}`,
        });
      }
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to send message' });
    }
  },
);

/**
 * POST /api/conversations/:id/read — mark the other participant's unread
 * messages as read. Participant only (404 otherwise, same as the message
 * endpoints). Returns { marked } — the number of messages newly marked.
 * Own messages are never touched.
 */
conversationsRouter.post('/:id/read', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid conversation id' });
    return;
  }
  const me = req.user!.id;
  try {
    const parts = await requireParticipant(sb, parsed.data, me);
    if (!parts) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const now = new Date().toISOString();
    const { data, error } = await sb
      .from('messages')
      .update({ read_at: now })
      .eq('conversation_id', parsed.data)
      .neq('sender_id', me)
      .is('read_at', null)
      .select('id');
    if (error) throw error;
    // Read implies delivered (020): stamp delivered_at on anything the
    // receiver has now seen, so the sender's ticks never go backwards.
    const { error: deliveredError } = await sb
      .from('messages')
      .update({ delivered_at: now })
      .eq('conversation_id', parsed.data)
      .neq('sender_id', me)
      .is('delivered_at', null)
      .select('id');
    // Tolerate a pre-020 database (delivered_at column missing) so the
    // read endpoint keeps working if the backend deploys before the
    // migration runs; any other error still fails the request.
    if (deliveredError && (deliveredError as { code?: string }).code !== '42703') {
      throw deliveredError;
    }
    res.json({ marked: (data ?? []).length });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to mark messages as read' });
  }
});

/**
 * POST /api/conversations/:id/delivered — mark the other participant's
 * undelivered messages as delivered (delivered_at = now). Called by the
 * receiver's client when a message actually arrives on their device
 * (Supabase Realtime event) or is fetched while the app is open, so the
 * sender's status can move sent -> delivered -> read honestly.
 * Participant only (404 otherwise). Own messages are never touched.
 * Returns { marked }.
 */
conversationsRouter.post('/:id/delivered', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid conversation id' });
    return;
  }
  const me = req.user!.id;
  try {
    const parts = await requireParticipant(sb, parsed.data, me);
    if (!parts) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const { data, error } = await sb
      .from('messages')
      .update({ delivered_at: new Date().toISOString() })
      .eq('conversation_id', parsed.data)
      .neq('sender_id', me)
      .is('delivered_at', null)
      .select('id');
    if (error) throw error;
    res.json({ marked: (data ?? []).length });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to mark messages as delivered' });
  }
});
