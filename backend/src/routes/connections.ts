/**
 * LinkedIn-style connections (026).
 *   GET  /api/connections?status=pending|accepted|blocked
 *        pending -> { incoming, outgoing, counts }; others -> { data, counts }.
 *        Each item carries the other party's public profile, the request
 *        note (if any) and mutual connections.
 *   POST /api/connections { addressee_id, note? } — send a request.
 *        A rejected/withdrawn/removed pair can be re-requested (the single
 *        pair row revives to pending); pending/accepted/blocked -> 409;
 *        a blocked pair (either direction) -> 403.
 *   POST /api/connections/:id/accept|reject  — addressee only, pending only.
 *   POST /api/connections/:id/withdraw       — requester only, pending only.
 *   POST /api/connections/:id/remove         — either party, accepted only.
 *   POST /api/connections/:id/block|unblock  — legacy pair-row actions.
 *   POST /api/connections/block   { user_id } — block anyone (026 user_blocks),
 *        ends any connection and removes follows both ways. Silent (no
 *        notification), exactly like LinkedIn.
 *   POST /api/connections/unblock { user_id } — only removes MY block;
 *        unblocking never restores a connection.
 *   GET  /api/connections/blocked — profiles I have blocked.
 *   GET  /api/connections/status/:userId — { state, connection_id } where
 *        state is none|outgoing|incoming|accepted|blocked_by_me|unavailable.
 *        "unavailable" deliberately does not reveal that they blocked me.
 *   GET  /api/connections/suggestions — People you may know: same college /
 *        target college / course / branch / exam / shared interests /
 *        mutual connections, excluding self, connected, pending, rejected
 *        and blocked members. Reasons are real, computed per candidate.
 * Auth-required throughout. At most one connection row per unordered pair.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { notify } from '../lib/notifications';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import {
  findConnectionBetween,
  getBlockedUserIds,
  getCollegeNames,
  getMutualConnections,
  getProfilesByUserIds,
  isBlockedBetween,
  isMissingRelationError,
  publicProfileFor,
} from '../lib/networking';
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
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

async function myDisplayName(sb: Sb, userId: string): Promise<string> {
  const { data } = await sb
    .from('student_profiles')
    .select('full_name')
    .eq('user_id', userId)
    .maybeSingle();
  const name = (data as Row | null)?.full_name;
  return typeof name === 'string' && name.trim() ? name.trim() : 'A College360 member';
}

async function profileExists(sb: Sb, userId: string): Promise<boolean> {
  const [studentRes, alumniRes] = await Promise.all([
    sb.from('student_profiles').select('user_id').eq('user_id', userId).maybeSingle(),
    sb.from('alumni_profiles').select('user_id').eq('user_id', userId).maybeSingle(),
  ]);
  if (studentRes.error) throw studentRes.error;
  if (alumniRes.error) throw alumniRes.error;
  return Boolean(studentRes.data || alumniRes.data);
}

/** Block `targetId` for `me`: user_blocks row + end connection + drop follows. */
async function blockUser(sb: Sb, me: string, targetId: string): Promise<void> {
  const { error } = await sb.from('user_blocks').insert({ blocker_id: me, blocked_id: targetId });
  if (error && error.code !== '23505') {
    if (isMissingRelationError(error)) {
      throw Object.assign(new Error('Blocking is not available yet — migration 026 has not been run.'), {
        code: 'MIGRATION_026',
      });
    }
    throw error;
  }
  const conn = await findConnectionBetween(sb, me, targetId);
  if (conn && conn.status !== 'blocked') {
    const { error: updErr } = await sb
      .from('student_connections')
      .update({ status: 'blocked', blocked_by: me, note: null })
      .eq('id', conn.id as string);
    if (updErr) throw updErr;
  }
  await Promise.all([
    sb.from('student_follows').delete().eq('follower_id', me).eq('following_id', targetId),
    sb.from('student_follows').delete().eq('follower_id', targetId).eq('following_id', me),
  ]);
}

