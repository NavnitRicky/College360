/**
 * GET /api/compare?ids=a,b,c — side-by-side college data.
 * Requires 2–5 ids, else 400. Returns { data: CollegeDetail[] } in the
 * order the ids were requested. Unpublished (draft/archived) colleges are
 * dropped like nonexistent ids. Discovery/Profile sections (facilities,
 * links, rankings, accreditations, college_fees, placement_rows,
 * admission_info, scholarships_count) are defensive: empty/null/0 when
 * migration 013 has not run yet.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { mapCollegeCourse } from '../lib/mappers';
import { stripPrivateCollegeFields } from '../lib/collegeApproval';
import { dbErrorStatus, serviceUnavailable } from '../middleware/validate';
import { safeCollegeRowsForIds } from './colleges';

export const compareRouter = Router();

type Row = Record<string, unknown>;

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
    const byId = new Map(
      ((colleges ?? []) as Row[])
        .filter((c) => !c.status || c.status === 'published')
        .map((c) => [c.id as string, c]),
    );
    const presentIds = ids.filter((id) => byId.has(id));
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
      // Flatten to the frontend's CollegeCourse shape (see lib/mappers.ts),
      // carrying the 013 per-offering fields too.
      const r = row as Row;
      coursesByCollege.get(cid)!.push({
        ...mapCollegeCourse(r),
        specialization: r.specialization ?? null,
        admission_process: r.admission_process ?? null,
        entrance_exam: r.entrance_exam ?? null,
        official_url: r.official_url ?? null,
      });
    }
    const placementsByCollege = new Map<string, unknown[]>();
    for (const row of placementsRes.data ?? []) {
      const cid = row.college_id as string;
      if (!placementsByCollege.has(cid)) placementsByCollege.set(cid, []);
      placementsByCollege.get(cid)!.push(row);
    }
    // Discovery/Profile sections, grouped per college (defensive pre-013).
    const [facilities, links, rankings, accreditations, collegeFees, placementRows, admissionInfos, images] =
      await Promise.all([
        safeCollegeRowsForIds(sb, 'college_facilities', presentIds),
        safeCollegeRowsForIds(sb, 'college_links', presentIds),
        safeCollegeRowsForIds(sb, 'college_rankings', presentIds),
        safeCollegeRowsForIds(sb, 'college_accreditations', presentIds),
        safeCollegeRowsForIds(sb, 'college_fees', presentIds),
        safeCollegeRowsForIds(sb, 'college_placements', presentIds),
        safeCollegeRowsForIds(sb, 'admission_information', presentIds),
        safeCollegeRowsForIds(sb, 'college_images', presentIds),
      ]);
    // General scholarships count (no college<->scholarship link table).
    let scholarshipsCount = 0;
    try {
      const { count, error: schError } = await sb
        .from('scholarships')
        .select('id', { count: 'exact', head: true });
      if (!schError) scholarshipsCount = count ?? 0;
    } catch {
      scholarshipsCount = 0;
    }
    // Preserve requested order; silently drop ids that do not exist /
    // are unpublished.
    const data = presentIds.map((id) => {
      const collegeFacilities = facilities.get(id) ?? [];
      return {
        // 016: intake/review fields are private, never public.
        ...stripPrivateCollegeFields(byId.get(id) as Row),
        courses: coursesByCollege.get(id) ?? [],
        placements: placementsByCollege.get(id) ?? [],
        facilities: collegeFacilities,
        facilities_count: collegeFacilities.length,
        images: images.get(id) ?? [],
        links: links.get(id) ?? [],
        rankings: rankings.get(id) ?? [],
        accreditations: accreditations.get(id) ?? [],
        college_fees: collegeFees.get(id) ?? [],
        placement_rows: placementRows.get(id) ?? [],
        admission_info: (admissionInfos.get(id) ?? [])[0] ?? null,
        scholarships_count: scholarshipsCount,
        scholarships_scope: 'general',
      };
    });
    res.json({ data });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to compare colleges' });
  }
});
