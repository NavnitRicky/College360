// Typed fetch client for the College360 backend API (see CONTRACT.md).
// Base URL comes from VITE_API_URL, default http://localhost:8080.
// Never returns fake data: on any failure it throws ApiClientError and the
// UI shows an honest error state instead.

import type {
  CollegeDetail,
  CollegeReviewsResponse,
  CollegeSummary,
  CompareCollege,
  Comment,
  CommunityPost,
  Connection,
  ConnectionPairState,
  ConnectionsResponse,
  Conversation,
  Course,
  Exam,
  Message,
  MessageMediaType,
  MyProfile,
  Paginated,
  ProfileUpdateInput,
  PublicProfile,
  Review,
  SavedComparison,
  Scholarship,
  SkillEndorsement,
  StudentVerification,
  SuggestedMember,
} from './types'

export const API_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ||
  'http://localhost:8080'

export class ApiClientError extends Error {
  status: number
  constructor(message: string, status = 0) {
    super(message)
    this.name = 'ApiClientError'
    this.status = status
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new ApiClientError(
      'Could not reach the College360 server. Check your connection and that the backend is running.',
      0,
    )
  }
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body && typeof (body as { error: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Request failed (${res.status})`
    throw new ApiClientError(msg, res.status)
  }
  return body as T
}

/** Auth header for protected endpoints — Supabase JWT from the auth context. */
export function authHeaders(token: string | null | undefined): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/**
 * GET /api/colleges query params (Discovery module contract).
 * q matches name/city/district/state/university/course/type/exam server-side;
 * the rest are dedicated filters. Booleans are only sent when true.
 */
export interface ListCollegesParams {
  q?: string
  state?: string
  city?: string
  district?: string
  university?: string
  affiliation?: string
  course?: string
  specialization?: string
  type?: string
  exam?: string
  stream?: string
  naac?: string
  /** NIRF rank within this number, e.g. '100' for top 100. */
  nirf?: string
  ugc?: boolean
  aicte?: boolean
  min_fee?: number
  max_fee?: number
  hostel?: boolean
  /** Only colleges with placement data listed. */
  placement?: boolean
  sort?: string
  page?: number
  limit?: number
}

/** Back-compat alias — older callers import CollegeFilters. */
export type CollegeFilters = ListCollegesParams

function toQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v))
  }
  const s = qs.toString()
  return s ? `?${s}` : ''
}

/** Media descriptor sent with POST /conversations/:id/messages. */
export interface MessageMediaInput {
  storage_path: string
  media_type: MessageMediaType
  mime_type: string
  size_bytes: number
  duration_seconds?: number | null
}

/** Signed-upload grant from POST /conversations/:id/media/upload-url. */
export interface MediaUploadGrant {
  storage_path: string
  upload_url: string
  token?: string
  bucket?: string
  media_type: MessageMediaType
  max_bytes?: number
}

export const api = {
  health: () => request<{ ok: boolean }>('/api/health'),

  listColleges: (f: ListCollegesParams = {}) =>
    request<Paginated<CollegeSummary>>(`/api/colleges${toQuery(f as Record<string, string | number | boolean | undefined>)}`),

  getCollege: (slug: string) => request<CollegeDetail>(`/api/colleges/${encodeURIComponent(slug)}`),

  listCourses: (q?: string, category?: string) =>
    request<{ data: Course[] }>(`/api/courses${toQuery({ q, category })}`),

  getCourse: (id: string) => request<Course>(`/api/courses/${encodeURIComponent(id)}`),

  listExams: () => request<{ data: Exam[] }>('/api/exams'),

  getExam: (slug: string) => request<Exam>(`/api/exams/${encodeURIComponent(slug)}`),

  listScholarships: (q?: string, category?: string) =>
    request<{ data: Scholarship[] }>(`/api/scholarships${toQuery({ q, category })}`),

  getScholarship: (id: string) =>
    request<Scholarship>(`/api/scholarships/${encodeURIComponent(id)}`),

  compare: (ids: string[]) =>
    request<{ data: CompareCollege[] }>(`/api/compare${toQuery({ ids: ids.join(',') })}`),

  // --- Protected (Bearer Supabase JWT) ---
  listSaved: (token: string) =>
    request<{ data: CollegeSummary[] }>('/api/saved', { headers: authHeaders(token) }),

  saveCollege: (token: string, college_id: string) =>
    request<{ ok: boolean }>('/api/saved', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ college_id }),
    }),

  unsaveCollege: (token: string, collegeId: string) =>
    request<{ ok: boolean }>(`/api/saved/${encodeURIComponent(collegeId)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  listComparisons: (token: string) =>
    request<{ data: SavedComparison[] }>('/api/comparisons', { headers: authHeaders(token) }),

  saveComparison: (token: string, name: string, college_ids: string[]) =>
    request<SavedComparison>('/api/comparisons', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ name, college_ids }),
    }),

