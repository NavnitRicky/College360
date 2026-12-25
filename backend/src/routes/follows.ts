/**
 * Follow / unfollow (Audit + Redesign).
 *   POST   /api/students/:userId/follow — auth; follow a student
 *          (400 self-follow, 404 unknown target, 409 already following).
 *   DELETE /api/students/:userId/follow — auth; unfollow
 *          (404 when not following).
 *   GET    /api/students/:userId/followers — public; paginated public
 *          profiles of the followers.
 *   GET    /api/students/:userId/following — public; paginated public
 *          profiles of the users this user follows.
 *   GET    /api/students/:userId/follow-status — auth;
 *          { following, followers_count, following_count }.
 *
 * Mounted at /api/students (see app.ts) alongside the student directory
 * — these paths never collide with GET /api/students/:userId because
 * they all carry a second segment. A follow target must have a student
 * or alumni profile (same existence check as connection requests).
 * RLS (012): public SELECT; INSERT/DELETE by the follower only.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { optionalAuth, requireAuth, type AuthedRequest } from '../lib/auth';
import { getCollegeNames, getMutualConnections, getProfilesByUserIds, isBlockedBetween, publicProfileFor } from '../lib/networking';
import { notify } from '../lib/notifications';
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

export const followsRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const listQuerySchema = z.object({ ...paginationSchema });

type ListQuery = z.infer<typeof listQuerySchema>;

function parseUserId(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.userId);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user id' });
    return null;
  }
  return parsed.data;
}

/** True when the user has a student or alumni profile. */
async function profileExists(sb: Sb, userId: string): Promise<boolean> {
  const [studentRes, alumniRes] = await Promise.all([
    sb.from('student_profiles').select('user_id').eq('user_id', userId).maybeSingle(),
    sb.from('alumni_profiles').select('user_id').eq('user_id', userId).maybeSingle(),
  ]);
  if (studentRes.error) throw studentRes.error;
  if (alumniRes.error) throw alumniRes.error;
  return Boolean(studentRes.data || alumniRes.data);
}

async function followExists(sb: Sb, followerId: string, followingId: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_follows')
    .select('*')
    .eq('follower_id', followerId)
    .eq('following_id', followingId)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

// ---------------------------------------------------------------------------
// POST /api/students/:userId/follow
// ---------------------------------------------------------------------------
followsRouter.post('/:userId/follow', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const targetId = parseUserId(req, res);
  if (!targetId) return;
  const me = req.user!.id;
  if (targetId === me) {
    res.status(400).json({ error: 'You cannot follow yourself' });
    return;
  }
  try {
    if (!(await profileExists(sb, targetId))) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    if (await isBlockedBetween(sb, me, targetId)) {
      res.status(403).json({ error: 'You cannot follow this member' });
      return;
    }
    if (await followExists(sb, me, targetId)) {
      res.status(409).json({ error: 'You are already following this student' });
      return;
    }
    const { data, error } = await sb
      .from('student_follows')
      .insert({ follower_id: me, following_id: targetId })
      .select()
      .single();
    if (error) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'You are already following this student' });
        return;
      }
      throw error;
    }
    const { data: mine } = await sb
      .from('student_profiles')
      .select('full_name')
      .eq('user_id', me)
      .maybeSingle();
    const myName = (mine as Row | null)?.full_name;
    await notify(sb, targetId, {
      type: 'follow',
      title: 'New follower',
      body: `${typeof myName === 'string' && myName.trim() ? myName.trim() : 'A College360 member'} started following you.`,
      link: `/network/${me}`,
      metadata: { from_user_id: me },
    });
    res.status(201).json(data as Row);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to follow student' });
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/students/:userId/follow
// ---------------------------------------------------------------------------
followsRouter.delete('/:userId/follow', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const targetId = parseUserId(req, res);
  if (!targetId) return;
  const me = req.user!.id;
  try {
    const { data, error } = await sb
      .from('student_follows')
      .delete()
      .eq('follower_id', me)
      .eq('following_id', targetId)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
      res.status(404).json({ error: 'You are not following this student' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to unfollow student' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/students/:userId/followers | following — public lists
// ---------------------------------------------------------------------------
async function listFollowProfiles(
  sb: Sb,
  req: AuthedRequest,
  res: Response,
  direction: 'followers' | 'following',
): Promise<void> {
  const targetId = parseUserId(req, res);
  if (!targetId) return;
  const query = q<ListQuery>(req);
  try {
    const col = direction === 'followers' ? 'following_id' : 'follower_id';
    const otherCol = direction === 'followers' ? 'follower_id' : 'following_id';
    const { from, to } = paginationRange(query.page, query.limit);
    const { data, error, count } = await sb
      .from('student_follows')
      .select('*', { count: 'exact' })
      .eq(col, targetId)
      .order('created_at', { ascending: false })
      .range(from, to);
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    const otherIds = [...new Set(rows.map((r) => r[otherCol] as string))];
    const profiles = await getProfilesByUserIds(sb, otherIds);
    const collegeNames = await getCollegeNames(
      sb,
      [...profiles.values()].flatMap((p) => [
        p.student?.college_id as string,
        p.student?.target_college_id as string,
        p.alumni?.college_id as string,
      ]),
    );
    const items = rows.map((r) => {
      const otherId = r[otherCol] as string;
      return {
        ...publicProfileFor(otherId, profiles.get(otherId), collegeNames),
        followed_at: r.created_at,
      } as Row;
    });
    // Viewer-relative mutual connections on each row, when signed in.
    if (req.user) {
      const mutuals = await getMutualConnections(sb, req.user.id, otherIds);
      for (const item of items) {
        const m = mutuals.get(item.user_id as string);
        if (m) item.mutual_connections = m;
      }
    }
    res.json(paginatedResponse(items, count ?? 0, query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: `Failed to fetch ${direction}` });
  }
}

followsRouter.get('/:userId/followers', optionalAuth, validateQuery(listQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  await listFollowProfiles(sb, req, res, 'followers');
});

followsRouter.get('/:userId/following', optionalAuth, validateQuery(listQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  await listFollowProfiles(sb, req, res, 'following');
});

// ---------------------------------------------------------------------------
// GET /api/students/:userId/follow-status — auth
// ---------------------------------------------------------------------------
followsRouter.get('/:userId/follow-status', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const targetId = parseUserId(req, res);
  if (!targetId) return;
  const me = req.user!.id;
  try {
    const [amFollowing, followersRes, followingRes] = await Promise.all([
      followExists(sb, me, targetId),
      sb.from('student_follows').select('id', { count: 'exact', head: true }).eq('following_id', targetId),
      sb.from('student_follows').select('id', { count: 'exact', head: true }).eq('follower_id', targetId),
    ]);
    if (followersRes.error) throw followersRes.error;
    if (followingRes.error) throw followingRes.error;
    res.json({
      following: Boolean(amFollowing),
      followers_count: followersRes.count ?? 0,
      following_count: followingRes.count ?? 0,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch follow status' });
  }
});
