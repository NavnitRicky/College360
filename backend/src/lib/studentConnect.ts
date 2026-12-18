/**
 * Verified Student Connect (migrations 017 Stage A + 018 Stage B) — shared helpers.
 *
 * A mentor is public ONLY when verification_status='approved' AND their
 * college is status='published' (the 016 rule; NULL college status =
 * pre-013 row, treated as published, as everywhere else in the backend).
 * Private mentor fields (email, phone, registration_number, documents,
 * review_*) never leave the backend except to the owner / super admin:
 * publicMentor() below is a whitelist mapper, and the table itself is
 * service-role only (RLS on, no policies, no anon/authenticated grants).
 *
 * Money is integer paise everywhere. A NULL price means "not
 * configured" — pricing resolution returns null and premium booking
 * (later stage) must refuse honestly rather than invent a price.
 *
 * Categories are a fixed code constant mirrored by the CHECK on
 * student_connect_pricing.category in migration 017 — keep in sync.
 */
import type { getSupabase } from './supabase';
import {
  normalizeDocuments,
  type Row,
  type SubmissionDocument,
} from './collegeApproval';

export type { Row };
export type Sb = NonNullable<ReturnType<typeof getSupabase>>;

/** Private bucket for mentor verification documents (user-created). */
export const STUDENT_CONNECT_DOCUMENTS_BUCKET = 'student-connect-documents';
export const MAX_STUDENT_CONNECT_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const STUDENT_CONNECT_DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);

export const STUDENT_CONNECT_BUCKET_NOT_READY =
  `Document storage bucket "${STUDENT_CONNECT_DOCUMENTS_BUCKET}" is not set up yet. ` +
  'Create a private bucket with that name in the Supabase dashboard ' +
  '(Storage → New bucket, do NOT make it public), then retry.';

/**
 * Fixed consultation categories — exactly the ten from the product
 * brief, mirrored by the CHECKs in migrations 017 (pricing) and 018
 * (consultations). Keep all three lists in sync.
 */
export const STUDENT_CONNECT_CATEGORIES = [
  'admission_process',
  'course_branch_selection',
  'placements_careers',
  'campus_life',
  'hostel_accommodation',
  'scholarships_fees',
  'faculty_academics',
  'internships',
  'personal_experience',
  'other',
] as const;
export type StudentConnectCategory = (typeof STUDENT_CONNECT_CATEGORIES)[number];

/** Human labels for the brief's categories (frontend display). */
export const STUDENT_CONNECT_CATEGORY_LABELS: Record<StudentConnectCategory, string> = {
  admission_process: 'Admission Process',
  course_branch_selection: 'Course and Branch Selection',
  placements_careers: 'Placements and Career Opportunities',
  campus_life: 'Campus Life',
  hostel_accommodation: 'Hostel and Accommodation',
  scholarships_fees: 'Scholarships and Fees',
  faculty_academics: 'Faculty and Academics',
  internships: 'Internships',
  personal_experience: 'Personal Experience',
  other: 'Other',
};

export const STUDENT_CONNECT_CATEGORY_OPTIONS = STUDENT_CONNECT_CATEGORIES.map((value) => ({
  value,
  label: STUDENT_CONNECT_CATEGORY_LABELS[value],
}));

/** Priced duration models (student_connect_pricing rows / settings prices). */
export const DURATION_MODELS = ['per_minute', 'thirty_min', 'hourly'] as const;
export type DurationModel = (typeof DURATION_MODELS)[number];

/** All consultation duration models, incl. subscription-minute bookings. */
export const CONSULTATION_DURATION_MODELS = [...DURATION_MODELS, 'subscription'] as const;
export type ConsultationDurationModel = (typeof CONSULTATION_DURATION_MODELS)[number];

export const MENTOR_VERIFICATION_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'info_requested',
  'suspended',
] as const;

export const AVAILABILITY_STATUSES = ['available', 'busy', 'offline'] as const;

/**
 * Cap on open-request notification fan-out: an untargeted free-connect
 * request notifies at most this many approved, available, free-enabled
 * mentors of the college (oldest-approved first). The request itself is
 * visible in every eligible mentor's inbox regardless of notification.
 */
export const OPEN_REQUEST_NOTIFY_CAP = 50;

/** True when a college row is public (published, or NULL = pre-013 row). */
export function isPublishedCollegeRow(college: Row | null | undefined): boolean {
  return Boolean(college) && (!college!.status || college!.status === 'published');
}

