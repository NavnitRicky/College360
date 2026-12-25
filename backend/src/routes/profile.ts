/**
 * GET /api/profile/me, PUT /api/profile/me — the caller's own student
 * profile. PUT upserts the caller's student_profiles row (one row per
 * user): fields present in the body overwrite, fields absent keep their
 * previous value on update and take defaults on first create.
 * Auth-required (Bearer Supabase JWT).
 *
 * Photo upload (Audit + Redesign):
 *   POST /api/profile/me/photo/request-upload — validate the file
 *        (image/jpeg, image/png, image/webp only, <= 5 MB) and return a
 *        signed upload URL for the PUBLIC bucket `profile-photos`
 *        (create it in the dashboard first: Storage -> New bucket ->
 *        name `profile-photos` -> PUBLIC bucket). Path is
 *        `<userId>/<uuid>.<ext>`, 1-hour expiry. 503 with a clear
 *        message when the bucket is missing.
 *   POST /api/profile/me/photo/confirm — body { path }; validates the
 *        path starts with the caller's own userId and updates avatar_url
 *        on student_profiles AND alumni_profiles when present.
 */
import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { getCollegeNames, isMissingRelationError, isPublicCollege } from '../lib/networking';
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
    const collegeNames = await getCollegeNames(sb, [
      row.college_id as string,
      row.target_college_id as string,
    ]);
    res.json({
      ...row,
      college_name: collegeNames.get(row.college_id as string) ?? null,
      target_college_name: collegeNames.get(row.target_college_id as string) ?? null,
    });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch profile' });
  }
});

