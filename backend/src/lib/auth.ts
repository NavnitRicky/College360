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
  req.user = { id: data.user.id, email: data.user.email ?? undefined };
  next();
}
