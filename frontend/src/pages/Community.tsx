// /community — public community feed (Phase 2 networking).
// Composer (auth-gated: logged-out users see a sign-in prompt, not a dead
// composer), college + course-tag filters, Latest / Trending sort, post
// cards with like toggle, expandable comment threads with replies,
// bookmark toggle, report dialog, delete for own posts only.
// No fake posts: an empty feed is an honest empty state.
import { useState, type FormEvent } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { COURSE_OPTIONS } from '../lib/options'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark, BookmarkCheck, Flag, Globe, Heart, Link2, Lock, MessageSquare, MessagesSquare, Repeat2, Trash2, Users } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { profileDisplayName } from '../components/ConnectButton'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Badge } from '../components/ui/badge'
import { Dialog } from '../components/ui/dialog'
import type { Comment, CommunityPost } from '../lib/types'

const PAGE_SIZE = 10

export type PostType = 'discussion' | 'project' | 'question' | 'announcement'

export const POST_TYPES: Array<{ value: PostType; label: string }> = [
  { value: 'discussion', label: 'Discussion' },
  { value: 'project', label: 'Project' },
  { value: 'question', label: 'Question' },
  { value: 'announcement', label: 'Announcement' },
]

function timeAgo(iso?: string): string {
  if (!iso) return ''
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function CommentThread({
  post,
  onLoginNeeded,
}: {
  post: CommunityPost
  onLoginNeeded: () => void
}) {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [reportCommentId, setReportCommentId] = useState<string | null>(null)
  const [reportReason, setReportReason] = useState('')
  const [reportedIds, setReportedIds] = useState<Set<string>>(new Set())
  const [replyTo, setReplyTo] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [topDraft, setTopDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const comments = useQuery({
    queryKey: ['comments', post.id, user?.id ?? 'anon'],
    queryFn: async () => api.listComments(post.id, 1, 50, await getToken()),
  })

  const submit = async (body: string, parentId: string | null) => {
    if (!user) {
      onLoginNeeded()
      return
    }
    const token = await getToken()
    if (!token) {
      onLoginNeeded()
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api.createComment(token, post.id, { body, parent_comment_id: parentId })
      setDraft('')
      setTopDraft('')
      setReplyTo(null)
      await queryClient.invalidateQueries({ queryKey: ['comments', post.id] })
      await queryClient.invalidateQueries({ queryKey: ['posts'] })
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Comment could not be posted. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const reportComment = (comment: Comment) => {
    if (!user) {
      onLoginNeeded()
      return
    }
    setReportCommentId(comment.id)
    setReportReason('')
  }

  const submitCommentReport = async (e: FormEvent) => {
    e.preventDefault()
    if (!reportCommentId || !reportReason.trim()) return
    const token = await getToken()
    if (!token) return
    try {
      await api.createReport(token, { target_type: 'comment', target_id: reportCommentId, reason: reportReason.trim() })
      setReportedIds((prev) => new Set(prev).add(reportCommentId))
      setReportCommentId(null)
      setReportReason('')
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Report could not be sent. Please try again.')
      setReportCommentId(null)
    }
  }

  const renderComment = (c: Comment, isReply: boolean) => (
    <div key={c.id} className={isReply ? 'ml-4 border-l-2 border-slate-200 pl-2.5 sm:ml-6 sm:pl-3' : ''}>
      <div className="flex items-start gap-2">
        <ProfileAvatar profile={c.author} size="xs" />
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            <Link to={`/network/${c.author.user_id}`} className="break-words font-semibold text-ink hover:underline">
              {profileDisplayName(c.author)}
            </Link>
            <span className="ml-2 text-xs text-muted">{timeAgo(c.created_at)}</span>
          </p>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-ink [overflow-wrap:anywhere]">{c.body}</p>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {!isReply && (
              <button
                type="button"
                className="inline-flex min-h-9 items-center px-1 text-xs font-semibold text-royal hover:underline sm:min-h-0 sm:px-0"
                onClick={() => {
                  setReplyTo(replyTo === c.id ? null : c.id)
                  setDraft('')
                }}
              >
                Reply
              </button>
            )}
            <button
              type="button"
              className="inline-flex min-h-9 items-center gap-1 px-1 text-xs font-semibold text-muted hover:text-danger sm:min-h-0 sm:px-0"
              onClick={() => reportComment(c)}
              disabled={reportedIds.has(c.id)}
            >
              <Flag className="h-3 w-3" aria-hidden /> {reportedIds.has(c.id) ? 'Reported' : 'Report'}
            </button>
          </div>
          {replyTo === c.id && (
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (draft.trim()) submit(draft.trim(), c.id)
              }}
            >
              <Input
                className="min-w-0 flex-1"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Write a reply…"
                aria-label="Write a reply"
                maxLength={2000}
              />
              <Button type="submit" size="sm" className="min-h-11 shrink-0 self-center sm:min-h-8" disabled={busy || draft.trim().length === 0}>
                Reply
              </Button>
            </form>
          )}
        </div>
      </div>
      {(c.replies ?? []).map((r) => renderComment(r, true))}
    </div>
  )

  if (comments.isPending) return <div className="mt-3"><LoadingSkeleton lines={2} /></div>
  if (comments.isError) {
    return (
      <p className="mt-3 text-sm text-danger">
        Could not load comments.{' '}
        <button type="button" className="inline-flex min-h-9 items-center font-semibold text-royal hover:underline sm:min-h-0" onClick={() => comments.refetch()}>
          Try again
        </button>
      </p>
    )
  }

  return (
    <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
      {comments.data.data.length === 0 ? (
        <p className="text-sm text-muted">No comments yet — be the first to reply.</p>
      ) : (
        comments.data.data.map((c) => renderComment(c, false))
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (topDraft.trim()) submit(topDraft.trim(), null)
        }}
      >
        <Input
          className="min-w-0 flex-1"
          value={topDraft}
          onChange={(e) => setTopDraft(e.target.value)}
          placeholder={user ? 'Write a comment…' : 'Log in to comment'}
          aria-label="Write a comment"
          maxLength={2000}
          onFocus={() => {
            if (!user) onLoginNeeded()
          }}
        />
        <Button type="submit" size="sm" className="min-h-11 shrink-0 self-center sm:min-h-8" disabled={busy || topDraft.trim().length === 0}>
          Comment
        </Button>
      </form>
      {error && (
        <p className="text-sm text-danger" role="alert">{error}</p>
      )}

      <Dialog open={reportCommentId !== null} onClose={() => setReportCommentId(null)} title="Report this comment">
        <form onSubmit={submitCommentReport} className="space-y-3">
          <p className="text-sm text-muted">Reports go to the College360 moderators. Please say briefly what is wrong with this comment.</p>
          <div>
            <label htmlFor="comment-report-reason" className="label">Reason</label>
            <Textarea
              id="comment-report-reason"
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="e.g. Spam, abusive language, false information…"
              maxLength={1000}
              required
            />
          </div>
          <Button type="submit" className="w-full sm:w-auto" disabled={reportReason.trim().length === 0}>Send report</Button>
        </form>
      </Dialog>
    </div>
  )
}

