// /ai — AI assistant (Phase 6, brief §21). Grounded chat over verified
// platform data only: the backend retrieves matching colleges, courses,
// fees, placements, exams and scholarships and instructs the model to
// answer ONLY from that data. When the backend has no GROQ_API_KEY the
// page says so honestly instead of faking a reply.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Bot, Send, Sparkles } from 'lucide-react'
import { apiAi, type AiChatTurn, type AiSource, type AiSourceType } from '../lib/apiAi'
import { ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Badge } from '../components/ui/badge'

const SUGGESTIONS = [
  'Which colleges offer B.Tech CSE?',
  'Find colleges under my budget',
  'Which scholarships can I apply for?',
  'Explain the admission process',
]

const SOURCE_TONES: Record<AiSourceType, 'navy' | 'blue' | 'green' | 'violet' | 'amber' | 'cyan'> = {
  college: 'navy',
  course: 'blue',
  scholarship: 'green',
  exam: 'violet',
  cutoff: 'amber',
  placement: 'cyan',
}

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  sources?: AiSource[]
}

export function AiAssistantPage() {
  const { user, getToken } = useAuth()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [chatError, setChatError] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const status = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => apiAi.getStatus(),
  })

  // Keep the latest reply visible.
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, sending])

  const send = async (text: string) => {
    const message = text.trim()
    if (!message || sending) return
    if (message.length > 2000) {
      setChatError('Messages can be at most 2000 characters.')
      return
    }
    if (!user) {
      setChatError('Log in to chat with the AI assistant.')
      return
    }
    const token = await getToken()
    if (!token) {
      setChatError('Log in to chat with the AI assistant.')
      return
    }
    setChatError(null)
    setDraft('')
    const userMessage: ChatMessage = { role: 'user', content: message }
    const nextMessages = [...messages, userMessage]
    setMessages(nextMessages)
    setSending(true)
    try {
      const history: AiChatTurn[] = nextMessages
        .slice(-11, -1)
        .map((m) => ({ role: m.role, content: m.content }))
        .slice(-10)
      const res = await apiAi.chat(token, message, history)
      setMessages([...nextMessages, { role: 'assistant', content: res.reply, sources: res.sources }])
    } catch (err) {
      setChatError(
        err instanceof ApiClientError ? err.message : 'The assistant could not reply. Please try again.',
      )
    } finally {
      setSending(false)
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void send(draft)
  }

  return (
    <div className="container-x py-8">
      <div className="mx-auto max-w-3xl">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
          <Sparkles className="h-7 w-7 shrink-0 text-violet" aria-hidden /> AI Assistant
        </h1>
        <p className="mt-1 text-slate-600">
          Ask about colleges, courses, fees, placements, exams and scholarships.
        </p>

        <div className="mt-6">
          {status.isPending ? (
            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm p-4 sm:p-5">
              <LoadingSkeleton lines={4} />
            </div>
          ) : status.isError ? (
            <ErrorState
              error={status.error}
              onRetry={() => status.refetch()}
              title="Could not reach the AI assistant"
            />
          ) : !status.data.configured ? (
            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm p-4 sm:p-5">
              <EmptyState
                title="AI is not configured yet"
                description="Set GROQ_API_KEY in the backend .env to enable the assistant. Until then, no AI answers are available — nothing here is faked."
                icon={<Bot className="h-6 w-6" aria-hidden />}
              />
            </div>
          ) : !user ? (
            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm p-4 sm:p-5">
              <EmptyState
                title="Log in to use the AI assistant"
                description="The assistant answers from your College360 account — log in to start asking about colleges and admissions."
                icon={<Bot className="h-6 w-6" aria-hidden />}
                action={
                  <Link to="/login">
                    <Button size="sm">Log in</Button>
                  </Link>
                }
              />
            </div>
          ) : (
            <section className="rounded-2xl border border-slate-200 bg-white shadow-sm flex min-h-[70dvh] flex-col overflow-hidden sm:min-h-[480px]" aria-label="AI chat">
              <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-3 py-4 sm:px-5" style={{ maxHeight: '56dvh' }}>
                {messages.length === 0 && !sending ? (
                  <EmptyState
                    title="Ask anything about admissions"
                    description="Try one of the suggestions below, or type your own question. Answers use only verified platform data."
                    icon={<Bot className="h-6 w-6" aria-hidden />}
                  />
                ) : (
                  messages.map((m, i) => (
                    <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`min-w-0 max-w-[92%] rounded-xl px-3 py-2 text-sm leading-relaxed sm:max-w-[85%] sm:px-4 ${
                          m.role === 'user' ? 'bg-navy text-white' : 'bg-slate-100 text-ink'
                        }`}
                      >
                        <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.content}</p>
                        {m.role === 'assistant' && m.sources && m.sources.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5 border-t border-slate-200 pt-2">
                            <span className="text-xs font-semibold text-muted">Sources:</span>
                            {m.sources.map((s) => (
                              <Badge key={`${s.type}-${s.id}`} tone={SOURCE_TONES[s.type]} className="max-w-full break-words text-left leading-relaxed">
                                {s.type}: {s.name}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
                {sending && (
                  <div className="flex justify-start">
                    <div className="max-w-[92%] rounded-xl bg-slate-100 px-3 py-2 text-sm text-muted sm:max-w-[85%] sm:px-4" aria-busy="true">
                      Thinking…
                    </div>
                  </div>
                )}
              </div>

              <div className="border-t border-slate-100 p-3 sm:p-4">
                <div className="mb-3 flex flex-wrap gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void send(s)}
                      disabled={sending}
                      className="min-h-10 max-w-full break-words rounded-full border border-slate-300 bg-white px-3 py-2 text-left text-xs font-medium text-ink transition hover:border-navy hover:text-navy disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:py-1.5"
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <form onSubmit={onSubmit} className="flex gap-2">
                  <Input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="Ask about a college, course, fee or exam…"
                    aria-label="Ask the AI assistant"
                    maxLength={2000}
                    className="min-w-0 flex-1"
                    disabled={sending}
                  />
                  <Button type="submit" disabled={sending || draft.trim().length === 0} className="shrink-0">
                    <Send className="h-4 w-4" aria-hidden /> {sending ? 'Thinking…' : 'Send'}
                  </Button>
                </form>
                <p className="mt-2 text-xs text-muted">
                  Answers use only verified platform data. The assistant will say so when information is not
                  available.
                </p>
                {chatError && (
                  <p className="mt-1 text-sm text-danger" role="alert">
                    {chatError}
                  </p>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
