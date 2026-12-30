import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JsonValue } from "../src/core/model.ts";
import { isEventKind } from "../src/v2/contracts/events.ts";
import { isFiniteNumber, isJsonRecord, isString, type JsonRecord } from "../src/v2/contracts/json.ts";
import { hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { applyCandleAction, lightCandle } from "../src/v2/control-plane/candles.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { quarantineEventLineage } from "../src/v2/memory/beliefs.ts";
import {
  buildScopedDuckDbScript,
  buildStrippedDuckDbEnv,
  createDuckDbCliBackend,
  createStoreMemoryBackend,
  executeScopedMemoryQuery,
  FAIL_CLOSED_ORIGIN_TRUST_SQL,
  queryMemoryTemplate,
  UNTRUSTED_QUOTE_NOTICE,
  type DuckDbSqlBackend,
} from "../src/v2/memory/duckdb-memory.ts";
import { createLocalDirSinkTarget, flushEventsToSink } from "../src/v2/memory/event-sink.ts";
import { createHybridMemoryBackend } from "../src/v2/memory/hybrid-backend.ts";
import { purgeEventsFromParquet } from "../src/v2/memory/purge.ts";

const BIN = join(import.meta.dirname, "..", "bin", "darius");

function seedWorkspace(store: MemoryControlPlaneStore, id: string = "ws_live"): void {
  store.upsertWorkspace({
    id,
    slug: id.replace(/^ws_/u, ""),
    displayName: "Live DuckDB Workspace",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 25,
    createdAt: "2026-12-30T10:00:00.000Z",
  });
}

function walkNdjsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const entries = spawnSync("find", [dir, "-type", "f", "-name", "*.ndjson"], { encoding: "utf8" });
  return (entries.stdout || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * In-process NDJSON cold file evaluator used to verify cold DuckDB script inputs
 * and cold/hot watermark splits deterministically even on hosts without `duckdb` on PATH.
 */
function createNdjsonColdEvaluatorBackend(rootDir: string, prefix: string): DuckDbSqlBackend {
  return {
    async queryScoped(req): Promise<readonly JsonRecord[]> {
      // Also validate that buildScopedDuckDbScript generates valid locked-down SQL for this exact call.
      const script = buildScopedDuckDbScript({
        sourceGlob: join(rootDir, prefix, req.workspaceId, "**", "*.ndjson"),
        format: "ndjson",
        workspaceId: req.workspaceId,
        validatedSql: req.validatedSql,
        limit: req.limit,
        dataset: req.dataset,
        excludeExternalTrustLabel: req.excludeExternalTrustLabel,
        quarantinedEventIds: req.quarantinedEventIds,
        maxSeq: req.maxSeq,
      });
      assert.ok(script.includes("SET disabled_filesystems = 'LocalFileSystem';"));
      assert.ok(script.includes("LEFT ANTI JOIN _darius_quarantined USING (event_id)"));

      const tempStore = new MemoryControlPlaneStore();
      const wsDir = join(rootDir, prefix, req.workspaceId);
      const quarantined = new Set(req.quarantinedEventIds ?? []);

      for (const filePath of walkNdjsonFiles(wsDir)) {
        const text = readFileSync(filePath, "utf8");
        for (const line of text.split("\n")) {
          const trimmed = line.trim();
          if (trimmed.length === 0) continue;
          const row: JsonValue = JSON.parse(trimmed);
          if (!isJsonRecord(row)) continue;
          const eventId = isString(row.event_id) ? row.event_id : "";
          const seq = isFiniteNumber(row.seq) ? row.seq : Number(row.seq ?? 0);
          if (quarantined.has(eventId)) continue;
          if (req.maxSeq !== undefined && seq > req.maxSeq) continue;
          const payloadRaw: JsonValue = isString(row.payload_json) ? JSON.parse(row.payload_json) : {};
          const payload = isJsonRecord(payloadRaw) ? payloadRaw : {};
          const zone = row.zone === "trusted" ? "trusted" : "untrusted";
          const originTrust =
            row.origin_trust === "human_verified" ||
            row.origin_trust === "internal_tool" ||
            row.origin_trust === "external_untrusted"
              ? row.origin_trust
              : zone === "trusted"
                ? "human_verified"
                : "external_untrusted";
          tempStore.hydrateEvent({
            event_id: eventId,
            seq,
            workspace_id: isString(row.workspace_id) ? row.workspace_id : "",
            djinn_id: isString(row.djinn_id) ? row.djinn_id : null,
            run_id: isString(row.run_id) ? row.run_id : null,
            kind: isString(row.kind) && isEventKind(row.kind) ? row.kind : "finding.recorded",
            zone,
            origin_trust: originTrust,
            originTrust,
            source_event_ids: Array.isArray(row.source_event_ids)
              ? row.source_event_ids.filter((x): x is string => isString(x))
              : [],
            payload,
            created_at: isString(row.created_at) ? row.created_at : "2026-12-30T10:00:00.000Z",
            flushedParquetKey: filePath,
          });
        }
      }

      return createStoreMemoryBackend(tempStore).queryScoped({
        ...req,
        minSeq: 0,
      });
    },
  };
}

test("buildScopedDuckDbScript enforces all extension/filesystem lockdowns, fail-closed origin_trust, maxSeq, and quarantined anti-join", () => {
  const script = buildScopedDuckDbScript({
    sourceGlob: "/archive/darius/events/ws_live/**/*.parquet",
    format: "parquet",
    workspaceId: "ws_live",
    validatedSql: "SELECT * FROM v_workspace_events ORDER BY seq DESC",
    limit: 20,
    quarantinedEventIds: ["ev_poison_1", "ev_poison_2"],
    maxSeq: 42,
  });

  // Verify every required lockdown directive.
  for (const directive of [
    "SET allow_unsigned_extensions = false;",
    "SET allow_community_extensions = false;",
    "SET autoinstall_known_extensions = false;",
    "SET autoload_known_extensions = false;",
    "SET disabled_filesystems = 'LocalFileSystem';",
    "SET enable_external_access = false;",
    "SET lock_configuration = true;",
  ]) {
    assert.ok(script.includes(directive), `missing DuckDB lockdown directive: ${directive}`);
  }

  // Verify fail-closed origin_trust COALESCE for legacy Parquet rows without origin_trust column.
  assert.ok(script.includes(FAIL_CLOSED_ORIGIN_TRUST_SQL));
  assert.ok(script.includes("UNION ALL BY NAME"));

  // Verify quarantined event anti-join and cold watermark seq ceiling.
  assert.ok(script.includes("INSERT INTO _darius_quarantined VALUES ('ev_poison_1'), ('ev_poison_2');"));
  assert.ok(script.includes("LEFT ANTI JOIN _darius_quarantined USING (event_id)"));
  assert.ok(script.includes("WHERE workspace_id = 'ws_live' AND seq <= 42"));

  // Verify strict execution order: read_parquet BEFORE filesystem/extension lockdowns BEFORE query SELECT.
  const readIdx = script.indexOf("read_parquet(");
  const disableFsIdx = script.indexOf("SET disabled_filesystems = 'LocalFileSystem';");
  const lockCfgIdx = script.indexOf("SET lock_configuration = true;");
  const queryIdx = script.indexOf("SELECT * FROM (SELECT * FROM v_workspace_events");
  assert.ok(readIdx > 0 && readIdx < disableFsIdx);
  assert.ok(disableFsIdx < lockCfgIdx);
  assert.ok(lockCfgIdx < queryIdx);

  // Stripped env contains ONLY PATH (zero vault or S3 secrets).
  const stripped = buildStrippedDuckDbEnv();
  assert.deepEqual(Object.keys(stripped), ["PATH"]);
});

test("createDuckDbCliBackend invokes binary with stripped env and locked-down script on stdin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-fake-duckdb-"));
  try {
    const captureScript = join(dir, "captured.sql");
    const captureEnv = join(dir, "captured.env");
    const fakeBin = join(dir, "fake-duckdb");
    writeFileSync(
      fakeBin,
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        `cat > "${captureScript}"`,
        `env > "${captureEnv}"`,
        `printf '[{"event_id":"ev_cold_1","seq":1,"origin_trust":"external_untrusted"}]\n'`,
      ].join("\n"),
      "utf8",
    );
    chmodSync(fakeBin, 0o755);

    const backend = createDuckDbCliBackend({
      sourceGlob: join(dir, "*.parquet"),
      format: "parquet",
      duckdbBin: fakeBin,
    });
    const rows = await backend.queryScoped({
      workspaceId: "ws_live",
      validatedSql: "SELECT * FROM v_workspace_events",
      limit: 10,
      quarantinedEventIds: ["ev_q_1"],
      maxSeq: 5,
    });

    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.event_id, "ev_cold_1");

    const stdinSql = readFileSync(captureScript, "utf8");
    assert.ok(stdinSql.includes("SET disabled_filesystems = 'LocalFileSystem';"));
    assert.ok(stdinSql.includes("'ev_q_1'"));
    assert.ok(stdinSql.includes("AND seq <= 5"));

    const childEnv = readFileSync(captureEnv, "utf8");
    assert.equal(childEnv.includes("VAULT_MASTER_KEY_HEX="), false);
    assert.equal(childEnv.includes("DARIUS_S3_SECRET_ACCESS_KEY="), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hybrid hot/cold backend honors cold_max_seq watermark without duplicates, anti-joins quarantined events, and reconciles stateful views", async () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-hybrid-mem-"));
  try {
    const store = new MemoryControlPlaneStore();
    seedWorkspace(store);

    // 1. Seed cold batch (seq 1..3): one finding, one lit candle, one poisoned event.
    const evColdFinding = store.appendEvent({
      workspaceId: "ws_live",
      djinnId: "dj_1",
      runId: "r_cold",
      kind: "finding.recorded",
      zone: "untrusted",
      originTrust: "internal_tool",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { key: "perf:cold", severity: "medium", summary: "Cold archive latency finding" },
      createdAt: "2026-12-29T10:00:00.000Z",
    });
    lightCandle(store, {
      workspaceId: "ws_live",
      key: "ops:cold-candle",
      title: "Cold candle later answered in hot",
      body: "Needs ruling",
      severity: "high",
      nowIso: "2026-12-29T11:00:00.000Z",
    });
    const evPoison = store.appendEvent({
      workspaceId: "ws_live",
      djinnId: "dj_1",
      runId: "r_poison",
      kind: "finding.recorded",
      zone: "untrusted",
      originTrust: "external_untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { key: "poison:cold", severity: "high", summary: "POISONED COLD EVENT" },
      createdAt: "2026-12-29T12:00:00.000Z",
    });

    // Flush cold batch to local archive -> advances memory_watermarks.cold_max_seq to 3!
    const flushReport = await flushEventsToSink(store, {
      target: createLocalDirSinkTarget(dir),
      prefix: "darius/events/",
    });
    assert.equal(flushReport.flushedCount, 3);
    assert.equal(store.getMemoryWatermark("ws_live")?.coldMaxSeq, 3);

    // 2. Append hot events (seq > 3): answer the cold candle (trusted ruling) + record new hot finding.
    applyCandleAction(store, {
      workspaceId: "ws_live",
      key: "ops:cold-candle",
      action: "answer",
      note: "Resolved in hot tier.",
      actorId: "device:phone-1",
      isHumanOperator: true,
      nowIso: "2026-12-30T09:00:00.000Z",
    });
    const evHotFinding = store.appendEvent({
      workspaceId: "ws_live",
      djinnId: "dj_1",
      runId: "r_hot",
      kind: "finding.recorded",
      zone: "untrusted",
      originTrust: "internal_tool",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { key: "perf:hot", severity: "low", summary: "Hot tier finding" },
      createdAt: "2026-12-30T09:30:00.000Z",
    });
    lightCandle(store, {
      workspaceId: "ws_live",
      key: "ops:hot-candle",
      title: "Active hot candle",
      body: "Still lit",
      severity: "medium",
      nowIso: "2026-12-30T09:45:00.000Z",
    });

    // 3. Quarantine the already-flushed cold event `evPoison`!
    quarantineEventLineage(store, "ws_live", evPoison.event_id, { nowIso: "2026-12-30T10:00:00.000Z" });

    // 4. Query via live hybrid backend (cold NDJSON evaluator + hot store).
    const hybrid = createHybridMemoryBackend({
      store,
      coldArchiveDir: dir,
      archivePrefix: "darius/events/",
      createColdBackend: () => createNdjsonColdEvaluatorBackend(dir, "darius/events/"),
    });

    // All non-quarantined events across cold + hot: 7 total (applyCandleAction also enqueues djinn.message) minus 1 quarantined = 6 unique rows.
    const expectedNonQuarantined = store.listEventsSince(0, "ws_live").length - 1;
    assert.equal(expectedNonQuarantined, 6);
    const allEvents = await executeScopedMemoryQuery(hybrid, {
      workspaceId: "ws_live",
      sql: "SELECT * FROM v_workspace_events ORDER BY seq ASC",
    });
    assert.equal(allEvents.ok, true);
    if (!allEvents.ok) return;
    assert.equal(allEvents.value.rows.length, 6);
    const ids = allEvents.value.rows.map((r) => String(r.event_id));
    assert.equal(new Set(ids).size, 6, "zero duplicate rows across cold/hot watermark boundary");
    assert.ok(ids.includes(evColdFinding.event_id));
    assert.ok(ids.includes(evHotFinding.event_id));
    assert.equal(ids.includes(evPoison.event_id), false, "quarantined cold event must never be resurrected");

    // COUNT(*) sums cleanly across cold + hot without double-counting.
    const countRes = await executeScopedMemoryQuery(hybrid, {
      workspaceId: "ws_live",
      sql: "SELECT COUNT(*) FROM v_workspace_events",
    });
    assert.equal(countRes.ok, true);
    if (countRes.ok) {
      assert.equal(countRes.value.rows[0]?.count, 6);
    }

    // Stateful v_lit_candles drops cold candle answered in hot and retains hot lit candle!
    const litRes = await queryMemoryTemplate(hybrid, {
      workspaceId: "ws_live",
      template: "lit_candles",
    });
    assert.equal(litRes.ok, true);
    if (litRes.ok) {
      assert.equal(litRes.value.rows.length, 1);
      assert.equal(litRes.value.rows[0]?.candle_key, "ops:hot-candle");
    }

    // Clean fallback to hot store when coldArchiveDir is absent.
    const fallbackHybrid = createHybridMemoryBackend({ store });
    const fallbackRes = await queryMemoryTemplate(fallbackHybrid, {
      workspaceId: "ws_live",
      template: "recent_events",
    });
    assert.equal(fallbackRes.ok, true);
    if (fallbackRes.ok) {
      assert.equal(fallbackRes.value.rows.length, 6);
      assert.equal(fallbackRes.value.rows.some((r) => r.event_id === evPoison.event_id), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parameterized queryMemoryTemplate covers all 7 templates and wires cleanly through HTTP /v2/memory/query", async () => {
  const store = new MemoryControlPlaneStore();
  seedWorkspace(store);
  store.addApiToken({
    id: "tok_mem_read",
    label: "mem-reader",
    tokenHash: hashApiToken("mem-secret"),
    scope: "read",
    isHuman: false,
    workspaceId: "ws_live",
    revokedAt: null,
  });

  lightCandle(store, { workspaceId: "ws_live", key: "c:1", title: "Need sign-off", body: "Sign off", severity: "high" });
  applyCandleAction(store, {
    workspaceId: "ws_live",
    key: "c:1",
    action: "answer",
    note: "Approved PostgreSQL 17 migration.",
    actorId: "phone-1",
    isHumanOperator: true,
  });
  lightCandle(store, { workspaceId: "ws_live", key: "c:2", title: "Open alert", body: "Check", severity: "medium" });
  store.appendEvent({
    workspaceId: "ws_live",
    djinnId: "dj_1",
    runId: "r1",
    kind: "finding.recorded",
    zone: "untrusted",
    originTrust: "internal_tool",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: { key: "f:1", severity: "low", summary: "UniqueNeedleKeyword found in build" },
  });
  store.appendEvent({
    workspaceId: "ws_live",
    djinnId: null,
    runId: "r2",
    kind: "vigil.checked",
    zone: "untrusted",
    originTrust: "internal_tool",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: { vigil_slug: "nightly-backup", outcome: "pass", detail: "ok" },
  });

  const backend = createHybridMemoryBackend({ store });

  const recent = await queryMemoryTemplate(backend, { workspaceId: "ws_live", template: "recent_events", limit: 3 });
  assert.equal(recent.ok, true);
  if (recent.ok) {
    assert.equal(recent.value.rows.length, 3);
    assert.equal(recent.value.dataset, "all_untrusted");
    assert.equal(recent.value.quoteNotice, UNTRUSTED_QUOTE_NOTICE);
  }

  const searched = await queryMemoryTemplate(backend, {
    workspaceId: "ws_live",
    template: "search_text",
    query: "uniqueneedlekeyword",
  });
  assert.equal(searched.ok, true);
  if (searched.ok) {
    assert.equal(searched.value.rows.length, 1);
    assert.equal(searched.value.rows[0]?.kind, "finding.recorded");
  }

  const rulings = await queryMemoryTemplate(backend, { workspaceId: "ws_live", template: "trusted_rulings" });
  assert.equal(rulings.ok, true);
  if (rulings.ok) {
    assert.equal(rulings.value.dataset, "trusted_only");
    assert.equal(rulings.value.quoteNotice, null);
    assert.equal(rulings.value.rows.length, 1);
    assert.equal(rulings.value.rows[0]?.ruling_note, "Approved PostgreSQL 17 migration.");
  }

  const lit = await queryMemoryTemplate(backend, { workspaceId: "ws_live", template: "lit_candles" });
  assert.equal(lit.ok, true);
  if (lit.ok) {
    assert.equal(lit.value.rows.length, 1);
    assert.equal(lit.value.rows[0]?.candle_key, "c:2");
  }

  const findings = await queryMemoryTemplate(backend, { workspaceId: "ws_live", template: "recent_findings" });
  assert.equal(findings.ok, true);
  if (findings.ok) assert.equal(findings.value.rows.length, 1);

  const vigils = await queryMemoryTemplate(backend, { workspaceId: "ws_live", template: "vigil_latest" });
  assert.equal(vigils.ok, true);
  if (vigils.ok) {
    assert.equal(vigils.value.rows.length, 1);
    assert.equal(vigils.value.rows[0]?.vigil_slug, "nightly-backup");
  }

  const byKind = await queryMemoryTemplate(backend, {
    workspaceId: "ws_live",
    template: "by_kind",
    kind: "vigil.checked",
  });
  assert.equal(byKind.ok, true);
  if (byKind.ok) assert.equal(byKind.value.rows.length, 1);

  // Rejects unknown templates, invalid kinds, and SQL injection delimiters.
  assert.equal((await queryMemoryTemplate(backend, { workspaceId: "ws_live", template: "drop_all" })).ok, false);
  assert.equal((await queryMemoryTemplate(backend, { workspaceId: "ws_live", template: "by_kind", kind: "invalid" })).ok, false);
  assert.equal(
    (await queryMemoryTemplate(backend, { workspaceId: "ws_live", template: "search_text", query: "foo; DROP TABLE x" })).ok,
    false,
  );

  // HTTP POST /v2/memory/query accepts template mode via live hybrid backend.
  const authConfig: AuthConfig = {
    proxyIps: ["127.0.0.1"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["phone-1"],
    vaultMasterKeyHex: null,
  };
  const httpRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/memory/query",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer mem-secret",
      tailnetDevice: null,
      body: JSON.stringify({ workspaceId: "ws_live", template: "trusted_rulings" }),
    },
    { store, authConfig, eventsHub: new McpEventsHub() },
  );
  assert.equal(httpRes.status, 200);
  assert.match(JSON.stringify(httpRes.body), /Approved PostgreSQL 17 migration/);
});

