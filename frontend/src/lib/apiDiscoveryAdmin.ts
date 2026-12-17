// Typed fetch client for the Discovery admin API (/api/discovery-admin):
// college create/edit/publish, per-section CRUD, image uploads, drafts,
// official-data sources, bulk import preview/commit and sync logs.
// Same fetch pattern as ./apiAdmin.ts: base URL from VITE_API_URL,
// ApiClientError on any failure, honest errors instead of fake data.
// Every call needs a Supabase JWT (Bearer), passed in by the caller.
import { API_URL, ApiClientError, authHeaders } from './api'

const BASE = '/api/discovery-admin'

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
        : body && typeof body === 'object' && 'message' in body && typeof (body as { message: unknown }).message === 'string'
          ? (body as { message: string }).message
          : `Request failed (${res.status})`
    throw new ApiClientError(msg, res.status)
  }
  return body as T
}

const enc = encodeURIComponent

// --- Shared shapes -----------------------------------------------------------

export interface DiscoveryMe {
  isSuperAdmin: boolean
  collegeIds: string[]
}

/** College fields accepted by POST/PATCH /colleges. Extra keys pass through. */
export interface CollegeInput {
  name?: string
  slug?: string | null
  type?: string
  stream?: string[] | string | null
  description?: string | null
  campus_overview?: string | null
  about_overview?: string | null
  about_history?: string | null
  about_vision?: string | null
  logo_url?: string | null
  cover_url?: string | null
  participating?: boolean
  hostel_available?: boolean
  address?: string | null
  city?: string
  district?: string | null
  state?: string
  latitude?: number | null
  longitude?: number | null
  map_url?: string | null
  website?: string | null
  phone?: string | null
  email?: string | null
  admission_contact_name?: string | null
  admission_email?: string | null
  admission_phone?: string | null
  affiliation?: string | null
  established_year?: number | null
  naac_grade?: string | null
  nirf_rank?: number | null
  ugc_recognized?: boolean
  aicte_approved?: boolean
  verification_status?: string
  /** Super-admin create only: record approval and publish immediately
   *  (mandatory approval workflow). Ignored/absent = enters review. */
  approve_and_publish?: boolean
  source_url?: string | null
  academic_year?: string | null
  [key: string]: unknown
}

export interface CollegeRecord extends CollegeInput {
  id: string
  name: string
  slug?: string
  city: string
  state: string
  status?: string
  publication_status?: string
  created_at?: string
  updated_at?: string
}

export const SECTION_NAMES = [
  'images',
  'fees',
  'placements',
  'facilities',
  'faculty',
  'rankings',
  'accreditations',
  'links',
  'nearby',
  'documents',
  'verification',
  'courses',
  'admissions',
] as const

export type SectionName = (typeof SECTION_NAMES)[number]

/** One row of a college section. Field names are section-specific. */
export interface SectionRow {
  id?: string
  college_id?: string
  created_at?: string
  updated_at?: string
  [key: string]: unknown
}

export type FullCollege = { college: CollegeRecord } & Record<SectionName, SectionRow[]>

export interface ImageUploadRequest {
  signed_url: string
  storage_path: string
  public_url?: string | null
  token?: string
}

export interface CollegeDraft {
  id: string
  title?: string | null
  college_id?: string | null
  status?: string
  form_data: Record<string, unknown>
  created_at?: string
  updated_at?: string
}

export interface DataSource {
  id: string
  name: string
  source_type?: string | null
  url?: string | null
  description?: string | null
  is_active?: boolean
  last_synced_at?: string | null
  last_sync_at?: string | null
  created_at?: string
  [key: string]: unknown
}

export interface ImportRowInput {
  [key: string]: string | number | boolean | null
}

export interface ImportPreviewRow {
  index: number
  status: string // 'valid' | 'invalid' | 'duplicate' (server-defined)
  errors?: string[]
  normalized?: ImportRowInput
  [key: string]: unknown
}

export interface ImportPreview {
  total: number
  valid: number
  invalid: number
  duplicates: number
  rows: ImportPreviewRow[]
}

