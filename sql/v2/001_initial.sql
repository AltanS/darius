-- darius v2 initial schema (PostgreSQL 17+)
-- Six core primitives: Speakable Durable Djinns, Ephemeral Sandboxes, Candles,
-- Central Postgres + Immutable Event Log, MCP Events, and Tracker.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Fleet, workspaces, icons, workers, and deliberate workspace auth
-- ---------------------------------------------------------------------------

CREATE TABLE workspaces (
  id                TEXT PRIMARY KEY,
  slug              TEXT NOT NULL UNIQUE,
  display_name      TEXT NOT NULL,
  default_isolation TEXT NOT NULL DEFAULT 'container'
                    CHECK (default_isolation IN ('container', 'microvm')),
  icon_kind         TEXT CHECK (icon_kind IN ('emoji', 'icon', 'image')),
  icon_value        TEXT,
  icon_sha256       TEXT,
  accent            TEXT,
  daily_spend_cap   NUMERIC(12, 4),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspace_repos (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug           TEXT NOT NULL,
  remote_url     TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT 'main',
  is_primary     BOOLEAN NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE TABLE workers (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL UNIQUE,
  drivers           TEXT[] NOT NULL DEFAULT ARRAY['container']::TEXT[],
  status            TEXT NOT NULL DEFAULT 'offline'
                    CHECK (status IN ('online', 'draining', 'offline')),
  protocol_version  INTEGER NOT NULL DEFAULT 1,
  last_heartbeat_at TIMESTAMPTZ,
  connected_at      TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspace_keys (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  provider           TEXT NOT NULL,
  label              TEXT NOT NULL,
  encrypted_key      BYTEA NOT NULL,
  key_nonce          BYTEA NOT NULL,
  monthly_budget_usd NUMERIC(12, 4),
  disabled_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX workspace_keys_scope_provider_idx
  ON workspace_keys (COALESCE(workspace_id, '__global__'), provider, label);

-- ---------------------------------------------------------------------------
-- 2. Speakable durable Djinns, mailboxes, schedules, jobs, and runs
-- ---------------------------------------------------------------------------

CREATE TABLE djinns (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('master', 'task')),
  parent_djinn_id TEXT REFERENCES djinns(id) ON DELETE SET NULL,
  title           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'idle'
                  CHECK (status IN ('idle', 'running', 'waiting_human', 'blocked', 'completed', 'failed', 'cancelled')),
  harness         TEXT NOT NULL DEFAULT 'pi'
                  CHECK (harness IN ('pi', 'claude', 'agy', 'codex')),
  model           TEXT,
  isolation       TEXT CHECK (isolation IN ('container', 'microvm')),
  branch_ref      TEXT,
  base_commit_sha TEXT,
  collie_id       TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX djinns_one_master_per_workspace_idx
  ON djinns (workspace_id)
  WHERE role = 'master';

CREATE INDEX djinns_workspace_status_idx ON djinns (workspace_id, status);

CREATE TABLE djinn_messages (
  id            TEXT PRIMARY KEY,
  djinn_id      TEXT NOT NULL REFERENCES djinns(id) ON DELETE CASCADE,
  seq           BIGINT GENERATED ALWAYS AS IDENTITY,
  sender_kind   TEXT NOT NULL CHECK (sender_kind IN ('operator', 'master_djinn', 'task_djinn', 'system', 'mcp')),
  sender_id     TEXT NOT NULL,
  zone          TEXT NOT NULL CHECK (zone IN ('trusted', 'untrusted')),
  body          TEXT NOT NULL,
  branch_ref    TEXT,
  consumed_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX djinn_messages_pending_idx
  ON djinn_messages (djinn_id, seq)
  WHERE consumed_at IS NULL;

CREATE TABLE jobs (
  id                      TEXT PRIMARY KEY,
  workspace_id            TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  djinn_id                TEXT REFERENCES djinns(id) ON DELETE SET NULL,
  slug                    TEXT NOT NULL,
  title                   TEXT NOT NULL,
  trigger_kind            TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'order', 'vigil', 'event')),
  schedule_cron           TEXT,
  schedule_tz             TEXT,
  event_source            TEXT,
  skill_ref               TEXT,
  check_command           TEXT,
  isolation_override      TEXT CHECK (isolation_override IN ('container', 'microvm')),
  reads_untrusted_ext     BOOLEAN NOT NULL DEFAULT false,
  paused                  BOOLEAN NOT NULL DEFAULT false,
  blocked_reason          TEXT,
  next_due_at             TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE INDEX jobs_due_idx ON jobs (next_due_at) WHERE paused = false AND blocked_reason IS NULL;

CREATE TABLE runs (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  djinn_id          TEXT NOT NULL REFERENCES djinns(id) ON DELETE CASCADE,
  job_id            TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  worker_id         TEXT REFERENCES workers(id) ON DELETE SET NULL,
  idempotency_key   TEXT NOT NULL UNIQUE,
  status            TEXT NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'running', 'waiting_approval', 'waiting_human', 'succeeded', 'failed', 'cancelled')),
  isolation         TEXT NOT NULL CHECK (isolation IN ('container', 'microvm')),
  branch_ref        TEXT,
  commit_sha        TEXT,
  failure_reason    TEXT,
  cost_usd          NUMERIC(12, 6) NOT NULL DEFAULT 0,
  started_at        TIMESTAMPTZ,
  finished_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX runs_workspace_created_idx ON runs (workspace_id, created_at DESC);
CREATE INDEX runs_djinn_created_idx ON runs (djinn_id, created_at DESC);

CREATE TABLE run_steps (
  id           TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  step_index   INTEGER NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('deterministic_check', 'agent_turn', 'commit', 'approval_gate')),
  status       TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'skipped')),
  exit_code    INTEGER,
  summary      TEXT,
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ,
  UNIQUE (run_id, step_index)
);

