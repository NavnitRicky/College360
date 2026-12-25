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
 *
 * Chat media (021): POST /:id/media/upload-url issues a signed upload URL
 * into the private `chat-media` bucket (path
 * `<conversation_id>/<sender_id>/<uuid>-<file>`); the client uploads
 * directly to storage, then POSTs the message with { media: {...} } and
 * an optional caption in `body` (body is NULL for media-only messages).
 * Media bytes never pass through this API and are never public: reads
 * hand participants a short-lived signed download URL (`media_url`),
 * also available on demand from GET /:id/messages/:messageId/media-url.
 * Non-participants get 404 everywhere, exactly like text messages.
 *
 * Typing roles: the list response carries `my_role` / `other_role`
 * ('mentor' | 'aspiring_student' | null) derived from the actual
 * Student Connect linkage (free request / premium consultation), never
 * from the other participant's profile member_type — a mentor is also a
 * current student, so member_type mislabels them in the typing line.
 * Direct conversations (and unresolvable linkage) get null.
 */
import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { notify } from '../lib/notifications';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { findConnectionBetween, getCollegeNames, getProfilesByUserIds, isBlockedBetween, publicProfileFor } from '../lib/networking';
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

// ---------------------------------------------------------------------------
// Chat media (021) — shared validation for upload-url + message send.
// The server never trusts the client's media_type/size/duration: the type
// is derived from the mime type, the extension must agree with the mime,
// and size/duration are re-checked against these caps on both calls
// (and, on send, against the stored object's metadata when available).
// ---------------------------------------------------------------------------

export const CHAT_MEDIA_BUCKET = 'chat-media';
export const CHAT_MEDIA_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const CHAT_MEDIA_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const CHAT_MEDIA_VIDEO_MAX_DURATION_SECONDS = 120;
const CHAT_MEDIA_SIGNED_URL_SECONDS = 3600;

export type ChatMediaType = 'image' | 'video';

const CHAT_MEDIA_MIME: Record<string, { media_type: ChatMediaType; extensions: string[]; max_bytes: number }> = {
  'image/jpeg': { media_type: 'image', extensions: ['jpg', 'jpeg'], max_bytes: CHAT_MEDIA_IMAGE_MAX_BYTES },
  'image/png': { media_type: 'image', extensions: ['png'], max_bytes: CHAT_MEDIA_IMAGE_MAX_BYTES },
  'image/webp': { media_type: 'image', extensions: ['webp'], max_bytes: CHAT_MEDIA_IMAGE_MAX_BYTES },
  'video/mp4': { media_type: 'video', extensions: ['mp4'], max_bytes: CHAT_MEDIA_VIDEO_MAX_BYTES },
  'video/webm': { media_type: 'video', extensions: ['webm'], max_bytes: CHAT_MEDIA_VIDEO_MAX_BYTES },
};

export function normalizeChatMediaMime(mime: string | null | undefined): string {
  const m = (mime ?? '').trim().toLowerCase();
  return m === 'image/jpg' ? 'image/jpeg' : m;
}

export type ChatMediaValidation =
  | { ok: true; media_type: ChatMediaType; mime_type: string; max_bytes: number }
  | { ok: false; error: string };

/**
 * Validate one chat-media descriptor. `name_for_extension` is the file
 * name (upload-url) or storage path (message send); its extension must
 * match the declared mime type so a renamed executable/other format
 * cannot ride in under an image/video mime.
 */