export interface ImportCommitResult {
  total?: number
  created?: number
  imported?: number
  drafts_created?: number
  /** Imported colleges now enter the review queue as Pending review. */
  pending_review_created?: number
  queued_for_review?: number
  duplicates?: number
  skipped?: number
  invalid?: number
  log?: SyncLog
  [key: string]: unknown
}

export interface SyncLog {
  id: string
  source_name?: string | null
  academic_year?: string | null
  status?: string | null
  total?: number
  created?: number
  duplicates?: number
  invalid?: number
  message?: string | null
  created_at?: string
  [key: string]: unknown
}

/** Lists may come back as { data: [...] } or a bare array — normalise both. */
function asList<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[]
  if (body && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data)) {
    return (body as { data: T[] }).data
  }
  return []
}

export const discoveryAdminApi = {
  me: (token: string) => request<DiscoveryMe>(`${BASE}/me`, { headers: authHeaders(token) }),

  createCollege: (token: string, input: CollegeInput) =>
    request<CollegeRecord>(`${BASE}/colleges`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  updateCollege: (token: string, id: string, input: CollegeInput) =>
    request<CollegeRecord>(`${BASE}/colleges/${enc(id)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  publishCollege: (token: string, id: string) =>
    request<CollegeRecord>(`${BASE}/colleges/${enc(id)}/publish`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({}),
    }),

  unpublishCollege: (token: string, id: string) =>
    request<CollegeRecord>(`${BASE}/colleges/${enc(id)}/unpublish`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({}),
    }),

  archiveCollege: (token: string, id: string) =>
    request<CollegeRecord>(`${BASE}/colleges/${enc(id)}/archive`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({}),
    }),

  deleteCollege: (token: string, id: string) =>
    request<{ ok: boolean }>(`${BASE}/colleges/${enc(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  getCollegeFull: async (token: string, id: string): Promise<FullCollege> => {
    const body = await request<Record<string, unknown>>(`${BASE}/colleges/${enc(id)}/full`, {
      headers: authHeaders(token),
    })
    const full = { college: body.college as CollegeRecord } as FullCollege
    for (const s of SECTION_NAMES) full[s] = asList<SectionRow>(body[s])
    return full
  },

  // --- Section CRUD ---
  createSectionItem: (token: string, collegeId: string, section: SectionName, row: SectionRow) =>
    request<SectionRow>(`${BASE}/colleges/${enc(collegeId)}/${section}`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(row),
    }),

  updateSectionItem: (
    token: string,
    collegeId: string,
    section: SectionName,
    itemId: string,
    row: SectionRow,
  ) =>
    request<SectionRow>(`${BASE}/colleges/${enc(collegeId)}/${section}/${enc(itemId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify(row),
    }),

  deleteSectionItem: (token: string, collegeId: string, section: SectionName, itemId: string) =>
    request<{ ok: boolean }>(`${BASE}/colleges/${enc(collegeId)}/${section}/${enc(itemId)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  // --- Image upload (signed URL -> PUT file -> confirm) ---
  requestImageUpload: async (
    token: string,
    collegeId: string,
    input: { file_name: string; mime_type: string; file_size: number; category: string },
  ): Promise<ImageUploadRequest> => {
    const purpose = input.category === 'brand' ? 'brand' : 'gallery'
    const raw = await request<Record<string, unknown>>(
      `${BASE}/colleges/${enc(collegeId)}/images/request-upload`,
      {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify(
          purpose === 'brand' ? { ...input, category: undefined, purpose } : { ...input, purpose },
        ),
      },
    )
    return {
      signed_url: String(raw.signed_url ?? raw.upload_url ?? raw.uploadUrl ?? ''),
      storage_path: String(raw.storage_path ?? raw.path ?? ''),
      public_url: (raw.public_url as string | null) ?? null,
      token: raw.token as string | undefined,
    }
  },

  confirmImageUpload: (
    token: string,
    collegeId: string,
    input: { storage_path: string; category: string; caption?: string | null; image_url?: string | null; purpose?: string },
  ) =>
    request<SectionRow>(`${BASE}/colleges/${enc(collegeId)}/images/confirm`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  // --- Drafts ---
  listDrafts: async (token: string): Promise<CollegeDraft[]> =>
    asList<CollegeDraft>(await request<unknown>(`${BASE}/drafts`, { headers: authHeaders(token) })),

  createDraft: (token: string, input: { title?: string; form_data: Record<string, unknown> }) =>
    request<CollegeDraft>(`${BASE}/drafts`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  getDraft: (token: string, id: string) =>
    request<CollegeDraft>(`${BASE}/drafts/${enc(id)}`, { headers: authHeaders(token) }),

  updateDraft: (token: string, id: string, input: { title?: string; form_data: Record<string, unknown> }) =>
    request<CollegeDraft>(`${BASE}/drafts/${enc(id)}`, {
      method: 'PUT',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  deleteDraft: (token: string, id: string) =>
    request<{ ok: boolean }>(`${BASE}/drafts/${enc(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    }),

  publishDraft: (token: string, id: string) =>
    request<CollegeRecord>(`${BASE}/drafts/${enc(id)}/publish`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({}),
    }),

  // --- Official-data sources ---
  listDataSources: async (token: string): Promise<DataSource[]> =>
    asList<DataSource>(await request<unknown>(`${BASE}/data-sources`, { headers: authHeaders(token) })),

  createDataSource: (
    token: string,
    input: { name: string; source_type?: string; url?: string | null; description?: string | null },
  ) =>
    request<DataSource>(`${BASE}/data-sources`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  updateDataSource: (token: string, id: string, input: Partial<DataSource>) =>
    request<DataSource>(`${BASE}/data-sources/${enc(id)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  // --- Bulk import ---
  importPreview: (token: string, input: { source_name: string; academic_year: string; rows: ImportRowInput[] }) =>
    request<ImportPreview>(`${BASE}/import/preview`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  importCommit: (token: string, input: { source_name: string; academic_year: string; rows: ImportRowInput[] }) =>
    request<ImportCommitResult>(`${BASE}/import/commit`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    }),

  listSyncLogs: async (token: string): Promise<SyncLog[]> =>
    asList<SyncLog>(await request<unknown>(`${BASE}/sync-logs`, { headers: authHeaders(token) })),
}

/**
 * Upload one image file for a college: ask the backend for a signed URL
 * (honest 503 surfaces as ApiClientError when the storage bucket is not
 * configured), PUT the file bytes to it, then confirm so the image row is
 * created. Returns the confirmed image row plus the public URL if known.
 */
export async function uploadCollegeImage(
  token: string,
  collegeId: string,
  file: File,
  category: string,
  caption?: string,
): Promise<{ row: SectionRow; publicUrl: string | null }> {
  const grant = await discoveryAdminApi.requestImageUpload(token, collegeId, {
    file_name: file.name,
    mime_type: file.type || 'application/octet-stream',
    file_size: file.size,
    category,
  })
  if (!grant.signed_url) {
    throw new ApiClientError('The server did not return an upload URL. Image storage may not be configured yet.', 503)
  }
  let put: Response
  try {
    put = await fetch(grant.signed_url, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
  } catch {
    throw new ApiClientError('Upload failed — could not reach the storage service. Check your connection and try again.', 0)
  }
  if (!put.ok) {
    throw new ApiClientError(`Upload to storage failed (${put.status}). The signed URL may have expired — try again.`, put.status)
  }
  const row = await discoveryAdminApi.confirmImageUpload(token, collegeId, {
    storage_path: grant.storage_path,
    category: category === 'brand' ? 'main_campus' : category,
    purpose: category === 'brand' ? 'brand' : 'gallery',
    caption: caption?.trim() ? caption.trim() : null,
    image_url: grant.public_url ?? null,
  })
  const publicUrl =
    (typeof row.image_url === 'string' && row.image_url) || grant.public_url || null
  return { row, publicUrl }
}