-- ---------------------------------------------------------------------------
-- 3. Candles and human approvals
-- ---------------------------------------------------------------------------

CREATE TABLE candles (
  id               TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key              TEXT NOT NULL,
  title            TEXT NOT NULL,
  body             TEXT NOT NULL,
  severity         TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  state            TEXT NOT NULL DEFAULT 'lit'
                   CHECK (state IN ('lit', 'answered', 'accepted', 'out')),
  owning_djinn_id  TEXT REFERENCES djinns(id) ON DELETE SET NULL,
  source_run_id    TEXT REFERENCES runs(id) ON DELETE SET NULL,
  options_json     JSONB NOT NULL DEFAULT '[]'::JSONB,
  answer_text      TEXT,
  trusted_event_id TEXT,
  lit_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);

CREATE INDEX candles_lit_idx ON candles (workspace_id, severity, lit_at DESC) WHERE state = 'lit';

CREATE TABLE approvals (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  djinn_id          TEXT NOT NULL REFERENCES djinns(id) ON DELETE CASCADE,
  run_id            TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  capability        TEXT NOT NULL,
  summary           TEXT NOT NULL,
  payload_json      JSONB NOT NULL DEFAULT '{}'::JSONB,
  status            TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
  resolved_by       TEXT,
  resolved_via      TEXT CHECK (resolved_via IN ('web', 'collie_hill', 'cli')),
  resolution_note   TEXT,
  trusted_event_id  TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at       TIMESTAMPTZ
);

CREATE INDEX approvals_pending_idx ON approvals (workspace_id, created_at) WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- 4. Scoped API auth, capability policies, spend ledger, and MCP Event edges
-- ---------------------------------------------------------------------------

CREATE TABLE api_tokens (
  id            TEXT PRIMARY KEY,
  label         TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  scope         TEXT NOT NULL CHECK (scope IN ('read', 'order', 'approve')),
  is_human      BOOLEAN NOT NULL DEFAULT false,
  workspace_id  TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  expires_at    TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (scope <> 'approve' OR is_human = true)
);

