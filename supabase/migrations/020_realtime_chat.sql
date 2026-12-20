-- ============================================================================
-- College360 — Migration 020: Real-time mentorship chat
-- ============================================================================
-- Run AFTER 019_networking_discovery.sql in the Supabase SQL Editor.
-- Do NOT re-run 015_grants.sql after 016-019 (or after this) without
-- re-running 016 afterwards — 015's blanket grants undo column privacy.
--
-- What this adds (instant chat, typing indicators, message status):
--   * messages.delivered_at — set by the backend when the receiver's
--     client actually receives the message (Realtime event or fetch),
--     via POST /api/conversations/:id/delivered. NULL = sent but not yet
--     delivered to the receiver's device. read_at (003) stays the read
--     receipt. Status shown to the sender:
--       sent      = row exists, delivered_at IS NULL          (single tick)
--       delivered = delivered_at set, read_at IS NULL         (double tick)
--       read      = read_at set                               (blue double tick)
--   * Supabase Realtime publication for messages + notifications, so the
--     frontend receives INSERT/UPDATE events instantly instead of waiting
--     for a manual refresh. postgres_changes respects RLS with the
--     subscribing user's JWT: messages SELECT is participants-only (004)
--     and notifications SELECT is owner-only (012), so a user only ever
--     receives events for their own conversations / notifications.
--     No RLS policy is added or widened by this migration.
--   * REPLICA IDENTITY FULL on messages + notifications so UPDATE events
--     (read_at / delivered_at changes) carry the full old row and pass
--     the RLS check for the receiver/sender; with the default identity
--     only the primary key is logged and RLS-filtered UPDATE events can
--     be silently dropped.
--   * Trigger: a new message bumps conversations.updated_at, so the
--     conversation list ordering/preview timestamp is always current.
--   * Realtime Authorization policies for the private typing-indicator
--     broadcast channel (topic 'typing:<conversation_id>'). Only
--     participants of that conversation may send or receive typing
--     events for it. Typing state is never stored in the database.
--
-- RE-RUNNABLE: ADD COLUMN IF NOT EXISTS, guarded DO blocks for the
-- publication, DROP POLICY IF EXISTS before CREATE POLICY, and
-- CREATE OR REPLACE for the trigger function. Safe to run again after a
-- partial failure. No seed data, no new table grants.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- messages.delivered_at
-- ----------------------------------------------------------------------------
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz;

COMMENT ON COLUMN public.messages.delivered_at IS
  'Set by the backend (service role) when the receiver client receives the message via Realtime or fetch (POST /api/conversations/:id/delivered). NULL = sent, not yet delivered. read_at implies delivered.';

-- Backfill: anything already read was necessarily delivered.
UPDATE public.messages
   SET delivered_at = read_at
 WHERE delivered_at IS NULL
   AND read_at IS NOT NULL;

-- ----------------------------------------------------------------------------
-- conversations.updated_at bump on new message
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bump_conversation_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.conversations
     SET updated_at = NEW.created_at
   WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_bump_conversation ON public.messages;
CREATE TRIGGER trg_messages_bump_conversation
  AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.bump_conversation_updated_at();

-- ----------------------------------------------------------------------------
-- Realtime: full replica identity + publication membership
-- ----------------------------------------------------------------------------
ALTER TABLE public.messages REPLICA IDENTITY FULL;
ALTER TABLE public.notifications REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime'
       AND schemaname = 'public'
       AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime'
       AND schemaname = 'public'
       AND tablename = 'notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- Typing indicator broadcast authorization (private channels)
-- Topic format: typing:<conversation-uuid>. Participants only, both ways.
-- realtime.topic() returns the channel topic; realtime.messages is the
-- table Supabase Realtime checks policies against for private channels.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Conversation participants can receive typing" ON realtime.messages;
CREATE POLICY "Conversation participants can receive typing"
  ON realtime.messages
  FOR SELECT
  TO authenticated
  USING (
    CASE
      WHEN realtime.topic() ~ '^typing:[0-9a-fA-F-]{36}$' THEN EXISTS (
        SELECT 1 FROM public.conversation_participants
         WHERE conversation_id = substring(realtime.topic() FROM 8)::uuid
           AND user_id = auth.uid()
      )
      ELSE false
    END
  );

DROP POLICY IF EXISTS "Conversation participants can send typing" ON realtime.messages;
CREATE POLICY "Conversation participants can send typing"
  ON realtime.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (
    CASE
      WHEN realtime.topic() ~ '^typing:[0-9a-fA-F-]{36}$' THEN EXISTS (
        SELECT 1 FROM public.conversation_participants
         WHERE conversation_id = substring(realtime.topic() FROM 8)::uuid
           AND user_id = auth.uid()
      )
      ELSE false
    END
  );
