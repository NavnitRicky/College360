/**
 * In-app notifications (Audit + Redesign).
 *
 * `notify` inserts one row into the `notifications` table via the
 * service-role client. It NEVER throws: a failed notification must
 * never break the action that triggered it (connection accept, message
 * send, booking, status change, ...), so errors are logged and
 * swallowed. Callers await it so tests (and the response) see the row
 * already written; production callers may equally fire-and-forget.
 *
 * Notification types in use: 'connection', 'message', 'session',
 * 'application', 'verification', 'refund', 'report'.
 */
import type { getSupabase } from './supabase';

type Sb = NonNullable<ReturnType<typeof getSupabase>>;

export interface NotificationInput {
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  metadata?: Record<string, unknown>;
}

export async function notify(
  sb: Sb,
  userId: string,
  input: NotificationInput,
): Promise<void> {
  try {
    const { error } = await sb.from('notifications').insert({
      user_id: userId,
      type: input.type,
      title: input.title,
      body: input.body ?? null,
      link: input.link ?? null,
      metadata: input.metadata ?? {},
    });
    if (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to create notification', { userId, type: input.type, error: error.message });
    }
  } catch (err) {
    // Notifications are best-effort bookkeeping; never break the caller.
    // eslint-disable-next-line no-console
    console.error('Failed to create notification', {
      userId,
      type: input.type,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