export function validateChatMedia(input: {
  name_for_extension: string;
  mime_type: string | null | undefined;
  size_bytes: number | null | undefined;
  duration_seconds?: number | null;
  declared_media_type?: string | null;
}): ChatMediaValidation {
  const mime = normalizeChatMediaMime(input.mime_type);
  const spec = CHAT_MEDIA_MIME[mime];
  if (!spec) {
    return { ok: false, error: 'Only JPG, PNG or WebP images and MP4 or WebM videos are accepted' };
  }
  if (input.declared_media_type && input.declared_media_type !== spec.media_type) {
    return { ok: false, error: 'media_type does not match the file type' };
  }
  const base = input.name_for_extension.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  if (!spec.extensions.includes(ext)) {
    return { ok: false, error: 'File extension does not match the file type' };
  }
  if (
    input.size_bytes === null ||
    input.size_bytes === undefined ||
    !Number.isInteger(input.size_bytes) ||
    input.size_bytes <= 0
  ) {
    return { ok: false, error: 'A valid file size is required' };
  }
  if (input.size_bytes > spec.max_bytes) {
    return {
      ok: false,
      error:
        spec.media_type === 'image' ? 'Images must be 10 MB or smaller' : 'Videos must be 50 MB or smaller',
    };
  }
  if (input.duration_seconds !== null && input.duration_seconds !== undefined) {
    if (!Number.isFinite(input.duration_seconds) || input.duration_seconds < 0) {
      return { ok: false, error: 'Invalid video duration' };
    }
    if (spec.media_type === 'video' && input.duration_seconds > CHAT_MEDIA_VIDEO_MAX_DURATION_SECONDS) {
      return { ok: false, error: 'Videos must be 2 minutes or shorter' };
    }
  }
  return { ok: true, media_type: spec.media_type, mime_type: mime, max_bytes: spec.max_bytes };
}

interface ChatMediaBucket {
  createSignedUploadUrl?: (
    path: string,
    expiresIn?: number,
  ) => Promise<{ data: { signedUrl: string; token: string; path: string } | null; error: unknown }>;
  createSignedUrl?: (
    path: string,
    expiresIn: number,
  ) => Promise<{ data: { signedUrl: string } | null; error: unknown }>;
  list?: (
    folder: string,
    options?: { limit?: number; search?: string },
  ) => Promise<{
    data: Array<{ name: string; metadata?: Record<string, unknown> | null }> | null;
    error: unknown;
  }>;
}

/** The private chat-media bucket, or null when storage is unavailable. */
function getChatMediaBucket(sb: Sb): ChatMediaBucket | null {
  const storage = (sb as unknown as { storage?: { from: (b: string) => ChatMediaBucket } }).storage;
  if (!storage || typeof storage.from !== 'function') return null;
  try {
    return storage.from(CHAT_MEDIA_BUCKET);
  } catch {
    return null;
  }
}

const CHAT_MEDIA_NOT_READY = 'Chat media storage is not available yet. Please try again later.';

/** Short-lived signed download URL for one media object, or null. */
async function signedMediaUrl(bucket: ChatMediaBucket | null, path: string): Promise<string | null> {
  if (!bucket?.createSignedUrl) return null;
  try {
    const { data, error } = await bucket.createSignedUrl(path, CHAT_MEDIA_SIGNED_URL_SECONDS);
    if (error || !data?.signedUrl) return null;
    return data.signedUrl;
  } catch {
    return null;
  }
}

/**
 * Attach `media_url` (signed, 1h) to media messages. Only ever call this
 * after the participant check — the signed URL is a bearer capability
 * for that one object. Text messages are returned untouched; when
 * storage is unavailable media_url is null and the client can retry via
 * the media-url endpoint.
 */
async function withMediaUrls(sb: Sb, rows: Row[]): Promise<Row[]> {
  if (!rows.some((r) => typeof r.media_path === 'string' && r.media_path)) return rows;
  const bucket = getChatMediaBucket(sb);
  return Promise.all(
    rows.map(async (row) => {
      const path = typeof row.media_path === 'string' ? row.media_path : null;
      if (!path) return row;
      return { ...row, media_url: await signedMediaUrl(bucket, path) };
    }),
  );
}

// ---------------------------------------------------------------------------
// Typing roles — derived from the Student Connect linkage, batched.
// ---------------------------------------------------------------------------

export type ConversationRole = 'mentor' | 'aspiring_student' | null;

interface ConversationRoles {
  my_role: ConversationRole;
  other_role: ConversationRole;
}

/**
 * Resolve my/other role per conversation from the free-request /
 * premium-consultation rows the conversation is linked to (falling back
 * to the request/consultation's own conversation_id). Any failure —
 * pre-017/018 database, missing table/column, dangling link — resolves
 * to null roles rather than failing the whole list: the typing line is
 * decoration, the conversation list is not.
 */
