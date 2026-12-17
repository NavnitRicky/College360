/**
 * GET /api/students — public directory of public student profiles.
 * GET /api/students/:userId — public profile (+ alumni row if any).
 *
 * Only public fields are ever returned (user_id, full_name, college,
 * course, branch, academic_year, graduation_year, bio, skills,
 * interests, achievements, avatar_url, verified) — never email / phone.
 * Profiles with is_public = false are hidden from both endpoints.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { mapAlumniProfile, mapPublicProfile } from '../lib/mappers';
import { getCollegeNames, isPublicCollege } from '../lib/networking';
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
  ...paginationSchema,
});

type ListQuery = z.infer<typeof listQuerySchema>;

studentsRouter.get('/', validateQuery(listQuerySchema), async (req: Request, res: Response) => {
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
      qb = qb.or(`full_name.ilike.%${query.q}%,course.ilike.%${query.q}%,branch.ilike.%${query.q}%`);
    }
    if (query.college_id) qb = qb.eq('college_id', query.college_id);
    if (query.course) qb = qb.ilike('course', query.course);
    if (query.branch) qb = qb.ilike('branch', query.branch);
    if (query.year !== undefined) qb = qb.eq('academic_year', query.year);
    if (query.graduation_year !== undefined) qb = qb.eq('graduation_year', query.graduation_year);
    const { from, to } = paginationRange(query.page, query.limit);
    const { data, error, count } = await qb.order('full_name', { ascending: true }).range(from, to);
    if (error) throw error;
    const rows = (data ?? []) as Record<string, unknown>[];
    const collegeNames = await getCollegeNames(
      sb,
      rows.map((r) => r.college_id as string),
    );
    const profiles = rows
      .map((r) => mapPublicProfile(r, collegeNames.get(r.college_id as string)))
      .filter((p): p is Record<string, unknown> => p !== null);
    res.json(paginatedResponse(profiles, count ?? 0, query.page, query.limit));
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch students' });
  }
});

studentsRouter.get('/:userId', async (req: Request, res: Response) => {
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
      [publicStudent?.college_id as string, alumni?.college_id as string].filter(Boolean),
    );
    res.json({
      profile: publicStudent
        ? mapPublicProfile(publicStudent, collegeNames.get(publicStudent.college_id as string))
        : null,
      alumni: alumni ? mapAlumniProfile(alumni, collegeNames.get(alumni.college_id as string)) : null,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch student' });
  }
});
