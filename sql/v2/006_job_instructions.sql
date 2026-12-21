-- darius v2 migration 006: scheduled job skill_path, instructions, and fixed_allowed_urls
-- Purely additive and idempotent for live PostgreSQL 17 upgrades.

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS skill_path TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS instructions TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS fixed_allowed_urls TEXT[];