  deleteComparison: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/comparisons/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  // --- Phase 2: student networking ---
  // Students directory (public). See backend/src/routes/students.ts.
  listStudents: (
    f: {
      q?: string
      college_id?: string
      course?: string
      branch?: string
      year?: number
      graduation_year?: number
      member_type?: 'current_student' | 'aspiring_student' | 'passed_out'
      page?: number
      limit?: number
    } = {},
    token?: string | null,
  ) =>
    request<Paginated<PublicProfile>>(
      `/api/students${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      token ? { headers: authHeaders(token) } : undefined,
    ),

  getStudent: (userId: string, token?: string | null) =>
    request<{
      profile: PublicProfile | null
      alumni: PublicProfile | null
      followers_count: number
      following_count: number
      connection_count: number
      skill_endorsements: SkillEndorsement[]
      mutual_connections: { count: number; people: PublicProfile[] } | null
    }>(`/api/students/${encodeURIComponent(userId)}`, token ? { headers: authHeaders(token) } : undefined),

  endorseSkill: (token: string, userId: string, skill: string) =>
    request<{ ok: boolean; skill: string; count: number; endorsed_by_me: boolean }>(
      `/api/students/${encodeURIComponent(userId)}/endorse`,
      { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ skill }) },
    ),

  unendorseSkill: (token: string, userId: string, skill: string) =>
    request<{ ok: boolean; skill: string; count: number; endorsed_by_me: boolean }>(
      `/api/students/${encodeURIComponent(userId)}/unendorse`,
      { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ skill }) },
    ),

  // Own profile (auth). GET returns 404 when the caller has no profile yet.
  getMyProfile: (token: string) =>
    request<MyProfile>('/api/profile/me', { headers: authHeaders(token) }),

  updateMyProfile: (token: string, input: ProfileUpdateInput) =>
    request<MyProfile>('/api/profile/me', {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  // Enrolment verification (auth). GET returns { status: 'none' } when the
  // caller has never requested verification.
  requestVerification: (token: string, input: { college_id?: string | null; document_url?: string | null }) =>
    request<StudentVerification>('/api/verification', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  getMyVerification: (token: string) =>
    request<StudentVerification>('/api/verification/me', { headers: authHeaders(token) }),

  // Connections (auth). status=pending returns { incoming, outgoing };
  // accepted/blocked return { data }.
  listConnections: (token: string, status: 'pending' | 'accepted' | 'blocked' = 'pending') =>
    request<ConnectionsResponse>(`/api/connections${toQuery({ status })}`, {
      headers: authHeaders(token),
    }),

  sendConnectionRequest: (token: string, addressee_id: string, note?: string | null) =>
    request<Connection>('/api/connections', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ addressee_id, ...(note?.trim() ? { note: note.trim() } : {}) }),
    }),

  connectionStatus: (token: string, userId: string) =>
    request<{ state: ConnectionPairState; connection_id: string | null; note?: string | null }>(
      `/api/connections/status/${encodeURIComponent(userId)}`,
      { headers: authHeaders(token) },
    ),

  connectionSuggestions: (token: string, limit = 12) =>
    request<{ data: SuggestedMember[] }>(`/api/connections/suggestions?limit=${limit}`, {
      headers: authHeaders(token),
    }),

  listBlockedUsers: (token: string) =>
    request<{ data: Array<{ id: string; other_user_id: string; other_profile: PublicProfile; created_at?: string }> }>(
      '/api/connections/blocked',
      { headers: authHeaders(token) },
    ),

  blockUser: (token: string, user_id: string) =>
    request<{ ok: boolean; state: string }>('/api/connections/block', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ user_id }),
    }),

  unblockUser: (token: string, user_id: string) =>
    request<{ ok: boolean; state: string }>('/api/connections/unblock', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ user_id }),
    }),

  acceptConnection: (token: string, id: string) =>
    request<Connection>(`/api/connections/${encodeURIComponent(id)}/accept`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  rejectConnection: (token: string, id: string) =>
    request<Connection>(`/api/connections/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  blockConnection: (token: string, id: string) =>
    request<Connection>(`/api/connections/${encodeURIComponent(id)}/block`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  unblockConnection: (token: string, id: string) =>
    request<Connection>(`/api/connections/${encodeURIComponent(id)}/unblock`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  withdrawConnection: (token: string, id: string) =>
    request<Connection>(`/api/connections/${encodeURIComponent(id)}/withdraw`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  removeConnection: (token: string, id: string) =>
    request<Connection>(`/api/connections/${encodeURIComponent(id)}/remove`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  // Conversations (auth, 1:1, accepted connection required to create).
  listConversations: (token: string) =>
    request<{ data: Conversation[] }>('/api/conversations', { headers: authHeaders(token) }),

  createConversation: (token: string, user_id: string) =>
    request<Conversation>('/api/conversations', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ user_id }),
    }),

  listMessages: (token: string, conversationId: string, page = 1, limit = 50) =>
    request<Paginated<Message>>(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages${toQuery({ page, limit })}`,
      { headers: authHeaders(token) },
    ),

  /**
   * Send a text message, a media message, or media with a caption.
   * Back-compat: existing callers pass (token, id, bodyString).
   * Media must already be uploaded via requestMediaUpload + PUT to the
   * signed upload_url; only its storage_path is sent here.
   */
  sendMessage: (
    token: string,
    conversationId: string,
    body?: string | null,
    media?: MessageMediaInput | null,
  ) =>
    request<Message>(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        ...(body?.trim() ? { body } : {}),
        ...(media ? { media } : {}),
      }),
    }),

  /** Ask the backend for a signed upload URL for one chat photo/video. */
  requestMediaUpload: (
    token: string,
    conversationId: string,
    input: {
      file_name: string
      content_type: string
      file_size: number
      duration_seconds?: number | null
    },
  ) =>
    request<MediaUploadGrant>(
      `/api/conversations/${encodeURIComponent(conversationId)}/media/upload-url`,
      {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify(input),
      },
    ),

  /** Fresh signed URL for one media message (Realtime rows lack one). */
  getMediaUrl: (token: string, conversationId: string, messageId: string) =>
    request<{ media_url: string }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/media-url`,
      { headers: authHeaders(token) },
    ),

  // Community feed (public read; token optional — liked/bookmarked flags
  // only appear when logged in). See backend/src/routes/posts.ts.
  listPosts: (
    f: { college_id?: string; course_tag?: string; post_type?: 'discussion' | 'project' | 'question' | 'announcement'; author_id?: string; sort?: 'latest' | 'trending' | 'network'; page?: number; limit?: number } = {},
    token?: string | null,
  ) =>
    request<Paginated<CommunityPost>>(
      `/api/posts${toQuery(f as Record<string, string | number | boolean | undefined>)}`,
      { headers: authHeaders(token) },
    ),

  createPost: (token: string, input: { body: string; college_id?: string | null; course_tag?: string | null; media_url?: string | null; post_type?: 'discussion' | 'project' | 'question' | 'announcement'; visibility?: 'public' | 'connections' }) =>
    request<CommunityPost>('/api/posts', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  deletePost: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/posts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  likePost: (token: string, id: string) =>
    request<{ ok: boolean; like_count: number }>(`/api/posts/${encodeURIComponent(id)}/like`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  unlikePost: (token: string, id: string) =>
    request<{ ok: boolean; like_count: number }>(`/api/posts/${encodeURIComponent(id)}/like`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  bookmarkPost: (token: string, id: string) =>
    request<{ ok: boolean; bookmarked: boolean }>(`/api/posts/${encodeURIComponent(id)}/bookmark`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  unbookmarkPost: (token: string, id: string) =>
    request<{ ok: boolean; bookmarked: boolean }>(`/api/posts/${encodeURIComponent(id)}/bookmark`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  listComments: (postId: string, page = 1, limit = 20, token?: string | null) =>
    request<Paginated<Comment>>(
      `/api/posts/${encodeURIComponent(postId)}/comments${toQuery({ page, limit })}`,
      token ? { headers: authHeaders(token) } : undefined,
    ),

  createComment: (token: string, postId: string, input: { body: string; parent_comment_id?: string | null }) =>
    request<Comment>(`/api/posts/${encodeURIComponent(postId)}/comments`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  sharePost: (token: string, id: string, input: { body?: string | null; visibility?: 'public' | 'connections' } = {}) =>
    request<CommunityPost>(`/api/posts/${encodeURIComponent(id)}/share`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  unsharePost: (token: string, id: string) =>
    request<{ ok: boolean; share_count: number; shared_by_me: boolean }>(
      `/api/posts/${encodeURIComponent(id)}/share`,
      { method: 'DELETE', headers: authHeaders(token) },
    ),

  reportPost: (token: string, postId: string, reason: string) =>
    request<{ ok: boolean }>(`/api/posts/${encodeURIComponent(postId)}/report`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ reason }),
    }),

  createReport: (
    token: string,
    input: { target_type: 'post' | 'user' | 'comment'; target_id: string; reason: string },
  ) =>
    request<{ ok: boolean }>('/api/reports', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  // College reviews (public read). See backend/src/routes/reviews.ts.
  listCollegeReviews: (slug: string, page = 1, limit = 20) =>
    request<CollegeReviewsResponse>(
      `/api/colleges/${encodeURIComponent(slug)}/reviews${toQuery({ page, limit })}`,
    ),

  createCollegeReview: (
    token: string,
    slug: string,
    input: {
      rating: number
      rating_academics?: number | null
      rating_faculty?: number | null
      rating_placements?: number | null
      rating_hostel?: number | null
      rating_mess?: number | null
      rating_infrastructure?: number | null
      rating_campus?: number | null
      rating_student_life?: number | null
      rating_administration?: number | null
      title?: string | null
      body?: string | null
      academic_year?: string | null
    },
  ) =>
    request<Review>(`/api/colleges/${encodeURIComponent(slug)}/reviews`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  /** Helpful vote is a toggle: returns the new count and whether the caller now votes. */
  toggleHelpful: (token: string, reviewId: string) =>
    request<{ helpful_count: number; voted: boolean }>(`/api/reviews/${encodeURIComponent(reviewId)}/helpful`, {
      method: 'POST',
      headers: authHeaders(token),
    }),

  reportReview: (token: string, reviewId: string, reason: string) =>
    request<{ ok: boolean }>(`/api/reviews/${encodeURIComponent(reviewId)}/report`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ reason }),
    }),

  deleteReview: (token: string, reviewId: string) =>
    request<{ ok: boolean }>(`/api/reviews/${encodeURIComponent(reviewId)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),
}