/** Load a college row by id (any status), or null. */
export async function loadCollege(sb: Sb, collegeId: string): Promise<Row | null> {
  const { data, error } = await sb.from('colleges').select('*').eq('id', collegeId).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** Load a college only when it is public; unpublished = indistinguishable from absent. */
export async function loadPublishedCollege(sb: Sb, collegeId: string): Promise<Row | null> {
  const college = await loadCollege(sb, collegeId);
  return isPublishedCollegeRow(college) ? college : null;
}

/** Public-safe college summary (whitelist; fields absent on a row stay null). */
export function publicCollegeSummary(college: Row): Row {
  const pick = (key: string): unknown => college[key] ?? null;
  return {
    id: college.id,
    name: pick('name'),
    slug: pick('slug'),
    type: pick('type'),
    city: pick('city'),
    state: pick('state'),
    logo_url: pick('logo_url'),
    cover_image_url: pick('cover_image_url'),
  };
}

// ---------------------------------------------------------------------------
// Documents (private bucket; honest null/503 when not set up — same pattern
// as collegeApproval.ts, different bucket)
// ---------------------------------------------------------------------------

type StorageBucket = {
  createSignedUploadUrl: (
    path: string,
    expiresIn: number,
  ) => Promise<{
    data: { signedUrl: string; token: string; path: string } | null;
    error: { message: string } | null;
  }>;
  createSignedUrl?: (
    path: string,
    expiresIn: number,
  ) => Promise<{
    data: { signedUrl: string } | null;
    error: { message: string } | null;
  }>;
};

export function getStudentConnectBucket(sb: Sb): StorageBucket | null {
  const storage = (sb as unknown as { storage?: { from: (b: string) => StorageBucket } }).storage;
  if (!storage || typeof storage.from !== 'function') return null;
  try {
    return storage.from(STUDENT_CONNECT_DOCUMENTS_BUCKET);
  } catch {
    return null;
  }
}

/**
 * Attach a short-lived (1h) signed download URL to each document.
 * download_url is null when storage is unavailable (bucket not created
 * yet) — metadata still returns so owner/admin see what was submitted.
 * Only ever call this for the document owner or a super admin.
 */
export async function mentorDocumentsWithDownloadUrls(
  sb: Sb,
  value: unknown,
): Promise<Array<SubmissionDocument & { download_url: string | null }>> {
  const docs = normalizeDocuments(value);
  const bucket = getStudentConnectBucket(sb);
  return Promise.all(
    docs.map(async (doc) => {
      let downloadUrl: string | null = null;
      if (bucket?.createSignedUrl) {
        try {
          const { data, error } = await bucket.createSignedUrl(doc.storage_path, 3600);
          if (!error && data?.signedUrl) downloadUrl = data.signedUrl;
        } catch {
          downloadUrl = null;
        }
      }
      return { ...doc, download_url: downloadUrl };
    }),
  );
}

// ---------------------------------------------------------------------------
// Mentor mappers
// ---------------------------------------------------------------------------

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export interface AvailabilitySlot {
  day_of_week: number;
  start_time: string;
  end_time: string;
}

export function mapAvailabilitySlot(row: Row): AvailabilitySlot {
  return {
    day_of_week: row.day_of_week as number,
    start_time: String(row.start_time ?? ''),
    end_time: String(row.end_time ?? ''),
  };
}

/** Availability slots for a set of mentor ids, grouped by mentor id. */
export async function getAvailabilityByMentorIds(
  sb: Sb,
  mentorIds: string[],
): Promise<Map<string, AvailabilitySlot[]>> {
  const out = new Map<string, AvailabilitySlot[]>();
  const unique = [...new Set(mentorIds.filter(Boolean))];
  if (unique.length === 0) return out;
  const { data, error } = await sb
    .from('student_connect_availability')
    .select('*')
    .in('mentor_id', unique)
    .order('day_of_week', { ascending: true });
  if (error) throw error;
  for (const row of (data ?? []) as Row[]) {
    const mentorId = row.mentor_id as string;
    const list = out.get(mentorId) ?? [];
    list.push(mapAvailabilitySlot(row));
    out.set(mentorId, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => a.day_of_week - b.day_of_week || a.start_time.localeCompare(b.start_time));
  }
  return out;
}

/**
 * Public-safe mentor payload — WHITELIST ONLY. Never add email, phone,
 * registration_number, documents, user_id or review fields here.
 * `verified` is the badge flag (true only for approved mentors, which
 * is the only kind public endpoints return).
 */
export function publicMentor(
  row: Row,
  opts: { collegeName?: string | null; availability?: AvailabilitySlot[] } = {},
): Row {
  return {
    id: row.id,
    college_id: row.college_id ?? null,
    college_name: opts.collegeName ?? null,
    full_name: row.full_name ?? null,
    photo_url: row.photo_url ?? null,
    course: row.course ?? null,
    branch: row.branch ?? null,
    specialization: row.specialization ?? null,
    current_year: row.current_year ?? null,
    graduation_year: row.graduation_year ?? null,
    expertise: stringArray(row.expertise),
    languages: stringArray(row.languages),
    intro: row.intro ?? null,
    availability_status: row.availability_status ?? 'available',
    availability: opts.availability ?? [],
    rating_avg: typeof row.rating_avg === 'number' ? row.rating_avg : Number(row.rating_avg ?? 0),
    rating_count: row.rating_count ?? 0,
    free_connect_enabled: row.free_connect_enabled !== false,
    premium_enabled: row.premium_enabled !== false,
    verified: row.verification_status === 'approved',
    verification_status: row.verification_status ?? null,
  };
}

/**
 * Owner/admin mentor payload: everything, including private fields.
 * Documents are attached by the caller (with signed URLs) so this stays
 * synchronous; pass `documents` to override the stored jsonb.
 */
export function fullMentor(
  row: Row,
  opts: {
    collegeName?: string | null;
    availability?: AvailabilitySlot[];
    documents?: unknown;
  } = {},
): Row {
  return {
    ...publicMentor(row, opts),
    user_id: row.user_id ?? null,
    email: row.email ?? null,
    phone: row.phone ?? null,
    registration_number: row.registration_number ?? null,
    documents: opts.documents ?? normalizeDocuments(row.documents),
    reviewed_by: row.reviewed_by ?? null,
    reviewed_at: row.reviewed_at ?? null,
    review_reason: row.review_reason ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

// ---------------------------------------------------------------------------
// Verification history (best-effort, logged, never break the action —
// same contract as collegeApproval.writeApprovalEvent)
// ---------------------------------------------------------------------------

export interface MentorEventInput {
  mentorId: string;
  actorId: string | null;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason?: string | null;
  metadata?: Row;
}

export async function writeMentorEvent(sb: Sb, event: MentorEventInput): Promise<void> {
  try {
    const { error } = await sb.from('student_connect_mentor_events').insert({
      mentor_id: event.mentorId,
      actor_id: event.actorId,
      action: event.action,
      from_status: event.fromStatus,
      to_status: event.toStatus,
      reason: event.reason ?? null,
      metadata: event.metadata ?? {},
    });
    if (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to write student connect mentor event', {
        mentorId: event.mentorId,
        action: event.action,
        error: error.message,
      });
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Failed to write student connect mentor event', {
      mentorId: event.mentorId,
      action: event.action,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ---------------------------------------------------------------------------
// Settings (singleton id=1) + pricing resolution
// ---------------------------------------------------------------------------

export interface StudentConnectSettings {
  id: number;
  free_connect_enabled: boolean;
  premium_enabled: boolean;
  sla_hours: number;
  commission_percent: number | null;
  cancellation_policy: string | null;
  refund_policy: string | null;
  per_minute_enabled: boolean;
  thirty_min_enabled: boolean;
  hourly_enabled: boolean;
  subscription_enabled: boolean;
  per_minute_price_paise: number | null;
  thirty_min_price_paise: number | null;
  hourly_price_paise: number | null;
  reminder_minutes_before_deadline: number;
  /** On SLA breach, auto-create a pending refund (018). Default true. */
  sla_breach_auto_refund: boolean;
  created_at: string | null;
  updated_at: string | null;
}

/**
 * Defaults when the settings row is absent (pre-migration database or a
 * fresh test fake). Mirrors the migration 017 column defaults + seed:
 * free/premium on, SLA 4h, prices/commission unconfigured (null).
 */
export function defaultSettings(): StudentConnectSettings {
  return {
    id: 1,
    free_connect_enabled: true,
    premium_enabled: true,
    sla_hours: 4,
    commission_percent: null,
    cancellation_policy: null,
    refund_policy: null,
    per_minute_enabled: true,
    thirty_min_enabled: true,
    hourly_enabled: true,
    subscription_enabled: false,
    per_minute_price_paise: null,
    thirty_min_price_paise: null,
    hourly_price_paise: null,
    reminder_minutes_before_deadline: 60,
    sla_breach_auto_refund: true,
    created_at: null,
    updated_at: null,
  };
}

function normalizeSettings(row: Row | null): StudentConnectSettings {
  const d = defaultSettings();
  if (!row) return d;
  const bool = (v: unknown, fallback: boolean): boolean =>
    typeof v === 'boolean' ? v : fallback;
  const numOrNull = (v: unknown): number | null =>
    typeof v === 'number' ? v : v === null || v === undefined ? null : Number(v);
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    id: 1,
    free_connect_enabled: bool(row.free_connect_enabled, d.free_connect_enabled),
    premium_enabled: bool(row.premium_enabled, d.premium_enabled),
    sla_hours: typeof row.sla_hours === 'number' ? row.sla_hours : d.sla_hours,
    commission_percent: numOrNull(row.commission_percent),
    cancellation_policy: strOrNull(row.cancellation_policy),
    refund_policy: strOrNull(row.refund_policy),
    per_minute_enabled: bool(row.per_minute_enabled, d.per_minute_enabled),
    thirty_min_enabled: bool(row.thirty_min_enabled, d.thirty_min_enabled),
    hourly_enabled: bool(row.hourly_enabled, d.hourly_enabled),
    subscription_enabled: bool(row.subscription_enabled, d.subscription_enabled),
    per_minute_price_paise: numOrNull(row.per_minute_price_paise),
    thirty_min_price_paise: numOrNull(row.thirty_min_price_paise),
    hourly_price_paise: numOrNull(row.hourly_price_paise),
    reminder_minutes_before_deadline:
      typeof row.reminder_minutes_before_deadline === 'number'
        ? row.reminder_minutes_before_deadline
        : d.reminder_minutes_before_deadline,
    sla_breach_auto_refund: bool(row.sla_breach_auto_refund, d.sla_breach_auto_refund),
    created_at: strOrNull(row.created_at),
    updated_at: strOrNull(row.updated_at),
  };
}

/** Current settings (singleton row, or defaults when absent). */
export async function getSettings(sb: Sb): Promise<StudentConnectSettings> {
  const { data, error } = await sb
    .from('student_connect_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  if (error) throw error;
  return normalizeSettings((data as Row | null) ?? null);
}

export interface ResolvedPrice {
  duration_model: DurationModel;
  /** Model switched on in settings. */
  enabled: boolean;
  /** Integer paise, or null when no price is configured anywhere. */
  price_paise: number | null;
  /** Where the price came from; null when unconfigured. */
  source: 'college_category' | 'college' | 'category' | 'global' | 'settings_default' | null;
}

const SETTINGS_PRICE_FIELD: Record<DurationModel, keyof StudentConnectSettings> = {
  per_minute: 'per_minute_price_paise',
  thirty_min: 'thirty_min_price_paise',
  hourly: 'hourly_price_paise',
};
const SETTINGS_ENABLED_FIELD: Record<DurationModel, keyof StudentConnectSettings> = {
  per_minute: 'per_minute_enabled',
  thirty_min: 'thirty_min_enabled',
  hourly: 'hourly_enabled',
};

/**
 * Resolve the display/booking price for every duration model.
 * Order per model: active pricing row college+category > college >
 * category > global (college/category both NULL) > settings default
 * price. Inactive pricing rows never resolve. A model disabled in
 * settings reports enabled=false (its price is still resolved for
 * admin display, but booking must check `enabled`).
 */
export async function resolvePricing(
  sb: Sb,
  settings: StudentConnectSettings,
  collegeId: string | null,
  category: string | null,
): Promise<ResolvedPrice[]> {
  const { data, error } = await sb
    .from('student_connect_pricing')
    .select('*')
    .eq('is_active', true);
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  return DURATION_MODELS.map((model) => {
    const enabled = settings[SETTINGS_ENABLED_FIELD[model]] === true;
    const candidates: Array<{ source: ResolvedPrice['source']; row?: Row }> = [
      {
        source: 'college_category',
        row: rows.find(
          (r) =>
            r.duration_model === model &&
            collegeId !== null &&
            category !== null &&
            r.college_id === collegeId &&
            r.category === category,
        ),
      },
      {
        source: 'college',
        row: rows.find(
          (r) =>
            r.duration_model === model &&
            collegeId !== null &&
            r.college_id === collegeId &&
            (r.category === null || r.category === undefined),
        ),
      },
      {
        source: 'category',
        row: rows.find(
          (r) =>
            r.duration_model === model &&
            category !== null &&
            (r.college_id === null || r.college_id === undefined) &&
            r.category === category,
        ),
      },
      {
        source: 'global',
        row: rows.find(
          (r) =>
            r.duration_model === model &&
            (r.college_id === null || r.college_id === undefined) &&
            (r.category === null || r.category === undefined),
        ),
      },
    ];
    for (const c of candidates) {
      if (c.row && typeof c.row.price_paise === 'number') {
        return { duration_model: model, enabled, price_paise: c.row.price_paise, source: c.source };
      }
    }
    const fallback = settings[SETTINGS_PRICE_FIELD[model]];
    if (typeof fallback === 'number') {
      return { duration_model: model, enabled, price_paise: fallback, source: 'settings_default' };
    }
    return { duration_model: model, enabled, price_paise: null, source: null };
  });
}

/** True when premium booking could honestly be offered (enabled + a configured price). */
export function premiumBookingAvailable(
  settings: StudentConnectSettings,
  pricing: ResolvedPrice[],
): boolean {
  return (
    settings.premium_enabled &&
    pricing.some((p) => p.enabled && p.price_paise !== null)
  );
}
