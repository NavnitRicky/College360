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
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  CheckCheck,
  Image as ImageIcon,
  MessageSquare,
  Play,
  Plus,
  Send,
  Video as VideoIcon,
  X,
} from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { supabase } from '../lib/supabase'
import {
  applyMessageUpdate,
  markConversationDelivered,
  markConversationRead,
  mergeMessage,
  setRealtimeAuth,
} from '../lib/realtimeChat'
import type { Conversation, Message, MessageMediaType, Paginated } from '../lib/types'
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

// Chat media limits — mirrored by the backend upload-url grant.
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const VIDEO_TYPES = ['video/mp4', 'video/webm']
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_VIDEO_BYTES = 50 * 1024 * 1024
const MAX_VIDEO_SECONDS = 120

interface PendingMedia {
  file: File
  mediaType: MessageMediaType
  /** Object URL for the local preview (image src / video probe). */
  objectUrl: string
  /** Canvas-captured video poster; null when capture was not possible. */
  thumbnailUrl: string | null
  durationSeconds: number | null
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds)) return null
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/**
 * Read a video's duration and, when the browser allows it, capture a
 * poster frame via canvas. Resolves with duration null when metadata
 * cannot be read (the backend still enforces the limit); never rejects.
 */
function probeVideo(objectUrl: string): Promise<{ duration: number | null; thumbnailUrl: string | null }> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    let settled = false
    const finish = (duration: number | null, thumbnailUrl: string | null) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      video.removeAttribute('src')
      resolve({ duration, thumbnailUrl })
    }
    const timer = window.setTimeout(() => finish(null, null), 8000)
    video.muted = true
    video.playsInline = true
    video.preload = 'metadata'
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : null
      if (duration == null || duration > MAX_VIDEO_SECONDS) {
        finish(duration, null)
        return
      }
      // Seek slightly in for a representative frame, then draw it.
      video.onseeked = () => {
        try {
          const canvas = document.createElement('canvas')
          const scale = Math.min(1, 480 / (video.videoWidth || 480))
          canvas.width = Math.max(1, Math.round((video.videoWidth || 480) * scale))
          canvas.height = Math.max(1, Math.round((video.videoHeight || 270) * scale))
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            finish(duration, null)
            return
          }
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
          finish(duration, canvas.toDataURL('image/jpeg', 0.8))
        } catch {
          finish(duration, null)
        }
      }
      video.onerror = () => finish(duration, null)
      try {
        video.currentTime = Math.min(0.5, duration / 2)
      } catch {
        finish(duration, null)
      }
    }
    video.onerror = () => finish(null, null)
    video.src = objectUrl
  })
}

