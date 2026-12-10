/**
 * GET /api/compare?ids=a,b,c — side-by-side college data.
 * Requires 2–5 ids, else 400. Returns { data: CollegeDetail[] } in the
 * order the ids were requested.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { mapCollegeCourse } from '../lib/mappers';
import { dbErrorStatus, serviceUnavailable } from '../middleware/validate';

export const compareRouter = Router();

const compareQuerySchema = z.object({
  ids: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.string().uuid()).min(2, 'Compare requires at least 2 colleges').max(5, 'Compare supports at most 5 colleges')),
});

compareRouter.get('/', async (req: Request, res: Response) => {
  const parsed = compareQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    res.status(400).json({ error: first ? first.message : 'Invalid ids parameter' });
    return;
  }
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const ids = parsed.data.ids;
  try {
    const { data: colleges, error } = await sb.from('colleges').select('*').in('id', ids);
    if (error) throw error;
    const byId = new Map((colleges ?? []).map((c) => [c.id as string, c]));
    const [coursesRes, placementsRes] = await Promise.all([
      sb.from('college_courses').select('*, courses(*)').in('college_id', ids),
      sb.from('placement_reports').select('*').in('college_id', ids).order('academic_year', { ascending: false }),
    ]);
    if (coursesRes.error) throw coursesRes.error;
    if (placementsRes.error) throw placementsRes.error;
    const coursesByCollege = new Map<string, unknown[]>();
    for (const row of coursesRes.data ?? []) {
      const cid = row.college_id as string;
      if (!coursesByCollege.has(cid)) coursesByCollege.set(cid, []);
      // Flatten to the frontend's CollegeCourse shape (see lib/mappers.ts).
      coursesByCollege.get(cid)!.push(mapCollegeCourse(row as Record<string, unknown>));
    }
    const placementsByCollege = new Map<string, unknown[]>();
    for (const row of placementsRes.data ?? []) {
      const cid = row.college_id as string;
      if (!placementsByCollege.has(cid)) placementsByCollege.set(cid, []);
      placementsByCollege.get(cid)!.push(row);
    }
    // Preserve requested order; silently drop ids that do not exist.
    const data = ids
      .filter((id) => byId.has(id))
      .map((id) => ({
        ...byId.get(id),
        courses: coursesByCollege.get(id) ?? [],
        placements: placementsByCollege.get(id) ?? [],
      }));
    res.json({ data });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to compare colleges' });
  }
});
