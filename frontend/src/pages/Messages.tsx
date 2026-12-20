// /messages and /messages/:conversationId — 1:1 messaging (protected).
// Left: conversation list (other participant, last message preview, unread
// badge). Right: messages oldest-first with a send box. Conversations are
// started from a profile or the Connections page — creating one requires
// an accepted connection, enforced by the backend (403 is surfaced
// honestly where the conversation is started).
//
// Real-time (migration 020): Supabase Realtime postgres_changes on
// `messages` (participants-only RLS) appends incoming messages to the
// open conversation instantly and updates delivered/read ticks on the
// sender's screen; a private Broadcast channel carries typing
// indicators. The backend API remains the write path and source of
// truth — every Realtime merge is de-duplicated by message id, and a
// reconnect refetches to fill any gap. No polling.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CheckCheck, MessageSquare, Send } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { supabase } from '../lib/supabase'
import {
  applyMessageUpdate,
  markConversationDelivered,
  markConversationRead,
  mergeMessage,
  setRealtimeAuth,
} from '../lib/realtimeChat'
import type { Conversation, Message, Paginated } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { profileDisplayName } from '../components/ConnectButton'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Textarea } from '../components/ui/input'
import { Badge } from '../components/ui/badge'

const MESSAGE_LIMIT = 100
const TYPING_EXPIRE_MS = 3000
const TYPING_SEND_THROTTLE_MS = 1500

function StatusTicks({ message }: { message: Message }) {
  if (message.read_at) {
    return <CheckCheck className="h-3.5 w-3.5 text-sky-300" aria-label="Read" />
  }
  if (message.delivered_at) {
    return <CheckCheck className="h-3.5 w-3.5 text-slate-300" aria-label="Delivered" />
  }
  return <Check className="h-3.5 w-3.5 text-slate-300" aria-label="Sent" />
}

