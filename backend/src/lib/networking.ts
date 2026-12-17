/**
 * Shared helpers for Phase 2 networking routes: public profile lookups
 * and connection-pair lookups.
 *
 * All joins are done in memory with separate queries (no PostgREST
 * embeds), so the shapes stay explicit and every route reuses the same
 * public-profile logic — in particular, private student profiles
 * (is_public = false) never leak through any endpoint.
 */
import type { getSupabase } from './supabase';
import { mapAlumniProfile, mapPublicProfile, mapUnknownProfile } from './mappers';

type Sb = NonNullable<ReturnType<typeof getSupabase>>;
type Row = Record<string, unknown>;

/**
 * Resolve college ids to display names for public surfaces.
 *
 * Mandatory approval workflow: only status='published' colleges are
 * public (NULL status = pre-013 row/fixture, treated as published, as
 * in colleges.ts), so an unpublished college's name is never returned
 * here — its id is simply absent from the map. Every caller already
 * treats a missing name as null (mapPublicProfile/mapAlumniProfile use
 * `collegeName ?? null`; direct callers use `?? null`), so profiles,
 * posts, mentors, roommates etc. render college_name: null instead of
 * leaking a pending/rejected/suspended college's name. This also
 * applies to a user's own profile view (profile.ts GET /me).
 */
export async function getCollegeNames(sb: Sb, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const names = new Map<string, string>();
  if (unique.length === 0) return names;
  const { data, error } = await sb
    .from('colleges')
    .select('id, name')
    .in('id', unique)
    .or('status.eq.published,status.is.null');
  if (error) throw error;
  for (const row of data ?? []) {
    names.set(row.id as string, row.name as string);
  }
  return names;
}

/**
 * True only when the college exists AND is public (status='published',
 * or NULL status = pre-013 row/fixture, as in getCollegeNames above).
 * Referencing an unpublished college from a public-facing surface
 * (profile, post, roommate listing, verification, mentor profile) is
 * rejected with the same 404 as a missing college, so pending /
 * rejected / suspended colleges stay indistinguishable from absent.
 */
export async function isPublicCollege(sb: Sb, collegeId: string): Promise<boolean> {
  const { data, error } = await sb
    .from('colleges')
    .select('id, status')
    .eq('id', collegeId)
    .maybeSingle();
  if (error) throw error;
  const college = data as Row | null;
  return Boolean(college) && (!college!.status || college!.status === 'published');
}

export interface ProfilePair {
  student: Row | null;
  alumni: Row | null;
}

export async function getProfilesByUserIds(sb: Sb, ids: string[]): Promise<Map<string, ProfilePair>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const out = new Map<string, ProfilePair>();
  if (unique.length === 0) return out;
  for (const id of unique) out.set(id, { student: null, alumni: null });
  const [studentsRes, alumniRes] = await Promise.all([
    sb.from('student_profiles').select('*').in('user_id', unique),
    sb.from('alumni_profiles').select('*').in('user_id', unique),
  ]);
  if (studentsRes.error) throw studentsRes.error;
  if (alumniRes.error) throw alumniRes.error;
  for (const row of studentsRes.data ?? []) {
    const r = row as Row;
    out.set(r.user_id as string, { ...(out.get(r.user_id as string) ?? { student: null, alumni: null }), student: r });
  }
  for (const row of alumniRes.data ?? []) {
    const r = row as Row;
    const cur = out.get(r.user_id as string) ?? { student: null, alumni: null };
    cur.alumni = r;
    out.set(r.user_id as string, cur);
  }
  return out;
}

/**
 * Public-facing profile for a user: the student profile when it exists
 * and is public, else the alumni profile, else a minimal stub (only the
 * user_id plus null fields — never email / phone).
 */
export function publicProfileFor(
  userId: string,
  pair: ProfilePair | undefined,
  collegeNames: Map<string, string>,
): Row {
  const student = pair?.student ?? null;
  if (student) {
    const pub = mapPublicProfile(student, collegeNames.get(student.college_id as string));
    if (pub) return pub;
  }
  const alumni = pair?.alumni ?? null;
  if (alumni) {
    const pub = mapAlumniProfile(alumni, collegeNames.get(alumni.college_id as string));
    if (pub) return pub;
  }
  return mapUnknownProfile(userId);
}

/** The single connection row between two users (either direction), or null. */
export async function findConnectionBetween(sb: Sb, a: string, b: string): Promise<Row | null> {
  const { data, error } = await sb
    .from('student_connections')
    .select('*')
    .in('requester_id', [a, b])
    .in('addressee_id', [a, b]);
  if (error) throw error;
  for (const row of data ?? []) {
    const r = row as Row;
    if (r.requester_id !== r.addressee_id) return r;
  }
  return null;
}