async function resolveConversationRoles(
  sb: Sb,
  convs: Row[],
  me: string,
  partsByConv: Map<string, string[]>,
): Promise<Map<string, ConversationRoles>> {
  const roles = new Map<string, ConversationRoles>();
  for (const conv of convs) roles.set(conv.id as string, { my_role: null, other_role: null });

  const free = convs.filter((c) => c.kind === 'student_connect_free');
  const premium = convs.filter((c) => c.kind === 'student_connect_premium');
  if (free.length === 0 && premium.length === 0) return roles;

  // conversation_id -> { aspiring_id, mentor_row_id }
  const linkage = new Map<string, { aspiring_id: string; mentor_row_id: string | null }>();
  const mentorRowIds = new Set<string>();

  if (free.length > 0) {
    try {
      const requestIds = free
        .map((c) => c.student_connect_request_id)
        .filter((v): v is string => typeof v === 'string' && v.length > 0);
      const byId = new Map<string, Row>();
      const byConversation = new Map<string, Row>();
      const collect = (rows: Row[] | null | undefined) => {
        for (const r of rows ?? []) {
          byId.set(r.id as string, r);
          if (typeof r.conversation_id === 'string') byConversation.set(r.conversation_id, r);
        }
      };
      if (requestIds.length > 0) {
        const { data, error } = await sb
          .from('student_connect_requests')
          .select('id, requester_id, mentor_id, conversation_id')
          .in('id', requestIds);
        if (error) throw error;
        collect(data as Row[] | null);
      }
      const unlinked = free.filter((c) => {
        const rid = c.student_connect_request_id;
        return !(typeof rid === 'string' && byId.has(rid));
      });
      if (unlinked.length > 0) {
        const { data, error } = await sb
          .from('student_connect_requests')
          .select('id, requester_id, mentor_id, conversation_id')
          .in(
            'conversation_id',
            unlinked.map((c) => c.id as string),
          );
        if (error) throw error;
        collect(data as Row[] | null);
      }
      for (const conv of free) {
        const rid = conv.student_connect_request_id;
        const request =
          (typeof rid === 'string' ? byId.get(rid) : undefined) ?? byConversation.get(conv.id as string);
        if (!request || typeof request.requester_id !== 'string') continue;
        const mentorRowId = typeof request.mentor_id === 'string' ? request.mentor_id : null;
        if (mentorRowId) mentorRowIds.add(mentorRowId);
        linkage.set(conv.id as string, { aspiring_id: request.requester_id, mentor_row_id: mentorRowId });
      }
    } catch {
      // Pre-017 database or transient failure: free roles stay null.
    }
  }

  if (premium.length > 0) {
    try {
      const consultationIds = premium
        .map((c) => c.student_connect_consultation_id)
        .filter((v): v is string => typeof v === 'string' && v.length > 0);
      const byId = new Map<string, Row>();
      const byConversation = new Map<string, Row>();
      const collect = (rows: Row[] | null | undefined) => {
        for (const r of rows ?? []) {
          byId.set(r.id as string, r);
          if (typeof r.conversation_id === 'string') byConversation.set(r.conversation_id, r);
        }
      };
      if (consultationIds.length > 0) {
        const { data, error } = await sb
          .from('student_connect_consultations')
          .select('id, user_id, mentor_id, conversation_id')
          .in('id', consultationIds);
        if (error) throw error;
        collect(data as Row[] | null);
      }
      const unlinked = premium.filter((c) => {
        const cid = c.student_connect_consultation_id;
        return !(typeof cid === 'string' && byId.has(cid));
      });
      if (unlinked.length > 0) {
        const { data, error } = await sb
          .from('student_connect_consultations')
          .select('id, user_id, mentor_id, conversation_id')
          .in(
            'conversation_id',
            unlinked.map((c) => c.id as string),
          );
        if (error) throw error;
        collect(data as Row[] | null);
      }
      for (const conv of premium) {
        const cid = conv.student_connect_consultation_id;
        const consultation =
          (typeof cid === 'string' ? byId.get(cid) : undefined) ?? byConversation.get(conv.id as string);
        if (!consultation || typeof consultation.user_id !== 'string') continue;
        const mentorRowId = typeof consultation.mentor_id === 'string' ? consultation.mentor_id : null;
        if (mentorRowId) mentorRowIds.add(mentorRowId);
        linkage.set(conv.id as string, { aspiring_id: consultation.user_id, mentor_row_id: mentorRowId });
      }
    } catch {
      // Pre-018 database or transient failure: premium roles stay null.
    }
  }

  // mentor row id -> mentor's user id (one batched lookup).
  const mentorUserByRowId = new Map<string, string>();
  if (mentorRowIds.size > 0) {
    try {
      const { data, error } = await sb
        .from('student_connect_mentors')
        .select('id, user_id')
        .in('id', [...mentorRowIds]);
      if (error) throw error;
      for (const m of (data ?? []) as Row[]) {
        if (typeof m.user_id === 'string') mentorUserByRowId.set(m.id as string, m.user_id);
      }
    } catch {
      // Roles that need the mentor lookup stay null below.
    }
  }

  for (const [convId, link] of linkage) {
    const mentorUserId = link.mentor_row_id ? (mentorUserByRowId.get(link.mentor_row_id) ?? null) : null;
    const roleFor = (userId: string | null): ConversationRole => {
      if (!userId) return null;
      if (mentorUserId && userId === mentorUserId) return 'mentor';
      if (userId === link.aspiring_id) return 'aspiring_student';
      return null;
    };
    const otherId = (partsByConv.get(convId) ?? []).find((id) => id !== me) ?? null;
    roles.set(convId, { my_role: roleFor(me), other_role: roleFor(otherId) });
  }
  return roles;
}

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
    const convRows = (convsRes.data ?? []) as Row[];
    const rolesByConv = await resolveConversationRoles(sb, convRows, me, partsByConv);
    const data = convRows.map((conv) => {
      const participantIds = partsByConv.get(conv.id as string) ?? [];
      const otherId = participantIds.find((id) => id !== me) ?? null;
      const roles = rolesByConv.get(conv.id as string) ?? { my_role: null, other_role: null };
      return {
        ...conv,
        participant_ids: participantIds,
        other_participant: otherId ? publicProfileFor(otherId, profiles.get(otherId), collegeNames) : null,
        // Actual Student Connect roles for the typing line; null for
        // direct chats. last_message is the raw row — a media-only
        // message has body NULL + media_type set, and the client
        // renders the Photo/Video label from that.
        my_role: roles.my_role,
        other_role: roles.other_role,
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
    if ((conn && conn.status === 'blocked') || (await isBlockedBetween(sb, me, user_id))) {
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
      const rows = await withMediaUrls(sb, (data ?? []) as Row[]);
      res.json(paginatedResponse(rows, count ?? 0, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch messages' });
    }
  },
);

/**
 * POST /api/conversations/:id/media/upload-url — signed upload URL for one
 * image/video into the private chat-media bucket. Participant only (404
 * otherwise). The object path is server-chosen
 * (`<conversation_id>/<me>/<uuid>-<safe name>`) so a sender can only ever
 * reference their own uploads in this conversation when sending. Until
 * migration 021 creates the bucket this answers an honest 503.
 */
const mediaUploadUrlBodySchema = z
  .object({
    file_name: z.string().trim().min(1).max(255),
    content_type: z.string().trim().min(1).max(100).optional(),
    mime_type: z.string().trim().min(1).max(100).optional(),
    file_size: z.number().int().positive().optional(),
    size_bytes: z.number().int().positive().optional(),
    duration_seconds: z.number().nonnegative().optional().nullable(),
  })
  .transform((v) => ({
    file_name: v.file_name,
    mime_type: v.content_type ?? v.mime_type ?? '',
    size_bytes: v.file_size ?? v.size_bytes,
    duration_seconds: v.duration_seconds ?? null,
  }));

conversationsRouter.post(
  '/:id/media/upload-url',
  validateBody(mediaUploadUrlBodySchema),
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
    const input = b<z.infer<typeof mediaUploadUrlBodySchema>>(req);
    const me = req.user!.id;
    try {
      const parts = await requireParticipant(sb, parsed.data, me);
      if (!parts) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }
      const validation = validateChatMedia({
        name_for_extension: input.file_name,
        mime_type: input.mime_type,
        size_bytes: input.size_bytes,
        duration_seconds: input.duration_seconds,
      });
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }
      const bucket = getChatMediaBucket(sb);
      if (!bucket?.createSignedUploadUrl) {
        res.status(503).json({ error: CHAT_MEDIA_NOT_READY, code: 'chat_media_not_ready' });
        return;
      }
      const safeName = input.file_name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
      const path = `${parsed.data}/${me}/${randomUUID()}-${safeName}`;
      let signed: { signedUrl: string; token: string; path: string };
      try {
        const { data, error } = await bucket.createSignedUploadUrl(path, CHAT_MEDIA_SIGNED_URL_SECONDS);
        if (error || !data) {
          res.status(503).json({ error: CHAT_MEDIA_NOT_READY, code: 'chat_media_not_ready' });
          return;
        }
        signed = data;
      } catch {
        res.status(503).json({ error: CHAT_MEDIA_NOT_READY, code: 'chat_media_not_ready' });
        return;
      }
      res.json({
        storage_path: signed.path,
        upload_url: signed.signedUrl,
        token: signed.token,
        bucket: CHAT_MEDIA_BUCKET,
        media_type: validation.media_type,
        mime_type: validation.mime_type,
        max_bytes: validation.max_bytes,
        expires_in: CHAT_MEDIA_SIGNED_URL_SECONDS,
      });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to prepare media upload' });
    }
  },
);

