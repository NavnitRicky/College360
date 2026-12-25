/**
 * Pure helpers for the Discovery/Profile module: shared enums, slug/key
 * normalisation, and dataset-import validation + dedupe.
 *
 * Import model (official-data integration framework): AISHE / UGC / AICTE /
 * NAAC / NIRF / Data.gov.in are NOT assumed to offer a public API. An admin
 * obtains an authorized export, the frontend parses it (CSV/Excel) into
 * rows, and the backend validates + dedupes them here before anything is
 * written. Imports never overwrite existing colleges — duplicates (same
 * normalised name + city, in-file or against the DB) are skipped, and new
 * colleges land as 'pending_review' (migration 016: mandatory super-admin
 * approval before anything is public) with verification_label
 * 'pending_verification'.
 */

export const COLLEGE_TYPES = ['government', 'private', 'deemed', 'autonomous'] as const;
export type CollegeType = (typeof COLLEGE_TYPES)[number];

/**
 * Listing approval lifecycle (migration 016). ONLY 'published' is public;
 * every other status is hidden from the public API and from RLS reads.
 * Status changes happen only through the approval workflow endpoints
 * (review queue approve/reject/request-info/suspend/reinstate, admin
 * create approve-and-publish, super-admin publish/unpublish/archive) —
 * never through a generic PATCH.
 */
export const COLLEGE_STATUSES = [
  'draft',
  'pending_review',
  'published',
  'info_requested',
  'rejected',
  'suspended',
  'archived',
] as const;
export type CollegeStatus = (typeof COLLEGE_STATUSES)[number];

/** Intake channels (migration 016). 'government_import' is reserved. */
export const INTAKE_CHANNELS = [
  'admin_manual',
  'admin_import',
  'owner_submission',
  'government_import',
] as const;
export type IntakeChannel = (typeof INTAKE_CHANNELS)[number];

export const VERIFICATION_LABELS = [
  'verified_official',
  'admin_verified',
  'college_submitted',
  'pending_verification',
  'not_available',
  'outdated',
] as const;

export const VERIFICATION_STATUSES = [
  'officially_verified',
  'independently_corroborated',
  'college_reported',
  'student_reported',
  'pending_verification',
  'outdated',
  'rejected',
  'demo',
] as const;

/**
 * Fee verification statuses trustworthy enough to surface a public
 * starting_fee. Anything else (pending / student-reported / demo / …)
 * yields starting_fee = null — never present unverified fees as fact.
 */
/** verification_label mirror for a verification_status — keep both in sync
 *  on every admin decision so public display never shows a stale label. */
export function verificationLabelForStatus(status: string): string | null {
  switch (status) {
    case 'officially_verified':
    case 'independently_corroborated':
      return 'verified_official';
    case 'college_reported':
      return 'college_submitted';
    case 'pending_verification':
    case 'student_reported':
      return 'pending_verification';
    case 'outdated':
      return 'outdated';
    default:
      return null; // rejected / demo: no positive label
  }
}

export const VERIFIED_FEE_STATUSES: ReadonlySet<string> = new Set([
  'officially_verified',
  'independently_corroborated',
  'college_reported',
]);

export const IMAGE_CATEGORIES = [
  'main_campus',
  'college_building',
  'academic_blocks',
  'classroom',
  'computer_labs',
  'science_labs',
  'library',
  'auditorium',
  'hostel',
  'sports_ground',
  'canteen',
  'cafeteria',
  'gym',
  'swimming_pool',
  'seminar_hall',
  'transportation',
  'campus_events',
  'student_activities',
] as const;

export const NEARBY_PLACE_TYPES = [
  'railway_station',
  'airport',
  'bus_station',
  'hospital',
  'accommodation',
  'other',
] as const;

/** URL slug from free text: lowercase, non-alphanumerics -> single '-'. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

/** Normalised dedupe key for a college: name + city, case/space-insensitive. */
export function collegeKey(name: unknown, city: unknown): string {
  const norm = (v: unknown): string =>
    typeof v === 'string' ? v.trim().toLowerCase().replace(/\s+/g, ' ') : '';
  return `${norm(name)}|${norm(city)}`;
}

