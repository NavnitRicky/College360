/**
 * Cutoffs (Phase 4, brief §19).
 *   GET    /api/cutoffs?college_id&course_id&exam&year — public read,
 *          paginated. Every row carries verification_status + source_url
 *          + academic_year; nothing is ever presented as verified when
 *          it is not.
 *   POST   /api/cutoffs — super admin only (requireAuth +
 *          requireSuperAdmin from middleware/requireAdmin.ts — the
 *          caller's email must be in the comma-separated
 *          SUPER_ADMIN_EMAILS env list), else 403.
 *   DELETE /api/cutoffs/:id — super admin only.
 *
 * Mandatory approval workflow: the public read only returns cutoffs
 * for status='published' colleges (NULL status = pre-013 row/fixture,
 * treated as published, as in colleges.ts); filtering by an
 * unpublished college_id returns the same empty page as an unknown
 * one. POST/DELETE stay super-admin-only and are NOT status-gated, so
 * an admin can prepare cutoff data before a college is approved.
 *
 * The table starts EMPTY and is never seeded: rows exist only when a
 * super admin adds officially published values. The UI shows an honest
 * empty state until then. Writes are gated in this route, not via a
 * public RLS policy (see 008_rls_admissions.sql — no public write
 * policies exist for cutoffs).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { requireSuperAdmin } from '../middleware/requireAdmin';
import {
  b,
  dbErrorStatus,
  httpUrlSchema,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const cutoffsRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

const VERIFICATION_STATUSES = [
  'officially_verified',
  'independently_corroborated',
  'college_reported',
  'student_reported',
  'pending_verification',
  'outdated',
  'rejected',
  'demo',
] as const;

// ---------------------------------------------------------------------------
// GET /api/cutoffs — public read
// ---------------------------------------------------------------------------
const cutoffsQuerySchema = z.object({
  college_id: uuidSchema.optional(),
  course_id: uuidSchema.optional(),
  exam: z.string().trim().max(100).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  ...paginationSchema,
});

cutoffsRouter.get(
  '/cutoffs',
  validateQuery(cutoffsQuerySchema),
  async (req: Request, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const query = q<z.infer<typeof cutoffsQuerySchema>>(req);
    try {
      let builder = sb
        .from('cutoffs')
        .select('*')
        .order('year', { ascending: false })
        .order('cutoff_rank', { ascending: true });
      if (query.college_id) builder = builder.eq('college_id', query.college_id);
      if (query.course_id) builder = builder.eq('course_id', query.course_id);
      if (query.exam) builder = builder.eq('exam', query.exam);
      if (query.year !== undefined) builder = builder.eq('year', query.year);
      const { data, error } = await builder;
      if (error) throw error;
      // Published colleges only. Filtered in memory (cutoffs are a
      // small, admin-curated table) so the paginated total is exact.
      const rows = (data ?? []) as Row[];
      const collegeIds = [...new Set(rows.map((r) => r.college_id as string).filter(Boolean))];
      const published = new Set<string>();
      if (collegeIds.length > 0) {
        const { data: colleges, error: collegesError } = await sb
          .from('colleges')
          .select('id, status')
          .in('id', collegeIds)
          .or('status.eq.published,status.is.null');
        if (collegesError) throw collegesError;
        for (const c of (colleges ?? []) as Row[]) {
          if (!c.status || c.status === 'published') published.add(c.id as string);
        }
      }
      const visible = rows.filter((r) => published.has(r.college_id as string));
      const { from, to } = paginationRange(query.page, query.limit);
      res.json(paginatedResponse(visible.slice(from, to + 1), visible.length, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch cutoffs' });
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/cutoffs — super admin only
// ---------------------------------------------------------------------------
const createCutoffBodySchema = z.object({
  college_id: uuidSchema,
  course_id: uuidSchema.optional().nullable(),
  exam: z.string().trim().min(1).max(100),
  category: z.string().trim().max(100).optional().nullable(),
  year: z.number().int().min(2000).max(2100),
  round: z.string().trim().max(100).optional().nullable(),
  cutoff_rank: z.number().int().positive(),
  source_url: httpUrlSchema.optional().nullable(),
  academic_year: z.string().trim().max(20).optional().nullable(),
  verification_status: z.enum(VERIFICATION_STATUSES).default('pending_verification'),
});

cutoffsRouter.post(
  '/cutoffs',
  requireAuth,
  requireSuperAdmin,
  validateBody(createCutoffBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<z.infer<typeof createCutoffBodySchema>>(req);
    try {
      const { data: college, error: collegeError } = await sb
        .from('colleges')
        .select('id')
        .eq('id', body.college_id)
        .maybeSingle();
      if (collegeError) throw collegeError;
      if (!college) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
      if (body.course_id) {
        const { data: course, error: courseError } = await sb
          .from('courses')
          .select('id')
          .eq('id', body.course_id)
          .maybeSingle();
        if (courseError) throw courseError;
        if (!course) {
          res.status(404).json({ error: 'Course not found' });
          return;
        }
      }
      const { data, error } = await sb
        .from('cutoffs')
        .insert({
          college_id: body.college_id,
          course_id: body.course_id ?? null,
          exam: body.exam,
          category: body.category ?? null,
          year: body.year,
          round: body.round ?? null,
          cutoff_rank: body.cutoff_rank,
          source_url: body.source_url ?? null,
          academic_year: body.academic_year ?? null,
          verification_status: body.verification_status,
        })
        .select()
        .single();
      if (error) throw error;
      res.status(201).json(data);
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create cutoff' });
    }
  },
);

// ---------------------------------------------------------------------------
// DELETE /api/cutoffs/:id — super admin only
// ---------------------------------------------------------------------------
cutoffsRouter.delete(
  '/cutoffs/:id',
  requireAuth,
  requireSuperAdmin,
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const parsed = uuidSchema.safeParse(req.params.id);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid cutoff id' });
      return;
    }
    try {
      const { data, error: loadError } = await sb
        .from('cutoffs')
        .select('id')
        .eq('id', parsed.data)
        .maybeSingle();
      if (loadError) throw loadError;
      if (!data) {
        res.status(404).json({ error: 'Cutoff not found' });
        return;
      }
      const { error } = await sb.from('cutoffs').delete().eq('id', parsed.data);
      if (error) throw error;
      res.json({ ok: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to delete cutoff' });
    }
  },
);
