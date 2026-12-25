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
    const pub = mapPublicProfile(
      student,
      collegeNames.get(student.college_id as string),
      collegeNames.get(student.target_college_id as string),
    );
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

// ---------------------------------------------------------------------------
// Mutual connections (019 networking discovery)
// ---------------------------------------------------------------------------

export interface MutualConnections {
  count: number;
  /** Up to 3 example mutual members as public profiles (for names/avatars). */
  people: Row[];
}

/**
 * Mutual connections between the viewer and each target, batch-computed
 * for a page of Discover cards / a profile header.
 *
 * Definition (documented choice): a member X is a mutual connection of
 * viewer V and target T when BOTH V and T are linked to X, where a link
 * is either following X (student_follows) or an ACCEPTED connection
 * with X (student_connections). The two sources are unioned and
 * de-duplicated, so X counts once even if both link types exist.
 * Pending/rejected/blocked connection rows never create a link.
 *
 * Privacy: X is counted/shown only when X has a PUBLIC profile (public
 * student profile or alumni profile) — private profiles are invisible
 * here exactly as everywhere else, and only the standard public-profile
 * shape is returned (never email/phone). V and T themselves are
 * excluded. When V and T have a BLOCKED connection row between them,
 * no mutuals are reported for that pair.
 *
 * Bounded scans: follow/connection rows for V + targets are capped so a
 * pathological account cannot make Discover unbounded; counts are exact
 * within that cap (far above any realistic page of 12 cards).
 */
const MUTUAL_SCAN_CAP = 5000;