const profileBodySchema = z.object({
  // Optional: registration already captured the name (user_metadata),
  // so profile completion must not ask for it again.
  full_name: z.string().trim().min(1).max(200).optional(),
  college_id: uuidSchema.optional().nullable(),
  course: z.string().trim().max(200).optional().nullable(),
  branch: z.string().trim().max(200).optional().nullable(),
  academic_year: z.number().int().min(1).max(6).optional().nullable(),
  graduation_year: z.number().int().min(1900).max(2100).optional().nullable(),
  bio: z.string().trim().max(1000).optional().nullable(),
  // 026 LinkedIn-style rich profile: headline + About + cover banner.
  // Optional for every member type (aspiring included, never required).
  headline: z.string().trim().max(120).optional().nullable(),
  about: z.string().trim().max(2000).optional().nullable(),
  cover_url: httpUrlSchema.optional().nullable(),
  skills: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  interests: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  achievements: z.string().trim().max(1000).optional().nullable(),
  avatar_url: httpUrlSchema.optional().nullable(),
  is_public: z.boolean().optional(),
  // 019/022 networking discovery: aspiring students are discoverable with a
  // target college / exam instead of an enrolled college. member_type
  // is a self-description only — never a role or verification claim.
  member_type: z.enum(['current_student', 'aspiring_student', 'passed_out']).optional(),
  target_college_id: uuidSchema.optional().nullable(),
  target_exam: z.string().trim().min(1).max(100).optional().nullable(),
  expected_admission_year: z.number().int().min(2000).max(2100).optional().nullable(),
  current_position: z.string().trim().max(200).optional().nullable(),
  company: z.string().trim().max(200).optional().nullable(),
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
    const { data: existing, error: existingError } = await sb
      .from('student_profiles')
      .select('user_id, full_name, college_id, target_college_id, member_type')
      .eq('user_id', req.user!.id)
      .maybeSingle();
    if (existingError) throw existingError;
    // Approval workflow: a NEW college reference must be a published
    // college (unpublished = 404, indistinguishable from missing).
    // Keeping the college already on the profile is allowed even if it
    // has since been suspended — its name/id are hidden on public
    // surfaces (getCollegeNames + mappers) until it is published again.
    if (body.college_id && body.college_id !== (existing as { college_id?: string } | null)?.college_id) {
      if (!(await isPublicCollege(sb, body.college_id))) {
        res.status(404).json({ error: 'College not found' });
        return;
      }
    }
    // Same published-only rule for a NEW target college reference.
    if (
      body.target_college_id &&
      body.target_college_id !== (existing as { target_college_id?: string } | null)?.target_college_id
    ) {
      if (!(await isPublicCollege(sb, body.target_college_id))) {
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
    // De-duplicate skills/interests case-insensitively, keeping the
    // member's first spelling and order (limits enforced by the schema).
    for (const key of ['skills', 'interests'] as const) {
      const arr = patch[key];
      if (Array.isArray(arr)) {
        const seen = new Set<string>();
        patch[key] = arr.filter((item) => {
          const norm = String(item).trim().toLowerCase();
          if (!norm || seen.has(norm)) return false;
          seen.add(norm);
          return true;
        });
      }
    }
    // Member-type-first logic (server-enforced, never trust the form):
    // aspiring = no enrolled college; current/passed_out = own college
    // required, no target fields. Switching type clears irrelevant fields.
    const existingRow = existing as { full_name?: string | null; college_id?: string | null; member_type?: string } | null;
    // Name/type captured at registration persist: completion save does
    // not require re-entering them.
    if (!patch.full_name) {
      const metaName = req.user!.user_metadata?.full_name;
      patch.full_name = existingRow?.full_name
        ?? (typeof metaName === 'string' && metaName.trim() ? metaName.trim().slice(0, 200) : undefined);
      if (!patch.full_name) {
        res.status(400).json({ error: 'Please enter your full name.' });
        return;
      }
    }
    const metaRole = req.user!.user_metadata?.role;
    const typeFromRegistration = metaRole === 'current_student' ? 'current_student'
      : metaRole === 'alumni' ? 'passed_out'
      : metaRole === 'student' ? 'aspiring_student' : undefined;
    const memberType = (patch.member_type as string | undefined) ?? existingRow?.member_type ?? typeFromRegistration ?? 'current_student';
    patch.member_type = memberType;
    if (memberType === 'aspiring_student') {
      patch.college_id = null;
      patch.academic_year = null;
      patch.graduation_year = null;
      patch.branch = null;
      patch.current_position = null;
      patch.company = null;
      // Aspiring profile = exam / admission year / course / target
      // college / interests. Skills & achievements are not asked.
      patch.skills = [];
      patch.achievements = null;
    } else {
      patch.target_college_id = null;
      patch.target_exam = null;
      patch.expected_admission_year = null;
      if (memberType === 'current_student') {
        patch.current_position = null;
        patch.company = null;
      } else {
        patch.academic_year = null;
      }
      const effectiveCollege = 'college_id' in patch ? patch.college_id : existingRow?.college_id;
      if (!effectiveCollege) {
        res.status(400).json({
          error: memberType === 'passed_out'
            ? 'Select the college you graduated from.'
            : 'Select your college. If you are preparing for admission, choose Aspiring student instead.',
        });
        return;
      }
    }
    // Pre-026 databases have no headline/about/cover_url columns: if the
    // member actually set one, say so honestly; otherwise retry without
    // the new fields so profile saving never breaks before the migration.
    const stripNewFields = (row: Record<string, unknown>) => {
      const copy = { ...row };
      delete copy.headline;
      delete copy.about;
      delete copy.cover_url;
      return copy;
    };
    const hasNewFieldValue = ['headline', 'about', 'cover_url'].some(
      (k) => typeof patch[k] === 'string' && (patch[k] as string).trim() !== '',
    );
    if (existing) {
      let res2 = await sb
        .from('student_profiles')
        .update(patch)
        .eq('user_id', req.user!.id)
        .select()
        .single();
      if (res2.error && isMissingRelationError(res2.error)) {
        if (hasNewFieldValue) {
          res.status(503).json({
            error: 'Headline/About/cover are not available yet — migration 026 has not been run.',
          });
          return;
        }
        res2 = await sb
          .from('student_profiles')
          .update(stripNewFields(patch))
          .eq('user_id', req.user!.id)
          .select()
          .single();
      }
      if (res2.error) throw res2.error;
      res.json(res2.data);
      return;
    }
    let insertRes = await sb
      .from('student_profiles')
      .insert({ skills: [], interests: [], is_public: true, ...patch })
      .select()
      .single();
    if (insertRes.error && isMissingRelationError(insertRes.error)) {
      if (hasNewFieldValue) {
        res.status(503).json({
          error: 'Headline/About/cover are not available yet — migration 026 has not been run.',
        });
        return;
      }
      insertRes = await sb
        .from('student_profiles')
        .insert(stripNewFields({ skills: [], interests: [], is_public: true, ...patch }))
        .select()
        .single();
    }
    if (insertRes.error) throw insertRes.error;
    res.json(insertRes.data);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to save profile' });
  }
});

// ---------------------------------------------------------------------------
// Profile photo — signed upload + confirm (Audit + Redesign)
// ---------------------------------------------------------------------------
const PROFILE_PHOTO_BUCKET = 'profile-photos';
const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB
const PHOTO_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

type StorageBucket = {
  createSignedUploadUrl: (
    path: string,
    expiresIn: number,
  ) => Promise<{
    data: { signedUrl: string; token: string; path: string } | null;
    error: { message: string } | null;
  }>;
};

function getStorageBucket(
  sb: NonNullable<ReturnType<typeof getSupabase>>,
  bucket: string,
): StorageBucket | null {
  const storage = (sb as unknown as { storage?: { from: (b: string) => StorageBucket } }).storage;
  if (!storage || typeof storage.from !== 'function') return null;
  try {
    return storage.from(bucket);
  } catch {
    return null;
  }
}

const photoRequestBodySchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(100),
  size: z.number().int().positive(),
});

