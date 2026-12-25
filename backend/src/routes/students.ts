/**
 * GET /api/students — public directory of public student profiles.
 * GET /api/students/:userId — public profile (+ alumni row if any).
 *
 * Only public fields are ever returned (user_id, full_name, college,
 * course, branch, academic_year, graduation_year, bio, skills,
 * interests, achievements, avatar_url, verified) — never email / phone.
 * Profiles with is_public = false are hidden from both endpoints.
 */
import { Router, type Response } from 'express';
import { notify } from '../lib/notifications';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { mapAlumniProfile, mapPublicProfile } from '../lib/mappers';
import {
  findConnectionBetween,
  getBlockedUserIds,
  getCollegeNames,
  getConnectionCount,
  getMutualConnections,
  getProfilesByUserIds,
  isBlockedBetween,
  isMissingRelationError,
  isPublicCollege,
  publicProfileFor,
} from '../lib/networking';
import { optionalAuth, requireAuth, type AuthedRequest } from '../lib/auth';
import {
  b,
  dbErrorStatus,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const studentsRouter = Router();

const listQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  college_id: uuidSchema.optional(),
  course: z.string().trim().max(200).optional(),
  branch: z.string().trim().max(200).optional(),
  year: z.coerce.number().int().min(1).max(6).optional(),
  graduation_year: z.coerce.number().int().min(1900).max(2100).optional(),
  member_type: z.enum(['current_student', 'aspiring_student', 'passed_out']).optional(),
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

studentsRouter.get('/', optionalAuth, validateQuery(listQuerySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const query = q<ListQuery>(req);
  try {
    // Approval workflow: filtering by an unpublished college is empty,
    // never its members.
    if (query.college_id && !(await isPublicCollege(sb, query.college_id))) {
      res.json(paginatedResponse([], 0, query.page, query.limit));
      return;
    }
    let qb = sb.from('student_profiles').select('*', { count: 'exact' }).eq('is_public', true);
    if (query.q) {
      qb = qb.or(
        `full_name.ilike.%${query.q}%,course.ilike.%${query.q}%,branch.ilike.%${query.q}%,target_exam.ilike.%${query.q}%`,
      );
    }
    if (query.college_id) qb = qb.eq('college_id', query.college_id);
    if (query.course) qb = qb.ilike('course', query.course);
    if (query.branch) qb = qb.ilike('branch', query.branch);
    if (query.year !== undefined) qb = qb.eq('academic_year', query.year);
    if (query.graduation_year !== undefined) qb = qb.eq('graduation_year', query.graduation_year);
    if (query.member_type === 'aspiring_student' || query.member_type === 'passed_out')
      qb = qb.eq('member_type', query.member_type);
    // NULL member_type = pre-019 row, which means current student.
    if (query.member_type === 'current_student') {
      qb = qb.or('member_type.eq.current_student,member_type.is.null');
    }
    const { from, to } = paginationRange(query.page, query.limit);
    let rows: Record<string, unknown>[];
    let total: number;
    if (req.user) {
      // Blocked members (either direction) never appear in Discover.
      // Filter in memory so pagination totals stay honest.
      const blockedIds = await getBlockedUserIds(sb, req.user.id);
      const { data, error } = await qb.order('full_name', { ascending: true }).limit(500);
      if (error) throw error;
      const visible = ((data ?? []) as Record<string, unknown>[]).filter(
        (r) => !blockedIds.has(r.user_id as string),
      );
      total = visible.length;
      rows = visible.slice(from, to + 1);
    } else {
      const { data, error, count } = await qb.order('full_name', { ascending: true }).range(from, to);
      if (error) throw error;
      rows = (data ?? []) as Record<string, unknown>[];
      total = count ?? 0;
    }
    const collegeNames = await getCollegeNames(
      sb,
      rows.flatMap((r) => [r.college_id as string, r.target_college_id as string]),
    );
    const profiles = rows
      .map((r) =>
        mapPublicProfile(
          r,
          collegeNames.get(r.college_id as string),
          collegeNames.get(r.target_college_id as string),
        ),
      )
      .filter((p): p is Record<string, unknown> => p !== null);
    // Mutual connections are viewer-relative: only when signed in, and
    // never for the viewer's own card.
    if (req.user) {
      const mutuals = await getMutualConnections(
        sb,
        req.user.id,
        profiles.map((p) => p.user_id as string),
      );
      for (const p of profiles) {
        const m = mutuals.get(p.user_id as string);
        if (m) p.mutual_connections = m;
      }
    }
    res.json(paginatedResponse(profiles, total, query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch students' });
  }
});

studentsRouter.get('/:userId', optionalAuth, async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const parsed = uuidSchema.safeParse(req.params.userId);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user id' });
    return;
  }
  try {
    const [studentRes, alumniRes] = await Promise.all([
      sb.from('student_profiles').select('*').eq('user_id', parsed.data).maybeSingle(),
      sb.from('alumni_profiles').select('*').eq('user_id', parsed.data).maybeSingle(),
    ]);
    if (studentRes.error) throw studentRes.error;
    if (alumniRes.error) throw alumniRes.error;
    const student = studentRes.data as Record<string, unknown> | null;
    const alumni = alumniRes.data as Record<string, unknown> | null;
    // A private student profile is hidden; the alumni row (always public)
    // can still be shown on its own.
    const publicStudent = student && student.is_public !== false ? student : null;
    if (!publicStudent && !alumni) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    const collegeNames = await getCollegeNames(
      sb,
      [
        publicStudent?.college_id as string,
        publicStudent?.target_college_id as string,
        alumni?.college_id as string,
      ].filter(Boolean),
    );
    // Public follow counts power the clickable Followers/Following lists
    // on the profile page (visible logged-out and on your own profile,
    // where the follow-status endpoint does not apply).
    const [followersRes, followingRes] = await Promise.all([
      sb.from('student_follows').select('id', { count: 'exact', head: true }).eq('following_id', parsed.data),
      sb.from('student_follows').select('id', { count: 'exact', head: true }).eq('follower_id', parsed.data),
    ]);
    if (followersRes.error) throw followersRes.error;
    if (followingRes.error) throw followingRes.error;
    // A blocked pair cannot view each other's profile (026): same 404
    // as a private/missing profile, so blocking leaks nothing.
    if (req.user && req.user.id !== parsed.data && (await isBlockedBetween(sb, req.user.id, parsed.data))) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    const mutuals = req.user
      ? (await getMutualConnections(sb, req.user.id, [parsed.data])).get(parsed.data) ?? null
      : null;
    const connectionCount = await getConnectionCount(sb, parsed.data);
    // Skill endorsements (026): real rows, grouped by skill. Pre-migration
    // the table is absent and this is honestly empty.
    const skillEndorsements: Array<Record<string, unknown>> = [];
    {
      const { data: endRows, error: endErr } = await sb
        .from('skill_endorsements')
        .select('*')
        .eq('profile_user_id', parsed.data)
        .order('created_at', { ascending: false })
        .limit(500);
      if (endErr && !isMissingRelationError(endErr)) throw endErr;
      const rows = (endRows ?? []) as Record<string, unknown>[];
      const endorserIds = [...new Set(rows.map((r) => r.endorser_id as string))];
      const endorserProfiles = await getProfilesByUserIds(sb, endorserIds);
      const endorserColleges = await getCollegeNames(
        sb,
        [...endorserProfiles.values()].flatMap((pp) => [
          pp.student?.college_id as string,
          pp.student?.target_college_id as string,
          pp.alumni?.college_id as string,
        ]),
      );
      const bySkill = new Map<string, Record<string, unknown>[]>();
      for (const r of rows) {
        const key = String(r.skill);
        bySkill.set(key, [...(bySkill.get(key) ?? []), r]);
      }
      const listedSkills = publicStudent && publicStudent.member_type !== 'aspiring_student'
        ? ((publicStudent.skills as string[]) ?? [])
        : [];
      for (const skill of listedSkills) {
        const list = bySkill.get(skill) ?? [];
        skillEndorsements.push({
          skill,
          count: list.length,
          endorsed_by_me: req.user ? list.some((r) => r.endorser_id === req.user!.id) : false,
          endorsers: list.slice(0, 5).map((r) =>
            publicProfileFor(
              r.endorser_id as string,
              endorserProfiles.get(r.endorser_id as string),
              endorserColleges,
            ),
          ),
        });
      }
    }
    res.json({
      profile: publicStudent
        ? mapPublicProfile(
            publicStudent,
            collegeNames.get(publicStudent.college_id as string),
            collegeNames.get(publicStudent.target_college_id as string),
          )
        : null,
      alumni: alumni ? mapAlumniProfile(alumni, collegeNames.get(alumni.college_id as string)) : null,
      followers_count: followersRes.count ?? 0,
      following_count: followingRes.count ?? 0,
      connection_count: connectionCount,
      skill_endorsements: skillEndorsements,
      mutual_connections: mutuals,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch student' });
  }
});

// ---------------------------------------------------------------------------
// Skill endorsements (026): accepted connections only, listed skills only.
// ---------------------------------------------------------------------------
const endorseBodySchema = z.object({ skill: z.string().trim().min(1).max(100) });

async function endorsementTarget(
  sb: NonNullable<ReturnType<typeof getSupabase>>,
  me: string,
  targetId: string,
  skillInput: string,
): Promise<{ skill: string } | { status: number; error: string }> {
  if (targetId === me) return { status: 400, error: 'You cannot endorse your own skills' };
  const { data, error } = await sb
    .from('student_profiles')
    .select('user_id, full_name, skills, is_public, member_type')
    .eq('user_id', targetId)
    .maybeSingle();
  if (error) throw error;
  const target = data as Record<string, unknown> | null;
  if (!target || target.is_public === false) return { status: 404, error: 'Student not found' };
  if (await isBlockedBetween(sb, me, targetId)) {
    return { status: 404, error: 'Student not found' };
  }
  const skills = target.member_type === 'aspiring_student' ? [] : ((target.skills as string[]) ?? []);
  const skill = skills.find((x) => x.trim().toLowerCase() === skillInput.trim().toLowerCase());
  if (!skill) return { status: 400, error: 'That skill is not listed on this profile' };
  const conn = await findConnectionBetween(sb, me, targetId);
  if (!conn || conn.status !== 'accepted') {
    return { status: 403, error: 'Only connections can endorse skills. Connect first.' };
  }
  return { skill };
}

studentsRouter.post(
  '/:userId/endorse',
  requireAuth,
  validateBody(endorseBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const parsed = uuidSchema.safeParse(req.params.userId);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid user id' });
      return;
    }
    const me = req.user!.id;
    const { skill: skillInput } = b<{ skill: string }>(req);
    try {
      const target = await endorsementTarget(sb, me, parsed.data, skillInput);
      if ('error' in target) {
        res.status(target.status).json({ error: target.error });
        return;
      }
      const { error } = await sb.from('skill_endorsements').insert({
        profile_user_id: parsed.data,
        endorser_id: me,
        skill: target.skill,
      });
      if (error) {
        if (error.code === '23505') {
          res.status(409).json({ error: 'You have already endorsed this skill' });
          return;
        }
        if (isMissingRelationError(error)) {
          res.status(503).json({ error: 'Endorsements are not available yet — migration 026 has not been run.' });
          return;
        }
        throw error;
      }
      const { data: mine } = await sb
        .from('student_profiles')
        .select('full_name')
        .eq('user_id', me)
        .maybeSingle();
      const myName = (mine as Record<string, unknown> | null)?.full_name;
      await notify(sb, parsed.data, {
        type: 'skill_endorsement',
        title: 'New skill endorsement',
        body: `${typeof myName === 'string' && myName.trim() ? myName.trim() : 'A connection'} endorsed you for ${target.skill}.`,
        link: `/network/${parsed.data}`,
        metadata: { skill: target.skill, from_user_id: me },
      });
      const { data: rows, error: countErr } = await sb
        .from('skill_endorsements')
        .select('id')
        .eq('profile_user_id', parsed.data)
        .eq('skill', target.skill);
      if (countErr) throw countErr;
      res.status(201).json({ ok: true, skill: target.skill, count: (rows ?? []).length, endorsed_by_me: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to endorse skill' });
    }
  },
);

studentsRouter.post(
  '/:userId/unendorse',
  requireAuth,
  validateBody(endorseBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const parsed = uuidSchema.safeParse(req.params.userId);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid user id' });
      return;
    }
    const me = req.user!.id;
    const { skill: skillInput } = b<{ skill: string }>(req);
    try {
      const { data, error } = await sb
        .from('skill_endorsements')
        .delete()
        .eq('profile_user_id', parsed.data)
        .eq('endorser_id', me)
        .ilike('skill', skillInput.trim())
        .select('id, skill');
      if (error) {
        if (isMissingRelationError(error)) {
          res.status(503).json({ error: 'Endorsements are not available yet — migration 026 has not been run.' });
          return;
        }
        throw error;
      }
      if (!data || data.length === 0) {
        res.status(404).json({ error: 'Endorsement not found' });
        return;
      }
      const skill = (data[0] as Record<string, unknown>).skill as string;
      const { data: rows, error: countErr } = await sb
        .from('skill_endorsements')
        .select('id')
        .eq('profile_user_id', parsed.data)
        .eq('skill', skill);
      if (countErr) throw countErr;
      res.json({ ok: true, skill, count: (rows ?? []).length, endorsed_by_me: false });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to remove endorsement' });
    }
  },
);
