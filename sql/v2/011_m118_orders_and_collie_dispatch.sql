-- Additive M118 Spec 03 Commit 2 schema for darius v2 (PostgreSQL 17+).
-- Adds durable orders, per-job Collie executor and on_offline policies,
-- paired_devices + hill_nonces for Ed25519 Hill answer verification, and
-- bucket_usage_log for fleet-wide per-hour runner budget enforcement.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Extend jobs with Collie dispatch executor, offline policy, and streak columns
-- ---------------------------------------------------------------------------

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS executor TEXT NOT NULL DEFAULT 'worker'
  CHECK (executor IN ('worker', 'collie'));

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS on_offline TEXT NOT NULL DEFAULT 'skip'
  CHECK (
    on_offline IN ('skip', 'queue')
    OR (on_offline LIKE 'fallback:%' AND char_length(on_offline) > 9)
  );

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS runner_id TEXT;

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS check_command TEXT;

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS missed_periods INT NOT NULL DEFAULT 0
  CHECK (missed_periods >= 0);

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS consecutive_equal_failures INT NOT NULL DEFAULT 0
  CHECK (consecutive_equal_failures >= 0);

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS last_failure_hash TEXT;

-- ---------------------------------------------------------------------------
-- 2. Durable orders table for Collie Wire v2 dispatch
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS orders (
  order_id          TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id        TEXT NOT NULL,
  cause             TEXT NOT NULL CHECK (cause IN ('cron_job', 'djinn_wake', 'operator')),
  job_id            TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  runner_id         TEXT NOT NULL,
  machine_id        TEXT,
  collie_session_id TEXT,
  status            TEXT NOT NULL
                    CHECK (status IN ('queued', 'running', 'human_held', 'completed', 'failed', 'cancelled', 'skipped_offline')),
  run_epoch         BIGINT NOT NULL DEFAULT 1,
  chain_depth       INT NOT NULL DEFAULT 0 CHECK (chain_depth >= 0),
  origin_principal  TEXT NOT NULL,
  hold_reason       TEXT,
  result_summary    TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS orders_ws_status_created_idx
  ON orders (workspace_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS orders_job_status_idx
  ON orders (job_id, status)
  WHERE job_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Paired Ed25519 operator devices and replay-proof Hill answer nonces
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS paired_devices (
  device_id              TEXT PRIMARY KEY,
  public_key_ed25519_b64 TEXT NOT NULL,
  label                  TEXT,
  revoked_at             TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hill_nonces (
  nonce   TEXT PRIMARY KEY,
  ask_id  TEXT NOT NULL,
  used_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hill_nonces_used_at_idx
  ON hill_nonces (used_at DESC);

-- ---------------------------------------------------------------------------
-- 4. Fleet-wide runner bucket usage log for per-hour budget enforcement
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS bucket_usage_log (
  id         BIGSERIAL PRIMARY KEY,
  bucket     TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  order_id   TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bucket_usage_log_bucket_started_idx
  ON bucket_usage_log (bucket, started_at DESC);

COMMIT;
