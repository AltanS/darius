-- Additive M118 Phase 2A schema for darius v2 (PostgreSQL 17+).
-- Keeps workspace_id as the immutable primary key across events, beliefs, and
-- proposals (zero S3 Parquet backfill). Adds project_bindings, 3-level
-- non-malleable origin_trust, event_lineage, wake_reads, bi-temporal beliefs
-- with current_beliefs view, human-gated proposals, claude_md_pins, durable
-- project_wake_leases, and memory_watermarks.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Project bindings (maps external project_id to immutable workspace_id)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS project_bindings (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id   TEXT NOT NULL UNIQUE,
  bound_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_by  TEXT
);

-- ---------------------------------------------------------------------------
-- 2. Upgrade events with 3-level origin_trust, lineage, quarantine, and FTS
-- ---------------------------------------------------------------------------

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS origin_trust TEXT NOT NULL DEFAULT 'external_untrusted'
  CHECK (origin_trust IN ('human_verified', 'internal_tool', 'external_untrusted'));

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS parent_event_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS quarantined_at TIMESTAMPTZ;

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS tsv TSVECTOR GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(kind, '')), 'A')
    || jsonb_to_tsvector('english', payload_json, '["string"]'::jsonb)
  ) STORED;

-- Backfill origin_trust fail-closed on pre-010 events.
UPDATE events
SET origin_trust = CASE
  WHEN zone = 'trusted' THEN 'human_verified'
  WHEN trust_label = 'untrusted_internal' THEN 'internal_tool'
  ELSE 'external_untrusted'
END
WHERE origin_trust = 'external_untrusted'
  AND (zone = 'trusted' OR trust_label = 'untrusted_internal');

CREATE INDEX IF NOT EXISTS events_tsv_gin_idx
  ON events USING GIN (tsv);

CREATE INDEX IF NOT EXISTS events_ws_active_seq_idx
  ON events (workspace_id, seq)
  WHERE quarantined_at IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Permanent payload-free event_lineage and wake_reads provenance tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS event_lineage (
  event_id         TEXT PRIMARY KEY,
  seq              BIGINT NOT NULL,
  workspace_id     TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  parent_event_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  origin_trust     TEXT NOT NULL DEFAULT 'external_untrusted'
                   CHECK (origin_trust IN ('human_verified', 'internal_tool', 'external_untrusted')),
  quarantined_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS event_lineage_parent_ids_gin_idx
  ON event_lineage USING GIN (parent_event_ids);

CREATE INDEX IF NOT EXISTS event_lineage_ws_quarantined_idx
  ON event_lineage (workspace_id, seq)
  WHERE quarantined_at IS NOT NULL;

-- Backfill permanent lineage rows from pre-010 events.
INSERT INTO event_lineage (event_id, seq, workspace_id, parent_event_ids, origin_trust, quarantined_at)
SELECT
  event_id,
  seq,
  workspace_id,
  CASE
    WHEN cardinality(parent_event_ids) > 0 THEN parent_event_ids
    ELSE source_event_ids
  END,
  origin_trust,
  quarantined_at
FROM events
ON CONFLICT (event_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS wake_reads (
  wake_id           TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  input_event_ids   TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  input_belief_ids  TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  card_hash         TEXT,
  wake_trust        TEXT NOT NULL DEFAULT 'external_untrusted'
                    CHECK (wake_trust IN ('human_verified', 'internal_tool', 'external_untrusted')),
  emitted_event_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wake_reads_ws_created_idx
  ON wake_reads (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS wake_reads_input_events_gin_idx
  ON wake_reads USING GIN (input_event_ids);

CREATE INDEX IF NOT EXISTS wake_reads_input_beliefs_gin_idx
  ON wake_reads USING GIN (input_belief_ids);

-- ---------------------------------------------------------------------------
-- 4. Event-sourced bi-temporal beliefs and current_beliefs view
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS beliefs (
  belief_id        TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  topic            TEXT NOT NULL
                   CHECK (topic IN ('architecture', 'decision', 'convention', 'constraint', 'dependency', 'ops', 'preference')),
  key              TEXT NOT NULL,
  value            TEXT NOT NULL,
  valid_from       TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_to         TIMESTAMPTZ,
  recorded_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  superseded_at    TIMESTAMPTZ,
  supersedes_id    TEXT REFERENCES beliefs(belief_id) ON DELETE SET NULL,
  origin_trust     TEXT NOT NULL DEFAULT 'external_untrusted'
                   CHECK (origin_trust IN ('human_verified', 'internal_tool', 'external_untrusted')),
  source_event_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  quote            TEXT CHECK (quote IS NULL OR char_length(quote) <= 300),
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'superseded', 'quarantined')),
  tsv              TSVECTOR GENERATED ALWAYS AS (
                     to_tsvector('english', coalesce(topic, '') || ' ' || coalesce(key, '') || ' ' || coalesce(value, ''))
                   ) STORED
);

CREATE INDEX IF NOT EXISTS beliefs_ws_status_topic_key_idx
  ON beliefs (workspace_id, status, topic, key);

CREATE INDEX IF NOT EXISTS beliefs_source_events_gin_idx
  ON beliefs USING GIN (source_event_ids);

CREATE INDEX IF NOT EXISTS beliefs_tsv_gin_idx
  ON beliefs USING GIN (tsv);

CREATE OR REPLACE VIEW current_beliefs AS
SELECT
  belief_id,
  workspace_id,
  topic,
  key,
  value,
  valid_from,
  valid_to,
  recorded_at,
  superseded_at,
  supersedes_id,
  origin_trust,
  source_event_ids,
  quote,
  status
FROM beliefs
WHERE valid_to IS NULL
  AND superseded_at IS NULL
  AND status = 'active';

-- ---------------------------------------------------------------------------
-- 5. Human-gated belief proposals
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS proposals (
  proposal_id      TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  topic            TEXT NOT NULL
                   CHECK (topic IN ('architecture', 'decision', 'convention', 'constraint', 'dependency', 'ops', 'preference')),
  key              TEXT NOT NULL,
  value            TEXT NOT NULL,
  supersedes_id    TEXT REFERENCES beliefs(belief_id) ON DELETE SET NULL,
  origin_trust     TEXT NOT NULL DEFAULT 'external_untrusted'
                   CHECK (origin_trust IN ('human_verified', 'internal_tool', 'external_untrusted')),
  source_event_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  quote            TEXT CHECK (quote IS NULL OR char_length(quote) <= 300),
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'approved', 'rejected', 'quarantined')),
  decided_by       TEXT,
  decided_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS proposals_ws_status_created_idx
  ON proposals (workspace_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS proposals_source_events_gin_idx
  ON proposals USING GIN (source_event_ids);

-- ---------------------------------------------------------------------------
-- 6. L3 CLAUDE.md SHA-256 pins, durable wake leases, and hot/cold watermarks
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS claude_md_pins (
  workspace_id    TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  approved_sha256 TEXT NOT NULL CHECK (approved_sha256 ~ '^[0-9a-fA-F]{64}$'),
  approved_by     TEXT NOT NULL,
  approved_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS project_wake_leases (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  holder_id    TEXT NOT NULL,
  acquired_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  wake_pending BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS project_wake_leases_expires_idx
  ON project_wake_leases (expires_at);

CREATE TABLE IF NOT EXISTS memory_watermarks (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  cold_max_seq BIGINT NOT NULL DEFAULT 0 CHECK (cold_max_seq >= 0),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
