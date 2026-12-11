-- ============================================================================
-- 015_grants.sql — table privileges for the Supabase API roles
-- ============================================================================
-- WHY THIS EXISTS
-- RLS policies (002, 004, 006, ...) control which ROWS each role may see,
-- but PostgREST also needs table-level GRANTs before any query is allowed
-- to touch a table. The earlier migrations never issued those grants, so
-- on projects where Supabase's default privileges do not cover SQL-Editor
-- created tables, EVERY API query fails with:
--   42501: permission denied for table <name>
--
-- This migration makes the grants explicit. It is safe because RLS is
-- enabled on every table: grants open the table, RLS policies still decide
-- row access per role (anon / authenticated / service_role). This is the
-- standard Supabase privilege model.
--
-- RE-RUNNABLE: GRANT and ALTER DEFAULT PRIVILEGES are idempotent.
-- Run after 001-014. Safe to run again at any time.
-- ============================================================================

-- Schema access for the API roles.
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- Existing tables: backend (service_role) full access; anon/authenticated
-- get DML gated by RLS policies.
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO anon, authenticated;

-- Sequences (identity/serial columns) used by inserts.
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;

-- Future tables/sequences created by later migrations get the same grants
-- automatically, so this never has to be fixed again.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated;