/** First free slug for base, given the set of taken slugs (base, base-2, …). */
export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  const root = base || 'college';
  if (!taken.has(root)) return root;
  for (let i = 2; ; i += 1) {
    const candidate = `${root}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

// ---------------------------------------------------------------------------
// Import row validation
// ---------------------------------------------------------------------------

export type ImportRowStatus = 'valid' | 'invalid' | 'duplicate';

export interface ImportRowResult {
  index: number;
  status: ImportRowStatus;
  errors: string[];
  warnings: string[];
  /** Normalised college fields ready to insert; null when invalid. */
  normalized: Record<string, unknown> | null;
}

export interface ImportValidation {
  total: number;
  valid: number;
  invalid: number;
  duplicates: number;
  rows: ImportRowResult[];
}

type RawRow = Record<string, unknown>;

function asTrimmedString(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' ? null : t;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/** Parse a number from a number or numeric string; undefined = absent, null = unparseable. */
function parseNumber(v: unknown): number | null | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[,\s]/g, '');
    if (cleaned === '') return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Parse a boolean from boolean / yes-no / true-false / 1-0; undefined = absent, null = unparseable. */
function parseBoolean(v: unknown): boolean | null | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : null;
  if (typeof v === 'string') {
    const t = v.trim().toLowerCase();
    if (['true', 'yes', 'y', '1'].includes(t)) return true;
    if (['false', 'no', 'n', '0'].includes(t)) return false;
  }
  return null;
}

const TYPE_ALIASES: Record<string, CollegeType> = {
  government: 'government',
  govt: 'government',
  'govt.': 'government',
  public: 'government',
  private: 'private',
  deemed: 'deemed',
  'deemed university': 'deemed',
  'deemed to be university': 'deemed',
  autonomous: 'autonomous',
};

/** Optional free-text fields copied through when present (with aliases). */
const TEXT_FIELD_ALIASES: Array<[string, string[]]> = [
  ['district', ['district']],
  ['address', ['address']],
  ['website', ['website', 'official_website', 'url']],
  ['email', ['email', 'contact_email']],
  ['phone', ['phone', 'contact_phone', 'mobile']],
  ['affiliation', ['affiliation', 'affiliated_to', 'university', 'university_name']],
  ['naac_grade', ['naac_grade', 'naac']],
  ['description', ['description', 'about']],
  ['source_url', ['source_url', 'official_url']],
  ['admission_email', ['admission_email']],
  ['admission_phone', ['admission_phone']],
  ['map_url', ['map_url']],
];

function firstPresent(row: RawRow, keys: string[]): unknown {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
  }
  return undefined;
}

/**
 * Validate + normalise one raw import row. Returns errors (row cannot be
 * imported), warnings (imported with a default the admin should review),
 * and the normalised college object (without slug/status — the caller adds
 * those at commit time).
 */
export function normalizeImportRow(raw: unknown): {
  errors: string[];
  warnings: string[];
  normalized: Record<string, unknown> | null;
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: ['Row must be an object'], warnings, normalized: null };
  }
  const row = raw as RawRow;
  const out: Record<string, unknown> = {};

  const name = asTrimmedString(firstPresent(row, ['name', 'college_name', 'institution_name']));
  const city = asTrimmedString(row.city);
  const state = asTrimmedString(row.state);
  if (!name) errors.push('name is required');
  if (!city) errors.push('city is required');
  if (!state) errors.push('state is required');
  if (name) out.name = name;
  if (city) out.city = city;
  if (state) out.state = state;

  const rawType = asTrimmedString(row.type);
  if (rawType) {
    const mapped = TYPE_ALIASES[rawType.toLowerCase()];
    if (!mapped) {
      errors.push(`type must be one of ${COLLEGE_TYPES.join(', ')} (got "${rawType}")`);
    } else {
      out.type = mapped;
    }
  } else {
    // colleges.type is NOT NULL; imported rows land pending_review for
    // admin approval, so default rather than reject — but flag it loudly.
    out.type = 'private';
    warnings.push('type missing; defaulted to "private" — verify before publishing');
  }

  for (const [field, aliases] of TEXT_FIELD_ALIASES) {
    const v = asTrimmedString(firstPresent(row, aliases));
    if (v) out[field] = v;
  }

  const established = parseNumber(firstPresent(row, ['established_year', 'established', 'year_established']));
  if (established === null) errors.push('established_year must be a number');
  else if (established !== undefined) {
    if (!Number.isInteger(established) || established < 1800 || established > 2100) {
      errors.push('established_year must be a year between 1800 and 2100');
    } else out.established_year = established;
  }

  const nirf = parseNumber(firstPresent(row, ['nirf_rank', 'nirf']));
  if (nirf === null) errors.push('nirf_rank must be a number');
  else if (nirf !== undefined) {
    if (!Number.isInteger(nirf) || nirf <= 0) errors.push('nirf_rank must be a positive integer');
    else out.nirf_rank = nirf;
  }

  const latitude = parseNumber(row.latitude);
  if (latitude === null) errors.push('latitude must be a number');
  else if (latitude !== undefined) {
    if (latitude < -90 || latitude > 90) errors.push('latitude must be between -90 and 90');
    else out.latitude = latitude;
  }
  const longitude = parseNumber(row.longitude);
  if (longitude === null) errors.push('longitude must be a number');
  else if (longitude !== undefined) {
    if (longitude < -180 || longitude > 180) errors.push('longitude must be between -180 and 180');
    else out.longitude = longitude;
  }

  const ugc = parseBoolean(firstPresent(row, ['ugc_recognized', 'ugc']));
  if (ugc === null) errors.push('ugc_recognized must be a boolean (yes/no)');
  else if (ugc !== undefined) out.ugc_recognized = ugc;
  const aicte = parseBoolean(firstPresent(row, ['aicte_approved', 'aicte']));
  if (aicte === null) errors.push('aicte_approved must be a boolean (yes/no)');
  else if (aicte !== undefined) out.aicte_approved = aicte;
  const hostel = parseBoolean(firstPresent(row, ['hostel_available', 'hostel']));
  if (hostel === null) errors.push('hostel_available must be a boolean (yes/no)');
  else if (hostel !== undefined) out.hostel_available = hostel;

  const streamRaw = firstPresent(row, ['stream', 'streams']);
  if (streamRaw !== undefined) {
    const parts = Array.isArray(streamRaw)
      ? streamRaw.map((s) => asTrimmedString(s)).filter((s): s is string => s !== null)
      : typeof streamRaw === 'string'
        ? streamRaw.split(/[,;/]/).map((s) => s.trim()).filter(Boolean)
        : null;
    if (parts === null) errors.push('stream must be an array or comma-separated string');
    else if (parts.length > 0) out.stream = parts;
  }

  return { errors, warnings, normalized: errors.length === 0 ? out : null };
}

/**
 * Validate a whole import file: per-row validation, in-file dedupe (first
 * valid occurrence wins), and dedupe against existing colleges by
 * normalised name + city. Pure — the caller supplies existing keys.
 */
export function validateImportRows(
  rows: unknown[],
  existing: Array<{ name?: unknown; city?: unknown }>,
): ImportValidation {
  const existingKeys = new Set(existing.map((c) => collegeKey(c.name, c.city)));
  const seenInFile = new Set<string>();
  const results: ImportRowResult[] = rows.map((raw, index) => {
    const { errors, warnings, normalized } = normalizeImportRow(raw);
    if (!normalized) {
      return { index, status: 'invalid' as const, errors, warnings, normalized: null };
    }
    const key = collegeKey(normalized.name, normalized.city);
    if (existingKeys.has(key)) {
      return {
        index,
        status: 'duplicate' as const,
        errors: ['A college with this name already exists in this city'],
        warnings,
        normalized,
      };
    }
    if (seenInFile.has(key)) {
      return {
        index,
        status: 'duplicate' as const,
        errors: ['Duplicate of an earlier row in this file (same name + city)'],
        warnings,
        normalized,
      };
    }
    seenInFile.add(key);
    return { index, status: 'valid' as const, errors, warnings, normalized };
  });
  return {
    total: results.length,
    valid: results.filter((r) => r.status === 'valid').length,
    invalid: results.filter((r) => r.status === 'invalid').length,
    duplicates: results.filter((r) => r.status === 'duplicate').length,
    rows: results,
  };
}
