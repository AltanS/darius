-- Additive migration: persist advertised worker repo slugs for repo-affinity routing.
ALTER TABLE workers
  ADD COLUMN IF NOT EXISTS repos JSONB NOT NULL DEFAULT '[]'::jsonb;
