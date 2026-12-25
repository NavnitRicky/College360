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
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { mapAlumniProfile, mapPublicProfile } from '../lib/mappers';
import { getCollegeNames, getMutualConnections, isPublicCollege } from '../lib/networking';
import { optionalAuth, type AuthedRequest } from '../lib/auth';
import {
  dbErrorStatus,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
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
    const { data, error, count } = await qb.order('full_name', { ascending: true }).range(from, to);
    if (error) throw error;
    const rows = (data ?? []) as Record<string, unknown>[];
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
    res.json(paginatedResponse(profiles, count ?? 0, query.page, query.limit));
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
    const mutuals = req.user
      ? (await getMutualConnections(sb, req.user.id, [parsed.data])).get(parsed.data) ?? null
      : null;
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
      mutual_connections: mutuals,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch student' });
  }
});
