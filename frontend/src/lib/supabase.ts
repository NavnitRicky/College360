// Supabase client. Null-safe: when VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
// are not configured (Phase 1 local dev), `supabase` is null and auth pages
// show an honest "not configured" message instead of crashing.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const supabaseConfigured = Boolean(url && anonKey)

export const supabase: SupabaseClient | null =
  supabaseConfigured && url && anonKey ? createClient(url, anonKey) : null