/** Remove MY block on `targetId`. Never restores a connection. */
async function unblockUser(sb: Sb, me: string, targetId: string): Promise<void> {
  const { error } = await sb
    .from('user_blocks')
    .delete()
    .eq('blocker_id', me)
    .eq('blocked_id', targetId);
  if (error && !isMissingRelationError(error)) throw error;
  const conn = await findConnectionBetween(sb, me, targetId);
  if (!conn || conn.status !== 'blocked') return;
  const blockedBy = conn.blocked_by as string | null;
  if (blockedBy && blockedBy !== me) return; // they blocked me; not mine to lift
  // If they also blocked me (their user_blocks row remains), the pair
  // stays blocked under their block.
  const { data: theirBlock, error: tbErr } = await sb
    .from('user_blocks')
    .select('blocker_id, blocked_id')
    .eq('blocker_id', targetId)
    .eq('blocked_id', me)
    .maybeSingle();
  if (tbErr && !isMissingRelationError(tbErr)) throw tbErr;
  if (theirBlock) {
    await sb
      .from('student_connections')
      .update({ blocked_by: targetId })
      .eq('id', conn.id as string);
    return;
  }
  let updRes = await sb
    .from('student_connections')
    .update({ status: 'removed', blocked_by: null, note: null })
    .eq('id', conn.id as string);
  if (updRes.error && isMissingRelationError(updRes.error)) {
    // Pre-026 legacy unblock: no blocked_by/note columns, and the old
    // status CHECK has no 'removed' — fall back to 'rejected' (pair can
    // be re-requested once 026 lands; never silently re-accepted).
    updRes = await sb
      .from('student_connections')
      .update({ status: 'rejected' })
      .eq('id', conn.id as string);
  }
  if (updRes.error) throw updRes.error;
}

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
    const all = [...((asRequester.data ?? []) as Row[]), ...((asAddressee.data ?? []) as Row[])];
    const counts = {
      incoming: all.filter((r) => r.status === 'pending' && r.addressee_id === me).length,
      outgoing: all.filter((r) => r.status === 'pending' && r.requester_id === me).length,
      accepted: all.filter((r) => r.status === 'accepted').length,
    };
    const rows = all.filter((r) => r.status === query.status);
    const otherIds = rows.map((r) => (r.requester_id === me ? (r.addressee_id as string) : (r.requester_id as string)));
    const [profiles, mutuals] = await Promise.all([
      getProfilesByUserIds(sb, otherIds),
      getMutualConnections(sb, me, otherIds),
    ]);
    const collegeNames = await getCollegeNames(
      sb,
      [...profiles.values()].flatMap((p) => [
        p.student?.college_id as string,
        p.student?.target_college_id as string,
        p.alumni?.college_id as string,
      ]),
    );
    const items = rows.map((r) => {
      const otherId = r.requester_id === me ? (r.addressee_id as string) : (r.requester_id as string);
      return {
        id: r.id,
        requester_id: r.requester_id,
        addressee_id: r.addressee_id,
        status: r.status,
        note: (r.note as string | null) ?? null,
        created_at: r.created_at,
        updated_at: r.updated_at,
        other_user_id: otherId,
        other_profile: publicProfileFor(otherId, profiles.get(otherId), collegeNames),
        mutual_connections: mutuals.get(otherId) ?? { count: 0, people: [] },
      };
    });
    if (query.status === 'pending') {
      res.json({
        incoming: items.filter((i) => i.addressee_id === me),
        outgoing: items.filter((i) => i.requester_id === me),
        counts,
        connection_count: counts.accepted,
      });
      return;
    }
    res.json({ data: items, counts, connection_count: counts.accepted });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch connections' });
  }
});

// ---------------------------------------------------------------------------
// People you may know
// ---------------------------------------------------------------------------
const suggestionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(30).default(12),
});

