-- Lock down every table in the public schema.
--
-- Why: the app never talks to Supabase from the browser. Every query runs in
-- Next.js API routes through the service role key (frontend/src/lib/supabase-admin.ts),
-- and the app issues its own JWTs, so the Supabase `anon` and `authenticated`
-- roles are never used legitimately. The anon key, however, ships in
-- frontend/.env.production, and earlier grants gave `anon` SELECT and INSERT on
-- `users` (password hashes included) and `authenticated` full read and write on
-- every table. With RLS off, anyone holding the anon key could read them through
-- PostgREST.
--
-- What this does:
--   1. Enables RLS on every public table. No permissive policy is created for
--      anon or authenticated, so they match no rows (deny by default).
--   2. Revokes all table and sequence privileges from anon and authenticated,
--      and stops new tables inheriting them, as a second lock.
--   3. Revokes EXECUTE on our own public functions from PUBLIC, anon and
--      authenticated (extension functions are left alone).
--   4. Leaves service_role untouched: it has BYPASSRLS and keeps its grants,
--      so the API routes work as before.
--
-- Safe to re-run. Apply only after review; do not run against the live
-- project without Naoise's merge.

BEGIN;

DO $$
DECLARE
  t record;
  f record;
BEGIN
  -- Skip tables owned by an extension (for example PostGIS spatial_ref_sys),
  -- which would fail with "must be owner" and roll the whole migration back.
  FOR t IN
    SELECT c.relname AS tablename
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;

  -- Functions: Postgres grants EXECUTE to PUBLIC by default, so revoking from
  -- anon and authenticated alone changes nothing. A SECURITY DEFINER function
  -- would also bypass RLS. Revoke from PUBLIC on our own (non-extension)
  -- functions and give service_role EXECUTE so .rpc() calls keep working.
  FOR f IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
-- Postgres cannot revoke the global PUBLIC EXECUTE default per schema, so any
-- function added later needs its own REVOKE ... FROM PUBLIC (or re-run this file).

-- Make sure the API keeps working.
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

COMMIT;

-- Check afterwards (every row should show rowsecurity = true):
-- SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;
-- SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
--   WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated');  -- expect no rows
