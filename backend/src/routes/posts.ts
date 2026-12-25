/**
 * Community feed.
 *   postsRouter (mounted at /api/posts):
 *     GET /api/posts — public feed (latest | trending).
 *     POST /api/posts, DELETE /api/posts/:id,
 *     POST|DELETE /api/posts/:id/like, POST|DELETE /api/posts/:id/bookmark,
 *     GET|POST /api/posts/:id/comments, POST /api/posts/:id/report.
 *   reportsRouter (mounted at /api/reports):
 *     POST /api/reports — general moderation report (post | user |
 *       comment | student_connect_mentor | message | conversation).
 *
 * The reports router lives in this file because reporting is part of the
 * feed's moderation surface; app.ts mounts it separately at /api/reports
 * so the URL stays RESTful.
 *
 * Trending score is deliberately simple: like_count + comment_count.
 * liked_by_me / bookmarked_by_me appear only when a valid Bearer token
 * is supplied (optionalAuth); without one the feed is fully public.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { optionalAuth, requireAuth, type AuthedRequest } from '../lib/auth';
import { mapCommentWithAuthor, mapPostWithMeta } from '../lib/mappers';
import {
  getAcceptedConnectionIds,
  getBlockedUserIds,
  getCollegeNames,
  getProfilesByUserIds,
  isMissingRelationError,
  isPublicCollege,
  publicProfileFor,
} from '../lib/networking';
import { notify } from '../lib/notifications';
import {
  b,
  dbErrorStatus,
  httpUrlSchema,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const postsRouter = Router();
export const reportsRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const listQuerySchema = z.object({
  college_id: uuidSchema.optional(),
  course_tag: z.string().trim().max(100).optional(),
  post_type: z.enum(['discussion', 'project', 'question', 'announcement']).optional(),
  author_id: uuidSchema.optional(),
  // network = my connections + people I follow first, then everyone else
  // (LinkedIn-style feed ordering); latest/trending as before.
  sort: z.enum(['latest', 'trending', 'network']).default('latest'),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

/** Count rows per key (e.g. likes per post) for a set of ids. */
async function countsByKey(
  sb: Sb,
  table: string,
  keyCol: string,
  ids: string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (ids.length === 0) return counts;
  const { data, error } = await sb.from(table).select(keyCol).in(keyCol, ids);
  if (error) {
    // Pre-026 databases have no shared_post_id column yet: share counts
    // are honestly zero until the migration runs, feed must not break.
    if (isMissingRelationError(error)) return counts;
    throw error;
  }
  for (const row of ((data ?? []) as unknown as Row[])) {
    const key = row[keyCol] as string;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}


// ---------------------------------------------------------------------------
// Visibility / block context (026)
// ---------------------------------------------------------------------------
interface ViewerContext {
  acceptedIds: Set<string>;
  followingIds: Set<string>;
  blockedIds: Set<string>;
}

async function viewerContext(sb: Sb, me: string | undefined): Promise<ViewerContext> {
  if (!me) return { acceptedIds: new Set(), followingIds: new Set(), blockedIds: new Set() };
  const [acceptedIds, blockedIds, followsRes] = await Promise.all([
    getAcceptedConnectionIds(sb, me),
    getBlockedUserIds(sb, me),
    sb.from('student_follows').select('following_id').eq('follower_id', me).limit(5000),
  ]);
  if (followsRes.error) throw followsRes.error;
  return {
    acceptedIds,
    blockedIds,
    followingIds: new Set(((followsRes.data ?? []) as Row[]).map((r) => r.following_id as string)),
  };
}

/** Public posts for everyone; connections posts for author + their accepted
 * connections; a blocked author's posts are hidden from the pair. */
function canViewPost(post: Row, me: string | undefined, ctx: ViewerContext): boolean {
  const authorId = post.author_id as string;
  if (me && authorId === me) return true;
  if (me && ctx.blockedIds.has(authorId)) return false;
  if (post.visibility !== 'connections') return true;
  return Boolean(me) && ctx.acceptedIds.has(authorId);
}

async function loadVisiblePost(
  sb: Sb,
  postId: string,
  me: string | undefined,
): Promise<{ post: Row; ctx: ViewerContext } | null> {
  const post = await loadPost(sb, postId);
  if (!post) return null;
  const ctx = await viewerContext(sb, me);
  return canViewPost(post, me, ctx) ? { post, ctx } : null;
}

async function myDisplayName(sb: Sb, userId: string): Promise<string> {
  const { data } = await sb.from('student_profiles').select('full_name').eq('user_id', userId).maybeSingle();
  const name = (data as Row | null)?.full_name;
  return typeof name === 'string' && name.trim() ? name.trim() : 'A College360 member';
}

/** Attach author, real like/comment/share counts, my flags and the embedded
 * original for reposts to a page of post rows. */
async function decoratePosts(sb: Sb, pageRows: Row[], me: string | undefined): Promise<Row[]> {
  const pageIds = pageRows.map((r) => r.id as string);
  const sharedIds = [...new Set(pageRows.map((r) => r.shared_post_id as string).filter(Boolean))];
  const allIds = [...new Set([...pageIds, ...sharedIds])];
  let sharedRows: Row[] = [];
  if (sharedIds.length > 0) {
    const { data, error } = await sb.from('community_posts').select('*').in('id', sharedIds);
    if (error) throw error;
    sharedRows = (data ?? []) as Row[];
  }
  const [likeCounts, commentCounts, shareCounts] = await Promise.all([
    countsByKey(sb, 'likes', 'post_id', allIds),
    countsByKey(sb, 'comments', 'post_id', allIds),
    countsByKey(sb, 'community_posts', 'shared_post_id', allIds),
  ]);
  const authorIds = [
    ...new Set([...pageRows, ...sharedRows].map((r) => r.author_id as string)),
  ];
  const profiles = await getProfilesByUserIds(sb, authorIds);
  const collegeNames = await getCollegeNames(sb, [
    ...[...profiles.values()].flatMap((pp) => [
      pp.student?.college_id as string,
      pp.student?.target_college_id as string,
      pp.alumni?.college_id as string,
    ]),
    ...[...pageRows, ...sharedRows].map((r) => r.college_id as string),
  ]);
  let likedSet = new Set<string>();
  let bookmarkedSet = new Set<string>();
  let sharedByMeRoots = new Set<string>();
  if (me) {
    const [likedRes, bookmarkedRes, mySharesRes] = await Promise.all([
      sb.from('likes').select('post_id').eq('user_id', me).in('post_id', pageIds),
      sb.from('post_bookmarks').select('post_id').eq('user_id', me).in('post_id', pageIds),
      sb.from('community_posts').select('shared_post_id').eq('author_id', me).in('shared_post_id', allIds),
    ]);
    if (likedRes.error) throw likedRes.error;
    if (bookmarkedRes.error) throw bookmarkedRes.error;
    if (mySharesRes.error && !isMissingRelationError(mySharesRes.error)) throw mySharesRes.error;
    likedSet = new Set(((likedRes.data ?? []) as Row[]).map((r) => r.post_id as string));
    bookmarkedSet = new Set(((bookmarkedRes.data ?? []) as Row[]).map((r) => r.post_id as string));
    sharedByMeRoots = new Set(
      ((mySharesRes.data ?? []) as Row[]).map((r) => r.shared_post_id as string),
    );
  }
  const hideCollege = (row: Row): Row =>
    row.college_id && !collegeNames.has(row.college_id as string) ? { ...row, college_id: null } : row;
  const sharedById = new Map<string, Row>();
  for (const row of sharedRows) {
    sharedById.set(
      row.id as string,
      mapPostWithMeta(
        hideCollege(row),
        publicProfileFor(row.author_id as string, profiles.get(row.author_id as string), collegeNames),
        likeCounts.get(row.id as string) ?? 0,
        commentCounts.get(row.id as string) ?? 0,
        undefined,
        undefined,
        { share_count: shareCounts.get(row.id as string) ?? 0 },
      ),
    );
  }
  return pageRows.map((row) => {
    const rootId = (row.shared_post_id as string | null) ?? (row.id as string);
    return mapPostWithMeta(
      hideCollege(row),
      publicProfileFor(row.author_id as string, profiles.get(row.author_id as string), collegeNames),
      likeCounts.get(row.id as string) ?? 0,
      commentCounts.get(row.id as string) ?? 0,
      me ? likedSet.has(row.id as string) : undefined,
      me ? bookmarkedSet.has(row.id as string) : undefined,
      {
        share_count: shareCounts.get(row.id as string) ?? 0,
        shared_by_me: me ? sharedByMeRoots.has(rootId) : undefined,
        shared_post: row.shared_post_id
          ? (sharedById.get(row.shared_post_id as string) ?? null)
          : null,
      },
    );
  });
}

postsRouter.get('/', optionalAuth, validateQuery(listQuerySchema), async (req: Request, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  const me = (req as AuthedRequest).user?.id;
  try {
    // Approval workflow: filtering by an unpublished college returns
    // an empty feed, never that college's posts.
    if (query.college_id && !(await isPublicCollege(sb, query.college_id))) {
      res.json(paginatedResponse([], 0, query.page, query.limit));
      return;
    }
    // Fetch the newest 1000 matching posts, then apply visibility/block
    // filtering and ordering in memory (same bounded-scan approach the
    // trending sort already used) so totals never count posts the viewer
    // cannot see.
    let qb = sb.from('community_posts').select('*');
    if (query.college_id) qb = qb.eq('college_id', query.college_id);
    if (query.course_tag) qb = qb.eq('course_tag', query.course_tag);
    if (query.post_type) qb = qb.eq('post_type', query.post_type);
    if (query.author_id) qb = qb.eq('author_id', query.author_id);
    const { data, error } = await qb.order('created_at', { ascending: false }).limit(1000);
    if (error) throw error;
    const ctx = await viewerContext(sb, me);
    let visible = ((data ?? []) as Row[]).filter((row) => canViewPost(row, me, ctx));

    if (query.sort === 'trending') {
      const ids = visible.map((r) => r.id as string);
      const [likes, comments, shares] = await Promise.all([
        countsByKey(sb, 'likes', 'post_id', ids),
        countsByKey(sb, 'comments', 'post_id', ids),
        countsByKey(sb, 'community_posts', 'shared_post_id', ids),
      ]);
      visible = visible
        .map((r) => ({
          row: r,
          score:
            (likes.get(r.id as string) ?? 0) +
            (comments.get(r.id as string) ?? 0) +
            (shares.get(r.id as string) ?? 0),
        }))
        .sort((a, b) => b.score - a.score || String(b.row.created_at).localeCompare(String(a.row.created_at)))
        .map((x) => x.row);
    } else if (query.sort === 'network' && me) {
      // Connections + following (and my own posts) first, newest first
      // inside each tier; everyone else after. Logged-out = latest.
      const inNetwork = (r: Row) =>
        r.author_id === me ||
        ctx.acceptedIds.has(r.author_id as string) ||
        ctx.followingIds.has(r.author_id as string);
      visible = [...visible.filter(inNetwork), ...visible.filter((r) => !inNetwork(r))];
    }
    const total = visible.length;
    const { from, to } = paginationRange(query.page, query.limit);
    const pageRows = visible.slice(from, to + 1);
    const decorated = await decoratePosts(sb, pageRows, me);
    res.json(paginatedResponse(decorated, total, query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch posts' });
  }
});

const postBodySchema = z.object({
  body: z.string().trim().min(1).max(5000),
  college_id: uuidSchema.optional().nullable(),
  course_tag: z.string().trim().max(100).optional().nullable(),
  post_type: z.enum(['discussion', 'project', 'question', 'announcement']).optional().default('discussion'),
  media_url: httpUrlSchema.optional().nullable(),
  visibility: z.enum(['public', 'connections']).optional().default('public'),
});

type PostBody = z.infer<typeof postBodySchema>;

postsRouter.post('/', requireAuth, validateBody(postBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const body = b<PostBody>(req);
  try {
    // Approval workflow: posts can only be tagged to a published
    // college (unpublished = 404, as if missing).
    if (body.college_id && !(await isPublicCollege(sb, body.college_id))) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    let insertRes = await sb
      .from('community_posts')
      .insert({
        author_id: req.user!.id,
        college_id: body.college_id ?? null,
        course_tag: body.course_tag ?? null,
        post_type: body.post_type,
        body: body.body,
        media_url: body.media_url ?? null,
        visibility: body.visibility,
      })
      .select()
      .single();
    if (insertRes.error && isMissingRelationError(insertRes.error)) {
      if (body.visibility === 'connections') {
        res.status(503).json({
          error: 'Connections-only posts are not available yet — migration 026 has not been run.',
        });
        return;
      }
      insertRes = await sb
        .from('community_posts')
        .insert({
          author_id: req.user!.id,
          college_id: body.college_id ?? null,
          course_tag: body.course_tag ?? null,
          post_type: body.post_type,
          body: body.body,
          media_url: body.media_url ?? null,
        })
        .select()
        .single();
    }
    const { data, error } = insertRes;
    if (error) throw error;
    const row = data as Row;
    const profiles = await getProfilesByUserIds(sb, [req.user!.id]);
    const collegeNames = await getCollegeNames(sb, [
      (profiles.get(req.user!.id)?.student?.college_id as string) ?? '',
      (profiles.get(req.user!.id)?.alumni?.college_id as string) ?? '',
    ]);
    res
      .status(201)
      .json(
        mapPostWithMeta(
          row,
          publicProfileFor(req.user!.id, profiles.get(req.user!.id), collegeNames),
          0,
          0,
          false,
          false,
          { share_count: 0, shared_by_me: false, shared_post: null },
        ),
      );
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to create post' });
  }
});

async function loadPost(sb: Sb, postId: string): Promise<Row | null> {
  const { data, error } = await sb.from('community_posts').select('*').eq('id', postId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

function parseId(req: Request, res: Response): string | null {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid post id' });
    return null;
  }
  return parsed.data;
}

postsRouter.delete('/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const postId = parseId(req, res);
  if (!postId) return;
  try {
    const post = await loadPost(sb, postId);
    if (!post) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    if (post.author_id !== req.user!.id) {
      res.status(403).json({ error: 'Only the author can delete this post' });
      return;
    }
    const { error } = await sb.from('community_posts').delete().eq('id', postId);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to delete post' });
  }
});

async function likeCountFor(sb: Sb, postId: string): Promise<number> {
  const { data, error } = await sb.from('likes').select('id').eq('post_id', postId);
  if (error) throw error;
  return (data ?? []).length;
}

postsRouter.post('/:id/like', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const postId = parseId(req, res);
  if (!postId) return;
  try {
    const visible = await loadVisiblePost(sb, postId, req.user!.id);
    if (!visible) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    const post = visible.post;
    const { error } = await sb.from('likes').insert({ post_id: postId, user_id: req.user!.id });
    if (error) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'Post already liked' });
        return;
      }
      throw error;
    }
    if (post.author_id !== req.user!.id) {
      const name = await myDisplayName(sb, req.user!.id);
      await notify(sb, post.author_id as string, {
        type: 'post_like',
        title: 'Someone liked your post',
        body: `${name} liked your post.`,
        link: `/community#post-${postId}`,
        metadata: { post_id: postId, from_user_id: req.user!.id },
      });
    }
    res.status(201).json({ ok: true, like_count: await likeCountFor(sb, postId) });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to like post' });
  }
});

