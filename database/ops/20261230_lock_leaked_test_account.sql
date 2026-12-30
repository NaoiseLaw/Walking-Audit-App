-- Lock the staging test account whose login was published in README.md
-- (removed in PR 1, but still in public git history).
--
-- Soft-deletes the account (deleted_at), which every auth path checks:
-- login, token refresh, request auth and forgot-password. It also replaces the
-- password hash with a value bcrypt can never match and clears any reset
-- token. Nothing is hard-deleted; to bring the account back, clear deleted_at
-- and set a new bcrypt hash.
--
-- Run by hand in the Supabase SQL editor, after the lock-down migration.

BEGIN;

UPDATE public.users
SET deleted_at    = now(),
    password_hash = 'locked-2026-12-30-leaked-login',
    reset_token   = NULL,
    reset_expires = NULL,
    updated_at    = now()
WHERE email = 'test@walkingaudit.ie'
  AND deleted_at IS NULL;

-- Expect one row with deleted_at set:
SELECT id, email, role, deleted_at FROM public.users WHERE email = 'test@walkingaudit.ie';

COMMIT;