/**
 * GET /api/conversations/:id/messages/:messageId/media-url — fresh signed
 * download URL for one media message. Participant only; the message must
 * belong to this conversation and carry media. Everything else is 404
 * (including non-participants — media is never reachable by guessing ids).
 */
conversationsRouter.get(
  '/:id/messages/:messageId/media-url',
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const parsed = uuidSchema.safeParse(req.params.id);
    const parsedMessage = uuidSchema.safeParse(req.params.messageId);
    if (!parsed.success || !parsedMessage.success) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }
    try {
      const parts = await requireParticipant(sb, parsed.data, req.user!.id);
      if (!parts) {
        res.status(404).json({ error: 'Media not found' });
        return;
      }
      const { data, error } = await sb
        .from('messages')
        .select('*')
        .eq('id', parsedMessage.data)
        .eq('conversation_id', parsed.data)
        .maybeSingle();
      if (error) throw error;
      const message = data as Row | null;
      const mediaPath = message && typeof message.media_path === 'string' ? message.media_path : null;
      if (!message || !mediaPath) {
        res.status(404).json({ error: 'Media not found' });
        return;
      }
      const bucket = getChatMediaBucket(sb);
      const mediaUrl = await signedMediaUrl(bucket, mediaPath);
      if (!mediaUrl) {
        res.status(503).json({ error: CHAT_MEDIA_NOT_READY, code: 'chat_media_not_ready' });
        return;
      }
      res.json({
        media_url: mediaUrl,
        expires_in: CHAT_MEDIA_SIGNED_URL_SECONDS,
        media_type: (message.media_type as string | null) ?? null,
        mime_type: (message.media_mime as string | null) ?? null,
      });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch media' });
    }
  },
);

