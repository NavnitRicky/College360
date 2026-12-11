// /messages and /messages/:conversationId — 1:1 messaging (protected).
// Left: conversation list (other participant, last message preview, unread
// badge). Right: messages oldest-first with a send box. Conversations are
// started from a profile or the Connections page — creating one requires
// an accepted connection, enforced by the backend (403 is surfaced
// honestly where the conversation is started).
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageSquare, Send } from 'lucide-react'
import { api, API_URL, ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { profileDisplayName } from '../components/ConnectButton'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Textarea } from '../components/ui/input'
import { Badge } from '../components/ui/badge'

const MESSAGE_LIMIT = 100

export function MessagesPage() {
  const { conversationId } = useParams()
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const [sendError, setSendError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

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

  // Mark the other participant's messages as read (POST /api/conversations/:id/read).
  // Best-effort: a failure here must never break the chat view. The call uses
  // the same VITE_API_URL + Bearer-token pattern as the queries above.
  const markRead = useCallback(
    async (id: string) => {
      try {
        const token = await getToken()
        if (!token) return
        await fetch(`${API_URL}/api/conversations/${encodeURIComponent(id)}/read`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        })
        await queryClient.invalidateQueries({ queryKey: ['conversations'] })
      } catch {
        // Read-marking is best-effort; ignore failures silently.
      }
    },
    [getToken, queryClient],
  )

  // Mark as read once the thread loads successfully.
  useEffect(() => {
    if (messages.isSuccess && conversationId) {
      void markRead(conversationId)
    }
  }, [messages.isSuccess, conversationId, markRead])

  // Auto-scroll to the latest message when the thread loads or grows.
  useEffect(() => {
    const el = scrollRef.current
    if (el && messages.data) {
      el.scrollTop = el.scrollHeight
    }
  }, [messages.data])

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
      await api.sendMessage(token, conversationId, body)
      setDraft('')
      await queryClient.invalidateQueries({ queryKey: ['messages', conversationId] })
      await queryClient.invalidateQueries({ queryKey: ['conversations'] })
      // Sending also marks the other participant's messages as read.
      await markRead(conversationId)
    } catch (err) {
      setSendError(err instanceof ApiClientError ? err.message : 'Message could not be sent. Please try again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="container-x py-8">
      <h1 className="text-3xl font-extrabold text-ink">Messages</h1>
      <p className="mt-1 text-muted">Private messages with your connections.</p>

      <div className="mt-6 grid gap-5 lg:grid-cols-[340px_1fr]">
        {/* Conversation list */}
        <aside className="card overflow-hidden" aria-label="Conversations">
          {conversations.isPending ? (
            <div className="p-5"><LoadingSkeleton lines={4} /></div>
          ) : conversations.isError ? (
            <div className="p-5">
              <ErrorState error={conversations.error} onRetry={() => conversations.refetch()} title="Could not load conversations" />
            </div>
          ) : conversations.data.data.length === 0 ? (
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
              {conversations.data.data.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => navigate(`/messages/${c.id}`)}
                    className={`flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-slate-50 ${
                      c.id === conversationId ? 'bg-navy-50' : ''
                    }`}
                    aria-current={c.id === conversationId ? 'true' : undefined}
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-navy text-sm font-bold text-white" aria-hidden>
                      {profileDisplayName(c.other_participant).trim().charAt(0).toUpperCase() || '?'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-semibold text-ink">{profileDisplayName(c.other_participant)}</span>
                        {c.unread_count > 0 && (
                          <Badge tone="blue">{c.unread_count} new</Badge>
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
        <section className="card flex min-h-[480px] flex-col overflow-hidden" aria-label="Chat">
          {!conversationId ? (
            <div className="flex flex-1 items-center justify-center p-6">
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
              <header className="border-b border-slate-100 px-5 py-3">
                <h2 className="font-bold text-ink">
                  {active ? (
                    <Link to={`/network/${active.other_participant?.user_id}`} className="hover:underline">
                      {activeName}
                    </Link>
                  ) : (
                    activeName
                  )}
                </h2>
                {active?.other_participant?.college_name && (
                  <p className="text-sm text-muted">{active.other_participant.college_name}</p>
                )}
              </header>

              <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-5 py-4" style={{ maxHeight: '52vh' }}>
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
                          className={`max-w-[80%] rounded-xl px-4 py-2 text-sm leading-relaxed ${
                            mine ? 'bg-navy text-white' : 'bg-slate-100 text-ink'
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words">{m.body}</p>
                          {m.created_at && (
                            <p className={`mt-1 text-xs ${mine ? 'text-slate-300' : 'text-muted'}`}>
                              {new Date(m.created_at).toLocaleString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </p>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
                {messages.data.total > MESSAGE_LIMIT && (
                  <p className="text-center text-xs text-muted">
                    Showing the first {MESSAGE_LIMIT} messages of {messages.data.total}.
                  </p>
                )}
              </div>

              <form onSubmit={send} className="border-t border-slate-100 p-4">
                <div className="flex gap-2">
                  <Textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="Write a message…"
                    aria-label="Write a message"
                    rows={2}
                    maxLength={5000}
                    className="flex-1"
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
