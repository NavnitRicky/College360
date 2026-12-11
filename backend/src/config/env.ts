/**
 * Environment configuration.
 *
 * Lazy access only: nothing here throws at import time, so the app can boot
 * (and /api/health can answer) even when Supabase is not configured. Data
 * routes check `isConfigured()` and answer 503 when env is missing.
 */
import dotenv from 'dotenv';

dotenv.config();

export interface Env {
  port: number;
  supabaseUrl: string | undefined;
  supabaseServiceRoleKey: string | undefined;
  allowedOrigins: string[];
  nodeEnv: string;
  razorpayKeyId: string | undefined;
  razorpayKeySecret: string | undefined;
  razorpayWebhookSecret: string | undefined;
}

function readEnv(): Env {
  const origins = (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return {
    port: Number.parseInt(process.env.PORT ?? '8080', 10) || 8080,
    supabaseUrl: process.env.SUPABASE_URL || undefined,
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || undefined,
    allowedOrigins: origins,
    nodeEnv: process.env.NODE_ENV ?? 'development',
    razorpayKeyId: process.env.RAZORPAY_KEY_ID || undefined,
    razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || undefined,
    razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || undefined,
  };
}

/** Read env fresh on each call so tests can stub process.env. */
export function getEnv(): Env {
  return readEnv();
}

export function isSupabaseConfigured(env: Env = getEnv()): boolean {
  return Boolean(env.supabaseUrl && env.supabaseServiceRoleKey);
}
