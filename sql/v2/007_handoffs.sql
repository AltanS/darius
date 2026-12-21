-- Additive migration 007: short-lived single-use approval handoffs for QR-based
-- vault credential staging (`darius vault push`) and device pairing (`darius pair`).
--
-- Security invariants:
-- - Staged secrets are encrypted at rest with AES-256-GCM before insertion and are
--   never activated in `workspace_keys` until confirmed by an approver device.
-- - Paired device tokens are strictly capped at `read` or `order` scope (never
--   `approve`) and their one-time encrypted pickup payload is wiped on first claim.

CREATE TABLE IF NOT EXISTS approval_handoffs (
  id                    TEXT PRIMARY KEY,
  kind                  TEXT NOT NULL CHECK (kind IN ('store_key', 'pair_device')),
  status                TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'claimed', 'expired')),
  requested_by          TEXT NOT NULL,
  workspace_id          TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  verify_code           TEXT NOT NULL,
  claim_secret_sha256   TEXT NOT NULL,
  meta_json             JSONB NOT NULL DEFAULT '{}'::jsonb,
  staged_ciphertext_hex TEXT,
  staged_nonce_hex      TEXT,
  staged_tag_hex        TEXT,
  result_ciphertext_hex TEXT,
  result_nonce_hex      TEXT,
  result_tag_hex        TEXT,
  resolved_by           TEXT,
  trusted_event_id      TEXT,
  expires_at            TIMESTAMPTZ NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at           TIMESTAMPTZ,
  claimed_at            TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_approval_handoffs_status_expires
  ON approval_handoffs (status, expires_at);
