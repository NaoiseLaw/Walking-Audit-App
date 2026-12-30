// Checks the lock snippet against the columns the app's auth code reads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const lockSql = await readFile(
  new URL('../ops/20261230_lock_leaked_test_account.sql', import.meta.url),
  'utf8',
)

const setUp = async () => {
  const db = new PGlite()
  await db.exec(`
    CREATE TABLE public.users (
      id text PRIMARY KEY, email text UNIQUE NOT NULL, role text,
      password_hash text NOT NULL, reset_token text, reset_expires timestamptz,
      deleted_at timestamptz, updated_at timestamptz
    );
    INSERT INTO users (id, email, role, password_hash, reset_token)
      VALUES ('t1', 'test@walkingaudit.ie', 'auditor', '$2a$12$abcdefghijklmnopqrstuv', 'tok'),
             ('o1', 'other@example.test', 'auditor', '$2a$12$zzzzzzzzzzzzzzzzzzzzzz', NULL);
  `)
  return db
}

test('locks only the leaked test account', async () => {
  const db = await setUp()
  await db.exec(lockSql)
  const { rows } = await db.query('SELECT * FROM users ORDER BY id')
  const [other, leaked] = rows
  assert.notEqual(leaked.deleted_at, null)
  assert.equal(leaked.reset_token, null)
  assert.ok(!leaked.password_hash.startsWith('$2'), 'hash can no longer match')
  assert.equal(other.deleted_at, null)
  assert.ok(other.password_hash.startsWith('$2'))
})

test('running it twice changes nothing more', async () => {
  const db = await setUp()
  await db.exec(lockSql)
  const first = (await db.query("SELECT deleted_at FROM users WHERE id = 't1'")).rows[0]
  await db.exec(lockSql)
  const second = (await db.query("SELECT deleted_at FROM users WHERE id = 't1'")).rows[0]
  assert.deepEqual(second, first)
})
