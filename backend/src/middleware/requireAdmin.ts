/**
 * Admin authorisation (Phase 5).
 *
 * Two gates, both layered on top of requireAuth (which must have run
 * first and attached req.user):
 *
 *   requireSuperAdmin — the caller is a super admin when their email
 *     (lowercased / trimmed) appears in the SUPER_ADMIN_EMAILS env var
 *     (comma-separated list). No database lookup, no role table. When
 *     SUPER_ADMIN_REQUIRE_MFA === 'true', the session must additionally
 *     be MFA-verified (JWT aal === 'aal2', populated by requireAuth from
 *     the verified token); otherwise 403 with code 'mfa_required' so the
 *     client can prompt for the authenticator step-up. Off by default so
 *     enabling MFA in Supabase and flipping this env can be sequenced
 *     without locking the admin out mid-setup.
 *   requireCollegeAdmin(getCollegeId) — the caller has a row in
 *     college_admins for the college the request targets. The college
 *     id is extracted from the request (params or body) by the caller
 *     supplied function, so a college admin can only ever touch their
 *     own college — any cross-college access is a 403.
 *
 * Neither middleware ever returns env values or secrets.
 */
import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import type { AuthedRequest } from '../lib/auth';

const uuidSchema = z.string().uuid();

/** True when the email (lowercased / trimmed) is in SUPER_ADMIN_EMAILS. */
export function isSuperAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const wanted = email.trim().toLowerCase();
  if (!wanted) return false;
  const configured = (process.env.SUPER_ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return configured.includes(wanted);
}

/** 403 unless the authenticated caller is a super admin. */
export function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (!isSuperAdminEmail(req.user.email)) {
    res.status(403).json({ error: 'Super admin access required' });
    return;
  }
  if (process.env.SUPER_ADMIN_REQUIRE_MFA === 'true' && req.user.aal !== 'aal2') {
    res.status(403).json({
      error: 'Multi-factor authentication required for super admin access',
      code: 'mfa_required',
    });
    return;
  }
  next();
}

/**
 * Factory: 403 unless the authenticated caller is a college admin for
 * the college returned by getCollegeId(req). A missing / malformed
 * college id is a 400; a missing user (requireAuth not run) is a 401.
 */
export function requireCollegeAdmin(getCollegeId: (req: AuthedRequest) => string | undefined) {
  return async (req: AuthedRequest, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const collegeId = getCollegeId(req);
    if (!collegeId || !uuidSchema.safeParse(collegeId).success) {
      res.status(400).json({ error: 'Invalid college id' });
      return;
    }
    const sb = getSupabase();
    if (!sb) {
      res.status(503).json({ error: 'Service not configured' });
      return;
    }
    try {
      const { data, error } = await sb
        .from('college_admins')
        .select('id')
        .eq('college_id', collegeId)
        .eq('user_id', req.user.id)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        res.status(403).json({ error: 'College admin access required' });
        return;
      }
      next();
    } catch {
      res.status(500).json({ error: 'Failed to verify college admin access' });
    }
  };
}