/** Conversation-list preview: caption/text, else a Photo/Video label. */
function lastMessagePreview(c: Conversation) {
  const last = c.last_message
  if (!last) return 'No messages yet'
  if (last.body?.trim()) return last.body
  if (last.media_type === 'image') {
    return (
      <span className="inline-flex items-center gap-1">
        <ImageIcon className="h-3.5 w-3.5 shrink-0" aria-hidden /> Photo
      </span>
    )
  }
  if (last.media_type === 'video') {
    return (
      <span className="inline-flex items-center gap-1">
        <VideoIcon className="h-3.5 w-3.5 shrink-0" aria-hidden /> Video
      </span>
    )
  }
  return 'No messages yet'
}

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
  const [pendingMedia, setPendingMedia] = useState<PendingMedia | null>(null)
  const [probingMedia, setProbingMedia] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  // Signed media URLs fetched lazily for messages that arrived without
  // one (Realtime payloads), keyed by message id.
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({})
  const [mediaFailed, setMediaFailed] = useState<Record<string, boolean>>({})
  const scrollRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const typingChannelRef = useRef<ReturnType<NonNullable<typeof supabase>['channel']> | null>(null)
  const typingExpireRef = useRef<number | null>(null)
  const lastTypingSentRef = useRef(0)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadXhrRef = useRef<XMLHttpRequest | null>(null)
  const pendingMediaRef = useRef<PendingMedia | null>(null)
  pendingMediaRef.current = pendingMedia
  const conversationIdRef = useRef(conversationId)
  conversationIdRef.current = conversationId
  const mediaFetchingRef = useRef<Set<string>>(new Set())
  const mediaRefreshAttemptsRef = useRef<Map<string, number>>(new Map())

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

  // Typing label from the backend-derived role in THIS conversation
  // (other_role), never from profile member_type — that defaults to
  // 'current_student', which made an aspiring student show as "Mentor".
  const typingLabel = useMemo(() => {
    if (!active) return 'Typing…'
    if (active.other_role === 'mentor') return `Mentor ${activeName} is typing…`
    if (active.other_role === 'aspiring_student') {
      return `Aspiring student ${activeName} is typing…`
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
    // A staged attachment belongs to the conversation it was picked in —
    // never carry it (or a half-finished upload) into another thread.
    uploadXhrRef.current?.abort()
    const staged = pendingMediaRef.current
    if (staged) {
      URL.revokeObjectURL(staged.objectUrl)
      setPendingMedia(null)
    }
    setUploadProgress(null)
    setSendError(null)
  }, [conversationId])

  // Revoke the staged preview URL / abort any upload on unmount.
  useEffect(
    () => () => {
      uploadXhrRef.current?.abort()
      if (pendingMediaRef.current) URL.revokeObjectURL(pendingMediaRef.current.objectUrl)
    },
    [],
  )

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
      const data = payload.payload as { user_id?: string; typing?: boolean } | undefined
      const from = data?.user_id
      if (!from || from === user.id) return
      if (typingExpireRef.current) window.clearTimeout(typingExpireRef.current)
      if (data?.typing === false) {
        // Explicit stop (sent on send / draft cleared).
        setOtherTyping(false)
        return
      }
      setOtherTyping(true)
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

  const broadcastTyping = useCallback(
    (typing: boolean) => {
      if (!user) return
      if (typing) {
        const now = Date.now()
        if (now - lastTypingSentRef.current < TYPING_SEND_THROTTLE_MS) return
        lastTypingSentRef.current = now
      } else {
        // Reset the throttle so the next keystroke after a send/stop
        // broadcasts immediately.
        lastTypingSentRef.current = 0
      }
      void typingChannelRef.current?.send({
        type: 'broadcast',
        event: 'typing',
        payload: { user_id: user.id, typing },
      })
    },
    [user],
  )

  const onDraftChange = (value: string) => {
    const wasTyping = draft.trim().length > 0
    setDraft(value)
    if (value.trim().length > 0) broadcastTyping(true)
    else if (wasTyping) broadcastTyping(false)
  }

  const clearPendingMedia = useCallback((revokeObjectUrl = true) => {
    const staged = pendingMediaRef.current
    if (staged && revokeObjectUrl) URL.revokeObjectURL(staged.objectUrl)
    setPendingMedia(null)
    setUploadProgress(null)
  }, [])

  const onFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // Reset so picking the same file again still fires onChange.
    e.target.value = ''
    if (!file || uploading) return
    setSendError(null)
    const isImage = IMAGE_TYPES.includes(file.type)
    const isVideo = VIDEO_TYPES.includes(file.type)
    if (!isImage && !isVideo) {
      setSendError('Only JPG, PNG or WebP photos and MP4 or WebM videos can be sent.')
      return
    }
    if (isImage && file.size > MAX_IMAGE_BYTES) {
      setSendError(`That photo is ${formatBytes(file.size)} — photos can be at most 10 MB.`)
      return
    }
    if (isVideo && file.size > MAX_VIDEO_BYTES) {
      setSendError(`That video is ${formatBytes(file.size)} — videos can be at most 50 MB.`)
      return
    }
    const pickedInConversation = conversationId
    const objectUrl = URL.createObjectURL(file)
    let durationSeconds: number | null = null
    let thumbnailUrl: string | null = null
    if (isVideo) {
      setProbingMedia(true)
      try {
        const probe = await probeVideo(objectUrl)
        durationSeconds = probe.duration
        thumbnailUrl = probe.thumbnailUrl
      } finally {
        setProbingMedia(false)
      }
      if (durationSeconds != null && durationSeconds > MAX_VIDEO_SECONDS) {
        URL.revokeObjectURL(objectUrl)
        setSendError(
          `That video is ${formatDuration(durationSeconds)} long — videos can be at most 2 minutes.`,
        )
        return
      }
    }
    if (conversationIdRef.current !== pickedInConversation) {
      // Switched threads while probing — don't stage it in the new one.
      URL.revokeObjectURL(objectUrl)
      return
    }
    // Replace any previously staged attachment.
    if (pendingMediaRef.current) URL.revokeObjectURL(pendingMediaRef.current.objectUrl)
    setPendingMedia({
      file,
      mediaType: isImage ? 'image' : 'video',
      objectUrl,
      thumbnailUrl,
      durationSeconds,
    })
  }

  /** PUT the file to the signed URL with progress + abort support. */
  const uploadWithProgress = (uploadUrl: string, file: File): Promise<void> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      uploadXhrRef.current = xhr
      xhr.open('PUT', uploadUrl)
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          setUploadProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)))
        }
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve()
        else {
          reject(
            new ApiClientError(
              `Upload to storage failed (${xhr.status}). The signed URL may have expired — try sending again.`,
              xhr.status,
            ),
          )
        }
      }
      xhr.onerror = () =>
        reject(
          new ApiClientError(
            'Upload failed — could not reach the storage service. Check your connection and try again.',
            0,
          ),
        )
      xhr.onabort = () => reject(new ApiClientError('Upload cancelled.', 0))
      xhr.send(file)
    })

  const send = async (e: FormEvent) => {
    e.preventDefault()
    const body = draft.trim()
    const staged = pendingMedia
    if ((!body && !staged) || !conversationId || sending || uploading) return
    if (body.length > 5000) {
      setSendError('Messages can be at most 5000 characters.')
      return
    }
    setSendError(null)
    const token = await getToken()
    if (!token) {
      setSendError('Please log in again to send messages.')
      return
    }
    setSending(true)
    try {
      let sent: Message
      if (staged) {
        setUploading(true)
        setUploadProgress(0)
        const grant = await api.requestMediaUpload(token, conversationId, {
          file_name: staged.file.name,
          content_type: staged.file.type,
          file_size: staged.file.size,
          duration_seconds: staged.durationSeconds,
        })
        if (!grant.upload_url || !grant.storage_path) {
          throw new ApiClientError(
            'The server did not return an upload URL. Media storage may not be configured yet.',
            503,
          )
        }
        await uploadWithProgress(grant.upload_url, staged.file)
        setUploadProgress(100)
        sent = await api.sendMessage(token, conversationId, body || null, {
          storage_path: grant.storage_path,
          media_type: grant.media_type ?? staged.mediaType,
          mime_type: staged.file.type,
          size_bytes: staged.file.size,
          duration_seconds: staged.durationSeconds,
        })
        // Show our own media instantly from the local preview while the
        // signed URL is fetched lazily (object URL kept for the session).
        if (!sent.media_url) {
          setMediaUrls((prev) => ({ ...prev, [sent.id]: staged.objectUrl }))
        }
        clearPendingMedia(!!sent.media_url)
      } else {
        sent = await api.sendMessage(token, conversationId, body)
      }
      setDraft('')
      broadcastTyping(false)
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
      // Keep the draft and staged attachment so the user can retry.
      const message =
        err instanceof ApiClientError
          ? err.message
          : 'Message could not be sent. Please try again.'
      setSendError(
        message === 'Upload cancelled.'
          ? 'Upload cancelled — the attachment is still staged if you want to send it.'
          : message,
      )
    } finally {
      uploadXhrRef.current = null
      setUploading(false)
      setUploadProgress(null)
      setSending(false)
    }
  }

  // Lazily fetch signed URLs for media messages that arrived without
  // one (Realtime INSERT payloads carry media_path only).
  const fetchMediaUrl = useCallback(
    async (message: Message) => {
      if (!conversationId || mediaFetchingRef.current.has(message.id)) return
      mediaFetchingRef.current.add(message.id)
      try {
        const token = await getToken()
        if (!token) throw new ApiClientError('Log in to view media.', 401)
        const { media_url } = await api.getMediaUrl(token, conversationId, message.id)
        setMediaUrls((prev) => ({ ...prev, [message.id]: media_url }))
        setMediaFailed((prev) => ({ ...prev, [message.id]: false }))
      } catch {
        setMediaFailed((prev) => ({ ...prev, [message.id]: true }))
      } finally {
        mediaFetchingRef.current.delete(message.id)
      }
    },
    [conversationId, getToken],
  )

  const messageList = messages.data?.data
  useEffect(() => {
    if (!messageList) return
    for (const m of messageList) {
      if (m.media_type && !m.media_url && !mediaUrls[m.id] && !mediaFailed[m.id]) {
        void fetchMediaUrl(m)
      }
    }
  }, [messageList, mediaUrls, mediaFailed, fetchMediaUrl])

  /** Signed URL expired (1h) or failed to load: refetch at most twice. */
  const onMediaLoadError = (message: Message) => {
    const attempts = mediaRefreshAttemptsRef.current.get(message.id) ?? 0
    if (attempts >= 2) {
      setMediaFailed((prev) => ({ ...prev, [message.id]: true }))
      return
    }
    mediaRefreshAttemptsRef.current.set(message.id, attempts + 1)
    setMediaUrls((prev) => {
      const next = { ...prev }
      delete next[message.id]
      return next
    })
    void fetchMediaUrl(message)
  }

  const retryMedia = (message: Message) => {
    mediaRefreshAttemptsRef.current.set(message.id, 0)
    setMediaFailed((prev) => ({ ...prev, [message.id]: false }))
    void fetchMediaUrl(message)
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
                        {lastMessagePreview(c)}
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
                    // A freshly fetched signed URL wins over the one from
                    // the list payload (which may have expired).
                    const mediaUrl = mediaUrls[m.id] ?? m.media_url ?? null
                    return (
                      <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`min-w-0 max-w-[88%] rounded-xl px-3 py-2 text-sm leading-relaxed sm:max-w-[80%] sm:px-4 ${
                            mine ? 'bg-navy text-white' : 'bg-slate-100 text-ink'
                          }`}
                        >
                          {m.media_type && (
                            <div className="mb-1">
                              {mediaUrl && !mediaFailed[m.id] ? (
                                m.media_type === 'image' ? (
                                  <a
                                    href={mediaUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    aria-label="Open photo full size"
                                    className="block"
                                  >
                                    <img
                                      src={mediaUrl}
                                      alt={m.body?.trim() ? `Photo: ${m.body.trim()}` : 'Shared photo'}
                                      loading="lazy"
                                      onError={() => onMediaLoadError(m)}
                                      className="max-h-80 w-full max-w-sm rounded-lg object-cover"
                                    />
                                  </a>
                                ) : (
                                  <video
                                    controls
                                    preload="metadata"
                                    src={mediaUrl}
                                    onError={() => onMediaLoadError(m)}
                                    aria-label={m.body?.trim() ? `Video: ${m.body.trim()}` : 'Shared video'}
                                    className="max-h-80 w-full max-w-sm rounded-lg bg-black"
                                  />
                                )
                              ) : mediaFailed[m.id] ? (
                                <div
                                  className={`flex items-center gap-2 rounded-lg px-3 py-4 text-sm ${
                                    mine ? 'bg-white/10 text-slate-200' : 'bg-slate-200 text-slate-600'
                                  }`}
                                >
                                  {m.media_type === 'image' ? (
                                    <ImageIcon className="h-5 w-5 shrink-0" aria-hidden />
                                  ) : (
                                    <VideoIcon className="h-5 w-5 shrink-0" aria-hidden />
                                  )}
                                  <span className="min-w-0 flex-1">
                                    This {m.media_type === 'image' ? 'photo' : 'video'} could not be loaded.
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => retryMedia(m)}
                                    className="shrink-0 font-semibold underline underline-offset-2"
                                  >
                                    Retry
                                  </button>
                                </div>
                              ) : (
                                <div
                                  className={`flex items-center gap-2 rounded-lg px-3 py-4 text-sm ${
                                    mine ? 'bg-white/10 text-slate-200' : 'bg-slate-200 text-slate-600'
                                  }`}
                                  aria-live="polite"
                                >
                                  {m.media_type === 'image' ? (
                                    <ImageIcon className="h-5 w-5 shrink-0 animate-pulse" aria-hidden />
                                  ) : (
                                    <VideoIcon className="h-5 w-5 shrink-0 animate-pulse" aria-hidden />
                                  )}
                                  Loading {m.media_type === 'image' ? 'photo' : 'video'}…
                                </div>
                              )}
                              {m.media_type === 'video' && formatDuration(m.media_duration_seconds) && (
                                <p className={`mt-1 text-xs ${mine ? 'text-slate-300' : 'text-muted'}`}>
                                  Video · {formatDuration(m.media_duration_seconds)}
                                  {m.media_size_bytes ? ` · ${formatBytes(m.media_size_bytes)}` : ''}
                                </p>
                              )}
                            </div>
                          )}
                          {m.body?.trim() && (
                            <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.body}</p>
                          )}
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
                {pendingMedia && (
                  <div className="mb-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="flex items-start gap-3">
                      {pendingMedia.mediaType === 'image' ? (
                        <img
                          src={pendingMedia.objectUrl}
                          alt="Photo to send"
                          className="h-16 w-16 shrink-0 rounded-lg object-cover"
                        />
                      ) : (
                        <span className="relative block h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-slate-900">
                          {pendingMedia.thumbnailUrl ? (
                            <img
                              src={pendingMedia.thumbnailUrl}
                              alt="Video to send"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <VideoIcon className="absolute inset-0 m-auto h-7 w-7 text-white" aria-hidden />
                          )}
                          <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                            <Play className="h-6 w-6 fill-white text-white" aria-hidden />
                          </span>
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ink">{pendingMedia.file.name}</p>
                        <p className="text-xs text-muted">
                          {pendingMedia.mediaType === 'image' ? 'Photo' : 'Video'} ·{' '}
                          {formatBytes(pendingMedia.file.size)}
                          {formatDuration(pendingMedia.durationSeconds)
                            ? ` · ${formatDuration(pendingMedia.durationSeconds)}`
                            : ''}
                        </p>
                        <p className="mt-0.5 text-xs text-muted">
                          Add a caption below if you like, then press Send.
                        </p>
                      </div>
                      {!uploading && (
                        <button
                          type="button"
                          onClick={() => clearPendingMedia()}
                          aria-label="Remove attachment"
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-200 hover:text-slate-800"
                        >
                          <X className="h-5 w-5" aria-hidden />
                        </button>
                      )}
                    </div>
                    {uploading && (
                      <div className="mt-3 flex items-center gap-3">
                        <div
                          className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-200"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={uploadProgress ?? 0}
                          aria-label="Upload progress"
                        >
                          <div
                            className="h-full rounded-full bg-royal transition-[width]"
                            style={{ width: `${uploadProgress ?? 0}%` }}
                          />
                        </div>
                        <span className="shrink-0 text-xs font-medium text-muted" aria-live="polite">
                          Uploading… {uploadProgress ?? 0}%
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="shrink-0"
                          onClick={() => uploadXhrRef.current?.abort()}
                        >
                          Cancel
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                <div className="flex gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
                    className="hidden"
                    aria-label="Attach a photo or video"
                    onChange={(e) => void onFileSelected(e)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={uploading || sending || probingMedia}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Attach a photo or video"
                    title="Attach a photo (JPG, PNG, WebP up to 10 MB) or video (MP4, WebM up to 50 MB, 2 minutes)"
                    className="shrink-0 self-end px-2.5"
                  >
                    <Plus className="h-5 w-5" aria-hidden />
                  </Button>
                  <Textarea
                    value={draft}
                    onChange={(e) => onDraftChange(e.target.value)}
                    placeholder={pendingMedia ? 'Add a caption (optional)…' : 'Write a message…'}
                    aria-label={pendingMedia ? 'Add a caption (optional)' : 'Write a message'}
                    rows={2}
                    maxLength={5000}
                    disabled={uploading}
                    className="min-w-0 flex-1"
                  />
                  <Button
                    type="submit"
                    disabled={
                      sending ||
                      uploading ||
                      probingMedia ||
                      (draft.trim().length === 0 && !pendingMedia)
                    }
                    className="shrink-0 self-end"
                  >
                    <Send className="h-4 w-4" aria-hidden />{' '}
                    {uploading ? 'Uploading…' : sending ? 'Sending…' : 'Send'}
                  </Button>
                </div>
                <p className="mt-1 text-right text-xs text-muted">{draft.length}/5000</p>
                {probingMedia && (
                  <p className="mt-1 text-sm text-muted" aria-live="polite">Checking that video…</p>
                )}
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