postsRouter.delete('/:id/like', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const postId = parseId(req, res);
  if (!postId) return;
  try {
    const visible = await loadVisiblePost(sb, postId, req.user!.id);
    if (!visible) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    const { data, error } = await sb
      .from('likes')
      .delete()
      .eq('post_id', postId)
      .eq('user_id', req.user!.id)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
      res.status(404).json({ error: 'Like not found' });
      return;
    }
    res.json({ ok: true, like_count: await likeCountFor(sb, postId) });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to unlike post' });
  }
});

postsRouter.post('/:id/bookmark', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const postId = parseId(req, res);
  if (!postId) return;
  try {
    const visible = await loadVisiblePost(sb, postId, req.user!.id);
    if (!visible) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    const { error } = await sb.from('post_bookmarks').insert({ post_id: postId, user_id: req.user!.id });
    if (error) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'Post already bookmarked' });
        return;
      }
      throw error;
    }
    res.status(201).json({ ok: true, bookmarked: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to bookmark post' });
  }
});

postsRouter.delete('/:id/bookmark', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const postId = parseId(req, res);
  if (!postId) return;
  try {
    const visible = await loadVisiblePost(sb, postId, req.user!.id);
    if (!visible) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    const { data, error } = await sb
      .from('post_bookmarks')
      .delete()
      .eq('post_id', postId)
      .eq('user_id', req.user!.id)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
      res.status(404).json({ error: 'Bookmark not found' });
      return;
    }
    res.json({ ok: true, bookmarked: false });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to remove bookmark' });
  }
});