export function MessagesPage() {
  const { conversationId } = useParams()
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const [sendError, setSendError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [otherTyping, setOtherTyping] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const typingChannelRef = useRef<ReturnType<NonNullable<typeof supabase>['channel']> | null>(null)
  const typingExpireRef = useRef<number | null>(null)
  const lastTypingSentRef = useRef(0)

  const conversations = useQuery({
    queryKey: ['conversations'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view your messages.', 401)
      return api.listConversations(token)
    },
  })

  const messages = useQuery({
    queryKey: ['messages', conversationId],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view your messages.', 401)
      return api.listMessages(token, conversationId!, 1, MESSAGE_LIMIT)
    },
    enabled: !!conversationId,
  })

  const active = (conversations.data?.data ?? []).find((c) => c.id === conversationId) ?? null
  const activeName = active ? profileDisplayName(active.other_participant) : 'Conversation'

  // Typing label: in a Student Connect thread the other side is the
  // mentor (enrolled student) or the aspiring student; in direct chats
  // use their name.
  const typingLabel = useMemo(() => {
    if (!active) return 'Typing…'
    const other = active.other_participant
    if (active.kind && active.kind.startsWith('student_connect')) {
      if (other?.member_type === 'aspiring_student') return 'Student is typing…'
      return 'Mentor is typing…'
    }
    return `${activeName} is typing…`
  }, [active, activeName])

  const markRead = useCallback(
    async (id: string) => {
      await markConversationRead(getToken, id)
      await queryClient.invalidateQueries({ queryKey: ['conversations'] })
    },
    [getToken, queryClient],
  )

  // Mark as read once the thread loads successfully.
  useEffect(() => {
    if (messages.isSuccess && conversationId) {
      void markRead(conversationId)
    }
  }, [messages.isSuccess, conversationId, markRead])

  // Smart auto-scroll: only when the user is already near the bottom
  // (or just opened the thread), never yank them away from history.
  const messageCount = messages.data?.data.length ?? 0
  const lastMessageId = messages.data?.data[messageCount - 1]?.id
  useEffect(() => {
    const el = scrollRef.current
    if (el && nearBottomRef.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [lastMessageId, otherTyping])

  useEffect(() => {
    nearBottomRef.current = true
  }, [conversationId])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
  }

  // ---------------------------------------------------------------------
  // Real-time: open-conversation message events + typing broadcast.
  // One subscription set per conversation; cleaned up on switch/unmount.
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (!supabase || !conversationId || !user) return
    const sb = supabase
    let cancelled = false
    let subscribedOnce = false

    const mergeIntoCache = (incoming: Message, isUpdate: boolean) => {
      queryClient.setQueryData<Paginated<Message>>(['messages', conversationId], (old) => {
        if (!old) return old
        const data = isUpdate ? applyMessageUpdate(old.data, incoming) : mergeMessage(old.data, incoming)
        return { ...old, data, total: Math.max(old.total, data.length) }
      })
    }

    const channel = sb
      .channel(`messages:${conversationId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const incoming = payload.new as Message
          mergeIntoCache(incoming, false)
          // Conversation list preview/unread refresh in real time.
          void queryClient.invalidateQueries({ queryKey: ['conversations'] })
          if (incoming.sender_id !== user.id) {
            setOtherTyping(false)
            // The chat is open on this device: delivered + read now.
            void markConversationDelivered(getToken, conversationId)
            void markRead(conversationId)
          }
        },
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'messages',
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          // delivered_at / read_at changes → tick updates for the sender.
          mergeIntoCache(payload.new as Message, true)
        },
      )

    const typingChannel = sb.channel(`typing:${conversationId}`, {
      config: { private: true, broadcast: { self: false } },
    })
    typingChannel.on('broadcast', { event: 'typing' }, (payload) => {
      const from = (payload.payload as { user_id?: string } | undefined)?.user_id
      if (!from || from === user.id) return
      setOtherTyping(true)
      if (typingExpireRef.current) window.clearTimeout(typingExpireRef.current)
      typingExpireRef.current = window.setTimeout(() => setOtherTyping(false), TYPING_EXPIRE_MS)
    })
    typingChannelRef.current = typingChannel

    void (async () => {
      const authed = await setRealtimeAuth()
      if (cancelled || !authed) return
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (subscribedOnce) {
            // Reconnected after a drop: refetch to fill any gap.
            void queryClient.invalidateQueries({ queryKey: ['messages', conversationId] })
            void queryClient.invalidateQueries({ queryKey: ['conversations'] })
          }
          subscribedOnce = true
        }
      })
      typingChannel.subscribe()
    })()

    return () => {
      cancelled = true
      setOtherTyping(false)
      if (typingExpireRef.current) window.clearTimeout(typingExpireRef.current)
      typingChannelRef.current = null
      void sb.removeChannel(channel)
      void sb.removeChannel(typingChannel)
    }
  }, [conversationId, user, getToken, queryClient, markRead])

  // Real-time conversation list: any new message in any of my
  // conversations (RLS-scoped) refreshes previews, unread badges and
  // ordering instantly, even when a different chat (or none) is open.
  useEffect(() => {
    if (!supabase || !user) return
    const sb = supabase
    let cancelled = false
    const channel = sb.channel('messages:list').on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages' },
      (payload) => {
        const incoming = payload.new as Message
        void queryClient.invalidateQueries({ queryKey: ['conversations'] })
        if (incoming.sender_id !== user.id && incoming.conversation_id !== conversationId) {
          // Received on this device while browsing: delivered, not read.
          void markConversationDelivered(getToken, incoming.conversation_id)
        }
      },
    )
    void (async () => {
      const authed = await setRealtimeAuth()
      if (!cancelled && authed) channel.subscribe()
    })()
    return () => {
      cancelled = true
      void sb.removeChannel(channel)
    }
  }, [user, conversationId, getToken, queryClient])

  const onDraftChange = (value: string) => {
    setDraft(value)
    const now = Date.now()
    if (!user || now - lastTypingSentRef.current < TYPING_SEND_THROTTLE_MS) return
    lastTypingSentRef.current = now
    void typingChannelRef.current?.send({
      type: 'broadcast',
      event: 'typing',
      payload: { user_id: user.id },
    })
  }

  const send = async (e: FormEvent) => {
    e.preventDefault()
    const body = draft.trim()
    if (!body || !conversationId) return
    if (body.length > 5000) {
      setSendError('Messages can be at most 5000 characters.')
      return
    }
    setSendError(null)
    const token = await getToken()
    if (!token) return
    setSending(true)
    try {
      const sent = await api.sendMessage(token, conversationId, body)
      setDraft('')
      nearBottomRef.current = true
      // Append immediately; the Realtime echo of the same row is
      // de-duplicated by id in mergeMessage.
      queryClient.setQueryData<Paginated<Message>>(['messages', conversationId], (old) =>
        old ? { ...old, data: mergeMessage(old.data, sent), total: Math.max(old.total, old.data.length + 1) } : old,
      )
      await queryClient.invalidateQueries({ queryKey: ['conversations'] })
      // Sending also marks the other participant's messages as read.
      await markRead(conversationId)
    } catch (err) {
      setSendError(err instanceof ApiClientError ? err.message : 'Message could not be sent. Please try again.')
    } finally {
      setSending(false)
    }
  }

  const sortedConversations: Conversation[] = useMemo(() => {
    const list = [...(conversations.data?.data ?? [])]
    list.sort((a, b) =>
      String(b.last_message?.created_at ?? b.updated_at ?? '').localeCompare(
        String(a.last_message?.created_at ?? a.updated_at ?? ''),
      ),
    )
    return list
  }, [conversations.data])

  return (
    <div className="container-x py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Messages</h1>
      <p className="mt-1 text-slate-600">Private messages with your connections.</p>

      <div className="mt-6 grid gap-5 lg:grid-cols-[340px_1fr]">
        {/* Conversation list */}
        <aside className={`${conversationId ? 'hidden lg:block' : ''} overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm`} aria-label="Conversations">
          {conversations.isPending ? (
            <div className="p-4 sm:p-5"><LoadingSkeleton lines={4} /></div>
          ) : conversations.isError ? (
            <div className="p-5">
              <ErrorState error={conversations.error} onRetry={() => conversations.refetch()} title="Could not load conversations" />
            </div>
          ) : sortedConversations.length === 0 ? (
            <div className="p-5">
              <EmptyState
                title="No conversations yet"
                description="Connect with a student first — then you can message them from their profile or the Connections page."
                icon={<MessageSquare className="h-6 w-6" aria-hidden />}
                action={<Link to="/network"><Button size="sm">Browse the network</Button></Link>}
              />
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {sortedConversations.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => navigate(`/messages/${c.id}`)}
                    className={`flex min-h-14 w-full items-center gap-3 px-3 py-3 text-left transition hover:bg-slate-50 sm:px-4 ${
                      c.id === conversationId ? 'bg-navy-50' : ''
                    }`}
                    aria-current={c.id === conversationId ? 'true' : undefined}
                  >
                    <ProfileAvatar profile={c.other_participant} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 truncate font-semibold text-ink">{profileDisplayName(c.other_participant)}</span>
                        {c.unread_count > 0 && c.id !== conversationId && (
                          <Badge tone="blue" className="shrink-0">{c.unread_count} new</Badge>
                        )}
                        {c.last_message?.created_at && (
                          <span className="ml-auto shrink-0 text-xs text-muted">
                            {new Date(c.last_message.created_at).toLocaleString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-sm text-muted">
                        {c.last_message ? c.last_message.body : 'No messages yet'}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        {/* Chat view */}
        <section className={`${conversationId ? 'flex' : 'hidden lg:flex'} min-h-[70dvh] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm sm:min-h-[480px]`} aria-label="Chat">
          {!conversationId ? (
            <div className="flex flex-1 items-center justify-center p-4 sm:p-6">
              <EmptyState
                title="Select a conversation"
                description="Pick a conversation on the left to read and reply to messages."
                icon={<MessageSquare className="h-6 w-6" aria-hidden />}
              />
            </div>
          ) : messages.isPending ? (
            <div className="p-5"><LoadingSkeleton lines={5} /></div>
          ) : messages.isError ? (
            <div className="p-5">
              <ErrorState error={messages.error} onRetry={() => messages.refetch()} title="Could not load this conversation" />
            </div>
          ) : (
            <>
              <header className="border-b border-slate-100 px-3 py-3 sm:px-5">
                <Link to="/messages" className="mb-1 inline-flex min-h-10 items-center text-sm font-semibold text-royal hover:underline lg:hidden">
                  ← All conversations
                </Link>
                <h2 className="truncate font-bold text-ink">
                  {active ? (
                    <Link to={`/network/${active.other_participant?.user_id}`} className="hover:underline">
                      {activeName}
                    </Link>
                  ) : (
                    activeName
                  )}
                </h2>
                {otherTyping ? (
                  <p className="text-sm text-royal" aria-live="polite">{typingLabel}</p>
                ) : (
                  active?.other_participant?.college_name && (
                    <p className="truncate text-sm text-muted">{active.other_participant.college_name}</p>
                  )
                )}
              </header>

              <div
                ref={scrollRef}
                onScroll={onScroll}
                className="flex-1 space-y-3 overflow-y-auto px-3 py-4 sm:px-5"
                style={{ maxHeight: '52dvh' }}
              >
                {messages.data.data.length === 0 ? (
                  <EmptyState
                    title="No messages yet"
                    description="Say hello — your message will appear here."
                    icon={<MessageSquare className="h-6 w-6" aria-hidden />}
                  />
                ) : (
                  messages.data.data.map((m) => {
                    const mine = m.sender_id === user?.id
                    return (
                      <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`min-w-0 max-w-[88%] rounded-xl px-3 py-2 text-sm leading-relaxed sm:max-w-[80%] sm:px-4 ${
                            mine ? 'bg-navy text-white' : 'bg-slate-100 text-ink'
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.body}</p>
                          <p className={`mt-1 flex items-center justify-end gap-1 text-xs ${mine ? 'text-slate-300' : 'text-muted'}`}>
                            {m.created_at && (
                              <span>
                                {new Date(m.created_at).toLocaleString('en-IN', {
                                  day: 'numeric',
                                  month: 'short',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                            )}
                            {mine && <StatusTicks message={m} />}
                          </p>
                        </div>
                      </div>
                    )
                  })
                )}
                {otherTyping && (
                  <p className="text-sm italic text-muted" aria-live="polite">{typingLabel}</p>
                )}
                {messages.data.total > MESSAGE_LIMIT && (
                  <p className="text-center text-xs text-muted">
                    Showing the first {MESSAGE_LIMIT} messages of {messages.data.total}.
                  </p>
                )}
              </div>

              <form onSubmit={send} className="border-t border-slate-100 p-3 sm:p-4">
                <div className="flex gap-2">
                  <Textarea
                    value={draft}
                    onChange={(e) => onDraftChange(e.target.value)}
                    placeholder="Write a message…"
                    aria-label="Write a message"
                    rows={2}
                    maxLength={5000}
                    className="min-w-0 flex-1"
                  />
                  <Button type="submit" disabled={sending || draft.trim().length === 0} className="shrink-0 self-end">
                    <Send className="h-4 w-4" aria-hidden /> {sending ? 'Sending…' : 'Send'}
                  </Button>
                </div>
                <p className="mt-1 text-right text-xs text-muted">{draft.length}/5000</p>
                {sendError && (
                  <p className="mt-1 text-sm text-danger" role="alert">{sendError}</p>
                )}
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