type PhotoRequestBody = z.infer<typeof photoRequestBodySchema>;

function photoValidationError(body: PhotoRequestBody): string | null {
  if (!PHOTO_MIME_TO_EXT[body.mimeType]) {
    return 'Only JPEG, PNG and WebP images are accepted for profile photos';
  }
  if (body.size > MAX_PHOTO_BYTES) {
    return 'Profile photos must be 5 MB or smaller';
  }
  return null;
}

profileRouter.post(
  '/me/photo/request-upload',
  validateBody(photoRequestBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<PhotoRequestBody>(req);
    const validationError = photoValidationError(body);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }
    try {
      const bucket = getStorageBucket(sb, PROFILE_PHOTO_BUCKET);
      if (!bucket) {
        res.status(503).json({ error: 'Profile photo storage is not configured' });
        return;
      }
      const ext = PHOTO_MIME_TO_EXT[body.mimeType] as string;
      const path = `${req.user!.id}/${crypto.randomUUID()}.${ext}`;
      let signed: { signedUrl: string; token: string; path: string };
      try {
        const { data, error } = await bucket.createSignedUploadUrl(path, 3600);
        if (error || !data) {
          res.status(503).json({
            error:
              'Profile photo bucket "profile-photos" is not set up yet. Create a public bucket with that name in the Supabase dashboard (Storage → New bucket → PUBLIC bucket).',
          });
          return;
        }
        signed = data;
      } catch {
        res.status(503).json({
          error:
            'Profile photo bucket "profile-photos" is not set up yet. Create a public bucket with that name in the Supabase dashboard (Storage → New bucket → PUBLIC bucket).',
        });
        return;
      }
      res.json({ uploadUrl: signed.signedUrl, path: signed.path, token: signed.token });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to prepare profile photo upload' });
    }
  },
);

const photoConfirmBodySchema = z.object({
  path: z.string().trim().min(1).max(500),
});

profileRouter.post(
  '/me/photo/confirm',
  validateBody(photoConfirmBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const { path } = b<z.infer<typeof photoConfirmBodySchema>>(req);
    // The path must be one issued for this user — a path for another
    // user is rejected before anything is written.
    if (!path.startsWith(`${req.user!.id}/`)) {
      res.status(400).json({ error: 'Invalid upload path for this user' });
      return;
    }
    try {
      // Public URL of the object in the public bucket. Without a
      // configured SUPABASE_URL (e.g. in tests) the storage path itself
      // is stored so the value still identifies the object.
      const supabaseUrl = getEnv().supabaseUrl;
      const avatarUrl = supabaseUrl
        ? `${supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${PROFILE_PHOTO_BUCKET}/${path}`
        : path;
      const [studentRes, alumniRes] = await Promise.all([
        sb.from('student_profiles').update({ avatar_url: avatarUrl }).eq('user_id', req.user!.id).select().maybeSingle(),
        sb.from('alumni_profiles').update({ avatar_url: avatarUrl }).eq('user_id', req.user!.id).select().maybeSingle(),
      ]);
      if (studentRes.error) throw studentRes.error;
      if (alumniRes.error) throw alumniRes.error;
      const updated = (studentRes.data as Record<string, unknown> | null) ??
        (alumniRes.data as Record<string, unknown> | null);
      if (!updated) {
        res.status(404).json({ error: 'Profile not found — create your profile before adding a photo' });
        return;
      }
      res.json({ avatar_url: avatarUrl, profile: updated });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to confirm profile photo' });
    }
  },
);