export async function getMutualConnections(
  sb: Sb,
  viewerId: string,
  targetIds: string[],
): Promise<Map<string, MutualConnections>> {
  const out = new Map<string, MutualConnections>();
  const targets = [...new Set(targetIds.filter((id) => id && id !== viewerId))];
  for (const t of targets) out.set(t, { count: 0, people: [] });
  if (targets.length === 0) return out;

  const everyone = [viewerId, ...targets];
  const [followsRes, connectionsRes] = await Promise.all([
    sb.from('student_follows').select('follower_id, following_id').in('follower_id', everyone).limit(MUTUAL_SCAN_CAP),
    sb
      .from('student_connections')
      .select('requester_id, addressee_id, status')
      .in('requester_id', everyone)
      .limit(MUTUAL_SCAN_CAP),
    // Second direction fetched below via addressee; merged in memory.
  ]);
  if (followsRes.error) throw followsRes.error;
  if (connectionsRes.error) throw connectionsRes.error;
  const connectionsByAddressee = await sb
    .from('student_connections')
    .select('requester_id, addressee_id, status')
    .in('addressee_id', everyone)
    .limit(MUTUAL_SCAN_CAP);
  if (connectionsByAddressee.error) throw connectionsByAddressee.error;

  // links: userId -> set of member ids they follow / are connected to.
  const links = new Map<string, Set<string>>();
  const addLink = (from: string, to: string) => {
    if (!links.has(from)) links.set(from, new Set());
    links.get(from)!.add(to);
  };
  for (const row of (followsRes.data ?? []) as Row[]) {
    addLink(row.follower_id as string, row.following_id as string);
  }
  const blockedPairs = new Set<string>();
  const seenConnectionRows = new Set<string>();
  for (const row of [...((connectionsRes.data ?? []) as Row[]), ...((connectionsByAddressee.data ?? []) as Row[])]) {
    const a = row.requester_id as string;
    const b = row.addressee_id as string;
    const key = [a, b].sort().join(':');
    if (seenConnectionRows.has(key)) continue;
    seenConnectionRows.add(key);
    if (row.status === 'blocked') {
      blockedPairs.add(key);
    } else if (row.status === 'accepted') {
      addLink(a, b);
      addLink(b, a);
    }
  }

  const viewerLinks = links.get(viewerId) ?? new Set<string>();
  if (viewerLinks.size === 0) return out;

  // Candidate mutuals per target = intersection, minus the pair itself.
  const mutualIdsByTarget = new Map<string, string[]>();
  const allMutualIds = new Set<string>();
  for (const target of targets) {
    if (blockedPairs.has([viewerId, target].sort().join(':'))) {
      mutualIdsByTarget.set(target, []);
      continue;
    }
    const targetLinks = links.get(target) ?? new Set<string>();
    const mutual = [...viewerLinks].filter(
      (id) => id !== viewerId && id !== target && targetLinks.has(id),
    );
    mutualIdsByTarget.set(target, mutual);
    for (const id of mutual) allMutualIds.add(id);
  }
  if (allMutualIds.size === 0) return out;

  // Privacy filter: only members with a public profile count or show.
  const profiles = await getProfilesByUserIds(sb, [...allMutualIds]);
  const publicIds = new Set<string>();
  for (const [id, pair] of profiles) {
    if ((pair.student && pair.student.is_public !== false) || pair.alumni) publicIds.add(id);
  }
  const collegeNames = await getCollegeNames(
    sb,
    [...profiles.values()].flatMap((p) => [
      p.student?.college_id as string,
      p.student?.target_college_id as string,
      p.alumni?.college_id as string,
    ]),
  );

  for (const target of targets) {
    const mutual = (mutualIdsByTarget.get(target) ?? []).filter((id) => publicIds.has(id));
    // Stable, human order for the example names.
    const people = mutual
      .map((id) => publicProfileFor(id, profiles.get(id), collegeNames))
      .sort((a, b) => String(a.full_name ?? '').localeCompare(String(b.full_name ?? '')));
    out.set(target, { count: mutual.length, people: people.slice(0, 3) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// LinkedIn-style networking (026): blocks, accepted-connection sets, counts
// ---------------------------------------------------------------------------

/** True for "table/column does not exist yet" (migration 026 not run). */
export function isMissingRelationError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  return (
    e.code === '42P01' ||
    e.code === 'PGRST205' ||
    e.code === '42703' ||
    /does not exist|schema cache/i.test(e.message ?? '')
  );
}

/**
 * Ids the viewer has a block relationship with, EITHER direction
 * (user_blocks rows + legacy student_connections status='blocked').
 * Pre-026 (no user_blocks table) this degrades to the legacy source so
 * deploying code before running the migration never breaks reads.
 */
export async function getBlockedUserIds(sb: Sb, userId: string): Promise<Set<string>> {
  const out = new Set<string>();
  const [blocksRes, connReq, connAddr] = await Promise.all([
    sb.from('user_blocks').select('blocker_id, blocked_id').or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`),
    sb.from('student_connections').select('addressee_id').eq('requester_id', userId).eq('status', 'blocked'),
    sb.from('student_connections').select('requester_id').eq('addressee_id', userId).eq('status', 'blocked'),
  ]);
  if (blocksRes.error && !isMissingRelationError(blocksRes.error)) throw blocksRes.error;
  if (connReq.error) throw connReq.error;
  if (connAddr.error) throw connAddr.error;
  for (const r of ((blocksRes.data ?? []) as Row[])) {
    out.add(r.blocker_id === userId ? (r.blocked_id as string) : (r.blocker_id as string));
  }
  for (const r of ((connReq.data ?? []) as Row[])) out.add(r.addressee_id as string);
  for (const r of ((connAddr.data ?? []) as Row[])) out.add(r.requester_id as string);
  out.delete(userId);
  return out;
}

/** True when either user has blocked the other (026 user_blocks or legacy). */
export async function isBlockedBetween(sb: Sb, a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const conn = await findConnectionBetween(sb, a, b);
  if (conn && conn.status === 'blocked') return true;
  const { data, error } = await sb
    .from('user_blocks')
    .select('blocker_id, blocked_id')
    .in('blocker_id', [a, b])
    .in('blocked_id', [a, b]);
  if (error) {
    if (isMissingRelationError(error)) return false;
    throw error;
  }
  return ((data ?? []) as Row[]).some((r) => r.blocker_id !== r.blocked_id);
}

/** Accepted-connection user ids for one member (real rows only). */
export async function getAcceptedConnectionIds(sb: Sb, userId: string): Promise<Set<string>> {
  const [asReq, asAddr] = await Promise.all([
    sb.from('student_connections').select('addressee_id').eq('requester_id', userId).eq('status', 'accepted'),
    sb.from('student_connections').select('requester_id').eq('addressee_id', userId).eq('status', 'accepted'),
  ]);
  if (asReq.error) throw asReq.error;
  if (asAddr.error) throw asAddr.error;
  const out = new Set<string>();
  for (const r of ((asReq.data ?? []) as Row[])) out.add(r.addressee_id as string);
  for (const r of ((asAddr.data ?? []) as Row[])) out.add(r.requester_id as string);
  out.delete(userId);
  return out;
}

/** Real accepted-connection count for a profile header. */
export async function getConnectionCount(sb: Sb, userId: string): Promise<number> {
  return (await getAcceptedConnectionIds(sb, userId)).size;
}
