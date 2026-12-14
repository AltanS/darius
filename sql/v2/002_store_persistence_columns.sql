-- Additive columns for full PostgresControlPlaneStore read/write persistence.
-- Idempotent; preserves 001_initial.sql untouched.

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS consecutive_same_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS last_failure_reason TEXT;
ALTER TABLE specs ADD COLUMN IF NOT EXISTS depends_on_refs TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