/**
 * POST /api/conversations/:id/messages — text, media, or media + caption.
 * `body` is optional when `media` is present (stored NULL for media-only);
 * at least one of the two is required. Media is re-validated server-side
 * and the uploaded object must exist under the sender's own prefix in
 * this conversation before the message row is written.
 */
const messageBodySchema = z
  .object({
    body: z.string().max(5000).optional().nullable(),
    media: z
      .object({
        storage_path: z.string().trim().min(1).max(1024),
        media_type: z.enum(['image', 'video']).optional(),
        mime_type: z.string().trim().min(1).max(100).optional(),
        content_type: z.string().trim().min(1).max(100).optional(),
        size_bytes: z.number().int().positive().optional(),
        file_size: z.number().int().positive().optional(),
        duration_seconds: z.number().nonnegative().optional().nullable(),
      })
      .optional()
      .nullable(),
  })
  .transform((v) => ({
    body: v.body?.trim() ? v.body.trim() : null,
    media: v.media
      ? {
          storage_path: v.media.storage_path,
          media_type: v.media.media_type ?? null,
          mime_type: v.media.mime_type ?? v.media.content_type ?? '',
          size_bytes: v.media.size_bytes ?? v.media.file_size,
          duration_seconds: v.media.duration_seconds ?? null,
        }
      : null,
  }))
  .refine((v) => v.body !== null || v.media !== null, {
    message: 'A message body or media is required',
  });

