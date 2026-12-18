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
import { getCollegeNames, getProfilesByUserIds, isPublicCollege, publicProfileFor } from '../lib/networking';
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
  sort: z.enum(['latest', 'trending']).default('latest'),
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
  if (error) throw error;
  for (const row of ((data ?? []) as unknown as Row[])) {
    const key = row[keyCol] as string;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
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
    let total = 0;
    {
      let countQb = sb.from('community_posts').select('id', { count: 'exact', head: true });
      if (query.college_id) countQb = countQb.eq('college_id', query.college_id);
      if (query.course_tag) countQb = countQb.eq('course_tag', query.course_tag);
      if (query.post_type) countQb = countQb.eq('post_type', query.post_type);
      const { count, error } = await countQb;
      if (error) throw error;
      total = count ?? 0;
    }
    if (total === 0) {
      res.json(paginatedResponse([], 0, query.page, query.limit));
      return;
    }

    let pageRows: Row[];
    if (query.sort === 'latest') {
      let qb = sb.from('community_posts').select('*');
      if (query.college_id) qb = qb.eq('college_id', query.college_id);
      if (query.course_tag) qb = qb.eq('course_tag', query.course_tag);
      if (query.post_type) qb = qb.eq('post_type', query.post_type);
      const { from, to } = paginationRange(query.page, query.limit);
      const { data, error } = await qb.order('created_at', { ascending: false }).range(from, to);
      if (error) throw error;
      pageRows = (data ?? []) as Row[];
    } else {
      // Trending: score = like_count + comment_count. Fetch the newest
      // 1000 matching posts, score them, then paginate in memory.
      let qb = sb.from('community_posts').select('*');
      if (query.college_id) qb = qb.eq('college_id', query.college_id);
      if (query.course_tag) qb = qb.eq('course_tag', query.course_tag);
      if (query.post_type) qb = qb.eq('post_type', query.post_type);
      const { data, error } = await qb.order('created_at', { ascending: false }).limit(1000);
      if (error) throw error;
      const all = (data ?? []) as Row[];
      const allIds = all.map((r) => r.id as string);
      const [likes, comments] = await Promise.all([
        countsByKey(sb, 'likes', 'post_id', allIds),
        countsByKey(sb, 'comments', 'post_id', allIds),
      ]);
      const scored = all
        .map((r) => ({ row: r, score: (likes.get(r.id as string) ?? 0) + (comments.get(r.id as string) ?? 0) }))
        .sort((a, b) => b.score - a.score || String(b.row.created_at).localeCompare(String(a.row.created_at)));
      const { from, to } = paginationRange(query.page, query.limit);
      pageRows = scored.slice(from, to + 1).map((s) => s.row);
    }

    const pageIds = pageRows.map((r) => r.id as string);
    const [likeCounts, commentCounts] = await Promise.all([
      countsByKey(sb, 'likes', 'post_id', pageIds),
      countsByKey(sb, 'comments', 'post_id', pageIds),
    ]);
    const authorIds = [...new Set(pageRows.map((r) => r.author_id as string))];
    const profiles = await getProfilesByUserIds(sb, authorIds);
    const collegeNames = await getCollegeNames(sb, [
      ...[...profiles.values()].flatMap((p) => [p.student?.college_id as string, p.alumni?.college_id as string]),
      ...pageRows.map((r) => r.college_id as string),
    ]);
    let likedSet = new Set<string>();
    let bookmarkedSet = new Set<string>();
    if (me) {
      const [likedRes, bookmarkedRes] = await Promise.all([
        sb.from('likes').select('post_id').eq('user_id', me).in('post_id', pageIds),
        sb.from('post_bookmarks').select('post_id').eq('user_id', me).in('post_id', pageIds),
      ]);
      if (likedRes.error) throw likedRes.error;
      if (bookmarkedRes.error) throw bookmarkedRes.error;
      likedSet = new Set(((likedRes.data ?? []) as Row[]).map((r) => r.post_id as string));
      bookmarkedSet = new Set(((bookmarkedRes.data ?? []) as Row[]).map((r) => r.post_id as string));
    }
    const data = pageRows.map((row) =>
      mapPostWithMeta(
        // A post tied to a since-unpublished college keeps its body
        // (user content) but loses the college reference publicly.
        row.college_id && !collegeNames.has(row.college_id as string)
          ? { ...row, college_id: null }
          : row,
        publicProfileFor(row.author_id as string, profiles.get(row.author_id as string), collegeNames),
        likeCounts.get(row.id as string) ?? 0,
        commentCounts.get(row.id as string) ?? 0,
        me ? likedSet.has(row.id as string) : undefined,
        me ? bookmarkedSet.has(row.id as string) : undefined,
      ),
    );
    res.json(paginatedResponse(data, total, query.page, query.limit));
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
    const { data, error } = await sb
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
    const post = await loadPost(sb, postId);
    if (!post) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    const { error } = await sb.from('likes').insert({ post_id: postId, user_id: req.user!.id });
    if (error) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'Post already liked' });
        return;
      }
      throw error;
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
    const post = await loadPost(sb, postId);
    if (!post) {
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
    const post = await loadPost(sb, postId);
    if (!post) {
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
    const post = await loadPost(sb, postId);
    if (!post) {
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
      const post = await loadPost(sb, postId);
      if (!post) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
      const { data, error } = await sb
        .from('comments')
        .select('*')
        .eq('post_id', postId)
        .order('created_at', { ascending: true });
      if (error) throw error;
      const all = (data ?? []) as Row[];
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
      const post = await loadPost(sb, postId);
      if (!post) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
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
      const post = await loadPost(sb, postId);
      if (!post) {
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
      const post = await loadPost(sb, body.target_id);
      if (!post) {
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