function PostCard({ post, onLoginNeeded }: { post: CommunityPost; onLoginNeeded: () => void }) {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [showComments, setShowComments] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportReason, setReportReason] = useState('')
  const [reportDone, setReportDone] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [liked, setLiked] = useState(post.liked_by_me ?? false)
  const [likeCount, setLikeCount] = useState(post.like_count)
  const [bookmarked, setBookmarked] = useState(post.bookmarked_by_me ?? false)
  const [shareMsg, setShareMsg] = useState<string | null>(null)
  const [repostOpen, setRepostOpen] = useState(false)
  const [repostBody, setRepostBody] = useState('')
  const [repostVisibility, setRepostVisibility] = useState<'public' | 'connections'>('public')
  const [shareCount, setShareCount] = useState(post.share_count ?? 0)
  const [sharedByMe, setSharedByMe] = useState(post.shared_by_me ?? false)

  /** Share copies a real link to this post (anchored on the feed) and
   * uses the native share sheet where the device offers one. A
   * cancelled native share is not an error — nothing is reported. */
  const sharePost = async () => {
    setShareMsg(null)
    const url = `${window.location.origin}/community#post-${post.id}`
    const text = `${profileDisplayName(post.author)} on College360: ${post.body.slice(0, 140)}`
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try {
        await navigator.share({ title: 'College360 community post', text, url })
        return
      } catch {
        // User dismissed the share sheet (or it failed) — fall through
        // to copying the link instead of reporting a fake success.
      }
    }
    try {
      await navigator.clipboard.writeText(url)
      setShareMsg('Link copied to clipboard.')
    } catch {
      setShareMsg(`Copy this link: ${url}`)
    }
  }

  const rootPostId = post.shared_post_id ?? post.id

  const toggleRepost = async () => {
    const token = await requireLogin()
    if (!token) return
    if (!sharedByMe) {
      setRepostOpen(true)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.unsharePost(token, rootPostId)
      setShareCount(res.share_count)
      setSharedByMe(false)
      await queryClient.invalidateQueries({ queryKey: ['posts'] })
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const submitRepost = async () => {
    const token = await requireLogin()
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.sharePost(token, rootPostId, {
        body: repostBody.trim() || null,
        visibility: repostVisibility,
      })
      setShareCount(res.share_count ?? shareCount + 1)
      setSharedByMe(true)
      setRepostOpen(false)
      setRepostBody('')
      await queryClient.invalidateQueries({ queryKey: ['posts'] })
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Repost failed. Please try again.')
      setRepostOpen(false)
    } finally {
      setBusy(false)
    }
  }

  const requireLogin = async (): Promise<string | null> => {
    if (!user) {
      onLoginNeeded()
      return null
    }
    const token = await getToken()
    if (!token) {
      onLoginNeeded()
      return null
    }
    return token
  }

  const toggleLike = async () => {
    const token = await requireLogin()
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      const res = liked ? await api.unlikePost(token, post.id) : await api.likePost(token, post.id)
      setLiked(!liked)
      setLikeCount(res.like_count)
    } catch (e) {
      // 409 (already liked) or 404 (like already removed) — just refresh.
      if (e instanceof ApiClientError && (e.status === 409 || e.status === 404)) {
        await queryClient.invalidateQueries({ queryKey: ['posts'] })
      } else {
        setError(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
      }
    } finally {
      setBusy(false)
    }
  }

  const toggleBookmark = async () => {
    const token = await requireLogin()
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      const res = bookmarked ? await api.unbookmarkPost(token, post.id) : await api.bookmarkPost(token, post.id)
      setBookmarked(res.bookmarked)
    } catch (e) {
      if (e instanceof ApiClientError && (e.status === 409 || e.status === 404)) {
        await queryClient.invalidateQueries({ queryKey: ['posts'] })
      } else {
        setError(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
      }
    } finally {
      setBusy(false)
    }
  }

  const deletePost = async () => {
    const token = await requireLogin()
    if (!token) return
    setDeleteOpen(false)
    setBusy(true)
    try {
      await api.deletePost(token, post.id)
      await queryClient.invalidateQueries({ queryKey: ['posts'] })
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Post could not be deleted. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const submitReport = async (e: FormEvent) => {
    e.preventDefault()
    const token = await requireLogin()
    if (!token) return
    setBusy(true)
    try {
      await api.reportPost(token, post.id, reportReason.trim())
      setReportDone(true)
      setReportOpen(false)
      setReportReason('')
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Report could not be sent. Please try again.')
      setReportOpen(false)
    } finally {
      setBusy(false)
    }
  }

  const isOwn = user?.id === post.author_id

  return (
    <article id={`post-${post.id}`} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 transition-all hover:border-slate-300 hover:shadow-md">
      <div className="flex flex-wrap items-start gap-3">
        <ProfileAvatar profile={post.author} size="sm" />
        <div className="min-w-0 flex-1 basis-44">
          <p className="text-sm">
            <Link to={`/network/${post.author.user_id}`} className="break-words font-semibold text-ink hover:underline">
              {profileDisplayName(post.author)}
            </Link>
            <span className="ml-2 text-xs text-muted">{timeAgo(post.created_at)}</span>
          </p>
          {(post.author.headline || post.author.college_name) && (
            <p className="break-words text-xs text-muted">{post.author.headline || post.author.college_name}</p>
          )}
        </div>
        <span className="flex max-w-full flex-wrap justify-end gap-2 max-sm:order-3 max-sm:w-full max-sm:justify-start max-sm:pl-[52px]">
          {post.post_type && (
            <Badge tone="blue">{post.post_type}</Badge>
          )}
          {post.course_tag && <Badge tone="violet">{post.course_tag}</Badge>}
          {post.visibility === 'connections' ? (
            <Badge tone="amber"><Users className="h-3 w-3" aria-hidden /> Connections only</Badge>
          ) : (
            <Badge tone="outline"><Globe className="h-3 w-3" aria-hidden /> Public</Badge>
          )}
        </span>
      </div>

      {post.body && (
        <p className="mt-3 whitespace-pre-wrap break-words leading-relaxed text-ink [overflow-wrap:anywhere]">{post.body}</p>
      )}
      {post.media_url && (
        <img src={post.media_url} alt="" className="mt-3 max-h-96 w-full rounded-xl object-cover" loading="lazy" />
      )}
      {post.shared_post && (
        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-muted">
            <Repeat2 className="h-3.5 w-3.5" aria-hidden /> Reposted from{' '}
            <Link to={`/network/${post.shared_post.author.user_id}`} className="text-royal hover:underline">
              {profileDisplayName(post.shared_post.author)}
            </Link>
          </p>
          {post.shared_post.body && (
            <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{post.shared_post.body}</p>
          )}
          {post.shared_post.media_url && (
            <img src={post.shared_post.media_url} alt="" className="mt-2 max-h-80 w-full rounded-lg object-cover" loading="lazy" />
          )}
        </div>
      )}
      {post.shared_post_id && !post.shared_post && (
        <p className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-muted">
          The original post is no longer available.
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-1 border-t border-slate-100 pt-3">
        <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8 px-2" disabled={busy} onClick={toggleLike} aria-pressed={liked} aria-label={liked ? 'Unlike this post' : 'Like this post'}>
          <Heart className={`h-4 w-4 ${liked ? 'fill-red-500 text-red-500' : ''}`} aria-hidden />
          {likeCount} {likeCount === 1 ? 'like' : 'likes'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-10 sm:min-h-8 px-2"
          onClick={() => setShowComments((v) => !v)}
          aria-expanded={showComments}
        >
          <MessageSquare className="h-4 w-4" aria-hidden />
          {post.comment_count} {post.comment_count === 1 ? 'comment' : 'comments'}
        </Button>
        <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8 px-2" disabled={busy} onClick={toggleBookmark} aria-pressed={bookmarked} aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark this post'}>
          {bookmarked ? <BookmarkCheck className="h-4 w-4 text-royal" aria-hidden /> : <Bookmark className="h-4 w-4" aria-hidden />}
          {bookmarked ? 'Saved' : 'Save'}
        </Button>
        <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8 px-2" disabled={busy} onClick={toggleRepost} aria-pressed={sharedByMe} aria-label={sharedByMe ? 'Undo repost' : 'Repost this post'}>
          <Repeat2 className={`h-4 w-4 ${sharedByMe ? 'text-royal' : ''}`} aria-hidden />
          {shareCount} {sharedByMe ? 'Reposted' : shareCount === 1 ? 'repost' : 'reposts'}
        </Button>
        <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8 px-2" onClick={sharePost} aria-label="Copy link to this post">
          <Link2 className="h-4 w-4" aria-hidden /> Copy link
        </Button>
        <span className="ml-auto flex flex-wrap justify-end gap-1">
          {reportDone ? (
            <span className="px-2 py-1 text-xs font-semibold text-green-700">Reported — thanks</span>
          ) : (
            <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8 px-2" onClick={() => setReportOpen(true)}>
              <Flag className="h-4 w-4" aria-hidden /> Report
            </Button>
          )}
          {isOwn && (
            <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8 px-2" disabled={busy} onClick={() => setDeleteOpen(true)} aria-label="Delete this post">
              <Trash2 className="h-4 w-4 text-danger" aria-hidden /> Delete
            </Button>
          )}
        </span>
      </div>
      {error && (
        <p className="mt-2 text-sm text-danger" role="alert">{error}</p>
      )}
      {shareMsg && (
        <p className="mt-2 break-all text-sm text-green-700" role="status">{shareMsg}</p>
      )}

      {showComments && <CommentThread post={post} onLoginNeeded={onLoginNeeded} />}

      <Dialog open={repostOpen} onClose={() => setRepostOpen(false)} title="Repost this post">
        <p className="text-sm text-muted">
          Your repost appears in the feed with the original post attached. Add your thoughts (optional).
        </p>
        <div className="mt-3">
          <label htmlFor={`repost-body-${post.id}`} className="label">Your comment (optional)</label>
          <Textarea
            id={`repost-body-${post.id}`}
            value={repostBody}
            onChange={(e) => setRepostBody(e.target.value)}
            placeholder="Why is this worth sharing?"
            maxLength={5000}
            rows={3}
          />
        </div>
        <div className="mt-3">
          <label htmlFor={`repost-visibility-${post.id}`} className="label">Who can see this repost?</label>
          <Select
            id={`repost-visibility-${post.id}`}
            value={post.visibility === 'connections' ? 'connections' : repostVisibility}
            disabled={post.visibility === 'connections'}
            onChange={(e) => setRepostVisibility(e.target.value as 'public' | 'connections')}
          >
            <option value="public">Everyone (public)</option>
            <option value="connections">My connections only</option>
          </Select>
          {post.visibility === 'connections' && (
            <p className="mt-1 flex items-center gap-1 text-xs text-muted">
              <Lock className="h-3 w-3" aria-hidden /> The original is connections-only, so your repost stays connections-only too.
            </p>
          )}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button className="min-h-11 flex-1 sm:min-h-9" disabled={busy} onClick={submitRepost}>
            {busy ? 'Reposting…' : 'Repost'}
          </Button>
          <Button variant="outline" className="min-h-11 flex-1 sm:min-h-9" disabled={busy} onClick={() => setRepostOpen(false)}>
            Cancel
          </Button>
        </div>
      </Dialog>

      <Dialog open={reportOpen} onClose={() => setReportOpen(false)} title="Report this post">
        <form onSubmit={submitReport} className="space-y-3">
          <p className="text-sm text-muted">Reports go to the College360 moderators. Please say briefly what is wrong with this post.</p>
          <div>
            <label htmlFor={`report-reason-${post.id}`} className="label">Reason</label>
            <Textarea
              id={`report-reason-${post.id}`}
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="e.g. Spam, abusive language, false information…"
              maxLength={1000}
              required
            />
          </div>
          <Button type="submit" className="w-full sm:w-auto" disabled={busy || reportReason.trim().length === 0}>
            {busy ? 'Sending…' : 'Send report'}
          </Button>
        </form>
      </Dialog>

      <Dialog open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Delete this post?">
        <p className="text-sm text-muted">This cannot be undone. Comments on this post will be deleted too.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="danger" className="flex-1 sm:flex-none" disabled={busy} onClick={deletePost}>
            {busy ? 'Deleting…' : 'Delete post'}
          </Button>
          <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => setDeleteOpen(false)}>Cancel</Button>
        </div>
      </Dialog>
    </article>
  )
}

export function CommunityPage() {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [collegeId, setCollegeId] = useState('')
  const [courseTag, setCourseTag] = useState('')
  const [postType, setPostType] = useState<PostType | ''>('')
  const [sort, setSort] = useState<'latest' | 'trending' | 'network'>('latest')
  const [page, setPage] = useState(1)
  const [body, setBody] = useState('')
  const [postCollegeId, setPostCollegeId] = useState('')
  const [postCourseTag, setPostCourseTag] = useState('')
  const [postPostType, setPostPostType] = useState<PostType>('discussion')
  const [postVisibility, setPostVisibility] = useState<'public' | 'connections'>('public')
  const [postMediaUrl, setPostMediaUrl] = useState('')
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState<string | null>(null)
  const [loginPrompt, setLoginPrompt] = useState(false)

  const filters = { college_id: collegeId || undefined, course_tag: courseTag.trim() || undefined, post_type: postType || undefined, sort, page, limit: PAGE_SIZE }

  const posts = useQuery({
    queryKey: ['posts', filters],
    queryFn: async () => {
      const token = await getToken()
      return api.listPosts(filters, token)
    },
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-filter'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const submitPost = async (e: FormEvent) => {
    e.preventDefault()
    const text = body.trim()
    if (!text) return
    const token = await getToken()
    if (!token) {
      setLoginPrompt(true)
      return
    }
    setPosting(true)
    setPostError(null)
    try {
      await api.createPost(token, {
        body: text,
        college_id: postCollegeId || null,
        course_tag: postCourseTag.trim() || null,
        post_type: postPostType,
        visibility: postVisibility,
        media_url: postMediaUrl.trim() || null,
      })
      setBody('')
      setPostCollegeId('')
      setPostCourseTag('')
      setPostPostType('discussion')
      setPostVisibility('public')
      setPostMediaUrl('')
      setPage(1)
      await queryClient.invalidateQueries({ queryKey: ['posts'] })
    } catch (err) {
      setPostError(err instanceof ApiClientError ? err.message : 'Post could not be published. Please try again.')
    } finally {
      setPosting(false)
    }
  }

  return (
    <div className="container-x py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Community</h1>
      <p className="mt-1 text-slate-600">Questions, notes and discussions from students across colleges.</p>

      {/* Composer — auth-gated */}
      <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        {user ? (
          <form onSubmit={submitPost} className="space-y-3">
            <label htmlFor="new-post" className="label">Share something with the community</label>
            <Textarea
              id="new-post"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Ask a question, share a note, start a discussion…"
              maxLength={5000}
              rows={3}
            />
            <div className="flex flex-wrap gap-3">
              <Select
                value={postPostType}
                onChange={(e) => setPostPostType(e.target.value as PostType)}
                aria-label="Post type"
                className="sm:w-44"
              >
                {POST_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </Select>
              <Select
                value={postCollegeId}
                onChange={(e) => setPostCollegeId(e.target.value)}
                aria-label="College for this post (optional)"
                className="sm:w-64"
              >
                <option value="">No college selected</option>
                {(colleges.data?.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
              <div className="sm:w-56">
                <OptionSelect value={postCourseTag} onChange={setPostCourseTag} options={COURSE_OPTIONS} placeholder="Course tag (optional)" ariaLabel="Course tag (optional)" />
              </div>
              <Select
                value={postVisibility}
                onChange={(e) => setPostVisibility(e.target.value as 'public' | 'connections')}
                aria-label="Who can see this post"
                className="sm:w-52"
              >
                <option value="public">Everyone (public)</option>
                <option value="connections">My connections only</option>
              </Select>
              <Input
                value={postMediaUrl}
                onChange={(e) => setPostMediaUrl(e.target.value)}
                placeholder="Photo URL (optional) https://…"
                aria-label="Photo URL (optional)"
                inputMode="url"
                className="sm:w-64"
              />
              <Button type="submit" disabled={posting || body.trim().length === 0} className="w-full sm:ml-auto sm:w-auto">
                {posting ? 'Posting…' : 'Post'}
              </Button>
            </div>
            <p className="text-right text-xs text-muted">{body.length}/5000</p>
            {postError && (
              <p className="text-sm text-danger" role="alert">{postError}</p>
            )}
          </form>
        ) : (
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted">Log in to post, like, comment and save posts in the community.</p>
            <div className="flex w-full gap-2 sm:w-auto">
              <Link to="/login" className="flex-1 sm:flex-none"><Button className="w-full sm:w-auto">Log in</Button></Link>
              <Link to="/register" className="flex-1 sm:flex-none"><Button variant="outline" className="w-full sm:w-auto">Create account</Button></Link>
            </div>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Select
          value={collegeId}
          onChange={(e) => {
            setCollegeId(e.target.value)
            setPage(1)
          }}
          aria-label="Filter by college"
          className="sm:w-64"
        >
          <option value="">All colleges</option>
          {(colleges.data?.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </Select>
        <div className="sm:w-56">
          <OptionSelect value={courseTag} onChange={(v) => { setCourseTag(v); setPage(1) }} options={COURSE_OPTIONS} placeholder="All course tags" ariaLabel="Filter by course tag" />
        </div>
        <Select
          value={postType}
          onChange={(e) => {
            setPostType(e.target.value as PostType | '')
            setPage(1)
          }}
          aria-label="Filter by post type"
          className="sm:w-44"
        >
          <option value="">All post types</option>
          {POST_TYPES.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </Select>
        <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
          <label htmlFor="community-sort" className="shrink-0 text-sm font-medium text-ink">Sort by</label>
          <Select
            id="community-sort"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as 'latest' | 'trending' | 'network')
              setPage(1)
            }}
            className="min-w-0 flex-1 sm:w-44 sm:flex-none"
          >
            <option value="latest">Latest</option>
            <option value="network">My network first</option>
            <option value="trending">Trending</option>
          </Select>
        </div>
      </div>

      <p className="mt-4 text-sm text-muted" aria-live="polite">
        {posts.data ? `${posts.data.total} post${posts.data.total === 1 ? '' : 's'}` : ''}
      </p>

      <div className="mt-3 space-y-4">
        {posts.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : posts.isError ? (
          <ErrorState error={posts.error} onRetry={() => posts.refetch()} title="Could not load posts" />
        ) : posts.data.data.length === 0 ? (
          <EmptyState
            title="No posts yet"
            description="Nobody has posted here yet. Be the first to start a discussion."
            icon={<MessagesSquare className="h-6 w-6" aria-hidden />}
          />
        ) : (
          <>
            {posts.data.data.map((p) => (
              <PostCard key={p.id} post={p} onLoginNeeded={() => setLoginPrompt(true)} />
            ))}
            <Pagination page={page} totalPages={posts.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>

      <Dialog open={loginPrompt} onClose={() => setLoginPrompt(false)} title="Log in to join the community">
        <p className="text-sm text-muted">Posting, liking, commenting and saving need a free account.</p>
        <div className="mt-4 flex gap-2">
          <Link to="/login" className="flex-1"><Button className="w-full">Log in</Button></Link>
          <Link to="/register" className="flex-1"><Button variant="outline" className="w-full">Create account</Button></Link>
        </div>
      </Dialog>
    </div>
  )
}