type MessageBody = z.infer<typeof messageBodySchema>;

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
    const { body, media } = b<MessageBody>(req);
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
        if ((conn && conn.status === 'blocked') || (await isBlockedBetween(sb, me, otherId))) {
          res.status(403).json({ error: 'You are blocked from messaging this user' });
          return;
        }
      }

      let mediaFields: Row | null = null;
      if (media) {
        // The object must sit under this conversation + the sender's own
        // folder — another user's (or another conversation's) upload can
        // never be attached, even by a participant.
        const ownPrefix = `${parsed.data}/${me}/`;
        if (!media.storage_path.startsWith(ownPrefix) || media.storage_path.length <= ownPrefix.length) {
          res.status(400).json({ error: 'Media was not uploaded for this conversation' });
          return;
        }
        const validation = validateChatMedia({
          name_for_extension: media.storage_path,
          mime_type: media.mime_type,
          size_bytes: media.size_bytes,
          duration_seconds: media.duration_seconds,
          declared_media_type: media.media_type,
        });
        if (!validation.ok) {
          res.status(400).json({ error: validation.error });
          return;
        }
        const bucket = getChatMediaBucket(sb);
        if (!bucket?.list) {
          res.status(503).json({ error: CHAT_MEDIA_NOT_READY, code: 'chat_media_not_ready' });
          return;
        }
        const folder = media.storage_path.slice(0, media.storage_path.lastIndexOf('/'));
        const fileName = media.storage_path.slice(media.storage_path.lastIndexOf('/') + 1);
        let entries: Array<{ name: string; metadata?: Record<string, unknown> | null }> | null;
        try {
          const { data, error } = await bucket.list(folder, { limit: 100, search: fileName });
          if (error) {
            res.status(503).json({ error: CHAT_MEDIA_NOT_READY, code: 'chat_media_not_ready' });
            return;
          }
          entries = data;
        } catch {
          res.status(503).json({ error: CHAT_MEDIA_NOT_READY, code: 'chat_media_not_ready' });
          return;
        }
        const entry = (entries ?? []).find((e) => e.name === fileName);
        if (!entry) {
          res.status(400).json({ error: 'Uploaded media not found. Please upload it again.' });
          return;
        }
        // Trust the stored object over the client's claims when storage
        // reports metadata: an oversize or wrong-type object is rejected
        // even if the declared size/mime looked fine.
        let sizeBytes = media.size_bytes as number;
        const metaSize = entry.metadata?.size;
        if (typeof metaSize === 'number' && Number.isFinite(metaSize) && metaSize > 0) {
          if (metaSize > validation.max_bytes) {
            res.status(400).json({
              error: validation.media_type === 'image' ? 'Images must be 10 MB or smaller' : 'Videos must be 50 MB or smaller',
            });
            return;
          }
          sizeBytes = Math.round(metaSize);
        }
        const metaMime = entry.metadata?.mimetype;
        if (typeof metaMime === 'string' && metaMime && normalizeChatMediaMime(metaMime) !== validation.mime_type) {
          res.status(400).json({ error: 'Uploaded file type does not match the declared type' });
          return;
        }
        mediaFields = {
          media_type: validation.media_type,
          media_path: media.storage_path,
          media_mime: validation.mime_type,
          media_size_bytes: sizeBytes,
          media_duration_seconds:
            validation.media_type === 'video' ? media.duration_seconds : null,
        };
      }

      const insertRow: Row = { conversation_id: parsed.data, sender_id: me, body };
      // Media columns only when media is present, so text messaging keeps
      // working on a pre-021 database.
      if (mediaFields) Object.assign(insertRow, mediaFields);
      const { data, error } = await sb.from('messages').insert(insertRow).select().single();
      if (error) {
        const code = (error as { code?: string }).code;
        if (mediaFields && (code === '42703' || code === 'PGRST204')) {
          // Backend deployed before migration 021 ran.
          res.status(503).json({ error: CHAT_MEDIA_NOT_READY, code: 'chat_media_not_ready' });
          return;
        }
        throw error;
      }
      const preview = body
        ? body.length > 200
          ? `${body.slice(0, 200)}…`
          : body
        : mediaFields?.media_type === 'video'
          ? 'Video'
          : 'Photo';
      // Audit + Redesign: notify the other participant(s).
      for (const p of parts) {
        const otherId = p.user_id as string;
        if (otherId === me) continue;
        await notify(sb, otherId, {
          type: 'message',
          title: 'New message',
          body: preview,
          link: `/messages/${parsed.data}`,
        });
      }
      const [enriched] = await withMediaUrls(sb, [data as Row]);
      res.status(201).json(enriched);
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
