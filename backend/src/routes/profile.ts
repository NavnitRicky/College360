/**
 * GET /api/profile/me, PUT /api/profile/me — the caller's own student
 * profile. PUT upserts the caller's student_profiles row (one row per
 * user): fields present in the body overwrite, fields absent keep their
 * previous value on update and take defaults on first create.
 * Auth-required (Bearer Supabase JWT).
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { getCollegeNames } from '../lib/networking';
import {
  b,
  dbErrorStatus,
  httpUrlSchema,
  serviceUnavailable,
  uuidSchema,
  validateBody,
} from '../middleware/validate';

export const profileRouter = Router();

profileRouter.use(requireAuth);

profileRouter.get('/me', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const { data, error } = await sb
      .from('student_profiles')
      .select('*')
      .eq('user_id', req.user!.id)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      res.status(404).json({ error: 'Profile not found' });
      return;
    }
    const row = data as Record<string, unknown>;
    const collegeNames = await getCollegeNames(sb, [row.college_id as string]);
    res.json({ ...row, college_name: collegeNames.get(row.college_id as string) ?? null });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch profile' });
  }
});

const profileBodySchema = z.object({
  full_name: z.string().trim().min(1).max(200),
  college_id: uuidSchema.optional().nullable(),
  course: z.string().trim().max(200).optional().nullable(),
  branch: z.string().trim().max(200).optional().nullable(),
  academic_year: z.number().int().min(1).max(6).optional().nullable(),
  graduation_year: z.number().int().min(1900).max(2100).optional().nullable(),
  bio: z.string().trim().max(1000).optional().nullable(),
  skills: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  interests: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  achievements: z.string().trim().max(1000).optional().nullable(),
  avatar_url: httpUrlSchema.optional().nullable(),
  is_public: z.boolean().optional(),
});

type ProfileBody = z.infer<typeof profileBodySchema>;

profileRouter.put('/me', validateBody(profileBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const body = b<ProfileBody>(req);
  try {
    if (body.college_id) {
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
    }
    // Only fields present in the body are sent. On update, unmentioned
    // columns keep their values; on first create they take defaults.
    const patch: Record<string, unknown> = { user_id: req.user!.id };
    for (const [key, value] of Object.entries(body)) {
      if (value !== undefined) patch[key] = value;
    }
    const { data: existing, error: existingError } = await sb
      .from('student_profiles')
      .select('user_id')
      .eq('user_id', req.user!.id)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing) {
      const { data, error } = await sb
        .from('student_profiles')
        .update(patch)
        .eq('user_id', req.user!.id)
        .select()
        .single();
      if (error) throw error;
      res.json(data);
      return;
    }
    const { data, error } = await sb
      .from('student_profiles')
      .insert({ skills: [], interests: [], is_public: true, ...patch })
      .select()
      .single();
    if (error) throw error;
    res.json(data);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to save profile' });
  }
});
