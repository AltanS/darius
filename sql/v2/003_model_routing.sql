-- Human-approved trusted model overrides (Option A: remap concrete pins like
-- 'sonnet' -> 'gemini-2.5-pro' without mutating .darius.toml files).

CREATE TABLE IF NOT EXISTS workspace_model_overrides (
  id               TEXT PRIMARY KEY,
  workspace_id     TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  from_model       TEXT NOT NULL,
  to_model         TEXT NOT NULL,
  approved_by      TEXT NOT NULL,
  trusted_event_id TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS workspace_model_overrides_scope_idx
  ON workspace_model_overrides (COALESCE(workspace_id, '__global__'), from_model);
