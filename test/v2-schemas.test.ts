import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { canWriteTrustZone, parseImmutableEventJson } from "../src/v2/contracts/events.ts";

const ROOT = join(import.meta.dirname, "..");

test("Postgres initial DDL defines all core v2 tables and constraints", () => {
  const ddl = readFileSync(join(ROOT, "sql/v2/001_initial.sql"), "utf8");
  const requiredTables = [
    "workspaces",
    "workspace_repos",
    "workers",
    "workspace_keys",
    "djinns",
    "djinn_messages",
    "jobs",
    "runs",
    "run_steps",
    "candles",
    "approvals",
    "api_tokens",
    "capability_policies",
    "spend_ledger",
    "mcp_event_edges",
    "events",
    "milestones",
    "specs",
    "spec_deps",
    "spec_checks",
    "worklog_threads",
    "worklog_entries",
    "spec_claims",
  ];
  for (const table of requiredTables) {
    assert.match(ddl, new RegExp(`CREATE TABLE ${table}\\b`), `missing table ${table}`);
  }
  assert.match(ddl, /UNIQUE \(workspace_id, key\)/);
  assert.match(ddl, /CHECK \(zone IN \('trusted', 'untrusted'\)\)/);
  assert.match(ddl, /CHECK \(scope <> 'approve' OR is_human = true\)/);
  assert.match(ddl, /CHECK \(state IN \('lit', 'answered', 'accepted', 'out'\)\)/);
});

test("DuckDB analytical views define read-only views over immutable events", () => {
  const sql = readFileSync(join(ROOT, "sql/v2/duckdb_views.sql"), "utf8");
  for (const view of ["v_workspace_events", "v_trusted_rulings", "v_lit_candles", "v_recent_findings", "v_vigil_latest"]) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE VIEW ${view}\\b`), `missing view ${view}`);
  }
  assert.match(sql, /WHERE zone = 'trusted'/);
});

test("canWriteTrustZone restricts trusted writes to human operators", () => {
  assert.equal(canWriteTrustZone("untrusted", false), true);
  assert.equal(canWriteTrustZone("untrusted", true), true);
  assert.equal(canWriteTrustZone("trusted", false), false);
  assert.equal(canWriteTrustZone("trusted", true), true);
});

test("parseImmutableEventJson validates valid envelopes and rejects bad fields", () => {
  const valid = parseImmutableEventJson(
    JSON.stringify({
      event_id: "ev_01",
      workspace_id: "ws_demo",
      djinn_id: "dj_master",
      run_id: null,
      kind: "candle.answered",
      zone: "trusted",
      source_event_ids: ["ev_00"],
      payload: { key: "vigil:daily", decision: "fix" },
      created_at: "2026-12-14T10:00:00Z",
    }),
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.zone, "trusted");
    assert.deepEqual(valid.value.source_event_ids, ["ev_00"]);
  }

  const badZone = parseImmutableEventJson(
    JSON.stringify({
      event_id: "ev_02",
      workspace_id: "ws_demo",
      kind: "djinn.turn",
      zone: "admin",
      source_event_ids: [],
      payload: {},
      created_at: "2026-12-14T10:00:00Z",
    }),
  );
  assert.equal(badZone.ok, false);

  const badTime = parseImmutableEventJson(
    JSON.stringify({
      event_id: "ev_03",
      workspace_id: "ws_demo",
      kind: "djinn.turn",
      zone: "untrusted",
      source_event_ids: [],
      payload: {},
      created_at: "not-a-date",
    }),
  );
  assert.equal(badTime.ok, false);
});
