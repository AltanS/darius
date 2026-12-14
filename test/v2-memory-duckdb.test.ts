import { test } from "node:test";
import assert from "node:assert/strict";

import { applyCandleAction, lightCandle } from "../src/v2/control-plane/candles.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import {
  buildScopedDuckDbScript,
  createStoreMemoryBackend,
  executeScopedMemoryQuery,
} from "../src/v2/memory/duckdb-memory.ts";

test("executeScopedMemoryQuery enforces read-only SQL, workspace isolation, derived views, row caps, and two-zone summaries", async () => {
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_a",
    slug: "alpha",
    displayName: "Alpha",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 20,
    createdAt: "2026-12-14T10:00:00Z",
  });
  store.upsertWorkspace({
    id: "ws_b",
    slug: "beta",
    displayName: "Beta",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 20,
    createdAt: "2026-12-14T10:00:00Z",
  });

  // Seed ws_a: one answered Candle (trusted ruling), one lit Candle, one finding, one vigil.
  lightCandle(store, { workspaceId: "ws_a", key: "seo:h1", title: "H1 dropped", body: "Rank worse", severity: "high" });
  applyCandleAction(store, {
    workspaceId: "ws_a",
    key: "seo:h1",
    action: "answer",
    note: "Restore previous H1.",
    actorId: "phone-1",
    isHumanOperator: true,
  });
  lightCandle(store, { workspaceId: "ws_a", key: "vigil:feed", title: "Feed stale", body: "Missing rows", severity: "medium" });
  store.appendEvent({
    workspaceId: "ws_a",
    djinnId: "dj_master_ws_a",
    runId: "r1",
    kind: "finding.recorded",
    zone: "untrusted",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: { key: "offer:1", severity: "medium", summary: "Missing min deposit" },
  });
  store.appendEvent({
    workspaceId: "ws_a",
    djinnId: null,
    runId: "r2",
    kind: "vigil.checked",
    zone: "untrusted",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: { vigil_slug: "feed-fresh", outcome: "fail", detail: "exit 1" },
  });

  // Seed ws_b secret ruling to prove ws_a can never see ws_b.
  store.appendEvent({
    workspaceId: "ws_b",
    djinnId: null,
    runId: null,
    kind: "operator.ruling",
    zone: "trusted",
    isHumanOperator: true,
    sourceEventIds: [],
    payload: { key: "beta:secret", decision: "keep", note: "Workspace B only" },
  });

  const backend = createStoreMemoryBackend(store);

  // Trusted rulings view returns ws_a's ruling only.
  const rulings = await executeScopedMemoryQuery(backend, {
    workspaceId: "ws_a",
    sql: "SELECT * FROM v_trusted_rulings",
  });
  assert.equal(rulings.ok, true);
  if (rulings.ok) {
    assert.equal(rulings.value.rows.length, 1);
    assert.equal(rulings.value.rows[0]?.subject_key, "seo:h1");
    assert.equal(rulings.value.trustSummary.trustedCount, 1);
    assert.equal(rulings.value.trustSummary.untrustedCount, 0);
    assert.equal(rulings.value.quoteNotice, null);
  }

  // Lit candles view returns only currently lit candle (`vigil:feed`), not answered `seo:h1`.
  const lit = await executeScopedMemoryQuery(backend, {
    workspaceId: "ws_a",
    sql: "SELECT * FROM v_lit_candles",
  });
  assert.equal(lit.ok, true);
  if (lit.ok) {
    assert.equal(lit.value.rows.length, 1);
    assert.equal(lit.value.rows[0]?.candle_key, "vigil:feed");
  }

  // Findings view includes untrusted quote notice.
  const findings = await executeScopedMemoryQuery(backend, {
    workspaceId: "ws_a",
    sql: "SELECT * FROM v_recent_findings",
  });
  assert.equal(findings.ok, true);
  if (findings.ok) {
    assert.equal(findings.value.rows.length, 1);
    assert.equal(findings.value.trustSummary.untrustedCount, 1);
    assert.ok(findings.value.quoteNotice !== null);
  }

  // Attempting to query ws_b from ws_a returns 0 rows.
  const crossWs = await executeScopedMemoryQuery(backend, {
    workspaceId: "ws_a",
    sql: "SELECT * FROM v_trusted_rulings WHERE workspace_id = 'ws_b'",
  });
  assert.equal(crossWs.ok, true);
  if (crossWs.ok) assert.equal(crossWs.value.rows.length, 0);

  // Row limit truncation flag works accurately.
  const capped = await executeScopedMemoryQuery(backend, {
    workspaceId: "ws_a",
    sql: "SELECT * FROM v_workspace_events",
    maxRows: 2,
  });
  assert.equal(capped.ok, true);
  if (capped.ok) {
    assert.equal(capped.value.rows.length, 2);
    assert.equal(capped.value.truncated, true);
  }

  // Mutating SQL is refused.
  const mut = await executeScopedMemoryQuery(backend, {
    workspaceId: "ws_a",
    sql: "DROP TABLE raw_events",
  });
  assert.equal(mut.ok, false);

  // DuckDB CLI script scopes raw_events strictly to workspace_id.
  const script = buildScopedDuckDbScript({
    sourceGlob: "/data/events/ws_a/**/*.parquet",
    format: "parquet",
    workspaceId: "ws_a",
    validatedSql: "SELECT * FROM v_trusted_rulings",
    limit: 25,
  });
  assert.match(script, /WHERE workspace_id = 'ws_a'/);
  assert.match(script, /CREATE OR REPLACE VIEW v_trusted_rulings/);
  assert.match(script, /LIMIT 26/);
});