CREATE TABLE capability_policies (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  capability    TEXT NOT NULL,
  decision      TEXT NOT NULL CHECK (decision IN ('allow', 'require_approval', 'deny')),
  rule_json     JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE spend_ledger (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  djinn_id      TEXT REFERENCES djinns(id) ON DELETE SET NULL,
  run_id        TEXT REFERENCES runs(id) ON DELETE SET NULL,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  input_tokens  BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd      NUMERIC(12, 6) NOT NULL DEFAULT 0,
  recorded_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX spend_ledger_ws_time_idx ON spend_ledger (workspace_id, recorded_at DESC);

CREATE TABLE mcp_event_edges (
  id                TEXT PRIMARY KEY,
  from_workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  to_workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  event_name        TEXT NOT NULL,
  approved_by       TEXT NOT NULL,
  enabled           BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_workspace_id <> to_workspace_id),
  UNIQUE (from_workspace_id, to_workspace_id, event_name)
);

-- ---------------------------------------------------------------------------
-- 5. Immutable Event Log staging table (flushed to S3 Parquet for DuckDB)
-- ---------------------------------------------------------------------------

CREATE TABLE events (
  event_id            TEXT PRIMARY KEY,
  seq                 BIGINT GENERATED ALWAYS AS IDENTITY,
  workspace_id        TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  djinn_id            TEXT REFERENCES djinns(id) ON DELETE SET NULL,
  run_id              TEXT REFERENCES runs(id) ON DELETE SET NULL,
  kind                TEXT NOT NULL,
  zone                TEXT NOT NULL CHECK (zone IN ('trusted', 'untrusted')),
  source_event_ids    TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  payload_json        JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  flushed_parquet_key TEXT
);

CREATE INDEX events_ws_seq_idx ON events (workspace_id, seq);
CREATE INDEX events_unflushed_idx ON events (seq) WHERE flushed_parquet_key IS NULL;

-- ---------------------------------------------------------------------------
-- 6. Tracker (milestones, specs, checks, worklogs, and claims)
-- ---------------------------------------------------------------------------

CREATE TABLE milestones (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  number       INTEGER NOT NULL,
  slug         TEXT NOT NULL,
  title        TEXT NOT NULL,
  summary      TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'not_started'
               CHECK (status IN ('not_started', 'in_progress', 'blocked', 'complete', 'archived', 'deferred', 'closed')),
  owner        TEXT,
  target_date  DATE,
  readme_md    TEXT NOT NULL DEFAULT '',
  last_work_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE INDEX milestones_finder_idx ON milestones (workspace_id, last_work_at DESC NULLS LAST, number DESC);

CREATE TABLE specs (
  id           TEXT PRIMARY KEY,
  milestone_id TEXT NOT NULL REFERENCES milestones(id) ON DELETE CASCADE,
  slug         TEXT NOT NULL,
  title        TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'in_progress', 'blocked', 'complete', 'skipped')),
  body_md      TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (milestone_id, slug)
);

CREATE TABLE spec_deps (
  spec_id       TEXT NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  depends_on_id TEXT NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  PRIMARY KEY (spec_id, depends_on_id),
  CHECK (spec_id <> depends_on_id)
);

CREATE TABLE spec_checks (
  id            TEXT PRIMARY KEY,
  spec_id       TEXT NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  item_index    INTEGER NOT NULL,
  description   TEXT NOT NULL,
  command       TEXT NOT NULL,
  expected      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'verified', 'failed', 'skipped')),
  verified_at   TIMESTAMPTZ,
  evidence_json JSONB,
  UNIQUE (spec_id, item_index)
);

CREATE TABLE worklog_threads (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
  spec_id      TEXT REFERENCES specs(id) ON DELETE SET NULL,
  title        TEXT NOT NULL,
  stage        TEXT NOT NULL DEFAULT 'open'
               CHECK (stage IN ('open', 'planned', 'dispatched', 'verified', 'committed', 'reviewed', 'done')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE worklog_entries (
  id         TEXT PRIMARY KEY,
  thread_id  TEXT NOT NULL REFERENCES worklog_threads(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('note', 'artifact', 'decision', 'review')),
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE spec_claims (
  spec_id    TEXT PRIMARY KEY REFERENCES specs(id) ON DELETE CASCADE,
  holder_id  TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
