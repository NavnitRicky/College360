-- ============================================================================
-- College360 — Migration 021: Chat media (photo/video messages)
-- ============================================================================
-- Run AFTER 020_realtime_chat.sql in the Supabase SQL Editor.
-- Do NOT re-run 015_grants.sql after 016-020 (or after this) without
-- re-running 016-021 afterwards — 015's blanket grants undo column
-- privacy and would need every later migration re-applied.
--
-- What this adds:
--   * messages media columns (media_type / media_path / media_mime /
--     media_size_bytes / media_duration_seconds). A message is now text,
--     media, or media + caption: body becomes nullable (NULL for
--     media-only messages) and a check keeps at least one of body /
--     media_path present. Existing text rows are untouched.
--   * Private storage bucket `chat-media` (50 MB object cap; only
--     JPEG/PNG/WebP images and MP4/WebM videos). The backend issues
--     signed upload/download URLs with the service role after checking
--     conversation participation; objects live at
--     <conversation_id>/<sender_id>/<uuid>-<file name>. The bucket is
--     NOT public — there is no public URL for chat media.
--   * Storage RLS policies (defense in depth for direct client access
--     with a user JWT): participants of the conversation named by the
--     first path segment may SELECT; a participant may INSERT only
--     under their own sender folder. No UPDATE/DELETE policies — media
--     is immutable once sent, like messages themselves.
--   * No Realtime publication change: messages + notifications joined
--     the supabase_realtime publication in 020, so media messages and
--     mentor-inbox notifications (free-connect requests) already stream
--     live; the mentor inbox rides the notifications table.
--
-- Backend caps enforced in code (stricter than the bucket): images
-- <= 10 MB, videos <= 50 MB and <= 120 seconds. The checks below mirror
-- the outer bounds so a bad write cannot exceed them either.
--
-- RE-RUNNABLE: ADD COLUMN IF NOT EXISTS, DROP CONSTRAINT IF EXISTS
-- before re-adding checks, bucket upsert, DROP POLICY IF EXISTS before
-- CREATE POLICY. Safe to run again after a partial failure.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- messages: media columns + nullable body
-- ----------------------------------------------------------------------------
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS media_type text,
  ADD COLUMN IF NOT EXISTS media_path text,
  ADD COLUMN IF NOT EXISTS media_mime text,
  ADD COLUMN IF NOT EXISTS media_size_bytes bigint,
  ADD COLUMN IF NOT EXISTS media_duration_seconds numeric;

COMMENT ON COLUMN public.messages.media_type IS
  'Chat media kind: image | video. NULL for text-only messages (021).';
COMMENT ON COLUMN public.messages.media_path IS
  'Object path in the private chat-media bucket: <conversation_id>/<sender_id>/<uuid>-<file>. Never a public URL; the backend hands participants short-lived signed URLs.';
COMMENT ON COLUMN public.messages.media_mime IS
  'Validated mime type: image/jpeg | image/png | image/webp | video/mp4 | video/webm.';
COMMENT ON COLUMN public.messages.media_size_bytes IS
  'Stored object size in bytes (backend caps: image <= 10 MB, video <= 50 MB).';
COMMENT ON COLUMN public.messages.media_duration_seconds IS
  'Video duration in seconds (backend cap: <= 120). NULL for images/text.';

-- Media-only messages carry no caption.
ALTER TABLE public.messages
  ALTER COLUMN body DROP NOT NULL;

-- Replace the original inline body check (auto-named messages_body_check
-- in 003) with the nullable-body version, and add the media checks.
-- Dropping first keeps this re-runnable.
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_body_check;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_body_or_media_check;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_media_type_check;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_media_fields_check;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_media_mime_check;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_media_size_check;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_media_duration_check;

ALTER TABLE public.messages
  ADD CONSTRAINT messages_body_check
    CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 5000),
  ADD CONSTRAINT messages_body_or_media_check
    CHECK (body IS NOT NULL OR media_path IS NOT NULL),
  ADD CONSTRAINT messages_media_type_check
    CHECK (media_type IS NULL OR media_type IN ('image', 'video')),
  ADD CONSTRAINT messages_media_fields_check
    CHECK (
      (media_path IS NULL AND media_type IS NULL AND media_mime IS NULL)
      OR (media_path IS NOT NULL AND media_type IS NOT NULL AND media_mime IS NOT NULL)
    ),
  ADD CONSTRAINT messages_media_mime_check
    CHECK (
      media_mime IS NULL
      OR media_mime IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')
    ),
  ADD CONSTRAINT messages_media_size_check
    CHECK (media_size_bytes IS NULL OR (media_size_bytes > 0 AND media_size_bytes <= 52428800)),
  ADD CONSTRAINT messages_media_duration_check
    CHECK (
      media_duration_seconds IS NULL
      OR (media_duration_seconds >= 0 AND media_duration_seconds <= 120)
    );

CREATE INDEX IF NOT EXISTS idx_messages_media_path
  ON public.messages (media_path)
  WHERE media_path IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Private chat-media bucket (50 MB cap, image/video mimes only)
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'chat-media',
  'chat-media',
  false,
  52428800,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ----------------------------------------------------------------------------
-- Storage policies: conversation participants only.
-- Path format: <conversation-uuid>/<sender-uuid>/<uuid>-<file name>.
-- The regex guard (same shape as the 020 typing policies) keeps the
-- ::uuid cast from ever seeing a non-uuid first segment. The backend
-- uses the service role and bypasses these; they exist so a direct
-- client request with a user JWT can never reach another conversation's
-- media. No UPDATE/DELETE policies: sent media is immutable.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Conversation participants can read chat media" ON storage.objects;
CREATE POLICY "Conversation participants can read chat media"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'chat-media'
    AND CASE
      WHEN split_part(name, '/', 1) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      THEN EXISTS (
        SELECT 1 FROM public.conversation_participants
         WHERE conversation_id = split_part(name, '/', 1)::uuid
           AND user_id = auth.uid()
      )
      ELSE false
    END
  );

DROP POLICY IF EXISTS "Conversation participants can upload chat media" ON storage.objects;
CREATE POLICY "Conversation participants can upload chat media"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'chat-media'
    AND split_part(name, '/', 2) = auth.uid()::text
    AND CASE
      WHEN split_part(name, '/', 1) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      THEN EXISTS (
        SELECT 1 FROM public.conversation_participants
         WHERE conversation_id = split_part(name, '/', 1)::uuid
           AND user_id = auth.uid()
      )
      ELSE false
    END
  );