test("purgeEventsFromParquet rewrites partitions cleanly, tombstones hot rows, preserves event_lineage, and works via CLI", async () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-purge-test-"));
  try {
    const store = new MemoryControlPlaneStore();
    seedWorkspace(store);

    const evKeep = store.appendEvent({
      workspaceId: "ws_live",
      djinnId: "dj_1",
      runId: null,
      kind: "finding.recorded",
      zone: "untrusted",
      originTrust: "internal_tool",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { summary: "Safe observation to keep" },
      createdAt: "2026-12-30T08:00:00.000Z",
    });
    const evDelete = store.appendEvent({
      workspaceId: "ws_live",
      djinnId: "dj_1",
      runId: null,
      kind: "finding.recorded",
      zone: "untrusted",
      originTrust: "external_untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { summary: "Sensitive PII payload that must be purged" },
      createdAt: "2026-12-30T08:05:00.000Z",
    });
    const evSoleDay = store.appendEvent({
      workspaceId: "ws_live",
      djinnId: "dj_1",
      runId: null,
      kind: "finding.recorded",
      zone: "untrusted",
      originTrust: "external_untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { summary: "Only row in its day partition" },
      createdAt: "2026-12-29T08:00:00.000Z",
    });

    const flushed = await flushEventsToSink(store, { target: createLocalDirSinkTarget(dir) });
    assert.equal(flushed.flushedCount, 3);
    assert.equal(flushed.partitions.length, 2);

    // 1. Programmatic purge of evDelete (rewrites day 30 partition) + evSoleDay (deletes day 29 partition).
    const report = await purgeEventsFromParquet({
      workspaceId: "ws_live",
      eventIds: [evDelete.event_id, evSoleDay.event_id],
      store,
      archiveDir: dir,
      nowIso: "2026-12-30T12:00:00.000Z",
    });
    assert.equal(report.partitionsScanned, 2);
    assert.equal(report.partitionsRewritten.length, 1);
    assert.equal(report.partitionsDeleted.length, 1);
    assert.equal(report.hotRowsTombstoned, 2);

    // Rewritten partition retains evKeep and has zero trace of evDelete.
    const keptKey = report.partitionsRewritten[0] ?? "";
    const rewrittenText = readFileSync(join(dir, keptKey), "utf8");
    assert.ok(rewrittenText.includes(evKeep.event_id));
    assert.equal(rewrittenText.includes(evDelete.event_id), false);
    assert.equal(rewrittenText.includes("Sensitive PII payload"), false);

    // Emptied partition was removed from disk.
    const deletedKey = report.partitionsDeleted[0] ?? "";
    assert.equal(existsSync(join(dir, deletedKey)), false);

    // Hot row is tombstoned while permanent payload-free event_lineage stays intact and quarantined.
    const hotRow = store.listEventsSince(0, "ws_live").find((ev) => ev.event_id === evDelete.event_id);
    assert.equal(hotRow?.payload.tombstone, true);
    assert.equal(JSON.stringify(hotRow?.payload).includes("Sensitive PII"), false);
    assert.equal(store.getEventLineage(evDelete.event_id)?.quarantinedAt, "2026-12-30T12:00:00.000Z");

    // 2. Parquet partition rewrite path (verifies rewriteParquetBytes callback replaces partition cleanly).
    const pqStore = new MemoryControlPlaneStore();
    seedWorkspace(pqStore, "ws_pq");
    const pqEv1 = pqStore.appendEvent({
      workspaceId: "ws_pq",
      djinnId: null,
      runId: null,
      kind: "finding.recorded",
      zone: "untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { summary: "keep" },
      createdAt: "2026-12-30T08:00:00.000Z",
    });
    const pqEv2 = pqStore.appendEvent({
      workspaceId: "ws_pq",
      djinnId: null,
      runId: null,
      kind: "finding.recorded",
      zone: "untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { summary: "drop" },
      createdAt: "2026-12-30T08:01:00.000Z",
    });
    const pqDir = join(dir, "pq-archive");
    await flushEventsToSink(pqStore, {
      target: createLocalDirSinkTarget(pqDir),
      convertToParquet: (ndjson) => new TextEncoder().encode(`PAR1:${ndjson}`),
    });
    const pqPurge = await purgeEventsFromParquet({
      workspaceId: "ws_pq",
      eventIds: [pqEv2.event_id],
      store: pqStore,
      archiveDir: pqDir,
      rewriteParquetBytes: (bytes, purgeIds) => {
        const raw = new TextDecoder().decode(bytes).replace(/^PAR1:/u, "");
        const lines = raw
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length > 0 && ![...purgeIds].some((id) => l.includes(id)));
        return {
          changed: true,
          remainingRows: lines.length,
          bytes: new TextEncoder().encode(`PAR1:${lines.join("\n")}\n`),
        };
      },
    });
    assert.equal(pqPurge.partitionsRewritten.length, 1);
    const pqRewritten = readFileSync(join(pqDir, pqPurge.partitionsRewritten[0] ?? ""), "utf8");
    assert.ok(pqRewritten.includes(pqEv1.event_id));
    assert.equal(pqRewritten.includes(pqEv2.event_id), false);

    // 3. CLI hook `darius memory purge --workspace ws_live --event-id <evKeep> --archive-dir <dir> --json`.
    const cli = spawnSync(
      BIN,
      ["memory", "purge", "--workspace", "ws_live", "--event-id", evKeep.event_id, "--archive-dir", dir, "--json"],
      { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" }, timeout: 20_000 },
    );
    assert.equal(cli.status, 0, cli.stderr);
    const cliJson: JsonValue = JSON.parse(cli.stdout);
    assert.ok(isJsonRecord(cliJson));
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.workspaceId, "ws_live");
    assert.equal(existsSync(join(dir, keptKey)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