connectionsRouter.get(
  '/suggestions',
  validateQuery(suggestionsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const me = req.user!.id;
    const { limit } = q<{ limit: number }>(req);
    try {
      const [myRes, candidatesRes, myConnsReq, myConnsAddr, blockedIds] = await Promise.all([
        sb.from('student_profiles').select('*').eq('user_id', me).maybeSingle(),
        sb.from('student_profiles').select('*').eq('is_public', true).limit(500),
        sb.from('student_connections').select('addressee_id, status').eq('requester_id', me),
        sb.from('student_connections').select('requester_id, status').eq('addressee_id', me),
        getBlockedUserIds(sb, me),
      ]);
      if (myRes.error) throw myRes.error;
      if (candidatesRes.error) throw candidatesRes.error;
      if (myConnsReq.error) throw myConnsReq.error;
      if (myConnsAddr.error) throw myConnsAddr.error;
      const mine = myRes.data as Row | null;
      if (!mine) {
        res.json({ data: [] });
        return;
      }
      // Exclude anyone already connected / pending / rejected / blocked.
      // Withdrawn or removed pairs may be suggested again.
      const excluded = new Set<string>([me, ...blockedIds]);
      for (const r of ((myConnsReq.data ?? []) as Row[])) {
        if (r.status !== 'withdrawn' && r.status !== 'removed') excluded.add(r.addressee_id as string);
      }
      for (const r of ((myConnsAddr.data ?? []) as Row[])) {
        if (r.status !== 'withdrawn' && r.status !== 'removed') excluded.add(r.requester_id as string);
      }

      const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
      const myColleges = new Set([mine.college_id, mine.target_college_id].filter(Boolean) as string[]);
      const myInterests = new Set(
        [...((mine.interests as string[]) ?? []), ...((mine.skills as string[]) ?? [])].map(norm),
      );

      interface Scored {
        row: Row;
        score: number;
        reasons: string[];
      }
      const scored: Scored[] = [];
      for (const cand of ((candidatesRes.data ?? []) as Row[])) {
        const candId = cand.user_id as string;
        if (excluded.has(candId)) continue;
        let score = 0;
        const reasons: string[] = [];
        const candColleges = [cand.college_id, cand.target_college_id].filter(Boolean) as string[];
        if (candColleges.some((c) => myColleges.has(c))) {
          score += 3;
          reasons.push(
            cand.target_college_id && cand.target_college_id === mine.target_college_id
              ? 'Targeting the same college'
              : 'Same college',
          );
        }
        if (norm(cand.course) && norm(cand.course) === norm(mine.course)) {
          score += 2;
          reasons.push(`Same course (${cand.course as string})`);
        }
        if (norm(cand.target_exam) && norm(cand.target_exam) === norm(mine.target_exam)) {
          score += 2;
          reasons.push(`Preparing for ${cand.target_exam as string}`);
        }
        if (norm(cand.branch) && norm(cand.branch) === norm(mine.branch)) {
          score += 1;
          reasons.push(`Same branch (${cand.branch as string})`);
        }
        const shared = [...((cand.interests as string[]) ?? []), ...((cand.skills as string[]) ?? [])]
          .filter((t) => myInterests.has(norm(t)));
        if (shared.length > 0) {
          score += Math.min(shared.length, 3);
          reasons.push(`Shared interest: ${shared[0]}`);
        }
        if (score > 0) scored.push({ row: cand, score, reasons });
      }

      // Mutual connections boost the shortlist (real counts only).
      scored.sort((a, b) => b.score - a.score);
      const shortlist = scored.slice(0, 50);
      const mutuals = await getMutualConnections(
        sb,
        me,
        shortlist.map((s) => s.row.user_id as string),
      );
      for (const s of shortlist) {
        const m = mutuals.get(s.row.user_id as string);
        if (m && m.count > 0) {
          s.score += Math.min(m.count, 5) * 2;
          s.reasons.push(`${m.count} mutual connection${m.count === 1 ? '' : 's'}`);
        }
      }
      shortlist.sort(
        (a, b) =>
          b.score - a.score ||
          String(a.row.full_name ?? '').localeCompare(String(b.row.full_name ?? '')),
      );
      const page = shortlist.slice(0, limit);
      const profiles = await getProfilesByUserIds(
        sb,
        page.map((s) => s.row.user_id as string),
      );
      const collegeNames = await getCollegeNames(
        sb,
        page.flatMap((s) => [s.row.college_id as string, s.row.target_college_id as string]),
      );
      res.json({
        data: page.map((s) => ({
          ...publicProfileFor(s.row.user_id as string, profiles.get(s.row.user_id as string), collegeNames),
          suggestion_reasons: s.reasons,
          mutual_connections: mutuals.get(s.row.user_id as string) ?? { count: 0, people: [] },
        })),
      });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch suggestions' });
    }
  },
);

