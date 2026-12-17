-- Additive M4 autonomous membrane schema for darius v2 (PostgreSQL 17+).
-- Adds causal trust labels, run checkpoint and fork lineage, exact approval
-- bindings, encrypted run journals, run blobs, and WebAuthn credentials.

BEGIN;

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS trust_label TEXT NOT NULL DEFAULT 'untrusted_internal'
  CHECK (trust_label IN ('trusted', 'untrusted_internal', 'untrusted_external'));

ALTER TABLE djinn_messages
  ADD COLUMN IF NOT EXISTS trust_label TEXT NOT NULL DEFAULT 'untrusted_internal'
  CHECK (trust_label IN ('trusted', 'untrusted_internal', 'untrusted_external'));

ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS run_start_sha TEXT;
ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS pinned_image_digest TEXT;
ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS parent_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL;
ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS fork_from_turn INTEGER;
ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS worker_reported_cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0;
ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS trust_label TEXT NOT NULL DEFAULT 'untrusted_internal'
  CHECK (trust_label IN ('trusted', 'untrusted_internal', 'untrusted_external'));
ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS taint_source_event_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS fast_path_pin_json JSONB;

ALTER TABLE approvals
  ADD COLUMN IF NOT EXISTS attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE approvals
  ADD COLUMN IF NOT EXISTS payload_sha256 TEXT;
ALTER TABLE approvals
  ADD COLUMN IF NOT EXISTS method TEXT;
ALTER TABLE approvals
  ADD COLUMN IF NOT EXISTS target_url TEXT;
ALTER TABLE approvals
  ADD COLUMN IF NOT EXISTS credential_label TEXT;
ALTER TABLE approvals
  ADD COLUMN IF NOT EXISTS source_event_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE approvals
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE approvals
  ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS run_journal (
  id                      TEXT PRIMARY KEY,
  run_id                  TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  workspace_id            TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  attempt                 INTEGER NOT NULL,
  turn_index              INTEGER NOT NULL,
  trust_label             TEXT NOT NULL
                          CHECK (trust_label IN ('trusted', 'untrusted_internal', 'untrusted_external')),
  source_event_ids        TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  wip_commit_sha          TEXT,
  bundle_blob_id          TEXT,
  cassette_blob_id        TEXT,
  encrypted_exchange_json JSONB NOT NULL,
  cost_usd                NUMERIC(12, 6) NOT NULL DEFAULT 0,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, attempt, turn_index)
);

CREATE INDEX IF NOT EXISTS run_journal_run_attempt_turn_idx
  ON run_journal (run_id, attempt, turn_index);

CREATE TABLE IF NOT EXISTS run_blobs (
  id                  TEXT PRIMARY KEY,
  workspace_id        TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id              TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  attempt             INTEGER NOT NULL,
  turn_index          INTEGER NOT NULL,
  blob_kind           TEXT NOT NULL
                      CHECK (blob_kind IN ('git_bundle', 'http_cassette', 'fast_path_script', 'opaque_handle')),
  sha256              TEXT NOT NULL,
  byte_length         INTEGER NOT NULL,
  encrypted_blob_json JSONB NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS run_blobs_run_attempt_idx
  ON run_blobs (run_id, attempt, turn_index);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id             TEXT PRIMARY KEY,
  label          TEXT NOT NULL,
  rp_id          TEXT NOT NULL,
  algorithm      TEXT NOT NULL CHECK (algorithm IN ('ES256', 'EdDSA')),
  public_key_pem TEXT NOT NULL,
  sign_count     BIGINT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at   TIMESTAMPTZ
);

COMMIT;