const commentsQuerySchema = z.object({ ...paginationSchema });

type CommentsQuery = z.infer<typeof commentsQuerySchema>;

postsRouter.get(
  '/:id/comments',
  optionalAuth,
  validateQuery(commentsQuerySchema),
  async (req: Request, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const postId = parseId(req, res);
    if (!postId) return;
    const query = q<CommentsQuery>(req);
    try {
      const visible = await loadVisiblePost(sb, postId, (req as AuthedRequest).user?.id);
      if (!visible) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
      const { data, error } = await sb
        .from('comments')
        .select('*')
        .eq('post_id', postId)
        .order('created_at', { ascending: true });
      if (error) throw error;
      const me = (req as AuthedRequest).user?.id;
      const all = ((data ?? []) as Row[]).filter(
        (c) => !me || c.author_id === me || !visible.ctx.blockedIds.has(c.author_id as string),
      );
      const topLevel = all.filter((c) => !c.parent_comment_id);
      const repliesByParent = new Map<string, Row[]>();
      for (const c of all.filter((c) => c.parent_comment_id)) {
        const list = repliesByParent.get(c.parent_comment_id as string) ?? [];
        list.push(c);
        repliesByParent.set(c.parent_comment_id as string, list);
      }
      const authorIds = [...new Set(all.map((c) => c.author_id as string))];
      const profiles = await getProfilesByUserIds(sb, authorIds);
      const collegeNames = await getCollegeNames(
        sb,
        [...profiles.values()].flatMap((p) => [p.student?.college_id as string, p.alumni?.college_id as string]),
      );
      const mapOne = (c: Row): Row =>
        mapCommentWithAuthor(
          c,
          publicProfileFor(c.author_id as string, profiles.get(c.author_id as string), collegeNames),
          (repliesByParent.get(c.id as string) ?? []).map(mapOne),
        );
      const { from, to } = paginationRange(query.page, query.limit);
      const page = topLevel.slice(from, to + 1).map(mapOne);
      res.json(paginatedResponse(page, topLevel.length, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch comments' });
    }
  },
);

const commentBodySchema = z.object({
  body: z.string().trim().min(1).max(2000),
  parent_comment_id: uuidSchema.optional().nullable(),
});

type CommentBody = z.infer<typeof commentBodySchema>;

postsRouter.post(
  '/:id/comments',
  requireAuth,
  validateBody(commentBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const postId = parseId(req, res);
    if (!postId) return;
    const body = b<CommentBody>(req);
    try {
      const visible = await loadVisiblePost(sb, postId, req.user!.id);
      if (!visible) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
      const post = visible.post;
      let parentAuthorId: string | null = null;
      if (body.parent_comment_id) {
        const { data: parent, error: parentError } = await sb
          .from('comments')
          .select('*')
          .eq('id', body.parent_comment_id)
          .maybeSingle();
        if (parentError) throw parentError;
        if (!parent) {
          res.status(404).json({ error: 'Parent comment not found' });
          return;
        }
        if ((parent as Row).post_id !== postId) {
          res.status(400).json({ error: 'Parent comment belongs to a different post' });
          return;
        }
        parentAuthorId = (parent as Row).author_id as string;
      }
      const { data, error } = await sb
        .from('comments')
        .insert({
          post_id: postId,
          author_id: req.user!.id,
          parent_comment_id: body.parent_comment_id ?? null,
          body: body.body,
        })
        .select()
        .single();
      if (error) throw error;
      const row = data as Row;
      {
        const name = await myDisplayName(sb, req.user!.id);
        const recipients = new Set<string>();
        if (post.author_id !== req.user!.id) recipients.add(post.author_id as string);
        if (parentAuthorId && parentAuthorId !== req.user!.id) recipients.add(parentAuthorId);
        for (const recipient of recipients) {
          await notify(sb, recipient, {
            type: 'post_comment',
            title: parentAuthorId && recipient === parentAuthorId ? 'New reply to your comment' : 'New comment on your post',
            body: `${name}: “${body.body.slice(0, 120)}”`,
            link: `/community#post-${postId}`,
            metadata: { post_id: postId, comment_id: row.id, from_user_id: req.user!.id },
          });
        }
      }
      const profiles = await getProfilesByUserIds(sb, [req.user!.id]);
      const collegeNames = await getCollegeNames(sb, [
        (profiles.get(req.user!.id)?.student?.college_id as string) ?? '',
        (profiles.get(req.user!.id)?.alumni?.college_id as string) ?? '',
      ]);
      res
        .status(201)
        .json(
          mapCommentWithAuthor(
            row,
            publicProfileFor(req.user!.id, profiles.get(req.user!.id), collegeNames),
            [],
          ),
        );
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to add comment' });
    }
  },
);


// ---------------------------------------------------------------------------
// Repost / share (026): a repost is a new post row pointing at the root
// original, with an optional comment. Visibility can never widen: reposting
// a connections-only post stays connections-only.
// ---------------------------------------------------------------------------
const shareBodySchema = z.object({
  body: z.string().trim().max(5000).optional().nullable(),
  visibility: z.enum(['public', 'connections']).optional().default('public'),
});

postsRouter.post(
  '/:id/share',
  requireAuth,
  validateBody(shareBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const postId = parseId(req, res);
    if (!postId) return;
    const body = b<{ body?: string | null; visibility: 'public' | 'connections' }>(req);
    const me = req.user!.id;
    try {
      const visible = await loadVisiblePost(sb, postId, me);
      if (!visible) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
      const rootId = (visible.post.shared_post_id as string | null) ?? postId;
      const root = rootId === postId ? visible.post : await loadPost(sb, rootId);
      if (!root) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
      const { data: existingShares, error: existingErr } = await sb
        .from('community_posts')
        .select('id')
        .eq('author_id', me)
        .eq('shared_post_id', rootId);
      if (existingErr) {
        if (isMissingRelationError(existingErr)) {
          res.status(503).json({ error: 'Reposting is not available yet — migration 026 has not been run.' });
          return;
        }
        throw existingErr;
      }
      if ((existingShares ?? []).length > 0) {
        res.status(409).json({ error: 'You have already reposted this post' });
        return;
      }
      const visibility =
        root.visibility === 'connections' ? 'connections' : body.visibility;
      const { data, error } = await sb
        .from('community_posts')
        .insert({
          author_id: me,
          college_id: null,
          course_tag: null,
          post_type: 'discussion',
          body: body.body?.trim() ?? '',
          media_url: null,
          visibility,
          shared_post_id: rootId,
        })
        .select()
        .single();
      if (error) {
        if (isMissingRelationError(error)) {
          res.status(503).json({ error: 'Reposting is not available yet — migration 026 has not been run.' });
          return;
        }
        throw error;
      }
      const row = data as Row;
      if (root.author_id !== me) {
        const name = await myDisplayName(sb, me);
        await notify(sb, root.author_id as string, {
          type: 'post_share',
          title: 'Your post was reposted',
          body: `${name} reposted your post.`,
          link: `/community#post-${row.id as string}`,
          metadata: { post_id: rootId, repost_id: row.id, from_user_id: me },
        });
      }
      const [decorated] = await decoratePosts(sb, [row], me);
      const shareCount = (await countsByKey(sb, 'community_posts', 'shared_post_id', [rootId])).get(rootId) ?? 0;
      res.status(201).json({ ...decorated, share_count: shareCount, shared_by_me: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to repost' });
    }
  },
);

postsRouter.delete('/:id/share', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const postId = parseId(req, res);
  if (!postId) return;
  const me = req.user!.id;
  try {
    const post = await loadPost(sb, postId);
    const rootId = post ? ((post.shared_post_id as string | null) ?? postId) : postId;
    const { data, error } = await sb
      .from('community_posts')
      .delete()
      .eq('author_id', me)
      .eq('shared_post_id', rootId)
      .select('id');
    if (error) {
      if (isMissingRelationError(error)) {
        res.status(503).json({ error: 'Reposting is not available yet — migration 026 has not been run.' });
        return;
      }
      throw error;
    }
    if (!data || data.length === 0) {
      res.status(404).json({ error: 'Repost not found' });
      return;
    }
    const shareCount = (await countsByKey(sb, 'community_posts', 'shared_post_id', [rootId])).get(rootId) ?? 0;
    res.json({ ok: true, share_count: shareCount, shared_by_me: false });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to remove repost' });
  }
});

const reportBodySchema = z.object({ reason: z.string().trim().min(1).max(1000) });

postsRouter.post(
  '/:id/report',
  requireAuth,
  validateBody(reportBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const postId = parseId(req, res);
    if (!postId) return;
    const { reason } = b<{ reason: string }>(req);
    try {
      const visible = await loadVisiblePost(sb, postId, req.user!.id);
      if (!visible) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
      const { error } = await sb
        .from('reports')
        .insert({ reporter_id: req.user!.id, target_type: 'post', target_id: postId, reason });
      if (error) throw error;
      res.status(201).json({ ok: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to report post' });
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/reports — general moderation report (mounted at /api/reports)
// ---------------------------------------------------------------------------

const generalReportBodySchema = z.object({
  target_type: z.enum([
    'post',
    'user',
    'comment',
    'student_connect_mentor',
    'message',
    'conversation',
  ]),
  target_id: uuidSchema,
  reason: z.string().trim().min(1).max(1000),
});

type GeneralReportBody = z.infer<typeof generalReportBodySchema>;

reportsRouter.post('/', requireAuth, validateBody(generalReportBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const body = b<GeneralReportBody>(req);
  try {
    if (body.target_type === 'post') {
      const visible = await loadVisiblePost(sb, body.target_id, req.user!.id);
      if (!visible) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
    } else if (body.target_type === 'comment') {
      const { data, error } = await sb.from('comments').select('id').eq('id', body.target_id).maybeSingle();
      if (error) throw error;
      if (!data) {
        res.status(404).json({ error: 'Comment not found' });
        return;
      }
    } else if (body.target_type === 'student_connect_mentor') {
      // Verified Student Connect (017): the mentor record must exist.
      // Any verification status can be reported (abuse can happen during
      // onboarding); the id is an unguessable uuid known only to the
      // owner/admin/public listing, so existence is not a leak.
      const { data, error } = await sb
        .from('student_connect_mentors')
        .select('id, user_id')
        .eq('id', body.target_id)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        res.status(404).json({ error: 'Mentor not found' });
        return;
      }
      if ((data as Row).user_id === req.user!.id) {
        res.status(400).json({ error: 'You cannot report yourself' });
        return;
      }
    } else if (body.target_type === 'message' || body.target_type === 'conversation') {
      // Only a participant may report a message/conversation; anyone
      // else gets the same 404 as a missing id (no existence leak).
      let conversationId = body.target_id;
      if (body.target_type === 'message') {
        const { data, error } = await sb
          .from('messages')
          .select('id, conversation_id, sender_id')
          .eq('id', body.target_id)
          .maybeSingle();
        if (error) throw error;
        if (!data) {
          res.status(404).json({ error: 'Message not found' });
          return;
        }
        if ((data as Row).sender_id === req.user!.id) {
          res.status(400).json({ error: 'You cannot report your own message' });
          return;
        }
        conversationId = (data as Row).conversation_id as string;
      }
      const { data: participant, error: participantError } = await sb
        .from('conversation_participants')
        .select('id')
        .eq('conversation_id', conversationId)
        .eq('user_id', req.user!.id)
        .maybeSingle();
      if (participantError) throw participantError;
      if (!participant) {
        res.status(404).json({
          error: body.target_type === 'message' ? 'Message not found' : 'Conversation not found',
        });
        return;
      }
    } else {
      const [studentRes, alumniRes] = await Promise.all([
        sb.from('student_profiles').select('user_id').eq('user_id', body.target_id).maybeSingle(),
        sb.from('alumni_profiles').select('user_id').eq('user_id', body.target_id).maybeSingle(),
      ]);
      if (studentRes.error) throw studentRes.error;
      if (alumniRes.error) throw alumniRes.error;
      if (!studentRes.data && !alumniRes.data) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
    }
    const { error } = await sb.from('reports').insert({
      reporter_id: req.user!.id,
      target_type: body.target_type,
      target_id: body.target_id,
      reason: body.reason,
    });
    if (error) throw error;
    res.status(201).json({ ok: true });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to create report' });
  }
});
