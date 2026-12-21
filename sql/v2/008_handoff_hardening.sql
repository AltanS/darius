-- Additive migration 008: durable global operator audit log for fleet-wide
-- human rulings (where workspace_id IS NULL and events.workspace_id FK cannot apply),
-- plus index for pruning terminal approval_handoffs rows.

CREATE TABLE IF NOT EXISTS operator_audit_log (
  id           TEXT PRIMARY KEY,
  ruling       TEXT NOT NULL,
  actor_id     TEXT NOT NULL,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_operator_audit_log_created
  ON operator_audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approval_handoffs_terminal_created
  ON approval_handoffs (created_at)
  WHERE status IN ('claimed', 'denied', 'expired');
