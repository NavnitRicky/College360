/**
 * Bearer-token authentication against Supabase Auth.
 *
 * Verifies the JWT with `supabase.auth.getUser(token)` (server-side, no trust
 * in client claims) and attaches the user to `req.user`. Responds 401 when
 * the token is missing or invalid. When Supabase is not configured, auth
 * routes answer 503 — a token cannot be verified without the service.
 */
import type { NextFunction, Request, Response } from 'express';
import { getSupabase } from './supabase';

export interface AuthedUser {
  id: string;
  email?: string;
  /**
   * Supabase Authenticator Assurance Level from the verified JWT
   * ('aal1' = password only, 'aal2' = MFA verified this session).
   * Undefined when the token carries no readable aal claim.
   */
  aal?: string;
  /** Registration-time metadata (full_name, role) from Supabase Auth. */
  user_metadata?: Record<string, unknown>;
}

/**
 * Read the `aal` claim from a JWT payload segment. This is ONLY called
 * after `sb.auth.getUser(token)` has verified the token server-side, so
 * the claims are the verified token's own — decoding here is not
 * trusting an unverified client claim, it is reading a field getUser
 * does not surface. Identity (id/email) still comes from getUser.
 * Non-JWT tokens (e.g. test fakes) yield undefined.
 */
function aalFromVerifiedToken(token: string): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      aal?: unknown;
    };
    return typeof payload.aal === 'string' && payload.aal ? payload.aal : undefined;
  } catch {
    return undefined;
  }
}

export interface AuthedRequest extends Request {
  user?: AuthedUser;
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const sb = getSupabase();
  if (!sb) {
    res.status(503).json({ error: 'Service not configured' });
    return;
  }
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }
  req.user = { id: data.user.id, email: data.user.email ?? undefined, aal: aalFromVerifiedToken(token), user_metadata: data.user.user_metadata ?? undefined };
  next();
}

/**
 * Optional authentication for public routes (e.g. GET /api/posts, which
 * adds liked_by_me / bookmarked_by_me when a valid token is supplied).
 * Attaches req.user when the token verifies; otherwise leaves the request
 * unauthenticated and continues — never 401s or 503s.
 */
export async function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  if (!token) {
    next();
    return;
  }
  const sb = getSupabase();
  if (!sb) {
    next();
    return;
  }
  const { data, error } = await sb.auth.getUser(token);
  if (!error && data.user) {
    req.user = { id: data.user.id, email: data.user.email ?? undefined, aal: aalFromVerifiedToken(token), user_metadata: data.user.user_metadata ?? undefined };
  }
  next();
}
