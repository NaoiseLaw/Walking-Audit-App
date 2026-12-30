// Tests the lock-down migration against a local Postgres (PGlite, in memory).
// It rebuilds the Supabase roles and the grants described in the README,
// proves the hole exists, applies the migration, then proves it is closed
// and that service_role (used by the API routes) still works.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const TABLES = [
  'users', 'routes', 'audits', 'audit_participants', 'participant_abilities',
  'audit_sections', 'issues', 'photos', 'recommendations', 'baseline_data',
  'report_metrics', 'audit_log', 'sync_queue', 'email_queue', '_prisma_migrations',
]

const migrationSql = await readFile(
  new URL('../migrations/20261229_lock_down_public_tables.sql', import.meta.url),
  'utf8',
)

const setUp = async () => {
  const db = new PGlite()
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  `)
  for (const name of TABLES) {
    await db.exec(`CREATE TABLE public.${name} (id text PRIMARY KEY, payload text);`)
  }
  await db.exec(`
    ALTER TABLE users ADD COLUMN email text, ADD COLUMN password_hash text;
    INSERT INTO users (id, email, password_hash) VALUES ('u1', 'a@example.test', 'hash');
    INSERT INTO audits (id, payload) VALUES ('a1', 'x');
  `)
  // A SECURITY DEFINER function, the kind that bypasses RLS if left callable.
  await db.exec(`
    CREATE FUNCTION public.get_nearby_routes(lat float8, lng float8)
    RETURNS SETOF public.users LANGUAGE sql SECURITY DEFINER
    AS 'SELECT * FROM public.users';
  `)
  // An extension-owned table, like PostGIS spatial_ref_sys.
  await db.exec(`
    CREATE TABLE public.spatial_ref_sys (srid int PRIMARY KEY);
    ALTER EXTENSION plpgsql ADD TABLE public.spatial_ref_sys;
  `)
  // Grants as applied in README "Issue 3".
  await db.exec(`
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO authenticated;
    GRANT SELECT, INSERT ON TABLE users TO anon;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;
  `)
  return db
}

const asRole = async (db, role, sql) => {
  await db.exec(`SET ROLE ${role};`)
  try {
    return await db.query(sql)
  } finally {
    await db.exec('RESET ROLE;')
  }
}

test('before the migration, anon can read password hashes', async () => {
  const db = await setUp()
  const { rows } = await asRole(db, 'anon', 'SELECT password_hash FROM users')
  assert.equal(rows.length, 1)
  const audits = await asRole(db, 'authenticated', 'SELECT * FROM audits')
  assert.equal(audits.rows.length, 1)
})

test('after the migration, RLS is on for every public table', async () => {
  const db = await setUp()
  await db.exec(migrationSql)
  const { rows } = await db.query(
    "SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public'",
  )
  const ours = rows.filter((row) => row.tablename !== 'spatial_ref_sys')
  assert.equal(ours.length, TABLES.length)
  for (const row of ours) assert.equal(row.rowsecurity, true, row.tablename)
  const ext = rows.find((row) => row.tablename === 'spatial_ref_sys')
  assert.equal(ext.rowsecurity, false, 'extension-owned table is left alone')
})

test('after the migration, anon and authenticated are refused', async () => {
  const db = await setUp()
  await db.exec(migrationSql)
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(asRole(db, role, 'SELECT * FROM users'), /permission denied/)
    await assert.rejects(
      asRole(db, role, "INSERT INTO users (id, email) VALUES ('x', 'x@example.test')"),
      /permission denied/,
    )
    await assert.rejects(asRole(db, role, 'SELECT * FROM audits'), /permission denied/)
  }
  const { rows } = await db.query(`
    SELECT grantee, table_name FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
  `)
  assert.deepEqual(rows, [])
})

test('RLS alone still hides rows if a grant comes back by mistake', async () => {
  const db = await setUp()
  await db.exec(migrationSql)
  await db.exec('GRANT SELECT ON users TO authenticated;')
  const { rows } = await asRole(db, 'authenticated', 'SELECT * FROM users')
  assert.equal(rows.length, 0)
})

test('new tables do not hand anon or authenticated any rights', async () => {
  const db = await setUp()
  await db.exec(migrationSql)
  await db.exec('CREATE TABLE public.later_table (id text PRIMARY KEY);')
  await assert.rejects(asRole(db, 'authenticated', 'SELECT * FROM later_table'), /permission denied/)
})

test('service_role (the API routes) keeps full access', async () => {
  const db = await setUp()
  await db.exec(migrationSql)
  const read = await asRole(db, 'service_role', 'SELECT password_hash FROM users')
  assert.equal(read.rows.length, 1)
  await asRole(db, 'service_role', "INSERT INTO audits (id, payload) VALUES ('a2', 'y')")
  await asRole(db, 'service_role', "UPDATE audits SET payload = 'z' WHERE id = 'a1'")
  await asRole(db, 'service_role', "DELETE FROM audits WHERE id = 'a2'")
  const audits = await asRole(db, 'service_role', 'SELECT * FROM audits')
  assert.equal(audits.rows.length, 1)
})

test('before the migration, anon can call a SECURITY DEFINER function', async () => {
  const db = await setUp()
  const { rows } = await asRole(db, 'anon', 'SELECT * FROM get_nearby_routes(0, 0)')
  assert.equal(rows.length, 1)
})

test('after the migration, only service_role can call public functions', async () => {
  const db = await setUp()
  await db.exec(migrationSql)
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(
      asRole(db, role, 'SELECT * FROM get_nearby_routes(0, 0)'),
      /permission denied/,
    )
  }
  const { rows } = await asRole(db, 'service_role', 'SELECT * FROM get_nearby_routes(0, 0)')
  assert.equal(rows.length, 1)
})

test('the migration can run twice', async () => {
  const db = await setUp()
  await db.exec(migrationSql)
  await db.exec(migrationSql)
})