// ---------------------------------------------------------------------------
// Blocked list + pair status
// ---------------------------------------------------------------------------
connectionsRouter.get('/blocked', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const me = req.user!.id;
  try {
    const { data, error } = await sb
      .from('user_blocks')
      .select('*')
      .eq('blocker_id', me)
      .order('created_at', { ascending: false });
    if (error && !isMissingRelationError(error)) throw error;
    const rows = (data ?? []) as Row[];
    const ids = rows.map((r) => r.blocked_id as string);
    const profiles = await getProfilesByUserIds(sb, ids);
    const collegeNames = await getCollegeNames(
      sb,
      [...profiles.values()].flatMap((p) => [
        p.student?.college_id as string,
        p.student?.target_college_id as string,
        p.alumni?.college_id as string,
      ]),
    );
    res.json({
      data: rows.map((r) => ({
        id: r.id,
        blocked_id: r.blocked_id,
        created_at: r.created_at,
        other_user_id: r.blocked_id,
        other_profile: publicProfileFor(r.blocked_id as string, profiles.get(r.blocked_id as string), collegeNames),
      })),
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch blocked members' });
  }
});

connectionsRouter.get('/status/:userId', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const parsed = uuidSchema.safeParse(req.params.userId);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user id' });
    return;
  }
  const me = req.user!.id;
  const other = parsed.data;
  if (other === me) {
    res.json({ state: 'self', connection_id: null });
    return;
  }
  try {
    const [conn, myBlock] = await Promise.all([
      findConnectionBetween(sb, me, other),
      sb
        .from('user_blocks')
        .select('blocker_id, blocked_id')
        .eq('blocker_id', me)
        .eq('blocked_id', other)
        .maybeSingle(),
    ]);
    if (myBlock.error && !isMissingRelationError(myBlock.error)) throw myBlock.error;
    if (myBlock.data) {
      res.json({ state: 'blocked_by_me', connection_id: (conn?.id as string) ?? null });
      return;
    }
    if (!conn || conn.status === 'rejected' || conn.status === 'withdrawn' || conn.status === 'removed') {
      // A block by THEM (no connection row) is also just "unavailable"
      // for connecting, but the profile itself 404s in that case, so a
      // plain none here leaks nothing the profile page would not.
      const blocked = await isBlockedBetween(sb, me, other);
      res.json({ state: blocked ? 'unavailable' : 'none', connection_id: null });
      return;
    }
    if (conn.status === 'blocked') {
      const mine = !conn.blocked_by || conn.blocked_by === me;
      res.json({
        state: mine ? 'blocked_by_me' : 'unavailable',
        connection_id: conn.id as string,
      });
      return;
    }
    if (conn.status === 'accepted') {
      res.json({ state: 'accepted', connection_id: conn.id as string });
      return;
    }
    res.json({
      state: conn.requester_id === me ? 'outgoing' : 'incoming',
      connection_id: conn.id as string,
      note: (conn.note as string | null) ?? null,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch connection status' });
  }
});

// ---------------------------------------------------------------------------
// Send a request (with optional note)
// ---------------------------------------------------------------------------
const createBodySchema = z.object({
  addressee_id: uuidSchema,
  note: z.string().trim().max(300).optional().nullable(),
});

connectionsRouter.post('/', validateBody(createBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { addressee_id, note } = b<{ addressee_id: string; note?: string | null }>(req);
  const me = req.user!.id;
  if (addressee_id === me) {
    res.status(400).json({ error: 'Cannot connect to yourself' });
    return;
  }
  try {
    if (!(await profileExists(sb, addressee_id))) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    if (await isBlockedBetween(sb, me, addressee_id)) {
      res.status(403).json({ error: 'You cannot connect with this member' });
      return;
    }
    const existing = await findConnectionBetween(sb, me, addressee_id);
    let row: Row;
    if (existing) {
      const status = existing.status as string;
      if (status === 'pending' || status === 'accepted' || status === 'blocked') {
        res.status(409).json({
          error:
            status === 'pending'
              ? 'A connection request is already pending'
              : status === 'accepted'
                ? 'You are already connected'
                : 'You cannot connect with this member',
        });
        return;
      }
      // rejected / withdrawn / removed: revive the pair row as a fresh
      // request in my direction.
      let reviveRes = await sb
        .from('student_connections')
        .update({
          requester_id: me,
          addressee_id,
          status: 'pending',
          note: note?.trim() ? note.trim() : null,
          blocked_by: null,
        })
        .eq('id', existing.id as string)
        .select()
        .single();
      if (reviveRes.error && isMissingRelationError(reviveRes.error)) {
        if (note?.trim()) {
          res.status(503).json({ error: 'Connection notes are not available yet — migration 026 has not been run.' });
          return;
        }
        reviveRes = await sb
          .from('student_connections')
          .update({ requester_id: me, addressee_id, status: 'pending' })
          .eq('id', existing.id as string)
          .select()
          .single();
      }
      if (reviveRes.error) throw reviveRes.error;
      row = reviveRes.data as Row;
    } else {
      let insertRes = await sb
        .from('student_connections')
        .insert({
          requester_id: me,
          addressee_id,
          status: 'pending',
          note: note?.trim() ? note.trim() : null,
        })
        .select()
        .single();
      if (insertRes.error && isMissingRelationError(insertRes.error)) {
        if (note?.trim()) {
          res.status(503).json({ error: 'Connection notes are not available yet — migration 026 has not been run.' });
          return;
        }
        insertRes = await sb
          .from('student_connections')
          .insert({ requester_id: me, addressee_id, status: 'pending' })
          .select()
          .single();
      }
      const { data, error } = insertRes;
      if (error) {
        if (error.code === '23505') {
          res.status(409).json({ error: 'Connection already exists' });
          return;
        }
        throw error;
      }
      row = data as Row;
    }
    const name = await myDisplayName(sb, me);
    await notify(sb, addressee_id, {
      type: 'connection_request',
      title: 'New connection request',
      body: note?.trim()
        ? `${name} wants to connect: “${note.trim().slice(0, 120)}”`
        : `${name} wants to connect with you.`,
      link: '/connections',
      metadata: { connection_id: row.id, from_user_id: me },
    });
    res.status(201).json(row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to create connection' });
  }
});

// ---------------------------------------------------------------------------
// Block / unblock by user id (026)
// ---------------------------------------------------------------------------
const blockBodySchema = z.object({ user_id: uuidSchema });

connectionsRouter.post('/block', validateBody(blockBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { user_id } = b<{ user_id: string }>(req);
  const me = req.user!.id;
  if (user_id === me) {
    res.status(400).json({ error: 'You cannot block yourself' });
    return;
  }
  try {
    if (!(await profileExists(sb, user_id))) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    await blockUser(sb, me, user_id);
    res.json({ ok: true, state: 'blocked_by_me' });
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e.code === 'MIGRATION_026') {
      res.status(503).json({ error: e.message });
      return;
    }
    res.status(dbErrorStatus(e)).json({ error: 'Failed to block member' });
  }
});

connectionsRouter.post('/unblock', validateBody(blockBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { user_id } = b<{ user_id: string }>(req);
  const me = req.user!.id;
  try {
    await unblockUser(sb, me, user_id);
    res.json({ ok: true, state: 'none' });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to unblock member' });
  }
});

// ---------------------------------------------------------------------------
// Pair-row actions
// ---------------------------------------------------------------------------
type ConnectionAction = 'accept' | 'reject' | 'withdraw' | 'remove' | 'block' | 'unblock';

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
        res.status(404).json({ error: 'Connection not found' });
        return;
      }
      const otherId = isRequester ? (row.addressee_id as string) : (row.requester_id as string);
      const status = row.status as string;

      if (action === 'block') {
        if (status === 'blocked' && row.blocked_by === me) {
          res.status(409).json({ error: 'This member is already blocked' });
          return;
        }
        await blockUser(sb, me, otherId);
        const { data: updated } = await sb
          .from('student_connections')
          .select('*')
          .eq('id', parsed.data)
          .maybeSingle();
        res.json(updated ?? { ...row, status: 'blocked', blocked_by: me });
        return;
      }
      if (action === 'unblock') {
        if (status !== 'blocked') {
          res.status(409).json({ error: `Cannot unblock a connection with status '${status}'` });
          return;
        }
        if (row.blocked_by && row.blocked_by !== me) {
          res.status(403).json({ error: 'Only the member who blocked can unblock' });
          return;
        }
        await unblockUser(sb, me, otherId);
        const { data: updated } = await sb
          .from('student_connections')
          .select('*')
          .eq('id', parsed.data)
          .maybeSingle();
        res.json(updated ?? { ...row, status: 'removed', blocked_by: null });
        return;
      }

      if ((action === 'accept' || action === 'reject') && !isAddressee) {
        res.status(403).json({ error: 'Only the addressee can respond to this request' });
        return;
      }
      if (action === 'withdraw' && !isRequester) {
        res.status(403).json({ error: 'Only the sender can withdraw this request' });
        return;
      }
      let next: string | null = null;
      if (action === 'accept' && status === 'pending') next = 'accepted';
      else if (action === 'reject' && status === 'pending') next = 'rejected';
      else if (action === 'withdraw' && status === 'pending') next = 'withdrawn';
      else if (action === 'remove' && status === 'accepted') next = 'removed';
      if (!next) {
        res.status(409).json({ error: `Cannot ${action} a connection with status '${status}'` });
        return;
      }
      const patch: Row = { status: next };
      if (next === 'withdrawn' || next === 'removed' || next === 'rejected') patch.note = null;
      let updateRes = await sb
        .from('student_connections')
        .update(patch)
        .eq('id', parsed.data)
        .select()
        .single();
      if (updateRes.error && isMissingRelationError(updateRes.error)) {
        const { note: _note, ...rest } = patch;
        updateRes = await sb
          .from('student_connections')
          .update(rest)
          .eq('id', parsed.data)
          .select()
          .single();
      }
      const { data: updated, error: updateError } = updateRes;
      if (updateError) throw updateError;
      if (action === 'accept') {
        const name = await myDisplayName(sb, me);
        await notify(sb, row.requester_id as string, {
          type: 'connection_accepted',
          title: 'Connection accepted',
          body: `${name} accepted your connection request. You can now message each other.`,
          link: `/network/${me}`,
          metadata: { connection_id: row.id, from_user_id: me },
        });
      }
      res.json(updated);
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e.code === 'MIGRATION_026') {
        res.status(503).json({ error: e.message });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: `Failed to ${action} connection` });
    }
  };
}

connectionsRouter.post('/:id/accept', connectionActionHandler('accept'));
connectionsRouter.post('/:id/reject', connectionActionHandler('reject'));
connectionsRouter.post('/:id/withdraw', connectionActionHandler('withdraw'));
connectionsRouter.post('/:id/remove', connectionActionHandler('remove'));
connectionsRouter.post('/:id/block', connectionActionHandler('block'));
connectionsRouter.post('/:id/unblock', connectionActionHandler('unblock'));
