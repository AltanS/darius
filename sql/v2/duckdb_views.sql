-- darius v2 DuckDB analytical views over immutable event logs.
-- Djinns query these read-only views (and raw workspace_events) via DuckDB SQL.
-- Expects a base table or Parquet relation named `raw_events` with columns:
--   event_id VARCHAR, seq BIGINT, workspace_id VARCHAR, djinn_id VARCHAR,
--   run_id VARCHAR, kind VARCHAR, zone VARCHAR, origin_trust VARCHAR,
--   source_event_ids VARCHAR[], payload_json JSON, created_at TIMESTAMP

CREATE OR REPLACE VIEW v_workspace_events AS
SELECT
  event_id,
  seq,
  workspace_id,
  djinn_id,
  run_id,
  kind,
  zone,
  COALESCE(origin_trust, CASE WHEN zone = 'trusted' THEN 'human_verified' ELSE 'external_untrusted' END) AS origin_trust,
  source_event_ids,
  payload_json,
  created_at
FROM raw_events;

CREATE OR REPLACE VIEW v_trusted_rulings AS
SELECT
  event_id,
  seq,
  workspace_id,
  djinn_id,
  kind,
  zone,
  COALESCE(origin_trust, CASE WHEN zone = 'trusted' THEN 'human_verified' ELSE 'external_untrusted' END) AS origin_trust,
  source_event_ids,
  json_extract_string(payload_json, '$.key') AS subject_key,
  json_extract_string(payload_json, '$.decision') AS decision,
  json_extract_string(payload_json, '$.note') AS ruling_note,
  payload_json,
  created_at
FROM raw_events
WHERE zone = 'trusted'
  AND COALESCE(origin_trust, CASE WHEN zone = 'trusted' THEN 'human_verified' ELSE 'external_untrusted' END) = 'human_verified'
  AND kind IN ('candle.answered', 'candle.accepted', 'operator.ruling', 'approval.resolved');

CREATE OR REPLACE VIEW v_lit_candles AS
WITH ranked AS (
  SELECT
    workspace_id,
    json_extract_string(payload_json, '$.key') AS candle_key,
    json_extract_string(payload_json, '$.title') AS title,
    json_extract_string(payload_json, '$.severity') AS severity,
    json_extract_string(payload_json, '$.state') AS state,
    zone,
    djinn_id AS owning_djinn_id,
    event_id,
    created_at,
    ROW_NUMBER() OVER (
      PARTITION BY workspace_id, json_extract_string(payload_json, '$.key')
      ORDER BY seq DESC
    ) AS rn
  FROM raw_events
  WHERE kind IN ('candle.lit', 'candle.answered', 'candle.accepted', 'candle.out')
)
SELECT
  workspace_id,
  candle_key,
  title,
  severity,
  state,
  zone,
  owning_djinn_id,
  event_id,
  created_at
FROM ranked
WHERE rn = 1 AND state = 'lit';

CREATE OR REPLACE VIEW v_recent_findings AS
SELECT
  event_id,
  workspace_id,
  djinn_id,
  run_id,
  zone,
  source_event_ids,
  json_extract_string(payload_json, '$.key') AS finding_key,
  json_extract_string(payload_json, '$.severity') AS severity,
  json_extract_string(payload_json, '$.summary') AS summary,
  created_at
FROM raw_events
WHERE kind = 'finding.recorded'
ORDER BY seq DESC;

CREATE OR REPLACE VIEW v_vigil_latest AS
WITH ranked AS (
  SELECT
    workspace_id,
    json_extract_string(payload_json, '$.vigil_slug') AS vigil_slug,
    json_extract_string(payload_json, '$.outcome') AS outcome,
    json_extract_string(payload_json, '$.detail') AS detail,
    zone,
    event_id,
    run_id,
    created_at,
    ROW_NUMBER() OVER (
      PARTITION BY workspace_id, json_extract_string(payload_json, '$.vigil_slug')
      ORDER BY seq DESC
    ) AS rn
  FROM raw_events
  WHERE kind = 'vigil.checked'
)
SELECT
  workspace_id,
  vigil_slug,
  outcome,
  detail,
  zone,
  event_id,
  run_id,
  created_at
FROM ranked
WHERE rn = 1;
