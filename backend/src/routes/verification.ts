/**
 * POST /api/verification — request enrolment verification.
 * GET /api/verification/me — the caller's latest request status.
 * Auth-required (Bearer Supabase JWT). At most one pending request per
 * user (enforced by the partial unique index and checked here first).
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { isPublicCollege } from '../lib/networking';
import {
  b,
  dbErrorStatus,
  httpUrlSchema,
  serviceUnavailable,
  uuidSchema,
  validateBody,
} from '../middleware/validate';

export const verificationRouter = Router();

verificationRouter.use(requireAuth);

const verificationBodySchema = z.object({
  college_id: uuidSchema.optional().nullable(),
  document_url: httpUrlSchema.optional().nullable(),
});

type VerificationBody = z.infer<typeof verificationBodySchema>;

verificationRouter.post('/', validateBody(verificationBodySchema), async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const body = b<VerificationBody>(req);
  try {
    // Approval workflow: enrolment verification can only reference a
    // published college (unpublished = 404, as if missing). The
    // college_id is optional, so students at a not-yet-approved
    // college can still request verification without it.
    // Enrolment verification is only for currently enrolled students:
    // a profile explicitly marked aspiring/passed_out cannot request it
    // (same rule as Verified Student Connect mentor apply). No profile
    // row keeps the old flow — moderator review is the enrolment gate.
    const { data: myProfile } = await sb
      .from('student_profiles')
      .select('member_type')
      .eq('user_id', req.user!.id)
      .maybeSingle();
    const myMemberType = (myProfile as { member_type?: string } | null)?.member_type;
    if (myMemberType === 'aspiring_student' || myMemberType === 'passed_out') {
      res.status(403).json({
        error: 'Enrolment verification is only for currently enrolled students.',
      });
      return;
    }
    if (body.college_id && !(await isPublicCollege(sb, body.college_id))) {
      res.status(404).json({ error: 'College not found' });
      return;
    }
    const { data: pending, error: pendingError } = await sb
      .from('student_verifications')
      .select('id')
      .eq('user_id', req.user!.id)
      .eq('status', 'pending')
      .maybeSingle();
    if (pendingError) throw pendingError;
    if (pending) {
      res.status(409).json({ error: 'Verification request already pending' });
      return;
    }
    const { data, error } = await sb
      .from('student_verifications')
      .insert({
        user_id: req.user!.id,
        college_id: body.college_id ?? null,
        document_url: body.document_url ?? null,
        status: 'pending',
      })
      .select()
      .single();
    if (error) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'Verification request already pending' });
        return;
      }
      throw error;
    }
    res.status(201).json(data);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to request verification' });
  }
});

verificationRouter.get('/me', async (req: AuthedRequest, res: Response) => {
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  try {
    const { data, error } = await sb
      .from('student_verifications')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      res.json({ status: 'none' });
      return;
    }
    res.json(data);
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch verification status' });
  }
});
