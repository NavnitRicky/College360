/**
 * Lazy Supabase service-role client.
 *
 * Returns `null` when SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are missing —
 * NEVER throws at import time. Callers must handle the null case (data routes
 * answer 503 "Service not configured"). The client is created once and cached.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getEnv } from '../config/env';

let cached: SupabaseClient | null | undefined;

export function getSupabase(): SupabaseClient | null {
  if (cached !== undefined) return cached;
  const env = getEnv();
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    cached = null;
    return null;
  }
  cached = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return cached;
}

/** Test hook: reset the cached client (e.g. after stubbing process.env). */
export function resetSupabaseCache(): void {
  cached = undefined;
}

/**
 * Test hook: install a client directly. Tests use an in-memory fake that
 * implements the supabase-js query surface the routes use; production code
 * never calls this.
 */
export function setSupabaseClientForTests(client: SupabaseClient): void {
  cached = client;
}
